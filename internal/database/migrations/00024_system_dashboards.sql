-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE dashboards MODIFY owner_type ENUM('org', 'product', 'team', 'system') NOT NULL;

-- +goose Down
ALTER TABLE dashboards MODIFY owner_type ENUM('org', 'product', 'team') NOT NULL;
