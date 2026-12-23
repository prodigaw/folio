package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	"folio/internal/domain"
)

// TransactionFilter specifies query filters for broker_transactions.
type TransactionFilter struct {
	TxType    string
	Symbol    string
	AccountID string
	Days      int
	Limit     int
}

// UpsertBrokerTransactions deduplicates and stores normalized broker execution, dividend, and cash flow records.
func (s *Store) UpsertBrokerTransactions(ctx context.Context, txs []domain.BrokerTransaction) error {
	if len(txs) == 0 {
		return nil
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO broker_transactions
				(tx_id, broker, account_id, account_label, tx_type, sub_type, symbol, asset_type, side,
				 quantity, price, net_amount, fees, currency, order_id, trade_date, settlement_date,
				 tx_time, description, raw_json, synced_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(tx_id) DO UPDATE SET
				account_label = CASE WHEN excluded.account_label <> '' THEN excluded.account_label ELSE broker_transactions.account_label END,
				tx_type = excluded.tx_type,
				sub_type = excluded.sub_type,
				symbol = excluded.symbol,
				asset_type = excluded.asset_type,
				side = excluded.side,
				quantity = excluded.quantity,
				price = excluded.price,
				net_amount = excluded.net_amount,
				fees = excluded.fees,
				order_id = CASE WHEN excluded.order_id <> '' THEN excluded.order_id ELSE broker_transactions.order_id END,
				trade_date = excluded.trade_date,
				settlement_date = excluded.settlement_date,
				tx_time = excluded.tx_time,
				description = excluded.description,
				raw_json = CASE WHEN excluded.raw_json <> '{}' THEN excluded.raw_json ELSE broker_transactions.raw_json END,
				synced_at = excluded.synced_at
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()

		for _, t := range txs {
			if strings.TrimSpace(t.TxID) == "" {
				continue
			}
			raw := t.RawJSON
			if raw == "" {
				raw = "{}"
			}
			cur := t.Currency
			if cur == "" {
				cur = "USD"
			}
			if _, err := stmt.ExecContext(ctx,
				t.TxID,
				strings.ToLower(strings.TrimSpace(t.Broker)),
				t.AccountID,
				t.AccountLabel,
				strings.ToUpper(strings.TrimSpace(t.TxType)),
				t.SubType,
				strings.ToUpper(strings.TrimSpace(t.Symbol)),
				strings.ToUpper(strings.TrimSpace(t.AssetType)),
				strings.ToUpper(strings.TrimSpace(t.Side)),
				fmt.Sprintf("%.4f", t.Quantity),
				fmt.Sprintf("%.4f", t.Price),
				fmt.Sprintf("%.2f", t.NetAmount),
				fmt.Sprintf("%.2f", t.Fees),
				cur,
				t.OrderID,
				t.TradeDate,
				t.SettlementDate,
				t.TxTime,
				t.Description,
				raw,
				nowISO,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) ListBrokerTransactions(ctx context.Context, f TransactionFilter) ([]domain.BrokerTransaction, error) {
	query := `
		SELECT tx_id, broker, account_id, account_label, tx_type, sub_type, symbol, asset_type, side,
		       quantity, price, net_amount, fees, currency, order_id, trade_date, settlement_date,
		       tx_time, description, synced_at
		FROM broker_transactions WHERE 1=1
	`
	var args []any
	if tt := strings.ToUpper(strings.TrimSpace(f.TxType)); tt != "" && tt != "ALL" {
		query += ` AND tx_type = ?`
		args = append(args, tt)
	}
	if sym := strings.ToUpper(strings.TrimSpace(f.Symbol)); sym != "" {
		query += ` AND symbol = ?`
		args = append(args, sym)
	}
	if acct := strings.TrimSpace(f.AccountID); acct != "" && acct != "ALL" {
		query += ` AND (account_id = ? OR account_label = ?)`
		args = append(args, acct, acct)
	}
	if f.Days > 0 {
		cutoff := time.Now().UTC().AddDate(0, 0, -f.Days).Format("2006-01-02")
		query += ` AND (trade_date >= ? OR tx_time >= ?)`
		args = append(args, cutoff, cutoff)
	}
	limit := f.Limit
	if limit <= 0 || limit > 2000 {
		limit = 1000
	}
	query += ` ORDER BY tx_time DESC, tx_id DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	return scanBrokerTransactionRows(rows)
}

// ListAllBrokerTransactions returns ALL matching broker_transactions ordered chronologically
// (ORDER BY tx_time ASC, tx_id ASC) with no row-limit clamp, for full tax-lot & ledger replay.
func (s *Store) ListAllBrokerTransactions(ctx context.Context, accountID string) ([]domain.BrokerTransaction, error) {
	return s.ListSymbolBrokerTransactions(ctx, accountID, "")
}

// ListSymbolBrokerTransactions returns all transactions for an optional accountID and optional symbol,
// ordered chronologically for exact tax-lot replay without scanning unrelated symbols.
func (s *Store) ListSymbolBrokerTransactions(ctx context.Context, accountID, symbol string) ([]domain.BrokerTransaction, error) {
	query := `
		SELECT tx_id, broker, account_id, account_label, tx_type, sub_type, symbol, asset_type, side,
		       quantity, price, net_amount, fees, currency, order_id, trade_date, settlement_date,
		       tx_time, description, synced_at
		FROM broker_transactions WHERE 1=1
	`
	var args []any
	if acct := strings.TrimSpace(accountID); acct != "" && !strings.EqualFold(acct, "ALL") {
		query += ` AND (account_id = ? OR account_label = ?)`
		args = append(args, acct, acct)
	}
	if sym := strings.ToUpper(strings.TrimSpace(symbol)); sym != "" {
		query += ` AND symbol = ?`
		args = append(args, sym)
	}
	query += ` ORDER BY tx_time ASC, tx_id ASC`

	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanBrokerTransactionRows(rows)
}

func scanBrokerTransactionRows(rows *sql.Rows) ([]domain.BrokerTransaction, error) {
	out := make([]domain.BrokerTransaction, 0)
	for rows.Next() {
		var t domain.BrokerTransaction
		var qtyS, pxS, netS, feeS string
		if err := rows.Scan(
			&t.TxID, &t.Broker, &t.AccountID, &t.AccountLabel, &t.TxType, &t.SubType,
			&t.Symbol, &t.AssetType, &t.Side, &qtyS, &pxS, &netS, &feeS,
			&t.Currency, &t.OrderID, &t.TradeDate, &t.SettlementDate,
			&t.TxTime, &t.Description, &t.SyncedAt,
		); err != nil {
			return nil, err
		}
		t.Quantity = parseFastFloat4(qtyS)
		t.Price = parseFastFloat4(pxS)
		t.NetAmount = parseFastFloat2(netS)
		t.Fees = parseFastFloat2(feeS)
		out = append(out, t)
	}
	return out, rows.Err()
}

// SumExternalCashFlowForDay sums DEPOSIT/WITHDRAWAL rows whose timestamp falls on dayStr
// inside loc (e.g. DisplayTimezone Asia/Shanghai). Querying from dayStr-1 ensures US Eastern
// afternoon/post-market cashflows (which fall on dayStr in UTC+8) are never dropped.
func (s *Store) SumExternalCashFlowForDay(ctx context.Context, dayStr string, loc *time.Location) (float64, error) {
	if len(dayStr) < 10 {
		return 0, nil
	}
	if loc == nil {
		loc = time.UTC
	}
	day := dayStr[:10]
	queryFrom := day
	if parsed, err := time.Parse("2006-01-02", day); err == nil {
		queryFrom = parsed.AddDate(0, 0, -1).Format("2006-01-02")
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT tx_type, net_amount, trade_date, tx_time
		FROM broker_transactions
		WHERE tx_type IN ('DEPOSIT', 'WITHDRAWAL')
		  AND (trade_date >= ? OR tx_time >= ?)
	`, queryFrom, queryFrom)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	total := 0.0
	for rows.Next() {
		var txType, netS, tradeDate, txTime string
		if err := rows.Scan(&txType, &netS, &tradeDate, &txTime); err != nil {
			return 0, err
		}
		rowDay := ""
		if ts := strings.TrimSpace(txTime); ts != "" {
			for _, layout := range []string{
				time.RFC3339Nano,
				time.RFC3339,
				"2006-01-02T15:04:05-0700",
				"2006-01-02T15:04:05+0000",
				"2006-01-02 15:04:05-07:00",
				"2006-01-02 15:04:05",
				"2006-01-02T15:04:05",
				"20060102-15:04:05",
				"20060102;150405",
				"20060102150405",
			} {
				if t, pErr := time.Parse(layout, ts); pErr == nil {
					rowDay = t.In(loc).Format("2006-01-02")
					break
				}
			}
		}
		if rowDay == "" {
			if len(tradeDate) >= 10 {
				rowDay = tradeDate[:10]
			} else if len(txTime) >= 10 {
				rowDay = txTime[:10]
			}
		}
		if rowDay != day {
			continue
		}
		amt := parseFastFloat2(netS)
		if txType == "WITHDRAWAL" && amt > 0 {
			amt = -amt
		} else if txType == "DEPOSIT" && amt < 0 {
			amt = -amt
		}
		total += amt
	}
	return math.Round(total*100) / 100, rows.Err()
}

// ListAllBrokerTransactionsByType returns ALL matching broker_transactions for a tx_type
// (ordered newest-first) with no row-limit clamp.
func (s *Store) ListAllBrokerTransactionsByType(ctx context.Context, txType, accountID string) ([]domain.BrokerTransaction, error) {
	query := `
		SELECT tx_id, broker, account_id, account_label, tx_type, sub_type, symbol, asset_type, side,
		       quantity, price, net_amount, fees, currency, order_id, trade_date, settlement_date,
		       tx_time, description, synced_at
		FROM broker_transactions WHERE 1=1
	`
	var args []any
	if tt := strings.ToUpper(strings.TrimSpace(txType)); tt != "" && tt != "ALL" {
		query += ` AND tx_type = ?`
		args = append(args, tt)
	}
	if acct := strings.TrimSpace(accountID); acct != "" && !strings.EqualFold(acct, "ALL") {
		query += ` AND (account_id = ? OR account_label = ?)`
		args = append(args, acct, acct)
	}
	query += ` ORDER BY tx_time DESC, tx_id DESC`
	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanBrokerTransactionRows(rows)
}

// ListInstrumentNames returns cached symbol -> English name pairs from the instruments table.
func (s *Store) ListInstrumentNames(ctx context.Context) (map[string]string, error) {
	rows, err := s.reader.QueryContext(ctx, `SELECT symbol, name FROM instruments WHERE name <> ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var sym, name string
		if err := rows.Scan(&sym, &name); err != nil {
			return nil, err
		}
		sym = strings.ToUpper(strings.TrimSpace(sym))
		name = strings.TrimSpace(name)
		if sym != "" && name != "" {
			out[sym] = name
		}
	}
	return out, rows.Err()
}

// ListKnownTransactionSymbols returns distinct non-empty symbol -> description pairs from historical transactions.
func (s *Store) ListKnownTransactionSymbols(ctx context.Context) (map[string]string, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT DISTINCT symbol, description
		FROM broker_transactions
		WHERE symbol <> ''
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var sym, desc string
		if err := rows.Scan(&sym, &desc); err != nil {
			return nil, err
		}
		sym = strings.ToUpper(strings.TrimSpace(sym))
		desc = strings.TrimSpace(desc)
		if sym != "" {
			if _, exists := out[sym]; !exists || desc != "" {
				out[sym] = desc
			}
		}
	}
	return out, rows.Err()
}

// ListEmptySymbolTransactions returns transactions of the given types that have empty symbol and non-empty description.
func (s *Store) ListEmptySymbolTransactions(ctx context.Context, txTypes []string) ([]domain.BrokerTransaction, error) {
	if len(txTypes) == 0 {
		return nil, nil
	}
	placeholders := make([]string, len(txTypes))
	args := make([]any, len(txTypes))
	for i, tt := range txTypes {
		placeholders[i] = "?"
		args[i] = strings.ToUpper(strings.TrimSpace(tt))
	}
	query := fmt.Sprintf(`
		SELECT tx_id, broker, account_id, account_label, tx_type, sub_type, symbol, asset_type, side,
		       quantity, price, net_amount, fees, currency, order_id, trade_date, settlement_date,
		       tx_time, description, synced_at
		FROM broker_transactions
		WHERE symbol = '' AND description <> '' AND tx_type IN (%s)
		ORDER BY tx_time DESC, tx_id DESC
		LIMIT 1000
	`, strings.Join(placeholders, ","))
	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	return scanBrokerTransactionRows(rows)
}

// UpdateBrokerTransactionSymbols backfills missing symbols on existing rows without overwriting explicit symbols.
func (s *Store) UpdateBrokerTransactionSymbols(ctx context.Context, updates map[string]string) error {
	if len(updates) == 0 {
		return nil
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `UPDATE broker_transactions SET symbol = ? WHERE tx_id = ? AND symbol = ''`)
		if err != nil {
			return err
		}
		defer stmt.Close()
		for txID, sym := range updates {
			cleanSym := strings.ToUpper(strings.TrimSpace(sym))
			if strings.TrimSpace(txID) == "" || cleanSym == "" {
				continue
			}
			if _, err := stmt.ExecContext(ctx, cleanSym, txID); err != nil {
				return err
			}
		}
		return nil
	})
}

// UpsertMarginSnapshots persists margin & buying power health for a broker's accounts.
func (s *Store) UpsertMarginSnapshots(ctx context.Context, broker string, snaps []domain.MarginSnapshot) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	brk := strings.ToLower(strings.TrimSpace(broker))
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		return upsertMarginSnapshotsTx(ctx, tx, brk, snaps, nowISO)
	})
}

func upsertMarginSnapshotsTx(ctx context.Context, tx *sql.Tx, brk string, snaps []domain.MarginSnapshot, nowISO string) error {
	type marginRow struct {
		broker     string
		acctType   string
		pdt        int
		equity     string
		cash       string
		bp         string
		stockBP    string
		dtBP       string
		marginBal  string
		maintReq   string
		maintCall  string
		regTCall   string
		inCall     int
		sma        string
		accruedInt string
	}

	existing := map[string]marginRow{}
	if brk != "" {
		rows, err := tx.QueryContext(ctx, `
			SELECT account_id, broker, account_type, is_day_trader, equity, cash_balance, buying_power,
			       stock_buying_power, day_trading_bp, margin_balance, maintenance_req, maintenance_call,
			       reg_t_call, is_in_call, sma, accrued_interest
			FROM margin_snapshots WHERE LOWER(broker) = ?
		`, brk)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			var r marginRow
			if err := rows.Scan(
				&id, &r.broker, &r.acctType, &r.pdt, &r.equity, &r.cash, &r.bp,
				&r.stockBP, &r.dtBP, &r.marginBal, &r.maintReq, &r.maintCall,
				&r.regTCall, &r.inCall, &r.sma, &r.accruedInt,
			); err != nil {
				rows.Close()
				return err
			}
			existing[id] = r
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
	}

	desired := make(map[string]marginRow, len(snaps))
	for _, m := range snaps {
		b := strings.ToLower(strings.TrimSpace(m.Broker))
		if b == "" {
			b = brk
		}
		pdt, inCall := 0, 0
		if m.IsDayTrader {
			pdt = 1
		}
		if m.IsInCall {
			inCall = 1
		}
		desired[m.AccountID] = marginRow{
			broker:     b,
			acctType:   m.AccountType,
			pdt:        pdt,
			equity:     fmt.Sprintf("%.2f", m.Equity),
			cash:       fmt.Sprintf("%.2f", m.CashBalance),
			bp:         fmt.Sprintf("%.2f", m.BuyingPower),
			stockBP:    fmt.Sprintf("%.2f", m.StockBP),
			dtBP:       fmt.Sprintf("%.2f", m.DayTradingBP),
			marginBal:  fmt.Sprintf("%.2f", m.MarginBalance),
			maintReq:   fmt.Sprintf("%.2f", m.MaintenanceReq),
			maintCall:  fmt.Sprintf("%.2f", m.MaintenanceCall),
			regTCall:   fmt.Sprintf("%.2f", m.RegTCall),
			inCall:     inCall,
			sma:        fmt.Sprintf("%.2f", m.SMA),
			accruedInt: fmt.Sprintf("%.2f", m.AccruedInterest),
		}
	}

	changed := brk == "" || len(desired) != len(existing)
	if !changed {
		for id, d := range desired {
			if ex, ok := existing[id]; !ok || ex != d {
				changed = true
				break
			}
		}
	}
	if !changed {
		return nil
	}

	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO margin_snapshots
			(account_id, broker, account_type, is_day_trader, equity, cash_balance, buying_power,
			 stock_buying_power, day_trading_bp, margin_balance, maintenance_req, maintenance_call,
			 reg_t_call, is_in_call, sma, accrued_interest, raw_json, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
		ON CONFLICT(account_id) DO UPDATE SET
			broker = excluded.broker,
			account_type = excluded.account_type,
			is_day_trader = excluded.is_day_trader,
			equity = excluded.equity,
			cash_balance = excluded.cash_balance,
			buying_power = excluded.buying_power,
			stock_buying_power = excluded.stock_buying_power,
			day_trading_bp = excluded.day_trading_bp,
			margin_balance = excluded.margin_balance,
			maintenance_req = excluded.maintenance_req,
			maintenance_call = excluded.maintenance_call,
			reg_t_call = excluded.reg_t_call,
			is_in_call = excluded.is_in_call,
			sma = excluded.sma,
			accrued_interest = excluded.accrued_interest,
			updated_at = excluded.updated_at
	`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for id, d := range desired {
		if brk != "" {
			if ex, ok := existing[id]; ok && ex == d {
				continue
			}
		}
		if _, err := stmt.ExecContext(ctx,
			id, d.broker, d.acctType, d.pdt,
			d.equity, d.cash, d.bp, d.stockBP, d.dtBP,
			d.marginBal, d.maintReq, d.maintCall, d.regTCall,
			d.inCall, d.sma, d.accruedInt, nowISO,
		); err != nil {
			return err
		}
	}
	if brk != "" {
		for id := range existing {
			if _, stillHere := desired[id]; !stillHere {
				if _, err := tx.ExecContext(ctx, `DELETE FROM margin_snapshots WHERE account_id = ?`, id); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (s *Store) ListMarginSnapshots(ctx context.Context) ([]domain.MarginSnapshot, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT m.account_id, COALESCE(a.account_number_masked, m.account_id), m.broker, m.account_type,
		       m.is_day_trader, m.equity, m.cash_balance, m.buying_power, m.stock_buying_power,
		       m.day_trading_bp, m.margin_balance, m.maintenance_req, m.maintenance_call,
		       m.reg_t_call, m.is_in_call, m.sma, m.accrued_interest, m.updated_at
		FROM margin_snapshots m
		LEFT JOIN accounts a ON a.id = m.account_id
		ORDER BY m.broker ASC, a.account_number_masked ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]domain.MarginSnapshot, 0)
	for rows.Next() {
		var m domain.MarginSnapshot
		var pdt, inCall int
		var eqS, cashS, bpS, sbpS, dtbpS, mbS, mreqS, mcallS, regtS, smaS, accS string
		if err := rows.Scan(
			&m.AccountID, &m.AccountLabel, &m.Broker, &m.AccountType, &pdt,
			&eqS, &cashS, &bpS, &sbpS, &dtbpS, &mbS, &mreqS, &mcallS, &regtS, &inCall, &smaS, &accS, &m.UpdatedAt,
		); err != nil {
			return nil, err
		}
		m.IsDayTrader = pdt != 0
		m.IsInCall = inCall != 0
		m.Equity = parseFastFloat2(eqS)
		m.CashBalance = parseFastFloat2(cashS)
		m.BuyingPower = parseFastFloat2(bpS)
		m.StockBP = parseFastFloat2(sbpS)
		m.DayTradingBP = parseFastFloat2(dtbpS)
		m.MarginBalance = parseFastFloat2(mbS)
		m.MaintenanceReq = parseFastFloat2(mreqS)
		m.MaintenanceCall = parseFastFloat2(mcallS)
		m.RegTCall = parseFastFloat2(regtS)
		m.SMA = parseFastFloat2(smaS)
		m.AccruedInterest = parseFastFloat2(accS)
		if m.Equity > 0 && m.MarginBalance > 0 {
			m.MarginUsagePct = math.Round((m.MarginBalance/m.Equity)*10000) / 100
		}
		if m.Equity > 0 {
			cushion := ((m.Equity - m.MaintenanceReq) / m.Equity) * 100
			m.CushionPct = math.Round(cushion*100) / 100
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// UpsertBenchmarkBars persists daily/intraday benchmark OHLCV rows (SPY, QQQ, etc.).
func (s *Store) UpsertBenchmarkBars(ctx context.Context, bars []domain.BenchmarkBar) error {
	if len(bars) == 0 {
		return nil
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO benchmark_bars (symbol, granularity, bar_date, ts, open, high, low, close, volume, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(symbol, granularity, bar_date) DO UPDATE SET
				ts = excluded.ts,
				open = excluded.open,
				high = excluded.high,
				low = excluded.low,
				close = excluded.close,
				volume = excluded.volume,
				updated_at = excluded.updated_at
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()
		var hasIntraday bool
		for _, b := range bars {
			gran := b.Granularity
			if gran == "" {
				gran = "daily"
			}
			if gran == "intraday" {
				hasIntraday = true
			}
			if _, err := stmt.ExecContext(ctx,
				strings.ToUpper(b.Symbol), gran, b.BarDate, b.Timestamp,
				b.Open, b.High, b.Low, b.Close, b.Volume, nowISO,
			); err != nil {
				return err
			}
		}
		if hasIntraday {
			cutoffTS := time.Now().UTC().AddDate(0, 0, -14).Unix()
			_, _ = tx.ExecContext(ctx, `DELETE FROM benchmark_bars WHERE granularity = 'intraday' AND ts < ?`, cutoffTS)
		}
		return nil
	})
}

func (s *Store) QueryBenchmarkBars(ctx context.Context, symbol, granularity, sinceDay string) ([]domain.BenchmarkBar, error) {
	if granularity == "" {
		granularity = "daily"
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, granularity, bar_date, ts, open, high, low, close, volume, updated_at
		FROM benchmark_bars
		WHERE symbol = ? AND granularity = ? AND bar_date >= ?
		ORDER BY ts ASC
	`, strings.ToUpper(symbol), granularity, sinceDay)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]domain.BenchmarkBar, 0)
	for rows.Next() {
		var b domain.BenchmarkBar
		if err := rows.Scan(&b.Symbol, &b.Granularity, &b.BarDate, &b.Timestamp, &b.Open, &b.High, &b.Low, &b.Close, &b.Volume, &b.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func (s *Store) QueryBenchmarkBarsSinceTS(ctx context.Context, symbol, granularity string, sinceTS int64) ([]domain.BenchmarkBar, error) {
	if granularity == "" {
		granularity = "intraday"
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT symbol, granularity, bar_date, ts, open, high, low, close, volume, updated_at
		FROM benchmark_bars
		WHERE symbol = ? AND granularity = ? AND ts >= ?
		ORDER BY ts ASC
	`, strings.ToUpper(symbol), granularity, sinceTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]domain.BenchmarkBar, 0)
	for rows.Next() {
		var b domain.BenchmarkBar
		if err := rows.Scan(&b.Symbol, &b.Granularity, &b.BarDate, &b.Timestamp, &b.Open, &b.High, &b.Low, &b.Close, &b.Volume, &b.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// SaveResearchCache caches per-symbol research payloads with explicit TTL.
func (s *Store) SaveResearchCache(ctx context.Context, symbol, section string, payload any, ttl time.Duration) error {
	now := time.Now().UTC()
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	exp := ""
	if ttl > 0 {
		exp = now.Add(ttl).Format(time.RFC3339)
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO research_cache (symbol, section, payload_json, updated_at, expires_at)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(symbol, section) DO UPDATE SET
				payload_json = excluded.payload_json,
				updated_at = excluded.updated_at,
				expires_at = excluded.expires_at
		`, strings.ToUpper(strings.TrimSpace(symbol)), section, string(b), now.Format(time.RFC3339), exp)
		return err
	})
}

func (s *Store) LoadResearchCache(ctx context.Context, symbol, section string) (raw []byte, updatedAt time.Time, expired bool, ok bool) {
	var body, updS, expS string
	err := s.reader.QueryRowContext(ctx, `
		SELECT payload_json, updated_at, expires_at
		FROM research_cache WHERE symbol = ? AND section = ?
	`, strings.ToUpper(strings.TrimSpace(symbol)), section).Scan(&body, &updS, &expS)
	if err != nil {
		return nil, time.Time{}, true, false
	}
	upd, _ := time.Parse(time.RFC3339, updS)
	if expS != "" {
		exp, err := time.Parse(time.RFC3339, expS)
		if err != nil || time.Now().UTC().After(exp) {
			return []byte(body), upd, true, true
		}
	}
	return []byte(body), upd, false, true
}
