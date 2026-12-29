# Daftar API -- SFA Backend

> **Catatan buat siapa pun yang nambah API baru (termasuk Claude):**
> tiap kali ada endpoint baru/berubah (method, path, atau query
> parameter penting), **update file ini juga** di commit yang sama.
> Biar daftar ini selalu cocok dengan kode, bukan basi.

Semua path di bawah pakai prefix `/api/...` kecuali disebutkan lain
(lihat bagian **Di luar `/api`** paling bawah). Semua butuh header
`Authorization: Bearer <token>` kecuali yang ditandai **publik**.

Mount lengkapnya ada di `src/app.js`.

---

## Auth

| Method | Path | Keterangan |
|---|---|---|
| POST | `/auth/login` | **Publik.** Balas `{ token, user }`. |

## Customer

| Method | Path | Keterangan |
|---|---|---|
| GET | `/customers` | Daftar customer. `?status=ACTIVE\|INACTIVE` opsional. |
| GET | `/customers/nearby` | Kandidat check-in terdekat (layar Nearby). `?latitude=&longitude=&radius=` (km, default 10). Disaring area+channel user. |
| GET | `/customers/form-options` | Pilihan area/channel/class/customer-group buat form. |
| GET | `/customers/:id` | |
| POST | `/customers` | Create. |
| PUT | `/customers/:id/location` | Perbaiki koordinat. |
| PUT | `/customers/:id` | Update field teks (code/group/area/channel terkunci). |
| PUT | `/customers/:id/status` | Aktif/nonaktifkan (admin-only). |
| DELETE | `/customers/:id` | Admin-only. |

## New Outlet Order (NOO)
*(pengajuan customer baru -> approve Supervisor -> sinkron BusinessPartner ke SAP)*

| Method | Path | Keterangan |
|---|---|---|
| POST | `/noo` | Role lapangan (MD/SPG/SALES) saja. `multipart/form-data`, field `photo` WAJIB (400 kalau tidak dikirim) + field sama dengan `POST /customers` (lihat `customer.controller.js validateCreatePayload`) ditambah field NOO expansion (`branch`, `sub_group`, `payment_term_id`, `kelurahan`, `kecamatan`, `kabupaten`, `pkp_status`, `nik`/`npwp_*`, `credit_line`/`debt_line` opsional -- default 0). `pkp_status=NON_PKP` membuang (bukan menolak) `npwp_*` yang terlanjur dikirim, jadi disimpan `null`; sebaliknya `pkp_status=PKP` membuang `nik`. Bikin baris `customers` baru, `sap_sync_status = PENDING_APPROVAL`, `card_code` kandidat SAP auto-generate (3 huruf nama toko + kode area + urutan 3 digit, lanjut dari nomor tertinggi yang sudah dipakai untuk prefix+area yang sama). |
| GET | `/noo` | Supervisor ke atas (`PLAN_WRITER_ROLES`), disaring subtree hierarki. **Atau** role lapangan (`FIELD_ROLES`, pengaju lewat `POST /noo`) -- dipaksa cuma lihat baris miliknya sendiri (`noo_submitted_by = req.user.id`), subtree tidak berlaku buat role ini. `?status=` salah satu dari `PENDING_APPROVAL\|REJECTED\|SYNCING\|SYNC_FAILED\|DRY_RUN\|SYNCED` (TANPA `NOT_SYNCED` -- itu customer biasa, bukan baris NOO). Setiap baris menyertakan `Area`/`Channel`/`CustomerGroup`/`PaymentTerms` (`{id,code,name}`) dan `NooSubmittedBy`/`NooDecidedBy` (`{id,name}`), bukan cuma id mentah. Endpoint ini (dan `GET /noo/:id`) secara khusus menyertakan `nik`/`npwp_number`/`npwp_nama`/`npwp_alamat`/`credit_line`/`debt_line` -- endpoint customer/visit lain TIDAK (lihat catatan field sensitif di bawah). |
| GET | `/noo/:id` | Supervisor ke atas, dibatasi subtree submitter (`noo_submitted_by`) -- 403 kalau di luar jangkauan, 404 kalau bukan baris NOO. **Atau** `FIELD_ROLES`: 200 cuma kalau dia sendiri `noo_submitted_by`-nya, selain itu 403 (bukan subtree -- cuma miliknya sendiri). Sama penyertaan `Area`/`Channel`/`CustomerGroup`/`PaymentTerms`/`NooSubmittedBy`/`NooDecidedBy` seperti `GET /noo`. |
| POST | `/noo/:id/decide` | Supervisor ke atas, dibatasi subtree submitter (403 kalau di luar jangkauan). Body `{action: 'APPROVE'\|'REJECT', reason?, credit_line?, debt_line?}`. `REJECT` mengubah `sap_sync_status` jadi `REJECTED` dan `status` customer jadi `INACTIVE`, tanpa memanggil gateway (409 kalau NOO sudah diproses). Id tidak dikenal: `REJECT` balas 404, `APPROVE` balas 409. `APPROVE` opsional menerima/menimpa `credit_line`/`debt_line` (angka >= 0, default 0 kalau tidak dikirim -- 400 kalau bukan angka atau negatif) sebelum trigger panggilan SINKRON ke SAP Gateway (`POST /sap/business-partners`) -- row di-set `SYNCING` dulu baru dipanggil gatewaynya; hasil akhir (`SYNCED`/`DRY_RUN`/`SYNC_FAILED`) dibalas di `sapSync` pada body respons (HTTP tetap 200 selama request decide-nya sendiri valid). 400 kalau `channel` belum ada `sap_group_code`, submitter belum ada `sap_slpcode`, atau area/customer group/payment term NOO tidak ditemukan (NOO tetap `PENDING_APPROVAL`, tidak berubah). `APPROVE` balas 503 + `Retry-After` kalau barisnya sedang dikunci request lain. |
| POST | `/noo/:id/retry-sync` | Sinkron ulang manual, cuma buat baris `SYNC_FAILED`/`DRY_RUN`, atau `SYNCING` yang sudah lebih dari 10 menit (prosesnya mati di tengah jalan, mis. restart saat deploy). Selain itu 409, termasuk `SYNCING` yang masih berjalan dan id tidak dikenal. 400 (pemetaan SAP/area/customer group/payment term belum lengkap, status tidak berubah) dan 503 (konflik lock) sama seperti `/decide`. Supervisor ke atas, dibatasi subtree submitter sama seperti `/decide`. Bentuk respons sama (`sapSync`). |

