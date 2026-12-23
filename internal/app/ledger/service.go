package ledger

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"folio/internal/app/demo"
	"folio/internal/broker"
	"folio/internal/config"
	"folio/internal/domain"
	"folio/internal/storage/sqlite"
)

var (
	divK1Syms = map[string]bool{
		"EPD": true, "ET": true, "MPLX": true, "PAA": true, "USO": true, "UNG": true, "UVXY": true,
		"WES": true, "SUN": true, "CQP": true, "BIP": true, "BEP": true, "DBC": true, "DBA": true,
		"DBB": true, "UUP": true, "SVXY": true, "VIXY": true, "BOIL": true, "KOLD": true, "AGQ": true, "UGL": true,
	}
	divForeignDomiciledSyms = map[string]bool{"VWRA": true, "CSPX": true, "VUAA": true, "VWCE": true, "EIMI": true, "IUIT": true, "SGLN": true}
	divUSIntlETFSyms        = map[string]bool{
		"EWS": true, "EWJ": true, "EWG": true, "EUFN": true, "VXUS": true, "VEA": true, "VWO": true,
		"EFA": true, "EEM": true, "VYMI": true, "INDA": true, "MCHI": true, "FXI": true, "KWEB": true,
	}
	divADRSyms = map[string]bool{
		"TSM": true, "ASML": true, "BABA": true, "PDD": true, "JD": true, "BIDU": true, "NTES": true,
		"NIO": true, "LI": true, "XPEV": true, "NVO": true, "SE": true, "GRAB": true, "ZTO": true,
		"TCOM": true, "TME": true, "BEKE": true, "VIPS": true, "MNSO": true, "HSAI": true, "FUTU": true,
		"AZN": true, "ARM": true, "SAP": true, "SONY": true, "TM": true,
		"HSBC": true, "RY": true, "TD": true, "BP": true, "SHEL": true, "UL": true, "WB": true,
		"IQ": true, "EDU": true, "TAL": true, "YUMC": true, "ONC": true, "ZLAB": true, "HTHT": true,
		"QFIN": true, "FINV": true, "YMM": true, "BZ": true,
	}
)

type Service struct {
	cfgMgr           *config.Manager
	store            *sqlite.Store
	clock            *domain.MarketClock
	registry         *broker.Registry
	backfillMu       sync.Mutex
	backfillDone     atomic.Bool
	symResMu         sync.RWMutex
	symIdx           *symbolNameIndex
	symIdxAt         time.Time
	unresolvedLocal  map[string]time.Time
	unresolvedRemote map[string]time.Time
}

func NewService(cfgMgr *config.Manager, store *sqlite.Store, clock *domain.MarketClock, reg *broker.Registry) *Service {
	return &Service{
		cfgMgr:           cfgMgr,
		store:            store,
		clock:            clock,
		registry:         reg,
		unresolvedLocal:  map[string]time.Time{},
		unresolvedRemote: map[string]time.Time{},
	}
}

// SyncTransactions pulls executions, dividends, deposits/withdrawals, and margin interest
// from all enabled broker adapters into SQLite `broker_transactions`.
func (s *Service) SyncTransactions(ctx context.Context, days int) map[string]any {
	if days <= 0 {
		days = 90
	}
	if days > 3650 {
		days = 3650
	}
	if s.cfgMgr.IsMock() {
		txs := demo.BaseTransactions(time.Now().UTC())
		existing, _ := s.store.ListBrokerTransactions(ctx, sqlite.TransactionFilter{Limit: 20})
		if len(existing) == 0 {
			_ = s.store.UpsertBrokerTransactions(ctx, txs)
		}
		return map[string]any{"ok": true, "mode": "mock", "synced": len(txs)}
	}
	if s.registry == nil {
		return map[string]any{"ok": true, "synced": 0}
	}

	accts, _ := s.store.ListAccounts(ctx)
	end := time.Now().UTC()
	start := end.AddDate(0, 0, -days)
	synced := 0
	var errs []string

	for _, adapter := range s.registry.Enabled() {
		for _, a := range accts {
			if strings.ToLower(a.Broker) != adapter.ID() || !a.IsActive {
				continue
			}
			txs, err := adapter.FetchTransactions(ctx, a.ID, start, end)
			if err != nil {
				errs = append(errs, fmt.Sprintf("%s(%s): %v", adapter.ID(), a.AccountNumberMasked, err))
				continue
			}
			for i := range txs {
				if txs[i].AccountLabel == "" {
					txs[i].AccountLabel = a.AccountNumberMasked
				}
			}
			s.resolveTransactionsSlice(ctx, txs, true, false)
			if err := s.store.UpsertBrokerTransactions(ctx, txs); err != nil {
				errs = append(errs, err.Error())
				continue
			}
			synced += len(txs)
		}
	}
	s.invalidateSymbolResolverCache()
	if s.backfillEmptySymbols(ctx, true) && ctx.Err() == nil {
		s.backfillDone.Store(true)
	}

	return map[string]any{
		"ok":     len(errs) == 0,
		"synced": synced,
		"errors": errs,
		"at":     time.Now().UTC().Format(time.RFC3339),
	}
}

