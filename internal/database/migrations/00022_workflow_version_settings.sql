-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE workflow_versions ADD COLUMN settings TEXT NULL AFTER output_script;

-- +goose Down
ALTER TABLE workflow_versions DROP COLUMN settings;