Status `sap_sync_status` di atas tidak ada job/cron otomatis -- retry memang cuma manual lewat `retry-sync`. Setiap percobaan sinkron (sukses/gagal) tercatat 1 baris di tabel `noo_sync_logs` (tidak ada endpoint baca untuk tabel ini, akses langsung lewat DB kalau perlu audit).

`noo_photo_url` di `GET /noo` dan `GET /noo/:id` bisa berisi signed URL *sementara* dari file gateway (sama perilakunya dengan `clock_in_photo_url`/`clock_out_photo_url` di Attendance, lihat catatan di bagian itu) -- jangan disimpan/di-cache di sisi pemanggil.

**Field sensitif (`nik`, `npwp_number`, `npwp_nama`, `npwp_alamat`, `credit_line`, `debt_line`):** model `Customer` punya `defaultScope` yang mengecualikan keenam kolom ini dari SEMUA query lain (`GET /customers`, `/visits`, `/visit-activities`, dst) -- cuma `GET /noo` dan `GET /noo/:id` di atas yang secara eksplisit mengambilnya balik (`Customer.scope('withNooSensitiveFields')`), karena cuma endpoint itu yang punya gerbang akses submitter/subtree NOO. Jangan tambahkan `attributes` override di endpoint lain yang membuka balik kolom ini tanpa menambah gerbang akses yang setara.

