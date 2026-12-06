# AGENTS.md — DokAI Developer & Coding Agent Guide

> This file gives AI coding agents (Antigravity, Claude Code, Codex, Cursor, Gemini CLI) an instant, authoritative map of **DokAI** (`v0.2.0`), its security invariants, MCP architecture, and verification commands.

## 1. Project Summary

**DokAI** is a local-first AI technical documentation studio built with **Tauri v2 (Rust)** + **SvelteKit 5 (Runes, TypeScript)** + **Vite 8**.

Core subsystems:
1. **Sanitized Split Markdown Editor & Live Preview** (`src/lib/components/EditorPreview.svelte`, `src/lib/security/sanitize.ts`)
2. **Per-Article Living Mind Map & Change Timeline** (`src/lib/mindmap/mindmapEngine.ts`, `src/lib/components/MindMapView.svelte`)
3. **Antigravity Native MCP & Live Bidirectional Bridge** (`src-tauri/src/bridge.rs`, `src-tauri/src/antigravity.rs`, `src/lib/antigravity/antigravityBridge.svelte.ts`, `mcp-server/index.mjs`)
4. **Hardened Multi-Language Local Code Runner** (`src-tauri/src/runner.rs`, `src/lib/codeRunner.ts`)
5. **Encrypted API Secret Vault** (`src-tauri/src/vault.rs`, `src/lib/storage.ts`)
6. **GitHub Auto-Updater + Branded Custom Installer (`tauri-custom-installer`) + Portable `.exe`** (`src/lib/updater.svelte.ts`, `installer/`, `tci.config.json`, `scripts/build-release.mjs`)

## 2. Repository Map

| Path | Responsibility |
|---|---|
| `src/routes/+page.svelte` | Main workspace state (docs, tabs, modals, undo/redo, keyboard shortcuts, live MCP event sync) |
| `src/lib/types.ts` | Canonical TypeScript interfaces (`Documentation`, `DocSection`, `DocChangeEvent`, `MindMapCustomNode`, `DocAnalysisReport`, `AppSettings`) |
| `src/lib/security/sanitize.ts` | Strict DOMPurify HTML sanitizer + URL allowlist (`sanitizeRenderedHtml`, `escapeHtml`, `isSafeExternalUrl`) |
| `src/lib/markdownUtils.ts` | Fence-aware Markdown AST extractor (`extractMarkdownStructure`), Unicode slugger, `computeSectionDiff` |
| `src/lib/mindmap/mindmapEngine.ts` | Radial & Tree SVG layout engine, exact-time formatters, AI JSON/Markdown graph exporters |
| `src/lib/antigravity/antigravityBridge.svelte.ts` | Reactive bridge store, MCP mutation event bus, task queue handoff & ConversationService dispatch |
| `src/lib/ai/llmClient.ts` | Multi-provider LLM client (`antigravity`, `gemini`, `claude`, `openai`, `openrouter`) — sends Gemini key via `x-goog-api-key` header |
| `src/lib/aiGenerator.ts` | AI Creator, Full-Doc Enhancer, Section Enhancer, Document Auditor (routes directly through Antigravity MCP when `provider === 'antigravity'`) |
| `src/lib/codeRunner.ts` | Frontend runner + isolated Blob Web Worker JS/TS sandbox (never uses `new Function` on main thread) |
| `src/lib/storage.ts` | `localStorage` persistence + Tauri DPAPI vault hydration + disk `workspace.json` hydration + `appendDocChange` |
| `src/lib/updater.svelte.ts` | `tauri-plugin-updater` + GitHub Releases API fallback (`CURRENT_APP_VERSION`) |
| `src-tauri/src/lib.rs` | Tauri builder, plugins (`opener`, `process`, `updater`), embedded bridge startup, IPC command registration |
| `src-tauri/src/bridge.rs` | Embedded loopback-only (`127.0.0.1:17420`) authenticated Streamable HTTP MCP JSON-RPC 2.0 server (12 tools + resources) |
| `src-tauri/src/antigravity.rs` | Safe detection of `agy` CLI / MCP config / env vars, user-triggered `mcp_config.json` registration (with `.dokai.bak`), loopback ConversationService dispatch |
| `src-tauri/src/runner.rs` | Async timeout-enforced, output-capped, RAII temp-dir native runner + process-tree cancellation + strict Winget ID allowlist |
| `src-tauri/src/vault.rs` | Windows DPAPI (`CryptProtectData`/`CryptUnprotectData`) encrypted API secret store + atomic file writer + CSPRNG token generator |
| `mcp-server/index.mjs` | Zero-dependency Stdio MCP server (live bridge proxy + offline `workspace.json` fallback) |
| `installer/` & `tci.config.json` | Branded Windows SFX installer built with `@tauri-custom-installer/cli` |
| `scripts/build-release.mjs` | Unified release builder producing custom installer, standalone portable `.exe`, and `SHA256SUMS.txt` |

