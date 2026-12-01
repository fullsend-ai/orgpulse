package database

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/fullsend-ai/orgpulse/schemas"
)

const SystemDashboardOwnerID = "system"

func (s *MySQLStore) EnsureSystemDashboards(ctx context.Context) error {
	var templates []DashboardRow
	if err := json.Unmarshal([]byte(schemas.DashboardTemplatesJSON), &templates); err != nil {
		return fmt.Errorf("parse dashboard templates: %w", err)
	}
	rows, err := s.ListDashboardRows(ctx, "system", SystemDashboardOwnerID)
	if err != nil {
		return err
	}
	existing := make(map[string]bool, len(rows))
	for _, row := range rows {
		existing[row.DashboardID] = true
	}
	for _, template := range templates {
		if template.OwnerType != "system" || template.OwnerID != SystemDashboardOwnerID || existing[template.DashboardID] {
			continue
		}
		if _, err := s.CreateDashboard(ctx, template); err != nil && !errors.Is(err, ErrDuplicateName) {
			return fmt.Errorf("create system dashboard %q: %w", template.DashboardID, err)
		}
	}
	return nil
}
