# Security Policy — DokAI

DokAI handles local technical documentation, developer API keys, local code execution, and an embedded localhost MCP bridge for AI coding agents. Security is enforced through explicit architectural invariants rather than best-effort conventions.

## Supported Versions

| Version | Supported | Notes |
| --- | --- | --- |
| `0.2.x` | Yes | Hardened release (DOMPurify, strict CSP, DPAPI Vault, Worker Sandbox, authenticated MCP bridge) |
| `< 0.2.0` | No | Legacy preview — upgrade immediately |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities.

1. Use **GitHub Security Advisories** ("Report a vulnerability") on [`kmaksuut/dokai`](https://github.com/kmaksuut/dokai/security/advisories/new).
2. Include the affected component (Frontend sanitizer, Code Runner, MCP Bridge, DPAPI Vault, Updater, or Custom Installer), reproduction steps, and expected vs actual behavior.
3. You will receive an initial acknowledgement within 72 hours and coordinated disclosure once a fix is shipped.

---

## Security Architecture & Invariants

### 1. Zero Unsanitized HTML / XSS Defense (`src/lib/security/sanitize.ts`)
- All Markdown preview output and exported standalone HTML documents are sanitized through **DOMPurify** (`sanitizeRenderedHtml`) with an explicit allowlist of safe documentation tags and attributes.
- Disallowed tags (`<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<svg>`, `<math>`, `<style>`, `<meta>`, `<base>`) and inline event handlers (`onerror`, `onload`, `onclick`, etc.) are stripped unconditionally.
- External links are validated via `isSafeExternalUrl` (`https:`, `http:`, `mailto:` only; `javascript:`, `data:`, `file:`, and `vbscript:` schemes are blocked before `openUrl` or anchor rendering).
- Image sources allow only `https:`, `http:`, relative `/paths`, or raster `data:image/(png|jpeg|gif|webp);base64,...` (SVG data URIs are explicitly rejected).

### 2. Strict Content Security Policy (`src-tauri/tauri.conf.json`)
- Enforced Tauri v2 CSP:
  `default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:* http://localhost:* https://generativelanguage.googleapis.com https://api.anthropic.com https://api.openai.com https://openrouter.ai https://api.github.com https://github.com https://objects.githubusercontent.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`
- External CDN stylesheets/fonts (Google Fonts, cdnjs) have been completely removed; all Highlight.js styles and assets are bundled locally.

### 3. Isolated Code Execution Sandbox (`src/lib/codeRunner.ts` & `src-tauri/src/runner.rs`)
- **Frontend JS/TS Fallback**: Runs strictly inside an isolated `Blob` **Web Worker** with no DOM, `window`, `document`, `localStorage`, or Tauri `__TAURI_INTERNALS__` IPC access, terminated deterministically on timeout or user cancellation. `eval()` and main-thread `new Function()` are never used.
- **Native Desktop Runner (`runner.rs`)**:
  - Async execution with strict input bounds (`128 KB` source code, `64 KB` stdin) and capped stdout/stderr capture (`512 KB` per stream) to prevent memory exhaustion.
  - Configurable execution timeout (`2–60s`, default `15s`) with full process-tree termination (`taskkill /F /T /PID` on Windows, `kill` on Unix) on timeout or user click of **Stop**.
  - Every run executes inside an isolated random `TempRunDir` cleaned up via Rust RAII (`Drop`).
  - Windows child processes spawn with `CREATE_NO_WINDOW` (`0x08000000`) to prevent console hijacking.
  - **Strict Toolchain Allowlist**: `install_toolchain` only accepts exact package IDs from `ALLOWED_WINGET_IDS` (arbitrary commands or Winget arguments are rejected).
  - **Important Trust Model**: Running native compiled/interpreted code on your machine executes locally under your user account (equivalent to running a terminal snippet). Only execute untrusted documentation code after reviewing it.

### 4. Encrypted API Key Storage & Header-Only Auth (`src-tauri/src/vault.rs`, `src/lib/ai/llmClient.ts`)
- On Windows desktop builds, API keys (Gemini, Claude, OpenAI, OpenRouter, optional Antigravity CSRF token) are encrypted at rest using **Windows DPAPI** (`CryptProtectData` / `CryptUnprotectData`, bound to the current OS user profile) and stored in `%APPDATA%\com.kmaksuut.dokai\secrets.vault.json` via atomic write-and-rename.
- Legacy plaintext keys found in `localStorage` are migrated automatically into the DPAPI vault and stripped from `localStorage`.
- Gemini API requests send the API key exclusively in the `x-goog-api-key` HTTP header (never in URL `?key=` query strings that leak into logs/proxies).

### 5. Loopback-Only Authenticated Antigravity MCP Bridge (`src-tauri/src/bridge.rs`, `src-tauri/src/antigravity.rs`)
- Binds exclusively to **`127.0.0.1`** (never `0.0.0.0`).
- Protects `/mcp` and `/api/v1/*` endpoints with a 192-bit CSPRNG token verified using **constant-time byte comparison** (`constant_time_eq`) plus an explicit HTTP `Origin` allowlist (`tauri://localhost`, `http://localhost:*`, `http://127.0.0.1:*`) to defeat DNS rebinding and cross-site localhost requests.
- Tokens can be rotated on demand from **Antigravity Hub → Rotate Token**.
- Registration into `~/.gemini/config/mcp_config.json` ONLY runs on explicit user click and always creates a `.dokai.bak` backup first.
- Antigravity `ConversationService` dispatch validates that the target address is strictly loopback (`127.0.0.1`, `localhost`, or `[::1]`).

### 6. Signed Updates & Custom Installer Integrity (`src-tauri/tauri.conf.json`, `tci.config.json`)
- Auto-updates use official `tauri-plugin-updater`, which enforces cryptographic minisign `.sig` verification against `plugins.updater.pubkey` before extracting or running any update.
- Custom SFX installers built via `@tauri-custom-installer/cli` use Zstd compression, atomic transactional extraction, rollback on failure, and optional SFX V3 Ed25519 payload verification.
- Private signing keys (`*.key`, `*.pem`, `*.pfx`, `certs/`) are strictly git-ignored and supplied only via CI secrets during tagged releases.
