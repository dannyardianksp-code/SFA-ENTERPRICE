# New Outlet Order (NOO) → SAP Business Partner Sync — Design

## Intent & Why

Danny mau bangun menu Sales Order yang konek ke SAP, plus cara bikin
customer baru (New Outlet Order / NOO) buat keperluan taking order di
lapangan. Sales/SPG/MD sekarang gak bisa transaksi order yang nyambung
ke SAP kalau outlet-nya belum ada CardCode SAP, dan bikin BusinessPartner
baru di SAP sekarang jalan manual lewat back-office — mau dipotong lewat
SFA: Sales input NOO, Supervisor approve, approve itu yang langsung bikin
BusinessPartner di SAP.

Scope dokumen ini **cuma NOO** (customer baru → sinkron SAP). Sales
Order → SAP submission menyusul sebagai iterasi berikutnya, begitu NOO
kelar dan ada customer `SYNCED` buat ditest.

## Goals

- Satu NOO form/endpoint baru (terpisah dari `customer.controller.js`
  yang sudah ada) yang bikin baris `customers` baru sekaligus menandainya
  `sap_sync_status = PENDING_APPROVAL`.
- Supervisor (role hierarki yang sama dipakai visit-plan) approve/reject
  NOO. Approve = trigger panggilan sinkron ke SAP Gateway bikin
  BusinessPartner; sukses isi `card_code` + `sap_sync_status = SYNCED`.
- Kalau channel NOO belum punya mapping ke SAP customer group, atau user
  yang submit belum ada SlpCode SAP, approval **diblokir** (400) --
  bukan silent-default.
- CardCode SAP di-generate SFA sendiri (3 huruf nama toko + kode area +
  urutan 3 digit), auto-retry bump urutan kalau SAP bilang CardCode
  sudah dipakai, sampai batas percobaan.
- Semua panggilan ke gateway (sukses/gagal) tercatat buat ditelusuri
  (requestId gateway, payload, hasil).

## Non-Goals

- **Sales Order → SAP submission** -- desain terpisah, menyusul.
  `sapGateway.service.js` di dokumen ini ditulis supaya gampang dipakai
  ulang nanti (client HTTP generik), tapi endpoint `/v1/sap/orders`
  sendiri gak disentuh di sini.
- **Rekonsiliasi massal ~12.959 customer SAP existing lawan `customers`
  SFA** (matching by code/name/address, auto-fill `card_code` buat yang
  cocok) -- proyek data terpisah, besar, bukan bagian plan ini. Customer
  lama tetap `sap_sync_status = NOT_SYNCED` (default) sampai job itu
  jalan di masa depan.
- **Tidak mengubah** endpoint create-customer lama
  (`customer.controller.js exports.create` dan validator-nya) -- NOO
  endpoint baru, terpisah, cuma MEMAKAI ULANG helper validasi yang
  relevan (lihat "Keputusan desain"), bukan reuse jalur HTTP-nya.
- Gak ada field baru di form NOO di luar yang sudah ada di model
  `Customer` sekarang (name, address, owner_name, phone, lat/long,
  area/channel/group/class) -- gak ada foto bukti outlet dkk kecuali
  memang diminta nanti.
- Gak ada endpoint edit/resubmit buat NOO yang `REJECTED` -- field staff
  yang mau coba lagi buat outlet yang sama submit NOO baru (baris
  `customers` baru lagi). Baris `REJECTED` dibiarkan ada (audit trail),
  bukan dihapus/diedit.
- Gak ada job/cron buat retry otomatis -- retry cuma manual (tombol
  "Retry Sync"), project ini memang belum punya infra job/cron sama
  sekali (migration aja manual, dicek ulang sesi ini).
- UI mobile/sfa-web (form NOO, layar approve, tombol retry) -- di luar
  badan dokumen ini (backend-focused), tapi WAJIB ada sebelum fitur ini
  kepakai -- builder/plan berikutnya pakai mockup claude.ai yang sudah
  ada (`A8tmoZp8M4xQ7G7jZyrpRG`) sebagai acuan, bukan desain ulang dari
  nol.

## Anti-Goals

- Jangan pernah tandai `SYNCED` kalau respons gateway `dryRun: true` --
  itu berarti gateway lagi mode validasi doang (toggle "Tulis ke SAP"
  OFF), BELUM beneran nulis ke SAP.
