package httpapi

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"folio/internal/app/lab"
	"folio/internal/domain"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
)

const (
	aiMaxActiveTokens       = 20
	aiTokenTouchThrottleSec = 60
	aiTokenPrefixTag        = "flk_ro_"
)

// --- Unified Read-Only AI Auth (Static config token + DB revocable tokens) ---

func (s *Server) aiReadOnlyEnabled(ctx context.Context) (enabled bool, staticConfigured bool, dbActiveCount int) {
	cfg := s.cfgMgr.Snapshot().MCP
	staticConfigured = cfg.Enabled && strings.TrimSpace(cfg.ReadOnlyToken) != ""
	if s.store != nil {
		if n, err := s.store.CountActiveAITokens(ctx); err == nil {
			dbActiveCount = n
		}
	}
	return staticConfigured || dbActiveCount > 0, staticConfigured, dbActiveCount
}

// aiHasAuthEnabled short-circuits before querying SQLite when a static MCP token is configured.
func (s *Server) aiHasAuthEnabled(ctx context.Context) (enabled bool, staticConfigured bool) {
	cfg := s.cfgMgr.Snapshot().MCP
	staticConfigured = cfg.Enabled && strings.TrimSpace(cfg.ReadOnlyToken) != ""
	if staticConfigured {
		return true, true
	}
	if s.store != nil {
		if n, err := s.store.CountActiveAITokens(ctx); err == nil && n > 0 {
			return true, false
		}
	}
	return false, false
}

func (s *Server) touchAITokenThrottled(id string) {
	if s.store == nil || id == "" {
		return
	}
	now := time.Now()
	s.aiTokenTouchMu.Lock()
	if s.aiTokenLastTouch == nil {
		s.aiTokenLastTouch = map[string]time.Time{}
	}
	if prev, ok := s.aiTokenLastTouch[id]; ok && now.Sub(prev) < aiTokenTouchThrottleSec*time.Second {
		s.aiTokenTouchMu.Unlock()
		return
	}
	s.aiTokenLastTouch[id] = now
	s.aiTokenTouchMu.Unlock()

	s.goBackground("ai-token-touch", func(bgCtx context.Context) {
		ctx, cancel := context.WithTimeout(bgCtx, 3*time.Second)
		defer cancel()
		s.store.TouchAITokenLastUsed(ctx, id)
	})
}

func (s *Server) authorizeReadOnlyAI(w http.ResponseWriter, r *http.Request, isMCP bool) bool {
	fail := func(status int, rpcCode int, apiCode, msg string) bool {
		if isMCP {
			writeMCPHTTPError(w, status, rpcCode, msg)
		} else {
			WriteError(w, status, apiCode, msg)
		}
		return false
	}

	cfg := s.cfgMgr.Snapshot().MCP
	staticConfigured := cfg.Enabled && strings.TrimSpace(cfg.ReadOnlyToken) != ""

	// Fast path when a Bearer token is presented: verify static token or DB token hash directly
	// to avoid an extra CountActiveAITokens SQLite query on every authenticated AI/MCP request.
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	hasBearer := len(authz) >= 8 && strings.EqualFold(authz[:7], "Bearer ")
	if !hasBearer {
		enabled, _ := s.aiHasAuthEnabled(r.Context())
		if !enabled {
			if isMCP {
				return fail(http.StatusNotFound, -32004, "ai_disabled", "MCP endpoint is disabled")
			}
			return fail(http.StatusNotFound, -32004, "ai_disabled", "AI 只读接口尚未启用：请先在工作台「AI 开放接口」页面创建只读访问密钥")
		}
	}

	ip := s.authSvc.ClientIP(r)
	if s.mcpReqLimiter != nil {
		if allowed, retryAfter := s.mcpReqLimiter.AllowAndRecord(ip); !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			return fail(http.StatusTooManyRequests, -32002, "rate_limited", "Too many AI / MCP requests")
		}
	}
	var finishAuth func(bool)
	if s.mcpLimiter != nil {
		var allowed bool
		var retryAfter int
		finishAuth, allowed, retryAfter = s.mcpLimiter.TryBeginAttempt(ip)
		if !allowed {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			return fail(http.StatusTooManyRequests, -32002, "rate_limited", "Too many failed AI authentication attempts")
		}
	}
	authFailed := true
	defer func() {
		if finishAuth != nil {
			finishAuth(authFailed)
		}
	}()

	if !hasBearer {
		w.Header().Set("WWW-Authenticate", `Bearer realm="folio-ai"`)
		return fail(http.StatusUnauthorized, -32001, "missing_token", "Missing or invalid Bearer token")
	}

	got := strings.TrimSpace(authz[7:])
	if got == "" || len(got) > 512 {
		if !staticConfigured {
			if enabled, _ := s.aiHasAuthEnabled(r.Context()); !enabled {
				authFailed = false
				if isMCP {
					return fail(http.StatusNotFound, -32004, "ai_disabled", "MCP endpoint is disabled")
				}
				return fail(http.StatusNotFound, -32004, "ai_disabled", "AI 只读接口尚未启用：请先在工作台「AI 开放接口」页面创建只读访问密钥")
			}
		}
		w.Header().Set("WWW-Authenticate", `Bearer realm="folio-ai", error="invalid_token"`)
		return fail(http.StatusUnauthorized, -32001, "invalid_token", "Invalid read-only AI token")
	}

	// 1. Check static config.yaml MCP token (constant-time SHA-256 comparison)
	if staticConfigured {
		gotHash := sha256.Sum256([]byte(got))
		wantHash := sha256.Sum256([]byte(cfg.ReadOnlyToken))
		if subtle.ConstantTimeCompare(gotHash[:], wantHash[:]) == 1 {
			authFailed = false
			if s.mcpLimiter != nil {
				s.mcpLimiter.Clear(ip)
			}
			return true
		}
	}

	// 2. Check revocable DB read-only AI tokens
	if s.store != nil {
		tokenHash := security.HashToken(got)
		if rec, ok, err := s.store.FindActiveAITokenByHash(r.Context(), tokenHash); err == nil && ok && rec.Active {
			authFailed = false
			if s.mcpLimiter != nil {
				s.mcpLimiter.Clear(ip)
			}
			s.touchAITokenThrottled(rec.ID)
			return true
		}
		if !staticConfigured {
			if n, err := s.store.CountActiveAITokens(r.Context()); err == nil && n == 0 {
				authFailed = false
				if isMCP {
					return fail(http.StatusNotFound, -32004, "ai_disabled", "MCP endpoint is disabled")
				}
				return fail(http.StatusNotFound, -32004, "ai_disabled", "AI 只读接口尚未启用：请先在工作台「AI 开放接口」页面创建只读访问密钥")
			}
		}
	}

	if s.store != nil {
		cat := "ai_api"
		msg := "AI 只读接口鉴权失败（无效或已吊销令牌）"
		if isMCP {
			cat = "mcp"
			msg = "MCP 鉴权失败（无效只读令牌）"
		}
		s.store.AddSystemEvent(r.Context(), "warn", cat, msg, map[string]any{"ip": ip, "path": r.URL.Path})
	}
	w.Header().Set("WWW-Authenticate", `Bearer realm="folio-ai", error="invalid_token"`)
	return fail(http.StatusUnauthorized, -32001, "invalid_token", "Invalid or revoked AI read-only token")
}

