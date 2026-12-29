# NOO Form Expansion — Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add every new SAP BusinessPartner field the user specified (branch, payment
terms, pricelist, credit/commitment limits, tax identity, address detail, photo) to the
NOO create/decide flow, so an approved NOO carries a complete BusinessPartner payload
with no manual SAP data entry afterward.

**Architecture:** Additive only — no change to the existing two-transaction
decide/retry-sync flow, no new control-flow paths. New DB columns feed
`buildBusinessPartnerPayload` (the single existing payload builder); one new
master-data table (`payment_terms`) follows the exact CRUD pattern already used by
`channels`/`areas`/`classes`.

**Tech Stack:** Express, Sequelize (raw `.define()` models, no migrations CLI — plain
numbered `.sql` files in `migrations/`), MySQL/MariaDB.

**Spec:** `docs/superpowers/specs/2026-12-29-noo-form-expansion-design.md`

## Global Constraints

- snake_case for DB columns and request body keys; camelCase for parsed `values` inside
  controllers — matches every existing file in `src/controllers`.
- New small fixed-choice fields are `DataTypes.ENUM`, not free text and not a lookup
  table (`branch`, `sub_group`, `pkp_status`) — per spec, these are plain enums.
- `payment_terms` is the one genuinely new master-data table — mirror
  `channel.model.js` / `channel.routes.js` exactly (same route shape: `GET /`,
  `POST /`, `PUT /:id`, `DELETE /:id`, same `USER_MANAGER_ROLES` gate, same
  "reject delete if still referenced" pattern already in `channel.routes.js`).
- `buildBusinessPartnerPayload` in `src/controllers/noo.controller.js` (around line 545)
  is the only place that builds the BusinessPartner JSON — every new field is added
  there.
- The new NOO-only required fields (branch, sub_group, payment_term_id, kelurahan,
  kecamatan, kabupaten, pkp_status, nik/npwp block, photo) are validated in a
  **new, NOO-specific validator**, not added to `validateCreatePayload` in
  `customer.controller.js` — that function is shared with plain (non-NOO) customer
  creation, which must not suddenly require SAP tax fields.
- `credit_line`/`debt_line` are supervisor-set, at decide (APPROVE) time only — never
  accepted in `exports.create`'s body, default to `0` when omitted at approve time.
- No new edit/PATCH endpoint for a pending NOO row — per spec, correcting any field
  (new or old) stays reject-and-resubmit. Do not add one.
- No migration backfill for rows already `PENDING_APPROVAL`/`SYNC_FAILED`/`DRY_RUN`
  when this ships — per spec, those rows get rejected and resubmitted through the new
  form, not auto-defaulted.

## Review Focus

