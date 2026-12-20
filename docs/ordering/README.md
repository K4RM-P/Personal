# Supplier ordering

Front-store ordering for independent Ontario pharmacies: suggested and automatic reorders, purchase
orders, sending to McKesson Canada and Kohl & Frisch (K&F), and receiving (invoices, cost updates,
stock). Dispensary ordering stays in the dispensing system (Kroll, PharmaClik Rx / Propel Rx, Fillware).

## Rules the code enforces

1. **Nothing is sent without a person approving it** unless auto-send is ON for that supplier
   (default OFF) and the order is inside the manager-set limits (max order value, max quantity per
   line). Anything outside waits for approval. (`evaluateAutoSend` in `src/shared/ordering.ts`)
2. **Controlled substances are never auto-ordered.** Items flagged controlled (Product or SupplierItem)
   and any item with a DIN the pharmacy has not explicitly allowed are excluded from suggestions and
   auto-orders. They can only be added by hand by a Manager. (`autoOrderExclusion`)
3. **Idempotent sending.** PO states: `DRAFT, APPROVED, SENDING, SENT, ACKNOWLEDGED,
   PARTIALLY_RECEIVED, RECEIVED, CANCELLED, FAILED, UNKNOWN`. Each transition is a compare-and-set
   persisted in SQLite, so a second send is refused. If the outcome is unknown the PO becomes
   `UNKNOWN` and the user must check the supplier portal. Anything left `SENDING` after a crash
   becomes `UNKNOWN` at startup, never resent. (`src/main/ordering/poService.ts`)
4. **Money is integer cents.** Quantities are in the supplier's selling unit. `SupplierItem.packSize`
   is how many "each" are in one selling unit; conversion is explicit (`costPerEach`,
   `sellingUnitsToEach`). WEBCAT links use pack size 1 (WEBCAT cost is per selling unit).
5. **Secrets** (account numbers, FTP/API passwords, the pharmacist licence number) are encrypted with
   Electron `safeStorage` (`src/main/ordering/secrets.ts`), never returned to the renderer, and never
   written to logs or the audit log.
6. **Audit.** Every PO change, supplier setting change and cost change is written to `OrderAuditLog`
   with user and time. Cost changes also go to `SupplierCostChange` (used by the cost report).
7. **Roles.** Manager only: approve, send, receive, rules, supplier settings, reports. Cashiers can
   view the order pad and add "we're out of this" requests.

## Reorder maths

- `MINMAX`: reorder when on hand + on order <= min; order up to max.
- `AUTO`: velocity = units sold in the window (default 28 days) / days. Reorder point =
  ceil(velocity x (lead time + safety days)); order-up-to = reorder point + ceil(velocity x cycle days).
  Defaults: lead time 1 day (per supplier), safety 3 days, cycle 7 days. Zero velocity never orders.
- Quantity is rounded UP to whole selling units. Open and draft orders count as "on order".

## Stock tracking (important)

Before this feature the POS did not change `Product.currentOnHand` on sales. Ordering needs it, so
Settings, Suppliers has **Track stock on hand from sales** (default OFF so existing installs behave
exactly as before). When ON: a completed sale reduces stock (clamped at zero), voiding a completed
sale puts it back, and receiving adds to it. Refunds do not restock automatically (returned
medication is often not resalable). Enter starting counts before turning it on.

## Adapters and status

| Adapter | Key | Status today |
| --- | --- | --- |
| Manual / export (PDF, CSV, quick-order list, "I placed this order") | `manual` | **Ready**, every supplier |
| McKesson order upload file | `mckesson-file` | **Needs spec from supplier** |
| McKesson Web Services / Hub API | `mckesson-direct` | **Needs spec** ("Requires McKesson integration approval") |
| K&F FTP | `kf-ftp` | **Needs spec** (settings screen is ready; plain FTP shows a warning) |
| Fake supplier (demo/tests) | `fake` | Ready, but **cannot exist in packaged builds** |

No file format, field layout, endpoint or FTP path is guessed anywhere. The parser/generator stubs
in `src/main/ordering/parsers/` and the adapters refuse to run (`NeedsSpecError`) until
`FORMATS.<name>.confirmed` is set after validation against real files in `samples/`.

## Column-mapping import (works today)

For invoices and catalogues the user maps columns (CSV/delimited or fixed width) in a wizard; the
mapping is saved per supplier. This is not a guess at a supplier format: the user defines it. Excel
files: save as CSV first.

- Catalogue: staged as an inactive `SupplierCatalogBatch`, previewed, then committed. Linked items get
  the new cost, items missing from the file are flagged `discontinued` (still sellable), nothing is
  deleted, `Product.costOverridden` and `Product.isPinned` are respected, products with a matching
  barcode are linked automatically.
- Invoice: matched to the PO by item number then UPC (UPC with a different item number is a
  substitution). Extras, shorts and overs are flagged. The invoice number and file hash are unique, so
  an invoice can never be applied twice. A "price changes from this invoice" summary is shown first.

## Daily job

At the configured time (default 21:30) a draft PO per supplier is built from the order pad (a supplier
that already has a draft is skipped so edits are never overwritten). Managers get a non-blocking
notice, for example "2 draft orders ready: McKesson (14 items, $312.40), K&F (6 items, $88.10)".

## Files

- Pure rules (tested): `src/shared/ordering.ts`
- Services: `src/main/ordering/*`, IPC: `src/main/ipc/orderingHandlers.ts`
- UI: `src/renderer/src/screens/OrderingScreen.tsx`, `components/ordering/*`
- Tests: `src/__tests__/ordering/`
- Requests to send: `mckesson-request.md`, `kf-request.md`. Formats: `formats/`.
