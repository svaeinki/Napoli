# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Napoli is an **Electron desktop app** for managing a shoe repair shop's inventory. It uses SQLite for persistence, supports thermal ticket printing (58mm/80mm), a payment/installment system, and optional Dropbox cloud backups.

## Commands

```bash
# Install and compile native modules (required after yarn install)
yarn install && yarn run rebuild

# Run the app in development
yarn start

# Run all tests
yarn test

# Run a single test file
node --test scripts/tests/database-migration.test.js

# Syntax check
yarn run check:syntax

# Pre-release validation (syntax + audit + current-platform build)
yarn run release:check

# Build installers (run on native OS for best results)
yarn run build-mac     # .dmg
yarn run build-win     # .exe (NSIS)
yarn run build-linux   # .AppImage
```

**Note:** `better-sqlite3` is a native module. After updating Electron or Node versions, always run `yarn run rebuild` to recompile it (use `run` explicitly — Yarn's own built-in `yarn rebuild` command is a different thing and rebuilds against plain Node, not Electron). Requires Node >=20.

**Package manager:** This project uses **Yarn 4** via Corepack (pinned via the `packageManager` field in `package.json`; run `corepack enable` once). `.yarnrc.yml` sets `nodeLinker: node-modules` — Plug'n'Play is incompatible with electron-builder and native modules, so never remove it. Yarn 4 disables dependency build scripts by default; native packages that need them (`better-sqlite3`, `electron`, `electron-winstaller`) are allowlisted in `dependenciesMeta` in `package.json`. `resolutions` forces `node-gyp ^11` and `image-size ^2` to clear high-severity audit findings (`tar`, `image-size`); because `image-size` v2 changed its API, `excel4node` is patched via `.yarn/patches/excel4node-*.patch` — if you upgrade `excel4node`, re-check whether the patch is still needed (`yarn patch excel4node`). Do not use `npm` or `pnpm` — a mismatched package manager can produce a `node_modules` layout with `better-sqlite3` compiled against the wrong Node/Electron ABI, causing a `NODE_MODULE_VERSION` mismatch at startup.

## Architecture

### Process Model (Electron)
- **`main.js`** — Main process entry point. Only registers the app lifecycle and the IPC handlers; the code lives in **`src/proceso-principal/`**: `ciclo-vida.js` (whenReady, worker retry, 24 h backup, backup on quit), `ipc/*.js` (IPC handlers grouped by area, registered by `ipc/index.js`), `configuracion.js`, `respaldos.js`, `restauracion.js`, `exportaciones.js`, `ventana.js`, `sesion-dropbox.js`, `rutas.js`, `estado.js` (shared state, imported as `estadoApp`) and `utilidades.js`. This is the only process with Node.js access.
- **`src/preload.js`** — Context bridge exposing `window.electronAPI` to the renderer. All renderer↔main communication goes through this typed API.
- **`src/index.html`** + **`src/js/*.js`** — Renderer process. Vanilla JS, no bundler. Scripts are loaded in order via `<script>` tags.

### Database Layer
The DB layer has a two-tier failover design:

1. **`src/db-service.js`** (`DBService`) — Orchestrator. Normally runs DB operations in a worker thread. If the worker crashes or fails to start, it falls back to "legacy mode" (direct in-process access via `DatabaseManager`). A `modeTransitionQueue` promise-chain serializes mode switches to prevent race conditions.
2. **`src/db-worker.js`** — Worker thread that owns a `DatabaseManager` instance and communicates via `parentPort` messages.
3. **`src/database.js`** (`DatabaseManager`) — The actual `better-sqlite3` wrapper. Handles schema creation, migrations (via `ALTER TABLE`), and all SQL queries. All mutations use `db.transaction()`.

IPC channel naming convention: `db:*`, `pago:*`, `backup:*`, `dropbox:*`, `config:*`, `diag:*`, `app:*`

During a DB restore (`estadoApp.restauracionEnCurso = true`), all IPC handlers that touch the DB must return a busy error immediately using `respuestaBloqueoRestoreEscritura()` — see the IPC pattern below.

### IPC Handler Pattern

Every `ipcMain.handle` in `src/proceso-principal/ipc/*.js` follows this exact structure. Never use `throw` in IPC handlers — always return response objects:

```js
ipcMain.handle('db:ejemplo', async (_event, param) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:ejemplo', () => estadoApp.dbService.ejemplo(param));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});
```

- First param is always `_event` (underscore prefix — required by Electron API but never used).
- Read-only handlers use `respuestaBloqueoRestoreEscritura()` to block during restore, just like write handlers.
- All errors are returned as `{ success: false, error: string, code?: string }`.

### Renderer UI Pattern
Tab content is **not** in `index.html` — it's loaded dynamically at startup by `src/js/templateLoader.js` from `src/html/tab-*.html` fragments. All other JS modules wait on `window.templatesListos` (a Promise) before accessing the DOM.

Script load order in `index.html` is meaningful: `templateLoader.js` → `theme.js` → `utils.js` → `validacion.js` → `articulos.js` → `inventario.js` → `pagos.js` → `busqueda.js` → `backups.js` → `tickets.js` → `config.js` → `main.js`.

### Modal Event Listener Pattern

All modals use `AbortController` for listener cleanup — never add/remove listeners manually:

```js
let miModalAbortController = null;

function abrirModal() {
    if (miModalAbortController) miModalAbortController.abort();
    miModalAbortController = new AbortController();
    const { signal } = miModalAbortController;

    modal.addEventListener('click', handler, { signal });
    document.addEventListener('keydown', escHandler, { signal });
    modal.style.display = 'block';
}

function cerrarModal() {
    if (miModalAbortController) {
        miModalAbortController.abort();
        miModalAbortController = null;
    }
    modal.style.display = 'none';
}
```

This pattern is used in: confirmation modal (`utils.js`), payment modal (`pagos.js`), config modal (`config.js`).

### Security Conventions

- **XSS:** Every value interpolated into `innerHTML` must go through `escaparHtml()` (defined in `utils.js`). No exceptions. Class names, IDs from the DB (like `articuloId`) are safe only when they're guaranteed integers.
- **SQL injection:** All queries use prepared statements with `?` placeholders. Never interpolate variables into SQL strings.
- **Navigation:** `src/navigation-security.js` allowlists external URLs — only `https://dropbox.com` and subdomains are permitted.
- **Renderer console policy:** Only `console.error` for real caught errors. No `console.log` or `console.warn` for informational/debug messages.

### Cross-Module Coupling

`utils.js::showTab()` directly references `_busquedaDebounceTimer` (a global defined in `busqueda.js`) to cancel pending search debounces on tab switch. This is the only intentional cross-module global reference.

### Key Modules
| File | Responsibility |
|------|---------------|
| `src/js/tickets.js` | Thermal ticket rendering (58mm/80mm, font profiles: `compacto`/`legible`/`extra_grande`) |
| `src/js/inventario.js` | Inventory list, state management, CSV export |
| `src/js/backups.js` | Backup creation, validation, restore flow, Dropbox UI |
| `src/js/pagos.js` | Payment and installment (abono) modal |
| `src/chile-date.js` | Chilean locale date formatting (used throughout) |
| `src/navigation-security.js` | Allowlists external URLs; only `dropbox.com` is permitted |
| `src/sqlite-restore-utils.js` | Atomic file replace and pre-restore snapshot helpers |
| `src/diagnostics.js` | In-app diagnostic event logger |

### Data Persistence
- **Database:** `~/Library/Application Support/Napoli Reparadora/napoli.db` (macOS) / `%APPDATA%\Napoli Reparadora\napoli.db` (Windows)
- **Config:** `config.json` in same `userData` directory
- **Backups:** `backups/` subdirectory in `userData`
- DB schema uses `ALTER TABLE` migrations — new columns are added idempotently, never destructively.

### Testing

Tests use the **Node.js built-in `node:test`** runner (no Jest/Mocha). Run with `node --test scripts/tests/<file>.test.js`.

Many tests mock `better-sqlite3` by loading `database.js` in a `vm.createContext` sandbox with a `FakeDatabase` class — this avoids needing a real SQLite binary in tests.

When testing `utils.js` in a VM sandbox, include `AbortController` in the context object (it's used by the modal confirmation system):

```js
const context = {
    AbortController,
    document: { ... },
    // ...
};
vm.createContext(context);
vm.runInContext(utilsScript, context);
```

### Release Flow
Releases are triggered by pushing a `v*` tag. GitHub Actions builds on native runners (`windows-latest`, `macos-15-intel`, `ubuntu-latest`) and publishes only final installers (`.exe`, `.dmg`, `.AppImage`) to GitHub Releases — no auto-update artifacts.

```bash
# Bump version in package.json, then:
git add -A && git commit -m "release: vX.Y.Z"
git tag vX.Y.Z
git push origin main && git push origin vX.Y.Z
```
