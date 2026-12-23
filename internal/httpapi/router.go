package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/schwab"
	"folio/internal/app/alerts"
	"folio/internal/app/auth"
	"folio/internal/app/demo"
	"folio/internal/app/insights"
	"folio/internal/app/lab"
	"folio/internal/app/ledger"
	"folio/internal/app/metrics"
	"folio/internal/app/quotes"
	"folio/internal/app/scheduler"
	"folio/internal/app/stream"
	syncengine "folio/internal/app/sync"
	"folio/internal/app/trading"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

const (
	appVersion       = "4.2.0"
	maxSSEPerIPOwner = 12
	maxSSEPerIPDemo  = 4
	maxGlobalDemoSSE = 128
)

type Server struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	registry  *broker.Registry
	authSvc   *auth.Service
	demoSvc   *demo.Service
	quoteSvc  *quotes.Service
	insightSv *insights.Service
	ledgerSvc *ledger.Service
	hub       *stream.Hub
	engine    *syncengine.Engine
	tradeSvc  *trading.Service
	sched     *scheduler.Scheduler
	schwabCli *schwab.Client
	ibkrCli   *ibkr.Client
	metrics   *metrics.Collector
	labSvc    *lab.Service
	alertSvc  *alerts.Service

	mcpLimiter        *security.LoginRateLimiter
	mcpReqLimiter     *security.RequestRateLimiter
	aiTokenTouchMu    sync.Mutex
	aiTokenLastTouch  map[string]time.Time
	logos             *logoProxy
	ownerRespCache    *responseCache
	demoRespCache     *responseCache
	settingsMu        sync.Mutex
	schwabOAuthMu     sync.Mutex
	schwabOAuthStates map[string]schwabOAuthPending
	sseMu             sync.Mutex
	sseByIP           map[string]int
	demoSSEByIP       map[string]int
	demoSSEAll        int
	bgMu              sync.Mutex
	bgClosed          bool
	bgCtx             context.Context
	bgCancel          context.CancelFunc
	bgWG              sync.WaitGroup

	spaMetaMu        sync.RWMutex
	spaMetaPath      string
	spaMetaMod       time.Time
	spaMetaSize      int64
	spaMetaCheckedAt time.Time
	spaETag          string
	spaLinks         []string
	spaRouteLinks    map[string][]string
	spaRaw           []byte
	spaBr            []byte
	spaGz            []byte

	staticMu    sync.RWMutex
	staticCache map[string]staticAssetMeta
}

type staticAssetMeta struct {
	fullPath  string
	hasBr     bool
	hasGz     bool
	expiresAt time.Time
}

// ServerOption configures optional dependencies on Server without redundant allocations.
type ServerOption func(*Server)

func WithIBKR(cli *ibkr.Client) ServerOption {
	return func(s *Server) {
		s.ibkrCli = cli
	}
}

func WithServices(col *metrics.Collector, labSvc *lab.Service, alertSvc *alerts.Service) ServerOption {
	return func(s *Server) {
		if col != nil {
			s.metrics = col
		}
		if labSvc != nil {
			s.labSvc = labSvc
		}
		if alertSvc != nil {
			s.alertSvc = alertSvc
		}
	}
}

func NewServer(
	cfgMgr *config.Manager,
	store *sqlite.Store,
	clock *domain.MarketClock,
	registry *broker.Registry,
	authSvc *auth.Service,
	demoSvc *demo.Service,
	quoteSvc *quotes.Service,
	insightSv *insights.Service,
	ledgerSvc *ledger.Service,
	hub *stream.Hub,
	engine *syncengine.Engine,
	tradeSvc *trading.Service,
	sched *scheduler.Scheduler,
	schwabCli *schwab.Client,
	opts ...ServerOption,
) *Server {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	s := &Server{
		cfgMgr:           cfgMgr,
		store:            store,
		clock:            clock,
		registry:         registry,
		authSvc:          authSvc,
		demoSvc:          demoSvc,
		quoteSvc:         quoteSvc,
		insightSv:        insightSv,
		ledgerSvc:        ledgerSvc,
		hub:              hub,
		engine:           engine,
		tradeSvc:         tradeSvc,
		sched:            sched,
		schwabCli:        schwabCli,
		mcpLimiter:       security.NewLoginRateLimiter(10, 300*time.Second, cfgMgr.Snapshot().App.TrustedProxies),
		mcpReqLimiter:    security.NewRequestRateLimiter(120, time.Minute, 1024),
		aiTokenLastTouch: map[string]time.Time{},
		logos:            newLogoProxy(),
		ownerRespCache:   newResponseCache(defaultRespCacheMaxEntries, ownerRespCacheMaxBytes),
		demoRespCache:    newResponseCache(defaultRespCacheMaxEntries, demoRespCacheMaxBytes),
		staticCache:      map[string]staticAssetMeta{},
		sseByIP:          map[string]int{},
		demoSSEByIP:      map[string]int{},
		bgCtx:            bgCtx,
		bgCancel:         bgCancel,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	if s.metrics == nil {
		s.metrics = metrics.New()
	}
	if engine != nil {
		engine.SetMetrics(s.metrics)
	}
	if s.labSvc == nil {
		s.labSvc = lab.NewService(store, clock, demoSvc, engine, ledgerSvc)
	}
	if s.alertSvc == nil {
		s.alertSvc = alerts.NewService(store, hub, s.metrics)
	}
	return s
}

func (s *Server) beginBGTask() (context.Context, bool) {
	if s == nil {
		return context.Background(), true
	}
	s.bgMu.Lock()
	if s.bgClosed {
		s.bgMu.Unlock()
		return nil, false
	}
	ctx := s.bgCtx
	if ctx == nil {
		ctx = context.Background()
	}
	s.bgWG.Add(1)
	s.bgMu.Unlock()
	return ctx, true
}

func (s *Server) endBGTask() {
	if s != nil {
		s.bgWG.Done()
	}
}

func (s *Server) goBackground(name string, fn func(context.Context)) bool {
	if s == nil || fn == nil {
		return false
	}
	ctx, ok := s.beginBGTask()
	if !ok {
		return false
	}
	go func() {
		defer s.endBGTask()
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("background task panicked", "task", name, "panic", rec)
			}
		}()
		fn(ctx)
	}()
	return true
}