**Payload `POST /sap/business-partners` (dibentuk `buildBusinessPartnerPayload`, dipanggil saat `APPROVE`/`retry-sync`):** body top-level camelCase sesuai skema gateway SAP sungguhan (`openapi.json`-nya) -- `cardCode`, `name`, `groupCode`, `phone`, `shipTo`, `billTo`, `priceList` (dari `channel.list_num`), `creditLimit`/`commitmentLimit` (dari `credit_line`/`debt_line`, selalu dikoersi `Number(...)` -- DECIMAL bisa kebaca balik sebagai string), `arAccount`, `npwp` (dari `npwp_number`), plus objek `udf` (whitelist 29 key SAP, di antaranya `U_Branch`, `U_Sub_Group1`, `U_Kelurahan`, `U_Kecamatan`, `U_Kabupaten`, `U_PKP`, `U_IDU_NIK`, `U_IDU_NamaNPWP`, `U_IDU_AlmtNPWP`, `U_IDU_JenisCustomer`, `U_IDU_IDTKU`, `U_Rayon`, `U_Wilayah`). **Keterbatasan diketahui:** gateway SAP ini TIDAK punya field untuk payment terms (`GroupNum`/SAP `PayTermsGrpCode`) sama sekali di schema-nya -- `payment_terms.group_num` disimpan sebagai data admin tapi SENGAJA TIDAK ikut dikirim ke SAP sampai gateway-nya mendukung field ini (butuh update gateway atau rencana lain, bukan sesuatu yang bisa diakali dari sisi backend SFA).

## Product

| Method | Path | Keterangan |
|---|---|---|
| GET | `/products` | |
| POST | `/products` | Admin-only, `multipart/form-data` (field `photo`), atau `photo_url` di body (form lama/legacy) -- file menang kalau keduanya dikirim. |
| PUT | `/products/:id` | Admin-only, sama aturan foto dengan POST. |
| DELETE | `/products/:id` | Admin-only. |

`photo_url` di `GET /products` dan di respons `POST /products` bisa berisi signed URL *sementara* dari file gateway (sama perilakunya dengan `clock_in_photo_url`/`clock_out_photo_url` di Attendance, lihat catatan di bagian itu) -- jangan disimpan/di-cache di sisi pemanggil.

## Order
*(fitur lama, belum terhubung ke rancangan Order→SAP)*

| Method | Path | Keterangan |
|---|---|---|
| POST | `/orders` | |
| GET | `/orders` | |

## Visit

| Method | Path | Keterangan |
|---|---|---|
| POST | `/visits/checkin` | Check-in dari Visit Plan terjadwal. Butuh `visit_plan_id`. |
| POST | `/visits/checkin-nearby` | Check-in dadakan dari Nearby, tanpa Visit Plan. Butuh `customer_id` (bukan `visit_plan_id`). Backend otomatis bikin Visit Plan `source=ADHOC`. Gerbang kapabilitas: Menu Access platform MOBILE, menu_key `nearbyCheckin`, default MATI. |
| GET | `/visits` | |
| GET | `/visits/:id/products` | `photo_url` tiap produk di-resolve sama seperti `GET /products` (bisa signed URL sementara dari file gateway). |
| GET | `/visits/:id` | |
| POST | `/visits/:id/checkout` | |

## Visit Activity

| Method | Path | Keterangan |
|---|---|---|
| POST | `/visit-activities` | `multipart/form-data`, field foto dinamis `photo_<field_definition_id>`. |
| GET | `/visit-activities` | |
| GET | `/visit-activities/visit/:id` | |
| DELETE | `/visit-activities/:id` | |

Field bertipe PHOTO di dalam `field_values` (termasuk kolom legacy `photo_url`) sekarang bisa berisi signed URL *sementara* dari file gateway di semua endpoint GET di atas, sama perilakunya dengan `clock_in_photo_url`/`clock_out_photo_url` di Attendance (lihat catatan di bagian itu) -- jangan disimpan/di-cache di sisi pemanggil.

## Visit Plan

| Method | Path | Keterangan |
|---|---|---|
| GET | `/visit-plans` | `?mine=1` riwayat pribadi (mobile); tanpa itu subtree penuh (web). |
| POST | `/visit-plans` | |
| POST | `/visit-plans/upload` | Import Excel, `multipart/form-data` field `file`. |
| GET | `/visit-plans/template` | Unduh template Excel. |
| PUT | `/visit-plans/:id` | |
| DELETE | `/visit-plans/:id` | |

## Attendance

