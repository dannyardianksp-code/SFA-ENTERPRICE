CREATE TABLE noo_sync_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    customer_id INT NULL,
    attempt_number INT NOT NULL,
    request_payload JSON NULL,
    response_status INT NULL,
    response_body JSON NULL,
    sap_code VARCHAR(50) NULL,
    sap_message TEXT NULL,
    gateway_request_id VARCHAR(64) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_noo_sync_logs_customer
        FOREIGN KEY (customer_id) REFERENCES customers(id)
);
