# Migrasi Foto ke File Gateway (OBS) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pindahkan upload foto baru (attendance, visit-activity, product) dari disk lokal server ke file gateway privat (`s3api.ksp.co.id`, di depan Huawei OBS), migrasikan foto lama yang ada, dan jaga klien (mobile+sfa-web) tetap bisa menampilkan foto lewat signed link sementara yang di-resolve backend saat serialize response.

**Architecture:** Backend jadi klien HTTP tipis dari gateway (`fetch` native, bukan OBS SDK). Upload: validasi bisnis dulu, baru panggil gateway paling akhir — kalau gateway gagal/tidak dikonfigurasi, fallback otomatis ke disk lokal (perilaku lama, dipertahankan sebagai jalan darurat, bukan dihapus). Baca: backend resolve signed link batch tepat sebelum `res.json(...)`, DB cuma simpan id gateway (atau path lokal kalau fallback dipakai). Klien (mobile/sfa-web) tinggal pakai URL yang dikasih backend apa adanya, fallback prefix `UPLOADS_ORIGIN` kalau masih format lama.

**Tech Stack:** Node.js/Express/Sequelize (Backend), `fetch`/`FormData`/`Blob` native Node 22 (tidak ada dependency baru), React Native/Expo (mobile), Next.js (sfa-web).

**Spec:** `docs/superpowers/specs/2026-12-23-photo-storage-gateway-design.md`

## Global Constraints

- Semua panggilan gateway (`X-Api-Key`) HANYA dari Backend; mobile/sfa-web tidak pernah melihat key atau memanggil gateway langsung.
- `public` selalu `false` saat upload ke gateway.
- Simpan HANYA `id` gateway ke DB (field `TEXT` yang sudah ada, tidak ada migration schema) — tidak pernah simpan signed URL.
- `upload.middleware.js` (disk, dipakai visit-plans Excel import via `XLSX.readFile(req.file.path)`) **tidak disentuh sama sekali**. Semua perubahan upload foto pakai middleware/service BARU.
- `s3Storage.service.js` (Excel Uploader, bucket/kredensial `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` terpisah) **tidak disentuh**. Env var baru pakai nama BEDA: `FILE_GATEWAY_BASE_URL`, `FILE_GATEWAY_API_KEY`.
- **Local dev TIDAK mengisi `FILE_GATEWAY_*` di `.env`** — ini yang membuat seluruh suite `tests/e2e/*` dan `tests/unit/*` yang sudah ada (attendance, product, visit-activity) lolos TANPA diubah: tanpa env itu, `storePhoto` langsung pakai jalur fallback disk lokal (perilaku identik sama sekarang), jadi hasilnya tetap `/uploads/<file>` seperti sebelum migrasi ini. Env itu HANYA diisi di server produksi (langkah operasional manual via SSH, bukan bagian dari task kode).
- **Konvensi wajib di semua controller**: modul `fileGateway.service.js` dan `photoUpload.util.js` di-require sebagai NAMESPACE OBJECT (`const fileGateway = require('../services/fileGateway.service')`, dipanggil `fileGateway.uploadFile(...)`), BUKAN didestructure di top-level (`const { uploadFile } = require(...)`) — destructure menangkap referensi fungsi asli dan bikin `node:test`'s `mock.method(fileGateway, 'uploadFile', ...)` tidak bisa menggantikannya saat test. Ini yang membuat test attendance/product/visit-activity bisa mensimulasikan "gateway gagal" secara deterministik tanpa jaringan sungguhan.
- Asumsi Node >= 18 (fetch/FormData/Blob global) — sudah dipenuhi (`express@^5` butuh itu, server lokal terverifikasi Node v22).
- Urutan field multipart upload ke gateway WAJIB `category` sebelum `file` (gateway balas 400 `INVALID_CATEGORY` kalau salah urutan) — native `FormData.append` mempertahankan urutan insersi, jadi cukup append `category` duluan.

## Review Focus

- Product `photo_url` berisi URL eksternal manual (`http(s)://...`, lewat form web) — tidak boleh pernah dikirim ke gateway (baik buat resolve maupun delete), harus lolos apa adanya. (Task 2, Task 6)
- `resolveLinks` batch balikin id yang ada di `missing` — field terkait harus jadi `null` di response, BUKAN tetap nongol sebagai raw id gateway yang tidak bisa dipakai jadi src gambar. (Task 2, Task 5/6/7)
- Upload ke gateway gagal (network error/timeout) saat checkIn/checkOut/product create-update/visit-activity create — aksi bisnisnya harus TETAP SUKSES lewat fallback disk lokal, bukan 500 ke klien. (Task 3, Task 5/6/7)
- Activity dengan NOL field bertipe PHOTO — `create` visit-activity harus jalan tanpa satu pun panggilan gateway/disk (regresi dari refactor validalidate-lalu-upload). (Task 7)
- Mode `--dry-run` script migrasi tidak boleh menulis apa pun (DB tidak berubah, gateway tidak menerima upload, file lokal tidak terhapus) walau tetap melaporkan hitungan akurat. (Task 8)

---

## File Structure