// ShutdownBackground cancels background server tasks and waits for them to exit.
func (s *Server) ShutdownBackground() {
	if s == nil {
		return
	}
	s.bgMu.Lock()
	s.bgClosed = true
	cancel := s.bgCancel
	s.bgMu.Unlock()
	if cancel != nil {
		cancel()
	}
	s.bgWG.Wait()
}

func rightmostForwardedHeader(r *http.Request, name string) string {
	if r == nil {
		return ""
	}
	vals := r.Header.Values(name)
	for i := len(vals) - 1; i >= 0; i-- {
		parts := strings.Split(vals[i], ",")
		for j := len(parts) - 1; j >= 0; j-- {
			if s := strings.TrimSpace(parts[j]); s != "" {
				return s
			}
		}
	}
	return ""
}

func (s *Server) acquireSSEIP(ip string, isDemo bool) bool {
	ip = security.NormalizeRateLimitKey(ip)
	s.sseMu.Lock()
	defer s.sseMu.Unlock()
	if isDemo {
		if s.demoSSEAll >= maxGlobalDemoSSE {
			return false
		}
		if ip != "" && s.demoSSEByIP[ip] >= maxSSEPerIPDemo {
			return false
		}
		s.demoSSEAll++
		if ip != "" {
			s.demoSSEByIP[ip]++
		}
		return true
	}
	if ip == "" {
		return true
	}
	if s.sseByIP[ip] >= maxSSEPerIPOwner {
		return false
	}
	s.sseByIP[ip]++
	return true
}

