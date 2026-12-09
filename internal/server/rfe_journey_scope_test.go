package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"testing"

	"github.com/fullsend-ai/orgpulse/internal/authz"
	"github.com/fullsend-ai/orgpulse/internal/database"
)

func TestRFEJourneyTeamScope(t *testing.T) {
	store := database.NewMemStore()
	ctx := context.Background()
	for _, team := range []string{"a", "b"} {
		if err := store.SetEntityConfigKeys(ctx, "team", team, map[string]string{
			"rfe_jira_project":    "OWN-" + team + ", SHARED",
			"strat_jira_project":  "STRATEGY",
			"rfe_station_id":      "rfe",
			"strategy_station_id": "strategy",
		}); err != nil {
			t.Fatal(err)
		}
		_, err := store.CreateDashboard(ctx, database.DashboardRow{OwnerType: "team", OwnerID: team, DashboardID: "rfe-journey", Type: "rfe-journey", Title: "RFE journey", Diagrams: []database.DiagramRow{{Endpoint: "/workflows/production/aisdlcrfejourney"}}})
		if err != nil {
			t.Fatal(err)
		}
	}
	az := newAuthorizer(store, AuthConfig{}, nil)
	ident := Identity{Username: "reader"}
	makeBody := func(team, projects string) []byte {
		return []byte(`{"team_id":"` + team + `","rfe_jira_projects":["` + projects + `","SHARED"],"strat_jira_projects":["STRATEGY"],"rfe_station_ids":["rfe"],"strategy_station_ids":["strategy"]}`)
	}
	for _, tc := range []struct {
		name, grantTeam, requestedTeam, project string
		want                                    error
	}{
		{"own team", "a", "a", "OWN-a", nil},
		{"shared project for second team", "b", "b", "OWN-b", nil},
		{"team without grant", "a", "b", "OWN-b", errMetricDenied},
		{"widened project", "a", "a", "OWN-b", errMetricDenied},
	} {
		t.Run(tc.name, func(t *testing.T) {
			grantCtx := withGrant(ctx, authz.Grant{Teams: map[string]struct{}{tc.grantTeam: {}}})
			err := authorizeMetricRaw(grantCtx, az, ident, makeBody(tc.requestedTeam, tc.project), nil, "aisdlcrfejourney")
			if !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
	grantCtx := withGrant(ctx, authz.Grant{Teams: map[string]struct{}{"a": {}}})
	noGrantCtx := withGrant(ctx, authz.Grant{})
	for _, name := range []string{"aisdlcrfejourney", "AisdlcRfeJourney", "AISDLCRFEJOURNEYJIRA", "AisdlcRfeJourneyAssessments", "aisdlcrfejourneyEPICJIRA"} {
		if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("a", "OWN-a"), nil, name); err != nil {
			t.Fatalf("%s with team grant: %v", name, err)
		}
		if err := authorizeMetricRaw(noGrantCtx, az, ident, makeBody("b", "OWN-b"), nil, name); !errors.Is(err, errMetricDenied) {
			t.Fatalf("%s without team grant accepted: %v", name, err)
		}
		if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("a", "OWN-b"), nil, name); !errors.Is(err, errMetricDenied) {
			t.Fatalf("%s widened scope accepted: %v", name, err)
		}
		if err := authorizeMetricRaw(noGrantCtx, az, Identity{}, makeBody("b", "OWN-b"), nil, name); !errors.Is(err, errUnauthenticated) {
			t.Fatalf("%s anonymous request: %v", name, err)
		}
		if err := authorizeMetricRaw(noGrantCtx, az, ident, makeBody("b", "OWN-b"), url.Values{"rfe_jira_projects": {"OWN-a"}}, name); !errors.Is(err, errMetricBody) {
			t.Fatalf("%s query override accepted: %v", name, err)
		}
	}
	for _, name := range []string{"aisdlc-rfe-journey", "aisdlc_rfe_journey_jira", "aisdlc-rfe-journey-assessments"} {
		if isRFEJourneyWorkflow(name) {
			t.Fatalf("%s is a different workflow but matched the Journey policy", name)
		}
		if err := authorizeMetricRaw(noGrantCtx, az, ident, makeBody("b", "OWN-b"), nil, name); !errors.Is(err, errMetricDenied) {
			t.Fatalf("%s received the Journey policy: %v", name, err)
		}
	}
	var stagedInput map[string]any
	if err := json.Unmarshal(makeBody("a", "OWN-a"), &stagedInput); err != nil {
		t.Fatal(err)
	}
	if err := authorizeMetricInput(grantCtx, az, ident, stagedInput, "aisdlcrfejourney"); err != nil {
		t.Fatalf("staging workflow with authorized team: %v", err)
	}
	if err := authorizeMetricInput(noGrantCtx, az, ident, stagedInput, "aisdlcrfejourney"); !errors.Is(err, errMetricDenied) {
		t.Fatalf("staging workflow without team access accepted: %v", err)
	}
	stagedInput["rfe_jira_projects"] = []any{"OWN-b", "SHARED"}
	if err := authorizeMetricInput(grantCtx, az, ident, stagedInput, "aisdlcrfejourney"); !errors.Is(err, errMetricDenied) {
		t.Fatalf("staging workflow widened scope: %v", err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("a", "OWN-a"), nil, "aisdlcrfejourneyassessments"); err != nil {
		t.Fatalf("assessment workflow with authorized team: %v", err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("b", "OWN-b"), nil, "aisdlcrfejourneyassessments"); !errors.Is(err, errMetricDenied) {
		t.Fatalf("assessment workflow for team without grant accepted: %v", err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("a", "OWN-a"), nil, "aisdlcrfejourneyjira"); err != nil {
		t.Fatalf("Jira workflow with authorized team: %v", err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("b", "OWN-b"), nil, "aisdlcrfejourneyjira"); !errors.Is(err, errMetricDenied) {
		t.Fatalf("Jira workflow for team without grant accepted: %v", err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("a", "OWN-a"), nil, "aisdlcrfejourneyepicjira"); err != nil {
		t.Fatalf("Epic Jira workflow with authorized team: %v", err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("b", "OWN-b"), nil, "aisdlcrfejourneyepicjira"); !errors.Is(err, errMetricDenied) {
		t.Fatalf("Epic Jira workflow for team without grant accepted: %v", err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("unknown", "OWN-a"), nil, "aisdlcrfejourney"); !errors.Is(err, errMetricDenied) {
		t.Fatalf("team without RFE Journey dashboard accepted: %v", err)
	}
	for _, values := range []url.Values{{"rfe_jira_projects": {"OWN-b"}}, {"Team_id": {"b"}}} {
		if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("a", "OWN-a"), values, "aisdlcrfejourney"); !errors.Is(err, errMetricBody) {
			t.Fatalf("query override accepted: %v", err)
		}
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, []byte(`{"team_id":"a","rfe_jira_projects":["OWN-a","SHARED"],"rfe_jira_projects":["OWN-b"]}`), nil, "aisdlcrfejourney"); !errors.Is(err, errMetricBody) {
		t.Fatalf("duplicate scope accepted: %v", err)
	}
	if err := store.SetEntityConfigKey(ctx, "team", "a", "strategy_station_id", ""); err != nil {
		t.Fatal(err)
	}
	if err := authorizeMetricRaw(grantCtx, az, ident, makeBody("a", "OWN-a"), nil, "aisdlcrfejourney"); !errors.Is(err, errMetricDenied) {
		t.Fatalf("missing team configuration accepted: %v", err)
	}
}
