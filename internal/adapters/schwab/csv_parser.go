package schwab

import (
	"encoding/csv"
	"fmt"
	"io"
	"regexp"
	"strings"

	"folio/internal/config"
	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

var (
	colMap = map[string][]string{
		"symbol":       {"symbol", "ticker", "代码", "股票代码"},
		"description":  {"description", "security description", "name", "名称", "证券名称"},
		"quantity":     {"quantity", "qty", "shares", "数量", "持股数量"},
		"avg_cost":     {"average cost", "avg cost", "average price", "avg price", "cost/share", "cost per share", "平均成本", "成本价"},
		"cost_basis":   {"cost basis", "total cost", "cost", "成本总额", "总成本"},
		"market_value": {"market value", "mkt value", "mkt val", "market val", "市值"},
		"price":        {"price", "last price", "last", "现价", "最新价"},
		"asset_type":   {"security type", "asset type", "type", "证券类型"},
		"account":      {"account", "account number", "账户", "账户号码"},
	}

	assetTypeMap = map[string]string{
		"equity": "EQUITY", "stock": "EQUITY", "股票": "EQUITY",
		"etf": "ETF", "etfs": "ETF", "exchange traded fund": "ETF",
		"etfs & closed end funds": "ETF", "etfs and closed end funds": "ETF",
		"closed end funds": "ETF",
		"mutual fund":      "MUTUAL_FUND", "mutual funds": "MUTUAL_FUND",
		"fund": "MUTUAL_FUND", "基金": "MUTUAL_FUND",
		"option": "OPTION", "options": "OPTION", "期权": "OPTION",
		"cash": "CASH", "cash & cash investments": "CASH",
		"cash and money market": "CASH", "money market": "CASH",
		"fixed income": "FIXED_INCOME", "bond": "FIXED_INCOME", "债券": "FIXED_INCOME",
	}

	cashKeywords = []string{
		"cash & cash investments", "cash and money market", "cash", "money market", "现金", "货币基金",
	}

	wsRe          = regexp.MustCompile(`\s+`)
	acctBannerRe  = regexp.MustCompile(`(?i)account\s+(.+?)\s*\.{2,}\s*(\d{2,})`)
	sectionAcctRe = regexp.MustCompile(`\.{2,}\s*(\d{2,})\b`)
	// Supports standard tickers AND 9-char alphanumeric CUSIPs (e.g. Treasury bills 912797...)!
	symOrCusipRe = regexp.MustCompile(`^[A-Z0-9][A-Z0-9.\-]{0,11}$`)
)

// CSVParseResult contains normalized per-account positions, explicit cash balances,
// SawCash (true even if cash is $0.00 so old non-zero cash is properly cleared!), and warnings.
type CSVParseResult struct {
	Positions []domain.AccountPosition
	Cash      []domain.CashBalance
	SawCash   bool
	Warnings  []string
}

func normHeader(s string) string {
	s = strings.ReplaceAll(s, "\ufeff", "")
	s = strings.TrimSpace(strings.ToLower(s))
	return wsRe.ReplaceAllString(s, " ")
}

func colVariants(h string) []string {
	out := []string{h}
	if head, _, ok := strings.Cut(h, " ("); ok {
		out = append(out, strings.TrimSpace(head))
	}
	return out
}

func findColumns(header []string) map[string]int {
	norm := make([]string, len(header))
	for i, h := range header {
		norm[i] = normHeader(h)
	}
	found := map[string]int{}
	used := map[int]bool{}

	// Pass 1: exact match
	keysOrder := []string{"symbol", "description", "quantity", "avg_cost", "cost_basis", "market_value", "price", "asset_type", "account"}
	for _, key := range keysOrder {
		names := colMap[key]
		for i, h := range norm {
			if used[i] || h == "" {
				continue
			}
			matched := false
			for _, v := range colVariants(h) {
				for _, n := range names {
					if v == n || v == strings.ReplaceAll(n, " ", "") {
						matched = true
						break
					}
				}
				if matched {
					break
				}
			}
			if matched {
				found[key] = i
				used[i] = true
				break
			}
		}
	}

	// Pass 2: prefix match with explicit disambiguation (Cost Per Share vs Cost Basis, Price Change vs Price)
	for _, key := range keysOrder {
		if _, ok := found[key]; ok {
			continue
		}
		names := colMap[key]
		for i, h := range norm {
			if used[i] || h == "" {
				continue
			}
			if key == "price" && (strings.Contains(h, "change") || strings.Contains(h, "chng")) {
				continue
			}
			if key == "cost_basis" && (strings.Contains(h, "per share") || strings.Contains(h, "/share")) {
				continue
			}
			matched := false
			for _, v := range colVariants(h) {
				for _, n := range names {
					if strings.HasPrefix(v, n+" ") {
						matched = true
						break
					}
				}
				if matched {
					break
				}
			}
			if matched {
				found[key] = i
				used[i] = true
				break
			}
		}
	}
	return found
}

// detectDelimiter inspects lines looking for actual tabular header candidates rather than
// blindly sniffing line 1 (which often contains prose with commas like "Positions as of Nov 22, 2026").
func detectDelimiter(text string) rune {
	lines := strings.Split(text, "\n")
	candidates := []rune{',', ';', '\t'}
	bestDelim := ','
	bestScore := -1
	limit := len(lines)
	if limit > 30 {
		limit = 30
	}
	for _, d := range candidates {
		score := 0
		for _, ln := range lines[:limit] {
			low := strings.ToLower(ln)
			if strings.Contains(low, "symbol") || strings.Contains(low, "quantity") || strings.Contains(low, "代码") {
				score += strings.Count(ln, string(d)) * 10
			}
			score += strings.Count(ln, string(d))
		}
		if score > bestScore {
			bestScore = score
			bestDelim = d
		}
	}
	return bestDelim
}

func readAllRows(text string) ([][]string, error) {
	delim := detectDelimiter(text)
	r := csv.NewReader(strings.NewReader(strings.ReplaceAll(text, "\r\n", "\n")))
	r.Comma = delim
	r.FieldsPerRecord = -1
	r.LazyQuotes = true

	rows := make([][]string, 0)
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			continue
		}
		rows = append(rows, rec)
	}
	return rows, nil
}

