# NOO → SAP Business Partner Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sales/SPG/MD submit NOO (New Outlet Order) lewat endpoint baru; Supervisor approve memicu sinkron ke SAP Gateway yang bikin BusinessPartner; sukses isi `card_code` SAP di baris `customers` yang sama.

**Architecture:** Satu endpoint NOO baru (`/api/noo`), terpisah dari `customer.controller.js` yang sudah ada tapi memakai ulang `validateCreatePayload`-nya. NOO bikin baris `customers` langsung (`sap_sync_status='PENDING_APPROVAL'`). Approve = 1 request HTTP sinkron: row-lock transaksi -> validasi mapping (channel/SlpCode) -> panggil `sapGateway.service.js` (HTTP client tipis, native `fetch`, mirror `fileGateway.service.js`) -> simpan hasil. Tidak ada job/cron -- semua inline.

**Tech Stack:** Node.js/Express, Sequelize (MySQL), `node:test` + `node:assert` (unit `tests/unit/*.test.js`, e2e HTTP `tests/e2e/*.test.js` lewat `npm run dev` yang sudah jalan).

**Spec:** `docs/superpowers/specs/2026-12-28-noo-sap-sync-design.md`

## Global Constraints

- Gateway base `https://sapgw-api.app.ksp.co.id/v1/sap`, header wajib `X-Api-Key` dari env `SAP_GATEWAY_API_KEY` (BARU, jangan reuse `FILE_GATEWAY_API_KEY`). Base URL dari env `SAP_GATEWAY_BASE_URL`.
- `POST /sap/business-partners` minimum wajib: `cardCode, name, groupCode`. `groupCode` harus salah satu dari `100,102,103,104,105,106,107,108`.
- Setiap POST tulis ke gateway WAJIB header `Idempotency-Key`, format persis `noo-${customerId}-attempt-${attemptNumber}` (`attemptNumber` = nilai `noo_sync_attempts` SETELAH increment).
- Respons gateway `{dryRun: true, ...}` TIDAK PERNAH jadi `sap_sync_status='SYNCED'`.
- `sap_sync_status` ENUM, nilai PERSIS ini dan tidak ada yang lain: `NOT_SYNCED, PENDING_APPROVAL, REJECTED, SYNCING, SYNC_FAILED, DRY_RUN, SYNCED`. Default `NOT_SYNCED`.
- `MAX_CODE_ATTEMPTS = 3` -- didefinisikan ulang secara lokal di modul yang butuh (mirror nilai yang sudah ada di `customer.controller.js:238`, JANGAN diimpor lintas modul untuk satu konstanta).
- Timeout HTTP client ke gateway: 15000 ms per panggilan (`AbortSignal.timeout(15000)`, mirror pola `fileGateway.service.js`).
- Tidak ada job/cron. Semua panggilan gateway inline di handler HTTP approve/retry-sync.
- Row-lock WAJIB sebelum panggil gateway: pakai ulang `db.transaction(withShortLockWait(async (t) => {...}))` + `Customer.findByPk(id, {transaction: t, lock: t.LOCK.UPDATE})` + `isLockConflictError(err)` dari `src/utils/lock.util.js` (SUDAH ADA, jangan tulis ulang).
- Role submit NOO: `FIELD_ROLES` (`src/utils/access.util.js`). Role approve/reject/retry-sync: `PLAN_WRITER_ROLES`, discoped lewat `resolveSubordinateUserIds(req.user)` + `ownerWhere(ids, 'noo_submitted_by')` (SUDAH ADA, pola sama visit-plan).
- Kolom baru yang menunjuk `users(id)`/`customers(id)` pakai `FOREIGN KEY ... REFERENCES table(id)` polos, TANPA `ON DELETE CASCADE` (mirror `fk_excel_uploads_user`, `fk_attendance_user`).
- Migration file baru lanjut nomor: `034`, `035`, `036`, `037` (file terakhir sekarang `033-add-index-visit-plan-id-to-visits.sql`). Tidak ada runner migration -- WAJIB diterapkan manual ke DB development SEBELUM lanjut task yang butuh kolom itu, dan ke DB produksi terpisah nanti (di luar plan ini).
- `.env.example` dapat 2 baris baru: `SAP_GATEWAY_BASE_URL=` dan `SAP_GATEWAY_API_KEY=` (KOSONG -- jangan pernah menaruh API key asli di file yang di-commit).
- Panggilan gateway sungguhan (approve yang benar-benar sukses sinkron ke SAP) TIDAK dites otomatis di e2e -- lihat Task 6 dan "What's left to the builder" di spec: butuh 1 verifikasi manual pakai toggle dry-run gateway sebelum fitur ini dipakai produksi.
- **Badan test yang di dokumen ini cuma berisi komentar (misal `test('...', async () => { // assert status 201... })`) adalah ARAHAN, bukan kode final** -- setiap badan test yang dikirim implementer WAJIB berisi `assert.*` sungguhan yang menegakkan persis apa yang disebut komentarnya. Test dengan badan kosong/cuma komentar (tidak menegaskan apa pun) adalah cacat, bukan langkah yang selesai.

## Review Focus

