package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	_ "time/tzdata" // Embed full IANA tzdata so Asia/Shanghai & America/New_York work everywhere

	"folio/internal/adapters/ibkr"
	"folio/internal/adapters/moomoo"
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
	"folio/internal/httpapi"
	"folio/internal/security"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

type runtimeBundle struct {
	cfgMgr    *config.Manager
	store     *sqlite.Store
	clock     *domain.MarketClock
	keys      *security.KeyRing
	schwabCli *schwab.Client
	ibkrCli   *ibkr.Client
	moomooCli *moomoo.RestClient
	registry  *broker.Registry
	hub       *stream.Hub
	metrics   *metrics.Collector
	authSvc   *auth.Service
	demoSvc   *demo.Service
	quoteSvc  *quotes.Service
	coalescer *quotes.Coalescer
	insightSv *insights.Service
	ledgerSvc *ledger.Service
	engine    *syncengine.Engine
	tradeSvc  *trading.Service
	alertSvc  *alerts.Service
	labSvc    *lab.Service
	streamer  *schwab.Streamer
	sched     *scheduler.Scheduler
	bgMu      *sync.Mutex
	bgClosed  *bool
	bgCtx     context.Context
	bgCancel  context.CancelFunc
	bgWG      *sync.WaitGroup
}

func buildRuntime(cfgPath string, mockMode bool) (*runtimeBundle, error) {
	baseCfg, err := config.Load(cfgPath, mockMode)
	if err != nil {
		return nil, err
	}
	cfgMgr := config.NewManager(baseCfg, mockMode)

	dbPath := filepath.Join(baseCfg.App.DataDir, "folio.db")
	store, err := sqlite.Open(dbPath)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	if overrides, err := store.GetRuntimeSettings(context.Background()); err == nil && len(overrides) > 0 {
		if merged, _, vErr := config.ValidateAndApplyOverrides(baseCfg, overrides, nil); vErr == nil {
			cfgMgr.ReplaceCurrent(merged)
		} else {
			slog.Warn("apply runtime settings overrides failed", "err", vErr)
		}
	}

	effectiveCfg := cfgMgr.Current()
	configureLogging(effectiveCfg.App.LogLevel)
	if effectiveCfg.Web.AuthEnabled() {
		effHash := effectiveCfg.Web.EffectivePasswordHash()
		if !strings.HasPrefix(effHash, "$argon2id$") {
			slog.Warn("legacy password hash format detected; migrate to Argon2id via `folio hash-password`")
		}
		if strings.TrimSpace(effectiveCfg.App.PublicURL) == "" {
			slog.Warn("app.public_url is unset while auth is enabled; configure it to prevent Host/X-Forwarded-Host reflection in AI discovery and OAuth callbacks")
		}
		pwdDigest := security.HashToken(effHash)
		prevDigest, hasPrev, mErr := store.GetSystemMeta(context.Background(), "_auth_pwd_digest")
		if mErr == nil {
			if hasPrev && prevDigest != "" && prevDigest != pwdDigest {
				_ = store.RevokeAllSessions(context.Background())
				slog.Info("owner password hash changed; existing web sessions revoked")
			}
			if !hasPrev || prevDigest != pwdDigest {
				_ = store.SetSystemMeta(context.Background(), "_auth_pwd_digest", pwdDigest)
			}
		}
	}

	keys, err := security.LoadOrCreateKeyRing(baseCfg.App.DataDir)
	if err != nil {
		_ = store.Close()
		return nil, err
	}

	bgCtx, bgCancel := context.WithCancel(context.Background())
	bgWG := &sync.WaitGroup{}
	bgMu := &sync.Mutex{}
	bgClosed := new(bool)

	clock := domain.NewMarketClock()
	schwabCli := schwab.NewClient(cfgMgr, store, keys)
	ibkrCli := ibkr.NewClient(cfgMgr)
	ibkrCli.AttachTokenStore(store, keys)
	moomooCli := moomoo.NewRestClient(cfgMgr)
	registry := broker.NewRegistry(schwabCli, ibkrCli)
	hub := stream.NewHub()
	col := metrics.New()

	authSvc := auth.NewService(cfgMgr, store)
	authSvc.AttachKeyRing(keys)
	demoSvc := demo.NewService(cfgMgr, clock, moomooCli)
	quoteSvc := quotes.NewService(cfgMgr, store, clock, moomooCli, schwabCli, hub)
	insightSv := insights.NewService(cfgMgr, store, clock, moomooCli, schwabCli)
	ledgerSvc := ledger.NewService(cfgMgr, store, clock, registry)
	engine := syncengine.NewEngine(cfgMgr, store, clock, registry, schwabCli, moomooCli, quoteSvc, insightSv, ledgerSvc, hub)
	engine.SetMetrics(col)
	tradeSvc := trading.NewService(cfgMgr, store, registry, schwabCli, quoteSvc, engine, ledgerSvc, hub)
	tradeSvc.SetClock(clock)
	alertSvc := alerts.NewService(store, hub, col)
	alertSvc.AttachKeyRing(keys)
	labSvc := lab.NewService(store, clock, demoSvc, engine, ledgerSvc)
	coalescer := quotes.NewCoalescer(store, col, 3*time.Second, func() {
		engine.InvalidateQuotes()
	})
	coalescer.Start()

	streamer := schwab.NewStreamer(schwabCli, schwab.StreamCallbacks{
		Symbols: func(ctx context.Context) []string {
			seen := map[string]bool{"SPY": true, "QQQ": true}
			out := []string{"SPY", "QQQ"}
			if pos, err := store.GetAccountPositions(ctx); err == nil {
				for _, p := range pos {
					u := strings.ToUpper(p.Symbol)
					if u != "" && !seen[u] {
						seen[u] = true
						out = append(out, u)
					}
				}
			}
			return out
		},
		OnQuoteTick: func(tick schwab.QuoteTick) {
			sess := clock.EffectiveSession(time.Now())
			// Schwab LEVELONE_EQUITIES lacks 24h overnight feeds and replays regular close on reconnects;
			// skip DB enqueue during overnight/closed/holiday so Moomoo night/post prices stay intact.
			if tick.LastPrice != nil && *tick.LastPrice > 0 && sess != "overnight" && sess != "closed" && sess != "holiday" {
				px := domain.Q6(decimal.NewFromFloat(*tick.LastPrice))
				coalescer.Enqueue(domain.Quote{
					Symbol:    tick.Symbol,
					LastPrice: &px,
					Session:   sess,
					Source:    "schwab-wss",
					AsOf:      time.Now().UTC().Format(time.RFC3339),
				})
			}
			hub.BroadcastOwner("quote_tick", tick)
		},
		OnOrderEvent: func(msgType string) {
			hub.BroadcastOwner("order_update", map[string]any{"event": msgType, "ts": time.Now().UTC().Format(time.RFC3339)})
			bgMu.Lock()
			if *bgClosed {
				bgMu.Unlock()
				return
			}
			bgWG.Add(1)
			bgMu.Unlock()
			go func() {
				defer bgWG.Done()
				defer func() {
					if rec := recover(); rec != nil {
						slog.Error("order event check fills panic", "panic", rec)
					}
				}()
				ctx, cancel := context.WithTimeout(bgCtx, 15*time.Second)
				defer cancel()
				engine.CheckFills(ctx)
			}()
		},
	})

	sched := scheduler.New(cfgMgr, store, clock, engine, insightSv, ledgerSvc, quoteSvc, schwabCli, streamer)
	sched.AttachIBKR(ibkrCli)
	sched.AttachAlerts(alertSvc)

	bundle := &runtimeBundle{
		cfgMgr:    cfgMgr,
		store:     store,
		clock:     clock,
		keys:      keys,
		schwabCli: schwabCli,
		ibkrCli:   ibkrCli,
		moomooCli: moomooCli,
		registry:  registry,
		hub:       hub,
		metrics:   col,
		authSvc:   authSvc,
		demoSvc:   demoSvc,
		quoteSvc:  quoteSvc,
		coalescer: coalescer,
		insightSv: insightSv,
		ledgerSvc: ledgerSvc,
		engine:    engine,
		tradeSvc:  tradeSvc,
		alertSvc:  alertSvc,
		labSvc:    labSvc,
		streamer:  streamer,
		sched:     sched,
		bgMu:      bgMu,
		bgClosed:  bgClosed,
		bgCtx:     bgCtx,
		bgCancel:  bgCancel,
		bgWG:      bgWG,
	}
	return bundle, nil
}

