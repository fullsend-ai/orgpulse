//go:build e2e

package database

import (
	"context"
	"path/filepath"
	"testing"
)

// TestE2E_WorkflowSettings_RoundTrip proves workflow settings survive draft,
// publish, the version listing and the production read path.
func TestE2E_WorkflowSettings_RoundTrip(t *testing.T) {
	host, port, user, password, dbName := e2eConfig(t)
	caBundle := filepath.Join(testdataTLSDir, "ca.pem")
	ctx := context.Background()

	if err := Migrate(ctx, host, port, user, password, dbName, caBundle); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	store, err := NewMySQLStore(host, port, user, password, dbName, caBundle)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer store.Close()

	id, err := store.CreateWorkflow(ctx, WorkflowRow{Name: "settings-e2e", InputScript: "(input)", OutputScript: "({})"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	t.Cleanup(func() { _ = store.DeleteWorkflow(context.Background(), id) })

	got, err := store.GetWorkflowRow(ctx, id)
	if err != nil || got == nil || got.Settings != "" {
		t.Fatalf("new workflow settings = %+v, err %v", got, err)
	}

	settings := `{"pullJSONURL": "https://example.com/data.json"}`
	if err := store.SaveWorkflowDraft(ctx, id, WorkflowRow{Name: "settings-e2e", InputScript: "(input)", OutputScript: "({})", Settings: settings}); err != nil {
		t.Fatalf("draft: %v", err)
	}
	if got, _ = store.GetWorkflowRow(ctx, id); got.Settings != settings {
		t.Fatalf("draft settings = %q", got.Settings)
	}

	pub, err := store.PublishWorkflow(ctx, id, "")
	if err != nil {
		t.Fatalf("publish: %v", err)
	}
	if pub.Settings != settings {
		t.Fatalf("published settings = %q", pub.Settings)
	}
	versions, err := store.ListWorkflowVersions(ctx, id)
	if err != nil || len(versions) != 1 || versions[0].Settings != settings {
		t.Fatalf("versions = %+v, err %v", versions, err)
	}
	if err := store.SetProductionVersion(ctx, id, pub.Version); err != nil {
		t.Fatalf("set production: %v", err)
	}
	prod, err := store.GetProductionWorkflowByName(ctx, "settings-e2e")
	if err != nil || prod == nil || prod.Settings != settings {
		t.Fatalf("production = %+v, err %v", prod, err)
	}
	byVersion, err := store.GetWorkflowByNameAndVersion(ctx, "settings-e2e", pub.Version)
	if err != nil || byVersion == nil || byVersion.Settings != settings {
		t.Fatalf("by version = %+v, err %v", byVersion, err)
	}

	if err := store.UpdateWorkflow(ctx, id, WorkflowRow{Name: "settings-e2e", InputScript: "(input)", OutputScript: "({})", Version: pub.Version}); err != nil {
		t.Fatalf("update: %v", err)
	}
	if got, _ = store.GetWorkflowRow(ctx, id); got.Settings != "" {
		t.Fatalf("cleared settings = %q", got.Settings)
	}
}
