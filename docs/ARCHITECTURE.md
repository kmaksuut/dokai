# DokAI System Architecture

DokAI v0.2.0 combines a reactive **SvelteKit 5 (Runes)** desktop interface with a hardened **Rust (Tauri v2)** backend, an embedded **Antigravity MCP Live Bridge**, a **Living Mind Map engine**, and dual distribution (**`tauri-custom-installer` SFX** + **Standalone Portable `.exe`**).

## High-Level Data & Security Flow

```mermaid
flowchart LR
    subgraph UI["SvelteKit 5 Desktop UI (Strict CSP + DOMPurify)"]
        Editor["Split Markdown Editor & Preview"]
        MindMap["Living Mind Map (Radial/Tree SVG + Change Timeline)"]
        AiModals["AI Creator / Enhancer / Auditor Modals"]
        AgyHub["Antigravity Hub Modal"]
        Worker["Isolated Blob Web Worker (JS/TS Fallback)"]
    end

    subgraph Rust["Tauri v2 Rust Core (src-tauri/src)"]
        Vault["vault.rs (Windows DPAPI Secret Vault)"]
        Runner["runner.rs (Async Timeout + Process-Tree Kill + Winget Allowlist)"]
        Bridge["bridge.rs (127.0.0.1:17420 Streamable HTTP MCP Server)"]
        AgyRust["antigravity.rs (mcp_config.json + Loopback ConversationService)"]
        Updater["tauri-plugin-updater (Minisign Verified GitHub Releases)"]
    end

    subgraph External["Local Agents & Cloud"]
        Antigravity["Antigravity / Gemini CLI / Claude / Cursor"]
        StdioMCP["mcp-server/index.mjs (Live Proxy + Offline workspace.json)"]
        CloudLLM["Gemini / Claude / OpenAI / OpenRouter HTTPS APIs"]
        GitHub["GitHub Releases (latest.json + Setup.exe + portable.exe)"]
    end

    Editor --> Worker
    Editor -->|execute_code / cancel| Runner
    AiModals -->|HTTPS Header Auth| CloudLLM
    AiModals -->|enqueue_antigravity_task| Bridge
    AgyHub -->|register / rotate token| AgyRust
    UI <-->|dokai://mcp-mutation & sync| Bridge
    UI -->|DPAPI encrypt/decrypt| Vault
    Bridge <-->|Streamable HTTP + Bearer Auth| Antigravity
    StdioMCP <-->|bridge.json or workspace.json| Bridge
    Antigravity <-->|Stdio JSON-RPC 2.0| StdioMCP
    Updater -->|Verify .sig| GitHub
```

## Persistence & Storage Layout

On Windows, DokAI stores desktop runtime artifacts inside `%APPDATA%\com.kmaksuut.dokai\`:

| File | Protection | Purpose |
| --- | --- | --- |
| `workspace.json` | Atomic write (`tmp` + `rename`) | Full document library (>5 MB capable) synced with the live MCP bridge and offline Stdio MCP server |
| `bridge.json` | Atomic write | Current loopback port, Streamable HTTP MCP URL, and 192-bit CSPRNG token for local discovery |
| `secrets.vault.json` | Windows DPAPI encrypted (`CryptProtectData`) | Encrypted provider API keys and optional Antigravity CSRF token |

In the WebView (`localStorage`), DokAI caches workspace state for instant zero-latency hydration while automatically stripping API keys whenever DPAPI vault protection is active.

## Living Mind Map Growth Pipeline

1. Any user edit, section creation, drag-reorder, AI enhancement, audit, or Antigravity MCP push calls `appendDocChange()` (`src/lib/storage.ts`) paired with `computeSectionDiff()` (`src/lib/markdownUtils.ts`).
2. `computeSectionDiff()` runs a fence-aware Markdown pass (`extractMarkdownStructure`) so `# comments` inside Python/Bash code blocks never pollute headings or TOCs, computing `wordDelta`, `addedHeadings`, `addedCodeBlocks`, and `diffPreview`.
3. `buildMindMapGraph()` (`src/lib/mindmap/mindmapEngine.ts`) dynamically computes non-overlapping Radial or Tree SVG coordinates for the root document, sections, `H2–H4` headings, code snippets, callouts, and custom concept nodes (`mindMapNotes`), highlighting nodes changed within the last 30 minutes.
4. `syncWorkspaceToBridgeDebounced()` mirrors the updated documents and changelog to `bridge.rs` within 250ms so Antigravity always sees up-to-the-second Mind Map topology via `dokai_get_mind_map`.

## Distribution Pipeline

```mermaid
flowchart LR
    Src["Frontend (bun run build) + Rust (tauri build --no-bundle)"] --> Bin["src-tauri/target/release/dokai.exe"]
    Bin --> Portable["dist/DokAI-0.2.0-x64-portable.exe"]
    Bin --> TCI["tauri-custom-installer (Zstd + Svelte 5 Setup UI)"]
    TCI --> Setup["dist/DokAI-Setup-0.2.0-x64.exe"]
    Portable --> Sums["dist/SHA256SUMS.txt"]
    Setup --> Sums
```
