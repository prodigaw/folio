package domain

import (
	"regexp"
	"sort"
	"strings"
	"time"
)

var MarketPrefixes = map[string]struct{}{
	"US": {}, "HK": {}, "SH": {}, "SZ": {}, "SG": {}, "JP": {}, "AU": {}, "CA": {},
	"UK": {}, "DE": {}, "KR": {}, "TW": {}, "IN": {}, "MY": {}, "TH": {}, "VN": {},
	"ID": {}, "PH": {}, "BR": {}, "MX": {}, "ZA": {}, "EU": {},
}

// PlainCode strips market prefix like "US.NVDA" -> "NVDA", while preserving "BRK.B".
func PlainCode(code string) string {
	s := strings.ToUpper(strings.TrimSpace(code))
	if head, tail, ok := strings.Cut(s, "."); ok {
		if _, isPrefix := MarketPrefixes[head]; isPrefix && tail != "" {
			return tail
		}
	}
	return s
}

var etfDescRegex = regexp.MustCompile(`(?i)\bETFS?\b`)

// IsETFDescription reports whether an instrument description contains a standalone ETF/ETFs token
// (avoiding false positives like "NETFLIX INC").
func IsETFDescription(desc string) bool {
	return etfDescRegex.MatchString(desc)
}

type gicsRule struct {
	Sector   string
	Patterns []*regexp.Regexp
}

// GICS 11-sector classifier with word-boundary aware patterns!
// Fixes legacy substring bug where "Electric Vehicles", "Water Sports", or "Power Tools"
// were misclassified as "Utilities"!
var gicsRules = []gicsRule{
	{
		// Evaluate Real Estate before Consumer Cyclical/Healthcare/Financial Services
		// so "REIT - Retail", "REIT - Hotel & Motel", "REIT - Healthcare Facilities",
		// and "REIT - Mortgage" all classify cleanly as Real Estate.
		Sector:   "Real Estate",
		Patterns: compilePatterns(`\breit\b`, `\breal estate`, `\bproperty\b`, `\brealty\b`),
	},
	{
		Sector: "Consumer Cyclical",
		Patterns: compilePatterns(
			`\belectric vehicle`, `\bev\b`, `\bauto\b`, `\bautos\b`, `\bautomobil`, `\bautomotiv`, `\bautomaker`,
			`\bvehicle`, `\bretail\b`, `\bapparel\b`,
			`\bhotel`, `\brestaurant`, `\btravel\b`, `\bleisure\b`, `\bfurnishing`, `\bluxury\b`,
			`\be-?commerce\b`, `\binternet retail`, `\bgambling\b`, `\bresort`, `\bfootwear\b`,
			`\btextile`, `\bhome improvement`, `\bpower tools\b`, `\bconsumer cyclical`,
			`\bconsumer discretionary`,
		),
	},
	{
		Sector: "Healthcare",
		Patterns: compilePatterns(
			`\bbiotech`, `\bmedical\b`, `\bdrug`, `\bpharma`, `\bhealth`, `\bdiagnostic`,
			`\btherapeutic`, `\bhospital`, `\blife science`,
		),
	},
	{
		Sector: "Financial Services",
		Patterns: compilePatterns(
			`\bfintech\b`, `\bfinancial`, `\bbank`, `\binsurance`, `\bcapital markets`,
			`\bcredit\b`, `\bmortgage`, `\basset management`, `\bbrokerage`, `\bexchange\b`,
			`\bsavings\b`, `\binvestment`,
		),
	},
	{
		Sector: "Industrials",
		Patterns: compilePatterns(
			`\belectrical equipment`, `\baerospace`, `\bdefense\b`, `\bindustrial`, `\bmachinery`,
			`\btransport`, `\bairline`, `\brailroad`, `\btrucking`, `\blogistics`, `\bconstruction`,
			`\bengineering`, `\bbuilding\b`, `\bairport`, `\bmarine shipping`, `\bwaste management`,
			`\bstaffing\b`, `\bpower generation equipment`,
		),
	},
	{
		Sector: "Technology",
		Patterns: compilePatterns(
			`\bsemiconductor`, `\bsoftware\b`, `\binformation technology`, `\bcomputer`,
			`\belectronic`, `\bhardware\b`, `\bcommunication equipment`, `\bscientific`,
			`\btech`, `\bdata storage`, `\bsolar\b`, `\bcloud\b`,
			`\bcybersecurity`, `\bartificial intelligence`,
		),
	},
	{
		Sector: "Utilities",
		Patterns: compilePatterns(
			`\butilit`, `\belectric utilit`, `\bwater utilit`, `\bregulated electric`,
			`\bregulated water`, `\bregulated gas`, `\bpower utilit`, `\bgas distribution`,
			`\bindependent power producer`, `\brenewable utilit`,
		),
	},
	{
		Sector: "Energy",
		Patterns: compilePatterns(
			`\boil\b`, `\bgas\b`, `\benergy\b`, `\bcoal\b`, `\brefiner`, `\bpetroleum`, `\bdrilling`,
		),
	},
	{
		Sector: "Basic Materials",
		Patterns: compilePatterns(
			`\bchemical`, `\bmetal`, `\bmining\b`, `\bsteel\b`, `\bgold\b`, `\bsilver\b`,
			`\bcopper\b`, `\blumber\b`, `\bpaper\b`, `\bagricultural input`, `\bmaterials\b`, `建材`,
		),
	},
	{
		Sector: "Consumer Defensive",
		Patterns: compilePatterns(
			`\bbeverage`, `\bfood\b`, `\btobacco`, `\bhousehold`, `\bpersonal product`,
			`\bgrocery`, `\bdiscount store`, `\bpackaged`, `\bfarm product`, `\bconfection`,
			`\bbrewer`, `\bdistiller`, `\bconsumer defensive`, `\bconsumer staples`,
		),
	},
	{
		Sector: "Communication Services",
		Patterns: compilePatterns(
			`\btelecom`, `\bmedia\b`, `\bentertainment`, `\badvertising`, `\bbroadcast`,
			`\bpublishing`, `\binteractive media`, `\binternet content`, `\bgaming\b`, `\bcommunication services`,
		),
	},
}

