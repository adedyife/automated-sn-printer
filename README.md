# Automated Serial Number Barcode Pipeline

Automated Node.js pipeline configured for your **`SN PRINTER`** Google Sheet, **Google Sheets Print Studio Sidebar**, and **Zebra ZT411CN** thermal transfer printer. It reads serial numbers, per-row quantity (`NUMBER OF COPIES` / `QUANTITY`), and label dimensions (**Width** and **Height** in inches), validates/sanitizes inputs, and generates:

1. **Raw ZPL** (`^XA ... ^XZ`) tuned for the **Zebra ZT411CN** (preserves loaded thermal-transfer ribbon mode — never emits `^MTD`, uses Mode `N` Code 128 and `Yu Gothic UI Semibold` TrueType `^GFA` bitmaps).
2. **Exact-size PNG** label images (`300 DPI` default) matching your BarTender sticker layout.
3. **Multi-page vector PDF** (`batch-labels.pdf`) sized in exact physical inches (`72 pt/in`), ready for 100%-scale printing.

---

## 1. Configured Google Sheet Layout (`SN PRINTER`)

Your connected sheet (`Sheet1`) uses these columns:

| MODEL *(ignored)* | SN | NUMBER OF COPIES *(or QUANTITY)* | WIDTH | HEIGHT | HANDLED | UPDATED_AT |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `MF960B` | `83251211434414` | `3` | `1.693` | `0.591` | | |

- **NUMBER OF COPIES / QUANTITY**: Number of stickers to print for that serial number (defaults to `1` if blank).
- **WIDTH & HEIGHT**: Entered in **inches** for the barcode template area (e.g., `1.693 × 0.591` in).
- **HANDLED**: Leave blank (or enter `NO` / `FALSE` / `Pending`) for rows you want printed. Processed rows are updated automatically to `Generated` / `Printed` along with `UPDATED_AT`.
- **Privacy Guard**: Only allowlisted columns (`SN`, `NUMBER OF COPIES`/`QUANTITY`, `WIDTH`, `HEIGHT`, `HANDLED`, `UPDATED_AT`, optional `DPI`) are read or logged to `output/audit-log.csv`. `MODEL` and any other columns are never stored in logs or ZPL output.

---

## 2. Quick Install on Any Windows Laptop

Download and double-click **`install-automated-print.bat`** from the repository:
- Installs directly to **`C:\Automated-Print`** (falls back to `%USERPROFILE%\Automated-Print` only if `C:\` is restricted).
- Automatically installs portable Node.js if missing, installs npm dependencies, detects any installed `ZDesigner` Zebra printer, and creates a **`SN Printer Agent`** shortcut on the Desktop.

---

## 3. Running from the Google Sheets Sidebar (`SN Print Studio`)

1. Double-click **`SN Printer Agent`** on your Desktop (or run `.\start-printer-agent.cmd` from the install folder).
2. In your Google Sheet, open **SN Printer → Open Print Studio** to launch the sidebar:
   - **Multi-Sheet / Multi-User Support**: Choose which sheet tab to print from using the **Target Sheet** dropdown (or click **`+ New Tab`** to duplicate an existing tab cleanly with all headers & formatting for a teammate and automatically register it in `PRINT_SHEETS`).
   - **Live Telemetry**: Shows **Agent Online / Offline**, connected printer & DPI, pending serials, and total sticker count (sum of `NUMBER OF COPIES` / `QUANTITY`) for the selected sheet.
   - Click **`Print "<SheetName>"`** to process & print that tab immediately from the connected laptop.
   - Use **`Reprint Selected`** to clear `HANDLED` on highlighted rows and reprint them, or toggle **`Auto-Print New Rows`** for hands-free printing.
   - Use the **`PRINT_SHEETS`** tab (`SHEET_NAME`, `ENABLED`, `NOTES`) to disable (`NO`) any tab you want hidden from the sidebar selector. Any duplicated tab with valid `SN`, `WIDTH`, and `HEIGHT` columns is automatically detected even if not yet listed in `PRINT_SHEETS`. (Your `Config` model-size lookup tab is automatically ignored by the print selector.)

### Manual CLI Launchers (PowerShell / CMD)
```powershell
cd "C:\Automated-Print"
.\start-printer-agent.cmd   # Wait for Google Sheet Sidebar triggers (recommended)
.\run-pipeline.cmd          # Process pending rows once immediately
.\watch-pipeline.cmd        # Auto-poll every 15s without Sidebar trigger
.\list-printers.cmd         # List installed Windows printers
```

---

## 4. Setting Up the Google Apps Script Sidebar & Web App

1. Open your **`SN PRINTER`** Google Sheet and click **Extensions → Apps Script**.
2. Paste `apps-script/SN-PRINTER-WebApp.gs` (or `apps-script/Code.example.gs` with your own `API_TOKEN`) into `Code.gs` and **Save**.
3. Click **+** next to **Files** → **HTML**, name it **`Sidebar`**, paste [apps-script/Sidebar.html](apps-script/Sidebar.html), and **Save**.
4. Click **Deploy → Manage deployments → Edit** (or **New deployment**) → **Web app** (**Execute as:** `Me`, **Who has access:** `Anyone`) → **Deploy**, and put the Web app URL + token in `.env`.
5. Reload your Google Sheet — the **SN Printer** menu will appear automatically.

---

## 5. Run Tests

```powershell
npm.cmd test
```