- Jangan pernah approve/retry kirim POST ke gateway tanpa
  `Idempotency-Key` -- klik dobel atau retry jaringan TIDAK BOLEH bikin
  BusinessPartner dobel di SAP.
- Jangan approve NOO kalau channel belum ada mapping SAP group, atau
  user submitter belum ada SlpCode -- gagal keras (400), jangan
  default/tebak nilai.
- Loop retry CardCode-bentrok WAJIB ada batas atas pasti (mirror
  `MAX_CODE_ATTEMPTS` yang sudah ada di `customer.controller.js`) --
  jangan loop tanpa batas.
- Jangan sampai endpoint/validasi create-customer lama ikut berubah
  perilaku gara-gara perubahan ini.

## Current State (recon, dikonfirmasi sesi ini)

- `src/models/customer.model.js` -- field: `code, name, address,
  owner_name, phone, latitude, longitude, location_accuracy, channel`
  (legacy string, sengaja NULL buat customer baru), `customer_group_id,
  status`. Kolom `area_id`/`channel_id`/`class_id` ADA di DB (lewat
  `Customer.belongsTo(...)` di `relations.js`) walau gak dilist eksplisit
  di model file.
- `src/controllers/customer.controller.js exports.create` (baris
  266-430) -- resolve CustomerGroup/Area/Channel/Class by PK, validasi
  tiap kode segmen (`isValidCodeSegment`), generate `code` SFA lewat
  `formatCustomerCode(...)` + retry loop `MAX_CODE_ATTEMPTS` kalau
  `SequelizeUniqueConstraintError`. Export helper `validateCreatePayload`
  dipakai ulang NOO (lihat bawah) -- endpoint HTTP-nya sendiri TIDAK
  disentuh.
- `src/routes/channel.routes.js` -- CRUD channel sudah ada
  (`USER_MANAGER_ROLES` = `['ADMINISTRATOR']` saja), `PUT /:id` sudah
  generik (destructure field lalu assign ke objek `perubahan`) -- tinggal
  tambah 1 field, gak perlu endpoint baru.
- `src/models/user.model.js` -- field existing: `code, name, email,
  password, role, can_access_web, area_id, channel_id, supervisor_id,
  daily_rate, status`. **Belum ada `sap_slpcode`.**
- `src/utils/access.util.js` -- role group siap pakai:
  `FIELD_ROLES = ['MD','SPG','SALES']` (submit NOO),
  `PLAN_WRITER_ROLES = ['SUPERVISOR','MANAGER','REGIONAL MANAGER',
  'GENERAL MANAGER','ADMINISTRATOR']` (approve NOO -- sama persis
  dipakai visit-plan), plus `resolveSubordinateUserIds(user)` +
  `ownerWhere(subordinateIds, column)` buat scoping "cuma punya
  anak buah saya" -- dipakai sama buat antrean approval NOO.
- **Koreksi recon sebelumnya**: project ini TIDAK konsisten soal FK --
  sebagian kolom pakai FK beneran (`attendances.user_id` ->
  `fk_attendance_user`, `excel_uploads.uploaded_by` ->
  `fk_excel_uploads_user`, `areas/classes/role_menu_overrides.channel_id`
  -> `fk_*_channel`, semua `REFERENCES ... (id)` polos tanpa
  `ON DELETE CASCADE`), sebagian lain (komentar manual-check di
  `channel.routes.js`) memang ditulis dari masa sebelum migration 028/030
  nambahin FK channel itu -- jadi bukan "project ini anti-FK", cuma
  komentarnya yang sudah basi. Kolom baru NOO yang nunjuk ke `users(id)`
  ikut pola `uploaded_by`/`user_id` yang SUDAH ADA: pakai FK polos, tanpa
  cascade.
- `grep -rliE "PENDING_APPROVAL|'APPROVED'|approve" src/controllers
  src/models` -- KOSONG. Gak ada pola approval-flow lain di repo ini
  buat ditiru -- enum status & alur di dokumen ini didesain baru.
- `migrations/` -- file `.sql` bernomor urut manual, TIDAK ADA runner
  otomatis (`readdirSync`/`migrations` di source: kosong, `migrat` di
  `package.json`: kosong) -- WAJIB diterapkan manual ke DB produksi
  setelah commit. File terakhir: `033-add-index-visit-plan-id-to-visits.sql`.

## SAP Gateway API (dikonfirmasi sesi ini via API key langsung, bukan tebakan)

