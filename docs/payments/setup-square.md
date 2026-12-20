# Setting up Square Terminal at a pharmacy

**Hardware**: Square Terminal. Canada, CAD. Interac supported.

## What the pharmacy needs from Square

1. A Square account in Canada with the Terminal activated.
2. They must be able to sign in to the Vantis portal (the OAuth connection is made there; Vantis holds the app secret, never the POS).

## Connect and pair

1. POS: Settings > Card payments > Terminal type **Square Terminal** > **Save**.
2. Press **Connect Square**. The system browser opens the Vantis portal; sign in and approve. Back in the POS press **Check connection**.
3. Pick the Square **location**.
4. Press **Create pairing code**. On the Terminal choose Sign in > Use a device code and type the code (valid 5 minutes). Press **Check pairing**.
5. Press **Test connection**.

## Run a test transaction

1. Sandbox first: use the sandbox test device ids from https://developer.squareup.com/docs/devtools/sandbox/testing (Interac approved `388b5a08-a77c-48ef-ad2a-4a790e6f2789`, buyer cancels `841100b9-ee60-4537-9bcf-e30b2ba5e215`).
2. Real Terminal: ring a $1.00 sale, Card, Charge, tap a card.
3. Interac: the receipt and recovery screens treat card brand `INTERAC` as debit. A refund must be done on the Terminal ("tap or insert the card").
4. Optional: set `SQUARE_SANDBOX_ACCESS_TOKEN` in `.env.payments` and run the live tests.

## Notes

- Square access tokens last 30 days. The portal refreshes them; the POS re-fetches hourly and caches in safeStorage.
- If the connection is revoked in Square, the POS says "Square is not connected yet. Press Connect in Settings > Payments."
