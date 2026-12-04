package server

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/fullsend-ai/orgpulse/internal/logging"
)

func allowWorkflow(r *http.Request, _ []byte) (context.Context, error) { return r.Context(), nil }

// TestWorkflowProductionProxyHandler_RequestIDForwarding tests that the request ID is forwarded to upstream.
func TestWorkflowProductionProxyHandler_RequestIDForwarding(t *testing.T) {
	// Create a test upstream server that captures the request headers
	var capturedHeaders http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedHeaders = r.Header
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("upstream response"))
	}))
	defer upstream.Close()

	// Create context with request ID
	ctx := context.Background()
	reqID := "test-request-id-12345"
	ctx = logging.WithRequestID(ctx, reqID)

	// Use mux to properly set up path values
	mux := http.NewServeMux()
	mux.HandleFunc("GET /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL, allowWorkflow, "shared-secret"))

	// Create a request that will match the pattern
	req := httptest.NewRequest("GET", "/workflows/production/test-workflow", nil)
	req = req.WithContext(ctx)
	req.Header.Set("X-Request-ID", reqID)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	// Verify response
	if w.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d: %s", w.Code, w.Body.String())
	}

	// Verify request ID was forwarded to upstream server
	if capturedHeaders == nil {
		t.Fatal("expected headers to be captured")
	}
	forwardedID := capturedHeaders.Get("X-Request-ID")
	if forwardedID != reqID {
		t.Errorf("expected X-Request-ID %q, got %q", reqID, forwardedID)
	}
}

// TestWorkflowProductionProxyHandler_AuthorizationForwarding tests that Authorization header is forwarded.
func TestWorkflowProductionProxyHandler_AuthorizationForwarding(t *testing.T) {
	// Create a test upstream server that captures the request headers
	var capturedHeaders http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedHeaders = r.Header
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("upstream response"))
	}))
	defer upstream.Close()

	// Create context with request ID
	ctx := context.Background()
	ctx = logging.WithRequestID(ctx, "test-request-id")

	// Create request with Authorization header
	authHeader := "Bearer my-secret-token"

	// Use mux to properly set up path values
	mux := http.NewServeMux()
	mux.HandleFunc("GET /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL, allowWorkflow))

	req := httptest.NewRequest("GET", "/workflows/production/test-workflow", nil)
	req = req.WithContext(ctx)
	req.Header.Set("Authorization", authHeader)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	// Verify Authorization header was forwarded
	if capturedHeaders == nil {
		t.Fatal("expected headers to be captured")
	}
	forwardedAuth := capturedHeaders.Get("Authorization")
	if forwardedAuth != authHeader {
		t.Errorf("expected Authorization %q, got %q", authHeader, forwardedAuth)
	}
}

// TestWorkflowProductionProxyHandler_NoAuthorizationForwarding tests that missing Authorization is handled.
func TestWorkflowProductionProxyHandler_NoAuthorizationForwarding(t *testing.T) {
	// Create a test upstream server that captures the request headers
	var capturedHeaders http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedHeaders = r.Header
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("upstream response"))
	}))
	defer upstream.Close()

	// Create context with request ID
	ctx := context.Background()
	ctx = logging.WithRequestID(ctx, "test-request-id")

	// Use mux to properly set up path values
	mux := http.NewServeMux()
	mux.HandleFunc("GET /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL, allowWorkflow))

	req := httptest.NewRequest("GET", "/workflows/production/test-workflow", nil)
	req = req.WithContext(ctx)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	// Verify no Authorization header was forwarded
	if capturedHeaders == nil {
		t.Fatal("expected headers to be captured")
	}
	forwardedAuth := capturedHeaders.Get("Authorization")
	if forwardedAuth != "" {
		t.Errorf("expected no Authorization header, got %q", forwardedAuth)
	}
}

