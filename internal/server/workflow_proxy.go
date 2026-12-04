package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/fullsend-ai/orgpulse/internal/logging"
)

var validWorkflowName = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)

type workflowAuthorizer func(*http.Request, []byte) (context.Context, error)

func workflowProductionProxyHandler(backendURL string, allow workflowAuthorizer, identitySigningKey ...string) http.HandlerFunc {
	baseURL := strings.TrimRight(backendURL, "/")
	client := &http.Client{Timeout: 30 * time.Second}
	signingKey := ""
	if len(identitySigningKey) > 0 {
		signingKey = identitySigningKey[0]
	}

	return func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if !validWorkflowName.MatchString(name) {
			writeError(w, http.StatusBadRequest, "invalid workflow name")
			return
		}
		if allow == nil {
			writeError(w, http.StatusForbidden, "access denied")
			return
		}

		body, err := readLimited(r.Body, maxMetricBody)
		if err != nil {
			writeMetricError(w, err)
			return
		}
		ctx, err := allow(r, body)
		if err != nil {
			writeMetricError(w, err)
			return
		}

		upstream := baseURL + "/workflows/" + name
		if r.URL.RawQuery != "" {
			upstream += "?" + r.URL.RawQuery
		}

		proxyReq, err := http.NewRequestWithContext(ctx, r.Method, upstream, bytes.NewReader(body)) // #nosec G704 -- upstream is a fixed base URL + validated name
		if err != nil {
			logger := logging.FromContext(r.Context())
			logger.Error("workflow proxy: failed to create request", "err", err)
			writeError(w, http.StatusInternalServerError, "proxy error")
			return
		}
		proxyReq.ContentLength = int64(len(body))
		proxyReq.Header.Set("Content-Type", r.Header.Get("Content-Type"))

		reqID := logging.RequestIDFromContext(r.Context())
		if reqID == "" {
			reqID = logging.RequestID(r.Context())
		}
		if reqID != "" {
			proxyReq.Header.Set("X-Request-ID", reqID)
		}

		if auth := r.Header.Get("Authorization"); auth != "" {
			proxyReq.Header.Set("Authorization", auth)
		}
		if signingKey != "" {
			if ident, ok := identityFromContext(ctx); ok && ident.Email != "" {
				timestamp := strconv.FormatInt(time.Now().Unix(), 10)
				proxyReq.Header.Set("X-Workflow-User-Email", ident.Email)
				proxyReq.Header.Set("X-Workflow-User-Timestamp", timestamp)
				proxyReq.Header.Set("X-Workflow-User-Signature", workflowIdentitySignature(signingKey, ident.Email, timestamp, r.Method, "/workflows/"+name, r.URL.RawQuery, body))
			}
		}

		resp, err := client.Do(proxyReq) // #nosec G704 -- see above
		if err != nil {
			logger := logging.FromContext(r.Context())
			logger.Error("workflow proxy: upstream error", "url", upstream, "err", err, "request_id", reqID)
			writeError(w, http.StatusBadGateway, "workflow service unavailable")
			return
		}
		defer resp.Body.Close()

		for k, vv := range resp.Header {
			for _, v := range vv {
				w.Header().Add(k, v)
			}
		}
		w.WriteHeader(resp.StatusCode)
		if _, err := io.Copy(w, resp.Body); err != nil {
			logger := logging.FromContext(r.Context())
			logger.Error("workflow proxy: response copy error", "err", err, "request_id", reqID)
		}
		logger := logging.FromContext(r.Context())
		logger.Info("upstream request completed", "status", resp.StatusCode, "request_id", reqID)
	}
}

func workflowIdentitySignature(key, email, timestamp, method, path, rawQuery string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(key))
	_, _ = mac.Write([]byte(email))
	_, _ = mac.Write([]byte{'\n'})
	_, _ = mac.Write([]byte(timestamp))
	_, _ = mac.Write([]byte{'\n'})
	_, _ = mac.Write([]byte(method))
	_, _ = mac.Write([]byte{'\n'})
	_, _ = mac.Write([]byte(path))
	_, _ = mac.Write([]byte{'\n'})
	_, _ = mac.Write([]byte(rawQuery))
	_, _ = mac.Write([]byte{'\n'})
	digest := sha256.Sum256(body)
	_, _ = mac.Write([]byte(hex.EncodeToString(digest[:])))
	return hex.EncodeToString(mac.Sum(nil))
}

func readLimited(body io.Reader, limit int) ([]byte, error) {
	if body == nil {
		return nil, nil
	}
	data, err := io.ReadAll(io.LimitReader(body, int64(limit)+1))
	if err != nil {
		return nil, err
	}
	if len(data) > limit {
		return nil, errMetricBody
	}
	return data, nil
}
