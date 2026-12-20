# What to ask Kohl & Frisch (K&F)

K&F says it supports store-ordering platforms including auto-replenishment, Advance Shipping Notice
(ASN) and electronic invoicing, and third-party POS integration. In practice other systems upload
purchase-order files to K&F's FTP, with credentials supplied per pharmacy and the catalogue emailed.

Please ask for:

1. **Purchase-order file specification:** file type and layout (field positions or columns), file
   naming rules, required header fields (account number, PO number, ship-to, date), how quantities and
   units (each vs case) are expressed, end-of-file rules, and one real sample file.
2. **FTP details for our pharmacy:** host, port, **protocol (ask for SFTP or FTPS; plain FTP sends
   everything unencrypted)**, username, password, and the directories for orders, invoices/ASNs and
   acknowledgements. How often files are collected and what happens to a file that fails validation.
3. **Controlled items.** Ordering narcotics/controlled items requires a **pharmacist licence number**:
   exactly where it goes in the file and which items are treated as controlled.
4. **Catalogue:** the current catalogue file with a description of every column (item number, UPC,
   description, cost, retail/MSRP, pack size, DIN, controlled flag), how often it changes, and how price
   changes are signalled.
5. **Electronic invoice and ASN format:** layout, sample files, how substitutions and shorts are shown.
6. **Duplicate handling:** whether a re-uploaded PO number is rejected or processed twice. Vantis never
   resends an order whose outcome is unknown, but we need to know the safe behaviour.
7. **Test process:** a way to test without placing a real order, and a support contact.

Put the real sample files in `samples/kf/`. Until then the K&F adapter stays at "Needs spec from
supplier"; manual export and the column-mapping catalogue import already work.
