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

// SaveTradeOrder atomically persists an order into the authoritative trade_orders ledger
// alongside an immutable audit event.
func (s *Store) SaveTradeOrder(ctx context.Context, o domain.TradeOrder, idempotencyKey, requestHash, auditEvent string, auditPayload map[string]any) error {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		return upsertTradeOrderTx(ctx, tx, o, idempotencyKey, requestHash, auditEvent, auditPayload, nowISO)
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
	nowISO := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		if err := upsertTradeOrderTx(ctx, tx, prev, "", "", "replaced", prevAuditPayload, nowISO); err != nil {
			return err
		}
		return upsertTradeOrderTx(ctx, tx, next, idempotencyKey, requestHash, nextAuditEvent, nextAuditPayload, nowISO)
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

// RecordSeenFill checks if a broker filled order is new or increased filled quantity.
func (s *Store) RecordSeenFill(ctx context.Context, orderID, status, filledQty string) (changed bool, err error) {
	nowISO := time.Now().UTC().Format(time.RFC3339)
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		var prevStatus, prevQty string
		qErr := tx.QueryRowContext(ctx, `SELECT status, filled_qty FROM seen_fills WHERE order_id = ?`, orderID).
			Scan(&prevStatus, &prevQty)
		if qErr == sql.ErrNoRows || prevStatus != status || prevQty != filledQty {
			changed = true
			_, err := tx.ExecContext(ctx, `
				INSERT INTO seen_fills (order_id, status, filled_qty, updated_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(order_id) DO UPDATE SET
					status = excluded.status,
					filled_qty = excluded.filled_qty,
					updated_at = excluded.updated_at
			`, orderID, status, filledQty, nowISO)
			if err != nil {
				return err
			}
			_, _ = tx.ExecContext(ctx, `
				DELETE FROM seen_fills WHERE order_id NOT IN (
					SELECT order_id FROM seen_fills ORDER BY updated_at DESC LIMIT 2000
				)
			`)
		}
		return nil
	})
	return changed, err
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
	o.Quantity = domain.Float64(domain.D(qtyS), 4)
	if c := parseNullDec(cashS); c != nil {
		o.CashAmount = domain.Float64Ptr(c, 2)
	}
	o.FilledQuantity = domain.Float64(domain.D(fillS), 4)
	o.RemainingQuantity = domain.Float64(domain.D(remS), 4)
	if p := parseNullDec(pS); p != nil {
		o.Price = domain.Float64Ptr(p, 4)
	}
	if sp := parseNullDec(spS); sp != nil {
		o.StopPrice = domain.Float64Ptr(sp, 4)
	}
	if af := parseNullDec(afS); af != nil {
		o.AvgFillPrice = domain.Float64Ptr(af, 4)
	}
	o.StatusLabel = domain.OrderStatusLabel(o.Status)
	o.Simulated = o.Mode != "live"
	o.Editable = editI != 0
	o.Cancelable = cancI != 0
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
