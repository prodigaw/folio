package domain

import (
	"sync"
	"time"
)

// TradingDayInfo describes a single market trading day from dynamic calendar.
type TradingDayInfo struct {
	Date         string `json:"date"`            // YYYY-MM-DD
	DayType      string `json:"trade_date_type"` // WHOLE | MORNING | AFTERNOON
	TradeSeconds int    `json:"trade_second"`    // 23400 (6.5h) or 12600 (3.5h half-day)
}

// MarketClock computes US equity trading sessions with dynamic calendar support
// plus an algorithmic NYSE holiday fallback (no hardcoded 2027 expiry!).
type MarketClock struct {
	mu          sync.RWMutex
	etLoc       *time.Location
	dynamicDays map[string]TradingDayInfo
	calendarSrc string
	calendarUpd string
	calendarMin string
	calendarMax string
}

func NewMarketClock() *MarketClock {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		// Fallback fixed EST if tzdata missing in minimal container; Go embeds time/tzdata in cmd/folio
		loc = time.FixedZone("America/New_York", -5*3600)
	}
	return &MarketClock{
		etLoc:       loc,
		dynamicDays: map[string]TradingDayInfo{},
		calendarSrc: "builtin",
	}
}

var tzLocCache sync.Map // map[string]*time.Location

// LoadTimezoneCached returns a cached *time.Location for tzName, falling back to time.UTC.
func LoadTimezoneCached(tzName string) *time.Location {
	if tzName == "" || tzName == "UTC" {
		return time.UTC
	}
	if cached, ok := tzLocCache.Load(tzName); ok {
		return cached.(*time.Location)
	}
	loc, err := time.LoadLocation(tzName)
	if err != nil {
		return time.UTC
	}
	tzLocCache.Store(tzName, loc)
	return loc
}

func (c *MarketClock) ETLocation() *time.Location {
	if c != nil && c.etLoc != nil {
		return c.etLoc
	}
	return LoadTimezoneCached("America/New_York")
}

func (c *MarketClock) NowET() time.Time {
	return time.Now().In(c.etLoc)
}

func (c *MarketClock) InET(t time.Time) time.Time {
	return t.In(c.etLoc)
}

// SetDynamicCalendar updates the live trading calendar from Moomoo or DB cache.
func (c *MarketClock) SetDynamicCalendar(days []TradingDayInfo, source string, updatedAt string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(days) == 0 {
		return 0
	}
	next := make(map[string]TradingDayInfo, len(days))
	minD, maxD := "", ""
	for _, d := range days {
		if len(d.Date) < 10 {
			continue
		}
		key := d.Date[:10]
		d.Date = key
		next[key] = d
		if minD == "" || key < minD {
			minD = key
		}
		if maxD == "" || key > maxD {
			maxD = key
		}
	}
	if len(next) == 0 {
		return 0
	}
	c.dynamicDays = next
	c.calendarSrc = source
	c.calendarUpd = updatedAt
	c.calendarMin = minD
	c.calendarMax = maxD
	return len(next)
}

func (c *MarketClock) CalendarMeta() map[string]any {
	c.mu.RLock()
	defer c.mu.RUnlock()
	halfDays := make([]string, 0)
	for k, d := range c.dynamicDays {
		if d.DayType == "MORNING" || (d.TradeSeconds > 0 && d.TradeSeconds < 20000) {
			halfDays = append(halfDays, k)
		}
	}
	return map[string]any{
		"active":     len(c.dynamicDays) > 0,
		"source":     c.calendarSrc,
		"count":      len(c.dynamicDays),
		"start":      c.calendarMin,
		"end":        c.calendarMax,
		"updated_at": c.calendarUpd,
		"half_days":  halfDays,
	}
}