func (s *Service) loadTransactions(ctx context.Context, filter sqlite.TransactionFilter, isDemo bool) ([]domain.BrokerTransaction, error) {
	if isDemo {
		all := demo.BaseTransactions(time.Now().UTC())
		out := make([]domain.BrokerTransaction, 0, len(all))
		cutoff := ""
		if filter.Days > 0 {
			cutoff = time.Now().UTC().AddDate(0, 0, -filter.Days).Format("2006-01-02")
		}
		for _, t := range all {
			if filter.TxType != "" && filter.TxType != "ALL" && !strings.EqualFold(t.TxType, filter.TxType) {
				continue
			}
			if filter.Symbol != "" && !strings.EqualFold(t.Symbol, filter.Symbol) {
				continue
			}
			if filter.AccountID != "" && filter.AccountID != "ALL" && t.AccountID != filter.AccountID && t.AccountLabel != filter.AccountID {
				continue
			}
			if cutoff != "" && t.TradeDate < cutoff {
				continue
			}
			out = append(out, t)
		}
		sort.Slice(out, func(i, j int) bool { return out[i].TxTime > out[j].TxTime })
		return out, nil
	}
	s.ensureEmptySymbolsBackfilled(ctx)
	txs, err := s.store.ListBrokerTransactions(ctx, filter)
	if err != nil {
		return nil, err
	}
	s.resolveTransactionsSlice(ctx, txs, false, true)
	return txs, nil
}

func (s *Service) EffectiveMethod(requested string) string {
	if strings.TrimSpace(requested) != "" {
		return domain.NormalizeCostBasisMethod(requested)
	}
	return domain.NormalizeCostBasisMethod(s.cfgMgr.Current().Ledger.CostBasisMethod)
}

func isDividendWithholdingTx(t domain.BrokerTransaction) bool {
	return strings.EqualFold(strings.TrimSpace(t.TxType), "DIVIDEND") &&
		domain.IsDividendWithholdingTx(t)
}

