-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE dashboards ADD COLUMN config JSON NULL AFTER category;

-- +goose Down
ALTER TABLE dashboards DROP COLUMN config;