Base: `https://sapgw-api.app.ksp.co.id/v1/sap/*`. Auth wajib header
`X-Api-Key` (app key, dibuat di menu "Aplikasi Klien" dashboard gateway,
cuma tampil sekali). Semua panggilan server-to-server dari Backend saja
-- mobile/sfa-web tidak pernah pegang key ini (sama pola `fileGateway.
service.js` yang sudah ada).

Header opsional: `X-Client-User` (siapa user pemicu, masuk log),
`X-Client-Ref` (referensi sistem kita, dicari di menu Log),
`X-Request-Id` (8-64 char, kalau valid dipakai ulang, selalu balik di
response header -- sebut ID ini kalau lapor masalah), `Idempotency-Key`
(buat POST -- key sama + isi sama = gak dobel; key sama + isi beda =
ditolak `IDEMPOTENCY_CONFLICT` 409).

Format error: `{code, message, requestId, sap?: {code, message}}`.
Kode yang relevan: `UNAUTHORIZED` 401, `APP_DISABLED` 403, `VALIDATION`
400, `NOT_FOUND` 404, `IDEMPOTENCY_CONFLICT` 409, `SAP_AUTH` 502,
`SAP_UNAVAILABLE` 503, `SAP_BUSINESS_ERROR` 422 (isi `sap` dari SAP
langsung -- ini kemungkinan tempat error "CardCode sudah ada" muncul),
`RATE_LIMITED` 429, `INTERNAL` 500.

**Dry-run global**: selama toggle "Tulis ke SAP" di dashboard gateway
NONAKTIF, endpoint tulis cuma validasi & balas `{dryRun: true, payload:
...}` tanpa nyentuh SAP beneran. Status toggle ini di luar kendali kita,
dicek lewat field `dryRun` di tiap respons tulis.

**Rate limit**: per app, per menit -- lewat batas balas `RATE_LIMITED`
429.

Endpoint terkonfirmasi lewat panggilan nyata (pakai API key, GET-only /
body kosong supaya gak nulis data beneran):

- `GET /sap/business-partners/{cardCode}` -- detail BP. Contoh nyata:
  `{cardCode, name, groupCode, groupName, active, priceList, vatGroup,
  phone, phone2, mobile, email, npwp, notes, creditLimit,
  commitmentLimit, shipTo: [{code, street, city, zip, name, block,
  county, zipCode, country}], billTo: [...sama], defaultShipTo,
  defaultBillTo, udf: {U_Branch, U_IDU_AlmtNPWP, U_IDU_AREA,
  U_IDU_CC_CHANNEL, U_IDU_CC_GRPCUST, U_IDU_CC_SALESMAN,
  U_IDU_DEPARTMENT, U_IDU_IDTKU, U_IDU_JenisCash, U_IDU_JenisCustomer,
  U_IDU_JenisKantor, U_IDU_KDP, U_IDU_NIK, U_IDU_NamaNPWP,
  U_IDU_RatePajak, U_Kabupaten, U_Kecamatan, U_Kelurahan, U_Kode_Lama,
  U_Longtitude, U_PKP, U_Rayon, U_Sub_Group1/2/3, U_TCMax,
  U_Tipe_Diskon, U_Virtual_Account, U_Wilayah}, updatedAt}`.
  **`U_IDU_CC_CHANNEL`/`U_IDU_CC_GRPCUST`/`U_IDU_CC_SALESMAN`** persis
  tempat channel/customer-group/SlpCode kita masuk.
- `POST /sap/business-partners` -- create BP. Body kosong balas
  `VALIDATION`: `body.cardCode`, `body.name`, `body.groupCode` wajib
  diisi (minimum). Field lain (phone/email/shipTo/billTo/udf) optional
  berdasar shape GET di atas.
- `PATCH /sap/business-partners/{cardCode}` -- update BP (gak dipakai
  iterasi ini, dicatat buat referensi masa depan).
- `GET /sap/customer-groups` -- daftar resmi `groupCode`: 100
  "Customers", 102 "General Trade (GT)", 103 "Modern Trade (MT)", 104
  "Horeka", 105 "Industri", 106 "Distributor", 107 "Ekspor", 108 "MOF".
- `GET /sap/customers` -- list BP (dipakai nanti buat rekonsiliasi,
  bukan scope sekarang).
- `GET /sap/items`, `GET /sap/item-groups`, `GET /sap/warehouses`,
  `GET /sap/stock` -- ada, bukan scope NOO (relevan buat fase Order).
