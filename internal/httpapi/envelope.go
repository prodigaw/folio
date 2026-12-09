package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

type APIErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

type Envelope struct {
	OK    bool          `json:"ok"`
	Data  any           `json:"data,omitempty"`
	Error *APIErrorBody `json:"error,omitempty"`
}

func WriteOK(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(Envelope{
		OK:   true,
		Data: data,
	})
}

func etagMatches(ifNoneMatch, etag string) bool {
	if strings.TrimSpace(ifNoneMatch) == "" || etag == "" {
		return false
	}
	normTarget := strings.TrimPrefix(strings.TrimSpace(etag), "W/")
	for _, part := range strings.Split(ifNoneMatch, ",") {
		p := strings.TrimSpace(part)
		if p == "*" {
			return true
		}
		if strings.TrimPrefix(p, "W/") == normTarget {
			return true
		}
	}
	return false
}

// WriteOKCacheable emits a JSON envelope with a private, identity-scoped weak ETag so browsers
// revalidate via If-None-Match and receive 0-byte 304 Not Modified when data is unchanged,
// while strictly preventing shared CDN/proxy caching (`Cache-Control: private, no-cache`).
func WriteOKCacheable(w http.ResponseWriter, r *http.Request, scope string, data any) {
	raw, err := json.Marshal(Envelope{
		OK:   true,
		Data: data,
	})
	if err != nil {
		WriteOK(w, http.StatusOK, data)
		return
	}
	h := sha256.New()
	_, _ = h.Write([]byte(scope))
	_, _ = h.Write([]byte{':'})
	_, _ = h.Write(raw)
	etag := `W/"` + hex.EncodeToString(h.Sum(nil)[:12]) + `"`

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Add("Vary", "Cookie")
	w.Header().Add("Vary", "Authorization")
	w.Header().Set("ETag", etag)

	if r != nil && etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func WriteError(w http.ResponseWriter, status int, code, message string, details ...any) {
	var det any
	if len(details) > 0 {
		det = details[0]
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(Envelope{
		OK: false,
		Error: &APIErrorBody{
			Code:    code,
			Message: message,
			Details: det,
		},
	})
}

// DecodeJSON strictly bounds request body size and returns readable validation errors.
func DecodeJSON(r *http.Request, maxBytes int64, dst any) error {
	if maxBytes <= 0 {
		maxBytes = 64 * 1024
	}
	defer r.Body.Close()
	limited := io.LimitReader(r.Body, maxBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return ErrBodyTooLarge
		}
		return errors.New("无法读取请求体")
	}
	if int64(len(raw)) > maxBytes {
		return ErrBodyTooLarge
	}
	if len(raw) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return errors.New("JSON 请求格式无效")
	}
	return nil
}

var ErrBodyTooLarge = errors.New("请求体超过大小限制")

// WriteDecodeJSONError maps DecodeJSON failures to 413 Payload Too Large or 400 Bad Request uniformly.
func WriteDecodeJSONError(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrBodyTooLarge) {
		WriteError(w, http.StatusRequestEntityTooLarge, "payload_too_large", err.Error())
		return
	}
	WriteError(w, http.StatusBadRequest, "bad_request", err.Error())
}