// --- Public Request Base URL Helper ---

func isLoopbackCallbackHost(raw string) bool {
	if raw == "" {
		return true
	}
	hOnly := raw
	if h, _, err := net.SplitHostPort(raw); err == nil {
		hOnly = h
	}
	return hOnly == "127.0.0.1" || hOnly == "localhost" || hOnly == "::1"
}

func deriveRequestBaseURL(r *http.Request, trustedProxies []string) string {
	trusted := security.IsTrustedProxy(r.RemoteAddr, trustedProxies)
	host := ""
	if cand := strings.TrimSpace(r.Host); isValidCallbackHost(cand) {
		host = cand
	}
	// Only fall back to X-Forwarded-Host when r.Host is missing/loopback and peer is trusted,
	// preventing untrusted header reflection from poisoning discovery/OAuth URLs.
	if trusted && isLoopbackCallbackHost(host) {
		if cand := rightmostForwardedHeader(r, "X-Forwarded-Host"); isValidCallbackHost(cand) && !isLoopbackCallbackHost(cand) {
			host = cand
		}
	}
	if host == "" {
		host = "127.0.0.1:8787"
	}
	scheme := "http"
	if security.IsSecureRequest(r, trustedProxies) {
		scheme = "https"
	} else {
		hOnly := host
		if h, _, err := net.SplitHostPort(host); err == nil {
			hOnly = h
		}
		if hOnly != "127.0.0.1" && hOnly != "localhost" && hOnly != "::1" && net.ParseIP(hOnly) == nil {
			scheme = "https"
		}
	}
	return scheme + "://" + host
}

func (s *Server) requestBaseURL(r *http.Request) string {
	if s.cfgMgr != nil {
		appCfg := s.cfgMgr.Current().App
		if origin := normalizedPublicOrigin(appCfg.PublicURL); origin != "" {
			return origin
		}
		if origin := s.canonicalOriginForSecurityTxt(r); origin != "" {
			return origin
		}
		return deriveRequestBaseURL(r, appCfg.TrustedProxies)
	}
	return deriveRequestBaseURL(r, nil)
}

// --- AI Endpoint & Tool Catalog (Single Source of Truth) ---

type aiParamSpec struct {
	Name        string   `json:"name"`
	In          string   `json:"in"` // query | path
	Type        string   `json:"type"`
	Required    bool     `json:"required"`
	Default     string   `json:"default,omitempty"`
	Enum        []string `json:"enum,omitempty"`
	Description string   `json:"description"`
}

type aiEndpointSpec struct {
	ID               string        `json:"id"`
	ToolName         string        `json:"tool_name"`
	Category         string        `json:"category"`
	Title            string        `json:"title"`
	Summary          string        `json:"summary"`
	Method           string        `json:"method"`
	Path             string        `json:"path"`
	ExamplePath      string        `json:"example_path"`
	SupportsMarkdown bool          `json:"supports_markdown"`
	Recommended      bool          `json:"recommended,omitempty"`
	UseCases         []string      `json:"use_cases"`
	Params           []aiParamSpec `json:"params"`
}

