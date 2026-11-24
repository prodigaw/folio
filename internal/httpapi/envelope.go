package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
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
