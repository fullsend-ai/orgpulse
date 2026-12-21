package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/fullsend-ai/orgpulse/internal/database"
)

func TestParseWorkflowSettings(t *testing.T) {
	tests := []struct {
		name    string
		text    string
		want    string
		wantErr bool
	}{
		{name: "empty", text: "", want: ""},
		{name: "whitespace", text: "  \n", want: ""},
		{name: "empty object", text: "{}", want: ""},
		{name: "url", text: `{"pullJSONURL": " https://example.com/data.json "}`, want: "https://example.com/data.json"},
		{name: "unknown keys ignored", text: `{"other": 1}`, want: ""},
		{name: "not an object", text: `[1]`, wantErr: true},
		{name: "invalid json", text: `{"pullJSONURL":`, wantErr: true},
		{name: "bad scheme", text: `{"pullJSONURL": "file:///etc/passwd"}`, wantErr: true},
		{name: "wrong type", text: `{"pullJSONURL": 5}`, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ParseWorkflowSettings(tt.text)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %+v", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got.PullJSONURL != tt.want {
				t.Fatalf("PullJSONURL = %q, want %q", got.PullJSONURL, tt.want)
			}
		})
	}
}

func countingServer(t *testing.T, body string, status int) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		time.Sleep(20 * time.Millisecond)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func TestJSONPullerCachesAndDedupes(t *testing.T) {
	srv, hits := countingServer(t, `{"items":[1,2,3]}`, http.StatusOK)
	p := newJSONPuller(true)
	now := time.Now()
	p.now = func() time.Time { return now }

	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := p.Pull(context.Background(), srv.URL, ""); err != nil {
				t.Errorf("pull: %v", err)
			}
		}()
	}
	wg.Wait()
	if n := hits.Load(); n != 1 {
		t.Fatalf("concurrent pulls hit server %d times, want 1", n)
	}

	now = now.Add(pullJSONCacheTTL - time.Second)
	if _, err := p.Pull(context.Background(), srv.URL, ""); err != nil {
		t.Fatal(err)
	}
	if n := hits.Load(); n != 1 {
		t.Fatalf("cached pull hit server, hits=%d", n)
	}

	now = now.Add(2 * time.Second)
	if _, err := p.Pull(context.Background(), srv.URL, ""); err != nil {
		t.Fatal(err)
	}
	if n := hits.Load(); n != 2 {
		t.Fatalf("expired entry not refetched, hits=%d", n)
	}
}

func TestJSONPullerDoesNotCacheErrors(t *testing.T) {
	srv, hits := countingServer(t, `oops`, http.StatusInternalServerError)
	p := newJSONPuller(true)
	for range 2 {
		if _, err := p.Pull(context.Background(), srv.URL, ""); err == nil || !strings.Contains(err.Error(), "HTTP 500") {
			t.Fatalf("expected HTTP 500 error, got %v", err)
		}
	}
	if n := hits.Load(); n != 2 {
		t.Fatalf("errors should not be cached, hits=%d", n)
	}
}

func TestJSONPullerRejectsInvalidJSON(t *testing.T) {
	srv, _ := countingServer(t, `<html>`, http.StatusOK)
	if _, err := newJSONPuller(true).Pull(context.Background(), srv.URL, ""); err == nil {
		t.Fatal("expected invalid JSON error")
	}
}

func TestJSONPullerBlocksPrivateByDefault(t *testing.T) {
	srv, hits := countingServer(t, `{}`, http.StatusOK)
	if _, err := newJSONPuller(false).Pull(context.Background(), srv.URL, ""); err == nil {
		t.Fatal("expected loopback URL to be refused")
	}
	if hits.Load() != 0 {
		t.Fatal("refused URL must not be contacted")
	}
}

