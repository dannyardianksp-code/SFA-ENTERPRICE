CREATE TABLE payment_terms (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(50) NULL,
    name VARCHAR(255) NULL,
    group_num INT NULL,
    status ENUM('ACTIVE','INACTIVE') NOT NULL DEFAULT 'ACTIVE'
);

ALTER TABLE customers
    ADD COLUMN branch ENUM('BANDUNG','JAKARTA') NULL,
    ADD COLUMN sub_group ENUM('RITEL','GROSIR','N_USER','NKA','LKA') NULL,
    ADD COLUMN payment_term_id INT NULL,
    ADD COLUMN kelurahan VARCHAR(255) NULL,
    ADD COLUMN kecamatan VARCHAR(255) NULL,
    ADD COLUMN kabupaten VARCHAR(255) NULL,
    ADD COLUMN pkp_status ENUM('PKP','NON_PKP') NULL,
    ADD COLUMN nik VARCHAR(50) NULL,
    ADD COLUMN npwp_number VARCHAR(50) NULL,
    ADD COLUMN npwp_nama VARCHAR(255) NULL,
    ADD COLUMN npwp_alamat TEXT NULL,
    ADD COLUMN credit_line DECIMAL(15,2) NOT NULL DEFAULT 0,
    ADD COLUMN debt_line DECIMAL(15,2) NOT NULL DEFAULT 0,
    ADD COLUMN noo_photo_url VARCHAR(500) NULL,
    ADD CONSTRAINT fk_customers_payment_term_id
        FOREIGN KEY (payment_term_id) REFERENCES payment_terms(id);

ALTER TABLE channels
    ADD COLUMN list_num INT NULL;

ALTER TABLE areas
    ADD COLUMN rayon VARCHAR(255) NULL,
    ADD COLUMN wilayah VARCHAR(255) NULL;
