package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"testing/fstest"

	"github.com/fullsend-ai/orgpulse/internal/database"
)

func TestJiraTableDashboardQueriesPersonalToken(t *testing.T) {
	jira := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rest/api/3/search/jql" || r.Method != http.MethodPost {
			t.Fatalf("request = %s %s", r.Method, r.URL.Path)
		}
		username, token, ok := r.BasicAuth()
		if !ok || username != "person@example.test" || token != "jira-token" {
			t.Fatalf("basic auth = %q, %q, %v", username, token, ok)
		}
		var request struct {
			JQL    string   `json:"jql"`
			Fields []string `json:"fields"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Fatal(err)
		}
		if request.JQL != "assignee = currentUser() ORDER BY updated DESC" {
			t.Fatalf("JQL = %q", request.JQL)
		}
		if len(request.Fields) != 2 || request.Fields[0] != "status" || request.Fields[1] != "summary" {
			t.Fatalf("fields = %#v", request.Fields)
		}
		_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-1","fields":{"summary":"Investigate dashboard","status":{"name":"In Progress"}}}],"nextPageToken":"more"}`))
	}))
	defer jira.Close()

	store := database.NewMemStore()
	ctx := t.Context()
	for key, value := range map[string]string{
		"personal_jira_token":    "jira-token",
		"personal_jira_endpoint": jira.URL,
		"personal_jira_username": "person@example.test",
	} {
		if err := store.SetEntityConfigKey(ctx, "user", "person@example.test", key, value); err != nil {
			t.Fatal(err)
		}
	}
	dashboardID, err := store.CreateDashboard(ctx, database.DashboardRow{
		OwnerType:   "system",
		OwnerID:     "system",
		DashboardID: "my-work",
		Type:        "jira-table",
		Title:       "My work",
		Config: []byte(`{
			"variables":{"assignee":"currentUser()"},
			"tabs":[{"id":"active","name":"Active","jql":"assignee = {{assignee}} ORDER BY updated DESC","fields":[
				{"field":"key","label":"Key","cell_type":"link","format":"emphasis"},
				{"field":"fields.summary","label":"Summary"},
				{"field":"fields.status.name","label":"Status","format":"warning"}
			]}]
		}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	server := New(0, false, fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}, nil, store, nil, FrontendConfig{
		TestMode:              true,
		TestEmail:             "person@example.test",
		AllowPrivateEndpoints: true,
	}, nil, AIAssistConfig{}, nil, nil, "")
	request := httptest.NewRequest(http.MethodGet, "/api/v1/dashboards/"+strconv.FormatInt(dashboardID, 10)+"/jira-tables/active", nil)
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", response.Code, response.Body.String())
	}
	var result struct {
		Columns   []string         `json:"columns"`
		Rows      []map[string]any `json:"rows"`
		Truncated bool             `json:"truncated"`
	}
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if len(result.Columns) != 3 || len(result.Rows) != 1 {
		t.Fatalf("table = %#v", result)
	}
	if !result.Truncated {
		t.Fatal("table response was not marked truncated")
	}
	key, ok := result.Rows[0]["Key"].(map[string]any)
	if !ok || key["href"] != jira.URL+"/browse/OPS-1" {
		t.Fatalf("key cell = %#v", result.Rows[0]["Key"])
	}
	lines, ok := key["lines"].([]any)
	if !ok || len(lines) != 1 {
		t.Fatalf("key lines = %#v", key["lines"])
	}
}

func TestJiraTableResponseRendersSpecialCells(t *testing.T) {
	tab := jiraTableTab{
		ID: "examples",
		Fields: []jiraTableField{
			{
				Field:    "fields.status.name",
				Label:    "Workflow",
				CellType: "knots",
				Knots: []jiraTableKnot{
					{Value: "To Do", Label: "To Do"},
					{Value: "In Progress", Label: "In Progress"},
					{Value: "Done", Label: "Done"},
				},
			},
			{Field: "fields.progress", Label: "Progress", CellType: "progress"},
		},
	}
	response := jiraTableResponse(tab, "https://jira.example.test", []map[string]any{{
		"fields": map[string]any{
			"status":   map[string]any{"name": "In Progress"},
			"progress": map[string]any{"progress": float64(3), "total": float64(5)},
		},
	}}, false)
	rows := response["rows"].([]map[string]any)
	workflow := rows[0]["Workflow"].(map[string]any)["knots"].([]map[string]string)
	if workflow[0]["state"] != "complete" || workflow[1]["state"] != "current" || workflow[2]["state"] != "upcoming" {
		t.Fatalf("workflow knots = %#v", workflow)
	}
	progress := rows[0]["Progress"].(map[string]any)["progress"].(map[string]any)
	if progress["value"] != float64(3) || progress["max"] != float64(5) {
		t.Fatalf("progress = %#v", progress)
	}
	emptyProgress := jiraTableProgress(map[string]any{"progress": float64(0), "total": float64(0)}, "Progress")["progress"].(map[string]any)
	if emptyProgress["detail"] != "No progress recorded" {
		t.Fatalf("empty progress = %#v", emptyProgress)
	}
}

func TestJiraTableStringExtractsADFText(t *testing.T) {
	value := map[string]any{
		"type": "doc",
		"content": []any{
			map[string]any{"type": "paragraph", "content": []any{map[string]any{"type": "text", "text": "First paragraph"}}},
			map[string]any{"type": "paragraph", "content": []any{map[string]any{"type": "text", "text": "Second paragraph"}}},
		},
	}
	if got := jiraTableString(value); got != "First paragraph\nSecond paragraph" {
		t.Fatalf("ADF text = %q", got)
	}
}

func TestPersonalConnectionMarksMissingTokens(t *testing.T) {
	store := database.NewMemStore()
	_, err := personalConnection(t.Context(), store, "person@example.test", "jira")
	if !errors.Is(err, errPersonalTokenNotConfigured) {
		t.Fatalf("missing token error = %v", err)
	}
	if err.Error() != "no personal jira token configured" {
		t.Fatalf("missing token message = %q", err)
	}
}