func (s *Server) releaseSSEIP(ip string, isDemo bool) {
	ip = security.NormalizeRateLimitKey(ip)
	s.sseMu.Lock()
	defer s.sseMu.Unlock()
	if isDemo {
		if s.demoSSEAll > 0 {
			s.demoSSEAll--
		}
		if ip != "" {
			if s.demoSSEByIP[ip] <= 1 {
				delete(s.demoSSEByIP, ip)
			} else {
				s.demoSSEByIP[ip]--
			}
		}
		return
	}
	if ip == "" {
		return
	}
	if s.sseByIP[ip] <= 1 {
		delete(s.sseByIP, ip)
	} else {
		s.sseByIP[ip]--
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Health & Session
	mux.HandleFunc("GET /api/v1/health", s.handleHealth)
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/v1/bootstrap", s.handleBootstrap)
	mux.HandleFunc("GET /api/v1/auth/session", s.handleAuthSession)
	mux.HandleFunc("POST /api/v1/auth/login", s.handleAuthLogin)
	mux.HandleFunc("POST /api/v1/auth/mfa/verify", s.handleAuthMFAVerify)
	mux.HandleFunc("POST /api/v1/auth/logout", s.handleAuthLogout)
	mux.HandleFunc("GET /api/v1/auth/me", requireOwner(s.handleAuthMe))
	mux.HandleFunc("GET /api/v1/auth/mfa/status", requireOwner(s.handleAuthMFAStatus))
	mux.HandleFunc("POST /api/v1/auth/mfa/setup", requireOwner(s.handleAuthMFASetup))
	mux.HandleFunc("POST /api/v1/auth/mfa/enable", requireOwner(s.handleAuthMFAEnable))
	mux.HandleFunc("POST /api/v1/auth/mfa/recovery/regenerate", requireOwner(s.handleAuthMFARegenerateRecovery))
	mux.HandleFunc("POST /api/v1/auth/mfa/disable", requireOwner(s.handleAuthMFADisable))

	// Real-time SSE & Benchmarks
	mux.HandleFunc("GET /api/v1/stream", requireOwnerOrDemo(s.handleStream))
	mux.HandleFunc("GET /api/v1/benchmarks/pulse", requireOwnerOrDemo(s.handlePulse))

	// Portfolio & Market Data (Owner or Visitor Demo parity)
	mux.HandleFunc("GET /api/v1/state", requireOwnerOrDemo(s.handleState))
	mux.HandleFunc("GET /api/v1/equity-curve", requireOwnerOrDemo(s.handleEquityCurve))
	mux.HandleFunc("GET /api/v1/klines", requireOwnerOrDemo(s.handleKlines))
	mux.HandleFunc("GET /api/v1/xray", requireOwnerOrDemo(s.handleXRay))
	mux.HandleFunc("GET /api/v1/export.csv", requireOwnerOrDemo(s.handleExportCSV))

	// Ledger (Transactions, HIFO Tax Lots, Dividends)
	mux.HandleFunc("GET /api/v1/ledger/summary", requireOwnerOrDemo(s.handleLedgerSummary))
	mux.HandleFunc("GET /api/v1/ledger/transactions", requireOwnerOrDemo(s.handleLedgerTransactions))
	mux.HandleFunc("GET /api/v1/ledger/tax-lots", requireOwnerOrDemo(s.handleLedgerTaxLots))
	mux.HandleFunc("GET /api/v1/ledger/dividends", requireOwnerOrDemo(s.handleLedgerDividends))
	mux.HandleFunc("POST /api/v1/ledger/sync", requireOwner(s.handleLedgerSync))

	// Equity / ETF Research Workbench (Zero Options Endpoints)
	mux.HandleFunc("GET /api/v1/research/{symbol}/overview", requireOwnerOrDemo(s.handleResearchOverview))
	mux.HandleFunc("GET /api/v1/research/{symbol}/financials", requireOwnerOrDemo(s.handleResearchFinancials))
	mux.HandleFunc("GET /api/v1/research/{symbol}/smart-money", requireOwnerOrDemo(s.handleResearchSmartMoney))
	mux.HandleFunc("GET /api/v1/research/{symbol}/signals", requireOwnerOrDemo(s.handleResearchSignals))
	mux.HandleFunc("GET /api/v1/research/{symbol}/order-book", requireOwnerOrDemo(s.handleResearchOrderBook))
	mux.HandleFunc("GET /api/v1/research/{symbol}/news", requireOwnerOrDemo(s.handleResearchNews))
	mux.HandleFunc("GET /api/v1/research/{symbol}/executions", requireOwnerOrDemo(s.handleResearchExecutions))

	// Symbol Logo Proxy (disk-cached, CSP-safe same-origin raster images)
	mux.HandleFunc("GET /api/v1/logo/{symbol}", requireOwnerOrDemo(s.handleLogo))
	mux.HandleFunc("HEAD /api/v1/logo/{symbol}", requireOwnerOrDemo(s.handleLogo))

	// Market Radar & US Watchlist (Removed legacy /api/v1/unusual)
	mux.HandleFunc("GET /api/v1/search", requireOwnerOrDemo(s.handleSearch))
	mux.HandleFunc("GET /api/v1/radar/feed", requireOwnerOrDemo(s.handleRadarFeed))
	mux.HandleFunc("GET /api/v1/watchlist/us", requireOwnerOrDemo(s.handleUSWatchlist))
	mux.HandleFunc("GET /api/v1/calendar", requireOwnerOrDemo(s.handleCalendar))
	mux.HandleFunc("GET /api/v1/movers", requireOwnerOrDemo(s.handleMovers))
	mux.HandleFunc("GET /api/v1/symbol/{symbol}", requireOwnerOrDemo(s.handleSymbolDetail))
	mux.HandleFunc("POST /api/v1/fundamentals/refresh", requireOwner(s.handleFundamentalsRefresh))

	// Sync & CSV Import
	mux.HandleFunc("POST /api/v1/sync", requireOwner(s.handleSync))
	mux.HandleFunc("POST /api/v1/import/csv", requireOwner(s.handleImportCSV))
	mux.HandleFunc("POST /api/v1/import/csv/preview", requireOwner(s.handleImportCSVPreview))
	mux.HandleFunc("GET /api/v1/import/template", requireOwner(s.handleImportTemplate))

	// Charles Schwab OAuth 2.0 Re-Authorization & Keepalive
	mux.HandleFunc("GET /api/v1/schwab/status", requireOwner(s.handleSchwabStatus))
	mux.HandleFunc("POST /api/v1/schwab/oauth/start", requireOwner(s.handleSchwabOAuthStart))
	mux.HandleFunc("POST /api/v1/schwab/oauth/complete", requireOwner(s.handleSchwabOAuthComplete))
	mux.HandleFunc("GET /api/v1/schwab/oauth/callback", requireOwner(s.handleSchwabOAuthCallback))
	mux.HandleFunc("POST /api/v1/schwab/keepalive", requireOwner(s.handleSchwabKeepalive))

	// IBKR Remote MCP OAuth 2.1 & Auto-Keepalive
	mux.HandleFunc("GET /api/v1/ibkr/status", requireOwner(s.handleIBKRStatus))
	mux.HandleFunc("POST /api/v1/ibkr/oauth/start", requireOwner(s.handleIBKROAuthStart))
	mux.HandleFunc("GET /api/v1/ibkr/oauth/callback", requireOwner(s.handleIBKROAuthCallback))
	mux.HandleFunc("POST /api/v1/ibkr/oauth/disconnect", requireOwner(s.handleIBKROAuthDisconnect))
	mux.HandleFunc("POST /api/v1/ibkr/keepalive", requireOwner(s.handleIBKRKeepalive))
	mux.HandleFunc("POST /api/v1/ibkr/flex", requireOwner(s.handleIBKRFlexSave))
	mux.HandleFunc("POST /api/v1/ibkr/flex/test", requireOwner(s.handleIBKRFlexTest))
	mux.HandleFunc("DELETE /api/v1/ibkr/flex", requireOwner(s.handleIBKRFlexDelete))

	// Guarded Multi-Broker US Spot/Fractional Trading
	mux.HandleFunc("GET /api/v1/trade/status", requireOwner(s.handleTradeStatus))
	mux.HandleFunc("GET /api/v1/trade/accounts", requireOwner(s.handleTradeAccounts))
	mux.HandleFunc("GET /api/v1/trade/orders", requireOwner(s.handleTradeOrders))
	mux.HandleFunc("POST /api/v1/trade/preview", requireOwner(s.handleTradePreview))
	mux.HandleFunc("POST /api/v1/trade/orders", requireOwner(s.handleTradePlaceOrder))
	mux.HandleFunc("PUT /api/v1/trade/orders/{orderId}", requireOwner(s.handleTradeReplaceOrder))
	mux.HandleFunc("DELETE /api/v1/trade/orders/{orderId}", requireOwner(s.handleTradeCancelOrder))

	// System, Telemetry, Workspace Sync & Hot Settings
	mux.HandleFunc("GET /api/v1/settings", requireOwnerOrDemo(s.handleGetSettings))
	mux.HandleFunc("POST /api/v1/settings", requireOwner(s.handleUpdateSettings))
	mux.HandleFunc("GET /api/v1/events", requireOwnerOrDemo(s.handleEvents))
	mux.HandleFunc("GET /api/v1/metrics", requireOwner(s.handleMetrics))
	mux.HandleFunc("GET /api/v1/workspace/layout", requireOwnerOrDemo(s.handleGetWorkspaceLayout))
	mux.HandleFunc("PUT /api/v1/workspace/layout", requireOwner(s.handleSaveWorkspaceLayout))

	// Strategy & Risk Lab (Tax-Harvest, Rebalancer, Stress/Monte Carlo, Option Overlay, AI Briefing)
	mux.HandleFunc("GET /api/v1/lab/tax-harvest", requireOwnerOrDemo(s.handleLabTaxHarvest))
	mux.HandleFunc("POST /api/v1/lab/rebalance", requireOwnerOrDemo(s.handleLabRebalance))
	mux.HandleFunc("GET /api/v1/lab/stress-test", requireOwnerOrDemo(s.handleLabStressTest))
	mux.HandleFunc("POST /api/v1/lab/option-overlay", requireOwnerOrDemo(s.handleLabOptionOverlay))
	mux.HandleFunc("GET /api/v1/lab/briefing", requireOwnerOrDemo(s.handleLabBriefing))

	// Multi-Channel Real-Time Alert Rules & History
	mux.HandleFunc("GET /api/v1/alerts", requireOwnerOrDemo(s.handleListAlerts))
	mux.HandleFunc("POST /api/v1/alerts", requireOwner(s.handleSaveAlert))
	mux.HandleFunc("DELETE /api/v1/alerts/{id}", requireOwner(s.handleDeleteAlert))
	mux.HandleFunc("POST /api/v1/alerts/evaluate", requireOwner(s.handleEvaluateAlerts))

	// Read-Only Streamable HTTP MCP Endpoint (for external AI assistants like Claude / Cursor / Meta Muse)
	mux.HandleFunc("POST /mcp", s.handleMCP)
	mux.HandleFunc("GET /mcp", s.handleMCPMethodNotAllowed)
	mux.HandleFunc("DELETE /mcp", s.handleMCPDelete)

	// AI Discovery & Documentation (public metadata only, zero portfolio PII)
	mux.HandleFunc("GET /llms.txt", s.handleLLMsTxt)
	mux.HandleFunc("GET /api/ai/v1/openapi.json", s.handleAIOpenAPI)
	mux.HandleFunc("GET /api/ai/v1/catalog", s.handleAICatalog)

	// Read-Only AI REST API (dedicated read-only Bearer token; strictly isolated from trading & writes)
	mux.HandleFunc("GET /api/ai/v1/snapshot", s.handleAISnapshot)
	mux.HandleFunc("GET /api/ai/v1/summary", s.handleAISummary)
	mux.HandleFunc("GET /api/ai/v1/holdings", s.handleAIHoldings)
	mux.HandleFunc("GET /api/ai/v1/briefing", s.handleAIBriefing)
	mux.HandleFunc("GET /api/ai/v1/xray", s.handleAIXRay)
	mux.HandleFunc("GET /api/ai/v1/research/{symbol}", s.handleAIResearch)
	mux.HandleFunc("GET /api/ai/v1/tax-lots", s.handleAITaxLots)
	mux.HandleFunc("GET /api/ai/v1/dividends", s.handleAIDividends)

	// AI Integration Management, Token Lifecycle & Web Playground
	mux.HandleFunc("GET /api/v1/ai/overview", requireOwnerOrDemo(s.handleAIOverview))
	mux.HandleFunc("POST /api/v1/ai/tokens", requireOwner(s.handleCreateAIToken))
	mux.HandleFunc("DELETE /api/v1/ai/tokens/{id}", requireOwner(s.handleRevokeAIToken))
	mux.HandleFunc("POST /api/v1/ai/playground", requireOwnerOrDemo(s.handleAIPlayground))
	mux.HandleFunc("GET /api/v1/ai/markdown-snapshot", requireOwnerOrDemo(s.handleAIMarkdownSnapshot))

	// RFC 9116 security.txt
	mux.HandleFunc("GET /.well-known/security.txt", s.handleSecurityTxt)

	// Android APK / downloads static mount
	mux.HandleFunc("GET /static/download/", s.handleDownloads)

	// Legacy /me and /m entry redirects cleanly to unified Workstation SPA
	mux.HandleFunc("GET /m", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/cockpit", http.StatusFound)
	})
	mux.HandleFunc("GET /m/", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/cockpit", http.StatusFound)
	})
	mux.HandleFunc("GET /me", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/cockpit", http.StatusFound)
	})
	mux.HandleFunc("GET /me/", s.handleSPA)

	// SPA Static Files & Clean History Fallback
	mux.HandleFunc("GET /", s.handleSPA)

	return ChainMiddleware(s.cfgMgr, s.authSvc, mux, s.metrics)
}

