# Chase Canada (Scotiabank merchants): what is needed before we can build it

**Status**: placeholder only. The adapter class, config schema and a "Coming soon, contact Vantis" setup card exist. No protocol details are implemented or guessed.

**Integration route**: Ingenico Desk/Move with the semi-integrated (TSI) app, or the Chase Payment Terminal Application (WebSocket API)

**Blocked on**: Chase partnership and technical docs; possibly a middleware partner (Lightspeed uses eConduit)

## Documents to obtain

- The integration / ECR / API specification for the exact terminal models the pharmacy runs: message framing, transport (TCP port, TLS, WebSocket or HTTPS), authentication, and the full request and response field lists.
- Message definitions for: sale, refund (including Interac card-present rules), void or reversal, cancel of a pending request, and a transaction status lookup by reference or idempotency key (needed for our unknown-outcome recovery).
- Response and error code tables, including how a timeout or "result unknown" is reported.
- How debit versus credit and Interac are reported on a response (needed for the credit surcharge guard).
- Which receipt fields are returned (brand, last 4, entry method, auth code, AID, application label) and whether the terminal prints its own receipt.
- Test cards, simulator behaviour and amount-triggered outcomes for certification.

## Credentials and access

- Developer or partner account and sandbox / test merchant credentials.
- Test terminals (or a loaner), and the production credentials process for a pharmacy.
- A named technical contact.

## Certification steps

- Whatever certification script or test plan the provider requires (typically: approve, decline, cancel, timeout recovery, void, full and partial refund, Interac refund, receipt content), with logs or screenshots.
- Written approval before any pharmacy goes live.

## How to start

Register on developer.payments.jpmorgan.com and contact Chase Payment Solutions Canada partnerships. Ask which of TSI or the Payment Terminal Application applies to Canadian Ingenico terminals.

## Work remaining once the spec arrives

1. Implement `startCharge`, `getCharge`, `cancelCharge`, `voidCharge`, `startRefund`, `getRefund`, `pair` and `testConnection` in `src/main/payment/adapters/` (the engine, state machine, persistence, recovery UI, receipts and settings screens are already in place).
2. Replace the placeholder entry in `src/shared/paymentCatalog.ts` (remove `comingSoon`, add real fields).
3. Add a recorded-shape fixture in `src/__tests__/payments/fixtures/` and register it in `conformance.test.ts`.
4. Write `setup-<provider>.md` and run the live sandbox test.
