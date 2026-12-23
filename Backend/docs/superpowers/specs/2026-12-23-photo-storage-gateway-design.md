# Migrasi Foto ke File Gateway (OBS) — Design

## Intent & Why

Foto attendance (clock-in/out), visit-activity (field PHOTO dinamis), dan
product sekarang disimpan di disk lokal server (`uploads/`) via multer,
diserve `express.static('uploads')` **tanpa autentikasi** — siapa pun yang
tahu URL-nya bisa buka, dan disk server makin penuh seiring waktu.

User sudah menyiapkan file gateway sendiri di `https://s3api.ksp.co.id`
(di depan Huawei OBS, bucket privat) plus app + `X-Api-Key` yang sudah
dibikinkan untuk project ini. Tujuan pindah:

1. Disk server lega — foto baru gak lagi nulis ke `uploads/`.
2. Foto gak publik tanpa auth — bucket privat, link cuma sementara,
   cuma dibikin lewat endpoint backend yang sudah dilindungi JWT.

## Goals

- Semua upload foto baru (attendance, visit-activity, product) masuk ke
  gateway, bukan disk lokal.
- Foto lama yang masih ada di `uploads/` ikut dimigrasi ke gateway; path
  lokal di DB diganti jadi id gateway.
- Foto cuma bisa diakses lewat signed link sementara yang dibikin backend
  saat serialize response API (butuh JWT buat sampai ke situ).
- Fitur `products.photo_url` isi manual pakai URL eksternal (sudah ada,
  dipakai form web) tetap jalan apa adanya.

## Non-Goals

- **Tidak menyentuh fitur Excel Uploader** (`src/services/s3Storage.service.js`,
  env `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`, tabel `app_settings`
  key `s3.*`) — itu subsistem terpisah, bucket/kredensial beda, sama
  sekali di luar scope ini. Kredensial Huawei OBS mentah (endpoint,
  bucket `ksp-bucket`, access key id) yang sempat diberikan user di awal
  diskusi KEMUNGKINAN untuk subsistem ini atau untuk setting admin
  gateway sendiri — bukan dipakai task ini. Task ini cuma pakai
  `X-Api-Key` app yang sudah dikonfirmasi user.
- Tidak membuat/ubah App atau API key baru di gateway — app + key yang
  sudah ada dipakai apa adanya.
- Tidak mengubah UI mobile/sfa-web buat proses UPLOAD (form/flow upload
  foto di klien tidak berubah sama sekali) — perubahan klien cuma di
  cara MENAMPILKAN foto (sumber URL-nya beda).
- Thumbnail preset gateway (`size=s/m/l`) tersedia tapi di luar scope —
  bisa jadi follow-up kalau list foto kerasa berat/lambat nanti.

## Open Questions — Resolved

- **Upload ke gateway gagal pas checkIn/checkOut/visit-activity/product
  (gateway down/lambat): ada jalan darurat, BUKAN hard-fail.** Fallback:
  tulis ke disk lokal (`uploads/`) persis seperti perilaku LAMA, simpan
  value `/uploads/<file>` di DB seperti biasa — bukan fitur baru, cuma
  jalur lama yang DIPERTAHANKAN sebagai fallback, bukan jalur utama lagi.
  Klasifikasi baca 3-arah yang sudah didesain (poin "Deteksi nilai..." di
  bawah) SUDAH menangani kasus ini (`/uploads/...` dibiarkan apa adanya +
  diserve `express.static` lama yang tetap ada) — tidak perlu kode baca
  tambahan. Jalan upload: coba gateway dulu; kalau gagal (timeout/error),
  baru fallback tulis disk. Employee tetap bisa absen walau gateway lagi
  down.
- **Script migrasi foto lama jalan di JAM SEPI (bukan bareng trafik
  hidup)** — dikonfirmasi user. Jadi TIDAK perlu logic
  lock/versioning/compare-and-swap buat baca-lalu-timpa `field_values`
  JSON — scan-lalu-update sederhana cukup, dijalankan manual lewat SSH
  pas jam non-kerja.
- Konsekuensi bagus dari 2 keputusan di atas: script migrasi (yang sudah
  direncanakan idempotent — cuma proses baris yang masih `/uploads/`)
  otomatis rangkap fungsi jadi "script susulan" buat foto yang kebetulan
  masuk lewat jalur darurat disk lokal pas gateway sempat down — tinggal
  dijalanin ulang lagi pas jam sepi berikutnya, gak perlu kode terpisah.

## Anti-Goals