func (b *runtimeBundle) Close() {
	b.sched.Stop()
	if b.coalescer != nil {
		b.coalescer.Stop()
	}
	if b.tradeSvc != nil {
		b.tradeSvc.Shutdown()
	}
	if b.alertSvc != nil {
		b.alertSvc.Close()
	}
	if b.insightSv != nil {
		b.insightSv.Close()
	}
	if b.quoteSvc != nil {
		b.quoteSvc.Close()
	}
	if b.demoSvc != nil {
		b.demoSvc.Close()
	}
	if b.bgMu != nil {
		b.bgMu.Lock()
		if b.bgClosed != nil {
			*b.bgClosed = true
		}
		cancel := b.bgCancel
		b.bgMu.Unlock()
		if cancel != nil {
			cancel()
		}
	} else if b.bgCancel != nil {
		b.bgCancel()
	}
	if b.bgWG != nil {
		b.bgWG.Wait()
	}
	if b.hub != nil {
		b.hub.CloseAll()
	}
	_ = b.store.Close()
}

func configureLogging(rawLevel string) {
	var lvl slog.Level
	switch strings.ToLower(strings.TrimSpace(rawLevel)) {
	case "debug":
		lvl = slog.LevelDebug
	case "warn", "warning":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: lvl})))
}

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(1)
	}
	cmd := os.Args[1]
	args := os.Args[2:]

	var err error
	switch cmd {
	case "serve", "run":
		err = cmdServe(args)
	case "sync":
		err = cmdSync(args)
	case "auth":
		err = cmdAuth(args)
	case "doctor":
		err = cmdDoctor(args)
	case "import-csv":
		err = cmdImportCSV(args)
	case "export-watchlist":
		err = cmdExportWatchlist(args)
	case "hash-password":
		err = cmdHashPassword(args)
	case "migrate-legacy":
		err = cmdMigrateLegacy(args)
	case "-h", "--help", "help":
		printUsage()
		return
	default:
		fmt.Fprintf(os.Stderr, "未知子命令：%s\n\n", cmd)
		printUsage()
		os.Exit(2)
	}

	if err != nil {
		fmt.Fprintf(os.Stderr, "错误：%v\n", err)
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Println(`Folio Workstation v4 · 多券商美股投研与交易终端

用法:
  folio serve [--config config.yaml] [--mock] [--host 127.0.0.1] [--port 8787]
  folio sync [--config config.yaml] [--mock] [--what full|positions|quotes|watchlist|transactions|benchmarks]
  folio auth [--config config.yaml] [--broker schwab|ibkr] [--manual] [--import-token <file|->]
  folio doctor [--config config.yaml]
  folio import-csv <positions.csv> [--config config.yaml]
  folio export-watchlist [--config config.yaml] [--output watchlist.txt]
  folio hash-password <password>
  folio migrate-legacy <old-state.db> [--config config.yaml] [--tokens schwab_tokens.json]`)
}

func cmdServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	cfgPath := fs.String("config", "", "YAML 配置文件路径")
	mockMode := fs.Bool("mock", false, "启用独立模拟沙盒模式")
	host := fs.String("host", "", "覆盖监听地址")
	port := fs.Int("port", 0, "覆盖监听端口")
	_ = fs.Parse(reorderCLIFlags(args, map[string]bool{"mock": true}))

	bundle, err := buildRuntime(*cfgPath, *mockMode)
	if err != nil {
		return err
	}
	defer bundle.Close()

	cfg := bundle.cfgMgr.Current()
	h := cfg.App.Host
	if *host != "" {
		h = *host
	}
	p := cfg.App.Port
	if *port > 0 {
		p = *port
	}
	addr := net.JoinHostPort(h, fmt.Sprintf("%d", p))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	bundle.sched.Start(ctx)
	bundle.demoSvc.Warmup(ctx)

	apiSrv := httpapi.NewServer(
		bundle.cfgMgr, bundle.store, bundle.clock,
		bundle.registry, bundle.authSvc, bundle.demoSvc, bundle.quoteSvc,
		bundle.insightSv, bundle.ledgerSvc, bundle.hub, bundle.engine,
		bundle.tradeSvc, bundle.sched, bundle.schwabCli,
		httpapi.WithIBKR(bundle.ibkrCli),
		httpapi.WithServices(bundle.metrics, bundle.labSvc, bundle.alertSvc),
	)
	defer apiSrv.ShutdownBackground()

	reqBaseCtx, cancelReqBase := context.WithCancel(context.Background())
	defer cancelReqBase()
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           apiSrv.Handler(),
		BaseContext:       func(net.Listener) context.Context { return reqBaseCtx },
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       90 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	errCh := make(chan error, 1)
	go func() {
		slog.Info("Folio server listening", "url", "http://"+addr, "mode", bundle.engine.ModeName(), "auth", cfg.Web.AuthEnabled())
		if !cfg.Web.AuthEnabled() && h != "127.0.0.1" && h != "localhost" && h != "::1" {
			slog.Warn("SECURITY WARNING: Web authentication is DISABLED while binding to a non-loopback address! Do not expose this port directly to untrusted networks.", "addr", addr)
		}
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
	}()

	select {
	case <-ctx.Done():
		slog.Info("shutting down Folio server...")
		bundle.hub.CloseAll()
		shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cancelReqBase()
		shutErr := httpSrv.Shutdown(shutCtx)
		apiSrv.ShutdownBackground()
		return shutErr
	case err := <-errCh:
		return err
	}
}

