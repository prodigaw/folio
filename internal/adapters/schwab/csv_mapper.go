package schwab

import (
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"fmt"
	"io"
	"strings"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

// CSVPreviewResult describes the detected structure of an arbitrary US broker CSV file
// so the frontend can offer an interactive column-mapping wizard.
type CSVPreviewResult struct {
	HeaderRowIndex   int            `json:"header_row_index"`
	Headers          []string       `json:"headers"`
	SampleRows       [][]string     `json:"sample_rows"`
	TotalRows        int            `json:"total_rows"`
	SuggestedMapping map[string]int `json:"suggested_mapping"`
	DetectedPreset   string         `json:"detected_preset"` // schwab | generic
}

// PreviewGenericCSV inspects any UTF-8 CSV text, locates the header row, returns up to 6
// sample rows, and suggests column indices for symbol/quantity/avg_cost/cost_basis/etc.
func PreviewGenericCSV(text string) (*CSVPreviewResult, error) {
	cleaned := strings.TrimPrefix(strings.ReplaceAll(text, "\r\n", "\n"), "\ufeff")
	if strings.TrimSpace(cleaned) == "" {
		return nil, fmt.Errorf("CSV 内容为空")
	}

	rows := readTolerantCSVRows(cleaned)
	return previewGenericCSVFromRows(rows)
}

func previewGenericCSVFromRows(rows [][]string) (*CSVPreviewResult, error) {
	if len(rows) == 0 {
		return nil, fmt.Errorf("未读取到有效 CSV 行")
	}

	detectedPreset := "generic"
	bestIdx := -1
	bestMapping := map[string]int{}
	bestScore := -1

	scanLimit := len(rows)
	if scanLimit > 20 {
		scanLimit = 20
	}
	for i := 0; i < scanLimit; i++ {
		joined := strings.ToLower(strings.Join(rows[i], " "))
		if strings.Contains(joined, "positions for account") || strings.Contains(joined, "schwab") {
			detectedPreset = "schwab"
		}
		m := findColumns(rows[i])
		score := len(m)
		if _, ok := m["symbol"]; ok {
			score += 3
		}
		if _, ok := m["quantity"]; ok {
			score += 3
		}
		if score > bestScore && len(rows[i]) >= 2 {
			bestScore = score
			bestIdx = i
			bestMapping = m
		}
	}

	if bestIdx < 0 {
		// Fallback to first non-empty row with >= 2 columns
		for i, r := range rows {
			if len(r) >= 2 {
				bestIdx = i
				break
			}
		}
	}
	if bestIdx < 0 {
		return nil, fmt.Errorf("未找到包含多列的表头行，请检查 CSV 分隔符是否为英文逗号")
	}

	headers := make([]string, len(rows[bestIdx]))
	for i, h := range rows[bestIdx] {
		s := strings.TrimSpace(strings.TrimPrefix(h, "\ufeff"))
		if s == "" {
			s = fmt.Sprintf("列 %d", i+1)
		}
		headers[i] = s
	}

	sample := make([][]string, 0, 6)
	dataCount := 0
	for i := bestIdx + 1; i < len(rows); i++ {
		r := rows[i]
		nonEmpty := false
		for _, cell := range r {
			if strings.TrimSpace(cell) != "" {
				nonEmpty = true
				break
			}
		}
		if !nonEmpty {
			continue
		}
		dataCount++
		if len(sample) < 6 {
			padded := make([]string, len(headers))
			for c := 0; c < len(headers) && c < len(r); c++ {
				padded[c] = strings.TrimSpace(r[c])
			}
			sample = append(sample, padded)
		}
	}

	return &CSVPreviewResult{
		HeaderRowIndex:   bestIdx,
		Headers:          headers,
		SampleRows:       sample,
		TotalRows:        dataCount,
		SuggestedMapping: bestMapping,
		DetectedPreset:   detectedPreset,
	}, nil
}

// ParseMappedPositionsCSV parses arbitrary US broker CSV rows using an explicit column mapping.
// Enforces pure US equities/ETFs scope (skips options/futures/summary rows), supports fractional shares,
// strips Futu/moomoo "US." prefixes, and isolates records under brokerKey & accountLabel.
func ParseMappedPositionsCSV(
	text string,
	mapping map[string]int,
	brokerKey string,
	accountLabel string,
) (CSVParseResult, error) {
	cleaned := strings.TrimPrefix(strings.ReplaceAll(text, "\r\n", "\n"), "\ufeff")
	if strings.TrimSpace(cleaned) == "" {
		return CSVParseResult{}, fmt.Errorf("CSV 内容为空")
	}
	rows := readTolerantCSVRows(cleaned)
	preview, err := previewGenericCSVFromRows(rows)
	if err != nil {
		return CSVParseResult{}, err
	}
	if len(mapping) == 0 {
		mapping = preview.SuggestedMapping
	}
	symIdx, hasSym := mapping["symbol"]
	qtyIdx, hasQty := mapping["quantity"]
	if !hasSym || symIdx < 0 || !hasQty || qtyIdx < 0 {
		return CSVParseResult{}, fmt.Errorf("列映射必须至少指定「股票代码 (symbol)」与「持股数量 (quantity)」")
	}

	brokerKey = strings.TrimSpace(brokerKey)
	if brokerKey == "" {
		brokerKey = "csv_manual"
	}
	accountLabel = strings.TrimSpace(accountLabel)
	if accountLabel == "" {
		accountLabel = "手动导入账户"
	}

	res := CSVParseResult{
		Positions: make([]domain.AccountPosition, 0),
		Cash:      make([]domain.CashBalance, 0),
		Warnings:  make([]string, 0),
	}

	cellAt := func(r []string, field string) string {
		idx, ok := mapping[field]
		if !ok || idx < 0 || idx >= len(r) {
			return ""
		}
		return strings.TrimSpace(r[idx])
	}

	type mergeKey struct {
		acctID string
		symbol string
	}
	posByKey := map[mergeKey]*domain.AccountPosition{}
	posOrder := make([]mergeKey, 0)
	cashByAcct := map[string]decimal.Decimal{}
	cashLabelByAcct := map[string]string{}

	for i := preview.HeaderRowIndex + 1; i < len(rows); i++ {
		r := rows[i]
		rawSym := cellAt(r, "symbol")
		desc := cellAt(r, "description")
		if rawSym == "" && desc == "" {
			continue
		}
		symLower := strings.ToLower(rawSym)
		if symLower == "total" || strings.HasPrefix(symLower, "account total") || strings.HasPrefix(symLower, "positions total") || symLower == "合计" || symLower == "总计" {
			continue
		}

		rowAcct := cellAt(r, "account")
		effLabel := accountLabel
		if rowAcct != "" {
			effLabel = accountLabel + " · " + rowAcct
		}
		acctID := brokerKey + ":" + sanitizeAcctSlug(effLabel)

		// Detect explicit cash row
		isCash := false
		for _, kw := range cashKeywords {
			if symLower == kw || strings.ToLower(desc) == kw {
				isCash = true
				break
			}
		}
		if isCash {
			mvVal := parseCSVDecimal(cellAt(r, "market_value"))
			if mvVal.IsZero() {
				mvVal = parseCSVDecimal(cellAt(r, "quantity"))
			}
			cashByAcct[acctID] = cashByAcct[acctID].Add(mvVal)
			cashLabelByAcct[acctID] = effLabel
			res.SawCash = true
			continue
		}

		// Normalize ticker (strip US. prefix from Futu/Longbridge/moomoo exports)
		normSym := strings.ToUpper(strings.TrimSpace(rawSym))
		normSym = strings.TrimPrefix(normSym, "US.")
		normSym = strings.TrimPrefix(normSym, "NASDAQ:")
		normSym = strings.TrimPrefix(normSym, "NYSE:")
		normSym = strings.TrimPrefix(normSym, "AMEX:")
		normSym = strings.TrimSpace(normSym)
		if !symOrCusipRe.MatchString(normSym) {
			res.Warnings = append(res.Warnings, fmt.Sprintf("第 %d 行代码 %q 格式无效或非纯美股代码，已跳过", i+1, rawSym))
			continue
		}

		rawType := strings.ToLower(cellAt(r, "asset_type"))
		assetType := "EQUITY"
		if mapped, ok := assetTypeMap[rawType]; ok {
			assetType = mapped
		} else if domain.IsETFDescription(desc) {
			assetType = "ETF"
		}
		if assetType == "OPTION" {
			res.Warnings = append(res.Warnings, fmt.Sprintf("第 %d 行 %s 为期权标的，按纯美股架构已跳过", i+1, normSym))
			continue
		}

		qty := parseCSVDecimal(cellAt(r, "quantity"))
		if qty.LessThanOrEqual(domain.Zero) {
			continue
		}
		avgCost := parseCSVDecimal(cellAt(r, "avg_cost"))
		costBasis := parseCSVDecimal(cellAt(r, "cost_basis"))
		if avgCost.LessThanOrEqual(domain.Zero) && costBasis.GreaterThan(domain.Zero) {
			avgCost = costBasis.Div(qty)
		}
		if avgCost.IsNegative() {
			avgCost = domain.Zero
		}
		if costBasis.LessThanOrEqual(domain.Zero) && avgCost.GreaterThan(domain.Zero) {
			costBasis = qty.Mul(avgCost)
		}

		k := mergeKey{acctID: acctID, symbol: normSym}
		if existing, exists := posByKey[k]; exists {
			newQty := existing.Quantity.Add(qty)
			newCost := existing.Quantity.Mul(existing.AvgCost).Add(qty.Mul(avgCost))
			existing.Quantity = domain.Q4(newQty)
			if newQty.GreaterThan(domain.Zero) {
				existing.AvgCost = domain.Q4(newCost.Div(newQty))
			}
		} else {
			p := &domain.AccountPosition{
				AccountID:    acctID,
				Broker:       brokerKey,
				AccountLabel: effLabel,
				Symbol:       normSym,
				AssetType:    assetType,
				Description:  desc,
				Quantity:     domain.Q4(qty),
				AvgCost:      domain.Q4(avgCost),
				Currency:     "USD",
				Source:       brokerKey,
			}
			posByKey[k] = p
			posOrder = append(posOrder, k)
		}
	}

	for _, k := range posOrder {
		res.Positions = append(res.Positions, *posByKey[k])
	}
	for acctID, amt := range cashByAcct {
		lbl := cashLabelByAcct[acctID]
		if lbl == "" {
			lbl = accountLabel
		}
		res.Cash = append(res.Cash, domain.CashBalance{
			AccountID:    acctID,
			Broker:       brokerKey,
			AccountLabel: lbl,
			Currency:     "USD",
			Amount:       domain.Q2(amt),
			Source:       brokerKey,
		})
	}
	if len(res.Positions) == 0 && !res.SawCash {
		return res, fmt.Errorf("按当前列映射未解析出任何有效美股持仓，请确认「股票代码」与「持股数量」列对应正确")
	}
	return res, nil
}

func readTolerantCSVRows(cleaned string) [][]string {
	r := csv.NewReader(strings.NewReader(cleaned))
	r.Comma = detectDelimiter(cleaned)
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
	return rows
}

func parseCSVDecimal(raw string) decimal.Decimal {
	s := strings.TrimSpace(raw)
	if s == "" || s == "--" || s == "N/A" || s == "-" {
		return domain.Zero
	}
	neg := false
	if strings.HasPrefix(s, "(") && strings.HasSuffix(s, ")") {
		neg = true
		s = strings.TrimSpace(s[1 : len(s)-1])
	}
	s = strings.ReplaceAll(s, "$", "")
	s = strings.ReplaceAll(s, ",", "")
	s = strings.ReplaceAll(s, "USD", "")
	s = strings.ReplaceAll(s, "%", "")
	s = strings.TrimSpace(s)
	d := domain.D(s)
	if neg && d.GreaterThan(domain.Zero) {
		d = d.Neg()
	}
	return d
}

func sanitizeAcctSlug(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return "default"
	}
	low := strings.ToLower(trimmed)
	var b strings.Builder
	hasNonASCII := false
	prevUnderscore := false
	for _, r := range low {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevUnderscore = false
		} else {
			if r > 127 {
				hasNonASCII = true
			}
			if b.Len() > 0 && !prevUnderscore {
				b.WriteByte('_')
				prevUnderscore = true
			}
		}
	}
	out := strings.Trim(b.String(), "_")
	if out == "" {
		sum := sha256.Sum256([]byte(low))
		return hex.EncodeToString(sum[:4])
	}
	if hasNonASCII {
		sum := sha256.Sum256([]byte(low))
		suffix := hex.EncodeToString(sum[:4])
		if len(out) > 23 {
			out = strings.TrimRight(out[:23], "_")
		}
		return out + "_" + suffix
	}
	if len(out) > 32 {
		out = out[:32]
	}
	return out
}
