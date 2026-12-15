package security

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var blockedCIDRs []*net.IPNet

func init() {
	cidrs := []string{
		"0.0.0.0/8",       // RFC 1122 "This" network
		"10.0.0.0/8",      // RFC 1918 Private-Use
		"100.64.0.0/10",   // RFC 6598 Shared Address Space (CGNAT)
		"127.0.0.0/8",     // RFC 1122 Loopback
		"169.254.0.0/16",  // RFC 3927 Link-Local & Cloud IMDS (169.254.169.254)
		"172.16.0.0/12",   // RFC 1918 Private-Use
		"192.0.0.0/24",    // RFC 6890 IETF Protocol Assignments
		"192.0.2.0/24",    // TEST-NET-1
		"192.168.0.0/16",  // RFC 1918 Private-Use
		"198.18.0.0/15",   // RFC 2544 Benchmarking
		"198.51.100.0/24", // TEST-NET-2
		"192.88.99.0/24",  // 6to4 Relay Anycast
		"203.0.113.0/24",  // TEST-NET-3
		"224.0.0.0/4",     // Multicast
		"240.0.0.0/4",     // Reserved / Broadcast
		"::/96",           // IPv4-compatible IPv6
		"::/128",          // Unspecified
		"::1/128",         // Loopback
		// Note: Do NOT add "::ffff:0:0/96" here — Go's net.ParseCIDR normalizes it to 0.0.0.0/0,
		// which would block every IPv4 address! IPv4-mapped IPv6 addresses are unwrapped via ip.To4()
		// in IsBlockedSSRFIP and checked against all IPv4 rules.
		"64:ff9b::/96",   // NAT64
		"64:ff9b:1::/48", // NAT64 local-use
		"100::/64",       // Discard-Only
		"2001::/32",      // Teredo
		"2001:db8::/32",  // Documentation
		"2002::/16",      // 6to4
		"fc00::/7",       // Unique Local Address
		"fe80::/10",      // Link-Local
		"fec0::/10",      // Deprecated Site-Local
		"ff00::/8",       // Multicast
	}
	for _, raw := range cidrs {
		if _, cidr, err := net.ParseCIDR(raw); err == nil {
			blockedCIDRs = append(blockedCIDRs, cidr)
		}
	}
}

// IsBlockedSSRFIP returns true if ip is loopback, private, link-local, metadata, multicast, or unspecified.
func IsBlockedSSRFIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		ip = ip4
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() || ip.IsUnspecified() || ip.IsInterfaceLocalMulticast() {
		return true
	}
	for _, cidr := range blockedCIDRs {
		if cidr.Contains(ip) {
			return true
		}
	}
	return false
}

// ValidateSafeExternalURL validates an outbound webhook URL against SSRF vectors.
// Disallows non-http(s) schemes, embedded credentials, localhost/internal hostnames, and private/metadata IPs.
func ValidateSafeExternalURL(raw string) (*url.URL, error) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 2048 || strings.ContainsAny(s, "\r\n\t ") {
		return nil, fmt.Errorf("Webhook 地址格式无效或长度超限")
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, fmt.Errorf("Webhook 地址必须是有效的 http(s):// URL")
	}
	if u.User != nil {
		return nil, fmt.Errorf("Webhook 地址不允许包含嵌入凭据")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "" || strings.Contains(host, "%") {
		return nil, fmt.Errorf("Webhook 主机名不能为空或包含区域标识符")
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") ||
		strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") ||
		strings.HasSuffix(host, ".arpa") || host == "metadata.google.internal" {
		return nil, fmt.Errorf("出于 SSRF 安全防护，禁止向本机或内网域名发送 Webhook")
	}
	if ip := net.ParseIP(host); ip != nil {
		if IsBlockedSSRFIP(ip) {
			return nil, fmt.Errorf("出于 SSRF 安全防护，禁止向内网、环回或云元数据 IP 发送 Webhook")
		}
	}
	return u, nil
}

// NewSSRFProtectedHTTPClient builds an HTTP client that re-validates resolved IPs at dial time
// (blocking DNS rebinding to private/loopback/IMDS addresses) and refuses HTTP redirects.
func NewSSRFProtectedHTTPClient(timeout time.Duration) *http.Client {
	if timeout <= 0 {
		timeout = 8 * time.Second
	}
	dialer := &net.Dialer{
		Timeout:   5 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	resolver := net.DefaultResolver
	transport := &http.Transport{
		Proxy:             nil, // Never route untrusted user webhooks through internal proxies
		ForceAttemptHTTP2: true,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
		},
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   8 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		ResponseHeaderTimeout: timeout,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, fmt.Errorf("invalid target address: %w", err)
			}
			ips, err := resolver.LookupIPAddr(ctx, host)
			if err != nil || len(ips) == 0 {
				return nil, fmt.Errorf("resolve webhook host failed")
			}
			var v4IPs, v6IPs []net.IP
			for _, ipAddr := range ips {
				if IsBlockedSSRFIP(ipAddr.IP) {
					return nil, fmt.Errorf("blocked private/internal destination IP")
				}
				if ip4 := ipAddr.IP.To4(); ip4 != nil {
					v4IPs = append(v4IPs, ip4)
				} else {
					v6IPs = append(v6IPs, ipAddr.IP)
				}
			}
			ordered := append(v4IPs, v6IPs...)
			if len(ordered) == 0 {
				return nil, fmt.Errorf("no routable public IP for webhook host")
			}
			var lastErr error
			for _, ip := range ordered {
				conn, dErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if dErr == nil {
					return conn, nil
				}
				lastErr = dErr
			}
			return nil, lastErr
		},
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// SanitizePublicURL returns a clean http(s) URL suitable for frontend links, or "" if unsafe/invalid.
func SanitizePublicURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 2048 || strings.ContainsAny(s, "\r\n\t") {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && scheme != "http" {
		return ""
	}
	if u.User != nil {
		return ""
	}
	return u.String()
}

// SanitizeWebsiteURL normalizes company homepage URLs (accepting bare hostnames like www.nvidia.com)
// while strictly rejecting javascript:/data:/vbscript: and other non-http(s) schemes.
func SanitizeWebsiteURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 2048 || strings.ContainsAny(s, "\r\n\t ") {
		return ""
	}
	lower := strings.ToLower(s)
	if !strings.Contains(s, "://") && !strings.Contains(lower, ":") {
		s = "https://" + s
	}
	return SanitizePublicURL(s)
}