func TestExecuteExposesPulledJSON(t *testing.T) {
	srv, hits := countingServer(t, `{"teams":[{"name":"a"},{"name":"b"}]}`, http.StatusOK)
	exec := NewWorkflowExecutor(nil)
	exec.AllowPrivatePullJSON(true)
	wf := &database.WorkflowRow{
		InputScript: `(input)`,
		// Mutating the pulled data must not leak into the next execution.
		OutputScript: `var n = pulledJSON.teams.length; pulledJSON.teams.push({name: "x"}); ({count: n, results: Object.keys(results).length})`,
		Settings:     `{"pullJSONURL": "` + srv.URL + `"}`,
	}
	for range 2 {
		res := exec.Execute(context.Background(), wf, map[string]any{})
		if res.Error != "" {
			t.Fatalf("execute: %s", res.Error)
		}
		out, _ := res.Output.(map[string]any)
		if out["count"] != int64(2) {
			t.Fatalf("count = %v (%T), want 2", out["count"], out["count"])
		}
		found := false
		for _, st := range res.Stages {
			if st.Stage == "pull_json" {
				found = true
			}
		}
		if !found {
			t.Fatal("missing pull_json stage")
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("expected cached pull across executions, hits=%d", hits.Load())
	}
}

func TestExecutePullJSONBearerTokenReference(t *testing.T) {
	store := database.NewMemStore()
	if err := store.CreateWorkflowToken(context.Background(), database.WorkflowToken{Key: "service-token", Value: "secret-value"}); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer secret-value" {
			t.Errorf("Authorization = %q", got)
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	exec := NewWorkflowExecutor(nil, store)
	exec.AllowPrivatePullJSON(true)
	res := exec.Execute(context.Background(), &database.WorkflowRow{
		InputScript:  `(input)`,
		OutputScript: `({ok: pulledJSON.ok})`,
		Settings:     `{"pullJSONURL":"` + srv.URL + `","pullJSONBearerToken":"@service-token"}`,
	}, map[string]any{})
	if res.Error != "" {
		t.Fatalf("execute: %s", res.Error)
	}
}

func TestExecutePullDataRESTAndContext(t *testing.T) {
	store := database.NewMemStore()
	if err := store.CreateWorkflowToken(context.Background(), database.WorkflowToken{Key: "metrics-api", Value: "secret-value"}); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer secret-value" {
			t.Errorf("Authorization = %q", got)
		}
		if got := r.URL.Query().Get("team"); got != "team-a" {
			t.Errorf("team = %q", got)
		}
		_, _ = w.Write([]byte(`{"items":["one"]}`))
	}))
	defer srv.Close()

	exec := NewWorkflowExecutor(nil, store)
	exec.AllowPrivatePullJSON(true)
	res := exec.Execute(context.Background(), &database.WorkflowRow{
		InputScript: `({team: input.team})`,
		PullDataScript: `
			var response = rest.get('` + srv.URL + `', {
				headers: { Authorization: 'Bearer ' + tokens.get('metrics-api') },
				query: { team: input.team }
			});
			if (!response.ok) throw new Error('request failed');
			context.remote = response.json.items;
		`,
		OutputScript: `({remote: context.remote})`,
	}, map[string]any{"team": "team-a"})
	if res.Error != "" {
		t.Fatal(res.Error)
	}
	out, ok := res.Output.(map[string]any)
	if !ok {
		t.Fatalf("output = %#v", res.Output)
	}
	remote, ok := out["remote"].([]any)
	if !ok || len(remote) != 1 || remote[0] != "one" {
		t.Fatalf("remote = %#v", out["remote"])
	}
	for _, stage := range res.Stages {
		if stage.Stage == "pull_data" {
			return
		}
	}
	t.Fatal("missing pull_data stage")
}

