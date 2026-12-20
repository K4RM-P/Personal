# Setting up Helcim Smart Terminal at a pharmacy

**Hardware**: Helcim Smart Terminal (GEN1/GEN2), Card Reader GEN3. "API mode" required.

## What the pharmacy needs from Helcim

1. A Helcim account with a Smart Terminal.
2. An **API access configuration** and token (All Tools > Integrations > API Access Configurations) with: Transaction Processing (positive transaction or higher), Transaction Processing **Admin** (for refunds), General read, Settings read.
3. **API mode** turned on in the account. The terminal registers automatically at the next login.
4. For testing, a developer test account (email tier2support@helcim.com).

## Pair

1. On the terminal, log in, then Switch and put it into pairing mode. It shows a **4 character code**.
2. POS: Settings > Card payments > **Helcim Smart Terminal**, paste the API token, enter the code, **Save**.
3. Press **Pair terminal**. The terminal shows a message on its screen. Press **Test connection**.

## Run a test transaction

1. Developer test account: amounts decide the result (https://devdocs.helcim.com/docs/testing-in-person-transactions): `.00` to `.50` approve, `.51` pick up card, `.55` do not honor, `.65` to `.99` generic decline. Turn off in-person Fee Saver while testing.
2. Ring a sale ending `.00`, Card, Charge, tap the card on the terminal.
3. **Cancel**: Helcim has no cancel API. Press Cancel on the terminal. The POS will show "Still unknown", and a Manager confirms "Not charged" with a note. This is expected.
4. **Debit/Interac refunds** are done on the terminal with the card present. The POS cannot read the result: after the customer taps, a Manager confirms from the terminal receipt.
5. Optional: set `HELCIM_TEST_API_TOKEN` and `HELCIM_TEST_DEVICE_CODE` in `.env.payments` and run the live test.