| Method | Path | Keterangan |
|---|---|---|
| POST | `/attendances/checkin` | `multipart/form-data` field `photo`. Terkunci kalau masih ada absen pulang hari sebelumnya yang belum diselesaikan. |
| POST | `/attendances/checkout` | `multipart/form-data` field `photo`. Menutup absen TERLAMA yang masih terbuka. |
| GET | `/attendances/today` | `{ today, staleUnresolved }`. |
| GET | `/attendances/report` | **Laporan "matang"** -- tanggal/jam sudah diformat di zona waktu pegawai (WIB/WITA/WIT), status dihitung, ada rekap. Query opsional: `?mine=1`, `?from=&to=` (YYYY-MM-DD), `?area_id=`, `?user_id=`, `?role=` (satu/lebih dipisah koma, mis. `MD,SPG`). Balas `{ summary: { hadir, belum_pulang }, rows: [...] }`. |
| GET | `/attendances` | Baris mentah, subtree-wide. `?mine=1`, `?from=&to=`. |

`clock_in_photo_url`/`clock_out_photo_url` di semua endpoint GET di atas sekarang bisa berisi signed URL *sementara* dari file gateway (hasil resolve di backend), bukan cuma path `/uploads/...` seperti dulu -- jangan disimpan/di-cache di sisi pemanggil, karena bisa kedaluwarsa. Kalau butuh link yang masih berlaku, `refetch` endpoint yang sama untuk dapat link baru.

## User

| Method | Path | Keterangan |
|---|---|---|
| GET | `/users` | |
| POST | `/users` | Admin-only. `name` dipaksa huruf besar. |
| PUT | `/users/:id/status` | Aktif/nonaktifkan, admin-only. |
| GET | `/users/template` | Unduh template Excel (HARUS tetap di atas `GET /:id` di routes). |
| GET | `/users/:id` | |
| PUT | `/users/:id` | Admin-only. `name` dipaksa huruf besar kalau dikirim. `sap_slpcode` (opsional, null/kosong = hapus): SlpCode SAP user ini, wajib ada sebelum NOO yang dia ajukan bisa di-approve. |
| PUT | `/users/:id/reset-password` | Admin-only. |
| POST | `/users/upload` | Import Excel massal, admin-only. `name` dipaksa huruf besar. |
| GET | `/users/:id/areas` | Mounted bareng `/api/users` (file `userArea.routes.js`). |

## Area

| Method | Path | Keterangan |
|---|---|---|
| GET | `/areas` | Disaring area yang di-assign buat role terbatas. |
| POST | `/areas` | Admin-only. Field: `code, name, checkin_radius_meters, timezone, channel_id`. |
| PUT | `/areas/:id` | Admin-only. Field: `code, name, checkin_radius_meters, timezone, channel_id, rayon, wilayah`. `rayon`/`wilayah` (opsional, null/kosong = hapus) dipakai sebagai field SAP BusinessPartner (`U_Rayon`/`U_Wilayah`) saat NOO di area ini di-approve. |
| DELETE | `/areas/:id` | Admin-only, ditolak kalau masih dipakai. |

## Channel

| Method | Path | Keterangan |
|---|---|---|
| GET | `/channels` | |
| POST | `/channels` | Admin-only. Field: `code, name`. |
| PUT | `/channels/:id` | Admin-only. Field: `code, name, sap_group_code, list_num`. `sap_group_code` = customer group SAP, salah satu dari `100, 102-108` atau null/kosong (selain itu 400); wajib ada sebelum NOO di channel ini bisa di-approve. `list_num` (opsional, null/kosong = hapus) = price list SAP (`ListNum` pada BusinessPartner, dikirim ke gateway sebagai `priceList`), bilangan bulat bebas (tidak ada allow-list seperti `sap_group_code`). |
| DELETE | `/channels/:id` | Admin-only, ditolak kalau masih dipakai Area/Class/Activity/User. |

## Payment Terms
*(termin pembayaran customer -- dipakai `payment_term_id` di NOO)*

| Method | Path | Keterangan |
|---|---|---|
| GET | `/payment-terms` | |
| POST | `/payment-terms` | Admin-only. Field: `code, name` (keduanya wajib). `group_num` BELUM bisa diisi saat create -- cuma lewat `PUT` setelahnya (admin boleh membuat term dulu sebelum tahu kode SAP-nya, sama seperti pola `Channel`). |
| PUT | `/payment-terms/:id` | Admin-only. Field: `code, name, group_num`. `group_num` (opsional, null/kosong = hapus) cuma divalidasi sebagai bilangan bulat (tidak ada allow-list). **Catatan:** gateway SAP sungguhan saat ini TIDAK punya field untuk payment terms sama sekali (lihat catatan di bagian NOO) -- `group_num` tersimpan sebagai data admin tapi belum ikut disinkron ke SAP. |
| DELETE | `/payment-terms/:id` | Admin-only. 400 (bukan 500 mentah dari FK constraint) kalau masih dipakai `customers.payment_term_id`. |

