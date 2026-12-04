package server

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"github.com/fullsend-ai/orgpulse/internal/database"
)

func TestPersonalJiraTokenTestWorksWithoutDevLake(t *testing.T) {
	jira := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rest/api/2/myself" {
			t.Fatalf("path = %q", r.URL.Path)
		}
		username, token, ok := r.BasicAuth()
		if !ok || username != "person@example.test" || token != "jira-token" {
			t.Fatalf("basic auth = %q, %q, %v", username, token, ok)
		}
		_, _ = w.Write([]byte(`{"displayName":"Person"}`))
	}))
	defer jira.Close()

	store := database.NewMemStore()
	server := New(0, false, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil, store, nil, FrontendConfig{
		TestMode:              true,
		TestEmail:             "person@example.test",
		AllowPrivateEndpoints: true,
	}, nil, AIAssistConfig{}, nil, nil, "")
	request := httptest.NewRequest(http.MethodPost, "/api/v1/devlake/test-connection", bytes.NewBufferString(`{"plugin":"jira","endpoint":"`+jira.URL+`","token":"jira-token","username":"person@example.test"}`))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", response.Code, response.Body.String())
	}
	if response.Body.String() != `{"message":"Connection successful","success":true}`+"\n" {
		t.Fatalf("response = %q", response.Body.String())
	}
}