- **Klik approve dobel / approve dan retry-sync nyaris bersamaan pada baris yang sama bikin 2 `Idempotency-Key` beda -> 2 BusinessPartner di SAP.** Row-lock + state `SYNCING` transient (Task 6) harus benar-benar mencegah ini, bukan cuma nama variabel yang kelihatan aman.
- **2 NOO dengan nama toko mirip + area sama menghasilkan kandidat `card_code` lokal yang SAMA** (algoritma deterministik) -- submit kedua harus otomatis bump ke urutan berikutnya, bukan gagal 500 (Task 4).
- **Respons gateway `dryRun: true` pada approve ter-interpretasi sebagai sukses** dan salah tandai `SYNCED` -- harus selalu jadi `DRY_RUN`, tidak pernah `SYNCED` (Task 6).
- **Approve diterima walau `channel.sap_group_code` atau `submitter.sap_slpcode` NULL**, bikin payload SAP dengan `groupCode`/UDF kosong/salah dan ketahuannya belakangan di SAP, bukan di SFA -- harus 400 keras SEBELUM panggilan gateway (Task 6).
- **Gateway timeout/connection error saat approve bikin row nyangkut selamanya di `SYNCING`** (kalau error gateway tidak ketangkep) alih-alih balik ke `SYNC_FAILED` yang bisa di-retry manual (Task 6).

---

## File Structure

Create:
- `migrations/034-add-noo-sap-fields-to-customers.sql`
- `migrations/035-add-sap-group-code-to-channels.sql`
- `migrations/036-add-sap-slpcode-to-users.sql`
- `migrations/037-create-noo-sync-logs.sql`
- `src/models/nooSyncLog.model.js`
- `src/utils/sapCardCode.util.js`
- `tests/unit/sapCardCode.util.test.js`
- `src/services/sapGateway.service.js`
- `tests/unit/sapGateway.service.test.js`
- `src/controllers/noo.controller.js`
- `tests/unit/noo.controller.test.js`
- `src/routes/noo.routes.js`
- `tests/e2e/noo-create.test.js`
- `tests/e2e/noo-decide.test.js`
- `tests/e2e/channel-update.test.js`

Modify:
- `src/models/customer.model.js` -- tambah field baru dari migration 034.
- `src/models/channel.model.js` -- tambah `sap_group_code`.
- `src/models/user.model.js` -- tambah `sap_slpcode`.
- `src/routes/channel.routes.js:114,118-121` -- destructure + tulis `sap_group_code` di `PUT /:id`.
- `src/routes/user.routes.js:955-973,1142-1152` -- destructure + tulis `sap_slpcode` di `PUT /:id`.
- `src/app.js` (dekat baris 42-43) -- mount `/api/noo`.
- `.env.example` -- 2 baris env baru.
- `tests/e2e/user-management.test.js` -- 1 test baru (round-trip `sap_slpcode`).

---

### Task 1: Migration + model -- field SAP di customers/channels/users + tabel noo_sync_logs

**Files:**
- Create: `migrations/034-add-noo-sap-fields-to-customers.sql`
- Create: `migrations/035-add-sap-group-code-to-channels.sql`
- Create: `migrations/036-add-sap-slpcode-to-users.sql`
- Create: `migrations/037-create-noo-sync-logs.sql`
- Create: `src/models/nooSyncLog.model.js`
- Modify: `src/models/customer.model.js`
- Modify: `src/models/channel.model.js`
- Modify: `src/models/user.model.js`

**Interfaces:**
- Produces: kolom `customers.card_code, customers.sap_group_code, customers.sap_sync_status, customers.noo_submitted_by, customers.noo_submitted_at, customers.noo_decided_by, customers.noo_decided_at, customers.noo_rejected_reason, customers.noo_sync_attempts`; `channels.sap_group_code`; `users.sap_slpcode`; tabel `noo_sync_logs` lewat model `NooSyncLog` (dipakai Task 6).

- [ ] **Step 1: Tulis `migrations/034-add-noo-sap-fields-to-customers.sql`**

```sql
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
```

- [ ] **Step 2: Tulis `migrations/035-add-sap-group-code-to-channels.sql`**

```sql
ALTER TABLE channels
    ADD COLUMN sap_group_code INT NULL;
```

- [ ] **Step 3: Tulis `migrations/036-add-sap-slpcode-to-users.sql`**

```sql
ALTER TABLE users
    ADD COLUMN sap_slpcode VARCHAR(20) NULL;
```

- [ ] **Step 4: Tulis `migrations/037-create-noo-sync-logs.sql`**

```sql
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
```

- [ ] **Step 5: Terapkan keempat migration ke DB development**

Jalankan isi keempat file di atas (urut 034 -> 037) lewat MySQL client ke database yang dipakai `npm run dev` lokal. Verifikasi: `DESCRIBE customers;` menunjukkan 9 kolom baru, `DESCRIBE channels;`/`DESCRIBE users;` menunjukkan 1 kolom baru masing-masing, `SHOW TABLES LIKE 'noo_sync_logs';` mengembalikan 1 baris.

- [ ] **Step 6: Tambah field baru di `src/models/customer.model.js`**

