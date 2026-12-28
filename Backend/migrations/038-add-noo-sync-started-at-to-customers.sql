-- Waktu baris NOO masuk ke SYNCING. Dipakai retry-sync untuk mengenali
-- SYNCING yang yatim: proses backend mati/restart di tengah panggilan
-- gateway, jadi tidak ada yang pernah menulis status akhirnya. NULL =
-- belum pernah mulai sinkron.
ALTER TABLE customers
    ADD COLUMN noo_sync_started_at DATETIME NULL;