func sanitizeSecurityContact(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, "\r\n") {
		return "mailto:security@example.com"
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "mailto:") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "tel:") {
		return s
	}
	if strings.Contains(s, "@") && !strings.ContainsAny(s, " \t") {
		return "mailto:" + s
	}
	return "mailto:security@example.com"
}

func normalizedPublicOrigin(raw string) string {
	s := strings.TrimRight(strings.TrimSpace(raw), "/")
	if s == "" || strings.ContainsAny(s, "\r\n \t") {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil {
		return ""
	}
	if !isValidCallbackHost(u.Host) {
		return ""
	}
	return strings.ToLower(u.Scheme) + "://" + u.Host
}

func (s *Server) canonicalOriginForSecurityTxt(r *http.Request) string {
	if s.cfgMgr == nil {
		return ""
	}
	appCfg := s.cfgMgr.Snapshot().App
	if origin := normalizedPublicOrigin(appCfg.PublicURL); origin != "" {
		return origin
	}
	reqHost := strings.TrimSpace(r.Host)
	if reqHost == "" || !isValidCallbackHost(reqHost) {
		return ""
	}
	for _, allowed := range appCfg.CORSOrigins {
		origin := normalizedPublicOrigin(allowed)
		if origin == "" {
			continue
		}
		if u, err := url.Parse(origin); err == nil && strings.EqualFold(u.Host, reqHost) {
			return origin
		}
	}
	return ""
}

// handleSecurityTxt serves an RFC 9116 compliant security.txt without reflecting untrusted Host headers.
func (s *Server) handleSecurityTxt(w http.ResponseWriter, r *http.Request) {
	contact := "mailto:security@example.com"
	if s.cfgMgr != nil {
		contact = sanitizeSecurityContact(s.cfgMgr.Snapshot().App.SecurityContact)
	}
	expires := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 180).Format(time.RFC3339)

	var b strings.Builder
	b.WriteString("Contact: ")
	b.WriteString(contact)
	b.WriteString("\nExpires: ")
	b.WriteString(expires)
	b.WriteString("\nPreferred-Languages: zh, en\n")
	if origin := s.canonicalOriginForSecurityTxt(r); origin != "" {
		b.WriteString("Canonical: ")
		b.WriteString(origin)
		b.WriteString("/.well-known/security.txt\n")
	}

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(b.String()))
}