func cmdSync(args []string) error {
	fs := flag.NewFlagSet("sync", flag.ExitOnError)
	cfgPath := fs.String("config", "", "YAML 配置文件路径")
	mockMode := fs.Bool("mock", false, "模拟沙盒模式")
	what := fs.String("what", "full", "同步范围: full|positions|quotes|watchlist|transactions|benchmarks")
	_ = fs.Parse(args)

	bundle, err := buildRuntime(*cfgPath, *mockMode)
	if err != nil {
		return err
	}
	defer bundle.Close()

	ctx := context.Background()
	var res any
	switch *what {
	case "positions":
		res = bundle.engine.RefreshPositions(ctx, "cli")
	case "quotes":
		res = bundle.engine.RefreshQuotes(ctx)
	case "watchlist":
		res = bundle.engine.SyncWatchlist(ctx, true)
	case "transactions":
		res = bundle.ledgerSvc.SyncTransactions(ctx, 90)
	case "benchmarks":
		res = bundle.quoteSvc.RefreshBenchmarks(ctx)
	default:
		res = bundle.engine.FullSync(ctx, "cli")
	}
	b, _ := json.MarshalIndent(res, "", "  ")
	fmt.Println(string(b))
	return nil
}

func cmdAuth(args []string) error {
	fs := flag.NewFlagSet("auth", flag.ExitOnError)
	cfgPath := fs.String("config", "", "YAML 配置文件路径")
	brokerName := fs.String("broker", "schwab", "券商类型: schwab | ibkr")
	manual := fs.Bool("manual", false, "手动粘贴回调 URL 或授权码")
	importToken := fs.String("import-token", "", "IBKR MCP 专用：从 JSON 文件或 '-' (stdin) 加密导入已有 OAuth Token")
	_ = fs.Parse(reorderCLIFlags(args, map[string]bool{"manual": true}))

	bundle, err := buildRuntime(*cfgPath, false)
	if err != nil {
		return err
	}
	defer bundle.Close()

	if strings.EqualFold(strings.TrimSpace(*brokerName), "ibkr") {
		return cmdAuthIBKR(bundle, *importToken)
	}

	state, err := security.RandomTokenHex(16)
	if err != nil {
		return err
	}
	authURL := bundle.schwabCli.BuildAuthURL(state)
	fmt.Println("请在浏览器中打开以下 Schwab OAuth 授权地址：")
	fmt.Println(authURL)

	var code string
	if *manual {
		fmt.Print("\n请粘贴授权完成后的回调 URL 或 code：")
		reader := bufio.NewReader(os.Stdin)
		line, _ := reader.ReadString('\n')
		if err := verifyManualCallbackState(line, state); err != nil {
			return err
		}
		code = schwab.ExtractCodeFromManualInput(line)
	} else {
		fmt.Println("\n正在本地 HTTPS 回调端口等待授权完成...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		code, err = schwab.RunLocalOAuthCallback(ctx, bundle.cfgMgr.Current().Schwab.RedirectURI, state)
		if err != nil {
			return err
		}
	}

	tok, err := bundle.schwabCli.ExchangeCode(context.Background(), code)
	if err != nil {
		return err
	}
	fmt.Printf("授权成功！令牌已 AES-256-GCM 加密持久化至 SQLite，Access 有效期剩余 %d 秒。\n", tok.AccessExpiresAt-time.Now().Unix())
	return nil
}

func cmdAuthIBKR(bundle *runtimeBundle, importPath string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	if strings.TrimSpace(importPath) != "" {
		var raw []byte
		var err error
		if strings.TrimSpace(importPath) == "-" {
			raw, err = io.ReadAll(os.Stdin)
			if err != nil {
				return fmt.Errorf("read stdin token json: %w", err)
			}
		} else {
			raw, err = os.ReadFile(importPath)
			if err != nil {
				return err
			}
		}
		var payload struct {
			ClientID    string `json:"client_id"`
			RedirectURI string `json:"redirect_uri"`
			ObtainedAt  int64  `json:"obtained_at"`
			AccessToken string `json:"access_token"`
			RefreshTok  string `json:"refresh_token"`
			Scope       string `json:"scope"`
			TokenType   string `json:"token_type"`
			ExpiresIn   int64  `json:"expires_in"`
			Token       *struct {
				AccessToken  string `json:"access_token"`
				RefreshToken string `json:"refresh_token"`
				Scope        string `json:"scope"`
				TokenType    string `json:"token_type"`
				ExpiresIn    int64  `json:"expires_in"`
			} `json:"token"`
		}
		if err := json.Unmarshal(raw, &payload); err != nil {
			return fmt.Errorf("parse ibkr token json: %w", err)
		}
		ts := ibkr.MCPTokenSet{
			ClientID:     payload.ClientID,
			RedirectURI:  payload.RedirectURI,
			ObtainedAt:   payload.ObtainedAt,
			AccessToken:  payload.AccessToken,
			RefreshToken: payload.RefreshTok,
			Scope:        payload.Scope,
			TokenType:    payload.TokenType,
		}
		if payload.Token != nil {
			if ts.AccessToken == "" {
				ts.AccessToken = payload.Token.AccessToken
			}
			if ts.RefreshToken == "" {
				ts.RefreshToken = payload.Token.RefreshToken
			}
			if ts.Scope == "" {
				ts.Scope = payload.Token.Scope
			}
			if ts.TokenType == "" {
				ts.TokenType = payload.Token.TokenType
			}
		}
		saved, err := bundle.ibkrCli.ImportMCPToken(ctx, ts, true)
		if err != nil {
			return err
		}
		fmt.Printf("IBKR MCP 令牌已 AES-256-GCM 加密入库并验证刷新成功！flow_type=%s, access 剩余 %d 秒。\n", saved.FlowType, saved.AccessExpiresAt-time.Now().Unix())
		return nil
	}

	redir := strings.TrimSpace(bundle.cfgMgr.Current().IBKR.OAuthRedirectURI)
	if redir == "" {
		redir = "http://127.0.0.1:18765/callback"
	}
	startRes, err := bundle.ibkrCli.StartMCPOAuth(ctx, redir)
	if err != nil {
		return err
	}
	fmt.Println("请在浏览器中打开以下 IBKR MCP OAuth 2.1 授权地址：")
	fmt.Println(startRes.AuthURL)
	fmt.Print("\n请粘贴授权完成后的回调 URL 或 code：")
	reader := bufio.NewReader(os.Stdin)
	line, _ := reader.ReadString('\n')
	if err := verifyManualCallbackState(line, startRes.State); err != nil {
		return err
	}
	code := schwab.ExtractCodeFromManualInput(line)
	tok, err := bundle.ibkrCli.CompleteMCPOAuth(ctx, code, startRes.State)
	if err != nil {
		return err
	}
	fmt.Printf("IBKR MCP 授权成功！令牌已加密持久化，flow_type=%s, access 剩余 %d 秒。\n", tok.FlowType, tok.AccessExpiresAt-time.Now().Unix())
	return nil
}

func cmdDoctor(args []string) error {
	fs := flag.NewFlagSet("doctor", flag.ExitOnError)
	cfgPath := fs.String("config", "", "YAML 配置文件路径")
	_ = fs.Parse(args)

	bundle, err := buildRuntime(*cfgPath, false)
	if err != nil {
		return err
	}
	defer bundle.Close()

	cfg := bundle.cfgMgr.Current()
	report := map[string]any{
		"database":        bundle.store.Path(),
		"mode":            bundle.engine.ModeName(),
		"positions_count": bundle.store.GetPositionCount(context.Background()),
		"auth_enabled":    cfg.Web.AuthEnabled(),
		"trading":         bundle.tradeSvc.Status(),
		"market_session":  bundle.clock.EffectiveSession(time.Now()),
		"schwab_token":    bundle.schwabCli.TokenStatus(context.Background()),
		"ibkr":            bundle.ibkrCli.Status(context.Background()),
		"moomoo_enabled":  bundle.moomooCli.Enabled(),
	}
	b, _ := json.MarshalIndent(report, "", "  ")
	fmt.Println(string(b))
	return nil
}

func cmdImportCSV(args []string) error {
	fs := flag.NewFlagSet("import-csv", flag.ExitOnError)
	cfgPath := fs.String("config", "", "YAML 配置文件路径")
	_ = fs.Parse(reorderCLIFlags(args, nil))
	if fs.NArg() < 1 {
		return fmt.Errorf("请指定 CSV 文件路径：folio import-csv <file.csv>")
	}
	csvPath := fs.Arg(0)
	raw, err := os.ReadFile(csvPath)
	if err != nil {
		return err
	}
	bundle, err := buildRuntime(*cfgPath, false)
	if err != nil {
		return err
	}
	defer bundle.Close()

	res, err := bundle.engine.ImportCSV(context.Background(), string(raw), filepath.Base(csvPath))
	if err != nil {
		return err
	}
	b, _ := json.MarshalIndent(res, "", "  ")
	fmt.Println(string(b))
	return nil
}

func cmdExportWatchlist(args []string) error {
	fs := flag.NewFlagSet("export-watchlist", flag.ExitOnError)
	cfgPath := fs.String("config", "", "YAML 配置文件路径")
	outPath := fs.String("output", "", "输出文件路径（留空打印至标准输出）")
	_ = fs.Parse(args)

	bundle, err := buildRuntime(*cfgPath, false)
	if err != nil {
		return err
	}
	defer bundle.Close()

	pf, err := bundle.engine.PortfolioSummary(context.Background())
	if err != nil {
		return err
	}
	cfg := bundle.cfgMgr.Current()
	lines := make([]string, 0, len(pf.Positions))
	for _, p := range pf.Positions {
		lines = append(lines, moomoo.ToMoomoo(p.Symbol, cfg.Moomoo.MarketPrefix, cfg.Moomoo.SymbolOverrides))
	}
	content := strings.Join(lines, "\n") + "\n"
	if *outPath != "" {
		return os.WriteFile(*outPath, []byte(content), 0o644)
	}
	fmt.Print(content)
	return nil
}

func cmdHashPassword(args []string) error {
	var raw string
	if len(args) >= 1 && strings.TrimSpace(args[0]) != "" {
		fmt.Fprintln(os.Stderr, "警告：通过命令行参数传入密码可能留在 shell 历史记录中，建议使用 stdin 管道传入：echo '<password>' | folio hash-password")
		raw = args[0]
	} else {
		stat, err := os.Stdin.Stat()
		if err == nil && (stat.Mode()&os.ModeCharDevice) == 0 {
			reader := bufio.NewReader(os.Stdin)
			line, _ := reader.ReadString('\n')
			raw = strings.TrimRight(line, "\r\n")
		} else {
			fmt.Fprint(os.Stderr, "请输入待加密口令并按回车: ")
			reader := bufio.NewReader(os.Stdin)
			line, _ := reader.ReadString('\n')
			raw = strings.TrimRight(line, "\r\n")
		}
	}
	if strings.TrimSpace(raw) == "" {
		return fmt.Errorf("请提供待加密口令：printf '%%s' '<password>' | folio hash-password")
	}
	h, err := security.HashPassword(raw)
	if err != nil {
		return err
	}
	fmt.Println(h)
	return nil
}

func cmdMigrateLegacy(args []string) error {
	fs := flag.NewFlagSet("migrate-legacy", flag.ExitOnError)
	cfgPath := fs.String("config", "", "目标新工程 YAML 配置文件路径")
	tokensPath := fs.String("tokens", "", "可选：旧版 schwab_tokens.json 路径（只读导入并加密落库）")
	_ = fs.Parse(reorderCLIFlags(args, nil))
	if fs.NArg() < 1 {
		return fmt.Errorf("请指定旧版只读数据库路径：folio migrate-legacy <old-state.db>")
	}
	legacyPath := fs.Arg(0)

	bundle, err := buildRuntime(*cfgPath, false)
	if err != nil {
		return err
	}
	defer bundle.Close()

	rep, err := bundle.store.MigrateFromLegacySQLite(context.Background(), legacyPath)
	if err != nil {
		return err
	}

	tokensImported := false
	if tp := strings.TrimSpace(*tokensPath); tp != "" {
		if raw, rErr := os.ReadFile(tp); rErr == nil {
			var leg struct {
				AccessToken      string `json:"access_token"`
				RefreshToken     string `json:"refresh_token"`
				AccessExpiresAt  any    `json:"access_expires_at"`
				RefreshExpiresAt any    `json:"refresh_expires_at"`
				Scope            string `json:"scope"`
				TokenType        string `json:"token_type"`
				ObtainedAt       any    `json:"obtained_at"`
			}
			if json.Unmarshal(raw, &leg) == nil && leg.RefreshToken != "" {
				ts := schwab.TokenSet{
					AccessToken:      leg.AccessToken,
					RefreshToken:     leg.RefreshToken,
					AccessExpiresAt:  parseAnyUnix(leg.AccessExpiresAt),
					RefreshExpiresAt: parseAnyUnix(leg.RefreshExpiresAt),
					Scope:            leg.Scope,
					TokenType:        leg.TokenType,
					ObtainedAt:       parseAnyUnix(leg.ObtainedAt),
				}
				if ts.TokenType == "" {
					ts.TokenType = "Bearer"
				}
				if sErr := bundle.schwabCli.SaveTokens(context.Background(), ts); sErr != nil {
					return fmt.Errorf("encrypt & save schwab tokens: %w", sErr)
				}
				tokensImported = true
			}
		}
	}

	b, _ := json.MarshalIndent(map[string]any{
		"database_migration":             rep,
		"schwab_tokens_encrypted_import": tokensImported,
	}, "", "  ")
	fmt.Println("已完成只读无损迁移（未修改源文件）：")
	fmt.Println(string(b))
	return nil
}

func parseAnyUnix(v any) int64 {
	switch x := v.(type) {
	case float64:
		return int64(x)
	case int64:
		return x
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return 0
		}
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05"} {
			if t, err := time.Parse(layout, s); err == nil {
				return t.Unix()
			}
		}
	}
	return 0
}

