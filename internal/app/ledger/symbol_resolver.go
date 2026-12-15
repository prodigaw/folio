package ledger

import (
	"context"
	"strings"
	"time"
	"unicode"

	"folio/internal/domain"
)

// DescSymbolFinder is optionally implemented by broker adapters (such as Schwab)
// that support description-to-instrument lookup when local caches miss.
type DescSymbolFinder interface {
	SearchInstrumentsByDesc(ctx context.Context, query string) ([]domain.SearchResult, error)
}

var txTypesEligibleForSymbolResolution = []string{"DIVIDEND", "JOURNAL", "SPLIT", "TAX"}

var streetAbbrev = map[string]string{
	"INC":         "INCORPORATED",
	"CORP":        "CORPORATION",
	"CO":          "COMPANY",
	"COS":         "COMPANIES",
	"LTD":         "LIMITED",
	"HLDGS":       "HOLDINGS",
	"HLDG":        "HOLDING",
	"GRP":         "GROUP",
	"INTL":        "INTERNATIONAL",
	"TECH":        "TECHNOLOGY",
	"TECHS":       "TECHNOLOGIES",
	"TECHN":       "TECHNOLOGY",
	"INSTRS":      "INSTRUMENTS",
	"INSTR":       "INSTRUMENT",
	"SEMICOND":    "SEMICONDUCTOR",
	"SEMICONDUCT": "SEMICONDUCTOR",
	"SEMI":        "SEMICONDUCTOR",
	"FINL":        "FINANCIAL",
	"FIN":         "FINANCIAL",
	"COMM":        "COMMUNICATIONS",
	"COMMUNS":     "COMMUNICATIONS",
	"COMMS":       "COMMUNICATIONS",
	"MGMT":        "MANAGEMENT",
	"SYS":         "SYSTEMS",
	"SVCS":        "SERVICES",
	"SVC":         "SERVICE",
	"TR":          "TRUST",
	"FD":          "FUND",
	"FDS":         "FUNDS",
	"EQ":          "EQUITY",
	"EQTY":        "EQUITY",
	"EQS":         "EQUITIES",
	"BD":          "BOND",
	"TRSY":        "TREASURY",
	"TREAS":       "TREASURY",
	"DIV":         "DIVIDEND",
	"DIVID":       "DIVIDEND",
	"MFG":         "MANUFACTURING",
	"LABS":        "LABORATORIES",
	"LAB":         "LABORATORY",
	"PHARM":       "PHARMACEUTICALS",
	"PHARMA":      "PHARMACEUTICALS",
	"ELEC":        "ELECTRIC",
	"ELECTR":      "ELECTRONICS",
	"AERO":        "AEROSPACE",
	"PRODS":       "PRODUCTS",
	"PROD":        "PRODUCT",
	"AMER":        "AMERICAN",
	"NATL":        "NATIONAL",
	"DEV":         "DEVELOPMENT",
	"IND":         "INDUSTRIES",
	"INDS":        "INDUSTRIES",
	"INDL":        "INDUSTRIAL",
	"ENGR":        "ENGINEERING",
	"ENERG":       "ENERGY",
	"SOLNS":       "SOLUTIONS",
	"SOLN":        "SOLUTION",
	"MKT":         "MARKET",
	"MKTS":        "MARKETS",
	"CAP":         "CAPITAL",
	"PTNRS":       "PARTNERS",
	"PRTNR":       "PARTNER",
	"ASSOC":       "ASSOCIATES",
	"WTD":         "WEIGHTED",
	"SEL":         "SELECT",
	"SECT":        "SECTOR",
	"UTIL":        "UTILITIES",
	"HLTH":        "HEALTH",
	"HLTHCR":      "HEALTHCARE",
	"CNSMR":       "CONSUMER",
	"STPL":        "STAPLES",
	"STP":         "STAPLES",
	"PROP":        "PROPERTIES",
	"PROPS":       "PROPERTIES",
	"COMMUN":      "COMMUNICATIONS",
	"TELECOM":     "TELECOMMUNICATIONS",
	"TELECOMM":    "TELECOMMUNICATIONS",
	"BIO":         "BIOSCIENCES",
	"THERAP":      "THERAPEUTICS",
	"DIAG":        "DIAGNOSTICS",
	"MATLS":       "MATERIALS",
	"RES":         "RESOURCES",
	"SVGS":        "SAVINGS",
	"BANCORP":     "BANCORP",
	"ENTMT":       "ENTERTAINMENT",
}