- `src/services/fileGateway.service.js` — **baru**. Klien HTTP tipis ke gateway (`uploadFile`, `resolveLinks`, `deleteFile`).
- `src/utils/photoValue.util.js` — **baru**. Klasifikasi nilai foto (`external`/`legacy_local`/`gateway_id`/`empty`) + helper batch resolve.
- `src/utils/photoUpload.util.js` — **baru**. `storePhoto(...)` — coba gateway, fallback disk kalau gagal/tidak dikonfigurasi.
- `src/middleware/photoFileFilter.util.js` — **baru**. `fileFilter` multer disalin dari `upload.middleware.js` (dipakai dua middleware).
- `src/middleware/uploadMemory.middleware.js` — **baru**. Multer `memoryStorage()`, dipakai attendance/visit-activity/product.
- `src/middleware/upload.middleware.js` — **modify**. Import `fileFilter` dari file util baru, storage tetap disk, TIDAK ADA perubahan perilaku.
- `src/controllers/attendance.controller.js` — **modify**. `checkIn`/`checkOut` pakai `storePhoto`; `getToday`/`getAll`/`getReport` resolve link sebelum respons.
- `src/controllers/product.controller.js` — **modify**. `create`/`update` pakai `storePhoto`; `getAll` resolve link; `hapusFotoLama` dual-path (lokal unlink ATAU gateway delete).
- `src/controllers/visitActivity.controller.js` — **modify**. `validateDanSusunFieldValues` dipecah (tetap sinkron/murni, PHOTO jadi `photoUploads` bukan string langsung); `create` upload lewat `storePhoto` setelah validasi; `getAll`/`getByVisit` resolve link (termasuk kolom legacy `photo_url`); `hapusFileFoto` dual-path; `hapusSemuaFile` DIHAPUS (tidak perlu lagi, lihat Task 7).
- `src/routes/attendance.routes.js`, `src/routes/product.routes.js`, `src/routes/visitactivity.routes.js` — **modify**. Ganti import `upload` (disk) jadi `uploadMemory` untuk route yang menerima foto.
- `src/utils/attendanceReport.util.js` — **tidak diubah** (resolve dilakukan di controller sebelum `buildReportRow` dipanggil, lihat Task 5).
- `.env.example` — **modify**. Tambah `FILE_GATEWAY_BASE_URL`, `FILE_GATEWAY_API_KEY` (dikomentari/kosong, dengan catatan "isi di server produksi saja").
- `API.md` — **modify**. Catatan satu paragraf: field foto attendance/visit-activity/product sekarang bisa berisi signed URL sementara (hasil resolve backend), bukan cuma path `/uploads/...`.
- `scripts/migrate-photos-to-gateway.js` — **baru**. Script migrasi foto lama, `--dry-run` dan mode eksekusi.
- `tests/unit/fileGateway.service.test.js`, `tests/unit/photoValue.util.test.js`, `tests/unit/photoUpload.util.test.js`, `tests/unit/photoFileFilter.util.test.js` — **baru**.
- `tests/unit/visit-activity-field-values.test.js` — **modify** (kontrak `validateDanSusunFieldValues` berubah, lihat Task 7).
- `tests/unit/migrate-photos-to-gateway.test.js` — **baru** (logic scan murni, bukan I/O sungguhan).
- Mobile: `src/shared/utils/photoUrl.ts` — **baru**; 5 layar (`VisitActiveScreen`, `VisitSummaryScreen`, `CustomerVisitHistoryScreen`, `ProductManageScreen`, `ProductCategoryScreen`) — **modify**, pakai util baru, hapus const `UPLOADS_ORIGIN` lokal duplikat.
- sfa-web: `app/utils/api-config.ts` — **modify**, tambah `resolvePhotoUrl`; `app/attendance/page.tsx`, `app/products/page.tsx`, `app/visit-detail/[id]/page.tsx`, `app/visits/activity/list/page.tsx` — **modify**, pakai fungsi baru menggantikan `${UPLOADS_ORIGIN}${value}` literal.

---

### Task 1: File Gateway HTTP Client

**Files:**
- Create: `src/services/fileGateway.service.js`
- Test: `tests/unit/fileGateway.service.test.js`
- Modify: `.env.example`

**Interfaces:**
- Produces:
  - `class FileGatewayError extends Error {}`
  - `async function uploadFile(buffer: Buffer, originalName: string, mimeType: string, category: string): Promise<{ id: string }>` — throw `FileGatewayError` kalau network gagal atau response bukan 2xx.
  - `async function resolveLinks(ids: string[]): Promise<Map<string, string|null>>` — TIDAK PERNAH throw; `ids.length === 0` langsung balas `new Map()` tanpa panggil gateway; kalau request gagal (network/non-2xx), balas Map dengan SEMUA id di-map ke `null` + `console.warn`.
  - `async function deleteFile(id: string): Promise<void>` — TIDAK PERNAH throw; gagal = `console.warn`, selesai (resolve) tetap.
  - Konstanta env yang dibaca: `process.env.FILE_GATEWAY_BASE_URL`, `process.env.FILE_GATEWAY_API_KEY`.

- [ ] **Step 1: Tulis test gagal untuk `uploadFile` sukses**

```js
const { test, describe, mock } = require('node:test')
const assert = require('node:assert')

describe('fileGateway.service', () => {
  test('uploadFile: sukses, kirim category sebelum file, balas {id}', async (t) => {
    process.env.FILE_GATEWAY_BASE_URL = 'https://gw.test'
    process.env.FILE_GATEWAY_API_KEY = 'sk_test'

    let formDataDikirim
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      formDataDikirim = opts.body
      assert.strictEqual(url, 'https://gw.test/v1/files')
      assert.strictEqual(opts.headers['X-Api-Key'], 'sk_test')
      return new Response(JSON.stringify({ id: 'f_abc', path: 'x', name: 'x', size: 1, mimeType: 'image/jpeg', category: 'attendance', public: false, createdAt: '2026-01-01' }), { status: 201 })
    })

    const { uploadFile } = require('../../src/services/fileGateway.service')
    const hasil = await uploadFile(Buffer.from('x'), 'foto.jpg', 'image/jpeg', 'attendance')

    assert.strictEqual(hasil.id, 'f_abc')
    assert.ok(formDataDikirim instanceof FormData)
  })
})
```

- [ ] **Step 2: Jalankan, pastikan gagal** (`require` belum ada file)