- `POST /sap/orders` -- ADA, wajib `cardCode, numAtCard, docDate,
  docDueDate, lines` (dicatat buat fase Order berikutnya, tidak
  diimplementasi di sini).
- `POST /sap/invoices` -- ADA, wajib `cardCode, numAtCard, lines` (idem,
  dicatat saja).

**Tidak dites**: POST dengan body lengkap/valid (termasuk kasus CardCode
bentrok beneran) -- sengaja dihindari supaya gak kebetulan nulis BP asli
ke SAP produksi kalau toggle dry-run ternyata ON. Pola error SAP persis
buat "CardCode sudah dipakai" (apakah lewat `SAP_BUSINESS_ERROR` 422
dengan `sap.code` tertentu, atau `VALIDATION` 400) **belum
terverifikasi** -- lihat "What's left to the builder".

## Approaches (dibahas & disepakati user)

1. **Approve lepas dari sync** -- approve cuma ubah status, proses
   panggil gateway jalan di background job/cron terpisah yang polling
   baris `PENDING_APPROVAL`/`APPROVED`. Ditolak: project ini belum
   punya infra job/cron sama sekali: nambah komponen baru cuma buat ini
   kemahalan dibanding kebutuhan (NOO gak high-frequency), dan gateway
   sendiri sudah sinkron/cepat (bukan antrean berat).
2. **[DIPILIH] Sinkron inline** -- approve = 1 request HTTP yang
   langsung: validasi mapping+SlpCode -> generate CardCode kandidat ->
   POST ke gateway -> tunggu balasan -> simpan hasil, semua dalam
   response yang sama ke Supervisor. Cocok sama gaya project ini
   (gak ada job/cron sama sekali), gateway terbukti sinkron REST biasa
   (dites langsung sesi ini, bukan asumsi), Supervisor langsung tahu
   hasilnya (sukses/gagal) tanpa perlu polling status terpisah. Kalau
   gagal, tombol "Retry Sync" manual -- gak butuh infra retry otomatis.

## Keputusan desain (calls saya, builder boleh sesuaikan detail kecil)

**Skema data** (migration baru, lanjut nomor `034` dst, satu topik per
file ikut konvensi project):

- `034-add-noo-sap-fields-to-customers.sql` -- tambah ke `customers`:
  - `card_code VARCHAR(50) NULL` + unique index (NULL boleh banyak di
    MySQL, gak masalah buat customer yang belum NOO).
  - `sap_group_code INT NULL` -- snapshot `groupCode` yang dipakai saat
    sync (bukan live-join ke mapping channel, biar gak berubah
    retroaktif kalau mapping channel diubah admin belakangan).
  - `sap_sync_status ENUM('NOT_SYNCED','PENDING_APPROVAL','REJECTED',
    'SYNCING','SYNC_FAILED','DRY_RUN','SYNCED') NOT NULL DEFAULT
    'NOT_SYNCED'` -- `SYNCING` dipakai cuma sebentar (lihat
    "Concurrency guard" di bawah), gak pernah terlihat lama di UI
    normal.
  - `noo_submitted_by INT NULL` + `CONSTRAINT fk_customers_noo_submitted_by
    FOREIGN KEY REFERENCES users(id)`, `noo_submitted_at DATETIME NULL`,
    `noo_decided_by INT NULL` + FK sama ke `users(id)`, `noo_decided_at
    DATETIME NULL`, `noo_rejected_reason TEXT NULL` -- FK polos tanpa
    cascade, ikut pola `excel_uploads.uploaded_by` yang sudah ada (bukan
    "no FK" seperti draft awal dokumen ini -- sudah dikoreksi di atas).
  - `noo_sync_attempts INT NOT NULL DEFAULT 0` -- counter naik tiap kali
    beneran kirim POST ke gateway (approve pertama kali ATAU retry-sync
    manual), dipakai bangun `Idempotency-Key` (lihat bawah). Klik dobel
    pada attempt yang SAMA aman (idempotency key sama); retry-sync yang
    disengaja = attempt baru = idempotency key baru = SAP beneran
    dipanggil ulang.
- `035-add-sap-group-code-to-channels.sql` -- `channels.sap_group_code
  INT NULL` -- admin isi lewat `PUT /api/channels/:id` yang sudah ada
  (tambah 1 field ke destructure + `perubahan`, builder detail).