- A NOO submitted as `PKP` with no NIK sent, or `NON_PKP` with no NPWP fields sent,
  must still 400 clearly (the required-ness of NIK vs NPWP flips on `pkp_status`, easy
  to get backwards — see Task 3's exact truth table).
- `U_IDU_IDTKU`'s two cases (NPWP present vs `NON_PKP` with no NPWP) must both compute
  the right 6-zero suffix — a swapped condition silently sends wrong tax ID data to SAP.
- `arAccount` must follow `Branch`, not `Area` — a NOO with Branch=BANDUNG but an Area
  physically in Jakarta must still get the Bandung AR account, since Branch (not Area)
  is the field the user specified drives it.
- Deleting a `payment_terms` row still in use by a NOO/customer must be rejected with a
  clear count, same as `channel.routes.js`'s existing delete-guard — otherwise a NOO
  row is left pointing at a deleted `payment_term_id`.
- `exports.decide`'s REJECT path must stay unaffected by `credit_line`/`debt_line` —
  these only apply (and are only validated) on the APPROVE path.

---

### Task 1: Migration + models for new columns and `payment_terms`

**Files:**
- Create: `migrations/039-add-noo-form-expansion-fields.sql`
- Create: `src/models/paymentTerms.model.js`
- Modify: `src/models/customer.model.js`
- Modify: `src/models/channel.model.js`
- Modify: `src/models/area.model.js`
- Modify: `src/models/relations.js`

**Interfaces:**
- Produces: `PaymentTerms` model (`code`, `name`, `group_num` INTEGER nullable,
  `status` ENUM `ACTIVE`/`INACTIVE` default `ACTIVE`, tableName `payment_terms`,
  `freezeTableName: true` — same shape as `channel.model.js`).
- Produces: `Customer` model gains: `branch` ENUM(`BANDUNG`,`JAKARTA`) nullable,
  `sub_group` ENUM(`RITEL`,`GROSIR`,`N_USER`,`NKA`,`LKA`) nullable,
  `payment_term_id` INTEGER nullable, `kelurahan` STRING nullable,
  `kecamatan` STRING nullable, `kabupaten` STRING nullable,
  `pkp_status` ENUM(`PKP`,`NON_PKP`) nullable, `nik` STRING nullable,
  `npwp_number` STRING nullable, `npwp_nama` STRING nullable,
  `npwp_alamat` TEXT nullable, `credit_line` DECIMAL(15,2) NOT NULL DEFAULT 0,
  `debt_line` DECIMAL(15,2) NOT NULL DEFAULT 0, `noo_photo_url` STRING nullable.
- Produces: `Channel` model gains `list_num` INTEGER nullable.
- Produces: `Area` model gains `rayon` STRING nullable, `wilayah` STRING nullable.
- Consumes: existing migration numbering/style — read `migrations/034-...sql` and
  `migrations/035-...sql` first for exact `ALTER TABLE` syntax this project uses.

- [ ] **Step 1: Write the migration SQL**

Follow the style of `migrations/034-add-noo-sap-fields-to-customers.sql` exactly
(plain `ALTER TABLE ... ADD COLUMN`, one `CREATE TABLE` for `payment_terms`). Add a
`fk_customers_payment_term_id` foreign key to `payment_terms(id)`, nullable (NOO rows
created before this ships have no payment term).

- [ ] **Step 2: Apply the migration to the local dev database and confirm it runs clean**

Run it the same way prior migrations in this repo are applied (check `README.md` or
`package.json` scripts for the project's migration-runner command — there is no ORM
migration CLI here, these are plain `.sql` files).

- [ ] **Step 3: Add the new model + extend the three existing models**

`paymentTerms.model.js` mirrors `channel.model.js`'s structure exactly. Add the new
attributes to `Customer`/`Channel`/`Area` using the same `DataTypes.ENUM(...)` /
`DataTypes.DECIMAL(15, 2)` syntax already used elsewhere in these files.

- [ ] **Step 4: Add the `Customer.belongsTo(PaymentTerms)` association**

In `src/models/relations.js`, follow the exact pattern already used for
`Customer.belongsTo(Channel, ...)`/`Customer.belongsTo(Area, ...)` (same file) so
`Customer.findAll({ include: [...] })` can include `PaymentTerms`.

- [ ] **Step 5: Run the existing test suite, confirm nothing broke**

Run: the project's backend test command (check `package.json`).
Expected: PASS, same count as before this task (no new tests yet — this task is pure
schema/model, covered by Task 3's validation tests and Task 5's payload tests).

- [ ] **Step 6: Commit**

```bash
git add migrations/039-add-noo-form-expansion-fields.sql src/models/paymentTerms.model.js src/models/customer.model.js src/models/channel.model.js src/models/area.model.js src/models/relations.js
git commit -m "feat(noo): add schema for NOO form expansion fields"
```

---

### Task 2: Payment Terms CRUD + extend Channel/Area admin fields

**Files:**
- Create: `src/routes/paymentTerms.routes.js`
- Modify: `src/app.js`
- Modify: `src/routes/channel.routes.js`
- Modify: `src/routes/area.routes.js`

**Interfaces:**
- Consumes: `PaymentTerms` model from Task 1.
- Produces: `GET/POST /api/payment-terms`, `PUT/DELETE /api/payment-terms/:id` —
  same auth/role gate and response shape as `channel.routes.js`.
- Produces: `PUT /api/channels/:id` additionally accepts `list_num` (nullable
  integer, same undefined/null/empty-string handling as `sap_group_code` in the same
  file — but with NO fixed-list validation, since `list_num` is a free SAP pricelist
  ID, unlike `sap_group_code`'s `SAP_GROUP_CODES` allow-list).
- Produces: `PUT /api/areas/:id` additionally accepts `rayon`, `wilayah` (nullable
  strings, same `undefined`/`null`/empty-string handling already used for
  `checkin_radius_meters` in the same file).

- [ ] **Step 1: Write `paymentTerms.routes.js`**

Copy `channel.routes.js` verbatim as a starting point, replace `Channel` with
`PaymentTerms`, `code`/`name` unchanged, replace `sap_group_code` handling with
`group_num` (same undefined/null/empty-string/integer-parse shape, no fixed
allow-list — any integer or null is accepted). Replace the delete-guard's four
`.count()` calls with one: `Customer.count({ where: { payment_term_id: req.params.id } })`.

- [ ] **Step 2: Mount the new router**

In `src/app.js`, add `app.use('/api/payment-terms', require('./routes/paymentTerms.routes'))`
next to the existing `/api/channels` line.

- [ ] **Step 3: Extend `channel.routes.js`'s PUT handler**

Add `list_num` to the destructured body and to `perubahan`, following the exact
undefined/null/empty-string branching already used for `sap_group_code` in the same
function, but validated only as "integer or empty", no allow-list check.

- [ ] **Step 4: Extend `area.routes.js`'s PUT handler**

Add `rayon`, `wilayah` to the destructured body and to `perubahan`, nullable strings,
trimmed, empty string treated as `null` (same shape as `ownerName`/`address` handling
in `customer.controller.js`'s `validateUpdatePayload`).

- [ ] **Step 5: Write tests**

For `paymentTerms.routes.js`: create/list/update/delete-when-in-use (mirror whatever
existing test file covers `channel.routes.js` — find it under `tests/` and copy its
shape). For the two PUT extensions: one test each confirming the new field persists
and empty-string clears it to `null`.

- [ ] **Step 6: Run tests, verify pass**

Run: the project's backend test command, scoped to the new/changed files.
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/routes/paymentTerms.routes.js src/app.js src/routes/channel.routes.js src/routes/area.routes.js tests/
git commit -m "feat(noo): payment terms CRUD, list_num on channels, rayon/wilayah on areas"
```

---

### Task 3: NOO-specific field validation

**Files:**
- Modify: `src/controllers/noo.controller.js`

**Interfaces:**
- Consumes: `validateCreatePayload` from `customer.controller.js` (unchanged, still
  called first).
- Produces: new function `validateNooExpansionFields(body)` → `{ errors: string[],
  values: {...} }`, called from `exports.create` right after
  `validateCreatePayload`, with both error arrays concatenated before the existing
  `if (errors.length > 0) return sendError(...)` check.

New required fields and their exact truth table (from the spec — do not re-derive):

| Field | Required when |
|---|---|
| `branch` | always; must be exactly `BANDUNG` or `JAKARTA` |
| `sub_group` | always; must be one of `RITEL`,`GROSIR`,`N_USER`,`NKA`,`LKA` |
| `payment_term_id` | always; must resolve to an existing `payment_terms` row (checked in `exports.create`, not in the pure validator — same pattern as `customer_group_id`/`area_id`/`channel_id` today: pure validator only checks it parses as a positive int, the DB existence check happens in `exports.create` after, alongside the other `findByPk` calls) |
| `kelurahan`, `kecamatan`, `kabupaten` | always; non-empty trimmed strings |
| `pkp_status` | always; must be exactly `PKP` or `NON_PKP` |
| `nik` | required **iff** `pkp_status === 'NON_PKP'` |
| `npwp_number`, `npwp_nama`, `npwp_alamat` | required **iff** `pkp_status === 'PKP'` (all three together) |
| NOO photo | handled in Task 4, not this task's validator |

- [ ] **Step 1: Write failing tests for the validator**

In whatever test file already covers `noo.controller.js`'s create validation (find
it under `tests/`), add cases: missing branch → error; invalid branch value → error;
missing sub_group → error; `pkp_status=NON_PKP` with no `nik` → error; `pkp_status=NON_PKP`
with `nik` and no npwp fields → passes; `pkp_status=PKP` with no npwp fields → error;
`pkp_status=PKP` with all three npwp fields and no `nik` → passes.

- [ ] **Step 2: Run tests, verify they fail**

Run: the project's backend test command, scoped to this file.
Expected: FAIL (function doesn't exist yet).

- [ ] **Step 3: Implement `validateNooExpansionFields`**

Pure function, same style as `validateCreatePayload` (trims strings, pushes to an
`errors` array, returns `{ errors, values }` with camelCase keys: `branch`, `subGroup`,
`paymentTermId`, `kelurahan`, `kecamatan`, `kabupaten`, `pkpStatus`, `nik`,
`npwpNumber`, `npwpNama`, `npwpAlamat`).

- [ ] **Step 4: Wire it into `exports.create`**

Call it alongside the existing `validateCreatePayload(req.body)`, concatenate both
`errors` arrays before the existing early-return. Add `payment_term_id`'s existence
check (`PaymentTerms.findByPk`) alongside the existing `group`/`area`/`channel`
lookups, same `if (!x) return sendError(...)` pattern. Pass the new `values.*` fields
through to `Customer.create({...})` alongside the existing fields.

- [ ] **Step 5: Run tests, verify pass**

Run: the project's backend test command, scoped to this file.
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/controllers/noo.controller.js tests/
git commit -m "feat(noo): validate branch/sub-group/payment-term/tax-identity fields"
```

---

### Task 4: NOO photo upload

**Files:**
- Modify: `src/routes/noo.routes.js`
- Modify: `src/controllers/noo.controller.js`

**Interfaces:**
- Consumes: `upload.middleware.js` (existing configured multer instance — see
  `src/middleware/upload.middleware.js`) and `fileGateway.service.js`'s
  `resolveLinks(ids)` (see its use in `attendance.controller.js` for the exact
  pattern to mirror).
- Produces: `POST /api/noo` now also accepts a multipart `photo` field (required);
  `GET /api/noo` and `GET /api/noo/:id` responses have `noo_photo_url` resolved to a
  signed URL the same way `clock_in_photo_url` is resolved in
  `attendance.controller.js` — same "don't cache, it expires" contract (see `API.md`'s
  existing note on this for Attendance/Visit, extend it with one line for NOO).

- [ ] **Step 1: Add `upload.single('photo')` middleware to the NOO create route**

In `noo.routes.js`, same way `upload.middleware.js` is attached to whichever existing
route uploads a single photo (check `visit.routes.js` or `attendance.routes.js` for
the exact call shape).

- [ ] **Step 2: Require the photo in validation, store its path**

In `exports.create`, 400 if `req.file` is absent (mirrors however the existing photo-
required check works for Attendance clock-in — find it in `attendance.controller.js`
and match its error-message style). Store `req.file.path` (or whatever the existing
pattern stores — match it exactly) as `noo_photo_url` on `Customer.create(...)`.

- [ ] **Step 3: Resolve the photo URL on read**

In `exports.getAll` and `exports.getById`, after fetching rows, resolve
`noo_photo_url` through `fileGateway.resolveLinks` the same way `attendance.controller.js`
resolves `clock_in_photo_url`/`clock_out_photo_url`.

- [ ] **Step 4: Update `API.md`**

Add one line under the NOO section noting `noo_photo_url` is a signed URL with the
same non-caching contract as the other photo fields (per
`feedback_backend_api_md` convention — this file gets updated in the same commit as
the endpoint change).

- [ ] **Step 5: Write/extend tests**

Cover: create without a photo → 400; create with a photo → 201 with `noo_photo_url`
stored; GET resolves it to a signed URL (mock `fileGateway.resolveLinks` the same way
existing Attendance tests do).

- [ ] **Step 6: Run tests, verify pass**

Run: the project's backend test command, scoped to NOO + fileGateway mocks.
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/routes/noo.routes.js src/controllers/noo.controller.js API.md tests/
git commit -m "feat(noo): require and store a storefront photo on submission"
```

---

### Task 5: Extend the SAP BusinessPartner payload

**Files:**
- Modify: `src/controllers/noo.controller.js`

**Interfaces:**
- Consumes: `customer.branch`, `.sub_group`, `.payment_term_id` → `refs.paymentTerms`
  (needs to be resolved in `resolveSapRefs`, see Step 2), `.kelurahan`, `.kecamatan`,
  `.kabupaten`, `.pkp_status`, `.nik`, `.npwp_number`, `.npwp_nama`, `.npwp_alamat`,
  `.credit_line`, `.debt_line` (from Task 1/3/6), `refs.channel.list_num` (from
  Task 2).
- Produces: `buildBusinessPartnerPayload` returns a payload object with these
  additional top-level keys: `GroupNum` (from `refs.paymentTerms.group_num`),
  `ListNum` (from `refs.channel.list_num`), `CreditLine` (from `customer.credit_line`),
  `DebtLine` (from `customer.debt_line`), `arAccount` (computed, see Step 3); and
  these additional `udf` keys: `U_Branch`, `U_Sub_Group1` (display label, not the
  enum key — see Step 1's mapping table), `U_Kelurahan`, `U_Kecamatan`,
  `U_Kabupaten`, `U_PKP`, `U_IDU_NIK`, `LicTradNum`, `U_IDU_NamaNPWP`,
  `U_IDU_AlmtNPWP`, `U_IDU_JenisCustomer` (computed), `U_IDU_IDTKU` (computed),
  `U_Rayon` (from `refs.area.rayon`), `U_Wilayah` (from `refs.area.wilayah`).

- [ ] **Step 1: Write the three pure computation helpers + their tests first**

```js
const ARACCOUNT_BY_BRANCH = {
  JAKARTA: '1130100-000-000',
  BANDUNG: '1130200-000-000',
}

const SUB_GROUP_LABELS = {
  RITEL: 'Ritel',
  GROSIR: 'Grosir',
  N_USER: 'N User',
  NKA: 'NKA',
  LKA: 'LKA',
}

const arAccountForBranch = (branch) => ARACCOUNT_BY_BRANCH[branch] ?? null

const jenisCustomerForPkp = (pkpStatus) =>
  pkpStatus === 'PKP' ? 'Badan Usaha' : 'Perorangan'

// npwpNumber null/empty -> '000000'; present -> npwpNumber + '000000'
const idtkuFor = (npwpNumber) => `${npwpNumber || ''}000000`
```

Write unit tests for all three (table-driven: both branches, both pkp statuses, npwp
present/absent) in the same test file that already covers
`buildBusinessPartnerPayload` — find it under `tests/unit/noo.controller.test.js`
(referenced in the file's own exports comment at the bottom).

- [ ] **Step 2: Run tests, verify they fail**

Run: the project's backend test command, scoped to this file.
Expected: FAIL (functions don't exist).

- [ ] **Step 3: Implement the three helpers, make tests pass**

Add them directly above `buildBusinessPartnerPayload` in `noo.controller.js`.

- [ ] **Step 4: Resolve `PaymentTerms` in `resolveSapRefs`**

In `resolveSapRefs` (around line 1279), add `PaymentTerms.findByPk(customer.payment_term_id, { transaction: t })`
to the existing `Promise.all`, and a `!paymentTerms` 400 check (same message style as
the existing `!channel`/`!area` checks) — "payment term NOO ini tidak ditemukan,
hubungi admin". Add `paymentTerms` to the returned `refs` object.

- [ ] **Step 5: Extend `buildBusinessPartnerPayload`**

Add every new top-level and `udf` key listed in this task's Interfaces block, reading
from `customer`/`refs` exactly as specified. `U_Sub_Group1` sends the **label**
(`SUB_GROUP_LABELS[customer.sub_group]`), not the raw enum key — matches the spec's
field table.

- [ ] **Step 6: Extend `NOO_RELATIONS`**

Add `{ model: PaymentTerms, attributes: ['id', 'code', 'name'] }` so `GET /noo` /
`GET /noo/:id` responses include it (mirrors the existing `Area`/`Channel`/
`CustomerGroup` entries in the same array).

- [ ] **Step 7: Write/extend the full-payload test**

Extend whatever existing test asserts the full shape of `buildBusinessPartnerPayload`'s
output (same file as Step 1) to cover a complete customer with every new field set,
asserting every new key's exact value.

- [ ] **Step 8: Run tests, verify pass**

Run: the project's backend test command, scoped to this file.
Expected: PASS, including every pre-existing assertion in this file (no regressions
in the existing field set).

- [ ] **Step 9: Commit**

```bash
git add src/controllers/noo.controller.js tests/
git commit -m "feat(noo): extend SAP BusinessPartner payload with branch/tax/payment-terms fields"
```

---

### Task 6: Credit Limit / Commitment Limit on approve

**Files:**
- Modify: `src/controllers/noo.controller.js`

**Interfaces:**
- Consumes: `req.body.credit_line`, `req.body.debt_line` (only read when
  `action === 'APPROVE'`).
- Produces: `POST /noo/:id/decide` with `{ action: 'APPROVE', credit_line?, debt_line? }`
  — both optional, non-negative numbers, default `0`; a negative or non-numeric value
  (when provided) 400s before the transaction opens.

- [ ] **Step 1: Write failing tests**

Cases: APPROVE with no credit_line/debt_line → both persist as `0`; APPROVE with
valid positive numbers for both → both persist as given; APPROVE with
`credit_line: -1` → 400, no transaction side effects (customer row stays
`PENDING_APPROVAL`); same for `debt_line`. Add to
`tests/unit/noo.controller.test.js` or the integration test file that already covers
`exports.decide` (find it under `tests/`).

- [ ] **Step 2: Run tests, verify they fail**

Run: the project's backend test command, scoped to this file.
Expected: FAIL.

- [ ] **Step 3: Implement validation + wiring**

In `exports.decide`, in the `action === 'APPROVE'` branch, before opening the first
transaction: parse `credit_line`/`debt_line` (default `0` if `undefined`), 400 if
provided and not a finite number `>= 0` (same style as this file's other inline
validation — see `action !== 'APPROVE' && action !== 'REJECT'` check just above for
the existing error-response convention). Pass the parsed values into the existing
`customer.update({ noo_sync_attempts: attempt, sap_sync_status: 'SYNCING', ... })`
call inside the first transaction (same object, two more keys: `credit_line`,
`debt_line`).

- [ ] **Step 4: Run tests, verify pass**

Run: the project's backend test command, scoped to this file.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/controllers/noo.controller.js tests/
git commit -m "feat(noo): supervisor sets credit/commitment limit on approve"
```

---

## Self-review notes (pre-filled, from the author's own pass)

- Spec coverage: every field in the design doc's "Final field list" table is covered
  by Task 3 (inputs), Task 4 (photo), Task 5 (payload), or Task 6 (approve-time
  limits) — `U_IDU_CC_CHANNEL`/`U_IDU_CC_GRPCUST`/`U_IDU_CC_SALESMAN`/`U_IDU_AREA`/
  `CardCode`/`CardName`/`GroupCode`/`Street`/`Phone1` are pre-existing and untouched.
- No task leaves a function or type undefined that a later task's step references —
  `PaymentTerms` (Task 1) is used in Task 2's routes, Task 3's existence check, and
  Task 5's `resolveSapRefs`/`NOO_RELATIONS`; `list_num`/`rayon`/`wilayah` (Task 1/2)
  feed Task 5's payload.
- Review Focus items each map to an explicit test: NIK-vs-NPWP truth table → Task 3
  Step 1; IDTKU both cases → Task 5 Step 1; arAccount-follows-Branch-not-Area →
  Task 5 Step 1/7; payment-terms delete-guard → Task 2 Step 5; decide REJECT
  unaffected by credit/debt lines → implicit in Task 6 (REJECT branch untouched, not
  re-tested — acceptable, it's a no-op on an unrelated code path).