- Jangan sampai `photo_url` manual (link eksternal) di product malah
  coba di-resolve sebagai id gateway dan error/rusak.
- Jangan sampai script migrasi menghapus file lokal SEBELUM upload ke
  gateway + update DB benar-benar sukses — gagal di tengah tidak boleh
  kehilangan foto.
- Jangan sampai satu foto yang gagal di-resolve (gateway timeout/foto
  hilang) bikin seluruh response list (attendance/visit-activity/product)
  gagal total — harus gagal per-item, bukan per-request.

## Current State (recon)

- `src/middleware/upload.middleware.js` — satu instance multer
  (`diskStorage`, tulis ke `uploads/`) dipakai bersama oleh attendance,
  visit-activity, product, **dan** visit-plans (import Excel). Dipakai
  `visitPlan.controller.js:618` lewat `XLSX.readFile(req.file.path)` —
  **butuh path disk**, jadi middleware ini TIDAK BOLEH diubah jadi
  memory storage begitu saja (akan merusak import Excel).
- 3 tempat foto disimpan, pola sama (`req.file` menang atas fallback,
  cleanup `fs.unlinkSync` di tiap exit-path gagal karena multer sudah
  nulis ke disk duluan sebelum handler sempat validasi):
  - `attendance.controller.js` — `clock_in_photo_url`/`clock_out_photo_url`,
    via `upload.single('photo')`, endpoint `checkIn`/`checkOut`.
  - `visitActivity.controller.js` — field dinamis `photo_${field_definition_id}`
    di kolom JSON `field_values`, via `upload.any()` (0..banyak foto
    sekaligus tergantung activity). Juga ada kolom legacy top-level
    `visit_activities.photo_url` (dari sebelum sistem field dinamis,
    read-only historis, masih bisa muncul di response baris lama).
  - `product.controller.js` — `photo_url`, via `upload.single('photo')`,
    TAPI field ini juga bisa diisi manual lewat `req.body.photo_url`
    sebagai URL eksternal (dipakai form web) — fallback kalau `req.file`
    kosong.
- Field-field itu (semua kolom `TEXT`) disajikan APA ADANYA (path relatif
  `/uploads/xxx.jpg`) di response JSON. Mobile & sfa-web gabungin
  `UPLOADS_ORIGIN + path` buat bikin `<Image>`/`<img>` src, di ±11 titik
  render (mobile: VisitActiveScreen, VisitSummaryScreen,
  CustomerVisitHistoryScreen, ProductManageScreen, ProductCategoryScreen,
  activity.service.ts/product.service.ts; sfa-web: visits/activity/list,
  attendance, visit-detail/[id], products).
- `src/services/s3Storage.service.js` sudah ada, pakai `@aws-sdk/client-s3`
  + `@aws-sdk/s3-request-presigner` langsung (bukan lewat gateway) —
  itu punya Excel Uploader, bucket/kredensial beda, **tidak dipakai/
  diubah task ini**. Nama file baru untuk task ini sengaja beda biar
  gak ketuker.

## Gateway API (`s3api.ksp.co.id`, OpenAPI 3.1, sudah dibaca penuh)

Auth: header `X-Api-Key: <key>` untuk semua `/v1/files*` (server-to-server
dari Backend saja — mobile/sfa-web TIDAK PERNAH panggil gateway langsung
atau pegang API key).

- `POST /v1/files` — upload multipart. **Urutan field WAJIB**: `category`
  (pattern `^[a-z0-9-]{1,40}$`) sebelum `file`; `public` (string
  `"true"`/`"false"`, default false) direkomendasikan juga sebelum
  `file`. Salah urutan kategori → 400 `INVALID_CATEGORY`. Response
  `File`: `{id, path, name, size, mimeType, category, public, createdAt,
  publicUrl?}` — **simpan HANYA `id`** ke DB kita (field `path`/`name`
  bukan untuk disimpan, cuma metadata gateway).
- `POST /v1/files/links` — signed link BATCH, body `{ids: [...]}` (max
  100), balas `{links: [{id, url, expiresAt}], missing: [...]}`. Dipakai
  buat semua endpoint GET list (satu panggilan per response, bukan
  per-baris).
- `POST /v1/files/{id}/link` — signed link SATU file, TTL default app
  (`linkTtlSeconds`, umumnya 3600 detik). Link ini **sementara, jangan
  pernah disimpan ke DB** — di-resolve ulang tiap kali backend serialize
  response.