Tambahkan ke objek atribut `db.define('Customer', {...})` yang sudah ada (sejajar field existing, SEBELUM objek opsi kedua `{tableName: 'customers', timestamps: false}`): `card_code: DataTypes.STRING, sap_group_code: DataTypes.INTEGER, sap_sync_status: DataTypes.ENUM('NOT_SYNCED','PENDING_APPROVAL','REJECTED','SYNCING','SYNC_FAILED','DRY_RUN','SYNCED'), noo_submitted_by: DataTypes.INTEGER, noo_submitted_at: DataTypes.DATE, noo_decided_by: DataTypes.INTEGER, noo_decided_at: DataTypes.DATE, noo_rejected_reason: DataTypes.TEXT, noo_sync_attempts: DataTypes.INTEGER`.

- [ ] **Step 7: Tambah `sap_group_code: DataTypes.INTEGER` di `src/models/channel.model.js`**

- [ ] **Step 8: Tambah `sap_slpcode: DataTypes.STRING` di `src/models/user.model.js`**

- [ ] **Step 9: Buat `src/models/nooSyncLog.model.js`**

Mirror gaya `src/models/customer.model.js` persis (`db.define('NooSyncLog', {...}, {tableName: 'noo_sync_logs', timestamps: false})`). Atribut: `id` (PK autoincrement), `customer_id: DataTypes.INTEGER`, `attempt_number: DataTypes.INTEGER`, `request_payload: DataTypes.JSON`, `response_status: DataTypes.INTEGER`, `response_body: DataTypes.JSON`, `sap_code: DataTypes.STRING`, `sap_message: DataTypes.TEXT`, `gateway_request_id: DataTypes.STRING`, `created_at: DataTypes.DATE`.

- [ ] **Step 10: Verifikasi lewat Node REPL/skrip sekali-jalan**

Jalankan `node -e "require('./src/models/relations'); const Customer = require('./src/models/customer.model'); Customer.findOne().then(c => console.log(Object.keys(c?.dataValues || {})))"` dari `Backend/` -- pastikan tidak error dan daftar kolom memuat field baru.

- [ ] **Step 11: Commit**

```bash
git add migrations/034-add-noo-sap-fields-to-customers.sql migrations/035-add-sap-group-code-to-channels.sql migrations/036-add-sap-slpcode-to-users.sql migrations/037-create-noo-sync-logs.sql src/models/customer.model.js src/models/channel.model.js src/models/user.model.js src/models/nooSyncLog.model.js
git commit -m "feat: skema NOO -- field SAP di customers/channels/users + tabel noo_sync_logs"
```

---

### Task 2: `sapCardCode.util.js` -- generate kandidat CardCode SAP

**Files:**
- Create: `src/utils/sapCardCode.util.js`
- Test: `tests/unit/sapCardCode.util.test.js`

**Interfaces:**
- Produces: `generateCandidateCardCode({storeName, areaCode, attempt}) -> string` -- dipakai Task 4 (create) dan Task 6 (approve, bump saat bentrok SAP).

- [ ] **Step 1: Tulis test**

```js
const { test, describe } = require('node:test')
const assert = require('node:assert')
const { generateCandidateCardCode } = require('../../src/utils/sapCardCode.util')

describe('generateCandidateCardCode', () => {
  test('3 huruf dari nama toko + area + urutan 001 di attempt 0', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'WARUNG BUDI JAYA', areaCode: 'JKT', attempt: 0 }),
      'BUDJKT001'
    )
  })
  test('skip kata umum TOKO/WARUNG/UD/CV/PT sebelum ambil 3 huruf', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'TOKO SEJAHTERA', areaCode: 'BDG', attempt: 0 }),
      'SEJBDG001'
    )
  })
  test('attempt naik -> urutan 3 digit naik', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'BUDI JAYA', areaCode: 'JKT', attempt: 2 }),
      'BUDJKT003'
    )
  })
  test('nama toko kependekan (<3 huruf efektif) -> huruf dipad X', () => {
    assert.strictEqual(
      generateCandidateCardCode({ storeName: 'CV AB', areaCode: 'JKT', attempt: 0 }),
      'ABXJKT001'
    )
  })
})
```

- [ ] **Step 2: Jalankan test, pastikan gagal** (`npm test -- tests/unit/sapCardCode.util.test.js` atau `node --test tests/unit/sapCardCode.util.test.js`) -- gagal dengan "Cannot find module".

- [ ] **Step 3: Implementasi `generateCandidateCardCode({storeName, areaCode, attempt}) -> string` di `src/utils/sapCardCode.util.js`**

Kata umum yang di-skip (case-insensitive, token utuh): `TOKO, WARUNG, UD, CV, PT`. Ambil 3 huruf pertama (huruf A-Z saja, buang spasi/simbol) dari token pertama yang BUKAN kata umum; kalau hasilnya <3 huruf, pad pakai `X`. Urutan = `attempt + 1`, di-pad `String(attempt + 1).padStart(3, '0')`. Hasil akhir: `${3huruf}${areaCode}${urutan}`, semua upper-case.

- [ ] **Step 4: Jalankan test, pastikan lolos.**

- [ ] **Step 5: Commit**

```bash
git add src/utils/sapCardCode.util.js tests/unit/sapCardCode.util.test.js
git commit -m "feat: generateCandidateCardCode -- kandidat CardCode SAP buat NOO"
```

---

### Task 3: `sapGateway.service.js` -- HTTP client ke SAP Gateway

**Files:**
- Create: `src/services/sapGateway.service.js`
- Test: `tests/unit/sapGateway.service.test.js`

