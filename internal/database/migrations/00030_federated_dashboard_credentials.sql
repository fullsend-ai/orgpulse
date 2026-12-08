-- +goose NO TRANSACTION
-- +goose Up
CREATE TABLE federated_dashboard_credentials (
    dashboard_id BIGINT NOT NULL,
    token_value TEXT NOT NULL,
    PRIMARY KEY (dashboard_id),
    CONSTRAINT fk_federated_dashboard_credentials_dashboard
        FOREIGN KEY (dashboard_id) REFERENCES dashboards(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- +goose Down
DROP TABLE federated_dashboard_credentials;