func extractBannerAccount(row []string) string {
	nonEmpty := make([]string, 0, len(row))
	for _, c := range row {
		if s := strings.TrimSpace(c); s != "" {
			nonEmpty = append(nonEmpty, s)
		}
	}
	if len(nonEmpty) == 0 || len(nonEmpty) > 2 {
		return ""
	}
	joined := strings.Join(nonEmpty, " ")
	if m := acctBannerRe.FindStringSubmatch(joined); len(m) == 3 {
		return "…" + m[2]
	}
	if len(nonEmpty) == 1 {
		if m := sectionAcctRe.FindStringSubmatch(joined); len(m) == 2 {
			if !symOrCusipRe.MatchString(strings.ToUpper(nonEmpty[0])) {
				return "…" + m[1]
			}
		}
	}
	return ""
}

func looksCash(values []string) bool {
	for _, v := range values {
		n := normHeader(v)
		if n == "" {
			continue
		}
		if strings.HasPrefix(n, "cash ") {
			return true
		}
		for _, kw := range cashKeywords {
			if n == kw {
				return true
			}
		}
	}
	return false
}

func cellVal(row []string, cols map[string]int, key string) string {
	idx, ok := cols[key]
	if !ok || idx < 0 || idx >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[idx])
}

func parseCashAmount(row []string, cols map[string]int) (decimal.Decimal, bool) {
	for _, k := range []string{"market_value", "quantity", "cost_basis", "avg_cost", "price"} {
		raw := cellVal(row, cols, k)
		if raw == "" {
			continue
		}
		if d, ok := domain.ParseDecimal(raw); ok {
			return domain.Q2(d), true
		}
	}
	return domain.Zero, false
}