// IsTradingDay checks dynamic calendar if within its range, otherwise algorithmic NYSE holidays.
func (c *MarketClock) IsTradingDay(etDate time.Time) (trading bool, closeMinutes int) {
	d := etDate.In(c.etLoc)
	if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
		return false, 0
	}
	key := d.Format("2006-01-02")

	c.mu.RLock()
	hasDyn := len(c.dynamicDays) > 0 && key >= c.calendarMin && key <= c.calendarMax
	info, ok := c.dynamicDays[key]
	c.mu.RUnlock()

	if hasDyn {
		if !ok {
			return false, 0
		}
		if info.DayType == "MORNING" || (info.TradeSeconds > 0 && info.TradeSeconds < 20000) {
			return true, 13 * 60 // 13:00 ET half-day close
		}
		return true, 16 * 60 // 16:00 ET normal close
	}

	if IsNYSEHoliday(d.Year(), d.Month(), d.Day()) {
		return false, 0
	}
	if IsNYSEHalfDay(d.Year(), d.Month(), d.Day()) {
		return true, 13 * 60
	}
	return true, 16 * 60
}

// MarketSession returns pre | regular | post | closed | holiday.
// Properly respects half-day 13:00 close and adjusts extended post window to 17:00 on half-days.
func (c *MarketClock) MarketSession(now time.Time) string {
	et := now.In(c.etLoc)
	if et.Weekday() == time.Saturday || et.Weekday() == time.Sunday {
		return "closed"
	}
	trading, closeMin := c.IsTradingDay(et)
	if !trading {
		return "holiday"
	}
	mins := et.Hour()*60 + et.Minute()
	postEnd := 20 * 60
	if closeMin == 13*60 {
		postEnd = 17 * 60 // NYSE half-day extended hours end at 17:00 ET
	}
	switch {
	case mins >= 4*60 && mins < 9*60+30:
		return "pre"
	case mins >= 9*60+30 && mins < closeMin:
		return "regular"
	case mins >= closeMin && mins < postEnd:
		return "post"
	default:
		return "closed"
	}
}

// IsOvernightWindow returns true during US overnight trading:
// Sun-Thu 20:00-24:00 ET when tomorrow is a trading day, OR 00:00-04:00 ET on a trading day.
func (c *MarketClock) IsOvernightWindow(now time.Time) bool {
	et := now.In(c.etLoc)
	mins := et.Hour()*60 + et.Minute()
	if mins >= 0 && mins < 4*60 {
		ok, _ := c.IsTradingDay(et)
		return ok
	}
	if mins >= 20*60 {
		if et.Weekday() == time.Friday || et.Weekday() == time.Saturday {
			return false
		}
		tomorrow := et.AddDate(0, 0, 1)
		ok, _ := c.IsTradingDay(tomorrow)
		return ok
	}
	return false
}

// EffectiveSession returns pre | regular | post | overnight | closed | holiday.
func (c *MarketClock) EffectiveSession(now time.Time) string {
	s := c.MarketSession(now)
	if (s == "closed" || s == "holiday") && c.IsOvernightWindow(now) {
		return "overnight"
	}
	return s
}

// IsActiveHours returns true during pre, regular, or post market sessions.
func (c *MarketClock) IsActiveHours(now time.Time) bool {
	s := c.MarketSession(now)
	return s == "pre" || s == "regular" || s == "post"
}

// SessionLabel returns the human-readable Chinese session label.
func SessionLabel(session string) string {
	switch session {
	case "pre":
		return "盘前"
	case "regular":
		return "盘中"
	case "post":
		return "盘后"
	case "overnight":
		return "夜盘"
	case "holiday":
		return "休市（节假日）"
	default:
		return "已收盘"
	}
}

