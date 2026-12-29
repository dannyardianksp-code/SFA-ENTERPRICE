# NOO Form Expansion — Web Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give supervisors a web page to approve/reject NOO (today mobile-only), and
give admins a web page to manage Payment Terms plus the two new fields on
Channels/Areas that the expanded NOO payload needs.

**Architecture:** `sfa-web` has no shared API-client abstraction — every existing page
(`channels/page.tsx`, `areas/page.tsx`, `customers/page.tsx`) does its own
`fetch(`${API_BASE_URL}/...`, { headers: { Authorization: \`Bearer ${token}\` } })`
reading the token from `localStorage`. New pages follow this exact convention; this
plan does not introduce a new API layer.

**Tech Stack:** Next.js (App Router), plain `fetch`, Tailwind classes (no component
library beyond what's already inlined per-page).

**Spec:** `D:/Project_SFA/Backend/docs/superpowers/specs/2026-12-29-noo-form-expansion-design.md`
**Depends on:** the companion backend plan
(`D:/Project_SFA/Backend/docs/superpowers/plans/2026-12-29-noo-form-expansion-backend.md`).
Independent of the companion mobile plan (both consume the same backend API, neither
depends on the other's code).

## Global Constraints

- No new shared API client, no new generic CRUD component — copy the exact
  per-page `fetch`/`useState` pattern already in `channels/page.tsx`/`areas/page.tsx`/
  `customers/page.tsx`.
- Role gating in the UI (`isAdmin`, `role === 'ADMINISTRATOR'`) is cosmetic only — the
  backend already enforces the real authorization (`USER_MANAGER_ROLES` for
  Payment Terms CRUD, `PLAN_WRITER_ROLES` for NOO decide). Mirror the existing pages'
  client-side role checks for a consistent UX, don't invent new ones.
- Do **not** add a UI for `channels.sap_group_code` or `users.sap_slpcode` — per the
  spec's non-goals, that gap is pre-existing and out of scope here. Only `list_num`
  (new, this feature) gets added to the Channels page.
- Menu registration goes through `SIDEBAR_MENU_GROUPS` in
  `app/utils/sidebar-menu.ts` — the single source this app already reads from for
  both the sidebar and Menu Access; don't hardcode a link anywhere else.

## Review Focus

- The NOO approval list must default to showing `PENDING_APPROVAL` rows (what a
  supervisor needs to act on), not every NOO ever submitted — matches the mobile
  `NooApprovalListScreen`'s default behavior.
- A NOO blocked because its channel has no SAP mapping (`resolveSapRefs`'s 400s) must
  surface that message on the decide page, not a generic "failed" — the existing
  `decide`/`retry-sync` backend responses already carry a clear message; just don't
  swallow it.
- Approving must disable the button immediately (no double-submit) — same risk the
  mobile `NooDecideScreen` already guards against with its `deciding`/`activeAction`
  state.
- A 409 response (already decided by someone else between page load and click) must
  re-fetch and show the current state, not display a raw error toast and leave stale
  Setujui/Tolak buttons visible.
- The Payment Terms, Channels, and Areas pages must keep working for a user with no
  `ADMINISTRATOR` role exactly as today (list visible, form/actions hidden) — don't
  regress the existing `isAdmin` gate while adding the new fields.

---

### Task 1: Payment Terms admin page

**Files:**
- Create: `app/payment-terms/page.tsx`
- Modify: `app/utils/sidebar-menu.ts`

**Interfaces:**
- Consumes: `GET/POST /api/payment-terms`, `PUT/DELETE /api/payment-terms/:id`
  (from the backend plan).
- Produces: a page at `/payment-terms`, structurally identical to
  `app/channels/page.tsx` (list + search + create/edit form + delete, admin-only
  form/actions), with `code`/`name`/`group_num` fields instead of
  `code`/`name`/`sap_group_code`.

- [ ] **Step 1: Copy `app/channels/page.tsx` to `app/payment-terms/page.tsx`**

Rename all `Channel`-flavored identifiers/strings (`channels` → `paymentTerms`,
"Channel Management" → "Payment Terms Management", endpoint path `/channels` →
`/payment-terms`, form field `sap_group_code` → `group_num` with a plain numeric
input, no fixed allow-list — unlike `sap_group_code`'s `SAP_GROUP_CODES` list, there
is no equivalent client-side restriction needed, the backend doesn't enforce one
either per the backend plan).

- [ ] **Step 2: Register the sidebar entry**

In `sidebar-menu.ts`'s `ADMIN` group, add
`{ key: 'paymentTerms', href: '/payment-terms', label: 'Payment Terms', icon: CreditCard }`
(import `CreditCard` from `lucide-react` alongside the existing icon imports).

- [ ] **Step 3: Manually verify**

Run the dev server (`npm run dev`), log in as an admin, create/edit/delete a payment
term, confirm the delete-guard message appears when deleting one referenced by a
customer (set one up via direct API call or wait for Task 5/6 of this plan to test
end-to-end).

- [ ] **Step 4: Commit**

```bash
git add app/payment-terms/page.tsx app/utils/sidebar-menu.ts
git commit -m "feat(noo): payment terms admin page"
```

---

### Task 2: `list_num` on Channels, `rayon`/`wilayah` on Areas

**Files:**
- Modify: `app/channels/page.tsx`
- Modify: `app/areas/page.tsx`

**Interfaces:**
- Consumes: `PUT /api/channels/:id` with `list_num`, `PUT /api/areas/:id` with
  `rayon`/`wilayah` (both from the backend plan).

- [ ] **Step 1: Add `list_num` to the Channels form and table**

Extend `form` state (`{ code, name, list_num: '' }`), add one input next to
Code/Name (plain numeric text input, same styling as the existing two), include it
in the `handleSubmit` body, add a "Pricelist (ListNum)" column to the table.

- [ ] **Step 2: Add `rayon`/`wilayah` to the Areas form and table**

Same shape: extend `form` state, add two text inputs next to the existing
Code/Name/Timezone/Channel fields, include them in `handleSubmit`, add two columns
to the table.

- [ ] **Step 3: Manually verify**

Run the dev server, set a `list_num` on a channel and `rayon`/`wilayah` on an area,
confirm they persist across a page reload (i.e. the GET response round-trips them —
no backend change needed here, this only breaks if Task 1/4 of the backend plan
missed a field, which would be a backend bug to report, not fixed here).

- [ ] **Step 4: Commit**

```bash
git add app/channels/page.tsx app/areas/page.tsx
git commit -m "feat(noo): expose list_num (channels) and rayon/wilayah (areas) in admin UI"
```

---

### Task 3: NOO approval list page

**Files:**
- Create: `app/noo/page.tsx`
- Modify: `app/utils/sidebar-menu.ts`

**Interfaces:**
- Consumes: `GET /api/noo?status=PENDING_APPROVAL` (default) and the other
  statuses the mobile `NooApprovalListScreen` already supports (check that file for
  the exact status filter list to mirror — `src/modules/noo/screens/NooApprovalListScreen/index.tsx`
  in the mobile repo, read-only reference, not modified here).
- Produces: a page at `/noo`, list-only (no create/edit form — this is an approval
  queue, not a master-data CRUD page), each row shows store name, submitter, channel,
  status badge, submitted date, and links to `/noo/${id}`.

- [ ] **Step 1: Write the list page**

Mirror `app/customers/page.tsx`'s list structure (search box, table, pagination) —
drop its GPS-distance feature (not relevant to an approval queue) and its
create/edit form (NOO creation stays mobile-only, this page's job is approve/reject).
Add a status filter (dropdown or tab strip) mirroring the mobile screen's status
options, defaulting to `PENDING_APPROVAL`.

- [ ] **Step 2: Register the sidebar entry**

In `sidebar-menu.ts`'s `SALES` group (same group as Orders/Report — this is an
approval action for supervisors, not an admin master-data screen), add
`{ key: 'nooApproval', href: '/noo', label: 'Approval NOO', icon: CheckCircle2 }`
(import `CheckCircle2` from `lucide-react`).

- [ ] **Step 3: Manually verify**

Run the dev server, log in as a `PLAN_WRITER_ROLES` account, confirm the list loads
and filters by status; log in as a `FIELD_ROLES` account, confirm the backend's
existing 403 surfaces as a clear message (not a blank page).

- [ ] **Step 4: Commit**

```bash
git add app/noo/page.tsx app/utils/sidebar-menu.ts
git commit -m "feat(noo): web approval queue list"
```

---

### Task 4: NOO detail/decide page

**Files:**
- Create: `app/noo/[id]/page.tsx`

**Interfaces:**
- Consumes: `GET /api/noo/:id`, `POST /api/noo/:id/decide`,
  `POST /api/noo/:id/retry-sync` (all existing + extended per the backend plan;
  `decide`'s `APPROVE` body now accepts `credit_line`/`debt_line`).
- Produces: a page at `/noo/[id]` showing every NOO field (reuse the same grouping
  as the mockup referenced earlier in this conversation: Identitas, Klasifikasi &
  Komersial, Data Pajak — read-only here, this page decides, it doesn't edit), the
  storefront photo, and, while `sap_sync_status === 'PENDING_APPROVAL'`: two numeric
  inputs (Credit Limit, Commitment Limit, blank submits as `0`) plus Setujui/Tolak
  buttons.

- [ ] **Step 1: Write the data-fetch + field display**

Mirror `app/customers/edit/[id]/page.tsx`'s param/fetch pattern
(`useParams`/`useEffect` fetching `GET /noo/:id`). Render every scalar + relation
field from the `Noo` shape (see the mobile `Noo` type in
`D:/PROJECT1/SFA/mobile/src/modules/noo/types/noo.ts` for the authoritative full
field list after the backend plan lands — same fields, this is a second consumer of
the same API, not a redefinition) in simple labeled rows, grouped into the three
sections. Render `noo_photo_url` as an `<img>` when present.

- [ ] **Step 2: Add the Credit Limit / Commitment Limit inputs + Setujui/Tolak**

Two numeric inputs (local `useState<string>`, blank parses to `0` on submit — same
rule as the mobile plan's Task 7), a reject-reason textarea shown on "Tolak" click
(mirrors the mobile `NooDecideScreen`'s `showRejectInput` toggle), and the two action
buttons calling `POST /noo/:id/decide` with the appropriate body.

- [ ] **Step 3: Handle 409 and disable-while-submitting**

On any decide call: disable both buttons immediately on click; on a 409 response,
re-fetch the NOO and re-render (the fetched `sap_sync_status` will no longer be
`PENDING_APPROVAL`, which already hides the action buttons per Step 2's condition) —
mirrors the mobile `NooDecideScreen`'s `result.status === 409` handling, without
needing to replicate its SYNCING-timeout/offline-specific states (web admins retry
by refreshing, that's an acceptable, simpler UX for this page).

- [ ] **Step 4: Manually verify**

Run the dev server, approve one NOO with Credit Limit/Commitment Limit filled in,
confirm the resulting `sapSync` status and message render clearly (including a
deliberately-unmapped-channel case, producing the `resolveSapRefs` 400, to confirm
Review Focus's "surface the real message" requirement); reject one NOO with a reason,
confirm it's stored.

- [ ] **Step 5: Commit**

```bash
git add app/noo/[id]/page.tsx
git commit -m "feat(noo): web approve/reject page with credit/commitment limit"
```

---

## Self-review notes (pre-filled, from the author's own pass)

- Spec coverage: Payment Terms admin (design doc's "what's left to the builder" #3),
  `list_num`/`rayon`/`wilayah` admin exposure (same), and the whole second ask from
  this conversation ("web approval page") are each a task above.
- Proportion check: this plan is deliberately thin on the detail page's exact field
  layout (Task 4, Step 1) since it's a straight read-model mirror of the mobile
  `Noo` type, not a new design — spelling out every field name here would just be a
  stale copy of that type the moment the backend plan changes it.
- Review Focus: default-to-pending-status (Task 3), real-error-surfacing (Task 4
  Step 4), no-double-submit and 409-refresh (Task 4 Step 3), and the existing
  isAdmin-gate-unchanged check (Task 2, verified manually since these pages have no
  existing automated test suite to extend) are each named with the step that covers
  them.