// ParsePositionsCSV parses Schwab single-account or All-Accounts CSV exports cleanly.
func ParsePositionsCSV(text string, cfg config.SchwabConfig) (CSVParseResult, error) {
	rows, err := readAllRows(text)
	if err != nil || len(rows) == 0 {
		return CSVParseResult{}, fmt.Errorf("文件内容为空或无法解析")
	}

	include := map[string]bool{}
	for _, t := range cfg.IncludeAssetTypes {
		include[strings.ToUpper(strings.TrimSpace(t))] = true
	}
	exclude := map[string]bool{}
	for _, s := range cfg.ExcludeSymbols {
		exclude[strings.ToUpper(strings.TrimSpace(s))] = true
	}

	var res CSVParseResult
	cashByAcct := map[string]decimal.Decimal{}
	accountDefault := "CSV"
	var cols map[string]int
	sawHeader := false

	for _, row := range rows {
		nonEmpty := false
		for _, c := range row {
			if strings.TrimSpace(c) != "" {
				nonEmpty = true
				break
			}
		}
		if !nonEmpty {
			continue
		}

		if banner := extractBannerAccount(row); banner != "" {
			accountDefault = banner
			continue
		}

		probe := findColumns(row)
		_, hasSym := probe["symbol"]
		_, hasQty := probe["quantity"]
		_, hasCB := probe["cost_basis"]
		_, hasAvg := probe["avg_cost"]
		if hasSym && (hasQty || hasCB || hasAvg) {
			cols = probe
			sawHeader = true
			continue
		}
		if cols == nil {
			continue
		}

		sym := strings.ToUpper(cellVal(row, cols, "symbol"))
		desc := cellVal(row, cols, "description")
		rawType := cellVal(row, cols, "asset_type")
		assetType := assetTypeMap[normHeader(rawType)]

		// Cash row handling (supports negative margin debit AND explicit $0.00 clearing!)
		probeVals := []string{sym, desc, rawType}
		for i := 0; i < 3 && i < len(row); i++ {
			probeVals = append(probeVals, row[i])
		}
		isCashRow := (!symOrCusipRe.MatchString(sym)) || assetType == "CASH" || sym == "CASH"
		if isCashRow && looksCash(probeVals) {
			if amt, ok := parseCashAmount(row, cols); ok {
				res.SawCash = true
				acct := cellVal(row, cols, "account")
				if acct == "" {
					acct = accountDefault
				}
				cashByAcct[acct] = domain.Q2(cashByAcct[acct].Add(amt))
			}
			continue
		}
		if assetType == "CASH" && cellVal(row, cols, "quantity") == "" && cellVal(row, cols, "market_value") == "" {
			continue
		}

		// Skip summary / total rows
		switch sym {
		case "", "TOTAL", "TOTALS", "ACCOUNT TOTAL", "POSITIONS TOTAL", "合计", "总计":
			continue
		}
		if !symOrCusipRe.MatchString(sym) || exclude[sym] {
			continue
		}
		if assetType == "OPTION" {
			res.Warnings = append(res.Warnings, fmt.Sprintf("%s 为期权持仓，按纯美股架构已跳过", sym))
			continue
		}
		if assetType == "" {
			if domain.IsETFDescription(desc) {
				assetType = "ETF"
			} else {
				assetType = "EQUITY"
			}
		}
		if len(include) > 0 && !include[assetType] {
			continue
		}

		qty := domain.Q4(domain.D(cellVal(row, cols, "quantity")))
		if qty.LessThanOrEqual(domain.Zero) {
			if qty.IsNegative() {
				res.Warnings = append(res.Warnings, fmt.Sprintf("%s 为空头持仓（%s），已跳过", sym, qty.String()))
			}
			continue
		}

		avg := domain.D(cellVal(row, cols, "avg_cost"))
		if avg.LessThanOrEqual(domain.Zero) {
			basis := domain.D(cellVal(row, cols, "cost_basis"))
			if basis.GreaterThan(domain.Zero) {
				avg = domain.Q4(basis.Div(qty))
			}
		}
		if avg.LessThanOrEqual(domain.Zero) {
			avg = domain.Zero
			res.Warnings = append(res.Warnings, fmt.Sprintf("%s 缺少成本数据，成本按 0 处理", sym))
		}

		acct := cellVal(row, cols, "account")
		if acct == "" {
			acct = accountDefault
		}
		res.Positions = append(res.Positions, domain.AccountPosition{
			AccountID:    "csv:" + acct,
			AccountLabel: acct,
			Symbol:       sym,
			AssetType:    assetType,
			Description:  desc,
			Quantity:     qty,
			AvgCost:      domain.Q4(avg),
			Currency:     "USD",
			Source:       "schwab-csv",
		})
	}

	if !sawHeader {
		return CSVParseResult{}, fmt.Errorf("找不到表头：至少需要 Symbol 与 Quantity 两列（可用嘉信网页 Positions → Export 导出的 CSV）")
	}
	if len(res.Positions) == 0 && !res.SawCash {
		return CSVParseResult{}, fmt.Errorf("没有解析到任何持仓或现金行，请检查 CSV 列名")
	}

	for acct, amt := range cashByAcct {
		res.Cash = append(res.Cash, domain.CashBalance{
			AccountID:    "csv:" + acct,
			AccountLabel: acct,
			Currency:     "USD",
			Amount:       domain.Q2(amt),
			Source:       "schwab-csv",
		})
	}
	return res, nil
}