var GICSNames = map[string]struct{}{
	"Healthcare": {}, "Financial Services": {}, "Industrials": {}, "Technology": {},
	"Real Estate": {}, "Utilities": {}, "Energy": {}, "Basic Materials": {},
	"Consumer Cyclical": {}, "Consumer Defensive": {}, "Communication Services": {},
	"Other": {},
}

func compilePatterns(exprs ...string) []*regexp.Regexp {
	out := make([]*regexp.Regexp, 0, len(exprs))
	for _, e := range exprs {
		out = append(out, regexp.MustCompile("(?i)"+e))
	}
	return out
}

// ToGICS maps an industry or ETF sector label to one of the 11 canonical GICS sectors (or "Other").
func ToGICS(industry string) string {
	s := strings.TrimSpace(industry)
	if s == "" {
		return ""
	}
	if _, ok := GICSNames[s]; ok {
		return s
	}
	for _, rule := range gicsRules {
		for _, re := range rule.Patterns {
			if re.MatchString(s) {
				return rule.Sector
			}
		}
	}
	return "Other"
}

// ParseDate parses YYYY-MM-DD, YYYY/MM/DD, or YYYYMMDD dates safely.
func ParseDate(raw string) (time.Time, bool) {
	s := strings.ReplaceAll(strings.TrimSpace(raw), "/", "-")
	if len(s) >= 10 {
		if t, err := time.Parse("2006-01-02", s[:10]); err == nil {
			return t, true
		}
	}
	if len(s) == 8 {
		if t, err := time.Parse("20060102", s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// ComputeDividendSummary computes TTM dividends, last ex-date (strictly <= today! fixing future ex-date bug),
// next ex-date (strictly > today), and authoritative estimated_next_ps (SSOT across all pages).
func ComputeDividendSummary(records []DividendRecord, todayET time.Time) (
	history []DividendRecord,
	divPsTTM float64,
	divCount int,
	lastEx string,
	nextEx string,
	nextPs float64,
	estimatedNextPs float64,
) {
	todayStr := todayET.Format("2006-01-02")
	cutoffStr := todayET.AddDate(0, 0, -365).Format("2006-01-02")

	valid := make([]DividendRecord, 0, len(records))
	for _, r := range records {
		if r.PerShare <= 0 || len(r.ExDate) < 10 {
			continue
		}
		valid = append(valid, r)
	}
	sort.Slice(valid, func(i, j int) bool {
		return valid[i].ExDate > valid[j].ExDate
	})

	ttm := Zero
	ttmCount := 0
	var past []DividendRecord
	var future []DividendRecord
	for _, r := range valid {
		if r.ExDate > todayStr {
			future = append(future, r)
		} else {
			past = append(past, r)
			if r.ExDate > cutoffStr {
				ttm = ttm.Add(D(r.PerShare))
				ttmCount++
			}
		}
	}
	sort.Slice(future, func(i, j int) bool {
		return future[i].ExDate < future[j].ExDate
	})

	if len(valid) > 12 {
		history = valid[:12]
	} else {
		history = valid
	}
	divPsTTM = Float64(Q2(ttm), 2)
	divCount = len(past)
	if len(past) > 0 {
		lastEx = past[0].ExDate // strictly historical (fixes legacy bug putting future ex in last_ex!)
	}
	if len(future) > 0 {
		nextEx = future[0].ExDate
		nextPs = future[0].PerShare
	}
	// Authoritative next payout estimate: announced next_ps, else last payout, else TTM / ttmCount (or /4)
	switch {
	case nextPs > 0:
		estimatedNextPs = nextPs
	case len(past) > 0:
		estimatedNextPs = past[0].PerShare
	case divPsTTM > 0 && ttmCount > 0:
		estimatedNextPs = Float64(Q4(ttm.Div(D(ttmCount))), 4)
	case divPsTTM > 0:
		estimatedNextPs = Float64(Q4(ttm.Div(D(4))), 4)
	}
	return
}