var legalNoiseTokens = map[string]bool{
	"INCORPORATED": true,
	"CORPORATION":  true,
	"COMPANY":      true,
	"COMPANIES":    true,
	"LIMITED":      true,
	"PLC":          true,
	"LP":           true,
	"LLP":          true,
	"LLC":          true,
	"NV":           true,
	"SA":           true,
	"AG":           true,
	"SE":           true,
	"OYJ":          true,
	"THE":          true,
	"AND":          true,
	"OF":           true,
}

var genericFundTailTokens = map[string]bool{
	"ETF":      true,
	"FUND":     true,
	"FUNDS":    true,
	"TRUST":    true,
	"SHARE":    true,
	"SHARES":   true,
	"HOLDING":  true,
	"HOLDINGS": true,
	"GROUP":    true,
}

var taxNoiseTokens = map[string]bool{
	"ADR":         true,
	"FEE":         true,
	"FEES":        true,
	"PASS":        true,
	"THRU":        true,
	"THROUGH":     true,
	"CUSTODY":     true,
	"FOREIGN":     true,
	"TAX":         true,
	"WITHHOLDING": true,
	"WITHHELD":    true,
	"NRA":         true,
	"DIVIDEND":    true,
}

type symbolCandidate struct {
	Symbol         string
	CoreTokens     []string
	TrimmedTokens  []string
	InUserUniverse bool
}

type symbolNameIndex struct {
	candidates   []symbolCandidate
	userUniverse map[string]bool
	seenKeys     map[string]bool
}

func newSymbolNameIndex() *symbolNameIndex {
	return &symbolNameIndex{
		userUniverse: map[string]bool{},
		seenKeys:     map[string]bool{},
	}
}

func (idx *symbolNameIndex) markUserSymbol(sym string) {
	u := strings.ToUpper(strings.TrimSpace(sym))
	if u != "" {
		idx.userUniverse[u] = true
	}
}

func (idx *symbolNameIndex) addCandidate(sym, name string, inUser bool) {
	u := strings.ToUpper(strings.TrimSpace(sym))
	if u == "" || u == "CURRENCY_USD" {
		return
	}
	if _, err := domain.ValidateSymbol(u); err != nil {
		return
	}
	if inUser {
		idx.userUniverse[u] = true
	}
	core := normSecurityTokens(name, false)
	if len(core) == 0 {
		return
	}
	dedupeKey := u + "|" + strings.Join(core, " ")
	if idx.seenKeys[dedupeKey] {
		if inUser {
			for i := range idx.candidates {
				if idx.candidates[i].Symbol == u {
					idx.candidates[i].InUserUniverse = true
				}
			}
		}
		return
	}
	idx.seenKeys[dedupeKey] = true
	idx.candidates = append(idx.candidates, symbolCandidate{
		Symbol:         u,
		CoreTokens:     core,
		TrimmedTokens:  stripTrailingGenericTokens(core),
		InUserUniverse: inUser || idx.userUniverse[u],
	})
}

func (idx *symbolNameIndex) refreshUserFlags() {
	for i := range idx.candidates {
		if idx.userUniverse[idx.candidates[i].Symbol] {
			idx.candidates[i].InUserUniverse = true
		}
	}
}

const (
	symbolIndexCacheTTL     = 5 * time.Minute
	unresolvedLocalTTL      = 30 * time.Minute
	unresolvedRemoteTTL     = 24 * time.Hour
	maxUnresolvedCacheItems = 512
)

func (s *Service) invalidateSymbolResolverCache() {
	s.symResMu.Lock()
	s.symIdx = nil
	s.symIdxAt = time.Time{}
	clear(s.unresolvedLocal)
	s.symResMu.Unlock()
}

func (s *Service) getCachedSymbolNameIndex(ctx context.Context) *symbolNameIndex {
	s.symResMu.RLock()
	if s.symIdx != nil && time.Since(s.symIdxAt) < symbolIndexCacheTTL {
		idx := s.symIdx
		s.symResMu.RUnlock()
		return idx
	}
	s.symResMu.RUnlock()

	idx := s.buildSymbolNameIndex(ctx)
	if ctx.Err() == nil {
		s.symResMu.Lock()
		s.symIdx = idx
		s.symIdxAt = time.Now()
		s.symResMu.Unlock()
	}
	return idx
}