// Report computes TaxLotsReport (Realized P&L + Open Lots + Summary) using HIFO by default.
// Always reconstructs tax lots from full transaction history before applying any display window (`days`),
// so selling older lots never fabricates 100% profit or drops long-term cost basis.
func (s *Service) Report(ctx context.Context, method, accountFilter string, days int, isDemo bool) (domain.TaxLotsReport, error) {
	m := s.EffectiveMethod(method)
	var (
		txs []domain.BrokerTransaction
		err error
	)
	if isDemo {
		txs, err = s.loadTransactions(ctx, sqlite.TransactionFilter{
			AccountID: accountFilter,
			Days:      0,
		}, true)
	} else {
		s.ensureEmptySymbolsBackfilled(ctx)
		txs, err = s.store.ListAllBrokerTransactions(ctx, accountFilter)
		if err == nil {
			s.resolveTransactionsSlice(ctx, txs, false, true)
		}
	}
	if err != nil {
		return domain.TaxLotsReport{}, err
	}
	rep := domain.ComputeTaxLots(txs, m)
	if days <= 0 {
		return rep, nil
	}

	cutoff := s.clock.NowET().AddDate(0, 0, -days).Format("2006-01-02")
	filtered := make([]domain.RealizedTrade, 0, len(rep.RealizedTrades))
	totalRealizedD, shortTermPLD, longTermPLD := domain.Zero, domain.Zero, domain.Zero
	winCount, lossCount := 0, 0
	var grossWin, grossLoss float64
	monthMap := map[string]*domain.MonthlyRealized{}
	symMap := map[string]*domain.SymbolRealizedStat{}

	for _, rt := range rep.RealizedTrades {
		d := rt.TradeDate
		if d == "" && len(rt.TxTime) >= 10 {
			d = rt.TxTime[:10]
		}
		if d < cutoff {
			continue
		}
		filtered = append(filtered, rt)
		// Match domain/lots.go conservation rule so ShortTermPL + LongTermPL == TotalRealizedPL exactly.
		plD := domain.Q2(domain.D(rt.RealizedPL))
		totalRealizedD = totalRealizedD.Add(plD)
		if len(rt.MatchedLots) == 0 {
			if rt.Term == "LONG" {
				longTermPLD = longTermPLD.Add(plD)
			} else {
				shortTermPLD = shortTermPLD.Add(plD)
			}
		} else {
			hasShort, hasLong := false, false
			stSum := domain.Zero
			for _, ml := range rt.MatchedLots {
				if ml.Term == "LONG" {
					hasLong = true
				} else {
					hasShort = true
					stSum = stSum.Add(domain.D(ml.RealizedPL))
				}
			}
			switch {
			case hasShort && hasLong:
				stQ := domain.Q2(stSum)
				ltQ := plD.Sub(stQ)
				shortTermPLD = shortTermPLD.Add(stQ)
				longTermPLD = longTermPLD.Add(ltQ)
			case hasLong:
				longTermPLD = longTermPLD.Add(plD)
			default:
				shortTermPLD = shortTermPLD.Add(plD)
			}
		}
		if rt.RealizedPL > 0 {
			winCount++
			grossWin += rt.RealizedPL
		} else if rt.RealizedPL < 0 {
			lossCount++
			grossLoss += math.Abs(rt.RealizedPL)
		}
		if len(d) >= 7 {
			mo := d[:7]
			st, ok := monthMap[mo]
			if !ok {
				st = &domain.MonthlyRealized{Month: mo}
				monthMap[mo] = st
			}
			st.RealizedPL = math.Round((st.RealizedPL+rt.RealizedPL)*100) / 100
			st.Trades++
			if rt.RealizedPL > 0 {
				st.Wins++
			}
		}
		ss, ok := symMap[rt.Symbol]
		if !ok {
			ss = &domain.SymbolRealizedStat{Symbol: rt.Symbol}
			symMap[rt.Symbol] = ss
		}
		ss.Trades++
		if rt.RealizedPL > 0 {
			ss.Wins++
		}
		ss.RealizedPL = math.Round((ss.RealizedPL+rt.RealizedPL)*100) / 100
		ss.Volume = math.Round((ss.Volume+rt.Proceeds)*100) / 100
	}

	var totalFees, netDeposits, dividendsCash, marginInterest float64
	for _, tx := range txs {
		d := tx.TradeDate
		if d == "" && len(tx.TxTime) >= 10 {
			d = tx.TxTime[:10]
		}
		if d < cutoff {
			continue
		}
		totalFees += math.Abs(tx.Fees)
		switch strings.ToUpper(strings.TrimSpace(tx.TxType)) {
		case "DIVIDEND":
			if !strings.EqualFold(strings.TrimSpace(tx.Side), "REINVEST") && !isDividendWithholdingTx(tx) {
				dividendsCash += tx.NetAmount
			}
		case "DEPOSIT":
			netDeposits += math.Abs(tx.NetAmount)
		case "WITHDRAWAL":
			netDeposits -= math.Abs(tx.NetAmount)
		case "INTEREST":
			marginInterest += tx.NetAmount
		}
	}

	monthly := make([]domain.MonthlyRealized, 0, len(monthMap))
	for _, v := range monthMap {
		monthly = append(monthly, *v)
	}
	sort.Slice(monthly, func(i, j int) bool { return monthly[i].Month < monthly[j].Month })

	bySym := make([]domain.SymbolRealizedStat, 0, len(symMap))
	for _, v := range symMap {
		bySym = append(bySym, *v)
	}
	sort.Slice(bySym, func(i, j int) bool { return math.Abs(bySym[i].RealizedPL) > math.Abs(bySym[j].RealizedPL) })

	var winRatePtr, pfPtr *float64
	if winCount+lossCount > 0 {
		wr := math.Round((float64(winCount)/float64(winCount+lossCount))*10000) / 100
		winRatePtr = &wr
	}
	if grossLoss > 0 {
		pf := math.Round((grossWin/grossLoss)*100) / 100
		pfPtr = &pf
	}
	avgWin, avgLoss := 0.0, 0.0
	if winCount > 0 {
		avgWin = math.Round((grossWin/float64(winCount))*100) / 100
	}
	if lossCount > 0 {
		avgLoss = math.Round((grossLoss/float64(lossCount))*100) / 100
	}

	rep.RealizedTrades = filtered
	rep.Summary = domain.LedgerSummary{
		Method:          rep.Method,
		TotalRealizedPL: domain.Float64(totalRealizedD, 2),
		ShortTermPL:     domain.Float64(shortTermPLD, 2),
		LongTermPL:      domain.Float64(longTermPLD, 2),
		TotalTrades:     len(filtered),
		WinCount:        winCount,
		LossCount:       lossCount,
		WinRatePct:      winRatePtr,
		ProfitFactor:    pfPtr,
		AvgWin:          avgWin,
		AvgLoss:         avgLoss,
		TotalFees:       math.Round(totalFees*100) / 100,
		NetDeposits:     math.Round(netDeposits*100) / 100,
		DividendsCash:   math.Round(dividendsCash*100) / 100,
		MarginInterest:  math.Round(marginInterest*100) / 100,
		Monthly:         monthly,
		BySymbol:        bySym,
	}
	return rep, nil
}

