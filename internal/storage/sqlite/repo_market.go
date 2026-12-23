package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

// UpsertQuotes batch-saves quotes up to 6 decimal places (preventing sub-dollar truncation)
// and uses COALESCE(excluded.metrics_json, quotes.metrics_json) so lightweight quote refreshes NEVER wipe
// deep 32-field valuation/dividend/extended-session metrics previously fetched from Moomoo REST!
func (s *Store) UpsertQuotes(ctx context.Context, quotes []domain.Quote) error {
	if len(quotes) == 0 {
		return nil
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO quotes
				(symbol, last_price, prev_close, pre_price, post_price, night_price, session, source, as_of, error, name, cn_name, metrics_json)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(symbol) DO UPDATE SET
				last_price = COALESCE(excluded.last_price, quotes.last_price),
				prev_close = COALESCE(excluded.prev_close, quotes.prev_close),
				pre_price = COALESCE(excluded.pre_price, quotes.pre_price),
				post_price = COALESCE(excluded.post_price, quotes.post_price),
				night_price = COALESCE(excluded.night_price, quotes.night_price),
				session = CASE WHEN excluded.session <> '' THEN excluded.session ELSE quotes.session END,
				source = CASE WHEN excluded.source <> '' THEN excluded.source ELSE quotes.source END,
				as_of = CASE WHEN excluded.as_of <> '' THEN excluded.as_of ELSE quotes.as_of END,
				error = excluded.error,
				name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE quotes.name END,
				cn_name = CASE WHEN excluded.cn_name <> '' THEN excluded.cn_name ELSE quotes.cn_name END,
				metrics_json = COALESCE(excluded.metrics_json, quotes.metrics_json)
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()

		for _, q := range quotes {
			sym := strings.ToUpper(strings.TrimSpace(q.Symbol))
			if sym == "" {
				continue
			}
			var metricsNull sql.NullString
			if len(q.Metrics) > 0 {
				b, _ := json.Marshal(q.Metrics)
				metricsNull = sql.NullString{String: string(b), Valid: true}
			}
			if _, err := stmt.ExecContext(ctx,
				sym,
				nullDec(q.LastPrice),
				nullDec(q.PrevClose),
				nullDec(q.PrePrice),
				nullDec(q.PostPrice),
				nullDec(q.NightPrice),
				q.Session,
				q.Source,
				q.AsOf,
				q.Error,
				q.Name,
				q.CNName,
				metricsNull,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) GetQuotes(ctx context.Context) (map[string]domain.Quote, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, last_price, prev_close, pre_price, post_price, night_price,
		       session, source, as_of, error, name, cn_name, metrics_json
		FROM quotes
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string]domain.Quote{}
	for rows.Next() {
		q, err := scanQuote(rows)
		if err != nil {
			return nil, err
		}
		out[q.Symbol] = q
	}
	return out, rows.Err()
}

// GetQuotesLite loads all quotes WITHOUT unmarshaling 32-field metrics_json blobs
// (ideal for search typeahead, alerts, and rebalance pricing).
func (s *Store) GetQuotesLite(ctx context.Context) (map[string]domain.Quote, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, last_price, prev_close, pre_price, post_price, night_price,
		       session, source, as_of, error, name, cn_name
		FROM quotes
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string]domain.Quote{}
	for rows.Next() {
		q, err := scanQuoteLite(rows)
		if err != nil {
			return nil, err
		}
		out[q.Symbol] = q
	}
	return out, rows.Err()
}

// GetQuotesBySymbols loads quotes strictly for the requested symbols in chunked IN clauses,
// avoiding full-table scans and JSON unmarshal storms across historical searched symbols.
func (s *Store) GetQuotesBySymbols(ctx context.Context, symbols []string, includeMetrics bool) (map[string]domain.Quote, error) {
	uniq := dedupUpperSymbols(symbols)
	out := make(map[string]domain.Quote, len(uniq))
	if len(uniq) == 0 {
		return out, nil
	}
	const chunkSize = 200
	for i := 0; i < len(uniq); i += chunkSize {
		end := i + chunkSize
		if end > len(uniq) {
			end = len(uniq)
		}
		chunk := uniq[i:end]
		ph := placeholders(len(chunk))
		args := make([]any, len(chunk))
		for j, sym := range chunk {
			args[j] = sym
		}
		var qSQL string
		if includeMetrics {
			qSQL = `SELECT symbol, last_price, prev_close, pre_price, post_price, night_price,
			               session, source, as_of, error, name, cn_name, metrics_json
			        FROM quotes WHERE symbol IN (` + ph + `)`
		} else {
			qSQL = `SELECT symbol, last_price, prev_close, pre_price, post_price, night_price,
			               session, source, as_of, error, name, cn_name
			        FROM quotes WHERE symbol IN (` + ph + `)`
		}
		rows, err := s.reader.QueryContext(ctx, qSQL, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var q domain.Quote
			var scanErr error
			if includeMetrics {
				q, scanErr = scanQuote(rows)
			} else {
				q, scanErr = scanQuoteLite(rows)
			}
			if scanErr != nil {
				rows.Close()
				return nil, scanErr
			}
			out[q.Symbol] = q
		}
		rErr := rows.Err()
		rows.Close()
		if rErr != nil {
			return nil, rErr
		}
	}
	return out, nil
}

// SearchQuotesLite returns a bounded subset of lightweight quotes whose symbol, English name,
// or Chinese name matches query (case-insensitive substring), avoiding full-table scans on search keystrokes.
func (s *Store) SearchQuotesLite(ctx context.Context, query string, limit int) (map[string]domain.Quote, error) {
	q := strings.TrimSpace(query)
	out := make(map[string]domain.Quote)
	if q == "" {
		return out, nil
	}
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q)
	upperPat := "%" + strings.ToUpper(escaped) + "%"
	lowerPat := "%" + strings.ToLower(escaped) + "%"
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, last_price, prev_close, pre_price, post_price, night_price,
		       session, source, as_of, error, name, cn_name
		FROM quotes
		WHERE UPPER(symbol) LIKE ? ESCAPE '\'
		   OR LOWER(name) LIKE ? ESCAPE '\'
		   OR LOWER(cn_name) LIKE ? ESCAPE '\'
		ORDER BY CASE WHEN UPPER(symbol) = ? THEN 0 WHEN UPPER(symbol) LIKE ? ESCAPE '\' THEN 1 ELSE 2 END, symbol ASC
		LIMIT ?
	`, upperPat, lowerPat, lowerPat, strings.ToUpper(q), strings.ToUpper(escaped)+"%", limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		item, scanErr := scanQuoteLite(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out[item.Symbol] = item
	}
	return out, rows.Err()
}

// CountPricedHeldSymbols returns (pricedCount, totalHeldSymbols) via a single SQL join without
// scanning or JSON-decoding non-held quotes.
func (s *Store) CountPricedHeldSymbols(ctx context.Context) (priced int, total int, err error) {
	err = s.reader.QueryRowContext(ctx, `
		SELECT
			COUNT(DISTINCT CASE
				WHEN q.last_price IS NOT NULL AND CAST(q.last_price AS REAL) > 0 THEN ap.symbol
			END),
			COUNT(DISTINCT ap.symbol)
		FROM account_positions ap
		LEFT JOIN quotes q ON q.symbol = ap.symbol
		WHERE CAST(ap.quantity AS REAL) > 0
	`).Scan(&priced, &total)
	return priced, total, err
}

func dedupUpperSymbols(symbols []string) []string {
	if len(symbols) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(symbols))
	out := make([]string, 0, len(symbols))
	for _, raw := range symbols {
		s := strings.ToUpper(strings.TrimSpace(raw))
		if s == "" {
			continue
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	return out
}

func placeholders(n int) string {
	if n <= 0 {
		return ""
	}
	if n == 1 {
		return "?"
	}
	return strings.Repeat("?,", n-1) + "?"
}

func (s *Store) GetQuote(ctx context.Context, symbol string) (domain.Quote, bool, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	row := s.reader.QueryRowContext(ctx, `
		SELECT symbol, last_price, prev_close, pre_price, post_price, night_price,
		       session, source, as_of, error, name, cn_name, metrics_json
		FROM quotes WHERE symbol = ?
	`, sym)
	q, err := scanQuote(row)
	if err == sql.ErrNoRows {
		return domain.Quote{}, false, nil
	}
	if err != nil {
		return domain.Quote{}, false, err
	}
	return q, true, nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanQuoteLite(sc rowScanner) (domain.Quote, error) {
	var q domain.Quote
	var lastS, prevS, preS, postS, nightS sql.NullString
	if err := sc.Scan(
		&q.Symbol, &lastS, &prevS, &preS, &postS, &nightS,
		&q.Session, &q.Source, &q.AsOf, &q.Error, &q.Name, &q.CNName,
	); err != nil {
		return domain.Quote{}, err
	}
	q.LastPrice = parseNullDec(lastS)
	q.PrevClose = parseNullDec(prevS)
	q.PrePrice = parseNullDec(preS)
	q.PostPrice = parseNullDec(postS)
	q.NightPrice = parseNullDec(nightS)
	return q, nil
}

func scanQuote(sc rowScanner) (domain.Quote, error) {
	var q domain.Quote
	var lastS, prevS, preS, postS, nightS, metricsS sql.NullString
	if err := sc.Scan(
		&q.Symbol, &lastS, &prevS, &preS, &postS, &nightS,
		&q.Session, &q.Source, &q.AsOf, &q.Error, &q.Name, &q.CNName, &metricsS,
	); err != nil {
		return domain.Quote{}, err
	}
	q.LastPrice = parseNullDec(lastS)
	q.PrevClose = parseNullDec(prevS)
	q.PrePrice = parseNullDec(preS)
	q.PostPrice = parseNullDec(postS)
	q.NightPrice = parseNullDec(nightS)
	if metricsS.Valid && metricsS.String != "" {
		_ = json.Unmarshal([]byte(metricsS.String), &q.Metrics)
	}
	return q, nil
}

// UpsertFundamentals saves static fundamental profiles and ETF penetration datasets.
func (s *Store) UpsertFundamentals(ctx context.Context, items []domain.FundamentalData) error {
	if len(items) == 0 {
		return nil
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO fundamentals
				(symbol, sector, industry, plates_json, dividends_json, etf_holdings_json,
				 etf_sectors_json, style_json, splits_json, buybacks_json, updated_at, actions_updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(symbol) DO UPDATE SET
				sector = excluded.sector,
				industry = excluded.industry,
				plates_json = excluded.plates_json,
				dividends_json = excluded.dividends_json,
				etf_holdings_json = excluded.etf_holdings_json,
				etf_sectors_json = excluded.etf_sectors_json,
				style_json = excluded.style_json,
				splits_json = excluded.splits_json,
				buybacks_json = excluded.buybacks_json,
				updated_at = excluded.updated_at,
				actions_updated_at = excluded.actions_updated_at
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()

		for _, f := range items {
			sym := strings.ToUpper(strings.TrimSpace(f.Symbol))
			if sym == "" {
				continue
			}
			platesB, _ := json.Marshal(f.Plates)
			divB, _ := json.Marshal(map[string]any{
				"div_ps_ttm":        f.DivPsTTM,
				"div_count":         f.DivCount,
				"div_history":       f.DivHistory,
				"last_ex":           f.LastEx,
				"next_ex":           f.NextEx,
				"next_ps":           f.NextPs,
				"estimated_next_ps": f.EstimatedNextPs,
			})
			holdB, _ := json.Marshal(f.Holdings)
			distB, _ := json.Marshal(f.ETFDist)
			styleB, _ := json.Marshal(map[string]any{
				"style":               f.Style,
				"style_code":          f.StyleCode,
				"style_size":          f.StyleSize,
				"style_tone":          f.StyleTone,
				"holdings_source":     f.HoldingsSource,
				"holdings_as_of":      f.HoldingsAsOf,
				"holdings_updated_at": f.HoldingsUpdatedAt,
			})
			splitsB, _ := json.Marshal(f.Splits)
			buybacksB, _ := json.Marshal(f.Buybacks)

			if _, err := stmt.ExecContext(ctx,
				sym, f.Sector, f.Industry, string(platesB), string(divB),
				string(holdB), string(distB), string(styleB), string(splitsB),
				string(buybacksB), f.UpdatedAt, f.ActionsUpdatedAt,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

func scanFundamentalRow(sc rowScanner) (domain.FundamentalData, error) {
	var f domain.FundamentalData
	var platesS, divS, holdS, distS, styleS, splitsS, buybacksS string
	if err := sc.Scan(
		&f.Symbol, &f.Sector, &f.Industry, &platesS, &divS,
		&holdS, &distS, &styleS, &splitsS, &buybacksS,
		&f.UpdatedAt, &f.ActionsUpdatedAt,
	); err != nil {
		return domain.FundamentalData{}, err
	}
	_ = json.Unmarshal([]byte(platesS), &f.Plates)
	var divObj struct {
		DivPsTTM        float64                 `json:"div_ps_ttm"`
		DivCount        int                     `json:"div_count"`
		DivHistory      []domain.DividendRecord `json:"div_history"`
		LastEx          string                  `json:"last_ex"`
		NextEx          string                  `json:"next_ex"`
		NextPs          float64                 `json:"next_ps"`
		EstimatedNextPs float64                 `json:"estimated_next_ps"`
	}
	if json.Unmarshal([]byte(divS), &divObj) == nil {
		f.DivPsTTM = divObj.DivPsTTM
		f.DivCount = divObj.DivCount
		f.DivHistory = divObj.DivHistory
		f.LastEx = divObj.LastEx
		f.NextEx = divObj.NextEx
		f.NextPs = divObj.NextPs
		f.EstimatedNextPs = divObj.EstimatedNextPs
	}
	_ = json.Unmarshal([]byte(holdS), &f.Holdings)
	_ = json.Unmarshal([]byte(distS), &f.ETFDist)
	var styleObj struct {
		Style             string `json:"style"`
		StyleCode         int    `json:"style_code"`
		StyleSize         string `json:"style_size"`
		StyleTone         string `json:"style_tone"`
		HoldingsSource    string `json:"holdings_source"`
		HoldingsAsOf      string `json:"holdings_as_of"`
		HoldingsUpdatedAt string `json:"holdings_updated_at"`
	}
	if json.Unmarshal([]byte(styleS), &styleObj) == nil {
		f.Style = styleObj.Style
		f.StyleCode = styleObj.StyleCode
		f.StyleSize = styleObj.StyleSize
		f.StyleTone = styleObj.StyleTone
		f.HoldingsSource = styleObj.HoldingsSource
		f.HoldingsAsOf = styleObj.HoldingsAsOf
		f.HoldingsUpdatedAt = styleObj.HoldingsUpdatedAt
	}
	_ = json.Unmarshal([]byte(splitsS), &f.Splits)
	_ = json.Unmarshal([]byte(buybacksS), &f.Buybacks)
	return f, nil
}

// GetFundamental fetches a single symbol's fundamental profile by primary key without scanning the entire table.
func (s *Store) GetFundamental(ctx context.Context, symbol string) (domain.FundamentalData, bool, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		return domain.FundamentalData{}, false, nil
	}
	row := s.reader.QueryRowContext(ctx, `
		SELECT symbol, sector, industry, plates_json, dividends_json, etf_holdings_json,
		       etf_sectors_json, style_json, splits_json, buybacks_json, updated_at, actions_updated_at
		FROM fundamentals
		WHERE symbol = ?
	`, sym)
	f, err := scanFundamentalRow(row)
	if err == sql.ErrNoRows {
		return domain.FundamentalData{}, false, nil
	}
	if err != nil {
		return domain.FundamentalData{}, false, err
	}
	return f, true, nil
}

// GetFundamentalsBySymbols loads full fundamental profiles only for the requested symbols.
func (s *Store) GetFundamentalsBySymbols(ctx context.Context, symbols []string) (map[string]domain.FundamentalData, error) {
	uniq := dedupUpperSymbols(symbols)
	out := make(map[string]domain.FundamentalData, len(uniq))
	if len(uniq) == 0 {
		return out, nil
	}
	const chunkSize = 200
	for i := 0; i < len(uniq); i += chunkSize {
		end := i + chunkSize
		if end > len(uniq) {
			end = len(uniq)
		}
		chunk := uniq[i:end]
		args := make([]any, len(chunk))
		for j, sym := range chunk {
			args[j] = sym
		}
		rows, err := s.reader.QueryContext(ctx, `
			SELECT symbol, sector, industry, plates_json, dividends_json, etf_holdings_json,
			       etf_sectors_json, style_json, splits_json, buybacks_json, updated_at, actions_updated_at
			FROM fundamentals WHERE symbol IN (`+placeholders(len(chunk))+`)
		`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			f, err := scanFundamentalRow(rows)
			if err != nil {
				rows.Close()
				return nil, err
			}
			out[f.Symbol] = f
		}
		rErr := rows.Err()
		rows.Close()
		if rErr != nil {
			return nil, rErr
		}
	}
	return out, nil
}

// GetFundamentalsLiteBySymbols loads lightweight fundamentals strictly for the requested symbols.
func (s *Store) GetFundamentalsLiteBySymbols(ctx context.Context, symbols []string) (map[string]domain.FundamentalData, error) {
	uniq := dedupUpperSymbols(symbols)
	out := make(map[string]domain.FundamentalData, len(uniq))
	if len(uniq) == 0 {
		return out, nil
	}
	cutoff18M := time.Now().UTC().AddDate(0, -18, 0).Format("2006-01-02")
	const chunkSize = 200
	for i := 0; i < len(uniq); i += chunkSize {
		end := i + chunkSize
		if end > len(uniq) {
			end = len(uniq)
		}
		chunk := uniq[i:end]
		args := make([]any, len(chunk))
		for j, sym := range chunk {
			args[j] = sym
		}
		rows, err := s.reader.QueryContext(ctx, `
			SELECT symbol, sector, industry, style_json, dividends_json, updated_at
			FROM fundamentals WHERE symbol IN (`+placeholders(len(chunk))+`)
		`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			f, err := scanFundamentalLiteRow(rows, cutoff18M)
			if err != nil {
				rows.Close()
				return nil, err
			}
			out[f.Symbol] = f
		}
		rErr := rows.Err()
		rows.Close()
		if rErr != nil {
			return nil, rErr
		}
	}
	return out, nil
}

func scanFundamentalLiteRow(sc rowScanner, cutoff18M string) (domain.FundamentalData, error) {
	var f domain.FundamentalData
	var styleS, divS string
	if err := sc.Scan(&f.Symbol, &f.Sector, &f.Industry, &styleS, &divS, &f.UpdatedAt); err != nil {
		return domain.FundamentalData{}, err
	}
	var styleObj struct {
		Style     string `json:"style"`
		StyleCode int    `json:"style_code"`
		StyleSize string `json:"style_size"`
		StyleTone string `json:"style_tone"`
	}
	if styleS != "" && styleS != "{}" && json.Unmarshal([]byte(styleS), &styleObj) == nil {
		f.Style = styleObj.Style
		f.StyleCode = styleObj.StyleCode
		f.StyleSize = styleObj.StyleSize
		f.StyleTone = styleObj.StyleTone
	}
	var divObj struct {
		DivPsTTM        float64                 `json:"div_ps_ttm"`
		DivCount        int                     `json:"div_count"`
		DivHistory      []domain.DividendRecord `json:"div_history"`
		LastEx          string                  `json:"last_ex"`
		NextEx          string                  `json:"next_ex"`
		NextPs          float64                 `json:"next_ps"`
		EstimatedNextPs float64                 `json:"estimated_next_ps"`
	}
	if divS != "" && divS != "{}" && json.Unmarshal([]byte(divS), &divObj) == nil {
		f.DivPsTTM = divObj.DivPsTTM
		f.DivCount = divObj.DivCount
		f.LastEx = divObj.LastEx
		f.NextEx = divObj.NextEx
		f.NextPs = divObj.NextPs
		f.EstimatedNextPs = divObj.EstimatedNextPs
		if len(divObj.DivHistory) > 0 {
			recent := make([]domain.DividendRecord, 0, 12)
			for _, dh := range divObj.DivHistory {
				d := dh.PayDate
				if d == "" {
					d = dh.ExDate
				}
				if d >= cutoff18M {
					recent = append(recent, dh)
				}
			}
			f.DivHistory = recent
		}
	}
	return f, nil
}

// GetFundamentalsLite fetches lightweight classification/style fields plus recent (last 18 months + upcoming)
// dividend records for fast slim polling, skipping full multi-decade histories, ETF holdings, splits, and buybacks.
func (s *Store) GetFundamentalsLite(ctx context.Context) (map[string]domain.FundamentalData, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, sector, industry, style_json, dividends_json, updated_at
		FROM fundamentals
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	cutoff18M := time.Now().UTC().AddDate(0, -18, 0).Format("2006-01-02")
	out := map[string]domain.FundamentalData{}
	for rows.Next() {
		f, err := scanFundamentalLiteRow(rows, cutoff18M)
		if err != nil {
			return nil, err
		}
		out[f.Symbol] = f
	}
	return out, rows.Err()
}

func (s *Store) PruneFundamentals(ctx context.Context, keepSymbols map[string]struct{}) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT symbol FROM fundamentals`)
		if err != nil {
			return err
		}
		var toDelete []string
		for rows.Next() {
			var sym string
			if err := rows.Scan(&sym); err != nil {
				rows.Close()
				return err
			}
			if _, ok := keepSymbols[sym]; !ok {
				toDelete = append(toDelete, sym)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		for _, sym := range toDelete {
			if _, err := tx.ExecContext(ctx, `DELETE FROM fundamentals WHERE symbol = ?`, sym); err != nil {
				return err
			}
		}
		return nil
	})
}