func safeResolveUnderDir(baseDir, rawRel string) (string, bool) {
	if strings.ContainsRune(rawRel, '\x00') || strings.Contains(rawRel, "\\") {
		return "", false
	}
	cleaned := path.Clean("/" + rawRel)
	if cleaned == "/" {
		return "", false
	}
	relSlash := strings.TrimPrefix(cleaned, "/")
	for _, seg := range strings.Split(relSlash, "/") {
		if seg == "" || seg == "." || seg == ".." || strings.HasPrefix(seg, ".") || strings.Contains(seg, ":") {
			return "", false
		}
	}
	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return "", false
	}
	realBase, err := filepath.EvalSymlinks(absBase)
	if err != nil {
		realBase = absBase
	}
	cand := filepath.Join(realBase, filepath.FromSlash(relSlash))
	realCand, err := filepath.EvalSymlinks(cand)
	if err != nil {
		return "", false
	}
	rel, err := filepath.Rel(realBase, realCand)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", false
	}
	info, err := os.Stat(realCand)
	if err != nil || info.IsDir() {
		return "", false
	}
	return realCand, true
}

func (s *Server) handleDownloads(w http.ResponseWriter, r *http.Request) {
	cfg := s.cfgMgr.Snapshot()
	dir := strings.TrimSpace(cfg.Web.DownloadsDir)
	if dir == "" {
		dir = "data/downloads"
	}
	dataDir := strings.TrimSpace(cfg.App.DataDir)
	if dataDir == "" {
		dataDir = "data"
	}
	if cleanDir, err1 := filepath.Abs(dir); err1 == nil {
		if cleanData, err2 := filepath.Abs(dataDir); err2 == nil && cleanDir == cleanData {
			WriteError(w, http.StatusNotFound, "not_found", "下载文件不存在")
			return
		}
	}
	rel := strings.TrimPrefix(r.URL.Path, "/static/download/")
	full, ok := safeResolveUnderDir(dir, rel)
	if !ok {
		WriteError(w, http.StatusNotFound, "not_found", "下载文件不存在")
		return
	}
	ext := strings.ToLower(filepath.Ext(full))
	switch ext {
	case ".apk", ".json", ".txt", ".sha256", ".zip":
	default:
		WriteError(w, http.StatusNotFound, "not_found", "下载文件不存在")
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	base := filepath.Base(full)
	if base == "latest.json" || base == "folio-latest.apk" {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	}
	if ext != ".json" {
		if disp := mime.FormatMediaType("attachment", map[string]string{"filename": base}); disp != "" {
			w.Header().Set("Content-Disposition", disp)
		} else {
			w.Header().Set("Content-Disposition", "attachment")
		}
	}
	http.ServeFile(w, r, full)
}

func isMissingStaticAssetPath(reqPath string) bool {
	if strings.HasPrefix(reqPath, "/assets/") {
		return true
	}
	ext := strings.ToLower(filepath.Ext(reqPath))
	switch ext {
	case ".js", ".mjs", ".cjs", ".css", ".map",
		".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico",
		".woff", ".woff2", ".ttf", ".otf", ".eot",
		".json", ".webmanifest", ".txt", ".xml":
		return true
	default:
		return false
	}
}

var (
	spaModulePreloadRe = regexp.MustCompile(`<link[^>]+rel="modulepreload"[^>]+href="(/assets/[^"]+)"`)
	spaScriptModuleRe  = regexp.MustCompile(`<script[^>]+type="module"[^>]+src="(/assets/[^"]+)"`)
	spaStylesheetRe    = regexp.MustCompile(`<link[^>]+rel="stylesheet"[^>]+href="(/assets/[^"]+)"`)
)

type spaIndexSnapshot struct {
	etag       string
	links      []string
	routeLinks map[string][]string
	raw        []byte
	br         []byte
	gz         []byte
	modTime    time.Time
}

type viteManifestEntry struct {
	File    string   `json:"file"`
	Imports []string `json:"imports"`
}

var spaRouteManifestSpecs = []struct {
	routeKey    string
	srcKey      string
	assetPrefix string
}{
	{"cockpit", "src/pages/CockpitPage.tsx", "assets/CockpitPage-"},
	{"portfolio", "src/pages/PortfolioPage.tsx", "assets/PortfolioPage-"},
	{"research", "src/pages/ResearchPage.tsx", "assets/ResearchPage-"},
	{"ledger", "src/pages/LedgerPage.tsx", "assets/LedgerPage-"},
	{"radar", "src/pages/RadarPage.tsx", "assets/RadarPage-"},
	{"lab", "src/pages/LabPage.tsx", "assets/LabPage-"},
	{"ai", "src/pages/AiConnectPage.tsx", "assets/AiConnectPage-"},
	{"settings", "src/pages/SettingsPage.tsx", "assets/SettingsPage-"},
	{"login", "src/pages/LoginPage.tsx", "assets/LoginPage-"},
}

func resolveSPARouteKey(reqPath string) string {
	p := strings.ToLower(strings.TrimSpace(reqPath))
	if p == "" || p == "/" || p == "/overview" || p == "/me" || p == "/me/" || strings.HasPrefix(p, "/me/") || p == "/m" || p == "/m/" || strings.HasPrefix(p, "/cockpit") {
		return "cockpit"
	}
	if p == "/positions" || p == "/holdings" || strings.HasPrefix(p, "/portfolio") {
		return "portfolio"
	}
	if strings.HasPrefix(p, "/research") || strings.HasPrefix(p, "/s/") {
		return "research"
	}
	if strings.HasPrefix(p, "/ledger") {
		return "ledger"
	}
	if strings.HasPrefix(p, "/radar") || strings.HasPrefix(p, "/insight") {
		return "radar"
	}
	if strings.HasPrefix(p, "/lab") {
		return "lab"
	}
	if strings.HasPrefix(p, "/ai") {
		return "ai"
	}
	if strings.HasPrefix(p, "/settings") {
		return "settings"
	}
	if p == "/login" {
		return "login"
	}
	return "cockpit"
}

func loadSPARoutePreloadLinks(distDir string, baseSeen map[string]bool) map[string][]string {
	manifestPath := filepath.Join(distDir, ".vite", "manifest.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil || len(raw) == 0 {
		return nil
	}
	var manifest map[string]viteManifestEntry
	if err := json.Unmarshal(raw, &manifest); err != nil || len(manifest) == 0 {
		return nil
	}
	type sizedAsset struct {
		href string
		size int64
	}
	out := make(map[string][]string, len(spaRouteManifestSpecs))
	for _, spec := range spaRouteManifestSpecs {
		entry, ok := manifest[spec.srcKey]
		if !ok || strings.TrimSpace(entry.File) == "" {
			for _, cand := range manifest {
				if strings.HasPrefix(cand.File, spec.assetPrefix) && strings.HasSuffix(cand.File, ".js") {
					entry = cand
					ok = true
					break
				}
			}
		}
		if !ok || strings.TrimSpace(entry.File) == "" {
			continue
		}
		seen := make(map[string]bool, len(baseSeen)+8)
		for k := range baseSeen {
			seen[k] = true
		}
		var links []string
		mainHref := "/" + strings.TrimPrefix(strings.TrimSpace(entry.File), "/")
		if strings.HasPrefix(mainHref, "/assets/") && strings.HasSuffix(mainHref, ".js") && !seen[mainHref] {
			seen[mainHref] = true
			links = append(links, `<`+mainHref+`>; rel=modulepreload; crossorigin`)
		}
		// Collect direct + 1-hop transitive JS imports and preload the 2 largest non-trivial dependencies
		// (e.g. charts-*.js & WorkspaceGrid-*.js) rather than tiny 300-byte icon chunks.
		var deps []sizedAsset
		collectDep := func(relFile string) {
			f := "/" + strings.TrimPrefix(strings.TrimSpace(relFile), "/")
			if !strings.HasPrefix(f, "/assets/") || !strings.HasSuffix(f, ".js") || seen[f] {
				return
			}
			seen[f] = true
			var sz int64
			if info, sErr := os.Stat(filepath.Join(distDir, filepath.FromSlash(strings.TrimPrefix(f, "/")))); sErr == nil {
				sz = info.Size()
			}
			deps = append(deps, sizedAsset{href: f, size: sz})
		}
		for _, imp := range entry.Imports {
			if impEntry, exists := manifest[imp]; exists {
				collectDep(impEntry.File)
				for _, subImp := range impEntry.Imports {
					if subEntry, subOk := manifest[subImp]; subOk {
						collectDep(subEntry.File)
					}
				}
			}
		}
		sort.SliceStable(deps, func(i, j int) bool {
			if deps[i].size != deps[j].size {
				return deps[i].size > deps[j].size
			}
			return deps[i].href < deps[j].href
		})
		for _, dep := range deps {
			if len(links) >= 3 {
				break
			}
			links = append(links, `<`+dep.href+`>; rel=modulepreload; crossorigin`)
		}
		if len(links) > 0 {
			out[spec.routeKey] = links
		}
	}
	return out
}

func (s *Server) getSPAIndexSnapshot(indexFile string) (spaIndexSnapshot, bool) {
	now := time.Now()
	s.spaMetaMu.RLock()
	if s.spaMetaPath == indexFile && len(s.spaRaw) > 0 && now.Sub(s.spaMetaCheckedAt) < 5*time.Second {
		snap := spaIndexSnapshot{
			etag:       s.spaETag,
			links:      s.spaLinks,
			routeLinks: s.spaRouteLinks,
			raw:        s.spaRaw,
			br:         s.spaBr,
			gz:         s.spaGz,
			modTime:    s.spaMetaMod,
		}
		s.spaMetaMu.RUnlock()
		return snap, true
	}
	s.spaMetaMu.RUnlock()

	info, err := os.Stat(indexFile)
	if err != nil || info.IsDir() {
		return spaIndexSnapshot{}, false
	}
	s.spaMetaMu.Lock()
	if s.spaMetaPath == indexFile && s.spaMetaMod.Equal(info.ModTime()) && s.spaMetaSize == info.Size() && len(s.spaRaw) > 0 {
		s.spaMetaCheckedAt = now
		snap := spaIndexSnapshot{
			etag:       s.spaETag,
			links:      s.spaLinks,
			routeLinks: s.spaRouteLinks,
			raw:        s.spaRaw,
			br:         s.spaBr,
			gz:         s.spaGz,
			modTime:    s.spaMetaMod,
		}
		s.spaMetaMu.Unlock()
		return snap, true
	}
	s.spaMetaMu.Unlock()

	raw, err := os.ReadFile(indexFile)
	if err != nil {
		return spaIndexSnapshot{}, false
	}
	brBytes, _ := os.ReadFile(indexFile + ".br")
	gzBytes, _ := os.ReadFile(indexFile + ".gz")

	sum := sha256.Sum256(raw)
	e := `W/"` + hex.EncodeToString(sum[:8]) + `"`
	html := string(raw)
	seen := map[string]bool{}
	var outLinks []string
	addLink := func(href, headerVal string) {
		if href == "" || seen[href] {
			return
		}
		seen[href] = true
		outLinks = append(outLinks, headerVal)
	}
	// Do not emit HTTP Link rel=preload for the main stylesheet because <link rel="stylesheet" crossorigin>
	// is already declared in the first packet of <head>; duplicate HTTP Link preloads trigger Chrome's
	// "preloaded using link preload but not used" warning alongside SW/crossorigin cache semantics.
	for _, m := range spaModulePreloadRe.FindAllStringSubmatch(html, -1) {
		addLink(m[1], `<`+m[1]+`>; rel=modulepreload; crossorigin`)
	}
	for _, m := range spaScriptModuleRe.FindAllStringSubmatch(html, -1) {
		addLink(m[1], `<`+m[1]+`>; rel=modulepreload; crossorigin`)
	}
	routeLinks := loadSPARoutePreloadLinks(filepath.Dir(indexFile), seen)

	s.spaMetaMu.Lock()
	s.spaMetaPath = indexFile
	s.spaMetaMod = info.ModTime()
	s.spaMetaSize = info.Size()
	s.spaMetaCheckedAt = now
	s.spaETag = e
	s.spaLinks = outLinks
	s.spaRouteLinks = routeLinks
	s.spaRaw = raw
	s.spaBr = brBytes
	s.spaGz = gzBytes
	s.spaMetaMu.Unlock()

	return spaIndexSnapshot{
		etag:       e,
		links:      outLinks,
		routeLinks: routeLinks,
		raw:        raw,
		br:         brBytes,
		gz:         gzBytes,
		modTime:    info.ModTime(),
	}, true
}

func headerContainsVary(h http.Header, token string) bool {
	for _, v := range h.Values("Vary") {
		for _, part := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return true
			}
		}
	}
	return false
}

