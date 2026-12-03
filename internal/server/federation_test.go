package server

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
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
		false,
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

	request := httptest.NewRequest(http.MethodGet, "https://federation.example.test/federation/f/bootstrap?return=%2F%3Fdashboard%3Ddelivery", nil)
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
	delegation, err := cfg.signer.sign(Identity{Email: "user@example.test"}, dashboard, cfg.Targets["delivery"], "")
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

	request := httptest.NewRequest(http.MethodGet, "https://dashboard.example.test/federation-demo/", nil)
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
	var postLength int64
	var federationView string
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorization = r.Header.Get("Authorization")
		delegation = r.Header.Get("X-OrgPulse-Delegation")
		federationView = r.URL.Query().Get("federation_view")
		if r.Method == http.MethodPost {
			postLength = r.ContentLength
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.URL.Path != "/dashboard/" && r.URL.Path != "/dashboard/assets/app.js" {
			t.Errorf("upstream path = %q", r.URL.Path)
		}
		w.Header().Set("Set-Cookie", "remote=secret")
		w.Header().Set("Service-Worker-Allowed", "/")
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
		Config:      []byte(`{"target_id":"delivery","view":"team-tracker::org-dashboard"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	otherID, err := store.CreateDashboard(t.Context(), database.DashboardRow{
		OwnerType:   "system",
		OwnerID:     "system",
		DashboardID: "other-delivery",
		Type:        "federated",
		Title:       "Other delivery",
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

	frameRequest := httptest.NewRequest(http.MethodGet, "https://dashboard.example.test/api/v1/federation/iframe-token/"+strconv.FormatInt(id, 10), nil)
	frameResponse := httptest.NewRecorder()
	srv.Handler().ServeHTTP(frameResponse, frameRequest)
	if frameResponse.Code != http.StatusOK {
		t.Fatalf("frame token status = %d: %s", frameResponse.Code, frameResponse.Body.String())
	}
	var frame struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(frameResponse.Body).Decode(&frame); err != nil || frame.Token == "" {
		t.Fatalf("decode frame token: %v", err)
	}

	request := httptest.NewRequest(http.MethodGet, "https://federation.example.test/federation/f/"+strconv.FormatInt(id, 10)+"/"+frame.Token+"/?federation_view=team-tracker%3A%3Areports", nil)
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
	if federationView != "team-tracker::org-dashboard" {
		t.Fatalf("federation view = %q", federationView)
	}
	claims, err := cfg.signer.verify(delegation)
	if err != nil {
		t.Fatalf("verify delegation: %v", err)
	}
	if claims.View != "team-tracker::org-dashboard" {
		t.Fatalf("delegation view = %q", claims.View)
	}
	if response.Header().Get("Set-Cookie") != "" {
		t.Fatal("upstream cookie leaked to browser")
	}
	if response.Header().Get("Service-Worker-Allowed") != "" {
		t.Fatal("upstream service-worker scope leaked to browser")
	}
	if response.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("Cache-Control = %q", response.Header().Get("Cache-Control"))
	}

	federationView = ""
	assetRequest := httptest.NewRequest(http.MethodGet, "https://federation.example.test/federation/f/"+strconv.FormatInt(id, 10)+"/"+frame.Token+"/assets/app.js?federation_view=team-tracker%3A%3Areports", nil)
	assetResponse := httptest.NewRecorder()
	srv.Handler().ServeHTTP(assetResponse, assetRequest)
	if assetResponse.Code != http.StatusOK {
		t.Fatalf("asset status = %d: %s", assetResponse.Code, assetResponse.Body.String())
	}
	if federationView != "" {
		t.Fatalf("asset federation view = %q", federationView)
	}

	postRequest := httptest.NewRequest(http.MethodPost, "https://federation.example.test/federation/f/"+strconv.FormatInt(id, 10)+"/"+frame.Token+"/api/action", strings.NewReader(`{"action":"save"}`))
	postResponse := httptest.NewRecorder()
	srv.Handler().ServeHTTP(postResponse, postRequest)
	if postResponse.Code != http.StatusNoContent {
		t.Fatalf("POST status = %d: %s", postResponse.Code, postResponse.Body.String())
	}
	if postLength != postRequest.ContentLength {
		t.Fatalf("upstream Content-Length = %d, want %d", postLength, postRequest.ContentLength)
	}

	otherRequest := httptest.NewRequest(http.MethodGet, "https://federation.example.test/federation/f/"+strconv.FormatInt(otherID, 10)+"/"+frame.Token+"/assets/app.js", nil)
	otherResponse := httptest.NewRecorder()
	srv.Handler().ServeHTTP(otherResponse, otherRequest)
	if otherResponse.Code != http.StatusForbidden {
		t.Fatalf("cross-dashboard frame status = %d, want 403", otherResponse.Code)
	}
}

func TestFederationRedirectUsesRequestPath(t *testing.T) {
	requestURL, err := url.Parse("https://remote.example.test/dashboard/nested/page")
	if err != nil {
		t.Fatal(err)
	}
	redirect, err := federationRedirect("https://remote.example.test/dashboard", requestURL, "next", "/federation", 7, "frame")
	if err != nil {
		t.Fatal(err)
	}
	if redirect != "/federation/f/7/frame/nested/next" {
		t.Fatalf("redirect = %q", redirect)
	}
}

func TestFederationUpstreamPreservesEscapedPath(t *testing.T) {
	upstream, err := federationUpstreamURL("https://remote.example.test/dashboard", "items/a/b", "items/a%2Fb", "")
	if err != nil {
		t.Fatal(err)
	}
	if upstream.EscapedPath() != "/dashboard/items/a%2Fb" {
		t.Fatalf("EscapedPath = %q", upstream.EscapedPath())
	}
}

func TestFederationQueryForViewPreservesUnrelatedRawQuery(t *testing.T) {
	rawQuery := "filter=a;b&page=2&tag=first&tag=second&federation_view=reader-choice"
	if got := federationQueryForView(rawQuery, "api/data", "team-tracker::org-dashboard"); got != "filter=a;b&page=2&tag=first&tag=second" {
		t.Fatalf("follow-up query = %q", got)
	}
	if got := federationQueryForView(rawQuery, "", "team-tracker::org-dashboard"); got != "filter=a;b&page=2&tag=first&tag=second&federation_view=team-tracker%3A%3Aorg-dashboard" {
		t.Fatalf("initial query = %q", got)
	}
}

func TestRedactFederationPath(t *testing.T) {
	if got := redactFederationPath("/f/7/frame-token/assets/app.js"); got != "/f/7/[redacted]/assets/app.js" {
		t.Fatalf("redacted path = %q", got)
	}
	if got := redactFederationPath("/federation/f/7/frame-token/assets/app.js"); got != "/federation/f/7/[redacted]/assets/app.js" {
		t.Fatalf("redacted prefixed path = %q", got)
	}
}

func TestFederationHostAcceptsEncodedGatewayPath(t *testing.T) {
	key := base64.StdEncoding.EncodeToString(ed25519.NewKeyFromSeed(bytes.Repeat([]byte{1}, ed25519.SeedSize)))
	cfg, err := LoadFederationConfig(
		"https://federation.example.test/fed%65ration",
		"https://dashboard.example.test",
		key,
		`[{"id":"delivery","upstream_url":"https://remote.example.test","audience":"delivery-service","token_key":"delivery-service"}]`,
		true,
		false,
	)
	if err != nil {
		t.Fatal(err)
	}
	store := database.NewMemStore()
	srv := New(0, false, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil, store, nil, FrontendConfig{
		TestMode:   true,
		TestEmail:  "user@example.test",
		Federation: cfg,
	}, nil, AIAssistConfig{}, nil, nil, "")
	request := httptest.NewRequest(http.MethodGet, "https://federation.example.test/fed%65ration/f/bootstrap?return=%2F", nil)
	response := httptest.NewRecorder()
	srv.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("status = %d: %s", response.Code, response.Body.String())
	}
}
