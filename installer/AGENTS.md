# Installer Workspace Guide (AI & Developers)

This `./installer` directory was scaffolded by `tauri-custom-installer` using the `svelte` template.

## Architecture & Single Source of Truth

- **Project configuration**: Edit `../tci.config.json` at the repository root (name, identifier, version, install scope, shortcuts, hooks, compression, signing).
- **UI dev defaults**: `src/installer.config.json` is generated/synced by `tci init`, `tci upgrade`, and `tci build` — keep app metadata synchronized in `../tci.config.json`.
- **UI SDK**: Use `InstallerApi` / `createInstallerStore` / framework hooks from `@tauri-custom-installer/client`. Do not invent raw `@tauri-apps/api/core` `invoke()` calls outside the SDK wrapper.
- **Rust core & Single-File SFX**: By default, `tci build` compiles the web UI, packs the app payload (`.tar.zst` or `.zip`), and appends `[ui.zip][payload][manifest][footer]` to the prebuilt Rust runtime (`tci-runtime.exe`). Keep `src-tauri/tauri.conf.json` `bundle.active = false`.

## Common Workflows

- Browser HMR UI preview with mock simulator: `tci dev` (or `bunx tci dev`)
- Native Tauri window with safe registry sandbox (`TCI_DRY_RUN=1`): `tci dev --tauri` (or `bunx tci dev --tauri`)
- Generate Ed25519 SFX V3 publisher signing keypair: `tci cert keygen`
- Build standalone `*-Setup.exe`: `tci build` (or `bunx tci build`)
- Refresh SDK, core crate, and metadata after upgrading `tci`: `tci upgrade`
- Remove staging/temp build artifacts: `tci clean`
- Diagnose toolchain and config sync: `tci check`

## UI Editing Rules

1. Always call `InstallerApi.validateInstallPath(path, requiredBytes)` before starting installation and surface validation/permission errors to the user.
2. Call `InstallerApi.checkRunning(executableName, installDir)` before overwriting an existing install and offer `InstallerApi.killRunning(pids, executableName, installDir)`.
3. For `perMachine` installations, handle `ELEVATION_REQUIRED` and call `InstallerApi.requestElevation()` when Administrator elevation is needed.
4. Never shell out to PowerShell/CMD/VBScript/`certutil`/`rundll32` or weaken strict CSP (`script-src` without `'unsafe-inline'`); all OS operations run through `tauri-custom-installer-core`.
