package insights

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"sort"
	"strings"
	"time"

	"folio/internal/app/demo"
	"folio/internal/domain"
)

// Movers returns BOTH active session leaderboard AND `by_session` (pre/regular/post/overnight)
// so switching tabs in MoversPanel works authentically across all 4 sessions!
func (s *Service) Movers(ctx context.Context, summary domain.PortfolioSummary, force bool, isDemo bool) map[string]any {
	rawSession := s.clock.EffectiveSession(time.Now())
	session := rawSession
	if session == "closed" || session == "holiday" {
		session = "post"
	}

	// Always compute live portfolio per-session movers from held quotes!
	bySession := buildPortfolioBySessionMovers(summary)

	if isDemo || s.cfgMgr.IsMock() {
		return s.mockMovers(summary, rawSession, session, bySession)
	}

	moversCacheKey := fmt.Sprintf("movers:%s:%s", s.clock.NowET().Format("2006-01-02"), session)
	if !force {
		if raw, _, expired, ok := s.store.LoadInsightCache(ctx, moversCacheKey); ok && !expired {
			var cached map[string]any
			if json.Unmarshal(raw, &cached) == nil {
				cached["by_session"] = bySession
				return cached
			}
		}
	}

	if s.moomooCli == nil || !s.moomooCli.Enabled() || session == "regular" {
		note := "盘中请直接查看持仓涨跌榜"
		if session != "regular" {
			note = "未启用 moomoo REST 通道，仅展示本地持仓分时段涨跌"
		}
		return map[string]any{
			"session":    session,
			"label":      domain.SessionLabel(session),
			"board":      []any{},
			"top":        []any{},
			"by_session": bySession,
			"checked":    0,
			"note":       note,
			"updated_at": time.Now().UTC().Format(time.RFC3339),
			"errors":     []string{},
		}
	}

	rankEndpoints := map[string][2]string{
		"pre":       {"/api/v1.0/quote/rank/us-pre-market", "pre_market_change_ratio"},
		"post":      {"/api/v1.0/quote/rank/us-after-hours", "after_hours_change_ratio"},
		"overnight": {"/api/v1.0/quote/rank/us-overnight", "overnight_change_ratio"},
	}
	ep := rankEndpoints[session]
	wanted := map[string]bool{}
	for _, p := range summary.Positions {
		wanted[p.Symbol] = true
	}

	sfKey := moversCacheKey
	if force {
		sfKey += ":force"
	}
	ch := s.moversSF.DoChan(sfKey, func() (any, error) {
		if !force {
			if raw, _, expired, ok := s.store.LoadInsightCache(ctx, moversCacheKey); ok && !expired {
				var cached map[string]any
				if json.Unmarshal(raw, &cached) == nil {
					return cached, nil
				}
			}
		}
		parentCtx := s.bgCtx
		if parentCtx == nil {
			parentCtx = context.WithoutCancel(ctx)
		}
		callCtx, cancel := context.WithTimeout(parentCtx, 15*time.Second)
		defer cancel()

		board := make([]map[string]any, 0)
		top := make([]map[string]any, 0)
		scanned := 0
		succeeded := 0
		errs := []string{}

		pairs := [][2]string{{"gain", "DESCENDING"}, {"loss", "ASCENDING"}}
		for idx, pair := range pairs {
			if callCtx.Err() != nil {
				break
			}
			side, dir := pair[0], pair[1]
			data, err := s.moomooCli.GetData(callCtx, ep[0], url.Values{"sort_dir": {dir}, "page_size": {"100"}})
			if err != nil {
				errs = append(errs, err.Error())
				continue
			}
			succeeded++
			rows, _ := data["items"].([]any)
			for i, r := range rows {
				m, ok := r.(map[string]any)
				if !ok {
					continue
				}
				scanned++
				sym := domain.PlainCode(fmt.Sprint(m["code"]))
				pct := domain.Float64(domain.D(m[ep[1]]), 2)
				if i == 0 {
					top = append(top, map[string]any{"symbol": sym, "pct": pct, "side": side})
				}
				if wanted[sym] {
					priceKey := strings.Replace(ep[1], "_change_ratio", "_price", 1)
					board = append(board, map[string]any{
						"symbol": sym,
						"side":   side,
						"rank":   i + 1,
						"pct":    pct,
						"price":  domain.Float64(domain.D(m[priceKey]), 2),
					})
				}
			}
			if idx < len(pairs)-1 {
				select {
				case <-callCtx.Done():
				case <-time.After(550 * time.Millisecond):
				}
				if callCtx.Err() != nil {
					break
				}
			}
		}

		sort.Slice(board, func(i, j int) bool {
			return math.Abs(board[i]["pct"].(float64)) > math.Abs(board[j]["pct"].(float64))
		})
		payload := map[string]any{
			"session":    session,
			"label":      domain.SessionLabel(session),
			"board":      board,
			"top":        top,
			"checked":    scanned,
			"updated_at": time.Now().UTC().Format(time.RFC3339),
			"errors":     errs,
		}
		if callCtx.Err() == nil && succeeded > 0 {
			_ = s.store.SaveInsightCache(callCtx, moversCacheKey, payload, moversTTL)
		}
		return payload, nil
	})
	select {
	case res := <-ch:
		if cached, ok := res.Val.(map[string]any); ok {
			out := make(map[string]any, len(cached)+1)
			for k, v := range cached {
				out[k] = v
			}
			out["by_session"] = bySession
			return out
		}
	case <-ctx.Done():
	}
	return map[string]any{
		"session":    session,
		"label":      domain.SessionLabel(session),
		"board":      []any{},
		"top":        []any{},
		"by_session": bySession,
		"checked":    0,
		"updated_at": time.Now().UTC().Format(time.RFC3339),
		"errors":     []string{},
	}
}