func (s *Service) Transactions(ctx context.Context, txType, symbol, accountFilter string, days int, isDemo bool) ([]domain.BrokerTransaction, error) {
	return s.loadTransactions(ctx, sqlite.TransactionFilter{
		TxType:    txType,
		Symbol:    symbol,
		AccountID: accountFilter,
		Days:      days,
		Limit:     1000,
	}, isDemo)
}

func (s *Service) OpenLots(ctx context.Context, symbol, accountFilter, method string, isDemo bool) ([]domain.OpenTaxLot, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym != "" && !isDemo {
		// Fast single-symbol path: replay only this symbol's transactions instead of the full portfolio.
		s.ensureEmptySymbolsBackfilled(ctx)
		txs, err := s.store.ListSymbolBrokerTransactions(ctx, accountFilter, sym)
		if err != nil {
			return nil, err
		}
		rep := domain.ComputeTaxLots(txs, s.EffectiveMethod(method))
		return rep.OpenLots, nil
	}
	rep, err := s.Report(ctx, method, accountFilter, 0, isDemo)
	if err != nil {
		return nil, err
	}
	if sym == "" {
		return rep.OpenLots, nil
	}
	out := make([]domain.OpenTaxLot, 0)
	for _, l := range rep.OpenLots {
		if l.Symbol == sym {
			out = append(out, l)
		}
	}
	return out, nil
}