// SaveTradingCalendar stores fetched dynamic trading calendar days.
func (s *Store) SaveTradingCalendar(ctx context.Context, market string, days []domain.TradingDayInfo, source string) error {
	if len(days) == 0 {
		return nil
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if market == "" {
		market = "US"
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM trading_calendar_days WHERE market = ?`, market); err != nil {
			return err
		}
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO trading_calendar_days (market, trade_date, day_type, trade_seconds, source, updated_at)
			VALUES (?, ?, ?, ?, ?, ?)
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()
		for _, d := range days {
			if len(d.Date) < 10 {
				continue
			}
			if _, err := stmt.ExecContext(ctx, market, d.Date[:10], d.DayType, d.TradeSeconds, source, now); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) LoadTradingCalendar(ctx context.Context, market string) ([]domain.TradingDayInfo, string, string, error) {
	if market == "" {
		market = "US"
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT trade_date, day_type, trade_seconds, source, updated_at
		FROM trading_calendar_days WHERE market = ? ORDER BY trade_date ASC
	`, market)
	if err != nil {
		return nil, "", "", err
	}
	defer rows.Close()
	out := make([]domain.TradingDayInfo, 0)
	src, upd := "", ""
	for rows.Next() {
		var d domain.TradingDayInfo
		if err := rows.Scan(&d.Date, &d.DayType, &d.TradeSeconds, &src, &upd); err != nil {
			return nil, "", "", err
		}
		out = append(out, d)
	}
	return out, src, upd, rows.Err()
}

// QueryDailyKlineCache loads persisted historical daily OHLCV bars for symbol sorted ascending.
func (s *Store) QueryDailyKlineCache(ctx context.Context, symbol string) ([]domain.KlineBar, string, time.Time, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		return nil, "", time.Time{}, nil
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT bar_ts, open, high, low, close, volume, source, updated_at
		FROM kline_daily_cache
		WHERE symbol = ?
		ORDER BY bar_ts ASC
	`, sym)
	if err != nil {
		return nil, "", time.Time{}, err
	}
	defer rows.Close()

	bars := make([]domain.KlineBar, 0, 512)
	src := ""
	maxUpdStr := ""
	var prevBucket int64
	needsNormalize := false
	for rows.Next() {
		var b domain.KlineBar
		var rowSrc, updStr string
		if err := rows.Scan(&b.Time, &b.Open, &b.High, &b.Low, &b.Close, &b.Volume, &rowSrc, &updStr); err != nil {
			return nil, "", time.Time{}, err
		}
		bucket := domain.KlinePeriodBucket(b.Time, 2)
		if len(bars) > 0 && bucket <= prevBucket {
			needsNormalize = true
		}
		prevBucket = bucket
		bars = append(bars, b)
		if rowSrc != "" {
			src = rowSrc
		}
		if updStr > maxUpdStr {
			maxUpdStr = updStr
		}
	}
	if err := rows.Err(); err != nil {
		return nil, "", time.Time{}, err
	}
	var latestUpd time.Time
	if maxUpdStr != "" {
		if t, err := time.Parse(time.RFC3339, maxUpdStr); err == nil {
			latestUpd = t
		}
	}
	if needsNormalize {
		return domain.NormalizeKlineBars(bars, 2), src, latestUpd, nil
	}
	return bars, src, latestUpd, nil
}

// QueryRecentDailyKlineCache loads only the latest `limit` daily OHLCV bars for symbol in ascending order
// via reverse primary-key index scan (ORDER BY bar_ts DESC LIMIT ?), ~25x faster than a full history scan
// for Stage-1 K-line cold starts.
func (s *Store) QueryRecentDailyKlineCache(ctx context.Context, symbol string, limit int) ([]domain.KlineBar, string, time.Time, error) {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" || limit <= 0 {
		return nil, "", time.Time{}, nil
	}
	fetchLimit := limit + 16 // small buffer in case dual-timestamp same-day bars collapse on normalize
	rows, err := s.reader.QueryContext(ctx, `
		SELECT bar_ts, open, high, low, close, volume, source, updated_at
		FROM kline_daily_cache
		WHERE symbol = ?
		ORDER BY bar_ts DESC
		LIMIT ?
	`, sym, fetchLimit)
	if err != nil {
		return nil, "", time.Time{}, err
	}
	defer rows.Close()

	descBars := make([]domain.KlineBar, 0, fetchLimit)
	src := ""
	maxUpdStr := ""
	for rows.Next() {
		var b domain.KlineBar
		var rowSrc, updStr string
		if err := rows.Scan(&b.Time, &b.Open, &b.High, &b.Low, &b.Close, &b.Volume, &rowSrc, &updStr); err != nil {
			return nil, "", time.Time{}, err
		}
		descBars = append(descBars, b)
		if src == "" && rowSrc != "" {
			src = rowSrc
		}
		if updStr > maxUpdStr {
			maxUpdStr = updStr
		}
	}
	if err := rows.Err(); err != nil {
		return nil, "", time.Time{}, err
	}
	if len(descBars) == 0 {
		return nil, "", time.Time{}, nil
	}
	// Reverse in-place to ascending order and check if same-day normalization is needed.
	for i, j := 0, len(descBars)-1; i < j; i, j = i+1, j-1 {
		descBars[i], descBars[j] = descBars[j], descBars[i]
	}
	needsNormalize := false
	prevBucket := domain.KlinePeriodBucket(descBars[0].Time, 2)
	for i := 1; i < len(descBars); i++ {
		bucket := domain.KlinePeriodBucket(descBars[i].Time, 2)
		if bucket <= prevBucket {
			needsNormalize = true
			break
		}
		prevBucket = bucket
	}
	if needsNormalize {
		descBars = domain.NormalizeKlineBars(descBars, 2)
	}
	if len(descBars) > limit {
		descBars = descBars[len(descBars)-limit:]
	}
	var latestUpd time.Time
	if maxUpdStr != "" {
		if t, err := time.Parse(time.RFC3339, maxUpdStr); err == nil {
			latestUpd = t
		}
	}
	return descBars, src, latestUpd, nil
}

// UpsertDailyKlineCache persists daily OHLCV bars for symbol. When replaceAll is true (e.g. split adjustment),
// existing cached bars for that symbol are replaced atomically.
func (s *Store) UpsertDailyKlineCache(ctx context.Context, symbol string, bars []domain.KlineBar, source string, replaceAll bool) error {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" || len(bars) == 0 {
		return nil
	}
	if source == "" {
		source = "schwab"
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)

	normalized := domain.NormalizeKlineBars(bars, 2)
	if len(normalized) == 0 {
		return nil
	}

	return s.WithTx(ctx, func(tx *sql.Tx) error {
		if replaceAll {
			if _, err := tx.ExecContext(ctx, `DELETE FROM kline_daily_cache WHERE symbol = ?`, sym); err != nil {
				return err
			}
		}
		var delSameDayStmt *sql.Stmt
		if !replaceAll {
			var err error
			delSameDayStmt, err = tx.PrepareContext(ctx, `
				DELETE FROM kline_daily_cache
				WHERE symbol = ? AND bar_ts >= ? AND bar_ts < ? AND bar_ts <> ?
			`)
			if err != nil {
				return err
			}
			defer delSameDayStmt.Close()
		}
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO kline_daily_cache (symbol, bar_ts, open, high, low, close, volume, source, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(symbol, bar_ts) DO UPDATE SET
				open = excluded.open,
				high = excluded.high,
				low = excluded.low,
				close = excluded.close,
				volume = excluded.volume,
				source = excluded.source,
				updated_at = excluded.updated_at
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()

		for _, b := range normalized {
			if b.Time <= 0 || b.Close <= 0 {
				continue
			}
			if delSameDayStmt != nil {
				dayStart, dayEnd := domain.UTCDayBounds(b.Time)
				if _, err := delSameDayStmt.ExecContext(ctx, sym, dayStart, dayEnd, b.Time); err != nil {
					return err
				}
			}
			if _, err := stmt.ExecContext(ctx, sym, b.Time, b.Open, b.High, b.Low, b.Close, b.Volume, source, nowISO); err != nil {
				return err
			}
		}
		// Symbol cardinality eviction is executed periodically in PurgeExpiredCaches
		// to keep hot-path daily K-line writes fast under BEGIN IMMEDIATE.
		return nil
	})
}

func nullDec(d *decimal.Decimal) sql.NullString {
	if d == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: domain.Q6(*d).String(), Valid: true}
}

func parseNullDec(ns sql.NullString) *decimal.Decimal {
	if !ns.Valid || strings.TrimSpace(ns.String) == "" {
		return nil
	}
	d, ok := domain.ParseDecimal(ns.String)
	if !ok {
		return nil
	}
	return &d
}
