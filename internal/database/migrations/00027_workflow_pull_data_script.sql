-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE workflows ADD COLUMN pull_data_script TEXT NULL AFTER input_script;

-- +goose Down
ALTER TABLE workflows DROP COLUMN pull_data_script;