func (s *Service) buildSymbolNameIndex(ctx context.Context) *symbolNameIndex {
	idx := newSymbolNameIndex()
	if s.store != nil {
		if pos, err := s.store.GetAccountPositions(ctx); err == nil {
			for _, p := range pos {
				idx.markUserSymbol(p.Symbol)
				idx.addCandidate(p.Symbol, p.Description, true)
			}
		}
		if histSyms, err := s.store.ListKnownTransactionSymbols(ctx); err == nil {
			for sym, desc := range histSyms {
				idx.markUserSymbol(sym)
				if desc != "" {
					idx.addCandidate(sym, desc, true)
				}
			}
		}
		if quotes, err := s.store.GetQuotesLite(ctx); err == nil {
			for sym, q := range quotes {
				idx.addCandidate(sym, q.Name, false)
			}
		}
		if instNames, err := s.store.ListInstrumentNames(ctx); err == nil {
			for sym, name := range instNames {
				idx.addCandidate(sym, name, false)
			}
		}
	}
	for _, cat := range domain.USCatalog() {
		idx.addCandidate(cat.Symbol, cat.Name, false)
	}
	idx.refreshUserFlags()
	return idx
}

func isEligibleForSymbolResolution(tx domain.BrokerTransaction) bool {
	if strings.TrimSpace(tx.Symbol) != "" || strings.TrimSpace(tx.Description) == "" {
		return false
	}
	tt := strings.ToUpper(strings.TrimSpace(tx.TxType))
	for _, allowed := range txTypesEligibleForSymbolResolution {
		if tt == allowed {
			return !looksNonSecurityDescription(tx.Description)
		}
	}
	return false
}

func looksNonSecurityDescription(desc string) bool {
	low := strings.ToLower(strings.TrimSpace(desc))
	if low == "" {
		return true
	}
	for _, kw := range []string{
		"margin interest", "debit interest", "credit interest", "free credit",
		"obatch", "sma adj", "tfr ", "wire ", "ach ", "electronic fund",
		"cash receipt", "cash disbursement", "bank transfer", "sweep",
	} {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}

func normSecurityTokens(raw string, stripTax bool) []string {
	var buf strings.Builder
	buf.Grow(len(raw))
	for _, r := range strings.ToUpper(raw) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			buf.WriteRune(r)
		} else {
			buf.WriteByte(' ')
		}
	}
	parts := strings.Fields(buf.String())
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if exp, ok := streetAbbrev[p]; ok {
			p = exp
		}
		if legalNoiseTokens[p] {
			continue
		}
		if stripTax && taxNoiseTokens[p] {
			continue
		}
		if p == "CL" {
			p = "CLASS"
		}
		out = append(out, p)
	}
	return out
}

func stripTrailingGenericTokens(tokens []string) []string {
	end := len(tokens)
	for end > 1 && genericFundTailTokens[tokens[end-1]] {
		end--
	}
	return tokens[:end]
}

