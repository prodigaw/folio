package ibkr

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// callMCPTool invokes one IBKR Remote MCP tool with automatic 401 refresh-and-retry.
func (c *Client) callMCPTool(ctx context.Context, name string, args map[string]any) (json.RawMessage, error) {
	if !c.Enabled() {
		return nil, fmt.Errorf("IBKR 适配器未启用")
	}
	if args == nil {
		args = map[string]any{}
	}

	for attempt := 0; attempt < 2; attempt++ {
		token, err := c.EnsureMCPAccess(ctx)
		if err != nil {
			return nil, err
		}
		status, raw, err := c.doMCPRequest(ctx, token, map[string]any{
			"jsonrpc": "2.0",
			"id":      time.Now().UnixNano(),
			"method":  "tools/call",
			"params": map[string]any{
				"name":      name,
				"arguments": args,
			},
		})
		if err != nil {
			return nil, err
		}
		if status == http.StatusUnauthorized && attempt == 0 {
			if _, rErr := c.RefreshMCP(ctx, token); rErr != nil {
				return nil, rErr
			}
			continue
		}
		if status >= 400 {
			return nil, &APIError{Status: status, Message: fmt.Sprintf("IBKR MCP %s HTTP %d: %s", name, status, trimBody(raw, 240))}
		}
		return extractMCPToolResult(raw, name)
	}
	return nil, fmt.Errorf("IBKR MCP %s 鉴权重试失败", name)
}

func (c *Client) doMCPRequest(ctx context.Context, accessToken string, rpcBody map[string]any) (int, []byte, error) {
	b, err := json.Marshal(rpcBody)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.mcpURL(), bytes.NewReader(b))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")

	resp, err := c.secureHTTPClient().Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("IBKR MCP 请求失败: %w", err)
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if readErr != nil {
		return 0, nil, fmt.Errorf("IBKR MCP 读取响应失败: %w", readErr)
	}
	return resp.StatusCode, raw, nil
}

func extractMCPToolResult(raw []byte, toolName string) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("IBKR MCP %s 返回空响应", toolName)
	}
	// Handle SSE framing ("data: {...}") if returned by Streamable HTTP
	if !bytes.HasPrefix(trimmed, []byte("{")) {
		var lastData []byte
		for _, line := range bytes.Split(trimmed, []byte("\n")) {
			line = bytes.TrimSpace(line)
			if bytes.HasPrefix(line, []byte("data:")) {
				part := bytes.TrimSpace(bytes.TrimPrefix(line, []byte("data:")))
				if len(part) > 0 {
					lastData = part
				}
			}
		}
		if len(lastData) > 0 {
			trimmed = lastData
		}
	}

	var env struct {
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
		Result struct {
			IsError           bool            `json:"isError"`
			StructuredContent json.RawMessage `json:"structuredContent"`
			Content           []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(trimmed, &env); err != nil {
		return nil, fmt.Errorf("IBKR MCP %s 响应解析失败: %w", toolName, err)
	}
	if env.Error != nil {
		st := http.StatusBadGateway
		if env.Error.Code <= -32400 && env.Error.Code >= -32699 {
			st = http.StatusBadRequest
		}
		return nil, &APIError{Status: st, Message: fmt.Sprintf("IBKR MCP %s 错误(%d): %s", toolName, env.Error.Code, env.Error.Message)}
	}
	if env.Result.IsError {
		msg := "工具返回错误"
		if len(env.Result.Content) > 0 && env.Result.Content[0].Text != "" {
			msg = strings.TrimSpace(env.Result.Content[0].Text)
			var inner struct {
				Message string `json:"message"`
			}
			if json.Unmarshal([]byte(msg), &inner) == nil && strings.TrimSpace(inner.Message) != "" {
				msg = strings.TrimSpace(inner.Message)
			}
		}
		return nil, &APIError{Status: http.StatusBadRequest, Message: fmt.Sprintf("IBKR MCP %s: %s", toolName, msg)}
	}
	if len(env.Result.StructuredContent) > 0 && string(env.Result.StructuredContent) != "null" {
		return env.Result.StructuredContent, nil
	}
	if len(env.Result.Content) > 0 && strings.TrimSpace(env.Result.Content[0].Text) != "" {
		return json.RawMessage(strings.TrimSpace(env.Result.Content[0].Text)), nil
	}
	return json.RawMessage("{}"), nil
}
