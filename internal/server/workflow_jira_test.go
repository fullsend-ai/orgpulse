package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/fullsend-ai/orgpulse/internal/database"
)

func TestWorkflowJiraSearchUsesPersonalToken(t *testing.T) {
	jira := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rest/api/3/search/jql" {
			t.Fatalf("path = %q", r.URL.Path)
		}
		user, token, ok := r.BasicAuth()
		if !ok || user != "person@example.com" || token != "jira-token" {
			t.Fatalf("basic auth = %q, %q, %v", user, token, ok)
		}
		var request struct {
			JQL        string `json:"jql"`
			MaxResults int    `json:"maxResults"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Fatal(err)
		}
		if request.JQL != "project = OPS" || request.MaxResults != 100 {
			t.Fatalf("request = %+v", request)
		}
		_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-1","fields":{"summary":"Example"}}]}`))
	}))
	t.Cleanup(jira.Close)

	store := database.NewMemStore()
	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	if err := store.SetEntityConfigKeys(ctx, "user", "person@example.com", map[string]string{
		"personal_jira_token":    "jira-token",
		"personal_jira_endpoint": jira.URL,
		"personal_jira_username": "person@example.com",
	}); err != nil {
		t.Fatal(err)
	}
	exec := NewWorkflowExecutor(nil, store)
	exec.AllowPrivatePullJSON(true)
	wf := &database.WorkflowRow{
		InputScript:  `var issues = jira.search("project = OPS"); if (!Array.isArray(issues)) throw new Error(issues.error); ({count: issues.length, key: issues[0].key})`,
		OutputScript: `input`,
	}

	result := exec.Execute(ctx, wf, map[string]any{})
	if result.Error != "" {
		t.Fatal(result.Error)
	}
	output, ok := result.Output.(map[string]any)
	if !ok || output["key"] != "OPS-1" || output["count"] != int64(1) {
		t.Fatalf("output = %#v", result.Output)
	}
}

