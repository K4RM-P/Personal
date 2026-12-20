# McKesson PharmaClik order upload file

**Status: NOT CONFIRMED. No real sample file has been available, so nothing here is known.**

Every field below must be marked **confirmed** (verified against a real file) or **inferred**
(plausible but unproven) once a sample exists. Nothing may be marked confirmed from a guess.

## Needed

Order upload template or an export of an order, from PharmaClik (clients.mckesson.ca), plus any spec PDF. Place it in `samples/mckesson/`.

## How it will be confirmed (same rigour as WEBCAT)

- Field positions / columns: validate item numbers against the McKesson WEBCAT catalogue
  (`CatalogProduct.itemNumber`), UPC/GTIN fields with the check digit, quantities and unit costs
  against a known order.
- Line totals must sum to the invoice total.
- Write a parser with tests against the real files, then set `FORMATS.<name>.confirmed = true` in
  `src/main/ordering/parsers/formatStatus.ts`.

## Field table

| Field | Position / column | Type | Status |
| --- | --- | --- | --- |
| (none documented yet) | | | unknown |

Code that refuses to run until this is filled in: `src/main/ordering/adapters/mckessonFile.ts`.

Meanwhile, use the **column-mapping import** (Settings, Suppliers / Receiving, Invoice file), which
works with any CSV or fixed-width file the user maps by hand.
