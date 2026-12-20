# Accounts, approvals and certifications to apply for (priority order)

Priority is by pharmacy market share (Moneris about 33%, Global Payments about 24%, Chase about 16%, TD about 6%; Clearly Payments estimate, rough) and by how fast each can be done. The first five unlock the Phase 1 live sandbox runs. Environment variables for each are in `.env.payments.example` (POS) and the portal list below.

## A. Unblock Phase 1 live testing and go-live

1. **Stripe** (minutes, free). https://dashboard.stripe.com/register. Canadian account for the pharmacies' own use; for Vantis testing a test-mode account is enough. Create a restricted key (Terminal, PaymentIntents, Refunds). Order a WisePOS E or S710 for hardware testing (a simulated reader needs none). Stripe Connect OAuth is a documented follow-up (see the portal docs), not needed for the pasted-key path.
2. **Square** (same day). https://developer.squareup.com/apps. Create an application, note the Application ID and Secret, register redirect URLs `<portal>/connect/square/callback` for sandbox and production, create a sandbox Canadian seller. Required scopes: PAYMENTS_WRITE, PAYMENTS_READ, DEVICE_CREDENTIAL_MANAGEMENT, MERCHANT_PROFILE_READ. A Square Terminal is needed for real-device testing; the documented sandbox device ids need none. (Whether Square reviews OAuth apps before other sellers can connect: not confirmed in the docs read. Check the OAuth overview when you register.)
3. **Moneris** (days to weeks). https://developer.moneris.com (Moneris Go docs). Request test credentials (store id, API token, integration config code, terminal ids) and test cards from Client Consulting: ClientConsulting@moneris.com. Request test Go Terminal(s). Certification is required before production: https://developer.moneris.com/moneris-go/docs/moving-to-production.md. Note: the test environment has scheduled offline periods.
4. **Clover** (days, free, approval takes longer). https://sandbox.dev.clover.com/developer-home/login and https://docs.clover.com. Create a global developer account (covers sandbox and production), create a **semi-integrated** app, obtain the App ID and Secret, register `<portal>/connect/clover/callback`, request the required permissions in the Global Developer Dashboard, get the **Remote App ID (RAID)**, install the app on a sandbox test merchant (Canada), and use a Flex/Mini dev kit. Clover requires **app approval** before production: the Canada test plan needs a recorded video of the POS and device together (https://docs.clover.com/dev/docs/testing-rest-pay-flows-canada.md). The Clover REST Pay permission names were not published in the docs read; confirm in the dashboard.
5. **Helcim** (days). Email tier2support@helcim.com for a **developer test account** and a loaner Smart Terminal (3 months). https://devdocs.helcim.com/docs/testing-the-payment-hardware-api.md

## B. Phase 2 (partnerships, no public API)

6. **Moneris Core semi-integrated Direct ECR spec** (request already pending at api@moneris.com / ClientConsulting@moneris.com). See `moneris-core-spec-needed.md`. Altona's V400c needs this.
7. **Global Payments Canada** developer program or middleware partner (Lightspeed uses Fiska Payment Bridge). See `global-payments-spec-needed.md`.
8. **Chase Payment Solutions Canada**. https://developer.payments.jpmorgan.com plus a partnership contact; possibly middleware (Lightspeed uses eConduit). See `chase-spec-needed.md`.
9. **TD Merchant Solutions / Fiserv** for legacy Ingenico devices (TD Clover devices are already covered by the Clover adapter). See `td-spec-needed.md`.

## C. Environment variables to set

Portal (Vercel project, **not changed by this work**; set when you are ready):

| Variable | Purpose |
|---|---|
| `PAYMENT_TOKEN_ENC_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts OAuth tokens at rest. Losing it disconnects every pharmacy. |
| `SQUARE_APP_ID`, `SQUARE_APP_SECRET`, `SQUARE_ENV` | Square OAuth app (`sandbox` or `production`) |
| `CLOVER_APP_ID`, `CLOVER_APP_SECRET`, `CLOVER_ENV` | Clover OAuth app (`sandbox` or `production`) |

Also run the new Supabase migration `supabase/migrations/20261219000000_payment_connections.sql`.

POS: no production variables. Live sandbox runs read `.env.payments` (git-ignored): `STRIPE_TEST_RESTRICTED_KEY`, `STRIPE_TEST_LOCATION_ID`, `SQUARE_SANDBOX_ACCESS_TOKEN`, `HELCIM_TEST_API_TOKEN`, `HELCIM_TEST_DEVICE_CODE`, `CLOVER_SANDBOX_ACCESS_TOKEN`, `CLOVER_SANDBOX_DEVICE_SERIAL`, `MONERIS_GO_TEST_STORE_ID`, `MONERIS_GO_TEST_API_TOKEN`, `MONERIS_GO_TEST_IST_CONFIG_CODE`, `MONERIS_GO_TEST_TERMINAL_ID`.