**Interfaces:**
- Consumes: env `SAP_GATEWAY_BASE_URL`, `SAP_GATEWAY_API_KEY`.
- Produces: `createBusinessPartner(payload, {idempotencyKey, clientUser, clientRef}) -> Promise<{ok: boolean, dryRun: boolean, status: number, data: object|null, error: {code, message, sap?}|null, requestId: string|null}>`, `class SapGatewayError extends Error` (dipakai Task 6 buat bedain error jaringan/timeout vs error bisnis).

- [ ] **Step 1: Tulis test** (mirror persis pola `tests/unit/fileGateway.service.test.js`, pakai `t.mock.method(globalThis, 'fetch', ...)`)

```js
const { test, describe } = require('node:test')
const assert = require('node:assert')

describe('sapGateway.service', () => {
  test('createBusinessPartner: sukses, kirim header wajib, balas {ok:true, dryRun:false, data}', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    let headerDikirim
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      headerDikirim = opts.headers
      assert.strictEqual(url, 'https://gw.test/v1/sap/business-partners')
      assert.strictEqual(opts.method, 'POST')
      return new Response(JSON.stringify({ cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 }), { status: 201 })
    })
    const { createBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await createBusinessPartner(
      { cardCode: 'ABCJKT001', name: 'TOKO A', groupCode: 102 },
      { idempotencyKey: 'noo-1-attempt-1', clientUser: 'budi', clientRef: 'NOO-1' }
    )
    assert.strictEqual(headerDikirim['X-Api-Key'], 'sgw_test')
    assert.strictEqual(headerDikirim['Idempotency-Key'], 'noo-1-attempt-1')
    assert.strictEqual(headerDikirim['X-Client-User'], 'budi')
    assert.strictEqual(headerDikirim['X-Client-Ref'], 'NOO-1')
    assert.strictEqual(hasil.ok, true)
    assert.strictEqual(hasil.dryRun, false)
    assert.strictEqual(hasil.data.cardCode, 'ABCJKT001')
  })

  test('createBusinessPartner: dryRun:true pada body -> hasil.dryRun true, ok true', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ dryRun: true, payload: { cardCode: 'ABCJKT001' } }), { status: 200 }))
    const { createBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await createBusinessPartner({ cardCode: 'ABCJKT001', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' })
    assert.strictEqual(hasil.dryRun, true)
    assert.strictEqual(hasil.ok, true)
  })

  test('createBusinessPartner: error bisnis (400/409/422/429/502/503) -> ok:false, error terisi, TIDAK throw', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    t.mock.method(globalThis, 'fetch', async () =>
      new Response(JSON.stringify({ code: 'SAP_BUSINESS_ERROR', message: 'gagal', requestId: 'r1', sap: { code: '-5002', message: 'CardCode exists' } }), { status: 422 }))
    const { createBusinessPartner } = require('../../src/services/sapGateway.service')
    const hasil = await createBusinessPartner({ cardCode: 'x', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' })
    assert.strictEqual(hasil.ok, false)
    assert.strictEqual(hasil.status, 422)
    assert.strictEqual(hasil.error.code, 'SAP_BUSINESS_ERROR')
    assert.strictEqual(hasil.error.sap.code, '-5002')
    assert.strictEqual(hasil.requestId, 'r1')
  })

  test('createBusinessPartner: network error/timeout -> throw SapGatewayError', async (t) => {
    process.env.SAP_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.SAP_GATEWAY_API_KEY = 'sgw_test'
    const { createBusinessPartner, SapGatewayError } = require('../../src/services/sapGateway.service')
    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed') })
    await assert.rejects(
      () => createBusinessPartner({ cardCode: 'x', name: 'x', groupCode: 102 }, { idempotencyKey: 'k' }),
      SapGatewayError
    )
  })
})
```

- [ ] **Step 2: Jalankan test, pastikan gagal** (modul belum ada).

- [ ] **Step 3: Implementasi `src/services/sapGateway.service.js`**

Mirror struktur `src/services/fileGateway.service.js`: `class SapGatewayError extends Error {}`, `baseUrl()`/`apiKey()` baca `process.env` tiap panggil (bukan di-cache di top-level module), `TIMEOUT_MS = 15000`. `createBusinessPartner(payload, {idempotencyKey, clientUser, clientRef})`: POST ke `${baseUrl()}/v1/sap/business-partners`, header `X-Api-Key, Idempotency-Key` (wajib), `X-Client-User`/`X-Client-Ref` (cuma kalau diisi, jangan kirim header kosong), `Content-Type: application/json`, `signal: AbortSignal.timeout(TIMEOUT_MS)`. Response non-2xx: parse body JSON sebagai `{code, message, requestId, sap?}`, balikan `{ok:false, dryRun:false, status, data:null, error:{code,message,sap}, requestId}` -- JANGAN throw (ini error bisnis, pemanggil yang putuskan). Response 2xx: parse body; kalau ada `body.dryRun === true`, `{ok:true, dryRun:true, status, data:body.payload||body, error:null, requestId: resHeaders.get('X-Request-Id')||null}`; selain itu `{ok:true, dryRun:false, status, data:body, error:null, requestId}`. Fetch yang throw (TypeError/AbortError jaringan) ditangkap, dibungkus ulang jadi `throw new SapGatewayError(...)`.

- [ ] **Step 4: Jalankan test, pastikan lolos.**