func TestRFEJourneyJiraWorkflowUsesPersonalConnection(t *testing.T) {
	file, err := os.ReadFile("../../workflows/aisdlc/rfe-journey-jira.json")
	if err != nil {
		t.Fatal(err)
	}
	var bundle struct {
		Workflow database.WorkflowRow `json:"workflow"`
	}
	if err := json.Unmarshal(file, &bundle); err != nil {
		t.Fatal(err)
	}
	jira := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			JQL string `json:"jql"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Fatal(err)
		}
		if request.JQL != "key in (PLAN-3)" {
			t.Fatalf("unexpected JQL %q", request.JQL)
		}
		_, _ = w.Write([]byte(`{"issues":[{"key":"PLAN-3","self":"https://jira.example/rest/api/3/issue/3","fields":{"status":{"name":"Ready"},"labels":["strat-creator-human-sign-off","test-plan-auto-created"]}}],"isLast":true}`))
	}))
	t.Cleanup(jira.Close)
	store := database.NewMemStore()
	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	if err := store.SetEntityConfigKeys(ctx, "user", "person@example.com", map[string]string{
		"personal_jira_token": "jira-token", "personal_jira_endpoint": jira.URL, "personal_jira_username": "person@example.com",
	}); err != nil {
		t.Fatal(err)
	}
	exec := NewWorkflowExecutor(nil, store)
	exec.AllowPrivatePullJSON(true)
	result := exec.Execute(ctx, &bundle.Workflow, map[string]any{"rfe_jira_projects": []string{"REQ"}, "strat_jira_projects": []string{"PLAN"}, "issue_keys": []string{"PLAN-3"}})
	if result.Error != "" {
		t.Fatal(result.Error)
	}
	output, err := json.Marshal(result.Output)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Data struct {
			Complete bool `json:"complete"`
			Issues   []struct {
				Key    string   `json:"key"`
				Status string   `json:"status"`
				Labels []string `json:"labels"`
			} `json:"issues"`
		} `json:"data"`
	}
	if err := json.Unmarshal(output, &decoded); err != nil {
		t.Fatal(err)
	}
	if !decoded.Data.Complete || len(decoded.Data.Issues) != 1 || decoded.Data.Issues[0].Key != "PLAN-3" || decoded.Data.Issues[0].Status != "Ready" || !slices.Contains(decoded.Data.Issues[0].Labels, "strat-creator-human-sign-off") || !slices.Contains(decoded.Data.Issues[0].Labels, "test-plan-auto-created") {
		t.Fatalf("unexpected Jira output: %s", output)
	}
	missingCtx := withIdentity(context.Background(), Identity{Email: "missing@example.com"})
	missing := exec.Execute(missingCtx, &bundle.Workflow, map[string]any{"rfe_jira_projects": []string{"REQ"}, "strat_jira_projects": []string{"PLAN"}, "issue_keys": []string{"PLAN-3"}})
	if missing.Error != "" {
		t.Fatal(missing.Error)
	}
	missingJSON, err := json.Marshal(missing.Output)
	if err != nil {
		t.Fatal(err)
	}
	var unavailable struct {
		Data struct {
			Unavailable bool  `json:"unavailable"`
			Complete    bool  `json:"complete"`
			Issues      []any `json:"issues"`
		} `json:"data"`
	}
	if err := json.Unmarshal(missingJSON, &unavailable); err != nil {
		t.Fatal(err)
	}
	if !unavailable.Data.Unavailable || unavailable.Data.Complete || len(unavailable.Data.Issues) != 0 {
		t.Fatalf("missing Jira connection was not unknown: %s", missingJSON)
	}
}

func TestRFEJourneyEpicJiraUsesRecordedEligibleKeys(t *testing.T) {
	file, err := os.ReadFile("../../workflows/aisdlc/rfe-journey-epic-jira.json")
	if err != nil {
		t.Fatal(err)
	}
	var bundle struct {
		Workflow database.WorkflowRow `json:"workflow"`
	}
	if err := json.Unmarshal(file, &bundle); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			JQL string `json:"jql"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Fatal(err)
		}
		if request.JQL != "key in (ENG-1)" {
			t.Fatalf("unexpected JQL %q", request.JQL)
		}
		_, _ = w.Write([]byte(`{"issues":[{"key":"ENG-1","self":"https://jira.example/rest/api/3/issue/1","fields":{"summary":"Current title","status":{"name":"Ready"}}}],"isLast":true}`))
	}))
	t.Cleanup(server.Close)
	store := database.NewMemStore()
	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	if err := store.SetEntityConfigKeys(ctx, "user", "person@example.com", map[string]string{
		"personal_jira_token": "jira-token", "personal_jira_endpoint": server.URL, "personal_jira_username": "person@example.com",
	}); err != nil {
		t.Fatal(err)
	}
	exec := NewWorkflowExecutor(nil, store)
	exec.AllowPrivatePullJSON(true)
	result, err := exec.runJS(ctx, bundle.Workflow.OutputScript, map[string]any{
		"input":   map[string]any{"issue_keys": []string{"ENG-1", "ENG-2"}},
		"results": map[string]any{"eligible": []map[string]any{{"item_key": "ENG-1"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	output, err := json.Marshal(result.output)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Data struct {
			Issues []struct {
				Key   string `json:"key"`
				Title string `json:"title"`
			} `json:"issues"`
		} `json:"data"`
	}
	if err := json.Unmarshal(output, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Data.Issues) != 1 || decoded.Data.Issues[0].Key != "ENG-1" || decoded.Data.Issues[0].Title != "Current title" {
		t.Fatalf("unexpected output: %s", output)
	}
}

func TestWorkflowJiraSearchReturnsMissingTokenError(t *testing.T) {
	store := database.NewMemStore()
	exec := NewWorkflowExecutor(nil, store)
	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	wf := &database.WorkflowRow{
		InputScript:  `jira.search("project = OPS")`,
		OutputScript: `input`,
	}

	result := exec.Execute(ctx, wf, map[string]any{})
	if result.Error != "" {
		t.Fatal(result.Error)
	}
	output, ok := result.Output.(map[string]any)
	if !ok || output["error"] != "no personal jira token configured" {
		t.Fatalf("output = %#v", result.Output)
	}
}

func TestWorkflowJiraSearchDoesNotFollowRedirects(t *testing.T) {
	var targetHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targetHits.Add(1)
		if _, _, ok := r.BasicAuth(); ok {
			t.Error("redirect target received basic authentication")
		}
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(target.Close)
	jira := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	t.Cleanup(jira.Close)

	store := database.NewMemStore()
	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	if err := store.SetEntityConfigKeys(ctx, "user", "person@example.com", map[string]string{
		"personal_jira_token":    "jira-token",
		"personal_jira_endpoint": jira.URL,
		"personal_jira_username": "person@example.com",
	}); err != nil {
		t.Fatal(err)
	}
	exec := NewWorkflowExecutor(nil, store)
	exec.AllowPrivatePullJSON(true)

	if _, err := exec.jiraSearch(ctx, "project = OPS"); err == nil {
		t.Fatal("expected redirect response to fail")
	}
	if targetHits.Load() != 0 {
		t.Fatal("redirect target was called")
	}
}

func TestWorkflowJiraSearchCompleteReportsPagination(t *testing.T) {
	cases := []struct {
		name     string
		response string
		complete bool
	}{
		{"last page", `{"issues":[{"key":"OPS-1"}],"isLast":true}`, true},
		{"empty last page", `{"issues":[],"isLast":true}`, true},
		{"next page", `{"issues":[{"key":"OPS-1"}],"isLast":false,"nextPageToken":"next"}`, false},
		{"contradictory next page", `{"issues":[{"key":"OPS-1"}],"isLast":true,"nextPageToken":"next"}`, false},
		{"unknown pagination", `{"issues":[{"key":"OPS-1"}]}`, false},
		{"missing issues", `{"isLast":true}`, false},
		{"legacy total", `{"issues":[{"key":"OPS-1"}],"total":1}`, true},
		{"more than total returned", `{"issues":[{"key":"OPS-1"}],"total":2}`, false},
		{"inconsistent total", `{"issues":[{"key":"OPS-1"}],"total":0}`, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			jira := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					Fields []string `json:"fields"`
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Fatal(err)
				}
				if !slices.Equal(request.Fields, []string{"key", "summary", "status", "updated", "labels", "parent", "issuetype"}) {
					t.Fatalf("fields = %v", request.Fields)
				}
				_, _ = w.Write([]byte(tc.response))
			}))
			t.Cleanup(jira.Close)
			store := database.NewMemStore()
			ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
			if err := store.SetEntityConfigKeys(ctx, "user", "person@example.com", map[string]string{
				"personal_jira_token": "jira-token", "personal_jira_endpoint": jira.URL, "personal_jira_username": "person@example.com",
			}); err != nil {
				t.Fatal(err)
			}
			exec := NewWorkflowExecutor(nil, store)
			exec.AllowPrivatePullJSON(true)
			workflow := &database.WorkflowRow{InputScript: `jira.searchComplete("project = OPS")`, OutputScript: `input`}
			result := exec.Execute(ctx, workflow, map[string]any{})
			if result.Error != "" {
				t.Fatal(result.Error)
			}
			output, ok := result.Output.(map[string]any)
			if !ok || output["complete"] != tc.complete {
				t.Fatalf("output = %#v", result.Output)
			}
		})
	}
}

