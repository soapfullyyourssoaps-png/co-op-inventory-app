# Co-op Inventory App Prototype v15

Run locally:

```bash
cd path/to/co_op_inventory_app
python3 -m http.server 8000
```

Open http://localhost:8000 in your browser.

## v15 updates

- Expanded the Finances tab into Summary, Sales Ledger, Expenses, Profit View, and Reports / Register.
- Sales ledger is automatically fed from dated sales entries.
- Added manual expense/fee/payout register entries.
- Added estimated profit reporting by annual, quarterly, and monthly periods.
- Added optional Cost of Goods tracking that can be turned on or off in Settings.
- When COGS is enabled, Items includes an editable Unit Cost field and financial reports include COGS.
- Added a date-range financial register export as CSV.
- CSV exports open in Excel and can be imported into Google Sheets.
- Added printable financial register report.

## Storage note

This prototype stores data locally in IndexedDB in the browser. Export JSON before clearing browser data or moving devices.


Version: v16


v16 update: Finances > Summary now mirrors the Dashboard Quarter and Month Detail section.


## v17 GitHub inventory seed fix
This build uses a fresh local database name and repairs missing shelf quantities from the spreadsheet seed data. If Items appear but Current Inventory is blank or zeroed, use Settings → Repair seed inventory quantities.