- [ ] **Step 5: Commit**

```bash
git add src/services/sapGateway.service.js tests/unit/sapGateway.service.test.js
git commit -m "feat: sapGateway.service -- HTTP client ke SAP Gateway buat business partner"
```

---

### Task 4: NOO submission -- `noo.controller.js exports.create` + route

**Files:**
- Create: `src/controllers/noo.controller.js`
- Create: `src/routes/noo.routes.js`
- Test: `tests/e2e/noo-create.test.js`

**Interfaces:**
- Consumes: `validateCreatePayload` dari `src/controllers/customer.controller.js` (sudah diekspor, line 1222), `formatCustomerCode` dari `src/utils/customer-code.util.js`, `generateCandidateCardCode` dari Task 2, `FIELD_ROLES` dari `src/utils/access.util.js`, model `Customer`.
- Produces: `exports.create(req, res)` -- route `POST /api/noo`.

- [ ] **Step 1: Buat `src/routes/noo.routes.js` dengan 1 route**

```js
const router = require('express').Router()
const auth = require('../middleware/auth.middleware')
const controller = require('../controllers/noo.controller')

router.post('/', auth, controller.create)

module.exports = router
```

- [ ] **Step 2: Implementasi `exports.create` di `src/controllers/noo.controller.js`**

Guard role: `FIELD_ROLES.includes(req.user.role)`, selain itu 403. Validasi payload pakai `validateCreatePayload(req.body)` (reuse, bukan tulis ulang) -- errors -> 400. Resolve `Area` by `values.areaId` (butuh `area.code` buat CardCode). Generate `code` SFA lewat `formatCustomerCode(...)` dengan retry loop `MAX_CODE_ATTEMPTS` (lokal, nilai 3) PERSIS pola `customer.controller.js:351-...` pada `SequelizeUniqueConstraintError` kolom `code`. DI DALAM loop retry yang SAMA (kombinasikan, bukan 2 loop terpisah): tiap attempt generate juga `card_code` lewat `generateCandidateCardCode({storeName: values.name, areaCode: area.code, attempt})`, lalu `Customer.create({...values, code, card_code, sap_sync_status: 'PENDING_APPROVAL', noo_submitted_by: req.user.id, noo_submitted_at: new Date()})` di dalam `try`; tangkap `SequelizeUniqueConstraintError` pada FIELD `code` ATAU `card_code` (cek `err.fields`/`err.errors[0].path`), attempt+1, ulangi; exhaust `MAX_CODE_ATTEMPTS` -> 500 "gagal generate kode unik, coba lagi". Sukses -> `res.status(201).json(customer)`.

- [ ] **Step 3: Tulis `tests/e2e/noo-create.test.js`** (mirror struktur header `tests/e2e/customer-create.test.js`: `BASE`, `authHeader()`, `before()` cek server hidup)

```js
describe('POST /api/noo', () => {
  test('role FIELD_ROLES (MD) submit NOO -> 201, PENDING_APPROVAL, card_code kebentuk', async () => {
    // POST payload valid (nama unik timestamped, area_id/channel_id/customer_group_id dari fixture yang sudah dipakai customer-create.test.js)
    // assert status 201, body.sap_sync_status === 'PENDING_APPROVAL', body.card_code cocok /^[A-Z0-9]+\d{3}$/
  })

  test('role bukan FIELD_ROLES (SUPERVISOR) -> 403', async () => {})

  test('2 NOO nama toko identik + area sama -> card_code kedua beda (bump urutan)', async () => {
    // POST dua kali dengan name+area_id sama persis, assert res1.body.card_code !== res2.body.card_code
    // dan keduanya match prefix huruf+area yang sama, cuma urutan 3 digit beda
  })
})
```

- [ ] **Step 4: Jalankan e2e** (`npm run dev` di terminal lain, lalu `npm run test:e2e -- tests/e2e/noo-create.test.js` atau sesuai script project) -- pastikan ketiga test lolos.

- [ ] **Step 5: Commit**

```bash
git add src/controllers/noo.controller.js src/routes/noo.routes.js tests/e2e/noo-create.test.js
git commit -m "feat: POST /api/noo -- submit New Outlet Order, auto-generate card_code"
```

---

### Task 5: NOO list + detail -- `exports.getAll`, `exports.getById`

**Files:**
- Modify: `src/controllers/noo.controller.js`
- Modify: `src/routes/noo.routes.js`
- Test: `tests/e2e/noo-create.test.js` (tambah describe block di file yang sama -- list/detail erat kaitannya dengan create yang baru dibuat, bukan file terpisah)

**Interfaces:**
- Consumes: `resolveSubordinateUserIds`, `ownerWhere` dari `src/utils/access.util.js`, `PLAN_WRITER_ROLES`.
- Produces: `exports.getAll(req, res)`, `exports.getById(req, res)` -- route `GET /api/noo`, `GET /api/noo/:id`.

- [ ] **Step 1: Tambah 2 route di `src/routes/noo.routes.js`**

```js
router.get('/', auth, controller.getAll)
router.get('/:id', auth, controller.getById)
```

- [ ] **Step 2: Implementasi `exports.getAll`**