## 3. Non-Negotiable Security Invariants

Never weaken or regress any of these:
1. **Zero Unsanitized HTML**: Every `{@html ...}` render and HTML export MUST pass through `sanitizeRenderedHtml()` (`src/lib/security/sanitize.ts`).
2. **Strict CSP**: Never revert `src-tauri/tauri.conf.json` `app.security.csp` back to `null` or add `'unsafe-eval'`.
3. **No Main-Thread Code Eval**: Never reintroduce `new Function(...)` or `eval(...)` on the main renderer thread. Fallback JS/TS MUST run inside the isolated Blob Web Worker in `src/lib/codeRunner.ts`.
4. **Hardened Native Runner**: Preserve timeout enforcement, output byte caps, RAII temp directory cleanup, `CREATE_NO_WINDOW`, and the strict `ALLOWED_WINGET_IDS` allowlist in `src-tauri/src/runner.rs`.
5. **No Plaintext Secrets**: Never store API keys in `localStorage` under Tauri, never pass Gemini API keys in `?key=` query strings (use `x-goog-api-key`), and never commit private signing keys (`certs/`, `*.key`, `*.pem`, `*.pfx`).
6. **Loopback-Only Authenticated MCP Bridge**: `src-tauri/src/bridge.rs` MUST bind exclusively to `127.0.0.1`, enforce constant-time Bearer/token authentication, and restrict HTTP `Origin` headers.

## 4. Antigravity & MCP Agent Workflow

When connected to DokAI via MCP (`dokai` server):
- Check queued user requests from DokAI's UI using `dokai_list_pending_tasks`.
- Read full document context and living structure using `dokai_get_document` and `dokai_get_mind_map`.
- Deliver completed UI task results using `dokai_complete_task` (or mutate documents directly via `dokai_create_document`, `dokai_update_section`, `dokai_enhance_document`, `dokai_submit_audit_report`).
- Read `.agents/skills/dokai-studio/SKILL.md` for exact payload schemas for each task kind.

## 5. Build, Check & Test Commands

```powershell
# Type-check & Svelte 5 diagnostics (must be 0 errors, 0 warnings)
bun run check

# SvelteKit static production build
bun run build

# Rust backend unit tests & clippy
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings

# Run desktop app in dev mode
bun run tauri dev

# Build BOTH custom SFX installer AND standalone portable .exe
bun run build:release

# Standalone Stdio MCP server
bun run mcp
```

## 6. Version Parity Rule

When bumping DokAI's version, keep ALL 6 locations synchronized:
1. `package.json` (`version`)
2. `src-tauri/Cargo.toml` (`package.version`)
3. `src-tauri/tauri.conf.json` (`version`)
4. `src/lib/updater.svelte.ts` (`CURRENT_APP_VERSION`)
5. `tci.config.json` (`version`)
6. `mcp-server/package.json` & `mcp-server/index.mjs` & `server.json`