// OpenLotsAndRecentTxs computes account-scoped open lots while returning recent N-day
// transactions across ALL accounts (IRS §1091 wash-sale rule aggregates buys/DRIPs taxpayer-wide).
func (s *Service) OpenLotsAndRecentTxs(ctx context.Context, accountFilter string, recentDays int, isDemo bool) ([]domain.OpenTaxLot, []domain.BrokerTransaction, error) {
	m := s.EffectiveMethod("")
	var allTxs []domain.BrokerTransaction
	var err error
	if isDemo {
		allTxs, err = s.loadTransactions(ctx, sqlite.TransactionFilter{AccountID: "", Days: 0}, true)
	} else {
		s.ensureEmptySymbolsBackfilled(ctx)
		allTxs, err = s.store.ListAllBrokerTransactions(ctx, "")
		if err == nil {
			s.resolveTransactionsSlice(ctx, allTxs, false, true)
		}
	}
	if err != nil {
		return nil, nil, err
	}
	acctTrim := strings.TrimSpace(accountFilter)
	var lotTxs []domain.BrokerTransaction
	if acctTrim == "" || strings.EqualFold(acctTrim, "ALL") {
		lotTxs = allTxs
	} else {
		lotTxs = make([]domain.BrokerTransaction, 0, len(allTxs))
		for _, t := range allTxs {
			if strings.EqualFold(t.AccountID, acctTrim) || strings.EqualFold(t.AccountLabel, acctTrim) {
				lotTxs = append(lotTxs, t)
			}
		}
	}
	rep := domain.ComputeTaxLots(lotTxs, m)
	cutoff := ""
	if recentDays > 0 {
		nyLoc := domain.LoadTimezoneCached("America/New_York")
		cutoff = time.Now().In(nyLoc).AddDate(0, 0, -recentDays).Format("2006-01-02")
	}
	recent := make([]domain.BrokerTransaction, 0, 32)
	for _, t := range allTxs {
		if cutoff != "" && t.TradeDate < cutoff && t.TxTime < cutoff {
			continue
		}
		recent = append(recent, t)
	}
	return rep.OpenLots, recent, nil
}

// SymbolExecutions returns historical B/S trades (for K-line overlay markers) + open HIFO lots for a ticker.
func (s *Service) SymbolExecutions(ctx context.Context, symbol string, isDemo bool) (map[string]any, error) {
	sym, err := domain.ValidateSymbol(symbol)
	if err != nil {
		return nil, err
	}
	txs, err := s.loadTransactions(ctx, sqlite.TransactionFilter{
		TxType: "TRADE",
		Symbol: sym,
		Limit:  500,
	}, isDemo)
	if err != nil {
		return nil, err
	}
	lots, err := s.OpenLots(ctx, sym, "", "hifo", isDemo)
	if err != nil {
		return nil, err
	}
	markers := make([]map[string]any, 0, len(txs))
	for _, t := range txs {
		if t.Side != "BUY" && t.Side != "SELL" {
			continue
		}
		var ts int64
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
			if pt, err := time.Parse(layout, t.TxTime); err == nil {
				ts = pt.Unix()
				break
			}
		}
		if ts <= 0 && len(t.TradeDate) >= 10 {
			if pt, err := time.Parse("2006-01-02", t.TradeDate[:10]); err == nil {
				ts = pt.Unix()
			}
		}
		markers = append(markers, map[string]any{
			"tx_id":         t.TxID,
			"ts":            ts,
			"date":          t.TradeDate,
			"side":          t.Side,
			"quantity":      t.Quantity,
			"price":         t.Price,
			"account_label": t.AccountLabel,
			"broker":        t.Broker,
		})
	}
	var nextHifoCost *float64
	if len(lots) > 0 {
		v := lots[0].UnitCost
		nextHifoCost = &v
	}
	return map[string]any{
		"symbol":         sym,
		"method":         "hifo",
		"markers":        markers,
		"open_lots":      lots,
		"hifo_next_cost": nextHifoCost,
	}, nil
}