Guard role `PLAN_WRITER_ROLES` (admin lihat semua, Supervisor cuma punya anak buah). `const ids = await resolveSubordinateUserIds(req.user)`, query `Customer.findAll({where: {...ownerWhere(ids, 'noo_submitted_by'), sap_sync_status: {[Op.ne]: 'NOT_SYNCED'}}, order: [['noo_submitted_at', 'DESC']]})`. Filter opsional `req.query.status` (salah satu nilai enum) kalau dikirim.

- [ ] **Step 3: Implementasi `exports.getById`**

Guard role sama. `Customer.findByPk(req.params.id)` -- 404 kalau gak ada atau `sap_sync_status === 'NOT_SYNCED'` (bukan baris NOO). Kalau role bukan unrestricted, cek `ids === null || ids.includes(customer.noo_submitted_by)` -- selain itu 403 (bukan punya sendiri/anak buah).

- [ ] **Step 4: Tambah test di `tests/e2e/noo-create.test.js`**

```js
describe('GET /api/noo', () => {
  test('Supervisor cuma lihat NOO anak buahnya', async () => {})
  test('Administrator lihat semua', async () => {})
})
describe('GET /api/noo/:id', () => {
  test('404 kalau bukan baris NOO (sap_sync_status NOT_SYNCED)', async () => {})
})
```

- [ ] **Step 5: Jalankan e2e, pastikan lolos.**

- [ ] **Step 6: Commit**

```bash
git add src/controllers/noo.controller.js src/routes/noo.routes.js tests/e2e/noo-create.test.js
git commit -m "feat: GET /api/noo, GET /api/noo/:id -- antrean NOO discoped per hierarki"
```

---

### Task 6: Approve/Reject/Retry-sync -- sinkron ke SAP

**Files:**
- Modify: `src/controllers/noo.controller.js`
- Modify: `src/routes/noo.routes.js`
- Test: `tests/unit/noo.controller.test.js`
- Test: `tests/e2e/noo-decide.test.js`

**Interfaces:**
- Consumes: `sapGateway.createBusinessPartner` (Task 3), `generateCandidateCardCode` (Task 2), `withShortLockWait`/`isLockConflictError` dari `src/utils/lock.util.js`, `NooSyncLog` model (Task 1), `PLAN_WRITER_ROLES`/`resolveSubordinateUserIds`/`ownerWhere`.
- Produces: pure helper `buildBusinessPartnerPayload(customer, {channel, area, customerGroup, submitter}) -> object` (diekspor, dites TANPA DB), pure helper `buildIdempotencyKey(customerId, attempt) -> string`, `exports.decide(req, res)` (route `POST /api/noo/:id/decide`, body `{action, reason?}`), `exports.retrySync(req, res)` (route `POST /api/noo/:id/retry-sync`).

- [ ] **Step 1: Tulis unit test pure helpers di `tests/unit/noo.controller.test.js`**

```js
const { test, describe } = require('node:test')
const assert = require('node:assert')
const { buildBusinessPartnerPayload, buildIdempotencyKey } = require('../../src/controllers/noo.controller')

describe('buildIdempotencyKey', () => {
  test('format persis noo-{id}-attempt-{n}', () => {
    assert.strictEqual(buildIdempotencyKey(42, 1), 'noo-42-attempt-1')
  })
})

describe('buildBusinessPartnerPayload', () => {
  test('groupCode dari channel.sap_group_code, UDF dari channel/customerGroup/area/submitter', () => {
    const payload = buildBusinessPartnerPayload(
      { card_code: 'ABCJKT001', name: 'TOKO A', address: 'JL A', phone: '0812' },
      {
        channel: { code: 'GT', sap_group_code: 102 },
        area: { code: 'JKT' },
        customerGroup: { code: 'REG' },
        submitter: { sap_slpcode: 'S001' },
      }
    )
    assert.strictEqual(payload.cardCode, 'ABCJKT001')
    assert.strictEqual(payload.groupCode, 102)
    assert.strictEqual(payload.udf.U_IDU_CC_CHANNEL, 'GT')
    assert.strictEqual(payload.udf.U_IDU_CC_GRPCUST, 'REG')
    assert.strictEqual(payload.udf.U_IDU_CC_SALESMAN, 'S001')
    assert.strictEqual(payload.udf.U_IDU_AREA, 'JKT')
    assert.strictEqual(payload.shipTo[0].street, 'JL A')
  })
})
```

- [ ] **Step 2: Jalankan test, pastikan gagal** (helper belum ada/belum diekspor).

- [ ] **Step 3: Implementasi `buildIdempotencyKey(customerId, attempt)` dan `buildBusinessPartnerPayload(customer, {channel, area, customerGroup, submitter})`, keduanya diekspor dari `noo.controller.js`**

`buildIdempotencyKey` -- string interpolation persis `noo-${customerId}-attempt-${attempt}`. `buildBusinessPartnerPayload` -- murni (tidak query DB), kembalikan object sesuai shape `POST /sap/business-partners` (lihat spec bagian Gateway API): `{cardCode: customer.card_code, name: customer.name, groupCode: channel.sap_group_code, phone: customer.phone, shipTo: [{code: customer.card_code, street: customer.address, country: 'ID'}], billTo: [sama], udf: {U_IDU_CC_CHANNEL: channel.code, U_IDU_CC_GRPCUST: customerGroup.code, U_IDU_CC_SALESMAN: submitter.sap_slpcode, U_IDU_AREA: area.code}}`.