func aiEndpointCatalog() []aiEndpointSpec {
	return []aiEndpointSpec{
		{
			ID:               "snapshot",
			ToolName:         "get_full_portfolio_snapshot",
			Category:         "核心持仓",
			Title:            "全量持仓与资产完整快照",
			Summary:          "单次调用获取全部未截断美股/ETF 持仓（含碎股、分券商批次、成本、盈亏、权重、基本面、ETF 费率）、现金与保证金、0-100 组合健康体检、X-Ray 穿透和 TWR/MWR/夏普收益归因。",
			Method:           "GET",
			Path:             "/api/ai/v1/snapshot",
			ExamplePath:      "/api/ai/v1/snapshot?include_tax_lots=1",
			SupportsMarkdown: true,
			Recommended:      true,
			UseCases: []string{
				"帮我全面体检一下当前美股持仓结构、集中度和风险",
				"分析我所有账户的持仓盈亏和行业分布，给出优化建议",
			},
			Params: []aiParamSpec{
				{Name: "include_tax_lots", In: "query", Type: "boolean", Default: "false", Description: "传 1 或 true 时附带每只标的的 HIFO 持仓税务批次"},
				{Name: "format", In: "query", Type: "string", Default: "json", Enum: []string{"json", "markdown"}, Description: "返回格式：json（默认）或 markdown（精简表格摘要）"},
			},
		},
		{
			ID:               "summary",
			ToolName:         "get_today_asset_summary",
			Category:         "核心持仓",
			Title:            "今日实时资产与涨跌总览",
			Summary:          "获取今日总资产、现金、证券市值、今日盈亏（美元与百分比）、累计浮盈亏、美股交易时段、各账户与保证金明细、今日领涨/领跌前 5 及全量持仓列表。",
			Method:           "GET",
			Path:             "/api/ai/v1/summary",
			ExamplePath:      "/api/ai/v1/summary",
			SupportsMarkdown: true,
			UseCases: []string{
				"我今天美股一共赚了还是亏了多少？谁涨得最多？",
				"查看我现在总净值、现金余额和各个券商的资金分布",
			},
			Params: []aiParamSpec{
				{Name: "format", In: "query", Type: "string", Default: "json", Enum: []string{"json", "markdown"}, Description: "返回格式：json（默认）或 markdown"},
			},
		},
		{
			ID:               "holdings",
			ToolName:         "get_holdings",
			Category:         "核心持仓",
			Title:            "持仓明细筛选与排序",
			Summary:          "按标的、券商过滤或按权重/今日盈亏/累计盈亏/市值排序查询美股与 ETF 持仓明细，支持附带 HIFO 税务批次。",
			Method:           "GET",
			Path:             "/api/ai/v1/holdings",
			ExamplePath:      "/api/ai/v1/holdings?sort_by=unrealized_pl&limit=50",
			SupportsMarkdown: true,
			UseCases: []string{
				"列出我持仓中浮亏最多和浮盈最多的股票",
				"只看我在 IBKR 或 Schwab 里的持仓明细",
			},
			Params: []aiParamSpec{
				{Name: "symbol", In: "query", Type: "string", Description: "可选：按股票/ETF 代码筛选，如 NVDA、VOO"},
				{Name: "broker", In: "query", Type: "string", Description: "可选：按券商筛选，如 schwab、ibkr、csv_manual"},
				{Name: "sort_by", In: "query", Type: "string", Default: "weight", Enum: []string{"weight", "day_change", "day_change_pct", "unrealized_pl", "market_value"}, Description: "排序字段"},
				{Name: "limit", In: "query", Type: "integer", Default: "500", Description: "最多返回条数（1–500，默认全部不截断）"},
				{Name: "include_tax_lots", In: "query", Type: "boolean", Default: "false", Description: "传 1 或 true 附带 HIFO 开放税务批次"},
				{Name: "format", In: "query", Type: "string", Default: "json", Enum: []string{"json", "markdown"}, Description: "返回格式：json（默认）或 markdown"},
			},
		},
		{
			ID:               "briefing",
			ToolName:         "get_daily_briefing",
			Category:         "组合诊断",
			Title:            "每日组合诊断简报",
			Summary:          "获取结构化的今日组合播报，包含核心亮点、风控警示、收益表现与集中度提醒。",
			Method:           "GET",
			Path:             "/api/ai/v1/briefing",
			ExamplePath:      "/api/ai/v1/briefing",
			SupportsMarkdown: true,
			UseCases: []string{
				"给我一份今天的投资组合早报/晚报",
				"今天组合有哪些需要注意的风险提醒？",
			},
			Params: []aiParamSpec{
				{Name: "format", In: "query", Type: "string", Default: "json", Enum: []string{"json", "markdown"}, Description: "返回格式：json（默认）或 markdown"},
			},
		},
		{
			ID:               "xray",
			ToolName:         "get_portfolio_xray",
			Category:         "组合诊断",
			Title:            "ETF 底层穿透与健康体检 (X-Ray)",
			Summary:          "将 ETF 拆解到底层重仓股，输出 GICS 行业分布、重叠暴露、0-100 健康评分及加权 ETF 费率与低费替代建议。",
			Method:           "GET",
			Path:             "/api/ai/v1/xray",
			ExamplePath:      "/api/ai/v1/xray",
			SupportsMarkdown: false,
			UseCases: []string{
				"穿透我买的 ETF 后，科技股和单只龙头股实际占比有多高？",
				"我每年给 ETF 交了多少管理费？有没有更便宜的替代品？",
			},
			Params: []aiParamSpec{
				{Name: "account", In: "query", Type: "string", Description: "可选：按脱敏账户标签过滤"},
			},
		},
		{
			ID:               "research",
			ToolName:         "get_symbol_research",
			Category:         "投研分析",
			Title:            "个股 / ETF 深度投研与 SEC 公告",
			Summary:          "查询任意美股或 ETF 的实时报价、确定性估值指标健康度、分析师目标价、最新 SEC EDGAR 官方公告（10-K/10-Q/8-K/Form 4）以及本人当前持仓摘要。",
			Method:           "GET",
			Path:             "/api/ai/v1/research/{symbol}",
			ExamplePath:      "/api/ai/v1/research/NVDA",
			SupportsMarkdown: false,
			UseCases: []string{
				"帮我查一下 NVDA 最新估值、分析师目标价和最近 SEC 公告",
				"看看我现在持有 VOO 的盈亏和基本面情况",
			},
			Params: []aiParamSpec{
				{Name: "symbol", In: "path", Type: "string", Required: true, Description: "美股或美股 ETF 代码（例如 NVDA、AAPL、VOO、BRK.B）"},
			},
		},
		{
			ID:               "tax_lots",
			ToolName:         "get_tax_lots_and_wash_sale",
			Category:         "税务与账本",
			Title:            "HIFO 税务批次与 30 天洗售扫描",
			Summary:          "查看持仓的每一笔开放税务批次（默认 HIFO 最高成本优先，可切 FIFO/AVG），并扫描税损收割机会及 IRS §1091 30 天洗售风险。",
			Method:           "GET",
			Path:             "/api/ai/v1/tax-lots",
			ExamplePath:      "/api/ai/v1/tax-lots?method=hifo",
			SupportsMarkdown: false,
			UseCases: []string{
				"按 HIFO 口径卖出哪些批次能最省税？有没有 30 天洗售风险？",
				"查一下我每笔买入的持仓时间是短期还是长期资本利得",
			},
			Params: []aiParamSpec{
				{Name: "method", In: "query", Type: "string", Default: "hifo", Enum: []string{"hifo", "fifo", "avg"}, Description: "成本法口径（默认 hifo）"},
				{Name: "symbol", In: "query", Type: "string", Description: "可选：按股票代码筛选"},
				{Name: "short_term_rate_pct", In: "query", Type: "number", Default: "20", Description: "可选：短期税率估算百分比（默认 CN NRA 20%）"},
				{Name: "long_term_rate_pct", In: "query", Type: "number", Default: "20", Description: "可选：长期税率估算百分比（默认 CN NRA 20%）"},
			},
		},
		{
			ID:               "dividends",
			ToolName:         "get_dividends_and_ledger",
			Category:         "税务与账本",
			Title:            "股息分红与近期交易流水",
			Summary:          "获取已真实到账现金股息、未来 45 天预计除息日历、预估股息率以及跨券商标准化成交与资金流水。",
			Method:           "GET",
			Path:             "/api/ai/v1/dividends",
			ExamplePath:      "/api/ai/v1/dividends?days=90&limit=30",
			SupportsMarkdown: false,
			UseCases: []string{
				"我今年一共收到多少分红？未来 45 天还有哪些股票要除息？",
				"回顾一下我最近 90 天的买卖成交记录",
			},
			Params: []aiParamSpec{
				{Name: "symbol", In: "query", Type: "string", Description: "可选：按股票代码筛选"},
				{Name: "days", In: "query", Type: "integer", Default: "90", Description: "流水回看天数（1–730，默认 90）"},
				{Name: "limit", In: "query", Type: "integer", Default: "30", Description: "返回最近流水条数（1–100，默认 30）"},
			},
		},
	}
}

// --- Public AI Discovery & Docs Endpoints ---

