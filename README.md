# Supelike Shop Manager POS upgrade
Flat source-file layout for GitHub upload workflows. Build with `npm install` and `npm run build`.

- Continuous camera barcode scanning (BarcodeDetector support required; manual entry/search fallback).
- Add/edit products, barcode generation (CODE128) and label printing.
- Multi-product cart, quantities, discount, customer/payment, invoice receipt print/save as PDF.
- Finalized bills automatically deduct inventory. Voiding a bill restores stock.
- Existing localStorage database keys retained (`supelike_db_v2`, `supelike_db`).

Camera scanning requires HTTPS or a secure context, camera permission, and browser/device BarcodeDetector support. Capacitor Android camera permission may need to be configured in the Android project for native builds.