- [ ] **Step 4: Jalankan test, pastikan lolos.**

- [ ] **Step 5: Tambah 2 route di `src/routes/noo.routes.js`**

```js
router.post('/:id/decide', auth, controller.decide)
router.post('/:id/retry-sync', auth, controller.retrySync)
```

- [ ] **Step 6: Implementasi `exports.decide` di `src/controllers/noo.controller.js`**

Guard role `PLAN_WRITER_ROLES`. Body `{action: 'APPROVE'|'REJECT', reason}` -- `action` di luar 2 nilai itu -> 400.

`action==='REJECT'`: transaksi sederhana (gak perlu row-lock panjang, gak ada panggilan gateway) -- `Customer.update({sap_sync_status: 'REJECTED', noo_rejected_reason: reason, noo_decided_by: req.user.id, noo_decided_at: new Date()}, {where: {id, sap_sync_status: 'PENDING_APPROVAL'}})` -- `affectedRows === 0` -> 409 "NOO ini sudah diproses atau tidak ditemukan".

`action==='APPROVE'`: `db.transaction(withShortLockWait(async (t) => { const customer = await Customer.findByPk(id, {transaction: t, lock: t.LOCK.UPDATE}); ... }))`. Di dalam transaksi: kalau tidak ada / `sap_sync_status !== 'PENDING_APPROVAL'` -> balikan penanda gagal (409, SAMA pola `wouldRemoveLastActiveAdministrator` di `user.routes.js` yang mengembalikan `{status, message}` dari dalam transaksi lalu dicek di luar). Resolve `channel`/`area`/`customerGroup`/`submitter` (`User.findByPk(customer.noo_submitted_by)`) -- kalau `channel.sap_group_code == null` -> 400 "channel belum dipetakan ke SAP, hubungi admin"; kalau `submitter.sap_slpcode == null` -> 400 "akun sales belum ada SlpCode SAP, hubungi admin" (DUA pengecekan ini SEBELUM increment attempt/ubah status -- gagal di sini TIDAK mengubah `sap_sync_status` sama sekali, NOO tetap `PENDING_APPROVAL`, Supervisor bisa approve lagi begitu admin benerin mapping). Lolos kedua cek -> `noo_sync_attempts += 1`, `sap_sync_status = 'SYNCING'`, `noo_decided_by/at` diisi, commit transaksi PERTAMA ini (lepas lock, biar request lain lihat `SYNCING` bukan state lama -- SESUAI spec, bukan 1 transaksi besar yang nahan lock sampai gateway selesai).

SETELAH transaksi pertama commit, DI LUAR transaksi: panggil `sapGateway.createBusinessPartner(buildBusinessPartnerPayload(...), {idempotencyKey: buildIdempotencyKey(customer.id, attempt), clientUser: String(req.user.id), clientRef: `NOO-${customer.id}`})` dibungkus try/catch (catch `SapGatewayError` jaringan). Tulis 1 baris ke `NooSyncLog.create({customer_id, attempt_number: attempt, request_payload: payload, response_status, response_body, sap_code, sap_message, gateway_request_id})` buat SETIAP hasil (sukses/gagal/throw).

Interpretasi hasil (transaksi KEDUA, row-lock lagi, cek `sap_sync_status === 'SYNCING'` sebelum nulis -- guard dari request lain yang entah bagaimana masuk):
- `hasil.ok && !hasil.dryRun` -> `sap_sync_status='SYNCED', card_code=hasil.data.cardCode||kandidat, sap_group_code=channel.sap_group_code`.
- `hasil.ok && hasil.dryRun` -> `sap_sync_status='DRY_RUN'`.
- `!hasil.ok` dan attempt `< MAX_CODE_ATTEMPTS` dan error KEMUNGKINAN collision (heuristik: `hasil.status === 422 && /exist|sudah ada|duplicate/i.test(hasil.error?.sap?.message || hasil.error?.message || '')` -- tandai jelas di komentar kode bahwa heuristik ini BELUM divalidasi lawan error SAP asli, lihat spec "What's left to the builder") -> generate `card_code` baru (`generateCandidateCardCode` attempt+1), balik ke langkah increment attempt + panggil gateway lagi (rekursif/loop, maks `MAX_CODE_ATTEMPTS`).
- `!hasil.ok` sebab lain, atau collision tapi attempt habis, atau `SapGatewayError` (network/timeout) tertangkap -> `sap_sync_status='SYNC_FAILED'`.

Response ke klien: status akhir + pesan error gateway (termasuk `requestId`) kalau gagal.

- [ ] **Step 7: Implementasi `exports.retrySync`**

Guard role sama. Valid cuma kalau `sap_sync_status` SEKARANG `SYNC_FAILED` atau `DRY_RUN` (row-lock + cek ini PERSIS pola approve, tanpa langkah "cek channel/SlpCode lagi" di-skip -- tetap dicek ulang, mapping bisa saja masih belum dibenerin). Jalankan ULANG badan "panggil gateway" yang sama dari `exports.decide` (ekstrak jadi 1 fungsi privat `jalankanSinkronKeSap(customer, {channel, area, customerGroup, submitter}, attemptAwal)` dipakai KEDUA endpoint -- bukan disalin 2x).

