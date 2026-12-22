# Vantis License & Device API (v1)

Base URL: the portal origin (`PORTAL_URL`, e.g. `https://portal.vantispos.ca`). All bodies are JSON unless noted.
Content-Type `application/json`. All responses are `Cache-Control: no-store`.

## Token

Compact JWS, `alg: EdDSA` (Ed25519), `typ: JWT`, header `kid: "v1"`.

| claim | type | meaning |
|---|---|---|
| `org` | string (uuid) | organization id |
| `dev` | string (uuid) | device id the token was issued to. POS must reject a token whose `dev` != its own deviceId |
| `state` | `"active" \| "grace" \| "restricted"` | output of `computeLicenseStatus` |
| `graceEndsAt` | string (ISO-8601 UTC), optional | present when `state` is `grace` (or `restricted` after a grace that ended) |
| `reason` | string | machine reason: `ok`, `trialing`, `payment_failed`, `subscription_canceled`, `manual_paid_through_passed`, `no_active_subscription`, `unknown_status`, `override_force_active`, `override_force_restricted`, … |
| `trialEndsAt` | string (ISO-8601 UTC), optional | sent with `reason: "trial"` while an organization is on a free trial. The POS shows the days left and a reminder on the last three days |
| `bookingUrl` | string (https URL), optional | where "Book a call" goes. The POS falls back to the website contact page |
| `iat` | number (unix s) | issued at |
| `exp` | number (unix s) | `iat + 7 days` |

Example decoded payload:
```json
{ "org": "0b8f3c1e-5b7a-4d0e-9a55-1c2d3e4f5a6b", "dev": "7d1c9a52-3f0e-4b8e-8a6e-0d2f5c9b1e44",
  "state": "grace", "graceEndsAt": "2026-08-14T04:00:00.000Z", "reason": "payment_failed",
  "iat": 1786000000, "exp": 1786604800 }
```
Verification (POS): verify signature with the embedded public key, `dev` matches, `exp` in future. Anything else = no token.

## GET /api/license/public-key
`200 { "alg": "EdDSA", "kid": "v1", "publicKey": "<base64 SPKI DER>", "publicKeyPem": "-----BEGIN PUBLIC KEY-----…" }`

## POST /api/license/activate
Request: `{ "licenseKey": "VNTS-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX", "deviceId": "<uuid>", "deviceName": "string<=100", "os": "string<=100", "appVersion": "string<=40" }`
Creates/updates the `devices` row for (license, deviceId). Response `200 { "token": "<jwt>", "bookingUrl"?: "https://..." }`.
`bookingUrl` beside the token is an unsigned alternative to the claim; the claim wins. Unknown claims and fields are ignored by the POS.

## POST /api/license/check
Request: `{ "licenseKey", "deviceId", "appVersion" }`. Device must already be activated, else `404 device_not_activated` (POS then calls activate).
Updates `last_seen_at`, `app_version`, `last_state`. Response `200 { "token": "<jwt>" }`.

## POST /api/tickets/from-device  (multipart/form-data)
Fields: `licenseKey`, `deviceId` (validated exactly like /check), `subject` (<=200), `description` (<=10000), `severity` (`low|normal|urgent`), `appVersion`, `os`, `diagnostics` (JSON string, max 256 KB), optional file `screenshot` (`image/png`, max 5 MB).
Response `200 { "ticketNumber": "VT-000123" }`  (`VT-` + zero-padded ticket serial).

## Errors
Never contain a token. Shape: `{ "error": { "code": string, "message": string } }`.

| HTTP | code | when |
|---|---|---|
| 400 | `bad_request` | malformed/oversized body, bad field |
| 401 | `invalid_license` | unknown key **or** revoked key (identical response; no distinction leaked) |
| 404 | `device_not_activated` | /check or ticket from a device that never activated |
| 413 | `payload_too_large` | diagnostics > 256 KB or screenshot > 5 MB |
| 429 | `rate_limited` | per-IP and per-key limits; `Retry-After` header (seconds) |
| 500 | `server_error` | anything else |

Rate limits: 30 req/min/IP and 10 req/min/key on activate+check; 5 tickets/hour/key.
Restriction only ever comes from `computeLicenseStatus` (incl. admin override) inside a signed token. There is no other channel.

## One-time key generation
`npm run keys:generate` (scripts/generate-license-keys.ts) prints `LICENSE_SIGNING_PRIVATE_KEY` (base64 PKCS8 DER) and the public key. Put the private key only in the server env. Commit the public key into the POS at `src/main/license/public-key.ts`.

## License key format
`VNTS-` + 6 groups of 5 Crockford base32 characters (`0-9A-Z` without I, L, O, U), e.g. `VNTS-7K2QD-0M9XR-...`. That is 30 characters = 150 bits from `crypto.randomBytes`.
The originally sketched `VNTS-XXXX-XXXX-XXXX-XXXX` (16 characters) only holds 80 bits, which is too weak for a bearer secret, so the key is longer.
`normalizeKey` is tolerant: case, spaces, dashes and underscores are ignored and `O`/`I`/`L` are read as `0`/`1`/`1`; the sha256 hex of the normalized key is stored (`licenses.key_hash`), plus `key_last4` for display. The POS should treat the key as an opaque string (<= 100 chars) and send what the user typed.

## Status rules (`computeLicenseStatus`)
- Overrides first: `force_active` -> active, `force_restricted` -> restricted.
- Stripe: `active`/`trialing` -> active. `past_due`/`unpaid` -> grace until `firstPaymentFailedAt + graceDays` (if null: falls back to `currentPeriodEnd`, else grace until now+graceDays; never restricted without a timestamp), then restricted. `canceled` -> active until `currentPeriodEnd`, grace for `graceDays`, then restricted. `incomplete`, `incomplete_expired`, no subscription -> restricted. Any unrecognised status (including `paused`) -> grace (`unknown_status`, now + graceDays), logged, never restricted.
- Manual: active through the END of `manualPaidThrough` in America/Toronto (00:00 local the next day, DST-aware), then grace, then restricted. No date -> restricted.
- Boundaries: state is `grace` while `now < graceEndsAt`; at exactly `graceEndsAt` it is `restricted`; at exactly the period end it flips from active to `grace`.
- Revoked and unknown keys both return 401 `invalid_license`. A key whose org is restricted still receives a signed token with `state: "restricted"`.

## Notes
- Rate limiting is in-memory per serverless instance (best effort). Limits: 30/min/IP and 10/min/key for activate+check; 5 tickets/hour/key and 30/min/IP for tickets.
- Tickets from the POS store `{ os, data: <diagnostics> }` in `tickets.diagnostics`; the screenshot goes to the private `ticket-attachments` bucket at `<org>/<ticket>/<uuid>-screenshot.png`.
- `/api/health` cron: `0 6 */3 * *` runs on days 1, 4, 7, ... 31 of each month (not an exact 72h cadence; gap is 1-3 days at month end).
