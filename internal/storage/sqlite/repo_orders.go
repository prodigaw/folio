package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"folio/internal/domain"
)

func upsertTradeOrderTx(ctx context.Context, tx *sql.Tx, o domain.TradeOrder, idempotencyKey, requestHash, auditEvent string, auditPayload map[string]any, nowISO string) error {
	if o.EnteredTime == "" {
		o.EnteredTime = nowISO
	}
	broker := strings.ToLower(strings.TrimSpace(o.Broker))
	if broker == "" {
		broker = "schwab"
	}
	orderMode := strings.ToUpper(strings.TrimSpace(o.OrderMode))
	if orderMode == "" {
		orderMode = "SHARES"
	}
	editInt, cancInt := 0, 0
	if o.Editable {
		editInt = 1
	}
	if o.Cancelable {
		cancInt = 1
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO trade_orders
			(order_id, broker_order_id, broker, account_id, account_label, symbol, asset_type, side, order_type,
			 order_mode, session, duration, quantity, cash_amount, filled_quantity, remaining_quantity, limit_price, stop_price,
			 avg_fill_price, status, status_description, mode, editable, cancelable,
			 idempotency_key, request_hash, entered_at, closed_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(order_id) DO UPDATE SET
			broker_order_id = excluded.broker_order_id,
			broker = excluded.broker,
			side = excluded.side,
			order_type = excluded.order_type,
			order_mode = excluded.order_mode,
			session = excluded.session,
			duration = excluded.duration,
			quantity = excluded.quantity,
			cash_amount = excluded.cash_amount,
			filled_quantity = excluded.filled_quantity,
			remaining_quantity = excluded.remaining_quantity,
			limit_price = excluded.limit_price,
			stop_price = excluded.stop_price,
			avg_fill_price = excluded.avg_fill_price,
			status = excluded.status,
			status_description = excluded.status_description,
			editable = excluded.editable,
			cancelable = excluded.cancelable,
			closed_at = excluded.closed_at,
			updated_at = excluded.updated_at
	`,
		o.OrderID, o.BrokerOrderID, broker, o.AccountID, o.Account, o.Symbol, o.AssetType, o.Side, o.OrderType,
		orderMode, o.Session, o.Duration,
		fmt.Sprintf("%.4f", o.Quantity),
		nullMoney(o.CashAmount),
		fmt.Sprintf("%.4f", o.FilledQuantity),
		fmt.Sprintf("%.4f", o.RemainingQuantity),
		nullFloat(o.Price), nullFloat(o.StopPrice), nullFloat(o.AvgFillPrice),
		o.Status, o.StatusDescription, o.Mode, editInt, cancInt,
		idempotencyKey, requestHash, o.EnteredTime, o.CloseTime, nowISO,
	)
	if err != nil {
		return err
	}
	if auditEvent != "" {
		pb, _ := json.Marshal(auditPayload)
		_, err = tx.ExecContext(ctx, `
			INSERT INTO order_audit_events (order_id, event_type, payload_json, created_at)
			VALUES (?, ?, ?, ?)
		`, o.OrderID, auditEvent, string(pb), nowISO)
		if err != nil {
			return err
		}
	}
	return nil
}

// SaveTradeOrderTx persists an order and audit event inside an existing SQLite transaction.
func SaveTradeOrderTx(ctx context.Context, tx *sql.Tx, o domain.TradeOrder, idempotencyKey, requestHash, auditEvent string, auditPayload map[string]any) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return upsertTradeOrderTx(ctx, tx, o, idempotencyKey, requestHash, auditEvent, auditPayload, nowISO)
}

// ReplaceTradeOrderTx marks prev as REPLACED and inserts next inside an existing SQLite transaction.
func ReplaceTradeOrderTx(
	ctx context.Context,
	tx *sql.Tx,
	prev domain.TradeOrder,
	prevAuditPayload map[string]any,
	next domain.TradeOrder,
	idempotencyKey, requestHash, nextAuditEvent string,
	nextAuditPayload map[string]any,
) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	if err := upsertTradeOrderTx(ctx, tx, prev, "", "", "replaced", prevAuditPayload, nowISO); err != nil {
		return err
	}
	return upsertTradeOrderTx(ctx, tx, next, idempotencyKey, requestHash, nextAuditEvent, nextAuditPayload, nowISO)
}

// SaveTradeOrder atomically persists an order into the authoritative trade_orders ledger
// alongside an immutable audit event.
func (s *Store) SaveTradeOrder(ctx context.Context, o domain.TradeOrder, idempotencyKey, requestHash, auditEvent string, auditPayload map[string]any) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		return SaveTradeOrderTx(ctx, tx, o, idempotencyKey, requestHash, auditEvent, auditPayload)
	})
}

// ReplaceTradeOrder atomically marks prev as REPLACED and inserts next together with both audit events.
func (s *Store) ReplaceTradeOrder(
	ctx context.Context,
	prev domain.TradeOrder,
	prevAuditPayload map[string]any,
	next domain.TradeOrder,
	idempotencyKey, requestHash, nextAuditEvent string,
	nextAuditPayload map[string]any,
) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		return ReplaceTradeOrderTx(ctx, tx, prev, prevAuditPayload, next, idempotencyKey, requestHash, nextAuditEvent, nextAuditPayload)
	})
}

func (s *Store) GetTradeOrder(ctx context.Context, orderID string) (domain.TradeOrder, bool, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT order_id, broker_order_id, broker, account_id, account_label, symbol, asset_type, side, order_type,
		       order_mode, session, duration, quantity, cash_amount, filled_quantity, remaining_quantity, limit_price, stop_price,
		       avg_fill_price, status, status_description, mode, editable, cancelable, entered_at, closed_at
		FROM trade_orders WHERE order_id = ?
	`, orderID)
	o, err := scanTradeOrder(row)
	if err == sql.ErrNoRows {
		return domain.TradeOrder{}, false, nil
	}
	if err != nil {
		return domain.TradeOrder{}, false, err
	}
	return o, true, nil
}

// FindOrderByIdempotencyKey looks up a previously submitted order by idempotency key and returns its request hash.
func (s *Store) FindOrderByIdempotencyKey(ctx context.Context, key string) (domain.TradeOrder, string, bool, error) {
	var reqHash string
	var o domain.TradeOrder
	var qtyS, fillS, remS string
	var cashS, pS, spS, afS sql.NullString
	var editI, cancI int
	err := s.reader.QueryRowContext(ctx, `
		SELECT order_id, broker_order_id, broker, account_id, account_label, symbol, asset_type, side, order_type,
		       order_mode, session, duration, quantity, cash_amount, filled_quantity, remaining_quantity, limit_price, stop_price,
		       avg_fill_price, status, status_description, mode, editable, cancelable, entered_at, closed_at, request_hash
		FROM trade_orders WHERE idempotency_key = ? ORDER BY entered_at DESC LIMIT 1
	`, key).Scan(
		&o.OrderID, &o.BrokerOrderID, &o.Broker, &o.AccountID, &o.Account, &o.Symbol, &o.AssetType, &o.Side, &o.OrderType,
		&o.OrderMode, &o.Session, &o.Duration, &qtyS, &cashS, &fillS, &remS, &pS, &spS, &afS,
		&o.Status, &o.StatusDescription, &o.Mode, &editI, &cancI, &o.EnteredTime, &o.CloseTime, &reqHash,
	)
	if err == sql.ErrNoRows {
		return domain.TradeOrder{}, "", false, nil
	}
	if err != nil {
		return domain.TradeOrder{}, "", false, err
	}
	hydrateOrderFields(&o, qtyS, cashS, fillS, remS, pS, spS, afS, editI, cancI)
	return o, reqHash, true, nil
}

// ListTradeOrders lists local ledger orders filtered by mode, days window, and optional account.
func (s *Store) ListTradeOrders(ctx context.Context, mode string, days int, accountID string) ([]domain.TradeOrder, error) {
	if days <= 0 {
		days = 14
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -days).Format(time.RFC3339)

	query := `
		SELECT order_id, broker_order_id, broker, account_id, account_label, symbol, asset_type, side, order_type,
		       order_mode, session, duration, quantity, cash_amount, filled_quantity, remaining_quantity, limit_price, stop_price,
		       avg_fill_price, status, status_description, mode, editable, cancelable, entered_at, closed_at
		FROM trade_orders
		WHERE mode = ? AND entered_at >= ?
	`
	args := []any{mode, cutoff}
	if strings.TrimSpace(accountID) != "" {
		query += ` AND (account_id = ? OR account_label = ?)`
		args = append(args, accountID, accountID)
	}
	query += ` ORDER BY entered_at DESC LIMIT 200`

	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]domain.TradeOrder, 0)
	for rows.Next() {
		o, err := scanTradeOrder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// ListActiveTradeOrders returns ALL active/in-flight local ledger orders for a mode and optional account
// with NO days-window or LIMIT cutoff, ensuring GTC orders older than 60 days are never missed by guardrails.
func (s *Store) ListActiveTradeOrders(ctx context.Context, mode, accountID string) ([]domain.TradeOrder, error) {
	query := `
		SELECT order_id, broker_order_id, broker, account_id, account_label, symbol, asset_type, side, order_type,
		       order_mode, session, duration, quantity, cash_amount, filled_quantity, remaining_quantity, limit_price, stop_price,
		       avg_fill_price, status, status_description, mode, editable, cancelable, entered_at, closed_at
		FROM trade_orders
		WHERE mode = ? AND status IN (
			'NEW', 'AWAITING_PARENT_ORDER', 'AWAITING_CONDITION', 'AWAITING_STOP_CONDITION',
			'AWAITING_MANUAL_REVIEW', 'ACCEPTED', 'AWAITING_UR_OUT', 'PENDING_ACTIVATION',
			'PENDING_REPLACE', 'PENDING_CANCEL', 'QUEUED', 'WORKING',
			'PENDING_SUBMIT', 'SUBMIT_UNKNOWN', 'PARTIALLY_FILLED'
		)
	`
	args := []any{mode}
	if strings.TrimSpace(accountID) != "" {
		query += ` AND (account_id = ? OR account_label = ?)`
		args = append(args, accountID, accountID)
	}
	query += ` ORDER BY entered_at DESC`

	rows, err := s.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]domain.TradeOrder, 0)
	for rows.Next() {
		o, err := scanTradeOrder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// SeenFillInput represents one broker filled-order observation for batch deduplication.
type SeenFillInput struct {
	OrderID   string
	Status    string
	FilledQty string
}

// RecordSeenFillsBatch checks existing seen_fills using the reader connection first and opens a single
// write transaction ONLY for genuinely new or changed fills (eliminating steady-state write locks).
func (s *Store) RecordSeenFillsBatch(ctx context.Context, fills []SeenFillInput) (map[string]bool, error) {
	changed := map[string]bool{}
	if len(fills) == 0 {
		return changed, nil
	}
	ids := make([]any, 0, len(fills))
	seen := make(map[string]struct{}, len(fills))
	dedup := make([]SeenFillInput, 0, len(fills))
	for _, f := range fills {
		id := strings.TrimSpace(f.OrderID)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		f.OrderID = id
		dedup = append(dedup, f)
		ids = append(ids, id)
	}
	if len(dedup) == 0 {
		return changed, nil
	}

	type prevState struct {
		status string
		qty    string
	}
	existing := make(map[string]prevState, len(dedup))
	rows, err := s.reader.QueryContext(ctx, `
		SELECT order_id, status, filled_qty FROM seen_fills
		WHERE order_id IN (`+placeholders(len(ids))+`)
	`, ids...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var oid, st, fq string
		if err := rows.Scan(&oid, &st, &fq); err != nil {
			rows.Close()
			return nil, err
		}
		existing[oid] = prevState{status: st, qty: fq}
	}
	rErr := rows.Err()
	rows.Close()
	if rErr != nil {
		return nil, rErr
	}

	var dirty []SeenFillInput
	for _, f := range dedup {
		prev, ok := existing[f.OrderID]
		if !ok || prev.status != f.Status || prev.qty != f.FilledQty {
			dirty = append(dirty, f)
		}
	}
	if len(dirty) == 0 {
		return changed, nil
	}

	nowISO := time.Now().UTC().Format(time.RFC3339)
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO seen_fills (order_id, status, filled_qty, updated_at)
			VALUES (?, ?, ?, ?)
			ON CONFLICT(order_id) DO UPDATE SET
				status = excluded.status,
				filled_qty = excluded.filled_qty,
				updated_at = excluded.updated_at
			WHERE excluded.status <> seen_fills.status
			   OR excluded.filled_qty <> seen_fills.filled_qty
		`)
		if err != nil {
			return err
		}
		defer stmt.Close()
		for _, f := range dirty {
			res, err := stmt.ExecContext(ctx, f.OrderID, f.Status, f.FilledQty, nowISO)
			if err != nil {
				return err
			}
			if n, rErr := res.RowsAffected(); rErr == nil && n > 0 {
				changed[f.OrderID] = true
			}
		}
		return nil
	})
	return changed, err
}

// RecordSeenFill checks if a broker filled order is new or increased filled quantity.
func (s *Store) RecordSeenFill(ctx context.Context, orderID, status, filledQty string) (changed bool, err error) {
	res, err := s.RecordSeenFillsBatch(ctx, []SeenFillInput{{
		OrderID:   orderID,
		Status:    status,
		FilledQty: filledQty,
	}})
	if err != nil {
		return false, err
	}
	return res[strings.TrimSpace(orderID)], nil
}

func scanTradeOrder(sc rowScanner) (domain.TradeOrder, error) {
	var o domain.TradeOrder
	var qtyS, fillS, remS string
	var cashS, pS, spS, afS sql.NullString
	var editI, cancI int
	if err := sc.Scan(
		&o.OrderID, &o.BrokerOrderID, &o.Broker, &o.AccountID, &o.Account, &o.Symbol, &o.AssetType, &o.Side, &o.OrderType,
		&o.OrderMode, &o.Session, &o.Duration, &qtyS, &cashS, &fillS, &remS, &pS, &spS, &afS,
		&o.Status, &o.StatusDescription, &o.Mode, &editI, &cancI, &o.EnteredTime, &o.CloseTime,
	); err != nil {
		return domain.TradeOrder{}, err
	}
	hydrateOrderFields(&o, qtyS, cashS, fillS, remS, pS, spS, afS, editI, cancI)
	return o, nil
}

func hydrateOrderFields(o *domain.TradeOrder, qtyS string, cashS sql.NullString, fillS, remS string, pS, spS, afS sql.NullString, editI, cancI int) {
	o.Quantity = parseFastFloat4(qtyS)
	if cashS.Valid && strings.TrimSpace(cashS.String) != "" {
		v := parseFastFloat2(cashS.String)
		o.CashAmount = &v
	}
	o.FilledQuantity = parseFastFloat4(fillS)
	o.RemainingQuantity = parseFastFloat4(remS)
	if pS.Valid && strings.TrimSpace(pS.String) != "" {
		v := parseFastFloat4(pS.String)
		o.Price = &v
	}
	if spS.Valid && strings.TrimSpace(spS.String) != "" {
		v := parseFastFloat4(spS.String)
		o.StopPrice = &v
	}
	if afS.Valid && strings.TrimSpace(afS.String) != "" {
		v := parseFastFloat4(afS.String)
		o.AvgFillPrice = &v
	}
	o.StatusLabel = domain.OrderStatusLabel(o.Status)
	o.Simulated = o.Mode != "live"
	o.Editable = editI != 0
	o.Cancelable = cancI != 0
	if o.FilledTime == "" && o.Status == "FILLED" && o.CloseTime != "" {
		o.FilledTime = o.CloseTime
	}
}

func nullFloat(v *float64) sql.NullString {
	if v == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: fmt.Sprintf("%.4f", *v), Valid: true}
}

func nullMoney(v *float64) sql.NullString {
	if v == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: fmt.Sprintf("%.2f", *v), Valid: true}
}