- `036-add-sap-slpcode-to-users.sql` -- `users.sap_slpcode VARCHAR(20)
  NULL`.
- `037-create-noo-sync-logs.sql` -- tabel baru `noo_sync_logs`: `id` PK,
  `customer_id INT NULL` + `CONSTRAINT fk_noo_sync_logs_customer FOREIGN
  KEY REFERENCES customers(id)`, `attempt_number INT NOT NULL`,
  `request_payload JSON NULL`, `response_status INT NULL`,
  `response_body JSON NULL`, `sap_code VARCHAR(50) NULL`, `sap_message
  TEXT NULL`, `gateway_request_id VARCHAR(64) NULL`, `created_at
  DATETIME NOT NULL`. Dicatat SETIAP panggilan ke gateway (sukses atau
  gagal) -- ini yang dipakai nelusuri masalah pakai `requestId` gateway.

**File baru**:

- `src/services/sapGateway.service.js` -- HTTP client tipis (ikuti
  keputusan `fileGateway.service.js` soal `axios` vs `fetch` native,
  konsisten), baca env `SAP_GATEWAY_BASE_URL=https://sapgw-api.app.ksp.co.id`,
  `SAP_GATEWAY_API_KEY=sgw_...` (env BARU, jangan reuse apa pun punya
  file-gateway). Expose minimal: `createBusinessPartner(payload,
  {idempotencyKey, clientUser, clientRef}) -> {ok, dryRun, status,
  data|error}` -- JANGAN throw buat error bisnis SAP (402/422/dst),
  balikan terstruktur supaya pemanggil yang putuskan retry atau tidak;
  throw cuma buat error jaringan/timeout beneran.
- `src/utils/sapCardCode.util.js` -- `generateCandidateCardCode({storeName,
  areaCode, attempt}) -> string`: ambil 3 huruf dari `storeName` (skip
  kata umum TOKO/WARUNG/UD/CV/PT, ikut keputusan memory lama) + kode
  area + urutan 3 digit yang naik tiap `attempt` kalau sebelumnya
  bentrok. Fungsi murni, gampang ditest (ikut pola `spgDateRange()` yang
  sudah ada buat visit-plan).
- `src/controllers/noo.controller.js` -- `exports.create, exports.getAll,
  exports.getById, exports.decide (approve/reject jadi 1 endpoint,
  body `{action: 'APPROVE'|'REJECT', reason?}`), exports.retrySync`.
- `src/routes/noo.routes.js` -- mount `/api/noo`.

**Alur `exports.create`** (role: `FIELD_ROLES`):
1. Validasi payload pakai `validateCreatePayload` yang DIEKSPOR dari
   `customer.controller.js` (reuse logic, bukan reuse endpoint/HTTP-nya
   -- keputusan user "form terpisah" soal baris customer-nya sendiri,
   bukan soal validasi dalamnya harus ditulis ulang).
2. Generate `code` SFA (`formatCustomerCode`, pola sama persis kayak
   create biasa, termasuk retry loop `MAX_CODE_ATTEMPTS`).
3. Generate kandidat `card_code` (`generateCandidateCardCode`, attempt
   0) -- disimpan langsung, supaya Supervisor lihat kandidatnya pas
   review, walau belum confirmed ke SAP.
4. `Customer.create({...field biasa, card_code: kandidat,
   sap_sync_status: 'PENDING_APPROVAL', noo_submitted_by: req.user.id,
   noo_submitted_at: now})` -- DI DALAM retry loop yang sama gayanya
   kayak retry `code` SFA (`MAX_CODE_ATTEMPTS`): kalau
   `SequelizeUniqueConstraintError` pada `card_code` (dua NOO hampir
   bersamaan di area/nama toko mirip menghasilkan kandidat sama),
   generate ulang pakai sequence digit berikutnya dan `create` lagi,
   sampai batas yang sama. Ini cuma collision LOKAL (gak ada panggilan
   SAP sama sekali di titik ini) -- collision SAP (SAP bilang CardCode
   sudah dipakai di sana) ditangani terpisah di langkah approve (poin 7
   di bawah).

