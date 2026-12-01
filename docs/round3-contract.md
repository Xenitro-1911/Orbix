# Orbix round 3: shared API contract

All paths are under `/api`. All guards, auth and error conventions stay as in the existing backend
(401 without session, 404 for companies the user is not a member of, 403 for viewers on writes,
409 for unique violations, 422 for validation). Errors are `{"detail": "text"}`.
`{id}` is the company id. Database tables already added: `location_keywords(keyword_id, location_id, keyword)`
(see database/location_keywords_migration.sql).

## C1. Locations: edit and keywords
- `GET /companies/{id}/locations` rows: `{location_id, name, address, phone, is_active, keywords: [string]}`
- `POST /companies/{id}/locations` body `{name, address?, phone?, keywords?: [string]}`
- `PATCH /companies/{id}/locations/{location_id}` body `{name?, address?, phone?, is_active?, keywords?: [string]}`
  - `keywords`, when present, REPLACES the whole list. Trim, 2-60 chars, max 20, de-duplicate case-insensitively.
  - Returns the updated row (same shape as GET). 404 if the location is not in this company, 409 duplicate name in the company, 422 invalid.
  - `is_active=false` hides the location from pickers in Add/Import but keeps its invoices.

## C2. Sharp PDF preview (stateless render, no PDF is ever stored)
- `POST /companies/{id}/imports/render` multipart: `file` (PDF), `page` (1-based int), `dpi` (int, default 200, min 72, max 250)
  - Same limits and validation as extract (PDF only, 8 MB, max 5 pages). Longest image side capped at 3200 px.
  - Response: `image/png` bytes with header `X-Scale` = image pixels per PDF point. Never JSON.
- CHANGE to `POST /companies/{id}/imports/extract`: `pages[].image` is now always `null` (images come from the render endpoint).
  `pages[].width`, `height`, `words` and everything else stay. The client keeps the `File` in memory and requests page images lazily.

## C3. Location suggestion from invoice text (added to the extract response)
- `location_suggestion: {location_id: int|null, candidates: [{location_id, name, keywords_matched: [string]}]}`
- The backend scans ALL words of ALL pages (case-, accent- and whitespace-insensitive, whole-word or multi-word phrase match) for the company's ACTIVE locations' keywords.
  Exactly one location matched -> `location_id` is set; zero or several matched -> `location_id` is null (candidates lists every match, may be empty).
- Suggestions are only suggestions: `confirm` still requires an explicit `location_id`.

## C4. Bulk add invoices
- `POST /companies/{id}/invoices/bulk` body `{invoices: [{supplier_id, location_id, category_id, invoice_no, issue_date, amount, due_date?}]}` (1 to 50 rows)
- All-or-nothing in ONE transaction using the same `insert_invoice()` validation as the single add (cross-company checks, duplicate invoice_no per supplier, also duplicates inside the batch).
- 201 `{created: [invoice rows with due_date filled by the trigger]}`.
- On any problem: 422 `{"detail": "Row 3: amount must be greater than 0 (and 1 more problem)", "errors": [{"row": 2, "field": "amount", "message": "..."}]}` (row is 0-based) and NOTHING is inserted. 409 is not used here: duplicates are reported as row errors in the same 422 shape.

## C5. Invoice detail ("dossier")
- `GET /companies/{id}/invoices/{invoice_id}` ->
  `{invoice: {invoice_id, invoice_no, issue_date, due_date, amount, status, state, source},
    supplier: {supplier_id, name, reg_number, iban, email, payment_terms_days},
    location: {location_id, name}, category: {category_id, name},
    payments: [{payment_id, paid_date, amount, method}],
    import: {import_id, file_name, status, created_at, confirmed: {...fields exactly as stored in confirmed_json}} | null}`
- 404 if the invoice is not in this company. `state` is paid | overdue | due_soon | upcoming as elsewhere.
- Rows from `GET /companies/{id}/invoices` now also include `location_id`, `supplier_id`, `category_id`.

## C6. Location-aware reports
- Optional query param `location_id` on: `summary`, `invoices/due-soon`, `invoices/overdue`, `spend/by-supplier`, `spend/by-category`, `spend/monthly`, `payments`.
  A location from another company returns 404 (not empty data).
- NEW `GET /companies/{id}/spend/by-location` -> `[{location_id, name, is_active, invoice_count, total_spend, unpaid_amount, overdue_amount, overdue_count}]`
  including locations with no invoices (zeros), sorted by total_spend desc then name.

## View registration (unchanged)
`window.OrbixApp.registerView`, `ctx`, `api.get/post` (JSON only), `toast`, `money`, `esc`, `fmtDate`, `go`, `refresh` as already implemented in frontend/app/js/shell.js.
`api.post` has no PATCH: for PATCH, multipart and bulk-error details use `fetch(..., {credentials: "same-origin"})` directly and map `{"detail"}` errors; on 401 go to "/".
