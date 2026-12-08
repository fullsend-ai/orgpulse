package database

import (
	"context"
	"database/sql"
	"errors"
)

func (s *MySQLStore) UpdateFederatedDashboardSettings(ctx context.Context, id int64, settings FederatedDashboardSettings) (*DashboardRow, error) {
	tx, owned, err := s.beginOrReuse(ctx)
	if err != nil {
		return nil, err
	}
	if owned {
		defer rollbackTx(tx)
	}

	var dashboard DashboardRow
	var config []byte
	err = tx.QueryRowContext(ctx,
		`SELECT id, owner_type, owner_id, dashboard_id, type, title,
		        COALESCE(description, ''), COALESCE(chat_url, ''),
		        COALESCE(ai_analytics_url, ''), COALESCE(default_source, ''),
		        COALESCE(connection_id, ''), COALESCE(jira_project, ''),
		        COALESCE(icon, ''), COALESCE(category, ''), config
		 FROM dashboards WHERE id=? FOR UPDATE`, id).
		Scan(&dashboard.AutoID, &dashboard.OwnerType, &dashboard.OwnerID, &dashboard.DashboardID,
			&dashboard.Type, &dashboard.Title, &dashboard.Description, &dashboard.ChatURL,
			&dashboard.AIAnalyticsURL, &dashboard.DefaultSource, &dashboard.ConnectionID,
			&dashboard.JiraProject, &dashboard.Icon, &dashboard.Category, &config)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if dashboard.Type != "federated" {
		return nil, ErrNotFound
	}

	res, err := tx.ExecContext(ctx,
		`UPDATE dashboards SET config=?, icon=NULLIF(?, '') WHERE id=? AND type='federated'`,
		settings.Config, settings.Icon, id)
	if err != nil {
		return nil, err
	}
	if err := checkAffected(res); err != nil {
		return nil, err
	}
	if settings.Token != nil {
		value, err := s.encodeWorkflowToken(*settings.Token)
		if err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO federated_dashboard_credentials (dashboard_id, token_value) VALUES (?, ?)
			 ON DUPLICATE KEY UPDATE token_value=VALUES(token_value)`, id, value); err != nil {
			return nil, err
		}
	} else if settings.ClearToken {
		if _, err := tx.ExecContext(ctx, `DELETE FROM federated_dashboard_credentials WHERE dashboard_id=?`, id); err != nil {
			return nil, err
		}
	}
	if owned {
		if err := tx.Commit(); err != nil {
			return nil, err
		}
	}
	dashboard.Config = dashboardConfigFromDB(settings.Config)
	dashboard.Icon = settings.Icon
	return &dashboard, nil
}

func (s *MySQLStore) ResolveFederatedDashboardToken(ctx context.Context, id int64) (string, error) {
	var value string
	if err := s.db.QueryRowContext(ctx,
		`SELECT token_value FROM federated_dashboard_credentials WHERE dashboard_id=?`, id).Scan(&value); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrNotFound
		}
		return "", err
	}
	return s.decodeWorkflowToken(value)
}

func (s *MySQLStore) LoadFederatedDashboardCredential(ctx context.Context, id int64) ([]byte, string, error) {
	var config []byte
	var value string
	if err := s.db.QueryRowContext(ctx,
		`SELECT d.config, c.token_value
		 FROM dashboards d JOIN federated_dashboard_credentials c ON c.dashboard_id=d.id
		 WHERE d.id=? AND d.type='federated'`, id).Scan(&config, &value); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, "", ErrNotFound
		}
		return nil, "", err
	}
	token, err := s.decodeWorkflowToken(value)
	return config, token, err
}