func ensureVaryAcceptEncoding(w http.ResponseWriter) {
	if !headerContainsVary(w.Header(), "Accept-Encoding") {
		w.Header().Add("Vary", "Accept-Encoding")
	}
}

func acceptsEncoding(r *http.Request, enc string) bool {
	if r == nil {
		return false
	}
	ae := strings.ToLower(r.Header.Get("Accept-Encoding"))
	for _, part := range strings.Split(ae, ",") {
		segs := strings.Split(part, ";")
		name := strings.TrimSpace(segs[0])
		if name != enc {
			continue
		}
		qVal := 1.0
		for _, param := range segs[1:] {
			kv := strings.SplitN(strings.TrimSpace(param), "=", 2)
			if len(kv) == 2 && strings.TrimSpace(kv[0]) == "q" {
				if parsed, err := strconv.ParseFloat(strings.TrimSpace(kv[1]), 64); err == nil {
					qVal = parsed
				} else {
					qVal = 0
				}
			}
		}
		return qVal > 0
	}
	return false
}

func staticContentTypeForFile(pathStr string) string {
	ext := strings.ToLower(filepath.Ext(pathStr))
	switch ext {
	case ".webmanifest":
		return "application/manifest+json; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".json":
		return "application/json; charset=utf-8"
	case ".html":
		return "text/html; charset=utf-8"
	default:
		return mime.TypeByExtension(ext)
	}
}