// DividendsReport strictly separates Realized Received Cash Dividends (from broker_transactions)
// from Projected Upcoming 45D & Annual Dividends (from fundamentals + current fractional shares).
func (s *Service) DividendsReport(ctx context.Context, summary domain.PortfolioSummary, funds map[string]domain.FundamentalData, accountFilter string, isDemo bool) (domain.DividendLedgerReport, error) {
	var txs, taxTxs, journalFees []domain.BrokerTransaction
	var err error
	if isDemo {
		txs, err = s.loadTransactions(ctx, sqlite.TransactionFilter{
			TxType:    "DIVIDEND",
			AccountID: accountFilter,
		}, true)
		if err != nil {
			return domain.DividendLedgerReport{}, err
		}
		taxTxs, _ = s.loadTransactions(ctx, sqlite.TransactionFilter{
			TxType:    "TAX",
			AccountID: accountFilter,
			Days:      365,
		}, true)
	} else {
		s.ensureEmptySymbolsBackfilled(ctx)
		txs, err = s.store.ListAllBrokerTransactionsByType(ctx, "DIVIDEND", accountFilter)
		if err != nil {
			return domain.DividendLedgerReport{}, err
		}
		s.resolveTransactionsSlice(ctx, txs, false, true)
		taxTxs, _ = s.store.ListAllBrokerTransactionsByType(ctx, "TAX", accountFilter)
		journalFees, _ = s.store.ListAllBrokerTransactionsByType(ctx, "JOURNAL", accountFilter)
	}
	for _, jf := range journalFees {
		if strings.EqualFold(jf.SubType, "BROKER_FEE") {
			dl := strings.ToLower(jf.Description)
			if strings.Contains(dl, "adr") || strings.Contains(dl, "custody") || strings.Contains(dl, "pass-through") || strings.Contains(dl, "depositary") {
				taxTxs = append(taxTxs, jf)
			}
		}
	}

	effSummary := domain.FilterPortfolioByAccount(summary, accountFilter)

	monthMap := map[string]*domain.MonthlyDividendStat{}
	received := make([]domain.ReceivedDividendItem, 0, len(txs))
	receivedTotal := 0.0

	for _, t := range txs {
		// Exclude DRIP REINVEST rows so reinvestment debits neither offset nor double-count received cash dividends.
		if strings.EqualFold(strings.TrimSpace(t.Side), "REINVEST") {
			continue
		}
		// Treat IBKR Flex dividend withholding rows as tax rather than mixing negative tax into gross ReceivedTotal.
		if isDividendWithholdingTx(t) {
			taxTxs = append(taxTxs, t)
			continue
		}
		amt := math.Round(t.NetAmount*100) / 100
		receivedTotal += amt
		d := t.TradeDate
		if d == "" && len(t.TxTime) >= 10 {
			d = t.TxTime[:10]
		}
		received = append(received, domain.ReceivedDividendItem{
			TxID:         t.TxID,
			Broker:       t.Broker,
			AccountID:    t.AccountID,
			AccountLabel: t.AccountLabel,
			Symbol:       t.Symbol,
			Date:         d,
			NetAmount:    amt,
			Description:  t.Description,
		})
		if len(d) >= 7 {
			m := d[:7]
			st, ok := monthMap[m]
			if !ok {
				st = &domain.MonthlyDividendStat{Month: m}
				monthMap[m] = st
			}
			st.Received = math.Round((st.Received+amt)*100) / 100
		}
	}

	nowET := s.clock.NowET()
	todayStr := nowET.Format("2006-01-02")
	horizonStr := nowET.AddDate(0, 0, 45).Format("2006-01-02")
	upcoming := make([]domain.UpcomingDividendItem, 0)
	proj45D := 0.0

	k1Syms := divK1Syms
	foreignDomiciledSyms := divForeignDomiciledSyms
	usIntlETFSyms := divUSIntlETFSyms
	adrSyms := divADRSyms
	var k1Hits, foreignHits, usIntlETFHits, adrHits []string
	adrFeeTotal := 0.0
	cutoff365 := nowET.AddDate(0, 0, -365).Format("2006-01-02")
	for _, tt := range taxTxs {
		td := tt.TradeDate
		if td == "" && len(tt.TxTime) >= 10 {
			td = tt.TxTime[:10]
		}
		if td != "" && td < cutoff365 {
			continue
		}
		subUpper := strings.ToUpper(strings.TrimSpace(tt.SubType))
		lowDesc := strings.ToLower(strings.TrimSpace(tt.Description))
		if strings.Contains(subUpper, "WITHHOLDING") || isDividendWithholdingTx(tt) {
			continue
		}
		if strings.Contains(subUpper, "ADR_FEE") ||
			strings.Contains(lowDesc, "adr fee") ||
			strings.Contains(lowDesc, "adr pass") ||
			strings.Contains(lowDesc, "pass-through") ||
			strings.Contains(lowDesc, "custody") ||
			strings.Contains(lowDesc, "depositary fee") {
			adrFeeTotal += math.Abs(tt.NetAmount)
		}
	}

	for _, p := range effSummary.Positions {
		qty := p.Quantity
		if qty <= 0 {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if k1Syms[sym] {
			k1Hits = append(k1Hits, sym)
		}
		if foreignDomiciledSyms[sym] || strings.HasSuffix(sym, ".L") || strings.HasSuffix(sym, ".IR") || strings.HasSuffix(sym, ".AS") {
			foreignHits = append(foreignHits, sym)
		}
		if usIntlETFSyms[sym] {
			usIntlETFHits = append(usIntlETFHits, sym)
		}
		if adrSyms[sym] {
			adrHits = append(adrHits, sym)
		}

		f := funds[p.Symbol]
		if f.NextEx != "" && f.NextEx >= todayStr && f.NextEx <= horizonStr {
			ps := f.NextPs
			est := false
			if ps <= 0 {
				ps = f.EstimatedNextPs
				est = true
			}
			if ps > 0 {
				payDate := ""
				for _, dh := range f.DivHistory {
					if dh.ExDate == f.NextEx && dh.PayDate != "" {
						payDate = dh.PayDate
						break
					}
				}
				cash := math.Round(ps*qty*100) / 100
				proj45D += cash
				upcoming = append(upcoming, domain.UpcomingDividendItem{
					Symbol:        p.Symbol,
					ExDate:        f.NextEx,
					PayDate:       payDate,
					PerShare:      ps,
					Estimated:     est,
					SharesHeld:    math.Round(qty*10000) / 10000,
					ProjectedCash: cash,
				})
				if len(f.NextEx) >= 7 {
					m := f.NextEx[:7]
					st, ok := monthMap[m]
					if !ok {
						st = &domain.MonthlyDividendStat{Month: m}
						monthMap[m] = st
					}
					st.Projected = math.Round((st.Projected+cash)*100) / 100
				}
			}
		}
	}
	sort.Slice(upcoming, func(i, j int) bool { return upcoming[i].ExDate < upcoming[j].ExDate })

	monthly := make([]domain.MonthlyDividendStat, 0, len(monthMap))
	for _, st := range monthMap {
		monthly = append(monthly, *st)
	}
	sort.Slice(monthly, func(i, j int) bool { return monthly[i].Month < monthly[j].Month })

	projAnnual := math.Round(effSummary.AnnualDividend*100) / 100
	// Per-holding multi-country WHT model (CN NRA with W-8BEN):
	// Foreign WHT depends on issuer domicile; CN top-up = max(0, 20% - foreignWHT);
	// when foreign WHT > 20%, excess is non-refundable so effective tax = foreignWHT.
	foreignWHTRate := func(sym string) float64 {
		// K-1 / MLP / PTP partnerships can face up to 37% non-refundable ECI withholding.
		if k1Syms[sym] {
			return 0.37
		}
		switch sym {
		// UK / Singapore / HK origin: 0% foreign dividend WHT -> 20% CN declaration
		case "HSBC", "BP", "SHEL", "UL", "AZN", "ARM", "SE", "GRAB", "BTI", "RIO", "GSK", "DEO", "NGG", "VOD", "ES3":
			return 0.0
		// >20% high-WHT jurisdictions (Taiwan 21%, Denmark 27%, Germany 26.375%, Switzerland 35%, France 25%)
		case "TSM":
			return 0.21
		case "NVO":
			return 0.27
		case "SAP":
			return 0.26375
		case "UBS", "NSRGY":
			return 0.35
		case "TTE", "SNY", "LVMUY":
			return 0.25
		// 15% treaty/statutory jurisdictions (NL, JP, CA)
		case "ASML", "RY", "TD", "BNS", "BMO", "CM", "SONY", "TM", "SHOP":
			return 0.15
		// Default US domestic stock / ETF under W-8BEN US-CN treaty: 10%
		default:
			return 0.10
		}
	}

	var estForeignWHT, estCNTopUp, divSumCheck float64
	var highWHTHits []string
	for _, p := range effSummary.Positions {
		if p.Quantity <= 0 || p.AnnualDividend <= 0 {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		rate := foreignWHTRate(sym)
		if rate > 0.20 {
			highWHTHits = append(highWHTHits, fmt.Sprintf("%s(%.1f%%)", sym, rate*100))
		}
		divSumCheck += p.AnnualDividend
		estForeignWHT += p.AnnualDividend * rate
		if rate < 0.20 {
			estCNTopUp += p.AnnualDividend * (0.20 - rate)
		}
	}
	if divSumCheck <= 0 && projAnnual > 0 {
		estForeignWHT = projAnnual * 0.10
		estCNTopUp = projAnnual * 0.10
	}
	estUSWithholding := math.Round(estForeignWHT*100) / 100
	estCNTopUp = math.Round(estCNTopUp*100) / 100
	estNetAnnual := math.Round(math.Max(0, projAnnual-estUSWithholding-estCNTopUp-adrFeeTotal)*100) / 100
	estNetYield := 0.0
	if projAnnual > 0 && effSummary.PortfolioYield > 0 {
		estNetYield = math.Round(effSummary.PortfolioYield*(estNetAnnual/projAnnual)*100) / 100
	} else if effSummary.MarketValue > 0 && estNetAnnual > 0 {
		estNetYield = math.Round((estNetAnnual/effSummary.MarketValue)*10000) / 100
	}

	var warnings []string
	if len(highWHTHits) > 0 {
		sort.Strings(highWHTHits)
		warnings = append(warnings, fmt.Sprintf("高来源国预扣税（>20%% 不可退税）预警（%s）：来源国股息预扣率已超中国大陆 20%% 抵免上限，超额税款无法在国内退税，实际股息税负等于来源国税率", strings.Join(highWHTHits, ", ")))
	}
	if len(k1Hits) > 0 {
		sort.Strings(k1Hits)
		warnings = append(warnings, fmt.Sprintf("K-1 合伙企业/MLP/PTP/商品信托预警（%s）：可能面临高达 37%% ECI 预扣税、IRC §1446(f) 10%% 卖出总金额预扣税与复杂 K-1 税务申报", strings.Join(k1Hits, ", ")))
	}
	if len(foreignHits) > 0 {
		sort.Strings(foreignHits)
		warnings = append(warnings, fmt.Sprintf("非美注册/UCITS ETF 预警（%s）：无法享受中美 W-8BEN 10%% 税收协定，可能存在 15%%–30%% 基金底层预扣+CN 20%% 重复税负", strings.Join(foreignHits, ", ")))
	}
	if len(usIntlETFHits) > 0 {
		sort.Strings(usIntlETFHits)
		warnings = append(warnings, fmt.Sprintf("美国注册国际 ETF 双重税负拖累预警（%s）：底层海外股息在基金层已被来源国预扣（NRA 无法抵免 FTC），美股派息层再按 W-8BEN 10%% + CN 补税 10%% 征收，建议对比直持 ADR 或本土标的税后净股息率", strings.Join(usIntlETFHits, ", ")))
	}
	if len(adrHits) > 0 || adrFeeTotal > 0 {
		sort.Strings(adrHits)
		var msg string
		switch {
		case len(adrHits) > 0 && adrFeeTotal > 0:
			msg = fmt.Sprintf("ADR 托管费与高预扣预警（%s）：近一年账单已实扣 $%.2f ADR 托管/外国费用（已从税后预计净分红中扣减），存托银行每年通常收取 $0.01–$0.05/股", strings.Join(adrHits, ", "), adrFeeTotal)
		case len(adrHits) > 0:
			msg = fmt.Sprintf("ADR 托管费与高预扣预警（%s）：存托银行每年通常收取 $0.01–$0.05/股 ADR 托管费", strings.Join(adrHits, ", "))
		default:
			msg = fmt.Sprintf("近一年账单检测到 $%.2f ADR 托管/外国预扣费用，已从税后预计净分红中扣减", adrFeeTotal)
		}
		warnings = append(warnings, msg)
	}

	return domain.DividendLedgerReport{
		ReceivedTotal:        math.Round(receivedTotal*100) / 100,
		ProjectedAnnual:      projAnnual,
		Projected45D:         math.Round(proj45D*100) / 100,
		PortfolioYield:       effSummary.PortfolioYield,
		TaxProfile:           "CN_NRA_W8BEN",
		EstUSWithholding:     estUSWithholding,
		EstCNTopUpTax:        estCNTopUp,
		EstNetAnnualAfterTax: estNetAnnual,
		EstNetYieldPct:       estNetYield,
		TaxWarnings:          warnings,
		Received:             received,
		Upcoming45D:          upcoming,
		Monthly:              monthly,
	}, nil
}