Run: `node --test tests/unit/fileGateway.service.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `uploadFile`**

Bangun `FormData` native, `form.append('category', category)` **sebelum** `form.append('file', new Blob([buffer], {type: mimeType}), originalName)`. `fetch(\`${base}/v1/files\`, {method:'POST', headers:{'X-Api-Key': key}, body: form})`. Kalau `!res.ok` atau fetch throw → `throw new FileGatewayError(...)`. Sukses → `{ id: json.id }`.

- [ ] **Step 4: Jalankan, pastikan lolos**

Run: `node --test tests/unit/fileGateway.service.test.js`
Expected: PASS

- [ ] **Step 5: Tulis test `uploadFile` gagal → `FileGatewayError`**

Mock `fetch` balas status 500 atau throw network error; assert `await assert.rejects(() => uploadFile(...), FileGatewayError)`.

- [ ] **Step 6: Jalankan, pastikan lolos** (implementasi Step 3 sudah menangani ini — verifikasi, bukan step baru kalau sudah benar)

- [ ] **Step 7: Tulis test `resolveLinks`** — 3 skenario: `ids=[]` tidak memanggil `fetch` sama sekali (`assert.strictEqual(fetchDipanggil, false)`); sukses balas campuran `links`+`missing` → Map berisi url untuk yang ada, `null` untuk yang `missing`; gateway gagal (fetch throw / non-2xx) → Map berisi `null` untuk SEMUA id yang diminta, TIDAK throw.

- [ ] **Step 8: Implement `resolveLinks`**, verifikasi lolos.

- [ ] **Step 9: Tulis test `deleteFile`** — sukses tidak throw; gagal (fetch throw / non-2xx) juga TIDAK throw (`await assert.doesNotReject(() => deleteFile('f_x'))`).

- [ ] **Step 10: Implement `deleteFile`**, verifikasi lolos.

- [ ] **Step 11: Tambah `FILE_GATEWAY_BASE_URL=` dan `FILE_GATEWAY_API_KEY=`** (kosong, dengan komentar "isi cuma di server produksi, lihat docs/superpowers/specs/2026-12-23-photo-storage-gateway-design.md") di `.env.example`.

- [ ] **Step 12: Jalankan seluruh suite unit** (`npm test`) — pastikan tidak ada regresi.

Run: `npm test`
Expected: semua lolos (termasuk test baru).

- [ ] **Step 13: Commit**

```bash
git add src/services/fileGateway.service.js tests/unit/fileGateway.service.test.js .env.example
git commit -m "feat: tambah klien HTTP file gateway (OBS)"
```

---

### Task 2: Klasifikasi & Resolve Nilai Foto

**Files:**
- Create: `src/utils/photoValue.util.js`
- Test: `tests/unit/photoValue.util.test.js`

**Interfaces:**
- Consumes: tidak ada (pure, tidak bergantung task lain).
- Produces:
  - `function classifyPhotoValue(value: string|null|undefined): 'empty'|'external'|'legacy_local'|'gateway_id'`
  - `function collectGatewayIds(values: (string|null|undefined)[]): string[]` — unique, urutan insersi pertama, cuma yang `classifyPhotoValue === 'gateway_id'`.
  - `function applyResolvedLink(value: string|null|undefined, linkMap: Map<string,string|null>): string|null|undefined` — kalau `classifyPhotoValue(value) !== 'gateway_id'`, balikin `value` APA ADANYA (termasuk `undefined`/`null`/`''`); kalau `'gateway_id'`, balikin `linkMap.get(value) ?? null`.

- [ ] **Step 1: Tulis test `classifyPhotoValue`** — 6 kasus: `null`→`'empty'`, `undefined`→`'empty'`, `''`→`'empty'`, `'https://x/y.jpg'`→`'external'`, `'http://x/y.jpg'`→`'external'`, `'/uploads/x.jpg'`→`'legacy_local'`, `'f_abc123'`→`'gateway_id'`.

- [ ] **Step 2: Jalankan, pastikan gagal.**

- [ ] **Step 3: Implement `classifyPhotoValue`** — urutan cek: kosong dulu, lalu `startsWith('http://')`/`startsWith('https://')`, lalu `startsWith('/uploads/')`, sisanya `gateway_id`.

- [ ] **Step 4: Jalankan, pastikan lolos.**

- [ ] **Step 5: Tulis test `collectGatewayIds`** — campuran `[null, 'https://x', '/uploads/a.jpg', 'f_1', 'f_1', 'f_2']` → `['f_1', 'f_2']` (unique, urutan insersi, yang lain dibuang).

- [ ] **Step 6: Implement + verifikasi lolos.**

- [ ] **Step 7: Tulis test `applyResolvedLink`** — gateway id ketemu di map → url-nya; gateway id TIDAK ada di map (dianggap `missing`, map value `null` ATAU key tidak ada sama sekali) → `null`; value external/legacy/empty → balik apa adanya tanpa menyentuh map sama sekali.

- [ ] **Step 8: Implement + verifikasi lolos.**

- [ ] **Step 9: Commit**

```bash
git add src/utils/photoValue.util.js tests/unit/photoValue.util.test.js
git commit -m "feat: klasifikasi dan resolve nilai foto (external/legacy/gateway id)"
```

---

### Task 3: Upload dengan Jalan Darurat (`storePhoto`)

**Files:**
- Create: `src/utils/photoUpload.util.js`
- Test: `tests/unit/photoUpload.util.test.js`

**Interfaces:**
- Consumes: `fileGateway.service.js` (Task 1) — `fileGateway.uploadFile(...)`, dipanggil via namespace (lihat Global Constraints).
- Produces: `async function storePhoto(buffer: Buffer, originalName: string, mimeType: string, category: string): Promise<string>` — balikin id gateway (`fileGateway.uploadFile` sukses) ATAU `"/uploads/<Date.now()>-<originalName>"` (fallback: `FILE_GATEWAY_BASE_URL`/`FILE_GATEWAY_API_KEY` kosong, ATAU `fileGateway.uploadFile` melempar `FileGatewayError`).

- [ ] **Step 1: Tulis test — env gateway kosong → langsung fallback disk, TIDAK memanggil `fileGateway.uploadFile`**

```js
const { test, mock } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const fileGateway = require('../../src/services/fileGateway.service')

test('storePhoto: env gateway kosong -> fallback disk, gateway tidak dipanggil', async (t) => {
  delete process.env.FILE_GATEWAY_BASE_URL
  delete process.env.FILE_GATEWAY_API_KEY
  const spy = t.mock.method(fileGateway, 'uploadFile', async () => { throw new Error('tidak boleh dipanggil') })

  const { storePhoto } = require('../../src/utils/photoUpload.util')
  const hasil = await storePhoto(Buffer.from('isi'), 'uji-storephoto.jpg', 'image/jpeg', 'attendance')

  assert.strictEqual(spy.mock.callCount(), 0)
  assert.match(hasil, /^\/uploads\/\d+-uji-storephoto\.jpg$/)
  const lokasi = path.join(__dirname, '..', '..', 'uploads', hasil.replace('/uploads/', ''))
  assert.ok(fs.existsSync(lokasi))
  fs.unlinkSync(lokasi)
})
```

- [ ] **Step 2: Jalankan, pastikan gagal** (file belum ada).

- [ ] **Step 3: Implement `storePhoto`** — cek env dulu (kosong → langsung tulis disk, format nama PERSIS `Date.now() + '-' + originalName`, `fs.writeFileSync(path.join('uploads', nama), buffer)`, balikin `/uploads/${nama}`); env ada → `try { const {id} = await fileGateway.uploadFile(buffer, originalName, mimeType, category); return id } catch (err) { if (!(err instanceof FileGatewayError)) throw err; /* fallback sama seperti di atas */ }`.

- [ ] **Step 4: Jalankan, pastikan lolos.**

- [ ] **Step 5: Tulis test — env gateway ADA, `fileGateway.uploadFile` sukses → balikin id, TIDAK menulis ke disk**

Mock `fileGateway.uploadFile` balas `{id: 'f_xyz'}`; assert hasil `=== 'f_xyz'`; assert tidak ada file baru di `uploads/` (bandingkan isi direktori sebelum/sesudah, pola sama seperti test e2e yang sudah ada).

- [ ] **Step 6: Jalankan, pastikan lolos.**

- [ ] **Step 7: Tulis test — env gateway ADA, `fileGateway.uploadFile` melempar `FileGatewayError` → fallback disk (jalan darurat)**

Mock melempar `new FileGatewayError('gateway down')`; assert hasil match `/^\/uploads\//` dan file BENAR ada di disk.

- [ ] **Step 8: Jalankan, pastikan lolos** (Step 3 sudah menangani — verifikasi).

- [ ] **Step 9: Commit**

```bash
git add src/utils/photoUpload.util.js tests/unit/photoUpload.util.test.js
git commit -m "feat: storePhoto -- upload ke gateway dengan jalan darurat disk lokal"
```

---

### Task 4: Middleware Upload Foto (Memory Storage)

**Files:**
- Create: `src/middleware/photoFileFilter.util.js`
- Create: `src/middleware/uploadMemory.middleware.js`
- Modify: `src/middleware/upload.middleware.js`
- Test: `tests/unit/photoFileFilter.util.test.js`

**Interfaces:**
- Produces: `function photoFileFilter(req, file, cb)` — logic PERSIS sama dengan `fileFilter` yang ada sekarang di `upload.middleware.js` (field `photo`/`photo_*` harus image, field lain apa adanya). `module.exports` default dari `uploadMemory.middleware.js` adalah instance multer siap pakai (`multer({storage: multer.memoryStorage(), limits:{fileSize: 5*1024*1024}, fileFilter: photoFileFilter})`).

- [ ] **Step 1: Pindahkan fungsi `fileFilter` dari `upload.middleware.js` ke `photoFileFilter.util.js`** sebagai `exports.photoFileFilter`, salin PERSIS termasuk komentarnya.

- [ ] **Step 2: Tulis test `photoFileFilter`** — 3 kasus langsung panggil fungsi dengan `req` dummy + `file` fixture + `cb` spy: fieldname `photo` + mimetype bukan image → `cb` dipanggil dengan `(null, false)`; fieldname `photo_5` + mimetype image → `cb(null, true)`; fieldname lain (`file`, buat visit-plans) + mimetype apa pun → `cb(null, true)`.

- [ ] **Step 3: Jalankan, pastikan lolos** (fungsi sudah dipindah, cuma soal lokasi — harus langsung hijau begitu require path benar).

- [ ] **Step 4: Modifikasi `upload.middleware.js`** — import `{ photoFileFilter } = require('./photoFileFilter.util')`, pakai sebagai `fileFilter`, HAPUS definisi inline lama. Storage (`diskStorage`, destination `'uploads/'`) dan `limits` TIDAK berubah.

- [ ] **Step 5: Buat `uploadMemory.middleware.js`** — `multer({storage: multer.memoryStorage(), limits:{fileSize: 5*1024*1024}, fileFilter: photoFileFilter})`, export default instance-nya (pola sama seperti `upload.middleware.js` lama).

- [ ] **Step 6: Jalankan seluruh suite** (`npm test && npm run test:e2e`) — pastikan `upload.middleware.js` yang sudah dimodifikasi TIDAK mengubah perilaku visit-plans Excel atau attendance/product/visit-activity yang masih pakai middleware lama di titik ini (belum diganti ke `uploadMemory` sampai Task 5-7).

Run: `npm test && npm run test:e2e`
Expected: semua lolos, TANPA regresi (server dev harus sudah jalan `npm run dev` buat e2e, lihat `tests/README.md`/catatan di `visit-activity-create.test.js`).

- [ ] **Step 7: Commit**

```bash
git add src/middleware/photoFileFilter.util.js src/middleware/uploadMemory.middleware.js src/middleware/upload.middleware.js tests/unit/photoFileFilter.util.test.js
git commit -m "refactor: ekstrak fileFilter, tambah middleware upload foto memory-storage"
```

---

### Task 5: Attendance — Gateway Upload + Resolve

**Files:**
- Modify: `src/controllers/attendance.controller.js` (`checkIn` ~L25-132, `checkOut` ~L134-224, `getToday` ~L226-255, `getAll` ~L262-301, `getReport` ~L320-457)
- Modify: `src/routes/attendance.routes.js`
- Modify: `API.md`
- Test: `tests/e2e/attendance.test.js` (jalan ulang, TIDAK perlu diubah — lihat Global Constraints soal local dev fallback)

**Interfaces:**
- Consumes: `photoUpload.util.js` (`storePhoto`), `photoValue.util.js` (`collectGatewayIds`, `applyResolvedLink`), `uploadMemory.middleware.js` — semua di-require sebagai namespace kecuali `photoValue.util` (boleh didestructure, pure function, tidak perlu di-mock).
- Produces: helper privat `resolveAttendancePhotos(rows: AttendanceInstance[]): Promise<void>` (mutasi in-place, dipakai `getToday`/`getAll`/`getReport`/`checkIn`/`checkOut`).

- [ ] **Step 1: Ganti import middleware di `attendance.routes.js`** — `upload` (disk) → `uploadMemory`, dipakai di `router.post('/checkin', ...)` dan `/checkout`.

- [ ] **Step 2: Implement `resolveAttendancePhotos`** di `attendance.controller.js`:

```js
async function resolveAttendancePhotos(rows) {
    const ids = collectGatewayIds(rows.flatMap(r => [r.clock_in_photo_url, r.clock_out_photo_url]))
    const linkMap = await fileGateway.resolveLinks(ids)
    for (const r of rows) {
        r.clock_in_photo_url = applyResolvedLink(r.clock_in_photo_url, linkMap)
        r.clock_out_photo_url = applyResolvedLink(r.clock_out_photo_url, linkMap)
    }
}
```

- [ ] **Step 3: Ubah `checkIn`** — hapus semua `fs.unlinkSync(req.file.path)` (tidak ada lagi file disk sampai `storePhoto` dipanggil — `req.file.buffer` dari `uploadMemory`). Baris `clock_in_photo_url: \`/uploads/${req.file.filename}\`` jadi dipanggil PALING TERAKHIR, setelah semua validasi (lokasi, akurasi, koordinat) lolos: `clock_in_photo_url: await storePhoto(req.file.buffer, req.file.originalname, req.file.mimetype, 'attendance')`. Setelah `Attendance.create(...)`, panggil `await resolveAttendancePhotos([attendance])` sebelum `res.json(attendance)`.

- [ ] **Step 4: Ubah `checkOut`** — pola sama persis: hapus `fs.unlinkSync`, `storePhoto` dipanggil terakhir sebelum `Attendance.update(...)`, `resolveAttendancePhotos([hasil])` sebelum `res.json(hasil)`.

- [ ] **Step 5: Ubah `getToday`** — sebelum `res.json({today, staleUnresolved})`, panggil `await resolveAttendancePhotos([today, staleUnresolved].filter(Boolean))` (mutasi in-place, aman walau salah satu/keduanya `null`).

- [ ] **Step 6: Ubah `getAll`** — sebelum `res.json(data)`, panggil `await resolveAttendancePhotos(data)`.

- [ ] **Step 7: Ubah `getReport`** — sisipkan `await resolveAttendancePhotos(data)` tepat setelah `data = await Attendance.findAll(...)` dan SEBELUM loop `for (const baris of data) { ... buildReportRow(baris.toJSON(), ...) }` — `attendanceReport.util.js` TIDAK diubah sama sekali.

- [ ] **Step 8: Jalankan e2e attendance** — pastikan lolos TANPA diubah (lokal tidak ada `FILE_GATEWAY_*`, jadi `storePhoto` fallback ke disk, hasilnya identik sebelum migrasi ini).

Run: `npm run test:e2e -- tests/e2e/attendance.test.js` (atau `npm run test:e2e` penuh)
Expected: PASS, tanpa modifikasi file test.

- [ ] **Step 9: Tambah catatan satu paragraf di `API.md`** di bagian Attendance: field foto sekarang bisa berisi signed URL sementara (hasil resolve backend lewat file gateway), bukan cuma path `/uploads/...` — jangan simpan URL itu, `refetch` endpoint yang sama untuk link baru.

- [ ] **Step 10: Commit**

```bash
git add src/controllers/attendance.controller.js src/routes/attendance.routes.js API.md
git commit -m "feat: attendance pakai file gateway (upload+resolve), fallback disk tetap ada"
```

---

### Task 6: Product — Gateway Upload + Resolve + Delete

**Files:**
- Modify: `src/controllers/product.controller.js`
- Modify: `src/routes/product.routes.js`
- Test: `tests/e2e/product.test.js` (jalan ulang, tidak perlu diubah)

**Interfaces:**
- Consumes: sama seperti Task 5, plus `classifyPhotoValue` dari `photoValue.util.js` dan `fileGateway.deleteFile`.
- Produces: `hapusFotoLama(photoUrl)` jadi `async`, dual-path.

- [ ] **Step 1: Ganti import middleware di `product.routes.js`** — `upload` → `uploadMemory` di route POST dan PUT.

- [ ] **Step 2: Ubah `hapusFotoLama` jadi `async` dual-path:**

```js
async function hapusFotoLama(photoUrl) {
    const jenis = classifyPhotoValue(photoUrl)
    if (jenis === 'legacy_local') {
        // logic fs.unlinkSync yang ada sekarang, TIDAK berubah
    } else if (jenis === 'gateway_id') {
        await fileGateway.deleteFile(photoUrl)
    }
    // 'external' dan 'empty': tidak melakukan apa pun
}
```

- [ ] **Step 3: Update 2 caller `hapusFotoLama`** (`update` ~L126, `remove` ~L157) jadi `await hapusFotoLama(...)`.

- [ ] **Step 4: Ubah `create`** — hapus `fs.unlinkSync(req.file.path)` di catch (tidak relevan lagi, `req.file` dari memory tidak punya `.path`). `photo_url: req.file ? await storePhoto(req.file.buffer, req.file.originalname, req.file.mimetype, 'product') : (req.body.photo_url || null)` — urutan: resolve nilai foto SEBELUM `Product.create(...)` dipanggil (`storePhoto` duluan, baru create pakai hasilnya sebagai literal, bukan expression inline di dalam objek `create` kalau itu bikin `await` di tengah object literal janggal — pecah jadi variabel dulu: `const photoUrl = req.file ? await storePhoto(...) : (req.body.photo_url || null)`, baru `Product.create({..., photo_url: photoUrl})`).

- [ ] **Step 5: Ubah `update`** pola sama — `const photoUrl = req.file ? await storePhoto(...) : req.body.photo_url`, baru `Product.update({..., photo_url: photoUrl}, ...)`.

- [ ] **Step 6: Implement resolve-on-read** — helper privat:

```js
async function resolveProductPhotos(rows) {
    const ids = collectGatewayIds(rows.map(r => r.photo_url))
    const linkMap = await fileGateway.resolveLinks(ids)
    for (const r of rows) r.photo_url = applyResolvedLink(r.photo_url, linkMap)
}
```

Panggil di `getAll` sebelum `res.json(data)`.

- [ ] **Step 7: Jalankan e2e product** — pastikan lolos tanpa modifikasi file test.

Run: `npm run test:e2e`
Expected: PASS.

- [ ] **Step 8: Tambah catatan di `API.md`** bagian Product, sama seperti Task 5 Step 9 (bisa satu paragraf gabungan kalau sudah ditambah di sana — cek dulu sebelum duplikasi).

- [ ] **Step 9: Commit**

```bash
git add src/controllers/product.controller.js src/routes/product.routes.js API.md
git commit -m "feat: product pakai file gateway (upload+resolve+delete), fallback disk tetap ada"
```

---

### Task 7: Visit Activity — Gateway Upload + Resolve + Delete

**Files:**
- Modify: `src/controllers/visitActivity.controller.js`
- Modify: `src/routes/visitactivity.routes.js`
- Modify: `tests/unit/visit-activity-field-values.test.js` (kontrak berubah, lihat Step 1)
- Test: `tests/e2e/visit-activity-create.test.js` (jalan ulang, tidak perlu diubah)

**Interfaces:**
- Consumes: sama seperti Task 5/6.
- Produces: `validateDanSusunFieldValues(fieldDefs, body, files)` TETAP SINKRON/MURNI (tidak jadi `async`), tapi return shape berubah pada sukses: `{ fieldValues, photoUploads }` di mana `photoUploads: {fieldId: number, file: MulterFile}[]` — field PHOTO yang match TIDAK LAGI langsung ditulis sebagai string ke `fieldValues[def.id]` (itu jadi tugas controller setelah upload). Field lain (`photo_source_*`, TEXT/NUMBER/DROPDOWN/DATE/PRODUCT) TIDAK berubah sama sekali.

- [ ] **Step 1: Ubah `visit-activity-field-values.test.js` dulu (test-first untuk kontrak baru)** — ganti tiap assertion `hasil.fieldValues[1] === '/uploads/abc-uji.jpg'` jadi dua assertion: `assert.strictEqual(hasil.fieldValues[1], undefined)` dan `assert.deepStrictEqual(hasil.photoUploads, [{ fieldId: 1, file: fileFoto(1)[0] }])` (sesuaikan test lain yang mereferensikan foto: baris ~23-28, ~55-65, ~67-75, ~212-226 — test ~30-35, ~37-43, ~45-53 soal error-path TIDAK berubah). Test "activity dengan banyak field campuran" (~212): `deepStrictEqual(hasil.fieldValues, {3: ..., 4: ..., 5: ...})` TANPA key `1`, plus assert terpisah `photoUploads` berisi satu entry `fieldId: 1`.

- [ ] **Step 2: Jalankan, pastikan gagal** (implementasi lama belum sesuai kontrak baru).

- [ ] **Step 3: Implement perubahan `validateDanSusunFieldValues`** — untuk `def.field_type === 'PHOTO'`: cari file seperti sekarang; kalau ketemu, `photoUploads.push({fieldId: def.id, file})` (BUKAN set `fieldValues[def.id]`); `photo_source_*` logic TIDAK berubah. Fungsi balikin `{ fieldValues, photoUploads }` di akhir, bukan cuma `{ fieldValues }`.

- [ ] **Step 4: Jalankan, pastikan lolos.**

- [ ] **Step 5: Ganti import middleware di `visitactivity.routes.js`** — `upload.any()` → `uploadMemory.any()`.

- [ ] **Step 6: Ubah `create`** — HAPUS fungsi `hapusSemuaFile` dan SEMUA pemanggilannya (visit tidak ketemu, bukan pemilik, activity_id invalid, channel mismatch, client_ref duplikat) — dengan `memoryStorage`, tidak ada lagi apa pun di disk yang perlu dibersihkan di jalur-jalur itu (file cuma buffer di memori, hilang begitu request selesai). HAPUS juga loop pembersihan file-tidak-cocok (`idFotoValid`/`fs.unlinkSync(file.path)`, ~L271-282) — dengan desain baru, file yang tidak cocok field PHOTO manapun cukup tidak pernah masuk `photoUploads`, tidak perlu dibersihkan. Setelah `hasilValidasi` sukses: `for (const {fieldId, file} of hasilValidasi.photoUploads) { hasilValidasi.fieldValues[fieldId] = await storePhoto(file.buffer, file.originalname, file.mimetype, 'visit-activity') }`, BARU `VisitActivity.create({..., field_values: hasilValidasi.fieldValues, ...})`.

- [ ] **Step 7: Implement `resolveVisitActivityPhotos`** (helper privat, dipakai `create`/`getAll`/`getByVisit`):

```js
async function resolveVisitActivityPhotos(rows) {
    const photoDefIdsUntuk = (row) =>
        (row.Activity?.FieldDefinitions || [])
            .filter(d => d.field_type === 'PHOTO')
            .map(d => d.id)

    const semuaId = []
    for (const row of rows) {
        semuaId.push(row.photo_url)
        const fv = row.field_values
        for (const defId of photoDefIdsUntuk(row)) semuaId.push(fv[defId])
    }

    const linkMap = await fileGateway.resolveLinks(collectGatewayIds(semuaId))

    for (const row of rows) {
        row.photo_url = applyResolvedLink(row.photo_url, linkMap)
        const fv = { ...row.field_values }
        for (const defId of photoDefIdsUntuk(row)) {
            if (fv[defId] !== undefined) fv[defId] = applyResolvedLink(fv[defId], linkMap)
        }
        row.field_values = fv
    }
}
```

Catatan: `row.field_values` getter sudah parse JSON otomatis (lihat model) — assignment `row.field_values = fv` aman karena atribut itu cuma override `get()`, bukan `set()` (default Sequelize setter tetap jalan, lihat pola yang sudah ada).

- [ ] **Step 8: Panggil `resolveVisitActivityPhotos`** — di `create` sebelum `res.json(hasil)` (bungkus `[hasil]`); di `getAll` dan `getByVisit` sebelum `res.json(data)` (langsung `data`, array).

- [ ] **Step 9: Ubah `hapusFileFoto`** (dipakai `remove`) jadi dual-path, pola sama Task 6 Step 2:

```js
async function hapusFileFoto(urlRelatif) {
    const jenis = classifyPhotoValue(urlRelatif)
    if (jenis === 'legacy_local') {
        // fs.unlinkSync logic yang ada sekarang, tidak berubah
    } else if (jenis === 'gateway_id') {
        await fileGateway.deleteFile(urlRelatif)
    }
}
```

Update caller di `remove()` (~L657-661, loop `for (const def of defs)`) jadi `await hapusFileFoto(...)`.

- [ ] **Step 10: Jalankan unit + e2e visit-activity** — pastikan lolos (unit sudah diupdate Step 1-4; e2e TIDAK diubah, harus tetap hijau karena local dev fallback ke disk).

Run: `npm test && npm run test:e2e`
Expected: PASS semua.

- [ ] **Step 11: Tambah catatan terakhir di `API.md`** bagian Visit Activity — field PHOTO (termasuk kolom legacy `photo_url`) sama perilakunya dengan attendance/product (Task 5 Step 9).

- [ ] **Step 12: Commit**

```bash
git add src/controllers/visitActivity.controller.js src/routes/visitactivity.routes.js tests/unit/visit-activity-field-values.test.js API.md
git commit -m "feat: visit-activity pakai file gateway (upload+resolve+delete), fallback disk tetap ada"
```

---

### Task 8: Script Migrasi Foto Lama

**Files:**
- Create: `scripts/migrate-photos-to-gateway.js`
- Test: `tests/unit/migrate-photos-to-gateway.test.js`

**Interfaces:**
- Consumes: `fileGateway.service.js` (`uploadFile`, namespace import), `photoValue.util.js` (`classifyPhotoValue`, dipakai langsung oleh `scanFieldValuesForLegacyPaths`), model `Attendance`/`Product`/`VisitActivity`.
- Produces:
  - `function scanFieldValuesForLegacyPaths(fieldValues: object): {key: string, value: string}[]` — pure, scan tiap value STRING di objek yang `classifyPhotoValue(value) === 'legacy_local'`, balikin pasangan key-value (dipakai juga buat kolom `photo_url` legacy top-level visit_activities lewat objek `{photo_url: row.photo_url}` sebagai kasus 1-field).
  - CLI: `node scripts/migrate-photos-to-gateway.js [--dry-run]`.

- [ ] **Step 1: Tulis test `scanFieldValuesForLegacyPaths`** — objek campuran `{1: '/uploads/a.jpg', 2: 'Teks biasa', 3: 10, 4: 'https://eksternal/b.jpg', 5: '/uploads/c.jpg'}` → balikin `[{key:'1',value:'/uploads/a.jpg'}, {key:'5',value:'/uploads/c.jpg'}]` (key lain diabaikan, urutan sesuai urutan properti).

- [ ] **Step 2: Jalankan, pastikan gagal.**

- [ ] **Step 3: Implement `scanFieldValuesForLegacyPaths`** — `Object.entries(fieldValues).filter(([,v]) => typeof v === 'string' && classifyPhotoValue(v) === 'legacy_local').map(([key,value]) => ({key,value}))`.

- [ ] **Step 4: Jalankan, pastikan lolos.**

- [ ] **Step 5: Implement CLI script** — 4 sumber, urutan WAJIB per baris: baca file lokal dari `uploads/<nama>` → `fileGateway.uploadFile(buffer, nama, mimeType-dari-ekstensi-atau-"application/octet-stream", kategori)` → UPDATE kolom DB (`clock_in_photo_url`/`clock_out_photo_url`/`products.photo_url`/`visit_activities.photo_url`/`visit_activities.field_values[key]`) ke `id` baru → **baru setelah update DB sukses**, `fs.unlinkSync` file lokal. Gagal di langkah mana pun untuk satu baris → `console.warn`, lanjut ke baris berikutnya (TIDAK menghentikan seluruh script, TIDAK menghapus file lokal baris itu). `--dry-run`: jalankan scan + hitung + `console.log` rencana per sumber (jumlah baris, jumlah file), TANPA memanggil `fileGateway.uploadFile`, TANPA UPDATE, TANPA `fs.unlinkSync` sama sekali.
  - 4 sumber (query langsung via Sequelize model yang sudah ada, `WHERE` filter nilai yang `classifyPhotoValue === 'legacy_local'`): `Attendance` (`clock_in_photo_url`, `clock_out_photo_url`, kategori `'attendance'`), `Product` (`photo_url`, kategori `'product'`), `VisitActivity` (`photo_url` legacy top-level, kategori `'visit-activity'`, DAN `field_values` lewat `scanFieldValuesForLegacyPaths`, kategori `'visit-activity'`).

- [ ] **Step 6: Jalankan manual sekali di lokal dengan `--dry-run`** terhadap DB dev, pastikan output masuk akal (tidak ada efek samping — cek `git status`/DB/`uploads/` tidak berubah).

Run: `node scripts/migrate-photos-to-gateway.js --dry-run`
Expected: laporan jumlah baris per sumber, exit 0, tanpa perubahan apa pun.

- [ ] **Step 7: Commit**

```bash
git add scripts/migrate-photos-to-gateway.js tests/unit/migrate-photos-to-gateway.test.js
git commit -m "feat: script migrasi foto lama ke file gateway (dry-run + eksekusi)"
```

> **Catatan operasional (bukan bagian task kode):** jalankan script eksekusi (tanpa `--dry-run`) di server produksi lewat SSH, HANYA pas jam sepi (dikonfirmasi user), setelah `FILE_GATEWAY_BASE_URL`/`FILE_GATEWAY_API_KEY` diisi di `Backend/.env` produksi. Bisa dijalankan ulang kapan pun ada foto yang nyangsang di disk lokal gara-gara jalan darurat gateway sempat down (idempotent — baris yang sudah bukan `/uploads/...` otomatis tidak ke-scan lagi).

---

### Task 9: Mobile — Centralisasi Resolusi URL Foto

**Files:**
- Create: `src/shared/utils/photoUrl.ts`
- Test: `src/shared/utils/photoUrl.test.ts`
- Modify: `src/modules/visit/screens/VisitActiveScreen/index.tsx` (L36-38, L493)
- Modify: `src/modules/visit/screens/VisitSummaryScreen/index.tsx` (L21-23, L122)
- Modify: `src/modules/report/screens/CustomerVisitHistoryScreen/index.tsx` (L19-21, L144)
- Modify: `src/modules/setting/screens/ProductManageScreen/index.tsx` (L19, L195, L297)
- Modify: `src/modules/product/screens/ProductCategoryScreen/index.tsx` (L15-19, L106, L110)

**Interfaces:**
- Produces: `function resolvePhotoUri(value: string | null | undefined): string | null` — `value` falsy → `null`; `value` sudah `http://`/`https://` → balik apa adanya; selainnya → `\`${UPLOADS_ORIGIN}${value}\`` (fallback lama, `UPLOADS_ORIGIN` dipindah jadi konstanta privat di file ini, dibaca dari `API_CONFIG.BASE_URL` persis pola lama).

- [ ] **Step 1: Tulis test `resolvePhotoUri`** — `null`/`undefined`/`''` → `null`; `'https://gw.test/x.jpg'` → sama persis; `'/uploads/a.jpg'` → `\`${UPLOADS_ORIGIN}/uploads/a.jpg\`` (hitung `UPLOADS_ORIGIN` dari `API_CONFIG.BASE_URL` di test, sesuaikan dengan konfigurasi test env).

- [ ] **Step 2: Jalankan, pastikan gagal.**

- [ ] **Step 3: Implement `resolvePhotoUri`** di `src/shared/utils/photoUrl.ts`.

- [ ] **Step 4: Jalankan, pastikan lolos.**

Run: `npm test -- photoUrl`

- [ ] **Step 5: Update 5 layar** — hapus definisi lokal `const UPLOADS_ORIGIN = ...` di tiap file, import `resolvePhotoUri` dari `shared/utils/photoUrl`, ganti tiap `${UPLOADS_ORIGIN}${value}` literal (7 titik total: `ProductCategoryScreen` L106+L110, `CustomerVisitHistoryScreen` L144, `ProductManageScreen` L195+L297, `VisitActiveScreen` L493, `VisitSummaryScreen` L122) jadi `resolvePhotoUri(value)` (sesuaikan nama variabel tiap titik: `item.photo_url`, `value`, `existingPhotoUrl`, `p.photo_url`). Untuk titik yang sebelumnya selalu string non-null (dijamin konteks `{value ? ... : null}` di sekitarnya), `resolvePhotoUri` boleh balikin `null` kalau sumbernya memang kosong — pastikan pemanggil tidak meneruskan `null` ke prop yang mewajibkan `string` (`source={{uri: ...}}` butuh fallback `?? ''` kalau TypeScript strict memaksa, builder putuskan sesuai konteks tiap titik).

- [ ] **Step 6: Jalankan type-check/build mobile** (`npx tsc --noEmit` atau `npm run start` lalu cek tidak ada error merah) — pastikan tidak ada regresi tipe.

- [ ] **Step 7: Commit**

```bash
git add src/shared/utils/photoUrl.ts src/shared/utils/photoUrl.test.ts src/modules/visit/screens/VisitActiveScreen/index.tsx src/modules/visit/screens/VisitSummaryScreen/index.tsx src/modules/report/screens/CustomerVisitHistoryScreen/index.tsx src/modules/setting/screens/ProductManageScreen/index.tsx src/modules/product/screens/ProductCategoryScreen/index.tsx
git commit -m "refactor: sentralisasi resolusi URL foto (dukung signed URL dari gateway)"
```

---

### Task 10: sfa-web — Centralisasi Resolusi URL Foto

**Files:**
- Modify: `app/utils/api-config.ts` (tambah fungsi, di samping `UPLOADS_ORIGIN` yang sudah ada L12)
- Modify: `app/attendance/page.tsx` (L195-196, L472-474, L484-486)
- Modify: `app/products/page.tsx` (L171, L545)
- Modify: `app/visit-detail/[id]/page.tsx` (L326)
- Modify: `app/visits/activity/list/page.tsx` (L205, L493, L495)

**Interfaces:**
- Produces: `export function resolvePhotoUrl(value: string | null | undefined): string | null` di `app/utils/api-config.ts` — logic identik Task 9 (`http(s)://` apa adanya, selainnya prefix `UPLOADS_ORIGIN`, falsy → `null`).

- [ ] **Step 1: Implement `resolvePhotoUrl`** di `app/utils/api-config.ts`, tepat setelah definisi `UPLOADS_ORIGIN` yang sudah ada.

- [ ] **Step 2: Update 4 halaman** — ganti tiap `${UPLOADS_ORIGIN}${value}` literal (12 titik: `attendance/page.tsx` L195,196,472,474,484,486; `products/page.tsx` L171,545; `visit-detail/[id]/page.tsx` L326; `visits/activity/list/page.tsx` L205,493,495) jadi `resolvePhotoUrl(value)` (sesuaikan nama variabel tiap titik: `a.clock_in_photo_url`/`a.clock_out_photo_url`, `p.photo_url`, `nilai`, `f.value`). Import `resolvePhotoUrl` ditambahkan di baris import `UPLOADS_ORIGIN` yang sudah ada di tiap file.

- [ ] **Step 3: Jalankan build** — codebase ini tidak punya test runner frontend (konfirmasi: tidak ada script `test` di `package.json`), verifikasi lewat type-check/build seperti pola sesi-sesi sebelumnya.

Run: `npm run build`
Expected: build sukses, tanpa error TypeScript.

- [ ] **Step 4: Commit**

```bash
git add app/utils/api-config.ts app/attendance/page.tsx app/products/page.tsx app/visit-detail/[id]/page.tsx app/visits/activity/list/page.tsx
git commit -m "refactor: sentralisasi resolusi URL foto (dukung signed URL dari gateway)"
```

---

## Self-Review (sudah dilakukan saat menulis plan ini)

1. **Spec coverage** — semua goal desain tercakup: upload baru ke gateway (Task 1,3,5,6,7), resolve-on-read (Task 5,6,7), jalan darurat disk (Task 3), migrasi lama (Task 8), klien tetap bisa tampil (Task 9,10), batasan non-goal (Excel Uploader/`upload.middleware.js` disk tidak disentuh — eksplisit di Global Constraints & Task 4).
2. **Step scan** — tidak ada placeholder "TBD"/"handle edge cases"; satu tempat sengaja diserahkan ke builder (Task 9 Step 5, fallback `null`→`''` kalau TypeScript strict minta) karena itu detail tipe lokal per titik, bukan keputusan arsitektur.
3. **Type consistency** — `storePhoto`/`fileGateway.uploadFile`/`resolveLinks`/`deleteFile`/`classifyPhotoValue`/`collectGatewayIds`/`applyResolvedLink` dipakai dengan nama & signature yang sama persis di semua task (5,6,7) yang mengonsumsinya.
4. **Review Focus** — kelima item sudah masing-masing dapat test: external URL (Task 2 Step 7 + Task 6 Step 2), `missing` → null (Task 2 Step 7, Task 1 Step 7), gateway gagal → fallback (Task 3 Step 7), nol field PHOTO (sudah tercakup existing e2e test "tipe STOCK..." yang tidak melampirkan foto sama sekali, diverifikasi tetap lolos di Task 7 Step 10 tanpa panggilan `storePhoto`), dry-run tanpa efek samping (Task 8 Step 6).
5. **Proportion** — 10 task, tiap code block cuma signature/snippet kunci (bukan transkrip penuh); detail implementasi (misal body lengkap `uploadFile`) sengaja diserahkan ke implementer berdasarkan signature+test, bukan didiktekan baris-per-baris.