func (s *Server) resolveStaticAsset(distDir, reqPath string) (staticAssetMeta, bool) {
	// Fast-skip extensionless SPA routes (/cockpit, /portfolio, /research/NVDA)
	// so they never touch disk syscalls or pollute staticCache.
	base := path.Base(path.Clean("/" + reqPath))
	if !strings.Contains(base, ".") {
		return staticAssetMeta{}, false
	}
	if s != nil {
		key := distDir + "|" + reqPath
		now := time.Now()
		s.staticMu.RLock()
		meta, ok := s.staticCache[key]
		s.staticMu.RUnlock()
		if ok && now.Before(meta.expiresAt) {
			return meta, meta.fullPath != ""
		}
		cand, found := safeResolveUnderDir(distDir, reqPath)
		if !found {
			// Do not cache negative 404 probes in staticCache so random URL scans cannot evict valid /assets/*.
			return staticAssetMeta{}, false
		}
		ttl := 15 * time.Second
		if strings.HasPrefix(reqPath, "/assets/") {
			ttl = 60 * time.Second
		}
		res := staticAssetMeta{fullPath: cand, expiresAt: now.Add(ttl)}
		if info, err := os.Stat(cand + ".br"); err == nil && !info.IsDir() && info.Size() > 0 {
			res.hasBr = true
		}
		if info, err := os.Stat(cand + ".gz"); err == nil && !info.IsDir() && info.Size() > 0 {
			res.hasGz = true
		}
		s.staticMu.Lock()
		if s.staticCache == nil {
			s.staticCache = map[string]staticAssetMeta{}
		}
		if len(s.staticCache) >= 256 {
			for k, v := range s.staticCache {
				if now.After(v.expiresAt) {
					delete(s.staticCache, k)
				}
			}
			if len(s.staticCache) >= 256 {
				clear(s.staticCache)
			}
		}
		s.staticCache[key] = res
		s.staticMu.Unlock()
		return res, true
	}
	cand, found := safeResolveUnderDir(distDir, reqPath)
	if !found {
		return staticAssetMeta{}, false
	}
	res := staticAssetMeta{fullPath: cand}
	if info, err := os.Stat(cand + ".br"); err == nil && !info.IsDir() && info.Size() > 0 {
		res.hasBr = true
	}
	if info, err := os.Stat(cand + ".gz"); err == nil && !info.IsDir() && info.Size() > 0 {
		res.hasGz = true
	}
	return res, true
}