func TestWorkflowProductionProxyHandler_ForwardsAuthenticatedUser(t *testing.T) {
	var capturedHeaders http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedHeaders = r.Header
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	mux := http.NewServeMux()
	mux.HandleFunc("POST /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL, allowWorkflow, "shared-secret"))
	body := []byte(`{"team":"t1"}`)
	req := httptest.NewRequest("POST", "/workflows/production/test-workflow?scope=mine", bytes.NewReader(body)).WithContext(ctx)
	mux.ServeHTTP(httptest.NewRecorder(), req)

	if got := capturedHeaders.Get("X-Workflow-User-Email"); got != "person@example.com" {
		t.Fatalf("X-Workflow-User-Email = %q", got)
	}
	timestamp := capturedHeaders.Get("X-Workflow-User-Timestamp")
	if got := capturedHeaders.Get("X-Workflow-User-Signature"); got != workflowIdentitySignature("shared-secret", "person@example.com", timestamp, http.MethodPost, "/workflows/test-workflow", "scope=mine", body) {
		t.Fatalf("X-Workflow-User-Signature = %q", got)
	}
}

func TestWorkflowIdentitySignatureBindsQueryAndBody(t *testing.T) {
	signature := workflowIdentitySignature("shared-secret", "person@example.com", "123", http.MethodPost, "/workflows/wf", "scope=mine", []byte(`{"team":"t1"}`))
	if signature == workflowIdentitySignature("shared-secret", "person@example.com", "123", http.MethodPost, "/workflows/wf", "scope=other", []byte(`{"team":"t1"}`)) {
		t.Fatal("query string did not change signature")
	}
	if signature == workflowIdentitySignature("shared-secret", "person@example.com", "123", http.MethodPost, "/workflows/wf", "scope=mine", []byte(`{"team":"t2"}`)) {
		t.Fatal("body did not change signature")
	}
}

func TestWorkflowProductionProxyHandler_SignsLogicalPathWithBackendPrefix(t *testing.T) {
	var capturedHeaders http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/executor-prefix/workflows/test-workflow" {
			t.Fatalf("upstream path = %q", r.URL.Path)
		}
		capturedHeaders = r.Header
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL+"/executor-prefix", allowWorkflow, "shared-secret"))
	req := httptest.NewRequest(http.MethodGet, "/workflows/production/test-workflow", nil).WithContext(ctx)
	mux.ServeHTTP(httptest.NewRecorder(), req)

	timestamp := capturedHeaders.Get("X-Workflow-User-Timestamp")
	if got := capturedHeaders.Get("X-Workflow-User-Signature"); got != workflowIdentitySignature("shared-secret", "person@example.com", timestamp, http.MethodGet, "/workflows/test-workflow", "", nil) {
		t.Fatalf("X-Workflow-User-Signature = %q", got)
	}
}

// TestWorkflowProductionProxyHandler_Logging tests that logging includes request_id.
func TestWorkflowProductionProxyHandler_Logging(t *testing.T) {
	var buf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&buf, nil))

	// Create a test upstream server
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("upstream response"))
	}))
	defer upstream.Close()

	// Create context with logger and request ID
	ctx := logging.WithLogger(context.Background(), logger)
	reqID := "test-request-id-logging"
	ctx = logging.WithRequestID(ctx, reqID)

	// Use mux to properly set up path values
	mux := http.NewServeMux()
	mux.HandleFunc("GET /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL, allowWorkflow))

	req := httptest.NewRequest("GET", "/workflows/production/test-workflow", nil)
	req = req.WithContext(ctx)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	// Verify response
	if w.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d", w.Code)
	}

	// Check log output for request_id
	logOutput := buf.String()
	if !strings.Contains(logOutput, "request_id") {
		t.Error("expected log to contain 'request_id' field")
	}
	if !strings.Contains(logOutput, reqID) {
		t.Errorf("expected log to contain request_id %q, got: %s", reqID, logOutput)
	}
}

// TestWorkflowProductionProxyHandler_InvalidName tests that invalid workflow names are rejected.
func TestWorkflowProductionProxyHandler_InvalidName(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("upstream response"))
	}))
	defer upstream.Close()

	ctx := context.Background()
	ctx = logging.WithRequestID(ctx, "test-request-id")

	// Use mux to properly set up path values
	mux := http.NewServeMux()
	mux.HandleFunc("GET /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL, allowWorkflow))

	// Test with invalid name (contains special char that's not allowed)
	req := httptest.NewRequest("GET", "/workflows/production/invalid_name", nil)
	req = req.WithContext(ctx)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	// This should actually pass since underscore is valid in the regex
	// Let's test with a truly invalid name
	req2 := httptest.NewRequest("GET", "/workflows/production/invalid!name", nil)
	req2 = req2.WithContext(ctx)

	w2 := httptest.NewRecorder()
	mux.ServeHTTP(w2, req2)

	if w2.Code != http.StatusBadRequest {
		t.Errorf("expected status 400 for invalid name, got %d", w2.Code)
	}
}

// TestWorkflowProductionProxyHandler_OptionsRequest tests that OPTIONS requests are handled.
func TestWorkflowProductionProxyHandler_OptionsRequest(t *testing.T) {
	// This tests the preflight request handling (server.go handles CORS)
	// The proxy itself should still process the request normally
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()

	ctx := context.Background()
	ctx = logging.WithRequestID(ctx, "test-request-id")

	// Use mux to properly set up path values
	mux := http.NewServeMux()
	mux.HandleFunc("OPTIONS /workflows/production/{name}", workflowProductionProxyHandler(upstream.URL, allowWorkflow))

	req := httptest.NewRequest("OPTIONS", "/workflows/production/test-workflow", nil)
	req = req.WithContext(ctx)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)

	// OPTIONS should be forwarded to upstream
	if w.Code != http.StatusNoContent {
		t.Errorf("expected status 204 for OPTIONS, got %d", w.Code)
	}
}
