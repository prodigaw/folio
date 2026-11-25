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
// and uses COALESCE(excluded.metrics_json, quotes.metrics_json) so Sina fallback NEVER wipes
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
				"style":      f.Style,
				"style_code": f.StyleCode,
				"style_size": f.StyleSize,
				"style_tone": f.StyleTone,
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

func (s *Store) GetFundamentals(ctx context.Context) (map[string]domain.FundamentalData, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, sector, industry, plates_json, dividends_json, etf_holdings_json,
		       etf_sectors_json, style_json, splits_json, buybacks_json, updated_at, actions_updated_at
		FROM fundamentals
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string]domain.FundamentalData{}
	for rows.Next() {
		var f domain.FundamentalData
		var platesS, divS, holdS, distS, styleS, splitsS, buybacksS string
		if err := rows.Scan(
			&f.Symbol, &f.Sector, &f.Industry, &platesS, &divS,
			&holdS, &distS, &styleS, &splitsS, &buybacksS,
			&f.UpdatedAt, &f.ActionsUpdatedAt,
		); err != nil {
			return nil, err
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
			Style     string `json:"style"`
			StyleCode int    `json:"style_code"`
			StyleSize string `json:"style_size"`
			StyleTone string `json:"style_tone"`
		}
		if json.Unmarshal([]byte(styleS), &styleObj) == nil {
			f.Style = styleObj.Style
			f.StyleCode = styleObj.StyleCode
			f.StyleSize = styleObj.StyleSize
			f.StyleTone = styleObj.StyleTone
		}
		_ = json.Unmarshal([]byte(splitsS), &f.Splits)
		_ = json.Unmarshal([]byte(buybacksS), &f.Buybacks)
		out[f.Symbol] = f
	}
	return out, rows.Err()
}

// GetFundamentalsLite fetches only lightweight classification/style fields, skipping heavy
// ETF holdings, dividend histories, splits, and buyback blobs for fast slim polling.
func (s *Store) GetFundamentalsLite(ctx context.Context) (map[string]domain.FundamentalData, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, sector, industry, style_json, dividends_json, updated_at
		FROM fundamentals
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string]domain.FundamentalData{}
	for rows.Next() {
		var f domain.FundamentalData
		var styleS, divS string
		if err := rows.Scan(&f.Symbol, &f.Sector, &f.Industry, &styleS, &divS, &f.UpdatedAt); err != nil {
			return nil, err
		}
		var styleObj struct {
			Style     string `json:"style"`
			StyleCode int    `json:"style_code"`
			StyleSize string `json:"style_size"`
			StyleTone string `json:"style_tone"`
		}
		if json.Unmarshal([]byte(styleS), &styleObj) == nil {
			f.Style = styleObj.Style
			f.StyleCode = styleObj.StyleCode
			f.StyleSize = styleObj.StyleSize
			f.StyleTone = styleObj.StyleTone
		}
		var divObj struct {
			DivPsTTM        float64 `json:"div_ps_ttm"`
			DivCount        int     `json:"div_count"`
			LastEx          string  `json:"last_ex"`
			NextEx          string  `json:"next_ex"`
			NextPs          float64 `json:"next_ps"`
			EstimatedNextPs float64 `json:"estimated_next_ps"`
		}
		if json.Unmarshal([]byte(divS), &divObj) == nil {
			f.DivPsTTM = divObj.DivPsTTM
			f.DivCount = divObj.DivCount
			f.LastEx = divObj.LastEx
			f.NextEx = divObj.NextEx
			f.NextPs = divObj.NextPs
			f.EstimatedNextPs = divObj.EstimatedNextPs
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
			if err := rows.Scan(&sym); err == nil {
				if _, ok := keepSymbols[sym]; !ok {
					toDelete = append(toDelete, sym)
				}
			}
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
