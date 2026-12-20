# Setting up Moneris Go at a pharmacy

**Hardware**: Moneris Go Terminal, Go PIN Pad. This is **not** Moneris Core (V400c, Desk/5000, Move/5000).

## What the pharmacy needs from Moneris

1. A Moneris Go merchant with the integrated Go integration enabled.
2. **Store ID** and **API token** (Merchant Resource Center admin settings), the **integration config code** (`istConfigCode`) and the terminal's **ECR number** (terminal ID). Moneris provides these; test credentials come from Moneris Client Consulting (ClientConsulting@moneris.com).
3. The terminal set to **Go Integrated**, operational mode **Cloud**, entering the last 9 digits of the 13-digit Merchant ID from the welcome email (3 attempts).
4. Firewall allowing the Moneris cloud hosts on port 443 (list in https://developer.moneris.com/moneris-go/docs/cloud-integration.md).

## Pair

1. POS: Settings > Card payments > **Moneris Go**, Environment, Store ID, API token, config code, terminal ID, **Save**.
2. Press **Verify credentials** (sends `getDeviceInfo`). Press **Test connection**.

## Run a test transaction

1. Test environment: amount ranges decide results per https://developer.moneris.com/moneris-api/docs/simulator.md (Visa `$11.00` to `$50.99` approves, `$51.00` to `$60.00` declines). The test environment can be offline for maintenance (check developer.moneris.com).
2. Ring an $11.00 sale, Card, Charge, tap a Moneris test card.
3. Cancel is done on the terminal (cloud has no POS cancel). The POS will show "Still unknown" and the customer prompt timeout (status 5452) resolves it.
4. Interac refunds need the card present on the terminal.
5. Optional: set the `MONERIS_GO_TEST_*` values and run the live test.

## Existing Moneris installs

Installs configured with the old Moneris option (the V400c IP and port) migrate to **Moneris Core (coming soon)** and keep their saved IP and port. Use Manual mode until the Core spec arrives.