**Concurrency guard** (gap yang ditemukan builder-check, diputuskan di
sini): langkah 1-4 `exports.decide` (APPROVE) dan `exports.retrySync`
jalan di DALAM 1 DB transaction dengan `SELECT ... FOR UPDATE` di baris
`customers` itu. Begitu lock didapat, cek ulang `sap_sync_status` HARUS
masih di state yang valid buat aksi ini (`PENDING_APPROVAL` buat
approve pertama; `SYNC_FAILED`/`DRY_RUN` buat retry) -- kalau sudah
`SYNCING` (lagi diproses request lain) atau sudah `SYNCED`, tolak
langsung (409) tanpa panggil gateway. Set `sap_sync_status='SYNCING'`
+ increment `noo_sync_attempts` + commit SEBELUM panggil gateway
(supaya request kedua yang nyusul lihat `SYNCING` bukan state lama) --
baru setelah respons gateway balik, transaction KEDUA nulis status
akhir (`SYNCED`/`DRY_RUN`/`SYNC_FAILED`). Ini yang bikin klik
dobel/retry-bersamaan gak mungkin dapet 2 `Idempotency-Key` beda buat
operasi yang sama -- anti-goal "jangan dobel BP" jadi beneran dijamin
skema, bukan cuma konvensi penamaan key.