func (s *Server) handleLLMsTxt(w http.ResponseWriter, r *http.Request) {
	baseURL := s.requestBaseURL(r)
	catalog := aiEndpointCatalog()

	var b strings.Builder
	b.WriteString("# Folio Workstation v4 — Read-Only AI & MCP Portfolio Interface\n\n")
	b.WriteString("> Self-hosted US equity & ETF multi-broker portfolio workstation (Charles Schwab + Interactive Brokers). ")
	b.WriteString("This server exposes strictly READ-ONLY, account-sanitized portfolio data for AI assistants via both Streamable HTTP MCP and RESTful JSON/Markdown APIs.\n\n")

	b.WriteString("## Quick Connection Info\n\n")
	b.WriteString(fmt.Sprintf("- **Base URL**: `%s`\n", baseURL))
	b.WriteString(fmt.Sprintf("- **Streamable HTTP MCP Endpoint**: `POST %s/mcp`\n", baseURL))
	b.WriteString(fmt.Sprintf("- **OpenAPI 3.1 Schema**: `%s/api/ai/v1/openapi.json`\n", baseURL))
	b.WriteString(fmt.Sprintf("- **Machine-Readable Catalog**: `%s/api/ai/v1/catalog`\n", baseURL))
	b.WriteString("- **Authentication**: `Authorization: Bearer <READONLY_AI_TOKEN>` (create & revoke tokens in the web app under `/ai`).\n")
	b.WriteString("- **Safety Guarantees**: Read-only scope only. Cannot place/cancel orders, modify settings, or access broker secrets/raw account IDs.\n\n")

	b.WriteString("## Recommended First Call\n\n")
	b.WriteString(fmt.Sprintf("For a complete single-call portfolio overview (ALL holdings without truncation, cash, accounts, health score, X-Ray exposures, ETF fees, and TWR/MWR/Sharpe metrics):\n"))
	b.WriteString(fmt.Sprintf("- **REST**: `GET %s/api/ai/v1/snapshot` (add `?format=markdown` for a compact Markdown report, or `?include_tax_lots=1` for HIFO tax lots)\n", baseURL))
	b.WriteString("- **MCP Tool**: `get_full_portfolio_snapshot`\n\n")

	b.WriteString("## Read-Only REST API Endpoints\n\n")
	for _, ep := range catalog {
		b.WriteString(fmt.Sprintf("### %s (`%s %s%s`)\n", ep.Title, ep.Method, baseURL, ep.Path))
		b.WriteString(fmt.Sprintf("- **MCP Equivalent**: `%s`\n", ep.ToolName))
		b.WriteString(fmt.Sprintf("- **Description**: %s\n", ep.Summary))
		if len(ep.Params) > 0 {
			b.WriteString("- **Parameters**:\n")
			for _, p := range ep.Params {
				req := "optional"
				if p.Required {
					req = "required"
				}
				def := ""
				if p.Default != "" {
					def = ", default=" + p.Default
				}
				b.WriteString(fmt.Sprintf("  - `%s` (%s, %s, %s%s): %s\n", p.Name, p.In, p.Type, req, def, p.Description))
			}
		}
		b.WriteString(fmt.Sprintf("- **Example**: `curl -H \"Authorization: Bearer <TOKEN>\" \"%s%s\"`\n\n", baseURL, ep.ExamplePath))
	}

	b.WriteString("## Streamable HTTP MCP Protocol (`POST /mcp`)\n\n")
	b.WriteString("Supports JSON-RPC 2.0 methods: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.\n\n")
	b.WriteString("Example `mcpServers` config (Claude Desktop / Cursor / Windsurf / compatible MCP clients):\n\n")
	b.WriteString("```json\n")
	b.WriteString("{\n")
	b.WriteString("  \"mcpServers\": {\n")
	b.WriteString("    \"folio-portfolio\": {\n")
	b.WriteString("      \"type\": \"http\",\n")
	b.WriteString(fmt.Sprintf("      \"url\": \"%s/mcp\",\n", baseURL))
	b.WriteString("      \"headers\": {\n")
	b.WriteString("        \"Authorization\": \"Bearer <YOUR_READONLY_AI_TOKEN>\"\n")
	b.WriteString("      }\n")
	b.WriteString("    }\n")
	b.WriteString("  }\n")
	b.WriteString("}\n")
	b.WriteString("```\n")

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(b.String()))
}

func (s *Server) handleAIOpenAPI(w http.ResponseWriter, r *http.Request) {
	baseURL := s.requestBaseURL(r)
	catalog := aiEndpointCatalog()

	paths := make(map[string]any, len(catalog))
	for _, ep := range catalog {
		params := make([]map[string]any, 0, len(ep.Params))
		for _, p := range ep.Params {
			schema := map[string]any{"type": p.Type}
			if len(p.Enum) > 0 {
				schema["enum"] = p.Enum
			}
			if p.Default != "" {
				switch p.Type {
				case "boolean":
					schema["default"] = p.Default == "true"
				case "integer":
					if v, err := strconv.Atoi(p.Default); err == nil {
						schema["default"] = v
					}
				case "number":
					if v, err := strconv.ParseFloat(p.Default, 64); err == nil {
						schema["default"] = v
					}
				default:
					schema["default"] = p.Default
				}
			}
			params = append(params, map[string]any{
				"name":        p.Name,
				"in":          p.In,
				"required":    p.Required,
				"description": p.Description,
				"schema":      schema,
			})
		}

		content := map[string]any{
			"application/json": map[string]any{
				"schema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"ok":   map[string]any{"type": "boolean"},
						"data": map[string]any{"type": "object"},
					},
				},
			},
		}
		if ep.SupportsMarkdown {
			content["text/markdown"] = map[string]any{
				"schema": map[string]any{"type": "string"},
			}
		}

		op := map[string]any{
			"operationId": ep.ToolName,
			"summary":     ep.Title,
			"description": ep.Summary,
			"tags":        []string{ep.Category},
			"parameters":  params,
			"responses": map[string]any{
				"200": map[string]any{
					"description": "Success",
					"content":     content,
				},
				"401": map[string]any{
					"description": "Missing, invalid, or revoked Bearer token",
				},
				"404": map[string]any{
					"description": "Read-only AI API is disabled (no active AI token configured)",
				},
				"429": map[string]any{
					"description": "Rate limit exceeded",
				},
			},
		}
		paths[ep.Path] = map[string]any{
			strings.ToLower(ep.Method): op,
		}
	}

	doc := map[string]any{
		"openapi": "3.1.0",
		"info": map[string]any{
			"title":       "Folio Workstation v4 — Read-Only AI Portfolio API",
			"version":     appVersion,
			"description": "Strictly read-only US equity & ETF portfolio API for AI assistants (ChatGPT Custom GPT Actions, Coze, Dify, Claude, Cursor, scripts). All responses are account-ID sanitized and isolated from trading/write operations.",
		},
		"servers": []map[string]any{
			{"url": baseURL, "description": "Current Folio Workstation Server"},
		},
		"security": []map[string]any{
			{"BearerAuth": []string{}},
		},
		"components": map[string]any{
			"securitySchemes": map[string]any{
				"BearerAuth": map[string]any{
					"type":         "http",
					"scheme":       "bearer",
					"bearerFormat": "Folio Read-Only AI Token (flk_ro_...)",
					"description":  "Create and revoke read-only tokens in Folio Workstation -> /ai",
				},
			},
		},
		"paths": paths,
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(doc)
}

func (s *Server) handleAICatalog(w http.ResponseWriter, r *http.Request) {
	baseURL := s.requestBaseURL(r)
	WriteOK(w, http.StatusOK, map[string]any{
		"server":       "folio-workstation",
		"version":      appVersion,
		"base_url":     baseURL,
		"mcp_url":      baseURL + "/mcp",
		"llms_txt_url": baseURL + "/llms.txt",
		"openapi_url":  baseURL + "/api/ai/v1/openapi.json",
		"auth_scheme":  "Authorization: Bearer <token>",
		"endpoints":    aiEndpointCatalog(),
		"mcp_tools":    mcpReadOnlyTools(),
	})
}

