-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE workflow_versions ADD COLUMN pull_data_script TEXT NULL AFTER input_script;

-- +goose Down
ALTER TABLE workflow_versions DROP COLUMN pull_data_script;
