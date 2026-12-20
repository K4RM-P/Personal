# What to ask McKesson Canada

Contact: McKesson Canada **E-Commerce Services / Third Party Interfaces** team (via your account rep).
Context: Vantis POS is a front-store point-of-sale for independent Ontario pharmacies. It already
imports the WEBCAT catalogue. We want to send front-store purchase orders and receive invoices
electronically for pharmacies that are McKesson customers, with the pharmacy's consent and credentials.

Please send, for each item:

1. **Integration documentation.** The Web Services / "Hub API" specification used by third-party
   order and receiving systems (the one Kroll and PharmacyPOS use): endpoints, authentication,
   message formats (order, order acknowledgement, invoice / ASN, price file), error codes, rate limits.
2. **A test (sandbox) environment** and test credentials, so nothing is ever sent to production
   while developing.
3. **Credentials per pharmacy.** How a pharmacy authorizes Vantis (API key, user, certificate), how
   credentials are rotated, and whether one integration approval covers all Vantis pharmacies.
4. **File formats, if the web service is not available:** the PharmaClik **order upload template**
   (layout, field positions, line limits, how a PO number and ship-to are carried), the
   **invoice download** format, and the **price/catalogue file** format beyond WEBCAT. Real sample
   files from your own account are even better (put them in `samples/mckesson/`).
5. **Controlled-substance rules.** Whether narcotic/controlled items can be ordered through the
   interface at all, what identifiers are required (pharmacist licence number, DIN, schedule), and any
   restrictions on third-party submission. Vantis never auto-orders these.
6. **Certification.** Any certification, testing or agreement required before going live, fees, and
   the expected timeline.
7. **Operational answers.** Order cut-off times, whether duplicate PO numbers are rejected
   (Vantis sends a unique PO number and never retries an unknown outcome), acknowledgement timing, and
   a support contact for integration issues.

Until these arrive, the McKesson adapters stay at "Needs spec from supplier" and manual export is used.