func jiraPagingExecutor(t *testing.T, handler http.HandlerFunc) (*WorkflowExecutor, context.Context) {
	t.Helper()
	jira := httptest.NewServer(handler)
	t.Cleanup(jira.Close)
	store := database.NewMemStore()
	ctx := withIdentity(context.Background(), Identity{Email: "person@example.com"})
	if err := store.SetEntityConfigKeys(ctx, "user", "person@example.com", map[string]string{
		"personal_jira_token": "jira-token", "personal_jira_endpoint": jira.URL, "personal_jira_username": "person@example.com",
	}); err != nil {
		t.Fatal(err)
	}
	exec := NewWorkflowExecutor(nil, store)
	exec.AllowPrivatePullJSON(true)
	return exec, ctx
}

func TestJiraSearchCompleteFollowsContinuationTokens(t *testing.T) {
	var tokens []string
	exec, ctx := jiraPagingExecutor(t, func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			NextPageToken string `json:"nextPageToken"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Fatal(err)
		}
		tokens = append(tokens, request.NextPageToken)
		switch request.NextPageToken {
		case "":
			_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-1"}],"nextPageToken":"p2","isLast":false}`))
		case "p2":
			_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-2"}],"nextPageToken":"p3","isLast":false}`))
		default:
			_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-3"}],"isLast":true}`))
		}
	})
	issues, complete, err := exec.jiraSearchAll(ctx, "project = OPS")
	if err != nil || !complete || len(issues) != 3 || issues[2]["key"] != "OPS-3" {
		t.Fatalf("issues=%v complete=%v err=%v", issues, complete, err)
	}
	if !slices.Equal(tokens, []string{"", "p2", "p3"}) {
		t.Fatalf("tokens = %q", tokens)
	}
}

