-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE diagrams ADD COLUMN text VARCHAR(255) NULL AFTER title;

-- +goose Down
ALTER TABLE diagrams DROP COLUMN text;