- [ ] **Step 8: Tulis `tests/e2e/noo-decide.test.js`** (HANYA jalur yang TIDAK memanggil gateway sungguhan -- lihat Global Constraints)

```js
describe('POST /api/noo/:id/decide', () => {
  test('REJECT -> sap_sync_status REJECTED, tidak ada panggilan gateway', async () => {})
  test('APPROVE dengan channel.sap_group_code NULL -> 400, status TETAP PENDING_APPROVAL', async () => {})
  test('APPROVE dengan submitter.sap_slpcode NULL -> 400, status TETAP PENDING_APPROVAL', async () => {})
  test('role bukan PLAN_WRITER_ROLES -> 403', async () => {})
  test('decide 2x pada NOO yang sama (sudah REJECTED) -> 409', async () => {})
})
```

- [ ] **Step 9: Jalankan e2e, pastikan lolos.**

- [ ] **Step 10: Commit**

```bash
git add src/controllers/noo.controller.js src/routes/noo.routes.js tests/unit/noo.controller.test.js tests/e2e/noo-decide.test.js
git commit -m "feat: approve/reject/retry-sync NOO -- sinkron ke SAP business partner"
```

---

### Task 7: Mapping admin -- `channels.sap_group_code`, `users.sap_slpcode` lewat endpoint existing

**Files:**
- Modify: `src/routes/channel.routes.js:114,118-121`
- Modify: `src/routes/user.routes.js:955-973,1142-1152`
- Create: `tests/e2e/channel-update.test.js`
- Modify: `tests/e2e/user-management.test.js`

**Interfaces:**
- Produces: `PUT /api/channels/:id` terima `sap_group_code`; `PUT /api/users/:id` terima `sap_slpcode`.

- [ ] **Step 1: `src/routes/channel.routes.js` -- destructure + tulis**

Baris 114 `const { code, name } = req.body` jadi `const { code, name, sap_group_code } = req.body`. Baris 118-121 tambah `if (sap_group_code !== undefined) perubahan.sap_group_code = sap_group_code`.

- [ ] **Step 2: `src/routes/user.routes.js` -- destructure + tulis** (endpoint `PUT /:id`, baris ~955-973 dan ~1142-1152)

Destructure (~955-973) tambah `sap_slpcode`. Loop field whitelist (~1142-1152) tambah `'sap_slpcode'` ke array yang sudah ada (`['code','area_id','channel_id','supervisor_id','can_access_web']` -> tambah `'sap_slpcode'`), pakai `nullableUpdate` yang sama persis.

- [ ] **Step 3: Tulis `tests/e2e/channel-update.test.js`** (struktur mirip header `tests/e2e/customer-update.test.js`)

```js
describe('PUT /api/channels/:id', () => {
  test('ADMINISTRATOR set sap_group_code -> tersimpan, round-trip lewat GET', async () => {})
  test('role bukan USER_MANAGER_ROLES -> 403', async () => {})
})
```

- [ ] **Step 4: Tambah 1 test di `tests/e2e/user-management.test.js`** (dekat describe `PUT /api/users/:id` yang sudah ada, baris ~426)

```js
test('sap_slpcode round-trip lewat PUT /api/users/:id', async () => {})
```

- [ ] **Step 5: Jalankan e2e, pastikan lolos.**

- [ ] **Step 6: Commit**

```bash
git add src/routes/channel.routes.js src/routes/user.routes.js tests/e2e/channel-update.test.js tests/e2e/user-management.test.js
git commit -m "feat: admin set sap_group_code (channel) dan sap_slpcode (user) lewat endpoint existing"
```

---

### Task 8: Wiring akhir -- mount route, env, verifikasi manual

**Files:**
- Modify: `src/app.js` (dekat baris 42-43)
- Modify: `.env.example`

- [ ] **Step 1: Mount route di `src/app.js`**

Tambah `app.use('/api/noo', require('./routes/noo.routes'))` di antara baris `app.use('/api/orders', orderRoutes)` dan `app.use('/api/visits', visitRoutes)` (atau posisi berdekatan lain yang masuk akal -- bukan keputusan besar).

- [ ] **Step 2: Tambah 2 baris di `.env.example`**

```
SAP_GATEWAY_BASE_URL=
SAP_GATEWAY_API_KEY=
```

- [ ] **Step 3: Jalankan SELURUH suite** (`npm test` lalu `npm run test:e2e` dengan `npm run dev` jalan) -- pastikan semuanya lolos, termasuk suite lama (regresi).

- [ ] **Step 4: Commit**

```bash
git add src/app.js .env.example
git commit -m "feat: mount /api/noo, tambah env SAP_GATEWAY_* ke .env.example"
```

- [ ] **Step 5: Catat langkah manual yang BELUM otomatis** (bukan kode, dokumentasi tindakan)

Sebelum fitur ini dipakai approve sungguhan di produksi: isi `SAP_GATEWAY_BASE_URL`/`SAP_GATEWAY_API_KEY` asli di `.env` server, pastikan toggle "Tulis ke SAP" di dashboard gateway OFF, lakukan 1 approve NOO dummy, cek hasil `dryRun.payload` di `noo_sync_logs` -- verifikasi `groupCode`/UDF sesuai ekspektasi SAP admin (lihat spec "What's left to the builder"). Baru nyalakan toggle setelah itu dikonfirmasi benar.
