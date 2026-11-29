# SmartBitz POS — Windows Desktop (Electron) Build & Code-Signing Guide

## Prerequisites on Windows 10 / 11 Build Machine

1. Node.js 20 LTS or 22 LTS (`npm` included).
2. Configure **public** client build environment variables before building `dist/` (never put `SUPABASE_SERVICE_ROLE_KEY`, `STAFF_SESSION_SECRET`, `OPENROUTER_API_KEY`, or integration secrets into the desktop build):
   - `VITE_SUPABASE_URL` — your Supabase project HTTPS URL.
   - `VITE_SUPABASE_ANON_KEY` — your Supabase public anon/publishable key.
   - `VITE_API_ORIGIN` — your deployed production SmartBitz API HTTPS origin (for example `https://your-smartbitz-app.vercel.app`), so online `/api/*` requests from the desktop app reach the production backend when running from `127.0.0.1`.

## Build & Package Command (Windows x64)

```bash
npm install
npm run electron:dist:win
```

Outputs are generated in `release/`:
- `SmartBitz POS Setup 1.0.0.exe` (Windows x64 NSIS installer with Desktop & Start Menu shortcuts and Windows Add/Remove Programs uninstaller; preserves local offline POS data on uninstall).
- `SmartBitz-POS-1.0.0-Portable-x64.exe` (Windows x64 portable executable).

## Windows Code-Signing Requirements

`electron-builder.yml` intentionally sets `signExecutable: false` (which applies the Windows app icon and metadata without code signing) and does **not** include self-signed or invented certificates:
- Unsigned installers trigger Microsoft Defender SmartScreen ("Windows protected your PC" -> More info -> Run anyway) on first download/install.
- For production distribution without SmartScreen warnings, obtain a real **Windows Authenticode Code Signing Certificate** (OV or EV/Cloud HSM token such as DigiCert, Sectigo, or GlobalSign; EV or Azure Trusted Signing provides immediate SmartScreen reputation).
- Supply the certificate strictly via secure CI/build-machine environment variables (`CSC_LINK` + `CSC_KEY_PASSWORD`, or Azure Trusted Signing / SignTool hardware token integration) and enable signing only in your release CI environment.
