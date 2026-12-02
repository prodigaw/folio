package moomoo

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/config"
)

func makeTestKeyPair(t *testing.T) (ed25519.PublicKey, string) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519: %v", err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal pkcs8: %v", err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	p := filepath.Join(t.TempDir(), "moomoo_test.pem")
	if err := os.WriteFile(p, pemBytes, 0o600); err != nil {
		t.Fatalf("write pem: %v", err)
	}
	return pub, p
}

func TestToMoomooAndToSchwabMapping(t *testing.T) {
	overrides := map[string]string{
		"BRK-B": "US.BRK.B",
		"SPX":   "US..SPX",
	}
	if got := ToMoomoo("BRK-B", "US", overrides); got != "US.BRK.B" {
		t.Fatalf("expected override US.BRK.B, got %q", got)
	}
	if got := ToMoomoo("BF/B", "US", nil); got != "US.BF.B" {
		t.Fatalf("expected share class normalization US.BF.B, got %q", got)
	}
	if got := ToMoomoo("HK.00700", "US", nil); got != "HK.00700" {
		t.Fatalf("expected prefixed HK.00700 preserved, got %q", got)
	}
	if got := ToSchwab("US..SPX", overrides); got != "SPX" {
		t.Fatalf("expected reverse override SPX, got %q", got)
	}
	if got := ToSchwab("US.AAPL", nil); got != "AAPL" {
		t.Fatalf("expected plain AAPL, got %q", got)
	}
}

func TestRestClientEd25519SignatureAndRetry(t *testing.T) {
	pub, pemPath := makeTestKeyPair(t)
	var attempts atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		rawBody, _ := io.ReadAll(r.Body)

		// Verify Ed25519 signature on every request
		ts := r.Header.Get("X-Timestamp")
		sigB64 := r.Header.Get("Authorization")
		if r.Header.Get("X-Api-Key") != "app-key-123" || ts == "" || r.Header.Get("X-Nonce") == "" {
			t.Errorf("missing required auth headers")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		sig, err := base64.StdEncoding.DecodeString(sigB64)
		if err != nil {
			t.Errorf("invalid base64 signature: %v", err)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		bodyHash := ""
		if len(rawBody) > 0 {
			sum := sha256.Sum256(rawBody)
			bodyHash = hex.EncodeToString(sum[:])
		}
		signingStr := strings.Join([]string{ts, r.Method, r.URL.Path, r.URL.RawQuery, bodyHash}, "\n")
		if !ed25519.Verify(pub, []byte(signingStr), sig) {
			t.Errorf("ed25519 signature verification failed for %q", signingStr)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}

		// 1st attempt: simulate HTTP 439 rate limit -> should retry
		if n == 1 {
			http.Error(w, "rate limited", 439)
			return
		}
		// 2nd attempt: simulate ret_code -11 transient error -> should retry
		w.Header().Set("Content-Type", "application/json")
		if n == 2 {
			_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": -11, "ret_msg": "busy"})
			return
		}
		// 3rd attempt: succeed
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ret_code": 0,
			"data": map[string]any{
				"snapshot_list": []map[string]any{
					{
						"code":             "US.NVDA",
						"name":             "NVIDIA",
						"sc_name":          "英伟达",
						"last_price":       142.55,
						"prev_close_price": 140.00,
						"volume":           45000000,
					},
				},
			},
		})
	}))
	defer srv.Close()

	cfg := config.Default()
	cfg.Moomoo.Enabled = true
	cfg.Moomoo.BaseURL = srv.URL
	cfg.Moomoo.AppKeyID = "app-key-123"
	cfg.Moomoo.AppKeyPEM = pemPath
	cli := NewRestClient(config.NewManager(cfg, false))
	cli.SetTimings(time.Millisecond, 0)

	if !cli.Enabled() {
		t.Fatal("expected RestClient.Enabled() to be true")
	}

	quotes, err := cli.Snapshot(context.Background(), []string{"US.NVDA"})
	if err != nil {
		t.Fatalf("Snapshot failed after retries: %v", err)
	}
	if attempts.Load() != 3 {
		t.Fatalf("expected 3 attempts (439 -> ret=-11 -> ok), got %d", attempts.Load())
	}
	q, ok := quotes["US.NVDA"]
	if !ok || q.LastPrice == nil || q.LastPrice.InexactFloat64() != 142.55 || q.CNName != "英伟达" {
		t.Fatalf("unexpected parsed quote: %+v", q)
	}

	// Verify GET with query params also signs cleanly
	_, err = cli.RequestJSON(context.Background(), http.MethodGet, "/api/v1.0/quote/ping", url.Values{"k": {"v"}}, nil)
	if err != nil {
		t.Fatalf("signed GET with query failed: %v", err)
	}
}

func TestRestClientRejectsRemoteHTTPBaseURL(t *testing.T) {
	_, pemPath := makeTestKeyPair(t)
	cfg := config.Default()
	cfg.Moomoo.Enabled = true
	cfg.Moomoo.BaseURL = "http://webapi.moomoo.com"
	cfg.Moomoo.AppKeyID = "app-key-123"
	cfg.Moomoo.AppKeyPEM = pemPath
	cli := NewRestClient(config.NewManager(cfg, false))

	_, err := cli.RequestJSON(context.Background(), http.MethodGet, "/api/v1.0/test", nil, nil)
	if err == nil || !strings.Contains(err.Error(), "https://") {
		t.Fatalf("expected non-loopback http base_url to be rejected, got err=%v", err)
	}
}