func TestExecutePullDataStripsForwardedIdentityHeaders(t *testing.T) {
	var captured http.Header
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured = r.Header.Clone()
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	exec := NewWorkflowExecutor(nil)
	exec.AllowPrivatePullJSON(true)
	res := exec.Execute(context.Background(), &database.WorkflowRow{
		InputScript: `(input)`,
		PullDataScript: `
			var response = rest.get('` + srv.URL + `', {
				headers: {
					'X-Forwarded-User': 'alice',
					'x-forwarded-email': 'alice@example.com',
					'X-Auth-Request-User': 'alice',
					'X-Forwarded-Access-Token': 'secret',
					Authorization: 'Bearer keep'
				}
			});
			if (!response.ok) throw new Error('request failed');
		`,
		OutputScript: `({})`,
	}, map[string]any{})
	if res.Error != "" {
		t.Fatal(res.Error)
	}
	if captured == nil {
		t.Fatal("request did not reach the test server")
	}
	for _, name := range []string{
		"X-Forwarded-User",
		"X-Forwarded-Email",
		"X-Auth-Request-User",
		"X-Forwarded-Access-Token",
	} {
		if got := captured.Get(name); got != "" {
			t.Errorf("%s was forwarded to the workflow target: %q", name, got)
		}
	}
	if got := captured.Get("Authorization"); got != "Bearer keep" {
		t.Errorf("Authorization = %q, want the script-provided value", got)
	}
}

func TestExecutePullJSONError(t *testing.T) {
	srv, _ := countingServer(t, `nope`, http.StatusNotFound)
	exec := NewWorkflowExecutor(nil)
	exec.AllowPrivatePullJSON(true)
	wf := &database.WorkflowRow{
		InputScript:  `(input)`,
		OutputScript: `({})`,
		Settings:     `{"pullJSONURL": "` + srv.URL + `"}`,
	}
	res := exec.Execute(context.Background(), wf, map[string]any{})
	if !strings.HasPrefix(res.Error, "pull_json:") {
		t.Fatalf("error = %q, want pull_json error", res.Error)
	}
}

func TestExecuteWithoutSettingsUnchanged(t *testing.T) {
	exec := NewWorkflowExecutor(nil)
	wf := &database.WorkflowRow{InputScript: `(input)`, OutputScript: `(typeof pulledJSON)`}
	res := exec.Execute(context.Background(), wf, map[string]any{})
	if res.Error != "" || res.Output != "undefined" {
		t.Fatalf("output = %v, error = %q", res.Output, res.Error)
	}
	for _, st := range res.Stages {
		if st.Stage == "pull_json" {
			t.Fatal("unexpected pull_json stage")
		}
	}
}

func TestExecuteInvalidSettings(t *testing.T) {
	exec := NewWorkflowExecutor(nil)
	wf := &database.WorkflowRow{InputScript: `(input)`, OutputScript: `({})`, Settings: `{bad`}
	res := exec.Execute(context.Background(), wf, map[string]any{})
	if !strings.HasPrefix(res.Error, "settings:") {
		t.Fatalf("error = %q, want settings error", res.Error)
	}
}

func TestMemStoreWorkflowSettingsRoundTrip(t *testing.T) {
	ctx := context.Background()
	store := database.NewMemStore()
	id, err := store.CreateWorkflow(ctx, database.WorkflowRow{Name: "wf", InputScript: "(input)", OutputScript: "({})"})
	if err != nil {
		t.Fatal(err)
	}
	settings := `{"pullJSONURL": "https://example.com/x.json"}`
	if err := store.SaveWorkflowDraft(ctx, id, database.WorkflowRow{Name: "wf", InputScript: "(input)", OutputScript: "({})", Settings: settings}); err != nil {
		t.Fatal(err)
	}
	pub, err := store.PublishWorkflow(ctx, id, "")
	if err != nil {
		t.Fatal(err)
	}
	if pub.Settings != settings {
		t.Fatalf("published settings = %q", pub.Settings)
	}
	if err := store.SetProductionVersion(ctx, id, pub.Version); err != nil {
		t.Fatal(err)
	}
	prod, err := store.GetProductionWorkflowByName(ctx, "wf")
	if err != nil || prod == nil || prod.Settings != settings {
		t.Fatalf("production settings = %+v, err %v", prod, err)
	}
}