// --- Read-Only AI REST API Endpoints (/api/ai/v1/*) ---

func wantsMarkdown(r *http.Request) bool {
	f := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if f == "md" || f == "markdown" {
		return true
	}
	if f == "json" {
		return false
	}
	return strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/markdown")
}

func parseQueryBool(r *http.Request, key string) bool {
	v := strings.ToLower(strings.TrimSpace(r.URL.Query().Get(key)))
	return v == "1" || v == "true" || v == "yes" || v == "on"
}

func (s *Server) aiCacheTTL(active, offMarket time.Duration) time.Duration {
	if s.isOffMarketNow() {
		return offMarket
	}
	return active
}

func (s *Server) handleAISnapshot(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	includeLots := parseQueryBool(r, "include_tax_lots")
	var ver int64
	if s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	ttl := s.aiCacheTTL(10*time.Second, 30*time.Second)
	if wantsMarkdown(r) {
		cacheKey := fmt.Sprintf("ai-snap:md:%v", includeLots)
		s.writeServerCachedMarkdownEndpointVersioned(w, r, cacheKey, ttl, ver, true, func(ctx context.Context) (string, error) {
			data, err := s.mcpFullPortfolioSnapshotMode(ctx, includeLots, false)
			if err != nil {
				return "", err
			}
			return renderSnapshotMarkdown(data, false), nil
		}, func(err error) {
			slog.Error("ai snapshot failed", "err", err)
			WriteError(w, http.StatusInternalServerError, "ai_snapshot_error", "获取组合快照失败")
		})
		return
	}
	cacheKey := fmt.Sprintf("ai-snap:%v", includeLots)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, true, func(ctx context.Context) (any, error) {
		return s.mcpFullPortfolioSnapshotMode(ctx, includeLots, false)
	}, func(err error) {
		slog.Error("ai snapshot failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ai_snapshot_error", "获取组合快照失败")
	})
}

func (s *Server) handleAISummary(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	var ver int64
	if s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	ttl := s.aiCacheTTL(10*time.Second, 30*time.Second)
	if wantsMarkdown(r) {
		s.writeServerCachedMarkdownEndpointVersioned(w, r, "ai-summary:md", ttl, ver, true, func(ctx context.Context) (string, error) {
			data, err := s.mcpTodayAssetSummaryMode(ctx, false)
			if err != nil {
				return "", err
			}
			return renderSummaryMarkdown(data), nil
		}, func(err error) {
			slog.Error("ai summary failed", "err", err)
			WriteError(w, http.StatusInternalServerError, "ai_summary_error", "获取今日资产总览失败")
		})
		return
	}
	s.writeServerCachedNoStoreEndpointVersioned(w, r, "ai-summary", ttl, ver, true, func(ctx context.Context) (any, error) {
		return s.mcpTodayAssetSummaryMode(ctx, false)
	}, func(err error) {
		slog.Error("ai summary failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ai_summary_error", "获取今日资产总览失败")
	})
}

func (s *Server) handleAIHoldings(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	q := r.URL.Query()
	sym := strings.TrimSpace(q.Get("symbol"))
	brk := strings.TrimSpace(q.Get("broker"))
	sortBy := strings.TrimSpace(q.Get("sort_by"))
	limit, _ := strconv.Atoi(strings.TrimSpace(q.Get("limit")))
	if limit <= 0 || limit > 500 {
		limit = 500
	}
	includeLots := parseQueryBool(r, "include_tax_lots")

	var ver int64
	if s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	ttl := s.aiCacheTTL(10*time.Second, 30*time.Second)
	if wantsMarkdown(r) {
		cacheKey := fmt.Sprintf("ai-hold:md:%s:%s:%s:%d:%v", sym, brk, sortBy, limit, includeLots)
		s.writeServerCachedMarkdownEndpointVersioned(w, r, cacheKey, ttl, ver, true, func(ctx context.Context) (string, error) {
			data, err := s.mcpHoldingsMode(ctx, sym, brk, sortBy, limit, includeLots, false)
			if err != nil {
				return "", err
			}
			return renderHoldingsMarkdown(data), nil
		}, func(err error) {
			slog.Error("ai holdings failed", "err", err)
			WriteError(w, http.StatusInternalServerError, "ai_holdings_error", "获取持仓明细失败")
		})
		return
	}
	cacheKey := fmt.Sprintf("ai-hold:%s:%s:%s:%d:%v", sym, brk, sortBy, limit, includeLots)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, ttl, ver, true, func(ctx context.Context) (any, error) {
		return s.mcpHoldingsMode(ctx, sym, brk, sortBy, limit, includeLots, false)
	}, func(err error) {
		slog.Error("ai holdings failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ai_holdings_error", "获取持仓明细失败")
	})
}

func (s *Server) handleAIBriefing(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	var ver int64
	if s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	ttl := s.aiCacheTTL(15*time.Second, 60*time.Second)
	if wantsMarkdown(r) {
		s.writeServerCachedMarkdownEndpointVersioned(w, r, "ai-briefing:md", ttl, ver, true, func(ctx context.Context) (string, error) {
			brief, err := s.labSvc.Briefing(ctx, false, "", false)
			if err != nil {
				return "", err
			}
			return renderBriefingMarkdown(brief), nil
		}, func(err error) {
			slog.Error("ai briefing failed", "err", err)
			WriteError(w, http.StatusInternalServerError, "ai_briefing_error", "生成组合简报失败")
		})
		return
	}
	s.writeServerCachedNoStoreEndpointVersioned(w, r, "ai-briefing", ttl, ver, true, func(ctx context.Context) (any, error) {
		return s.labSvc.Briefing(ctx, false, "", false)
	}, func(err error) {
		slog.Error("ai briefing failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ai_briefing_error", "生成组合简报失败")
	})
}

func (s *Server) handleAIXRay(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	account := strings.TrimSpace(r.URL.Query().Get("account"))
	var ver int64
	if s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("ai-xray:%s", account)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, s.aiCacheTTL(20*time.Second, 60*time.Second), ver, true, func(ctx context.Context) (any, error) {
		pf, funds, err := s.loadAIPortfolioAndFunds(ctx, false)
		if err != nil {
			return nil, err
		}
		return domain.ComputeXRay(pf, funds, account), nil
	}, func(err error) {
		slog.Error("ai xray failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ai_xray_error", "获取组合 X-Ray 失败")
	})
}

func (s *Server) handleAIResearch(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	sym, err := domain.ValidateSymbol(strings.TrimSpace(r.PathValue("symbol")))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
		return
	}
	var ver int64
	if s.engine != nil {
		ver = s.engine.CacheVersion()
	}
	cacheKey := fmt.Sprintf("ai-res:%s", sym)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, s.aiCacheTTL(15*time.Second, 60*time.Second), ver, true, func(ctx context.Context) (any, error) {
		return s.mcpSymbolResearchMode(ctx, sym, false)
	}, func(err error) {
		if strings.Contains(err.Error(), "invalid US ticker") {
			WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
			return
		}
		slog.Error("ai research failed", "symbol", sym, "err", err)
		WriteError(w, http.StatusBadGateway, "ai_research_error", "获取个股投研数据失败")
	})
}

