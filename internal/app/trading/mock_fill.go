package trading

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"strings"
	"time"

	"folio/internal/domain"
	"folio/internal/storage/sqlite"
	"github.com/shopspring/decimal"
)

func (s *Service) commitMockFilledOrder(
	ctx context.Context,
	prevToReplace *domain.TradeOrder,
	order domain.TradeOrder,
	idem, fp string,
	estNotional float64,
	replaceOrderID string,
	acct domain.TradeAccount,
	spec domain.OrderSpec,
	fillShares, fillPrice float64,
) error {
	s.mockLedgerMu.Lock()
	defer s.mockLedgerMu.Unlock()
	return s.store.WithTx(ctx, func(tx *sql.Tx) error {
		if prevToReplace != nil {
			if err := sqlite.ReplaceTradeOrderTx(ctx, tx, *prevToReplace, map[string]any{"by": idem, "new_order_id": order.OrderID}, order, idem, fp, "submitted_mock", map[string]any{"notional": estNotional, "broker": acct.Broker, "replace": replaceOrderID}); err != nil {
				return err
			}
		} else {
			if err := sqlite.SaveTradeOrderTx(ctx, tx, order, idem, fp, "submitted_mock", map[string]any{"notional": estNotional, "broker": acct.Broker}); err != nil {
				return err
			}
		}
		return applyMockFillInTx(ctx, tx, acct, spec, fillShares, fillPrice, order.OrderID)
	})
}

func applyMockFillInTx(ctx context.Context, tx *sql.Tx, acct domain.TradeAccount, spec domain.OrderSpec, fillShares, fillPrice float64, orderID string) error {
	qtyD := decimal.NewFromFloat(fillShares)
	pxD := decimal.NewFromFloat(fillPrice)
	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339)
	sym := strings.ToUpper(strings.TrimSpace(spec.Symbol))
	net := -math.Round(fillShares*fillPrice*100) / 100
	if spec.Side == "SELL" {
		net = math.Round(fillShares*fillPrice*100) / 100
	}
	cashDelta := qtyD.Mul(pxD)
	if spec.Side == "BUY" {
		cashDelta = cashDelta.Neg()
	}

	// 1. Update ONLY the target (account_id, symbol) position row atomically
	var curQtyS, curAvgS string
	err := tx.QueryRowContext(ctx, `
		SELECT quantity, avg_cost FROM account_positions
		WHERE account_id = ? AND symbol = ?
	`, acct.AccountID, sym).Scan(&curQtyS, &curAvgS)
	if err != nil && err != sql.ErrNoRows {
		return fmt.Errorf("query mock position: %w", err)
	}
	if err == sql.ErrNoRows {
		if spec.Side == "BUY" {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO account_positions
					(account_id, symbol, asset_type, description, quantity, avg_cost, currency, source, position_changed_at, last_verified_at)
				VALUES (?, ?, 'EQUITY', ?, ?, ?, 'USD', 'mock', ?, ?)
			`, acct.AccountID, sym, sym, domain.Q4(qtyD).String(), domain.Q4(pxD).String(), nowISO, nowISO); err != nil {
				return fmt.Errorf("insert mock position: %w", err)
			}
		}
	} else {
		curQty := domain.D(curQtyS)
		curAvg := domain.D(curAvgS)
		if spec.Side == "BUY" {
			newQ := curQty.Add(qtyD)
			newCost := curQty.Mul(curAvg).Add(qtyD.Mul(pxD)).Div(newQ)
			if _, err := tx.ExecContext(ctx, `
				UPDATE account_positions
				SET quantity = ?, avg_cost = ?, position_changed_at = ?, last_verified_at = ?
				WHERE account_id = ? AND symbol = ?
			`, domain.Q4(newQ).String(), domain.Q4(newCost).String(), nowISO, nowISO, acct.AccountID, sym); err != nil {
				return fmt.Errorf("update mock buy position: %w", err)
			}
		} else {
			rem := domain.Q4(curQty.Sub(qtyD))
			if rem.GreaterThan(domain.Zero) {
				if _, err := tx.ExecContext(ctx, `
					UPDATE account_positions
					SET quantity = ?, position_changed_at = ?, last_verified_at = ?
					WHERE account_id = ? AND symbol = ?
				`, rem.String(), nowISO, nowISO, acct.AccountID, sym); err != nil {
					return fmt.Errorf("update mock sell position: %w", err)
				}
			} else {
				if _, err := tx.ExecContext(ctx, `
					DELETE FROM account_positions WHERE account_id = ? AND symbol = ?
				`, acct.AccountID, sym); err != nil {
					return fmt.Errorf("delete closed mock position: %w", err)
				}
			}
		}
	}

	// 2. Upsert matching fill into broker_transactions
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO broker_transactions
			(tx_id, broker, account_id, account_label, tx_type, sub_type, symbol, asset_type, side,
			 quantity, price, net_amount, fees, currency, order_id, trade_date, settlement_date,
			 tx_time, description, raw_json, synced_at)
		VALUES (?, ?, ?, ?, 'TRADE', ?, ?, 'EQUITY', ?, ?, ?, ?, '0.00', 'USD', ?, ?, ?, ?, ?, '{}', ?)
		ON CONFLICT(tx_id) DO UPDATE SET
			quantity = excluded.quantity,
			price = excluded.price,
			net_amount = excluded.net_amount,
			synced_at = excluded.synced_at
	`,
		"mocktx-"+orderID,
		strings.ToLower(strings.TrimSpace(acct.Broker)),
		acct.AccountID,
		acct.Account,
		spec.OrderMode,
		sym,
		strings.ToUpper(strings.TrimSpace(spec.Side)),
		fmt.Sprintf("%.4f", math.Round(fillShares*10000)/10000),
		fmt.Sprintf("%.4f", math.Round(fillPrice*10000)/10000),
		fmt.Sprintf("%.2f", net),
		orderID,
		now.Format("2006-01-02"),
		now.Format("2006-01-02"),
		nowISO,
		fmt.Sprintf("模拟成交：%s %.4g %s @ $%.2f", spec.Side, fillShares, sym, fillPrice),
		nowISO,
	); err != nil {
		return fmt.Errorf("upsert mock broker transaction: %w", err)
	}

	// 3. Adjust target account cash balance atomically
	var curAmtS, curBPS string
	err = tx.QueryRowContext(ctx, `
		SELECT amount, buying_power FROM cash_balances
		WHERE account_id = ? AND UPPER(COALESCE(currency, 'USD')) IN ('USD', '')
		LIMIT 1
	`, acct.AccountID).Scan(&curAmtS, &curBPS)
	if err != nil && err != sql.ErrNoRows {
		return fmt.Errorf("query mock cash balance: %w", err)
	}
	if err == nil {
		newAmt := domain.Q2(domain.D(curAmtS).Add(cashDelta))
		newBP := domain.Q2(domain.D(curBPS).Add(cashDelta))
		if _, err := tx.ExecContext(ctx, `
			UPDATE cash_balances
			SET amount = ?, buying_power = ?, updated_at = ?
			WHERE account_id = ? AND UPPER(COALESCE(currency, 'USD')) IN ('USD', '')
		`, newAmt.StringFixed(2), newBP.StringFixed(2), nowISO, acct.AccountID); err != nil {
			return fmt.Errorf("update mock cash balance: %w", err)
		}
	}
	return nil
}