// IsNYSEHoliday computes official NYSE full-day market holidays algorithmically for ANY year.
// Eliminates the hardcoded 2025-2027 cliff in the legacy project!
func IsNYSEHoliday(year int, month time.Month, day int) bool {
	d := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
		return false
	}

	// Fixed-date observed holidays (Sat -> Fri, Sun -> Mon)
	observed := func(m time.Month, dy int) time.Time {
		dt := time.Date(year, m, dy, 0, 0, 0, 0, time.UTC)
		switch dt.Weekday() {
		case time.Saturday:
			return dt.AddDate(0, 0, -1)
		case time.Sunday:
			return dt.AddDate(0, 0, 1)
		default:
			return dt
		}
	}

	// New Year's Day (if Jan 1 falls on Saturday, NYSE Rule 7.2 observes NO holiday on Dec 31 and market remains open)
	if sameDay(d, observed(time.January, 1)) {
		return true
	}
	// MLK Day: 3rd Monday of January
	if sameDay(d, nthWeekday(year, time.January, time.Monday, 3)) {
		return true
	}
	// Presidents' Day: 3rd Monday of February
	if sameDay(d, nthWeekday(year, time.February, time.Monday, 3)) {
		return true
	}
	// Good Friday: 2 days before Easter Sunday
	if sameDay(d, easterSunday(year).AddDate(0, 0, -2)) {
		return true
	}
	// Memorial Day: Last Monday of May
	if sameDay(d, lastWeekday(year, time.May, time.Monday)) {
		return true
	}
	// Juneteenth: June 19 (observed, since 2022)
	if year >= 2022 && sameDay(d, observed(time.June, 19)) {
		return true
	}
	// Independence Day: July 4 (observed)
	if sameDay(d, observed(time.July, 4)) {
		return true
	}
	// Labor Day: 1st Monday of September
	if sameDay(d, nthWeekday(year, time.September, time.Monday, 1)) {
		return true
	}
	// Thanksgiving Day: 4th Thursday of November
	if sameDay(d, nthWeekday(year, time.November, time.Thursday, 4)) {
		return true
	}
	// Christmas Day: December 25 (observed)
	if sameDay(d, observed(time.December, 25)) {
		return true
	}
	return false
}

// IsNYSEHalfDay returns true for standard NYSE 1:00 PM early close days
// (Day before July 4th when weekday, Black Friday, Christmas Eve when weekday).
func IsNYSEHalfDay(year int, month time.Month, day int) bool {
	d := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
		return false
	}
	// Day after Thanksgiving (Black Friday)
	if sameDay(d, nthWeekday(year, time.November, time.Thursday, 4).AddDate(0, 0, 1)) {
		return true
	}
	// July 3 when July 4 is Tue-Fri
	if month == time.July && day == 3 && d.Weekday() >= time.Monday && d.Weekday() <= time.Thursday {
		return true
	}
	// Dec 24 when weekday
	if month == time.December && day == 24 && d.Weekday() >= time.Monday && d.Weekday() <= time.Friday {
		return true
	}
	return false
}

func sameDay(a, b time.Time) bool {
	return a.Year() == b.Year() && a.Month() == b.Month() && a.Day() == b.Day()
}

func nthWeekday(year int, month time.Month, wd time.Weekday, n int) time.Time {
	first := time.Date(year, month, 1, 0, 0, 0, 0, time.UTC)
	offset := (int(wd) - int(first.Weekday()) + 7) % 7
	return first.AddDate(0, 0, offset+(n-1)*7)
}

func lastWeekday(year int, month time.Month, wd time.Weekday) time.Time {
	last := time.Date(year, month+1, 0, 0, 0, 0, 0, time.UTC)
	offset := (int(last.Weekday()) - int(wd) + 7) % 7
	return last.AddDate(0, 0, -offset)
}

// Anonymous Gregorian algorithm for Easter Sunday.
func easterSunday(year int) time.Time {
	a := year % 19
	b := year / 100
	c := year % 100
	d := b / 4
	e := b % 4
	f := (b + 8) / 25
	g := (b - f + 1) / 3
	h := (19*a + b - d - g + 15) % 30
	i := c / 4
	k := c % 4
	l := (32 + 2*e + 2*i - h - k) % 7
	m := (a + 11*h + 22*l) / 451
	month := (h + l - 7*m + 114) / 31
	day := ((h + l - 7*m + 114) % 31) + 1
	return time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
}
