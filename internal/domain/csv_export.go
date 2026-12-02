package domain

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"strings"
)

// sanitizeCSVCell prevents Excel/WPS/LibreOffice CSV formula injection across ALL text columns
// (including symbol, asset_type, and leading-whitespace/newline-prefixed formula payloads).
func sanitizeCSVCell(s string) string {
	if s == "" {
		return s
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r', '\n':
		return "'" + s
	}
	trimmed := strings.TrimLeft(s, " \t\r\n")
	if trimmed != "" {
		switch trimmed[0] {
		case '=', '+', '-', '@':
			return "'" + s
		}
	}
	return s
}

// ExportPositionsCSV renders UTF-8 BOM + CRLF 16-column CSV matching confirmed business requirements,
// including formula injection neutralization on all text fields and preserving signed cash (even negative margin).
func ExportPositionsCSV(summary PortfolioSummary) []byte {
	var buf bytes.Buffer
	// UTF-8 BOM for seamless Excel display of Chinese headers/names
	buf.Write([]byte{0xEF, 0xBB, 0xBF})

	w := csv.NewWriter(&buf)
	w.UseCRLF = true

	_ = w.Write([]string{
		"Symbol", "Description", "Asset Type", "Account", "Currency",
		"Quantity", "Average Cost", "Cost Basis", "Last Price", "Market Value",
		"Unrealized P/L", "Unrealized %", "Day Change", "Weight %",
		"Annual Dividend", "Sector",
	})

	fmtOpt := func(v *float64) string {
		if v == nil {
			return ""
		}
		return fmt.Sprintf("%.2f", *v)
	}

	for _, p := range summary.Positions {
		sector := ""
		if p.Fund != nil {
			if s, ok := p.Fund["sector"].(string); ok {
				sector = s
			}
		}
		_ = w.Write([]string{
			sanitizeCSVCell(p.Symbol),
			sanitizeCSVCell(p.Description),
			sanitizeCSVCell(p.AssetType),
			sanitizeCSVCell(p.Account),
			sanitizeCSVCell(p.Currency),
			p.QuantityText,
			fmt.Sprintf("%.4f", p.AvgCost),
			fmt.Sprintf("%.2f", p.CostBasis),
			fmtOpt(p.LastPrice),
			fmtOpt(p.MarketValue),
			fmtOpt(p.UnrealizedPL),
			fmtOpt(p.UnrealizedPct),
			fmtOpt(p.DayChange),
			fmtOpt(p.Weight),
			fmt.Sprintf("%.2f", p.AnnualDividend),
			sanitizeCSVCell(sector),
		})
	}

	// Include CASH row whenever cash != 0 (preserves negative margin debit balances too!)
	if summary.Cash != 0 {
		cashAcct := "ALL"
		if len(summary.CashDetail.ByAccount) == 1 {
			for k := range summary.CashDetail.ByAccount {
				cashAcct = k
			}
		}
		_ = w.Write([]string{
			"CASH",
			"Cash & Cash Investments",
			"CASH",
			sanitizeCSVCell(cashAcct),
			"USD",
			"1",
			fmt.Sprintf("%.2f", summary.Cash),
			fmt.Sprintf("%.2f", summary.Cash),
			fmt.Sprintf("%.2f", summary.Cash),
			fmt.Sprintf("%.2f", summary.Cash),
			"0.00",
			"0.00",
			"0.00",
			"",
			"0.00",
			"Cash",
		})
	}

	w.Flush()
	return buf.Bytes()
}

// TemplateCSV returns the standard Schwab-compatible CSV import template.
func TemplateCSV() string {
	return strings.Join([]string{
		"Symbol,Description,Quantity,Average Cost,Cost Basis,Security Type",
		"AAPL,APPLE INC,10.5,180.25,1892.63,Equity",
		"NVDA,NVIDIA CORP,3.1416,120.00,376.99,Equity",
		"VOO,VANGUARD S&P 500 ETF,2,480.10,960.20,ETF",
		"Cash & Cash Investments,Cash & Cash Investments,,,1500.00,Cash",
		"",
	}, "\r\n")
}