func servePrecompressedStaticMeta(w http.ResponseWriter, r *http.Request, meta staticAssetMeta) {
	cand := meta.fullPath
	if meta.hasBr || meta.hasGz {
		ensureVaryAcceptEncoding(w)
	}
	if r.Header.Get("Range") == "" {
		if meta.hasBr && acceptsEncoding(r, "br") {
			if ct := staticContentTypeForFile(cand); ct != "" {
				w.Header().Set("Content-Type", ct)
			}
			w.Header().Set("Content-Encoding", "br")
			http.ServeFile(w, r, cand+".br")
			return
		}
		if meta.hasGz && acceptsEncoding(r, "gzip") {
			if ct := staticContentTypeForFile(cand); ct != "" {
				w.Header().Set("Content-Type", ct)
			}
			w.Header().Set("Content-Encoding", "gzip")
			http.ServeFile(w, r, cand+".gz")
			return
		}
	}
	http.ServeFile(w, r, cand)
}

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		WriteError(w, http.StatusNotFound, "not_found", "API 端点不存在")
		return
	}
	distDir := s.cfgMgr.Snapshot().Web.StaticDistDir
	if distDir == "" {
		distDir = "web/dist"
	}

	reqPath := r.URL.Path
	if strings.HasPrefix(reqPath, "/me/") {
		reqPath = strings.TrimPrefix(reqPath, "/me")
	}
	if reqPath != "/index.html" {
		if meta, ok := s.resolveStaticAsset(distDir, reqPath); ok {
			lowerCand := strings.ToLower(meta.fullPath)
			if strings.HasSuffix(lowerCand, ".webmanifest") {
				w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
			}
			if w.Header().Get("Cache-Control") == "" && !strings.HasSuffix(lowerCand, ".html") {
				w.Header().Set("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800")
			}
			servePrecompressedStaticMeta(w, r, meta)
			return
		}
	}

	if isMissingStaticAssetPath(reqPath) {
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}

	indexFile := filepath.Join(distDir, "index.html")
	snap, ok := s.getSPAIndexSnapshot(indexFile)
	if !ok {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`<!doctype html><html><body style="font-family:system-ui;padding:48px"><h2>Folio 前端尚未构建</h2><p>请在 <code>web/</code> 目录执行 <code>npm run build</code>，或启动 Vite 开发服务器。</p></body></html>`))
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, must-revalidate")
	if len(snap.br) > 0 || len(snap.gz) > 0 {
		ensureVaryAcceptEncoding(w)
	}
	if snap.etag != "" {
		w.Header().Set("ETag", snap.etag)
	}
	for _, l := range snap.links {
		w.Header().Add("Link", l)
	}
	if len(snap.routeLinks) > 0 {
		for _, rl := range snap.routeLinks[resolveSPARouteKey(r.URL.Path)] {
			w.Header().Add("Link", rl)
		}
	}
	if snap.etag != "" && etagMatches(r.Header.Get("If-None-Match"), snap.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if len(snap.br) > 0 && acceptsEncoding(r, "br") {
		w.Header().Set("Content-Encoding", "br")
		w.Header().Set("Content-Length", strconv.Itoa(len(snap.br)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(snap.br)
		}
		return
	}
	if len(snap.gz) > 0 && acceptsEncoding(r, "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.Itoa(len(snap.gz)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(snap.gz)
		}
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(snap.raw)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(snap.raw)
	}
}