func equalTokenSlices(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func tokenMatches(a, b string) bool {
	if a == b {
		return true
	}
	short, long := a, b
	shortR := []rune(short)
	longR := []rune(long)
	if len(shortR) > len(longR) {
		shortR, longR = longR, shortR
	}
	if len(shortR) < 4 {
		return false
	}
	// Require matching 2-character rune prefix so abbreviations like SEMICONDUCT -> SEMICONDUCTOR
	// or INSTRS -> INSTRUMENTS match while staying UTF-8 safe for non-ASCII descriptions.
	if shortR[0] != longR[0] || shortR[1] != longR[1] {
		return false
	}
	si := 0
	for li := 0; li < len(longR) && si < len(shortR); li++ {
		if longR[li] == shortR[si] {
			si++
		}
	}
	return si == len(shortR)
}

func allTokensMatch(a, b []string) bool {
	if len(a) != len(b) || len(a) == 0 {
		return false
	}
	for i := range a {
		if !tokenMatches(a[i], b[i]) {
			return false
		}
	}
	return true
}

func prefixTokensMatch(desc, cand []string) bool {
	if len(desc) == 0 || len(desc) >= len(cand) {
		return false
	}
	if len(desc) == 1 && len(desc[0]) < 5 {
		return false
	}
	for i := range desc {
		if !tokenMatches(desc[i], cand[i]) {
			return false
		}
	}
	return true
}

func shareClassConflict(desc, cand []string) bool {
	extractClass := func(toks []string) string {
		for i := 0; i < len(toks)-1; i++ {
			if toks[i] == "CLASS" && (toks[i+1] == "A" || toks[i+1] == "B" || toks[i+1] == "C") {
				return toks[i+1]
			}
		}
		return ""
	}
	dc := extractClass(desc)
	cc := extractClass(cand)
	return dc != "" && cc != "" && dc != cc
}

func resolveSymbolForDescription(txType, desc string, idx *symbolNameIndex) string {
	if idx == nil || len(idx.candidates) == 0 {
		return ""
	}
	isTax := strings.EqualFold(strings.TrimSpace(txType), "TAX")
	descCore := normSecurityTokens(desc, isTax)
	if len(descCore) == 0 {
		return ""
	}
	descTrimmed := stripTrailingGenericTokens(descCore)

	bestScore := 0
	bestSyms := map[string]bool{}

	for _, cand := range idx.candidates {
		if shareClassConflict(descCore, cand.CoreTokens) {
			continue
		}
		score := 0
		switch {
		case equalTokenSlices(descCore, cand.CoreTokens):
			score = 100
		case equalTokenSlices(descTrimmed, cand.TrimmedTokens):
			score = 92
		case allTokensMatch(descCore, cand.CoreTokens):
			score = 84
		case allTokensMatch(descTrimmed, cand.TrimmedTokens):
			score = 80
		case cand.InUserUniverse && prefixTokensMatch(descTrimmed, cand.TrimmedTokens):
			score = 72
		}
		if score == 0 {
			continue
		}
		if cand.InUserUniverse {
			score += 20
		}
		if score > bestScore {
			bestScore = score
			bestSyms = map[string]bool{cand.Symbol: true}
		} else if score == bestScore {
			bestSyms[cand.Symbol] = true
		}
	}

	if len(bestSyms) != 1 || bestScore < 80 {
		return ""
	}
	for sym := range bestSyms {
		return sym
	}
	return ""
}

func buildRemoteDescQuery(desc string) string {
	toks := normSecurityTokens(desc, false)
	if len(toks) == 0 {
		return ""
	}
	if len(toks) > 4 {
		toks = toks[:4]
	}
	return strings.Join(toks, " ")
}

func (s *Service) isRecentlyUnresolvedLocal(key string, now time.Time) bool {
	s.symResMu.RLock()
	at, ok := s.unresolvedLocal[key]
	s.symResMu.RUnlock()
	return ok && now.Sub(at) < unresolvedLocalTTL
}

func (s *Service) markUnresolvedLocal(keys []string, now time.Time) {
	if len(keys) == 0 {
		return
	}
	s.symResMu.Lock()
	if s.unresolvedLocal == nil {
		s.unresolvedLocal = map[string]time.Time{}
	}
	if len(s.unresolvedLocal)+len(keys) > maxUnresolvedCacheItems {
		clear(s.unresolvedLocal)
	}
	for _, k := range keys {
		s.unresolvedLocal[k] = now
	}
	s.symResMu.Unlock()
}

func (s *Service) isRecentlyUnresolvedRemote(q string, now time.Time) bool {
	s.symResMu.RLock()
	at, ok := s.unresolvedRemote[q]
	s.symResMu.RUnlock()
	return ok && now.Sub(at) < unresolvedRemoteTTL
}

func (s *Service) markUnresolvedRemote(q string, now time.Time) {
	s.symResMu.Lock()
	if s.unresolvedRemote == nil {
		s.unresolvedRemote = map[string]time.Time{}
	}
	if len(s.unresolvedRemote) >= maxUnresolvedCacheItems {
		clear(s.unresolvedRemote)
	}
	s.unresolvedRemote[q] = now
	s.symResMu.Unlock()
}

func (s *Service) resolveTransactionsSlice(ctx context.Context, txs []domain.BrokerTransaction, allowRemote bool, persist bool) bool {
	now := time.Now()
	need := false
	for i := range txs {
		if !isEligibleForSymbolResolution(txs[i]) {
			continue
		}
		if allowRemote || !s.isRecentlyUnresolvedLocal(strings.ToUpper(strings.TrimSpace(txs[i].TxType))+"\x00"+strings.TrimSpace(txs[i].Description), now) {
			need = true
			break
		}
	}
	if !need {
		return false
	}

	var idx *symbolNameIndex
	if allowRemote {
		idx = s.buildSymbolNameIndex(ctx)
	} else {
		idx = s.getCachedSymbolNameIndex(ctx)
	}
	updates := map[string]string{}
	var unresolvedIdx []int
	var negLocalKeys []string

	for i := range txs {
		if !isEligibleForSymbolResolution(txs[i]) {
			continue
		}
		localKey := strings.ToUpper(strings.TrimSpace(txs[i].TxType)) + "\x00" + strings.TrimSpace(txs[i].Description)
		if !allowRemote && s.isRecentlyUnresolvedLocal(localKey, now) {
			continue
		}
		if sym := resolveSymbolForDescription(txs[i].TxType, txs[i].Description, idx); sym != "" {
			txs[i].Symbol = sym
			if txs[i].TxID != "" {
				updates[txs[i].TxID] = sym
			}
		} else {
			unresolvedIdx = append(unresolvedIdx, i)
			if !allowRemote {
				negLocalKeys = append(negLocalKeys, localKey)
			}
		}
	}

	if allowRemote && len(unresolvedIdx) > 0 && s.registry != nil {
		var finder DescSymbolFinder
		for _, ad := range s.registry.Enabled() {
			if f, ok := ad.(DescSymbolFinder); ok {
				finder = f
				break
			}
		}
		if finder != nil {
			queried := map[string]bool{}
			lookups := 0
			for _, i := range unresolvedIdx {
				q := buildRemoteDescQuery(txs[i].Description)
				if q == "" || queried[q] || lookups >= 8 || s.isRecentlyUnresolvedRemote(q, now) {
					continue
				}
				queried[q] = true
				lookups++
				if hits, err := finder.SearchInstrumentsByDesc(ctx, q); err == nil {
					for _, h := range hits {
						idx.addCandidate(h.Symbol, h.Name, false)
					}
					if len(hits) == 0 {
						s.markUnresolvedRemote(q, now)
					}
				}
			}
			idx.refreshUserFlags()
			for _, i := range unresolvedIdx {
				if sym := resolveSymbolForDescription(txs[i].TxType, txs[i].Description, idx); sym != "" {
					txs[i].Symbol = sym
					if txs[i].TxID != "" {
						updates[txs[i].TxID] = sym
					}
				} else {
					if q := buildRemoteDescQuery(txs[i].Description); q != "" && queried[q] {
						s.markUnresolvedRemote(q, now)
					}
					negLocalKeys = append(negLocalKeys, strings.ToUpper(strings.TrimSpace(txs[i].TxType))+"\x00"+strings.TrimSpace(txs[i].Description))
				}
			}
		}
	}

	if len(negLocalKeys) > 0 {
		s.markUnresolvedLocal(negLocalKeys, now)
	}
	if persist && len(updates) > 0 && s.store != nil {
		_ = s.store.UpdateBrokerTransactionSymbols(ctx, updates)
	}
	return len(updates) > 0
}

func (s *Service) backfillEmptySymbols(ctx context.Context, allowRemote bool) bool {
	if s.store == nil || s.cfgMgr.IsMock() {
		return true
	}
	rows, err := s.store.ListEmptySymbolTransactions(ctx, txTypesEligibleForSymbolResolution)
	if err != nil {
		return false
	}
	if len(rows) == 0 {
		return true
	}
	s.resolveTransactionsSlice(ctx, rows, allowRemote, true)
	return ctx.Err() == nil
}

func (s *Service) ensureEmptySymbolsBackfilled(ctx context.Context) {
	if s.store == nil || s.cfgMgr.IsMock() || s.backfillDone.Load() {
		return
	}
	s.backfillMu.Lock()
	defer s.backfillMu.Unlock()
	if s.backfillDone.Load() {
		return
	}
	if s.backfillEmptySymbols(ctx, false) {
		s.backfillDone.Store(true)
	}
}
