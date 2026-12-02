package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
