package database

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// WorkflowToken deliberately never serializes its value. The value is only
// read by the in-process workflow executor for a token reference.
type WorkflowToken struct {
	Key         string `json:"key"`
	Description string `json:"description,omitempty"`
	Value       string `json:"-"`
	CreatedAt   string `json:"created_at,omitempty"`
	UpdatedAt   string `json:"updated_at,omitempty"`
}

type WorkflowTokenStore interface {
	ListWorkflowTokens(ctx context.Context) ([]WorkflowToken, error)
	CreateWorkflowToken(ctx context.Context, input WorkflowToken) error
	UpdateWorkflowToken(ctx context.Context, key string, input WorkflowToken) error
	DeleteWorkflowToken(ctx context.Context, key string) error
	ResolveWorkflowToken(ctx context.Context, key string) (string, error)
}

func (s *MySQLStore) ListWorkflowTokens(ctx context.Context) ([]WorkflowToken, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT token_key, COALESCE(description, ''), created_at, updated_at FROM workflow_tokens ORDER BY token_key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []WorkflowToken
	for rows.Next() {
		var token WorkflowToken
		var createdAt, updatedAt time.Time
		if err := rows.Scan(&token.Key, &token.Description, &createdAt, &updatedAt); err != nil {
			return nil, err
		}
		token.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		token.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
		out = append(out, token)
	}
	return out, rows.Err()
}

func (s *MySQLStore) CreateWorkflowToken(ctx context.Context, input WorkflowToken) error {
	value, err := s.encodeWorkflowToken(input.Value)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO workflow_tokens (token_key, description, token_value) VALUES (?, NULLIF(?, ''), ?)`,
		input.Key, input.Description, value)
	if isDuplicateEntry(err) {
		return ErrDuplicateName
	}
	return err
}

func (s *MySQLStore) UpdateWorkflowToken(ctx context.Context, key string, input WorkflowToken) error {
	if input.Value == "" {
		res, err := s.db.ExecContext(ctx,
			`UPDATE workflow_tokens SET description=NULLIF(?, '') WHERE token_key=?`, input.Description, key)
		if err != nil {
			return err
		}
		return checkAffected(res)
	}
	value, err := s.encodeWorkflowToken(input.Value)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE workflow_tokens SET description=NULLIF(?, ''), token_value=? WHERE token_key=?`, input.Description, value, key)
	if err != nil {
		return err
	}
	return checkAffected(res)
}

func (s *MySQLStore) DeleteWorkflowToken(ctx context.Context, key string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM workflow_tokens WHERE token_key=?`, key)
	if err != nil {
		return err
	}
	return checkAffected(res)
}

func (s *MySQLStore) ResolveWorkflowToken(ctx context.Context, key string) (string, error) {
	var value string
	if err := s.db.QueryRowContext(ctx, `SELECT token_value FROM workflow_tokens WHERE token_key=?`, key).Scan(&value); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrNotFound
		}
		return "", err
	}
	return s.decodeWorkflowToken(value)
}

func (s *MySQLStore) encodeWorkflowToken(value string) (string, error) {
	if s.secrets == nil || isEncryptedValue(value) {
		return value, nil
	}
	return s.secrets.seal(value)
}

func (s *MySQLStore) decodeWorkflowToken(value string) (string, error) {
	if !isEncryptedValue(value) {
		return value, nil
	}
	if s.secrets == nil {
		return "", errors.New("workflow token is encrypted but CONFIG_ENCRYPTION_KEY is not set")
	}
	plain, err := s.secrets.open(value)
	if err != nil {
		return "", fmt.Errorf("decrypt workflow token: %w", err)
	}
	return plain, nil
}
