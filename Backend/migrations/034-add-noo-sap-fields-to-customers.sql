ALTER TABLE customers
    ADD COLUMN card_code VARCHAR(50) NULL,
    ADD UNIQUE INDEX uniq_customers_card_code (card_code),
    ADD COLUMN sap_group_code INT NULL,
    ADD COLUMN sap_sync_status ENUM(
        'NOT_SYNCED','PENDING_APPROVAL','REJECTED',
        'SYNCING','SYNC_FAILED','DRY_RUN','SYNCED'
    ) NOT NULL DEFAULT 'NOT_SYNCED',
    ADD COLUMN noo_submitted_by INT NULL,
    ADD COLUMN noo_submitted_at DATETIME NULL,
    ADD COLUMN noo_decided_by INT NULL,
    ADD COLUMN noo_decided_at DATETIME NULL,
    ADD COLUMN noo_rejected_reason TEXT NULL,
    ADD COLUMN noo_sync_attempts INT NOT NULL DEFAULT 0,
    ADD CONSTRAINT fk_customers_noo_submitted_by
        FOREIGN KEY (noo_submitted_by) REFERENCES users(id),
    ADD CONSTRAINT fk_customers_noo_decided_by
        FOREIGN KEY (noo_decided_by) REFERENCES users(id);