// reorderCLIFlags moves flag arguments ahead of positional arguments so Go's stdlib
// flag.FlagSet accepts both `folio import-csv --config c.yaml f.csv` and
// `folio import-csv f.csv --config c.yaml` (matching printUsage and README docs).
func reorderCLIFlags(args []string, boolFlags map[string]bool) []string {
	if len(args) == 0 {
		return args
	}
	flags := make([]string, 0, len(args))
	pos := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if strings.HasPrefix(a, "-") && a != "-" {
			flags = append(flags, a)
			if strings.Contains(a, "=") {
				continue
			}
			name := strings.TrimLeft(a, "-")
			if !boolFlags[name] && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
			continue
		}
		pos = append(pos, a)
	}
	return append(flags, pos...)
}

// verifyManualCallbackState enforces OAuth CSRF state matching whenever a pasted
// manual callback looks like a URL or query string.
func verifyManualCallbackState(rawInput, expectedState string) error {
	trimmed := strings.TrimSpace(rawInput)
	if trimmed == "" || expectedState == "" {
		return nil
	}
	looksLikeURL := strings.Contains(trimmed, "://") || strings.Contains(trimmed, "?") || strings.Contains(trimmed, "&code=") || strings.HasPrefix(trimmed, "code=")
	if !looksLikeURL {
		return nil
	}
	parseTarget := trimmed
	if !strings.Contains(parseTarget, "://") && !strings.Contains(parseTarget, "?") {
		parseTarget = "https://localhost/callback?" + parseTarget
	}
	u, err := url.Parse(parseTarget)
	if err != nil {
		return fmt.Errorf("invalid oauth callback URL: %w", err)
	}
	gotState := strings.TrimSpace(u.Query().Get("state"))
	if gotState == "" {
		return fmt.Errorf("oauth state missing: 回调链接缺少 state 参数，请粘贴完整回调 URL 或重新发起授权")
	}
	if subtle.ConstantTimeCompare([]byte(gotState), []byte(expectedState)) != 1 {
		return fmt.Errorf("oauth state mismatch: 回调链接与本次授权请求不匹配，请重新发起授权")
	}
	return nil
}
