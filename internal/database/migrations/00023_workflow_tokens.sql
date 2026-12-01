-- +goose NO TRANSACTION
-- +goose Up
CREATE TABLE workflow_tokens (
    token_key VARCHAR(128) NOT NULL,
    description TEXT NULL,
    token_value TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (token_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- +goose Down
DROP TABLE workflow_tokens;
