-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE workflows ADD COLUMN settings TEXT NULL AFTER output_script;

-- +goose Down
ALTER TABLE workflows DROP COLUMN settings;