func (s *Server) handleAITaxLots(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	q := r.URL.Query()
	method := strings.TrimSpace(q.Get("method"))
	sym := strings.TrimSpace(q.Get("symbol"))
	var stRatePtr, ltRatePtr *float64
	if rawST := strings.TrimSpace(q.Get("short_term_rate_pct")); rawST != "" {
		v, ok := parseOptionalFloatRange(rawST, 0, 0.0, 55.0)
		if !ok {
			WriteError(w, http.StatusBadRequest, "invalid_tax_rate", "短期税率 short_term_rate_pct 须为 0%–55% 之间的有效数字")
			return
		}
		stRatePtr = &v
	}
	if rawLT := strings.TrimSpace(q.Get("long_term_rate_pct")); rawLT != "" {
		v, ok := parseOptionalFloatRange(rawLT, 0, 0.0, 35.0)
		if !ok {
			WriteError(w, http.StatusBadRequest, "invalid_tax_rate", "长期税率 long_term_rate_pct 须为 0%–35% 之间的有效数字")
			return
		}
		ltRatePtr = &v
	}
	var ver int64
	if s.engine != nil {
		ver = s.engine.LedgerVersion()
	}
	cacheKey := fmt.Sprintf("ai-lots:%s:%s:%s:%s", method, sym, strings.TrimSpace(q.Get("short_term_rate_pct")), strings.TrimSpace(q.Get("long_term_rate_pct")))
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, s.aiCacheTTL(20*time.Second, 60*time.Second), ver, true, func(ctx context.Context) (any, error) {
		return s.mcpTaxLotsAndWashSaleMode(ctx, method, sym, stRatePtr, ltRatePtr, false)
	}, func(err error) {
		if isSafeAIToolClientError(err) {
			WriteError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		slog.Error("ai tax lots failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ai_tax_lots_error", "获取税务批次失败")
	})
}

func (s *Server) handleAIDividends(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeReadOnlyAI(w, r, false) {
		return
	}
	q := r.URL.Query()
	sym := strings.TrimSpace(q.Get("symbol"))
	days, _ := strconv.Atoi(strings.TrimSpace(q.Get("days")))
	limit, _ := strconv.Atoi(strings.TrimSpace(q.Get("limit")))
	var ver int64
	if s.engine != nil {
		ver = s.engine.LedgerVersion()
	}
	cacheKey := fmt.Sprintf("ai-div:%s:%d:%d", sym, days, limit)
	s.writeServerCachedNoStoreEndpointVersioned(w, r, cacheKey, s.aiCacheTTL(20*time.Second, 60*time.Second), ver, true, func(ctx context.Context) (any, error) {
		return s.mcpDividendsAndLedgerMode(ctx, sym, days, limit, false)
	}, func(err error) {
		if strings.Contains(err.Error(), "invalid symbol") {
			WriteError(w, http.StatusBadRequest, "invalid_symbol", err.Error())
			return
		}
		slog.Error("ai dividends failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "ai_dividends_error", "获取股息与流水失败")
	})
}

// --- Management & Playground Handlers (/api/v1/ai/*) ---

func (s *Server) handleAIOverview(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	baseURL := s.requestBaseURL(r)
	catalog := aiEndpointCatalog()
	tools := mcpReadOnlyTools()

	if id.IsDemo {
		WriteOK(w, http.StatusOK, map[string]any{
			"is_demo":                 true,
			"enabled":                 false,
			"static_token_configured": false,
			"active_token_count":      0,
			"base_url":                baseURL,
			"mcp_url":                 baseURL + "/mcp",
			"llms_txt_url":            baseURL + "/llms.txt",
			"openapi_url":             baseURL + "/api/ai/v1/openapi.json",
			"catalog_url":             baseURL + "/api/ai/v1/catalog",
			"tokens":                  []sqlite.AITokenRecord{},
			"endpoints":               catalog,
			"mcp_tools":               tools,
		})
		return
	}

	enabled, staticConfigured, activeCount := s.aiReadOnlyEnabled(r.Context())
	var tokens []sqlite.AITokenRecord
	if s.store != nil {
		if list, err := s.store.ListAITokens(r.Context()); err == nil {
			tokens = list
		}
	}
	if tokens == nil {
		tokens = []sqlite.AITokenRecord{}
	}

	WriteOK(w, http.StatusOK, map[string]any{
		"is_demo":                 false,
		"enabled":                 enabled,
		"static_token_configured": staticConfigured,
		"active_token_count":      activeCount,
		"base_url":                baseURL,
		"mcp_url":                 baseURL + "/mcp",
		"llms_txt_url":            baseURL + "/llms.txt",
		"openapi_url":             baseURL + "/api/ai/v1/openapi.json",
		"catalog_url":             baseURL + "/api/ai/v1/catalog",
		"tokens":                  tokens,
		"endpoints":               catalog,
		"mcp_tools":               tools,
	})
}

func (s *Server) handleCreateAIToken(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name        string `json:"name"`
		ExpiresDays int    `json:"expires_days"`
	}
	if err := DecodeJSON(r, 16*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}

	name := strings.TrimSpace(body.Name)
	if name == "" {
		name = "我的 AI 助手"
	}
	if len([]rune(name)) > 64 {
		WriteError(w, http.StatusBadRequest, "invalid_name", "密钥备注名称不能超过 64 个字符")
		return
	}
	if body.ExpiresDays < 0 || body.ExpiresDays > 3650 {
		WriteError(w, http.StatusBadRequest, "invalid_expiry", "有效期天数须在 0（永不过期）至 3650 天之间")
		return
	}

	if s.store == nil {
		WriteError(w, http.StatusServiceUnavailable, "store_unavailable", "数据库未就绪")
		return
	}
	if activeCount, err := s.store.CountActiveAITokens(r.Context()); err == nil && activeCount >= aiMaxActiveTokens {
		WriteError(w, http.StatusConflict, "token_limit_reached", fmt.Sprintf("最多同时保留 %d 枚有效 AI 密钥，请先吊销不再使用的旧密钥", aiMaxActiveTokens))
		return
	}

	tokID, err := security.RandomTokenHex(12)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "token_gen_error", "生成密钥 ID 失败")
		return
	}
	rawSecret, err := security.RandomTokenHex(24)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "token_gen_error", "生成高熵密钥失败")
		return
	}
	plaintext := aiTokenPrefixTag + rawSecret
	prefix := plaintext[:15] + "..."
	now := time.Now().UTC()
	expiresAt := ""
	if body.ExpiresDays > 0 {
		expiresAt = now.Add(time.Duration(body.ExpiresDays) * 24 * time.Hour).Format(time.RFC3339)
	}

	rec := sqlite.AITokenRecord{
		ID:          "ait_" + tokID,
		Name:        name,
		TokenPrefix: prefix,
		TokenHash:   security.HashToken(plaintext),
		Scopes:      "readonly",
		CreatedAt:   now.Format(time.RFC3339),
		ExpiresAt:   expiresAt,
		Active:      true,
	}
	if err := s.store.CreateAIToken(r.Context(), rec); err != nil {
		slog.Error("create ai token failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "token_create_error", "保存 AI 只读密钥失败")
		return
	}
	s.store.AddSystemEvent(r.Context(), "info", "ai_api", fmt.Sprintf("已创建只读 AI 访问密钥「%s」(%s)", rec.Name, rec.TokenPrefix), map[string]any{
		"token_id":     rec.ID,
		"expires_days": body.ExpiresDays,
	})

	WriteOK(w, http.StatusCreated, map[string]any{
		"token":           rec,
		"plaintext_token": plaintext,
	})
}

