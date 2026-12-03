package server

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/fullsend-ai/orgpulse/internal/database"
)

func testFederationConfig(t *testing.T, upstreamURL string) FederationConfig {
	t.Helper()
	key := base64.StdEncoding.EncodeToString(ed25519.NewKeyFromSeed(bytes.Repeat([]byte{1}, ed25519.SeedSize)))
	cfg, err := LoadFederationConfig(
		"https://federation.example.test",
		"https://dashboard.example.test",
		key,
		`[{"id":"delivery","upstream_url":"`+upstreamURL+`","audience":"delivery-service","token_key":"delivery-service"}]`,
		true,
	)
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestFederationHostUsesIsolatedRoutesAndHeaders(t *testing.T) {
	cfg := testFederationConfig(t, "https://remote.example.test")
	store := database.NewMemStore()
	srv := New(0, false, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil, store, nil, FrontendConfig{
		TestMode:   true,
		TestEmail:  "user@example.test",
		Federation: cfg,
	}, nil, AIAssistConfig{}, nil, nil, "")

	federation := httptest.NewRequest(http.MethodGet, "https://federation.example.test/api/config", nil)
	federationResponse := httptest.NewRecorder()
	srv.Handler().ServeHTTP(federationResponse, federation)
	if federationResponse.Code != http.StatusNotFound {
		t.Fatalf("federation host status = %d, want 404", federationResponse.Code)
	}
	if federationResponse.Header().Get("X-Frame-Options") != "" {
		t.Fatalf("federation host unexpectedly set X-Frame-Options")
	}
	if csp := federationResponse.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors https://dashboard.example.test") {
		t.Fatalf("federation CSP = %q", csp)
	}

	ui := httptest.NewRequest(http.MethodGet, "https://dashboard.example.test/", nil)
	uiResponse := httptest.NewRecorder()
	srv.Handler().ServeHTTP(uiResponse, ui)
	if uiResponse.Header().Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatalf("UI X-Frame-Options = %q", uiResponse.Header().Get("X-Frame-Options"))
	}
}

func TestFederationBootstrapReturnsToConfiguredUI(t *testing.T) {
	cfg := testFederationConfig(t, "https://remote.example.test")
	store := database.NewMemStore()
	srv := New(0, false, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil, store, nil, FrontendConfig{
		TestMode:   true,
		TestEmail:  "user@example.test",
		Federation: cfg,
	}, nil, AIAssistConfig{}, nil, nil, "")

	request := httptest.NewRequest(http.MethodGet, "https://federation.example.test/f/bootstrap?return=%2F%3Fdashboard%3Ddelivery", nil)
	response := httptest.NewRecorder()
	srv.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("status = %d: %s", response.Code, response.Body.String())
	}
	want := "https://dashboard.example.test/?dashboard=delivery&federation_ready=1"
	if location := response.Header().Get("Location"); location != want {
		t.Fatalf("Location = %q, want %q", location, want)
	}
}

func TestFederationDemoValidatesDelegation(t *testing.T) {
	cfg := testFederationConfig(t, "https://remote.example.test")
	cfg.DemoEnabled = true
	dashboard := &database.DashboardRow{
		OwnerType:   "system",
		OwnerID:     "system",
		DashboardID: "delivery",
	}
	delegation, err := cfg.signer.sign(Identity{Email: "user@example.test"}, dashboard, cfg.Targets["delivery"])
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cfg.signer.verify(delegation); err != nil {
		t.Fatalf("verify generated delegation: %v", err)
	}
	store := database.NewMemStore()
	srv := New(0, false, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil, store, nil, FrontendConfig{
		TestMode:   true,
		TestEmail:  "user@example.test",
		Federation: cfg,
	}, nil, AIAssistConfig{}, nil, nil, "")

	request := httptest.NewRequest(http.MethodGet, "https://dashboard.example.test/federation-demo", nil)
	request.Header.Set("X-OrgPulse-Delegation", delegation)
	response := httptest.NewRecorder()
	srv.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", response.Code, response.Body.String())
	}
	if !strings.Contains(response.Body.String(), "user@example.test") {
		t.Fatalf("demo did not render subject: %s", response.Body.String())
	}
	if strings.Contains(response.Body.String(), delegation) {
		t.Fatal("demo exposed delegation token")
	}
}

func TestFederationProxyDelegatesIdentity(t *testing.T) {
	var authorization, delegation string
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorization = r.Header.Get("Authorization")
		delegation = r.Header.Get("X-OrgPulse-Delegation")
		if r.URL.Path != "/dashboard/assets/app.js" {
			t.Errorf("upstream path = %q", r.URL.Path)
		}
		w.Header().Set("Set-Cookie", "remote=secret")
		_, _ = w.Write([]byte("console.log('federated')"))
	}))
	defer remote.Close()

	cfg := testFederationConfig(t, remote.URL+"/dashboard")
	store := database.NewMemStore()
	if err := store.CreateWorkflowToken(t.Context(), database.WorkflowToken{Key: "delivery-service", Value: "service-secret"}); err != nil {
		t.Fatal(err)
	}
	id, err := store.CreateDashboard(t.Context(), database.DashboardRow{
		OwnerType:   "system",
		OwnerID:     "system",
		DashboardID: "delivery",
		Type:        "federated",
		Title:       "Delivery",
		Config:      []byte(`{"target_id":"delivery"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := New(0, false, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil, store, nil, FrontendConfig{
		TestMode:   true,
		TestEmail:  "user@example.test",
		Federation: cfg,
	}, nil, AIAssistConfig{}, nil, nil, "")

	request := httptest.NewRequest(http.MethodGet, "https://federation.example.test/f/"+strconv.FormatInt(id, 10)+"/assets/app.js", nil)
	response := httptest.NewRecorder()
	srv.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", response.Code, response.Body.String())
	}
	if authorization != "Bearer service-secret" {
		t.Fatalf("authorization = %q", authorization)
	}
	if len(strings.Split(delegation, ".")) != 3 {
		t.Fatalf("delegation is not a JWT: %q", delegation)
	}
	if response.Header().Get("Set-Cookie") != "" {
		t.Fatal("upstream cookie leaked to browser")
	}
	if response.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("Cache-Control = %q", response.Header().Get("Cache-Control"))
	}
}