## Class
*(klasifikasi toko -- PASAR/GROSIR/dll, beda dari Channel)*

| Method | Path | Keterangan |
|---|---|---|
| GET | `/classes` | |
| POST | `/classes` | Admin-only. Field termasuk `channel_id` (null = semua channel). |
| PUT | `/classes/:id` | Admin-only. |
| DELETE | `/classes/:id` | Admin-only. |

## Customer Group

| Method | Path | Keterangan |
|---|---|---|
| GET | `/customer-groups` | |
| POST | `/customer-groups` | Admin-only. |
| PUT | `/customer-groups/:id` | Admin-only. |
| DELETE | `/customer-groups/:id` | Admin-only. |

## Activity (master activity + field builder)

| Method | Path | Keterangan |
|---|---|---|
| GET | `/activities` | |
| POST | `/activities` | Admin-only. |
| PUT | `/activities/:id` | Admin-only. |
| DELETE | `/activities/:id` | Admin-only. |
| GET | `/activities/:id/fields` | Daftar field dinamis milik satu activity. |
| PUT | `/activities/:id/fields` | Admin-only, ganti seluruh definisi field. |

## User Location

| Method | Path | Keterangan |
|---|---|---|
| POST | `/user-locations/ping` | Mobile kirim lokasi live (dipanggil berkala selagi app kebuka). |
| GET | `/user-locations` | |

## Dashboard

| Method | Path | Keterangan |
|---|---|---|
| GET | `/dashboard/spg` | Ringkasan target/visit/order/tim buat dasbor pribadi (SPG/MD/Sales) + tim (Supervisor ke atas). |

## Role Menu Access

| Method | Path | Keterangan |
|---|---|---|
| GET | `/role-menu-access` | Admin-only, seluruh baris override. |
| GET | `/role-menu-access/mine` | Dipakai Sidebar (web)/QuickMenu (mobile). `?platform=web\|mobile` (default web). |
| PUT | `/role-menu-access` | Admin-only. Body: `{ platform, channel_id, role, items: [{menu_key, visible}] }`. |

## Payroll

| Method | Path | Keterangan |
|---|---|---|
| GET | `/payroll` | |
| PUT | `/payroll/:userId/rate` | |
| PUT | `/payroll/:userId/hari-kerja` | |

## Incentive Rule

| Method | Path | Keterangan |
|---|---|---|
| GET | `/incentive-rules` | |
| GET | `/incentive-rules/progress` | |
| POST | `/incentive-rules` | |
| PUT | `/incentive-rules/:id` | |
| PUT | `/incentive-rules/:id/toggle` | Aktif/nonaktifkan rule. |
| DELETE | `/incentive-rules/:id` | |

## Excel Uploader
*(simpan file Excel apa saja ke S3, bukan cuma Visit Plan/User)*

| Method | Path | Keterangan |
|---|---|---|
| GET | `/excel-uploads/settings` | Admin-only. |
| PUT | `/excel-uploads/settings` | Admin-only. Bucket/region/endpoint/prefix/sub-folder. |
| POST | `/excel-uploads/settings/test` | Admin-only, tes tulis+hapus ke S3. |
| GET | `/excel-uploads` | Gerbang Menu Access (`excelUploader`). |
| POST | `/excel-uploads` | `multipart/form-data` field `files` (maks 10). |
| GET | `/excel-uploads/:id/download` | Balas link presigned S3, berlaku 5 menit. |
| DELETE | `/excel-uploads/:id` | Cuma yang upload sendiri atau admin. |

---

## Di luar `/api`

| Method | Path | Keterangan |
|---|---|---|
| POST | `/deploy-webhook` | **Publik** (diverifikasi HMAC signature GitHub). Auto-deploy saat push ke `main`. |
| GET | `/download/*` | **Publik**, static. Distribusi APK (`releases/`, gitignored, upload manual). |
| GET | `/uploads/*` | **Publik**, static. Foto-foto hasil upload (absen, activity, dll). |
| GET | `/` | **Publik.** Health check, balas `SFA API RUNNING 🚀`. |