func (s *Server) handleRevokeAIToken(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" || len(id) > 64 {
		WriteError(w, http.StatusBadRequest, "invalid_id", "无效的密钥 ID")
		return
	}
	if s.store == nil {
		WriteError(w, http.StatusServiceUnavailable, "store_unavailable", "数据库未就绪")
		return
	}
	changed, err := s.store.RevokeAIToken(r.Context(), id)
	if err != nil {
		slog.Error("revoke ai token failed", "id", id, "err", err)
		WriteError(w, http.StatusInternalServerError, "token_revoke_error", "吊销 AI 密钥失败")
		return
	}
	if !changed {
		WriteError(w, http.StatusNotFound, "not_found", "该密钥不存在或已被吊销")
		return
	}
	s.aiTokenTouchMu.Lock()
	delete(s.aiTokenLastTouch, id)
	s.aiTokenTouchMu.Unlock()
	s.store.AddSystemEvent(r.Context(), "warn", "ai_api", fmt.Sprintf("已吊销只读 AI 访问密钥 %s", id), map[string]any{"token_id": id})
	WriteOK(w, http.StatusOK, map[string]any{
		"revoked": true,
		"id":      id,
	})
}

func (s *Server) handleAIPlayground(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Tool   string          `json:"tool"`
		Args   json.RawMessage `json:"args"`
		Format string          `json:"format"`
	}
	if err := DecodeJSON(r, 32*1024, &body); err != nil {
		WriteDecodeJSONError(w, err)
		return
	}
	toolName := strings.TrimSpace(body.Tool)
	if !isReadOnlyAITool(toolName) {
		WriteError(w, http.StatusBadRequest, "invalid_tool", "不支持的 AI 只读工具名称")
		return
	}

	id := GetIdentity(r)
	started := time.Now()
	result, err := s.executeReadOnlyAITool(r.Context(), toolName, body.Args, id.IsDemo)
	elapsedMs := time.Since(started).Milliseconds()
	if err != nil {
		if isSafeAIToolClientError(err) {
			WriteError(w, http.StatusBadRequest, "playground_error", err.Error())
			return
		}
		slog.Warn("ai playground execution failed", "tool", toolName, "is_demo", id.IsDemo, "err", err)
		WriteError(w, http.StatusInternalServerError, "playground_error", "AI 只读工具执行失败，请稍后重试")
		return
	}

	md := ""
	switch toolName {
	case "get_full_portfolio_snapshot":
		if m, ok := result.(map[string]any); ok {
			md = renderSnapshotMarkdown(m, id.IsDemo)
		}
	case "get_today_asset_summary":
		if m, ok := result.(map[string]any); ok {
			md = renderSummaryMarkdown(m)
		}
	case "get_holdings":
		if m, ok := result.(map[string]any); ok {
			md = renderHoldingsMarkdown(m)
		}
	case "get_daily_briefing":
		if br, ok := result.(lab.PortfolioBriefing); ok {
			md = renderBriefingMarkdown(br)
		}
	}

	WriteOK(w, http.StatusOK, map[string]any{
		"tool":        toolName,
		"is_demo":     id.IsDemo,
		"duration_ms": elapsedMs,
		"result":      result,
		"markdown":    md,
	})
}

func (s *Server) handleAIMarkdownSnapshot(w http.ResponseWriter, r *http.Request) {
	id := GetIdentity(r)
	includeLots := parseQueryBool(r, "include_tax_lots")
	data, err := s.mcpFullPortfolioSnapshotMode(r.Context(), includeLots, id.IsDemo)
	if err != nil {
		slog.Error("ai markdown snapshot failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "snapshot_error", "生成持仓 Markdown 失败")
		return
	}
	md := renderSnapshotMarkdown(data, id.IsDemo)
	WriteOK(w, http.StatusOK, map[string]any{
		"is_demo":  id.IsDemo,
		"as_of":    data["as_of"],
		"markdown": md,
	})
}

// --- Compact AI-Friendly Markdown Renderers ---

func writeMarkdownResponse(w http.ResponseWriter, md string) {
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(md))
}

func fmtSignedUSD(v float64) string {
	if v > 0 {
		return fmt.Sprintf("+$%.2f", v)
	}
	if v < 0 {
		return fmt.Sprintf("-$%.2f", -v)
	}
	return "$0.00"
}

func fmtSignedPct(v float64) string {
	if v > 0 {
		return fmt.Sprintf("+%.2f%%", v)
	}
	return fmt.Sprintf("%.2f%%", v)
}

func fmtOptPrice(v *float64) string {
	if v == nil {
		return "-"
	}
	return fmt.Sprintf("$%.2f", *v)
}

func fmtOptPct(v *float64) string {
	if v == nil {
		return "-"
	}
	return fmt.Sprintf("%.2f%%", *v)
}

func asOptFloat(v any) *float64 {
	switch x := v.(type) {
	case *float64:
		return x
	case float64:
		val := x
		return &val
	default:
		return nil
	}
}

func fmtOptSignedPct(v *float64) string {
	if v == nil {
		return "-"
	}
	return fmtSignedPct(*v)
}

func fmtOptSignedUSD(v *float64) string {
	if v == nil {
		return "-"
	}
	return fmtSignedUSD(*v)
}

func renderHoldingsTable(b *strings.Builder, rows []mcpHoldingRow) {
	b.WriteString("| 代码 | 名称 | 类型 | 券商 | 股数 | 现价 | 均价 | 市值 | 权重 | 今日涨跌 | 累计浮盈亏 | 股息率 |\n")
	b.WriteString("| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n")
	for _, h := range rows {
		name := h.CNName
		if name == "" {
			name = h.Name
		}
		name = strings.ReplaceAll(name, "|", "/")
		qty := h.QuantityText
		if qty == "" {
			qty = strconv.FormatFloat(h.Quantity, 'f', -1, 64)
		}
		brokers := strings.Join(h.Brokers, "/")
		if brokers == "" {
			brokers = "-"
		}
		b.WriteString(fmt.Sprintf("| %s | %s | %s | %s | %s | %s | $%.2f | %s | %s | %s (%s) | %s (%s) | %s |\n",
			h.Symbol,
			name,
			h.AssetType,
			brokers,
			qty,
			fmtOptPrice(h.LastPrice),
			h.AvgCost,
			fmtOptPrice(h.MarketValue),
			fmtOptPct(h.WeightPct),
			fmtOptSignedUSD(h.DayChange),
			fmtOptSignedPct(h.DayChangePct),
			fmtOptSignedUSD(h.UnrealizedPL),
			fmtOptSignedPct(h.UnrealizedPct),
			fmtOptPct(h.DividendYieldPct),
		))
	}
}

