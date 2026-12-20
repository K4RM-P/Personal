# Setting up Clover (Flex, Mini) at a pharmacy

**Hardware**: Clover Flex, Clover Mini (US and Canada). Cloud Pay Display (over the internet) or REST Pay Display (local network).

## What the pharmacy needs from Clover

1. A Clover merchant account. If TD is the processor, TD's Clover devices use this adapter.
2. The **Cloud Pay Display** app installed from the Clover app market, **started** on the device (or **REST Pay Display** for local).
3. The device **serial number** (Setup app > Devices).
4. Vantis's Clover app must be installed on the merchant (done through the portal connect step).

## Connect and pair

1. POS: Settings > Card payments > **Clover**, enter the serial number, connection (`cloud` or `local`) and, for local, the device IP. **Save**.
2. Press **Connect Clover** (opens the Vantis portal in the browser), approve, then **Check connection**.
3. Press **Verify device**. Press **Test connection**.
4. Local only: the device certificate must be trusted by the PC (Clover dev CA for sandbox, Clover Prod Terminal Server Root CA for production).

## Run a test transaction

1. Canada test cases: https://docs.clover.com/dev/docs/testing-rest-pay-flows-canada.md (sale $51.00 on Discover, Interac sale $52.00 with chequing and PIN, refunds).
2. Ring a $51.00 sale, Card, Charge. The customer taps or inserts on the device while the POS waits.
3. Interac refund: the card must be inserted and the PIN entered on the device.
4. Cancel: press Cancel payment (sends `POST /v1/device/cancel`).
5. Optional: set `CLOVER_SANDBOX_ACCESS_TOKEN` and `CLOVER_SANDBOX_DEVICE_SERIAL` and run the live test.

## Notes

- Clover cannot tell debit from credit for non-Interac cards, so the surcharge guard only catches Interac.
- Void works for 25 minutes after the sale; after that the POS refunds.
