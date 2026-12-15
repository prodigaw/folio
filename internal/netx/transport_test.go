package netx

import (
	"crypto/tls"
	"net/http"
	"net/url"
	"testing"
)

func TestNewTransportDefaultsAndTLSClamping(t *testing.T) {
	tr := NewTransport(nil, nil)
	if !tr.ForceAttemptHTTP2 {
		t.Fatalf("expected HTTP/2 enabled")
	}
	if tr.MaxIdleConnsPerHost < 16 {
		t.Fatalf("expected MaxIdleConnsPerHost >= 16, got %d", tr.MaxIdleConnsPerHost)
	}
	if tr.TLSClientConfig == nil || tr.TLSClientConfig.MinVersion != tls.VersionTLS12 {
		t.Fatalf("expected default MinVersion TLS 1.2, got %+v", tr.TLSClientConfig)
	}

	// Weak caller TLS config must be upgraded to TLS 1.2 without mutating caller's struct.
	callerTLS := &tls.Config{MinVersion: tls.VersionTLS10, ServerName: "example.com"}
	proxyURL, _ := url.Parse("http://127.0.0.1:7890")
	tr2 := NewTransport(callerTLS, http.ProxyURL(proxyURL))

	if callerTLS.MinVersion != tls.VersionTLS10 {
		t.Fatalf("caller tls.Config must not be mutated")
	}
	if tr2.TLSClientConfig.MinVersion != tls.VersionTLS12 {
		t.Fatalf("expected MinVersion upgraded to TLS 1.2, got %d", tr2.TLSClientConfig.MinVersion)
	}
	if tr2.TLSClientConfig.ServerName != "example.com" {
		t.Fatalf("expected ServerName preserved, got %q", tr2.TLSClientConfig.ServerName)
	}
	req, _ := http.NewRequest(http.MethodGet, "https://example.com", nil)
	gotProxy, err := tr2.Proxy(req)
	if err != nil || gotProxy == nil || gotProxy.String() != proxyURL.String() {
		t.Fatalf("expected custom proxy %q, got %v (err=%v)", proxyURL, gotProxy, err)
	}
}