func renderSnapshotMarkdown(data map[string]any, isDemo bool) string {
	var b strings.Builder
	title := "# 美股投资组合实时持仓快照（Folio Workstation）"
	if isDemo {
		title = "# 美股投资组合演示快照（Folio Workstation Demo）"
	}
	b.WriteString(title + "\n\n")
	b.WriteString(fmt.Sprintf("- **快照时间**: %v (%v)\n", data["as_of"], data["market_session_label"]))
	if sum, ok := data["summary"].(map[string]any); ok {
		tot, _ := sum["total_assets"].(float64)
		mv, _ := sum["market_value"].(float64)
		cash, _ := sum["cash"].(float64)
		day, _ := sum["day_change"].(float64)
		dayPct := asOptFloat(sum["day_change_pct"])
		upl := asOptFloat(sum["unrealized_pl"])
		upct := asOptFloat(sum["unrealized_pct"])
		cnt, _ := sum["positions_count"].(int)
		divEst, _ := sum["annual_dividend_est"].(float64)
		yld, _ := sum["portfolio_yield_pct"].(float64)
		top5, _ := sum["top5_concentration"].(float64)
		b.WriteString(fmt.Sprintf("- **总资产**: $%.2f（证券市值 $%.2f + 现金 $%.2f）\n", tot, mv, cash))
		b.WriteString(fmt.Sprintf("- **今日盈亏**: %s (%s) · **累计浮盈亏**: %s (%s)\n", fmtSignedUSD(day), fmtOptSignedPct(dayPct), fmtOptSignedUSD(upl), fmtOptSignedPct(upct)))
		b.WriteString(fmt.Sprintf("- **持仓数量**: %d 只 · **前 5 集中度**: %.1f%% · **预估年股息**: $%.2f (%.2f%%)\n", cnt, top5, divEst, yld))
	}
	if hc, ok := data["health_check"].(*domain.PortfolioHealthCheck); ok && hc != nil {
		b.WriteString(fmt.Sprintf("- **组合健康度体检**: %d / 100 (%s)\n", hc.Score, hc.Grade))
	}
	if fs, ok := data["fee_summary"].(*domain.XRayFeeSummary); ok && fs != nil && fs.ETFMarketValue > 0 {
		b.WriteString(fmt.Sprintf("- **ETF 费率透视**: 加权费率 %.3f%% · 预估年管理费 $%.2f\n", fs.WeightedETFExpensePct, fs.EstAnnualFeeUSD))
	}

	if rows, ok := data["holdings"].([]mcpHoldingRow); ok && len(rows) > 0 {
		b.WriteString(fmt.Sprintf("\n## 全部持仓明细（共 %d 只）\n\n", len(rows)))
		renderHoldingsTable(&b, rows)
	}
	if sectors, ok := data["xray_sectors"].([]domain.XRaySector); ok && len(sectors) > 0 {
		b.WriteString("\n## GICS 行业暴露（穿透 ETF 后）\n\n")
		limit := len(sectors)
		if limit > 8 {
			limit = 8
		}
		for _, sec := range sectors[:limit] {
			b.WriteString(fmt.Sprintf("- **%s**: %.1f%% ($%.2f)\n", sec.Sector, sec.WeightPct, sec.Amount))
		}
	}
	b.WriteString("\n---\n*由 Folio Workstation 只读 AI 接口自动脱敏生成，不含原始券商账号与密钥。*\n")
	return b.String()
}

func renderSummaryMarkdown(data map[string]any) string {
	var b strings.Builder
	b.WriteString("# 今日美股资产与盈亏总览\n\n")
	b.WriteString(fmt.Sprintf("- **时间**: %v (%v)\n", data["as_of"], data["market_session_label"]))
	tot, _ := data["total_assets"].(float64)
	mv, _ := data["market_value"].(float64)
	cash, _ := data["cash"].(float64)
	day, _ := data["day_change"].(float64)
	dayPct := asOptFloat(data["day_change_pct"])
	upl := asOptFloat(data["unrealized_pl"])
	upct := asOptFloat(data["unrealized_pct"])
	b.WriteString(fmt.Sprintf("- **总资产**: $%.2f · **证券市值**: $%.2f · **现金**: $%.2f\n", tot, mv, cash))
	b.WriteString(fmt.Sprintf("- **今日盈亏**: %s (%s) · **累计浮盈亏**: %s (%s)\n", fmtSignedUSD(day), fmtOptSignedPct(dayPct), fmtOptSignedUSD(upl), fmtOptSignedPct(upct)))
	if rows, ok := data["holdings"].([]mcpHoldingRow); ok && len(rows) > 0 {
		b.WriteString(fmt.Sprintf("\n## 当前持仓（%d 只）\n\n", len(rows)))
		renderHoldingsTable(&b, rows)
	}
	return b.String()
}

func renderHoldingsMarkdown(data map[string]any) string {
	var b strings.Builder
	b.WriteString("# 美股持仓明细\n\n")
	tot, _ := data["total_assets"].(float64)
	mv, _ := data["market_value"].(float64)
	cash, _ := data["cash"].(float64)
	b.WriteString(fmt.Sprintf("- **总资产**: $%.2f · **证券市值**: $%.2f · **现金**: $%.2f\n\n", tot, mv, cash))
	if rows, ok := data["holdings"].([]mcpHoldingRow); ok && len(rows) > 0 {
		renderHoldingsTable(&b, rows)
	} else {
		b.WriteString("暂无符合筛选条件的持仓。\n")
	}
	return b.String()
}

func renderBriefingMarkdown(br lab.PortfolioBriefing) string {
	var b strings.Builder
	b.WriteString("# 每日组合诊断简报\n\n")
	if br.GeneratedAt != "" {
		b.WriteString(fmt.Sprintf("- **生成时间**: %s（%s）\n\n", br.GeneratedAt, br.MarketSession))
	}
	if br.Headline != "" {
		b.WriteString(fmt.Sprintf("> %s\n\n", br.Headline))
	}
	for _, sec := range br.Sections {
		if sec.Title != "" {
			b.WriteString(fmt.Sprintf("## %s\n\n", sec.Title))
		}
		for _, bullet := range sec.Bullets {
			b.WriteString(fmt.Sprintf("- %s\n", bullet))
		}
		b.WriteString("\n")
	}
	return b.String()
}
