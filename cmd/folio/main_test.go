package main

import (
	"flag"
	"reflect"
	"testing"
)

func TestReorderCLIFlags(t *testing.T) {
	// 1. Positional arg before value flags (matches printUsage / README examples)
	got := reorderCLIFlags([]string{"positions.csv", "--config", "prod.yaml"}, nil)
	want := []string{"--config", "prod.yaml", "positions.csv"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("reorderCLIFlags positional-first = %v, want %v", got, want)
	}

	fs := flag.NewFlagSet("import-csv", flag.ContinueOnError)
	cfg := fs.String("config", "", "")
	if err := fs.Parse(got); err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if *cfg != "prod.yaml" || fs.Arg(0) != "positions.csv" {
		t.Fatalf("parsed cfg=%q arg0=%q", *cfg, fs.Arg(0))
	}

	// 2. Boolean flags must NOT consume following positional arguments
	gotBool := reorderCLIFlags([]string{"--mock", "extra", "--port=9090", "--config", "c.yaml"}, map[string]bool{"mock": true})
	wantBool := []string{"--mock", "--port=9090", "--config", "c.yaml", "extra"}
	if !reflect.DeepEqual(gotBool, wantBool) {
		t.Fatalf("reorderCLIFlags bool = %v, want %v", gotBool, wantBool)
	}

	// 3. Double-dash stops flag reordering
	gotDash := reorderCLIFlags([]string{"file.db", "--tokens", "t.json", "--", "--not-a-flag"}, nil)
	wantDash := []string{"--tokens", "t.json", "file.db", "--not-a-flag"}
	if !reflect.DeepEqual(gotDash, wantDash) {
		t.Fatalf("reorderCLIFlags -- = %v, want %v", gotDash, wantDash)
	}
}

func TestVerifyManualCallbackState(t *testing.T) {
	const expected = "deadbeef12345678"

	// Valid callback URL with matching state passes
	if err := verifyManualCallbackState("https://127.0.0.1:8443/callback?code=abc&state="+expected, expected); err != nil {
		t.Fatalf("expected valid callback URL to pass, got %v", err)
	}

	// Callback URL with mismatched state fails
	if err := verifyManualCallbackState("https://127.0.0.1:8443/callback?code=abc&state=wrongstate", expected); err == nil {
		t.Fatalf("expected mismatched state to fail")
	}

	// Callback URL missing state fails (prevents stripped-state CSRF bypass)
	if err := verifyManualCallbackState("https://127.0.0.1:8443/callback?code=abc", expected); err == nil {
		t.Fatalf("expected callback URL without state to fail")
	}

	// Query-string-only callback missing state fails
	if err := verifyManualCallbackState("code=abc", expected); err == nil {
		t.Fatalf("expected query-only callback without state to fail")
	}

	// Bare raw authorization code (non-URL) is still allowed for manual code paste
	if err := verifyManualCallbackState("C0.b2F1dGgyLmNkYy5zY2h3YWIuY29t.rawcode", expected); err != nil {
		t.Fatalf("expected bare raw code to pass, got %v", err)
	}
}

func TestParseAnyUnix(t *testing.T) {
	if got := parseAnyUnix(float64(1700000000)); got != 1700000000 {
		t.Fatalf("float64 unix = %d", got)
	}
	if got := parseAnyUnix(int64(1700000001)); got != 1700000001 {
		t.Fatalf("int64 unix = %d", got)
	}
	if got := parseAnyUnix("2026-06-17T15:00:00Z"); got <= 0 {
		t.Fatalf("RFC3339 unix = %d", got)
	}
	if got := parseAnyUnix("  "); got != 0 {
		t.Fatalf("blank string unix = %d, want 0", got)
	}
}
