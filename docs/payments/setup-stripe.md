# Setting up Stripe Terminal at a pharmacy

**Hardware**: BBPOS WisePOS E, Stripe Reader S700 or S710. Server-driven (no SDK). Canada only, CAD only.

## What the pharmacy needs from Stripe

1. A Stripe account whose country is **Canada**, activated for in-person payments.
2. A Terminal **Location** in Canada (the POS creates one for you in step 3 if you give the address).
3. A **restricted API key** with: Terminal (write), PaymentIntents (write), Refunds (write). Dashboard > Developers > API keys > Create restricted key. Use `rk_test_...` first, `rk_live_...` for go-live.
4. For Interac, nothing extra: the POS requests both `card_present` and `interac_present`.

## Pair

1. On the reader open the settings menu and read the **registration code**.
2. POS: Settings > Card payments > Terminal type **Stripe Terminal**, Environment, paste the restricted key, **Save**.
3. Enter the registration code, a label, and the pharmacy address (first time only), press **Register reader**.
4. Press **Test connection**. Expect "Terminal online".

## Run a test transaction

1. Use test keys and a simulated reader (registration code `simulated-wpe`), or a physical reader with Stripe's test card.
2. Ring a $1.00 sale, choose Card, Debit, Charge. The panel "Waiting for customer on terminal" appears.
3. Physical test card: amounts ending in `00` approve, `05` declines (https://docs.stripe.com/terminal/references/testing). Interac test: use the Interac test card.
4. Confirm the sale completes and the receipt shows brand, entry method, auth code.
5. Refund the sale from Refunds. For an Interac card the screen says to tap or insert the card on the reader.
6. Cancel test: start a charge and press Cancel payment. Expect "Cancelled, not charged".
7. Optional automated run: set `STRIPE_TEST_RESTRICTED_KEY` in `.env.payments` and run `npx vitest run src/__tests__/payments/live.test.ts`.
