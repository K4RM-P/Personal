# Supplier sample files

Drop real files downloaded from your own pharmacy's accounts into these folders. They are used to
reverse-engineer each supplier format (field positions confirmed with GTIN check digits, known item
numbers and line totals that sum to the invoice total), exactly as was done for WEBCAT.

- `mckesson/`: PharmaClik invoice downloads, order upload templates or exports, any spec PDFs.
- `kf/`: the K&F catalogue, K&F invoices, order file examples, any spec PDFs.

**Files here may contain pricing and account details. Do not commit them to a public repository.**
Remove any account numbers if you can. See `docs/ordering/formats/` for what is needed per format.
