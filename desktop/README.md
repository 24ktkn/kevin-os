# Kevin-OS Desktop Companion (Electron)

Unified Windows Desktop Companion for **Kevin-OS × Schulich Medicine** that wraps your live web app (`https://kevin-os-xr4m.vercel.app`) while unlocking native desktop capabilities:

- **Persistent Western SSO Session (`persist:schulich`)**: Sign in once via Western/Duo MFA inside the app (`Tray → Sign in / Refresh Elentra SSO`) so on-demand Elentra module + Panopto caption pulls run smoothly without re-entering credentials every time.
- **Embedded AnkiConnect v2 Bridge (`:8765`)**: Replaces standalone `anki-bridge` scripts, adds `storeMediaFile` cropped slide JPEG uploads, in-place `edit_note_full`, `delete_notes`, and `change_deck` with automatic pre-mutation JSON rollback snapshots saved to `desktop/backups/`.
- **Real-Time UWO OneDrive Folder Watcher**: Monitors `C:\Users\Kevin\OneDrive - The University of Western Ontario\Schulich Medicine\` for `.pdf`, `.pptx`, `.docx`, `.srt`, and `.vtt` files, auto-normalizes `file-event.php.pdf` downloads, and pushes extracted slides + transcripts into Kevin-OS & the Clerkship Knowledge Vault.
- **Obsidian-Ready `.md` Notes Mirror**: Automatically writes clean Markdown copies of every Gemini pre-written notebook, personal edit, and DSSG/ISGL draft to `OneDrive\Schulich Medicine\Notes\` (automatically synced to OneDrive & Google Drive).

## Quick Start

```powershell
cd c:\Users\Kevin\Desktop\kevin-os\desktop
npm.cmd install
npm.cmd start          # Targets production Vercel (https://kevin-os-xr4m.vercel.app)
npm.cmd run dev        # Targets local Next.js dev server (http://127.0.0.1:3000)
```

Or double-click `start-desktop.bat`.

## Build Windows Installer (`.exe`)

```powershell
cd c:\Users\Kevin\Desktop\kevin-os\desktop
npm.cmd run build:win
```

Output installer lands in `desktop/dist/`.
