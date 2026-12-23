package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"folio/internal/domain"
	"github.com/shopspring/decimal"
)

// PositionDiff summarizes additions, updates, and removals across a position sync.
type PositionDiff struct {
	Added   []string `json:"added"`
	Updated []string `json:"updated"`
	Removed []string `json:"removed"`
	Changed bool     `json:"changed"`
}

// UpsertAccounts creates or updates broker accounts.
func (s *Store) UpsertAccounts(ctx context.Context, accounts []domain.Account) error {
	if len(accounts) == 0 {
		return nil
	}
	now := time.Now().UTC().Format(time.RFC3339)
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		return upsertAccountsTx(ctx, tx, accounts, now)
	})
}

func upsertAccountsTx(ctx context.Context, tx *sql.Tx, accounts []domain.Account, now string) error {
	if len(accounts) == 0 {
		return nil
	}
	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO accounts (id, broker, account_number_masked, display_name, currency, is_active, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			broker = CASE WHEN excluded.broker <> '' THEN excluded.broker ELSE accounts.broker END,
			account_number_masked = excluded.account_number_masked,
			display_name = CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE accounts.display_name END,
			currency = excluded.currency,
			is_active = excluded.is_active,
			updated_at = excluded.updated_at
		WHERE accounts.broker <> (CASE WHEN excluded.broker <> '' THEN excluded.broker ELSE accounts.broker END)
		   OR accounts.account_number_masked <> excluded.account_number_masked
		   OR accounts.display_name <> (CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE accounts.display_name END)
		   OR accounts.currency <> excluded.currency
		   OR accounts.is_active <> excluded.is_active
	`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, a := range accounts {
		active := 0
		if a.IsActive {
			active = 1
		}
		broker := strings.ToLower(strings.TrimSpace(a.Broker))
		if broker == "" {
			broker = "schwab"
		}
		cur := a.Currency
		if cur == "" {
			cur = "USD"
		}
		if _, err := stmt.ExecContext(ctx, a.ID, broker, a.AccountNumberMasked, a.DisplayName, cur, active, now, now); err != nil {
			return err
		}
		// Remove obsolete legacy placeholder account (acct:...) once a real broker account ID owns the same masked number
		if !strings.HasPrefix(a.ID, "acct:") && a.AccountNumberMasked != "" {
			_, _ = tx.ExecContext(ctx, `
				DELETE FROM accounts
				WHERE id LIKE 'acct:%'
				  AND account_number_masked = ?
				  AND NOT EXISTS (SELECT 1 FROM account_positions WHERE account_id = accounts.id)
				  AND NOT EXISTS (SELECT 1 FROM cash_balances WHERE account_id = accounts.id)
			`, a.AccountNumberMasked)
		}
	}
	return nil
}

// SyncBrokerPortfolio atomically reconciles a broker's accounts, cash balances, margin snapshots,
// and positions inside a single serialized SQLite transaction, skipping redundant WAL row writes
// when zero-change polls occur.
func (s *Store) SyncBrokerPortfolio(
	ctx context.Context,
	brokerFilter string,
	accounts []domain.Account,
	cash []domain.CashBalance,
	cashSource string,
	margins []domain.MarginSnapshot,
	positions []domain.AccountPosition,
) (PositionDiff, error) {
	b := strings.ToLower(strings.TrimSpace(brokerFilter))
	if b == "" {
		return PositionDiff{}, fmt.Errorf("brokerFilter is required")
	}
	for i := range cash {
		if strings.TrimSpace(cash[i].Broker) == "" {
			cash[i].Broker = b
		}
	}
	for i := range positions {
		if strings.TrimSpace(positions[i].Broker) == "" {
			positions[i].Broker = b
		}
	}
	nowTime := time.Now().UTC()
	nowISO := nowTime.Format(time.RFC3339)
	var diff PositionDiff
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		if err := upsertAccountsTx(ctx, tx, accounts, nowISO); err != nil {
			return fmt.Errorf("upsert accounts: %w", err)
		}
		if err := saveCashBalancesTx(ctx, tx, b, cash, cashSource, nowTime); err != nil {
			return fmt.Errorf("save cash balances: %w", err)
		}
		if err := upsertMarginSnapshotsTx(ctx, tx, b, margins, nowISO); err != nil {
			return fmt.Errorf("upsert margin snapshots: %w", err)
		}
		var err error
		diff, err = replacePositionsTx(ctx, tx, b, positions, nowTime)
		return err
	})
	return diff, err
}

func (s *Store) ListAccounts(ctx context.Context) ([]domain.Account, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, broker, account_number_masked, display_name, currency, is_active, updated_at
		FROM accounts ORDER BY broker ASC, account_number_masked ASC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]domain.Account, 0)
	for rows.Next() {
		var a domain.Account
		var active int
		var upd string
		if err := rows.Scan(&a.ID, &a.Broker, &a.AccountNumberMasked, &a.DisplayName, &a.Currency, &active, &upd); err != nil {
			return nil, err
		}
		a.IsActive = active != 0
		a.UpdatedAt, _ = time.Parse(time.RFC3339, upd)
		out = append(out, a)
	}
	return out, rows.Err()
}

// ReplacePositions atomically reconciles normalized per-(account_id, symbol) positions across ALL brokers.
func (s *Store) ReplacePositions(ctx context.Context, incoming []domain.AccountPosition) (PositionDiff, error) {
	return s.replacePositionsInternal(ctx, "", incoming)
}

// ReplaceBrokerPositions atomically reconciles positions belonging ONLY to brokerFilter,
// leaving positions owned by other brokers untouched!
func (s *Store) ReplaceBrokerPositions(ctx context.Context, brokerFilter string, incoming []domain.AccountPosition) (PositionDiff, error) {
	b := strings.ToLower(strings.TrimSpace(brokerFilter))
	if b == "" {
		return PositionDiff{}, fmt.Errorf("brokerFilter is required")
	}
	for i := range incoming {
		if strings.TrimSpace(incoming[i].Broker) == "" {
			incoming[i].Broker = b
		}
	}
	return s.replacePositionsInternal(ctx, b, incoming)
}

func (s *Store) replacePositionsInternal(ctx context.Context, brokerFilter string, incoming []domain.AccountPosition) (PositionDiff, error) {
	nowTime := time.Now().UTC()
	var diff PositionDiff
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		var txErr error
		diff, txErr = replacePositionsTx(ctx, tx, brokerFilter, incoming, nowTime)
		return txErr
	})
	return diff, err
}

func replacePositionsTx(ctx context.Context, tx *sql.Tx, brokerFilter string, incoming []domain.AccountPosition, nowTime time.Time) (PositionDiff, error) {
	now := nowTime.Format(time.RFC3339)
	verifyRefreshCutoff := nowTime.Add(-5 * time.Minute).Format(time.RFC3339)
	diff := PositionDiff{
		Added:   []string{},
		Updated: []string{},
		Removed: []string{},
	}

	type posKey struct {
		acct string
		sym  string
	}
	type existingRow struct {
		assetType  string
		desc       string
		qty        string
		avgCost    string
		currency   string
		source     string
		changedAt  string
		verifiedAt string
	}

	type acctMeta struct {
		label  string
		broker string
	}
	acctSeen := map[string]acctMeta{}
	for _, p := range incoming {
		lbl := p.AccountLabel
		if lbl == "" {
			lbl = p.AccountID
		}
		brk := strings.ToLower(strings.TrimSpace(p.Broker))
		if brk == "" {
			if brokerFilter != "" {
				brk = brokerFilter
			} else {
				brk = "schwab"
			}
		}
		acctSeen[p.AccountID] = acctMeta{label: lbl, broker: brk}
	}
	acctStmt, err := tx.PrepareContext(ctx, `
		INSERT INTO accounts (id, broker, account_number_masked, display_name, currency, is_active, created_at, updated_at)
		VALUES (?, ?, ?, ?, 'USD', 1, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			broker = CASE WHEN excluded.broker <> '' THEN excluded.broker ELSE accounts.broker END,
			account_number_masked = excluded.account_number_masked,
			updated_at = excluded.updated_at
		WHERE accounts.broker <> (CASE WHEN excluded.broker <> '' THEN excluded.broker ELSE accounts.broker END)
		   OR accounts.account_number_masked <> excluded.account_number_masked
	`)
	if err != nil {
		return diff, err
	}
	defer acctStmt.Close()
	for acctID, meta := range acctSeen {
		if _, err := acctStmt.ExecContext(ctx, acctID, meta.broker, meta.label, meta.label, now, now); err != nil {
			return diff, err
		}
	}

	// Load current rows (scoped to brokerFilter if specified!)
	existing := map[posKey]existingRow{}
	var rows *sql.Rows
	if brokerFilter != "" {
		rows, err = tx.QueryContext(ctx, `
			SELECT p.account_id, p.symbol, p.asset_type, p.description, p.quantity, p.avg_cost, p.currency, p.source, p.position_changed_at, p.last_verified_at
			FROM account_positions p
			JOIN accounts a ON a.id = p.account_id
			WHERE LOWER(a.broker) = ?
		`, brokerFilter)
	} else {
		rows, err = tx.QueryContext(ctx, `
			SELECT account_id, symbol, asset_type, description, quantity, avg_cost, currency, source, position_changed_at, last_verified_at
			FROM account_positions
		`)
	}
	if err != nil {
		return diff, err
	}
	for rows.Next() {
		var k posKey
		var r existingRow
		if err := rows.Scan(&k.acct, &k.sym, &r.assetType, &r.desc, &r.qty, &r.avgCost, &r.currency, &r.source, &r.changedAt, &r.verifiedAt); err != nil {
			rows.Close()
			return diff, err
		}
		existing[k] = r
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return diff, err
	}
	rows.Close()

	// Deduplicate incoming by (account_id, symbol) summing qty/weighted cost if duplicates appear
	merged := map[posKey]domain.AccountPosition{}
	for _, p := range incoming {
		if p.Quantity.LessThanOrEqual(domain.Zero) {
			continue
		}
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		if sym == "" {
			continue
		}
		p.Symbol = sym
		if p.Currency == "" {
			p.Currency = "USD"
		}
		if p.AssetType == "" {
			p.AssetType = "EQUITY"
		}
		k := posKey{acct: p.AccountID, sym: sym}
		if prev, ok := merged[k]; ok {
			totQ := prev.Quantity.Add(p.Quantity)
			totC := prev.Quantity.Mul(prev.AvgCost).Add(p.Quantity.Mul(p.AvgCost))
			prev.Quantity = domain.Q4(totQ)
			if totQ.GreaterThan(domain.Zero) {
				prev.AvgCost = domain.Q4(totC.Div(totQ))
			}
			merged[k] = prev
		} else {
			p.Quantity = domain.Q4(p.Quantity)
			p.AvgCost = domain.Q4(p.AvgCost)
			merged[k] = p
		}
	}

	addedSyms := map[string]struct{}{}
	updatedSyms := map[string]struct{}{}
	removedSyms := map[string]struct{}{}

	// Prepare upsert statements once per sync transaction.
	posStmt, err := tx.PrepareContext(ctx, `
		INSERT INTO account_positions
			(account_id, symbol, asset_type, description, quantity, avg_cost, currency, source, position_changed_at, last_verified_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id, symbol) DO UPDATE SET
			asset_type = excluded.asset_type,
			description = excluded.description,
			quantity = excluded.quantity,
			avg_cost = excluded.avg_cost,
			currency = excluded.currency,
			source = excluded.source,
			position_changed_at = excluded.position_changed_at,
			last_verified_at = excluded.last_verified_at
	`)
	if err != nil {
		return diff, err
	}
	defer posStmt.Close()

	instStmt, err := tx.PrepareContext(ctx, `
		INSERT INTO instruments (symbol, asset_type, name, currency, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(symbol) DO UPDATE SET
			asset_type = excluded.asset_type,
			name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE instruments.name END,
			currency = excluded.currency,
			updated_at = excluded.updated_at
	`)
	if err != nil {
		return diff, err
	}
	defer instStmt.Close()

	// Upsert incoming positions
	for k, p := range merged {
		qtyStr := p.Quantity.StringFixed(4)
		costStr := p.AvgCost.StringFixed(4)
		prev, exists := existing[k]

		changedAt := now
		same := false
		if exists {
			same = prev.assetType == p.AssetType &&
				prev.desc == p.Description &&
				prev.qty == qtyStr &&
				prev.avgCost == costStr &&
				prev.currency == p.Currency
			if same {
				changedAt = prev.changedAt
			} else {
				updatedSyms[k.sym] = struct{}{}
			}
		} else {
			addedSyms[k.sym] = struct{}{}
		}

		// Skip redundant SQLite WAL row rewrites on unchanged 30s polls while keeping
		// last_verified_at refreshed at least every 5 minutes.
		if !same || prev.verifiedAt == "" || prev.verifiedAt < verifyRefreshCutoff {
			if _, err := posStmt.ExecContext(ctx, k.acct, k.sym, p.AssetType, p.Description, qtyStr, costStr, p.Currency, p.Source, changedAt, now); err != nil {
				return diff, err
			}
		}

		// Skip redundant instruments upsert when the existing row is completely unchanged.
		if !same {
			if _, err := instStmt.ExecContext(ctx, k.sym, p.AssetType, p.Description, p.Currency, now); err != nil {
				return diff, err
			}
		}
	}

	// Delete removed positions within scope
	for k := range existing {
		if _, stillHere := merged[k]; !stillHere {
			if _, err := tx.ExecContext(ctx, `DELETE FROM account_positions WHERE account_id = ? AND symbol = ?`, k.acct, k.sym); err != nil {
				return diff, err
			}
			removedSyms[k.sym] = struct{}{}
		}
	}

	// Clean up empty legacy placeholder accounts superseded by real broker account IDs
	_, _ = tx.ExecContext(ctx, `
		DELETE FROM accounts
		WHERE id LIKE 'acct:%'
		  AND NOT EXISTS (SELECT 1 FROM account_positions WHERE account_id = accounts.id)
		  AND NOT EXISTS (SELECT 1 FROM cash_balances WHERE account_id = accounts.id)
		  AND EXISTS (
			SELECT 1 FROM accounts real_a
			WHERE real_a.id NOT LIKE 'acct:%'
			  AND real_a.account_number_masked = accounts.account_number_masked
		  )
	`)

	for s := range addedSyms {
		diff.Added = append(diff.Added, s)
	}
	for s := range updatedSyms {
		diff.Updated = append(diff.Updated, s)
	}
	for s := range removedSyms {
		diff.Removed = append(diff.Removed, s)
	}
	sort.Strings(diff.Added)
	sort.Strings(diff.Updated)
	sort.Strings(diff.Removed)
	diff.Changed = len(diff.Added) > 0 || len(diff.Updated) > 0 || len(diff.Removed) > 0
	return diff, nil
}

// GetAccountPositions returns all physical per-account positions joined with account labels & broker IDs.
func (s *Store) GetAccountPositions(ctx context.Context) ([]domain.AccountPosition, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT p.account_id, COALESCE(NULLIF(a.broker, ''), 'schwab'),
		       COALESCE(a.account_number_masked, p.account_id),
		       p.symbol, p.asset_type, p.description, p.quantity, p.avg_cost,
		       p.currency, p.source, p.position_changed_at, p.last_verified_at
		FROM account_positions p
		LEFT JOIN accounts a ON a.id = p.account_id
		ORDER BY p.symbol ASC, p.account_id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]domain.AccountPosition, 0)
	for rows.Next() {
		var p domain.AccountPosition
		var qtyStr, costStr, chgStr, verStr string
		if err := rows.Scan(
			&p.AccountID, &p.Broker, &p.AccountLabel, &p.Symbol, &p.AssetType, &p.Description,
			&qtyStr, &costStr, &p.Currency, &p.Source, &chgStr, &verStr,
		); err != nil {
			return nil, err
		}
		p.Quantity = domain.D(qtyStr)
		p.AvgCost = domain.D(costStr)
		p.PositionChangedAt, _ = time.Parse(time.RFC3339, chgStr)
		p.LastVerifiedAt, _ = time.Parse(time.RFC3339, verStr)
		out = append(out, p)
	}
	return out, rows.Err()
}

// SaveCashBalances replaces all cash balances and records a deduplicated cash_ledger entry.
func (s *Store) SaveCashBalances(ctx context.Context, balances []domain.CashBalance, source string) error {
	return s.saveCashBalancesInternal(ctx, "", balances, source)
}

// SaveBrokerCashBalances replaces cash balances ONLY for brokerFilter while keeping other brokers' cash intact.
func (s *Store) SaveBrokerCashBalances(ctx context.Context, brokerFilter string, balances []domain.CashBalance, source string) error {
	b := strings.ToLower(strings.TrimSpace(brokerFilter))
	if b == "" {
		return fmt.Errorf("brokerFilter is required")
	}
	for i := range balances {
		if strings.TrimSpace(balances[i].Broker) == "" {
			balances[i].Broker = b
		}
	}
	return s.saveCashBalancesInternal(ctx, b, balances, source)
}

func (s *Store) saveCashBalancesInternal(ctx context.Context, brokerFilter string, balances []domain.CashBalance, source string) error {
	now := time.Now().UTC()
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		return saveCashBalancesTx(ctx, tx, brokerFilter, balances, source, now)
	})
}

func saveCashBalancesTx(ctx context.Context, tx *sql.Tx, brokerFilter string, balances []domain.CashBalance, source string, now time.Time) error {
	nowISO := now.Format(time.RFC3339)

	type cashKey struct {
		acct string
		cur  string
	}
	type cashRow struct {
		amount  string
		bp      string
		liq     string
		source  string
		isStale int
	}

	existing := map[cashKey]cashRow{}
	var existRows *sql.Rows
	var err error
	if brokerFilter != "" {
		existRows, err = tx.QueryContext(ctx, `
			SELECT c.account_id, c.currency, c.amount, c.buying_power, c.liquidation_value, c.source, c.is_stale
			FROM cash_balances c
			JOIN accounts a ON a.id = c.account_id
			WHERE LOWER(a.broker) = ?
		`, brokerFilter)
	} else {
		existRows, err = tx.QueryContext(ctx, `
			SELECT account_id, currency, amount, buying_power, liquidation_value, source, is_stale
			FROM cash_balances
		`)
	}
	if err != nil {
		return err
	}
	for existRows.Next() {
		var k cashKey
		var r cashRow
		if err := existRows.Scan(&k.acct, &k.cur, &r.amount, &r.bp, &r.liq, &r.source, &r.isStale); err != nil {
			existRows.Close()
			return err
		}
		existing[k] = r
	}
	if err := existRows.Err(); err != nil {
		existRows.Close()
		return err
	}
	existRows.Close()

	type desiredCash struct {
		b      domain.CashBalance
		cur    string
		brk    string
		lbl    string
		amtStr string
		bpStr  string
		liqStr string
	}
	desired := make(map[cashKey]desiredCash, len(balances))
	for _, b := range balances {
		lbl := b.AccountLabel
		if lbl == "" {
			lbl = b.AccountID
		}
		cur := b.Currency
		if cur == "" {
			cur = "USD"
		}
		brk := strings.ToLower(strings.TrimSpace(b.Broker))
		if brk == "" {
			if brokerFilter != "" {
				brk = brokerFilter
			} else {
				brk = "schwab"
			}
		}
		desired[cashKey{acct: b.AccountID, cur: cur}] = desiredCash{
			b:      b,
			cur:    cur,
			brk:    brk,
			lbl:    lbl,
			amtStr: domain.Q2(b.Amount).StringFixed(2),
			bpStr:  domain.Q2(b.BuyingPower).StringFixed(2),
			liqStr: domain.Q2(b.LiquidationValue).StringFixed(2),
		}
	}

	changed := len(desired) != len(existing)
	if !changed {
		for k, d := range desired {
			ex, ok := existing[k]
			if !ok || ex.amount != d.amtStr || ex.bp != d.bpStr || ex.liq != d.liqStr || ex.source != source || ex.isStale != 0 {
				changed = true
				break
			}
		}
	}
	if !changed {
		return nil
	}

	cashAcctStmt, err := tx.PrepareContext(ctx, `
		INSERT INTO accounts (id, broker, account_number_masked, display_name, currency, is_active, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 1, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			broker = CASE WHEN excluded.broker <> '' THEN excluded.broker ELSE accounts.broker END,
			updated_at = excluded.updated_at
		WHERE accounts.broker <> (CASE WHEN excluded.broker <> '' THEN excluded.broker ELSE accounts.broker END)
	`)
	if err != nil {
		return err
	}
	defer cashAcctStmt.Close()

	cashBalStmt, err := tx.PrepareContext(ctx, `
		INSERT INTO cash_balances (account_id, currency, amount, buying_power, liquidation_value, source, is_stale, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, 0, ?)
		ON CONFLICT(account_id, currency) DO UPDATE SET
			amount = excluded.amount,
			buying_power = excluded.buying_power,
			liquidation_value = excluded.liquidation_value,
			source = excluded.source,
			is_stale = 0,
			updated_at = excluded.updated_at
	`)
	if err != nil {
		return err
	}
	defer cashBalStmt.Close()

	for k, d := range desired {
		if _, err := cashAcctStmt.ExecContext(ctx, d.b.AccountID, d.brk, d.lbl, d.lbl, d.cur, nowISO, nowISO); err != nil {
			return err
		}
		ex, ok := existing[k]
		if !ok || ex.amount != d.amtStr || ex.bp != d.bpStr || ex.liq != d.liqStr || ex.source != source || ex.isStale != 0 {
			if _, err := cashBalStmt.ExecContext(ctx, d.b.AccountID, d.cur, d.amtStr, d.bpStr, d.liqStr, source, nowISO); err != nil {
				return err
			}
		}
	}
	for k := range existing {
		if _, stillHere := desired[k]; !stillHere {
			if _, err := tx.ExecContext(ctx, `DELETE FROM cash_balances WHERE account_id = ? AND currency = ?`, k.acct, k.cur); err != nil {
				return err
			}
		}
	}

	// Compute aggregate across ALL persisted USD cash_balances for deduplicated cash_ledger
	total := domain.Zero
	byAcct := map[string]string{}
	rows, err := tx.QueryContext(ctx, `
		SELECT c.account_id, COALESCE(a.account_number_masked, c.account_id), c.amount
		FROM cash_balances c
		LEFT JOIN accounts a ON a.id = c.account_id
		WHERE UPPER(COALESCE(c.currency, 'USD')) IN ('USD', '')
	`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var aid, lbl, amtS string
		if err := rows.Scan(&aid, &lbl, &amtS); err != nil {
			rows.Close()
			return err
		}
		amt := domain.D(amtS)
		total = total.Add(amt)
		prev := domain.D(byAcct[lbl])
		byAcct[lbl] = domain.Q2(prev.Add(amt)).StringFixed(2)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	byAcctBytes, _ := json.Marshal(byAcct)
	totalStr := domain.Q2(total).StringFixed(2)

	var lastTotal, lastByAcct string
	err = tx.QueryRowContext(ctx, `SELECT total_amount, by_account_json FROM cash_ledger ORDER BY id DESC LIMIT 1`).
		Scan(&lastTotal, &lastByAcct)
	if err == sql.ErrNoRows || lastTotal != totalStr || lastByAcct != string(byAcctBytes) {
		delta := domain.Zero
		if err == nil {
			delta = domain.Q2(total.Sub(domain.D(lastTotal)))
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO cash_ledger (ts, total_amount, by_account_json, net_flow, flow_type, source)
			VALUES (?, ?, ?, ?, 'snapshot', ?)
		`, now.Unix(), totalStr, string(byAcctBytes), delta.StringFixed(2), source); err != nil {
			return err
		}
	}
	return nil
}

// MarkBrokerCashStale marks cash balances stale only for a specific broker.
func (s *Store) MarkBrokerCashStale(ctx context.Context, broker string) error {
	b := strings.ToLower(strings.TrimSpace(broker))
	if b == "" {
		return nil
	}
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE cash_balances SET is_stale = 1
			WHERE account_id IN (SELECT id FROM accounts WHERE LOWER(broker) = ?)
		`, b)
		return err
	})
}

// GetCashSummary returns the aggregated USD cash balance summary across accounts.
func (s *Store) GetCashSummary(ctx context.Context) (domain.CashSummary, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT c.account_id, COALESCE(a.account_number_masked, c.account_id),
		       c.amount, c.source, c.is_stale, c.updated_at
		FROM cash_balances c
		LEFT JOIN accounts a ON a.id = c.account_id
		WHERE UPPER(COALESCE(c.currency, 'USD')) IN ('USD', '')
		ORDER BY a.account_number_masked ASC
	`)
	if err != nil {
		return domain.CashSummary{ByAccount: map[string]float64{}}, err
	}
	defer rows.Close()

	total := decimal.Zero
	byAcct := map[string]float64{}
	source := ""
	asOf := ""
	stale := false

	for rows.Next() {
		var acctID, lbl, amtStr, src, upd string
		var st int
		if err := rows.Scan(&acctID, &lbl, &amtStr, &src, &st, &upd); err != nil {
			return domain.CashSummary{ByAccount: map[string]float64{}}, err
		}
		amt := domain.D(amtStr)
		total = total.Add(amt)
		byAcct[lbl] = domain.Float64(domain.Q2(domain.D(byAcct[lbl]).Add(amt)), 2)
		if src != "" {
			source = src
		}
		if upd > asOf {
			asOf = upd
		}
		if st != 0 {
			stale = true
		}
	}
	return domain.CashSummary{
		Total:     domain.Float64(domain.Q2(total), 2),
		ByAccount: byAcct,
		Source:    source,
		AsOf:      asOf,
		Stale:     stale,
	}, rows.Err()
}

// ListCashBalances returns full per-account cash and buying power rows.
func (s *Store) ListCashBalances(ctx context.Context) ([]domain.CashBalance, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT c.account_id, COALESCE(NULLIF(a.broker, ''), 'schwab'),
		       COALESCE(a.account_number_masked, c.account_id),
		       c.currency, c.amount, c.buying_power, c.liquidation_value,
		       c.source, c.is_stale, c.updated_at
		FROM cash_balances c
		LEFT JOIN accounts a ON a.id = c.account_id
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]domain.CashBalance, 0)
	for rows.Next() {
		var b domain.CashBalance
		var amtS, bpS, liqS string
		var st int
		if err := rows.Scan(&b.AccountID, &b.Broker, &b.AccountLabel, &b.Currency, &amtS, &bpS, &liqS, &b.Source, &st, &b.UpdatedAt); err != nil {
			return nil, err
		}
		b.Amount = domain.D(amtS)
		b.BuyingPower = domain.D(bpS)
		b.LiquidationValue = domain.D(liqS)
		b.IsStale = st != 0
		out = append(out, b)
	}
	return out, rows.Err()
}

// GetPositionCount returns distinct symbol count.
func (s *Store) GetPositionCount(ctx context.Context) int {
	var n int
	_ = s.reader.QueryRowContext(ctx, `SELECT COUNT(DISTINCT symbol) FROM account_positions`).Scan(&n)
	return n
}
