-- Kalender visit-plan (GET /visit-plans) include Visit lewat
-- visit_plan_id tanpa index -- MySQL full-scan tabel visits (2971 baris)
-- untuk tiap baris visit_plans (3258 baris) saat JOIN, profiled di
-- produksi: findAll + include Visit saja makan 1169ms dari total 2453ms
-- (include User/Customer masing-masing di bawah 100ms). Index ini
-- bikin JOIN pakai lookup, bukan scan.
ALTER TABLE visits
    ADD INDEX idx_visits_visit_plan_id (visit_plan_id);