- `DELETE /v1/files/{id}` — pindah ke trash gateway (30 hari, cuma admin
  gateway yang bisa restore/purge; app kita tidak perlu/bisa purge
  langsung).

## Approaches (sudah dibahas & disepakati user)

1. **Bucket public-read, simpan URL langsung** — ditolak, balik
   kontradiksi sama tujuan "gak publik tanpa auth".
2. **Backend proxy/stream endpoint berauth** — ditolak, `<img>`/Next.js
   `Image` gak bisa kirim header `Authorization`, butuh sistem signing
   token sendiri yang redundan sama fitur signed-link yang sudah ada di
   gateway, dan bandwidth foto tetap lewat server kita.
3. **[DIPILIH] Private bucket (lewat gateway), signed link dibikin
   backend saat serialize response** — cocok sama 2 tujuan user (disk
   lega + gak publik tanpa auth), presign gateway gak nambah latency
   berarti, klien gak perlu kirim header apa pun.

## Keputusan desain (calls saya, builder boleh sesuaikan detail kecil)

- **Service baru** `src/services/fileGateway.service.js` — HTTP client
  tipis (pakai `axios`, sudah lazim dipakai gaya project ini — atau
  `fetch` native Node 18+; builder pilih salah satu, bukan keputusan
  besar) + package `form-data` untuk multipart. **Bukan** OBS SDK
  langsung (gateway yang pegang itu). Expose minimal:
  `uploadFile(buffer, originalName, mimeType, category) -> {id}`,
  `resolveLinks(ids: string[]) -> Map<id, url|null>` (null kalau id
  masuk `missing`, JANGAN throw untuk id hilang satuan),
  `deleteFile(id) -> void` (gagal = log warning, jangan lempar — hapus
  baris DB tidak boleh gagal gara-gara gateway down).
- **Env baru** di `.env` (BUKAN reuse `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`
  punya Excel Uploader): `FILE_GATEWAY_BASE_URL=https://s3api.ksp.co.id`,
  `FILE_GATEWAY_API_KEY=sk_...`.
- **Kategori** per fitur, dikirim field `category` saat upload:
  `attendance`, `visit-activity`, `product`.
- **Middleware baru** `src/middleware/uploadMemory.middleware.js` —
  multer `memoryStorage()`, `fileFilter`/`limits` disalin identik dari
  `upload.middleware.js`. Dipakai HANYA oleh route attendance,
  visitactivity, product. `upload.middleware.js` (disk) **tidak
  disentuh**, tetap dipakai visit-plans Excel.
- **Urutan validasi-lalu-upload**: semua validasi bisnis (kepemilikan,
  lokasi, required field, dst) jalan DULU di atas `req.file.buffer`
  (belum ada apa pun di gateway/disk pada titik ini — beda dari pola
  lama yang nulis ke disk duluan baru hapus belakangan kalau gagal).
  Panggilan `fileGateway.uploadFile(...)` jadi langkah PALING TERAKHIR,
  cuma kalau semua validasi lolos. Ini menghapus seluruh kebutuhan
  "hapus file yatim" di exit-path VALIDASI gagal (gak ada lagi file
  fisik yang perlu dibersihkan di jalur itu) — simplifikasi nyata
  dibanding kode lama. Kalau panggilan gateway itu sendiri yang gagal
  (bukan validasi) — fallback tulis disk lokal, lihat bagian "Open
  Questions — Resolved" di atas, BUKAN hard-fail.
  - `visitActivity.controller.js`: `validateDanSusunFieldValues` jadi
    `async` (loop field PHOTO sekarang `await fileGateway.uploadFile(...)`
    per file, bukan langsung pakai `file.filename` dari disk).
- **Baca (resolve signed link)**: helper `resolvePhotoLinks(...)`
  dipanggil di titik serialize, SEBELUM `res.json(...)`, di tiap
  endpoint yang membawa foto:
  - `attendance.controller.js`: `checkIn`, `checkOut`, `getToday`,
    `getAll`, `getReport` (lewat `buildReportRow` di
    `attendanceReport.util.js`).
  - `visitActivity.controller.js`: `create`, `getAll`, `getByVisit`.
  - `product.controller.js`: `getAll` (create/update cuma balas
    message/row tunggal, boleh ikut diresolve juga demi konsistensi,
    builder putuskan).
  Kumpulkan SEMUA id foto yang muncul di payload itu dulu, satu
  panggilan `resolveLinks` (batch), baru timpa field terkait. Hindari
  N panggilan gateway per baris.