**Alur `exports.decide` action=APPROVE** (role: `PLAN_WRITER_ROLES`,
scoped `resolveSubordinateUserIds`/`ownerWhere` sama pola visit-plan;
`exports.retrySync` pakai role+scope YANG SAMA PERSIS -- ini aksi
nulis-ke-SAP, bukan buat `FIELD_ROLES` submitter):
1. Blok keras (400) kalau `channel.sap_group_code` NULL ("channel belum
   dipetakan ke SAP, hubungi admin") atau submitter
   `user.sap_slpcode` NULL ("akun sales belum ada SlpCode SAP, hubungi
   admin").
2. Susun payload BP dari kolom `Customer` + relasi (`name, groupCode:
   channel.sap_group_code, phone, shipTo/billTo` dari `address`, `udf:
   {U_IDU_CC_CHANNEL: channel.code, U_IDU_CC_GRPCUST: customerGroup.code,
   U_IDU_CC_SALESMAN: submitter.sap_slpcode, U_IDU_AREA: area.code}`).
   **Beda level risiko sengaja**: `groupCode` (top-level, field WAJIB
   yang SAP validasi ketat lawan daftar resmi `GET /sap/customer-groups`)
   sumbernya `channel.sap_group_code` yang SUDAH di-hard-block (poin 1)
   -- ini yang paling berisiko kalau salah, sudah dijaga. `U_IDU_CC_GRPCUST`
   dan `U_IDU_AREA` cuma UDF metadata (SAP gak validasi isinya lawan
   daftar apa pun -- gak ada `GET /sap/areas` yang ditemukan), jadi
   `customerGroup.code`/`area.code` SFA dikirim apa adanya TANPA kolom
   mapping baru (beda dari channel) -- kalau ternyata konvensinya beda
   dari ekspektasi SAP, akibatnya cuma metadata/tag kurang pas, bukan BP
   gagal/salah grouping. Tetap masuk cek dry-run sebelum go-live (lihat
   "What's left to the builder").
3. Naikkan `noo_sync_attempts`, `Idempotency-Key =
   noo-${customerId}-attempt-${attempt}`.
4. Panggil `sapGateway.createBusinessPartner(...)`, catat SETIAP hasil
   ke `noo_sync_logs`.
5. Sukses & bukan dry-run -> `sap_sync_status='SYNCED'`, `card_code` =
   nilai final dari SAP (biasanya sama kandidat, kecuali sempat bump),
   `sap_group_code` = yang dipakai, `noo_decided_by/at` diisi.
6. Sukses tapi `dryRun:true` -> `sap_sync_status='DRY_RUN'`,
   `noo_decided_by/at` tetap diisi (keputusan approve-nya sudah final,
   cuma sync-nya belum beneran) -- Supervisor/admin lihat peringatan,
   bisa "Retry Sync" kapan saja setelah toggle gateway nyala.
7. Gagal, dicurigai CardCode bentrok (heuristik: builder tentukan dari
   `sap.code`/`sap.message`, lihat "What's left to the builder") dan
   `attempt < MAX_CODE_ATTEMPTS` -> generate kandidat baru (attempt+1),
   ulangi langkah 3-4 otomatis dalam request yang sama.
8. Gagal sebab lain, atau bentrok tapi attempt habis -> `sap_sync_status
   ='SYNC_FAILED'`, `noo_decided_by/at` tetap diisi (approve-nya tetap
   valid, cuma sync gagal) -- pesan error (termasuk `requestId` gateway)
   dikembalikan ke Supervisor buat dilaporkan/di-retry.

**Alur `exports.decide` action=REJECT**: `sap_sync_status='REJECTED'`,
`noo_rejected_reason`, `noo_decided_by/at` -- tidak ada panggilan
gateway.

**Alur `exports.retrySync`**: cuma valid kalau `sap_sync_status` lagi
`SYNC_FAILED` atau `DRY_RUN` (approve sudah pernah terjadi) -- ulangi
langkah 2-8 di atas, TANPA minta approve ulang.

## Constraints (ringkas, nilai pasti dari recon di atas)

- Semua panggilan gateway cuma dari Backend; mobile/sfa-web tidak pernah
  pegang `SAP_GATEWAY_API_KEY`.
- `Idempotency-Key` wajib di setiap POST tulis -- dibangun dari
  `noo_sync_attempts`, bukan timestamp/random (supaya klik dobel pada
  attempt yang sama aman, bukan malah bikin key baru tiap klik).
- `groupCode` yang dikirim harus salah satu dari daftar resmi
  `GET /sap/customer-groups` (100/102/103/104/105/106/107/108).
- Kolom baru yang nunjuk ke `users(id)`/`customers(id)` pakai FK polos
  (tanpa cascade), ikut pola `fk_excel_uploads_user`/`fk_attendance_user`
  yang sudah ada -- BUKAN "tanpa FK" seperti draft awal dokumen ini.
- Tidak ada job/cron -- semua sync jalan inline di request HTTP approve
  atau retry-sync.
- `card_code` unique di tabel `customers`, tapi NULL dibiarkan banyak
  (customer lama/belum NOO).
- Timeout HTTP client ke gateway: 15 detik per panggilan. Wall-time
  maksimal 1 request approve = `MAX_CODE_ATTEMPTS` x 15 detik (loop
  retry CardCode-bentrok jalan berurutan dalam request yang sama) --
  builder cek timeout reverse-proxy/load-balancer produksi masih muat
  durasi ini, naikkan kalau mepet.
- `exports.decide` (approve) dan `exports.retrySync` WAJIB pakai row
  lock (`SELECT ... FOR UPDATE`) + state `SYNCING` transient sebelum
  panggil gateway -- lihat "Concurrency guard" di atas. Tanpa ini,
  idempotency key per-attempt gak menjamin apa-apa kalau 2 request
  concurrent.

## What's left to the builder

- **Validasi mapping UDF ke SAP beneran** -- field `U_IDU_CC_CHANNEL/
  CC_GRPCUST/CC_SALESMAN/AREA` diasumsikan dari satu sampel GET BP;
  sebelum approve pertama kali di produksi, jalankan SATU `POST
  /sap/business-partners` dummy (manfaatkan toggle dry-run gateway biar
  aman) dan cek hasil `dryRun.payload`/log, sesuaikan mapping kalau beda
  dari ekspektasi SAP admin.
- **Heuristik deteksi "CardCode sudah dipakai"** dari respons gateway --
  belum ada sampel error asli (sengaja gak dites biar gak nulis BP
  beneran). Builder perlu trigger 1 collision sungguhan (lewat dry-run)
  buat lihat bentuk persis `sap.code`/`sap.message`, baru kunci
  heuristiknya. Sampai itu jelas, treat semua `SAP_BUSINESS_ERROR` 422
  yang BUKAN collision sebagai `SYNC_FAILED` langsung (jangan asal
  retry).
- Query param/paging buat `GET /api/noo` (list antrean) -- ikuti pola
  list endpoint lain di project (lihat `visitPlan.controller.js`
  `exports.getAll` sebagai acuan gaya).
- Exact field mana di `PUT /api/users/:id` (atau endpoint sejenis) yang
  perlu diperluas buat set `sap_slpcode` -- cek controller user yang
  ada, tambah field kalau whitelist-nya ketat.
- Pilihan `axios` vs `fetch` native buat `sapGateway.service.js` --
  ikuti keputusan yang sama dipakai `fileGateway.service.js` (konsisten,
  bukan keputusan baru).
- UI mobile/sfa-web (form NOO, layar approve/reject, badge status, tombol
  retry) -- pakai mockup `A8tmoZp8M4xQ7G7jZyrpRG` sebagai starting point.
- Unit test `sapCardCode.util.js` (pure, gampang) dan
  `sapGateway.service.js` (mock HTTP, jangan panggil gateway sungguhan).
