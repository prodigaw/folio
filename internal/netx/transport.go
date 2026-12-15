package netx

import (
	"crypto/tls"
	"net"
	"net/http"
	"net/url"
	"time"
)

// NewTransport builds a pooled, HTTP/2-capable http.Transport cloned from http.DefaultTransport
// with explicit dial, TLS handshake, expect-continue, and idle-connection timeouts.
// Unlike bare &http.Transport{TLSClientConfig: ...} literals, this keeps HTTP/2 enabled and
// avoids Go's 2-connection-per-host idle pool bottleneck under concurrent upstream fan-out.
func NewTransport(tlsCfg *tls.Config, proxyFunc func(*http.Request) (*url.URL, error)) *http.Transport {
	var tr *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok && base != nil {
		tr = base.Clone()
	} else {
		tr = &http.Transport{}
	}
	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	tr.DialContext = dialer.DialContext
	tr.ForceAttemptHTTP2 = true
	tr.MaxIdleConns = 100
	tr.MaxIdleConnsPerHost = 16
	tr.IdleConnTimeout = 90 * time.Second
	tr.TLSHandshakeTimeout = 10 * time.Second
	tr.ExpectContinueTimeout = 1 * time.Second

	if proxyFunc != nil {
		tr.Proxy = proxyFunc
	} else {
		tr.Proxy = http.ProxyFromEnvironment
	}

	if tlsCfg != nil {
		cloned := tlsCfg.Clone()
		if cloned.MinVersion < tls.VersionTLS12 {
			cloned.MinVersion = tls.VersionTLS12
		}
		tr.TLSClientConfig = cloned
	} else {
		tr.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	}
	return tr
}