func TestJiraSearchCompleteStopsAtMalformedPage(t *testing.T) {
	for _, malformed := range []string{`{"nextPageToken":"next"}`, `{"issues":null,"nextPageToken":"next"}`} {
		t.Run(malformed, func(t *testing.T) {
			calls := 0
			exec, ctx := jiraPagingExecutor(t, func(w http.ResponseWriter, _ *http.Request) {
				calls++
				if calls == 1 {
					_, _ = w.Write([]byte(malformed))
				} else {
					_, _ = w.Write([]byte(`{"issues":[],"isLast":true}`))
				}
			})
			issues, complete, err := exec.jiraSearchAll(ctx, "project = OPS")
			if err != nil || complete || calls != 1 {
				t.Fatalf("issues=%v complete=%v calls=%d err=%v", issues, complete, calls, err)
			}
		})
	}
}

func TestJiraSearchCompleteBoundsRequestBudget(t *testing.T) {
	var requests atomic.Int32
	exec, ctx := jiraPagingExecutor(t, func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-1"}],"nextPageToken":"more","isLast":false}`))
	})
	issues, complete, err := exec.jiraSearchAll(ctx, "project = OPS")
	if err != nil || complete || len(issues) != jiraSearchMaxPages {
		t.Fatalf("issues=%d complete=%v err=%v", len(issues), complete, err)
	}
	if int(requests.Load()) != jiraSearchMaxPages {
		t.Fatalf("requests = %d, want %d", requests.Load(), jiraSearchMaxPages)
	}
}

func TestJiraSearchCompleteReportsLaterPageFailure(t *testing.T) {
	exec, ctx := jiraPagingExecutor(t, func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			NextPageToken string `json:"nextPageToken"`
		}
		_ = json.NewDecoder(r.Body).Decode(&request)
		if request.NextPageToken != "" {
			http.Error(w, "boom", http.StatusBadGateway)
			return
		}
		_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-1"}],"nextPageToken":"p2","isLast":false}`))
	})
	if _, complete, err := exec.jiraSearchAll(ctx, "project = OPS"); err == nil || complete {
		t.Fatalf("complete=%v err=%v", complete, err)
	}
}

func TestLegacyJiraSearchIgnoresContinuationTokens(t *testing.T) {
	var requests atomic.Int32
	exec, ctx := jiraPagingExecutor(t, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		var request map[string]any
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Fatal(err)
		}
		if _, ok := request["nextPageToken"]; ok {
			t.Fatalf("legacy search sent a continuation token: %v", request)
		}
		if _, ok := request["fields"]; ok {
			t.Fatalf("legacy search changed requested fields: %v", request)
		}
		_, _ = w.Write([]byte(`{"issues":[{"key":"OPS-1"}],"nextPageToken":"p2"}`))
	})
	issues, err := exec.jiraSearch(ctx, "project = OPS")
	if err != nil || len(issues) != 1 || requests.Load() != 1 {
		t.Fatalf("issues=%v requests=%d err=%v", issues, requests.Load(), err)
	}
}
