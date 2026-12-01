package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/dop251/goja"

	"github.com/fullsend-ai/orgpulse/internal/netguard"
)

type pullDataResult struct {
	context map[string]any
	logs    []LogEntry
	err     error
}

func (e *WorkflowExecutor) startPullData(ctx context.Context, script string, input map[string]any) <-chan pullDataResult {
	if strings.TrimSpace(script) == "" {
		return nil
	}
	ch := make(chan pullDataResult, 1)
	go func() {
		data, logs, err := e.runPullDataScript(ctx, script, input)
		ch <- pullDataResult{context: data, logs: logs, err: err}
	}()
	return ch
}

func (e *WorkflowExecutor) runPullDataScript(ctx context.Context, script string, input map[string]any) (map[string]any, []LogEntry, error) {
	ctx, cancel := context.WithTimeout(ctx, jsTimeout)
	defer cancel()

	vm := goja.New()
	var logs []LogEntry
	console := vm.NewObject()
	makeLogger := func(level string) func(goja.FunctionCall) goja.Value {
		return func(call goja.FunctionCall) goja.Value {
			parts := make([]string, len(call.Arguments))
			for i, arg := range call.Arguments {
				parts[i] = arg.String()
			}
			logs = append(logs, LogEntry{Level: level, Message: strings.Join(parts, " ")})
			return goja.Undefined()
		}
	}
	for _, level := range []string{"log", "info", "warn", "error", "debug"} {
		if err := console.Set(level, makeLogger(level)); err != nil {
			return nil, logs, fmt.Errorf("set %s logger: %w", level, err)
		}
	}
	if err := vm.Set("console", console); err != nil {
		return nil, logs, fmt.Errorf("set console: %w", err)
	}

	data := map[string]any{}
	if err := vm.Set("input", input); err != nil {
		return nil, logs, fmt.Errorf("set input: %w", err)
	}
	if err := vm.Set("context", data); err != nil {
		return nil, logs, fmt.Errorf("set context: %w", err)
	}
	if err := vm.Set("tokens", e.tokenAPI(vm, ctx)); err != nil {
		return nil, logs, fmt.Errorf("set tokens: %w", err)
	}
	if err := vm.Set("rest", e.restAPI(vm, ctx)); err != nil {
		return nil, logs, fmt.Errorf("set rest: %w", err)
	}

	timer := time.AfterFunc(jsTimeout, func() { vm.Interrupt("script exceeded " + jsTimeout.String()) })
	defer timer.Stop()
	if _, err := vm.RunString(script); err != nil {
		return nil, logs, err
	}
	return data, logs, nil
}

func (e *WorkflowExecutor) tokenAPI(vm *goja.Runtime, ctx context.Context) map[string]func(goja.FunctionCall) goja.Value {
	return map[string]func(goja.FunctionCall) goja.Value{"get": func(call goja.FunctionCall) goja.Value {
		if e.tokenStore == nil {
			panic(vm.NewGoError(fmt.Errorf("workflow token store is not configured")))
		}
		key := strings.TrimSpace(call.Argument(0).String())
		if !workflowTokenKeyRe.MatchString(key) {
			panic(vm.NewGoError(fmt.Errorf("invalid workflow token key")))
		}
		value, err := e.tokenStore.ResolveWorkflowToken(ctx, key)
		if err != nil {
			panic(vm.NewGoError(fmt.Errorf("resolve workflow token: %w", err)))
		}
		return vm.ToValue(value)
	}}
}

func (e *WorkflowExecutor) restAPI(vm *goja.Runtime, ctx context.Context) map[string]func(goja.FunctionCall) goja.Value {
	request := func(method string, rawURL string, rawOptions any) goja.Value {
		response, err := e.doRESTRequest(ctx, method, rawURL, rawOptions)
		if err != nil {
			panic(vm.NewGoError(err))
		}
		return vm.ToValue(response)
	}
	return map[string]func(goja.FunctionCall) goja.Value{
		"request": func(call goja.FunctionCall) goja.Value {
			return request(call.Argument(0).String(), call.Argument(1).String(), call.Argument(2).Export())
		},
		"get": func(call goja.FunctionCall) goja.Value {
			return request(http.MethodGet, call.Argument(0).String(), call.Argument(1).Export())
		},
		"post": func(call goja.FunctionCall) goja.Value {
			return request(http.MethodPost, call.Argument(0).String(), call.Argument(1).Export())
		},
		"put": func(call goja.FunctionCall) goja.Value {
			return request(http.MethodPut, call.Argument(0).String(), call.Argument(1).Export())
		},
		"patch": func(call goja.FunctionCall) goja.Value {
			return request(http.MethodPatch, call.Argument(0).String(), call.Argument(1).Export())
		},
		"delete": func(call goja.FunctionCall) goja.Value {
			return request(http.MethodDelete, call.Argument(0).String(), call.Argument(1).Export())
		},
	}
}

func (e *WorkflowExecutor) doRESTRequest(ctx context.Context, method, rawURL string, rawOptions any) (map[string]any, error) {
	if err := checkPullJSONURL(rawURL); err != nil {
		return nil, err
	}
	options, _ := rawOptions.(map[string]any)
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	if query, ok := options["query"].(map[string]any); ok {
		values := u.Query()
		for key, value := range query {
			values.Set(key, fmt.Sprint(value))
		}
		u.RawQuery = values.Encode()
	}
	var body io.Reader
	if value, ok := options["body"]; ok && value != nil {
		if text, ok := value.(string); ok {
			body = strings.NewReader(text)
		} else {
			encoded, err := json.Marshal(value)
			if err != nil {
				return nil, fmt.Errorf("encode request body: %w", err)
			}
			body = bytes.NewReader(encoded)
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), body)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	if headers, ok := options["headers"].(map[string]any); ok {
		for key, value := range headers {
			req.Header.Set(key, fmt.Sprint(value))
		}
	}
	if body != nil && req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := netguard.Client(pullJSONTimeout, e.allowPrivatePullJSON, false).Do(req)
	if err != nil {
		return nil, fmt.Errorf("request %s: %w", u.Redacted(), err)
	}
	defer resp.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(resp.Body, pullJSONMaxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}
	if len(responseBody) > pullJSONMaxBytes {
		return nil, fmt.Errorf("response exceeds %d bytes", pullJSONMaxBytes)
	}
	out := map[string]any{"ok": resp.StatusCode >= 200 && resp.StatusCode < 300, "status": resp.StatusCode, "text": string(responseBody), "headers": resp.Header}
	if json.Valid(responseBody) {
		var parsed any
		if err := json.Unmarshal(responseBody, &parsed); err == nil {
			out["json"] = parsed
		}
	}
	return out, nil
}