- **Deteksi nilai `photo_url`/`clock_in_photo_url`/dll product & lainnya**
  (3 kemungkinan isi, urutan cek):
  1. `startsWith('http://')` atau `startsWith('https://')` → URL
     eksternal manual (khusus product) ATAU hasil resolve yang sudah
     jadi (kalau sumbernya field_values yang sempat diresolve lebih
     dulu) — biarkan apa adanya, JANGAN panggil gateway.
  2. `startsWith('/uploads/')` → path lokal lama yang kelewat migrasi —
     biarkan apa adanya (masih bisa diserve `express.static` lama yang
     TETAP ada, tidak dihapus di task ini) + log warning sekali supaya
     ketahuan ada yang kelewat.
  3. Selainnya → anggap id gateway, masuk daftar yang perlu diresolve.
- **Delete**: `product.controller.js` (ganti/hapus foto) dan
  `visitActivity.controller.js` (`remove`) manggil
  `fileGateway.deleteFile(id)` menggantikan `fs.unlinkSync`/`hapusFotoLama`
  — tetap fire-and-forget/best-effort (gagal hapus di gateway TIDAK
  BOLEH menggagalkan hapus baris DB).
- **Frontend** (mobile + sfa-web, ±11 titik render yang sekarang
  `${UPLOADS_ORIGIN}${value}`): ganti jadi kondisional — kalau `value`
  sudah diawali `http`, pakai `value` apa adanya; kalau tidak (legacy
  `/uploads/...` yang entah kenapa belum diresolve backend), tetap
  prefix `UPLOADS_ORIGIN` seperti sekarang (fallback aman, bukan jalur
  utama lagi setelah migrasi selesai).
- **Migrasi foto lama**: script sekali-jalan di Backend
  (`scripts/migrate-photos-to-gateway.js`), jalan manual di server
  produksi (SSH), dengan mode `--dry-run` (hitung & list rencana
  perubahan tanpa ubah apa pun) dan mode eksekusi. Per baris, urutan
  WAJIB: baca file lokal dari disk → upload ke gateway (category
  sesuai sumber) → update kolom DB ke `id` baru → **baru setelah itu**
  hapus file lokal. Kalau gagal di tengah (network dsb), baris itu
  dilewati (tetap path lokal lama, masih bisa diserve seperti biasa),
  dicoba lagi di run berikutnya — TIDAK PERNAH hapus file lokal sebelum
  DB ter-update sukses.
  - 4 sumber yang discan: `attendance.clock_in_photo_url`,
    `attendance.clock_out_photo_url`, `products.photo_url` (skip yang
    bukan `/uploads/...`, biar link eksternal manual gak keikut), dan
    `visit_activities` — kolom legacy `photo_url` TOP-LEVEL (historis)
    **plus** scan tiap value string di kolom JSON `field_values` yang
    cocok pola `^/uploads/` (field PHOTO disimpan di situ, key-nya
    nomor field_definition_id — cukup regex string value-nya, gak
    perlu tahu field_type-nya).

## Constraints (ringkas, nilai pasti dari recon di atas)

- Semua panggilan gateway cuma dari Backend (server-to-server); mobile
  & sfa-web tidak pernah lihat `X-Api-Key`.
- `public` selalu `false` saat upload.
- Simpan cuma `id` gateway ke DB — tidak pernah simpan signed URL.
- Kolom DB yang kepakai semuanya `TEXT`, tidak perlu migration schema.
- `upload.middleware.js` (disk) tetap ada, tidak diubah — dipakai
  visit-plans Excel.

## What's left to the builder

- Pilihan HTTP client (`axios` vs `fetch` native) — bukan keputusan
  besar, pilih yang paling konsisten sama gaya dependency project
  (project belum punya `axios` di `package.json`, jadi `fetch` native
  Node 18+/20+ kemungkinan lebih sederhana — cek versi Node server
  produksi dulu sebelum milih).
- Detail retry/timeout saat panggil gateway (resolve link gagal per-id
  → field itu di-set `null`, JANGAN gagalkan seluruh response).
- Unit test `fileGateway.service.js` (mock HTTP, tidak memanggil gateway
  sungguhan).
- Penempatan persis pemanggilan `resolvePhotoLinks` di tiap controller
  (letak baris, bukan keputusan arsitektur).
- Nilai pasti `linkTtlSeconds` app ini di gateway (asumsikan default
  3600 detik kecuali dicek ulang ke admin gateway) — tidak perlu
  di-override dari sisi kita kecuali nanti ada kebutuhan beda.