func buildPortfolioBySessionMovers(summary domain.PortfolioSummary) map[string][]map[string]any {
	out := map[string][]map[string]any{
		"regular":   {},
		"pre":       {},
		"post":      {},
		"overnight": {},
	}
	for _, p := range summary.Positions {
		price := 0.0
		if p.LastPrice != nil {
			price = *p.LastPrice
		}
		if p.DayChangePct != nil {
			out["regular"] = append(out["regular"], map[string]any{
				"symbol": p.Symbol, "name": p.Description, "pct": *p.DayChangePct, "price": price,
			})
		}
		for sess, key := range map[string]string{"pre": "pre_chg", "post": "post_chg", "overnight": "night_chg"} {
			if v, ok := p.Fund[key]; ok {
				pct := domain.Float64(domain.D(v), 2)
				out[sess] = append(out[sess], map[string]any{
					"symbol": p.Symbol, "name": p.Description, "pct": pct, "price": price,
				})
			}
		}
	}
	for k := range out {
		list := out[k]
		sort.Slice(list, func(i, j int) bool {
			return math.Abs(list[i]["pct"].(float64)) > math.Abs(list[j]["pct"].(float64))
		})
		if len(list) > 12 {
			list = list[:12]
		}
		out[k] = list
	}
	return out
}

func (s *Service) mockMovers(summary domain.PortfolioSummary, rawSession, activeSession string, bySession map[string][]map[string]any) map[string]any {
	posBySym := map[string]domain.AggregatedPosition{}
	for _, p := range summary.Positions {
		posBySym[strings.ToUpper(p.Symbol)] = p
	}
	board := []map[string]any{}
	sorted := append([]domain.AggregatedPosition(nil), summary.Positions...)
	sort.Slice(sorted, func(i, j int) bool {
		a, b := 0.0, 0.0
		if sorted[i].DayChangePct != nil {
			a = math.Abs(*sorted[i].DayChangePct)
		}
		if sorted[j].DayChangePct != nil {
			b = math.Abs(*sorted[j].DayChangePct)
		}
		return a > b
	})
	for idx, p := range sorted {
		if idx >= 2 {
			break
		}
		pct := 0.0
		if p.DayChangePct != nil {
			pct = *p.DayChangePct
		}
		px := 0.0
		if p.LastPrice != nil {
			px = *p.LastPrice
		}
		side := "gain"
		if pct < 0 {
			side = "loss"
		}
		board = append(board, map[string]any{"symbol": p.Symbol, "side": side, "rank": idx + 1, "pct": pct, "price": px})
	}
	label := domain.SessionLabel(rawSession)
	if rawSession == "closed" || rawSession == "holiday" {
		label = domain.SessionLabel(rawSession) + "（最近交易日快照）"
	}
	tzName := "Asia/Shanghai"
	if !s.cfgMgr.IsMock() {
		tzName = s.cfgMgr.Current().App.DisplayTimezone
	}
	return map[string]any{
		"session":    activeSession,
		"label":      label,
		"board":      board,
		"top":        board,
		"by_session": bySession,
		"spx_movers": demoSPXMovers(posBySym, tzName),
		"checked":    len(demo.DemoUniverse),
		"updated_at": time.Now().UTC().Format(time.RFC3339),
		"errors":     []string{},
	}
}
