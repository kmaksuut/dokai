<div align="center">
  <img src="static/dokai_logo.svg" alt="DokAI Logo" width="96" height="96" />
  <h1>DokAI — Local-First AI Documentation Studio</h1>
  <p>
    <strong>Native Tauri v2 + SvelteKit 5 + Rust desktop studio for technical documentation — featuring native Antigravity MCP live integration, per-article Living Mind Maps, a hardened multi-language code runner, encrypted DPAPI secret storage, GitHub auto-updates, and a custom branded Windows installer.</strong>
  </p>

  <p>
    <a href="SECURITY.md"><img src="https://img.shields.io/badge/Security-Hardened_v0.2-10b981?style=for-the-badge" alt="Security Policy" /></a>
    <a href="docs/ANTIGRAVITY_INTEGRATION.md"><img src="https://img.shields.io/badge/Antigravity-Live_MCP_Bridge-6366f1?style=for-the-badge" alt="Antigravity MCP" /></a>
    <a href="llms.txt"><img src="https://img.shields.io/badge/AI_Ready-llms.txt_%7C_AGENTS.md-8b5cf6?style=for-the-badge" alt="AI Agent Docs" /></a>
    <a href="https://github.com/kmaksuut/dokai/releases"><img src="https://img.shields.io/badge/Distribution-Custom_Installer_%2B_Portable_.exe-06b6d4?style=for-the-badge" alt="Releases" /></a>
  </p>
</div>

---

<div style="display: flex; align-items: center; flex-wrap: nowrap; gap: 2px; width: 100%;">
  <img src="assets/dokai.png" alt="dokai" style="flex: 1; min-width: 0; max-width: max-content; width: 100%; height: auto;" />
  <img src="assets/dokai_mindmap.png" alt="mindmap" style="flex: 1; min-width: 0; max-width: max-content; width: 100%; height: auto;" />
</div>

## What's Inside DokAI v0.2.0

| Capability | Description |
| --- | --- |
| **🛸 Native Antigravity MCP & Live Bridge** | Embedded loopback-only (`127.0.0.1:17420`) authenticated **Streamable HTTP MCP server** + zero-dependency **Stdio MCP wrapper** (`mcp-server/index.mjs`). Run **AI Creator**, **Section/Document Enhancer**, and **Document Auditor** directly with **Antigravity**, with real-time live editor sync! |
| **🧠 Per-Article Living Mind Map** | Every document maintains an interactive **Radial / Tree SVG Mind Map** that grows automatically as sections, headings (`H2–H4`), code blocks, callouts, and custom concept nodes are added — complete with a **timestamped Change History Timeline** showing exact clock times (`HH:MM:SS`), word deltas, newly added headings/code blocks, and actor badges (`👤 User`, `✨ AI`, `🛸 Antigravity`). |
| **⚡ Hardened Local Code Runner** | Execute **JavaScript, TypeScript, Python, Rust (`--edition 2021`), Go, C, C++, Java, C#/.NET, PowerShell, Bash, CMD, Ruby, PHP, Lua, Zig** inline directly inside Markdown previews — with configurable timeouts (2–60s), **Stop/Kill process tree**, stdin input, 512 KB output caps, isolated RAII temp dirs, and a **zero-main-thread-eval Blob Web Worker JS/TS sandbox**. |
| **🛡️ Defense-in-Depth Security** | Strict **DOMPurify** HTML sanitization on preview & HTML export, enforced Tauri v2 **CSP**, **Windows DPAPI** encrypted API key vault (`secrets.vault.json`), header-only Gemini API auth (`x-goog-api-key`), constant-time MCP bearer auth, and a strict **Winget allowlist** for toolchain installation. |
| **🚀 Auto-Updater + Custom Installer + Portable `.exe`** | Built-in `tauri-plugin-updater` checking GitHub Releases (`latest.json`) automatically, plus a unified release pipeline producing BOTH a branded **`tauri-custom-installer` SFX Setup** (`DokAI-Setup-0.2.0-x64.exe`) and a **standalone single-file portable `.exe`** (`DokAI-0.2.0-x64-portable.exe`). |
| **🌍 Bilingual & Extensible UI** | Ships with **English (`en`)** and **Turkish (`tr`)** built in, custom JSON locale import, OLED Dark / Light / Custom Theme Randomizer, local + system font manager, drag-and-drop section reordering, fence-aware collapsible TOC, and zero external CDN dependencies (100% offline-capable). |

---

## Quick Start

### End Users (Windows x64)
Download either distribution from [GitHub Releases](https://github.com/kmaksuut/dokai/releases):
- **Custom Branded Installer**: `DokAI-Setup-0.2.0-x64.exe` — Zstd-compressed single-file wizard built with [`tauri-custom-installer`](https://github.com/kmaksuut/tauri-custom-installer) supporting install, upgrade, repair, shortcuts, and clean uninstall.
- **Standalone Portable `.exe`**: `DokAI-0.2.0-x64-portable.exe` — Run immediately with zero installation.
- Verify downloads against `SHA256SUMS.txt`.

### Developers (Build from Source)

**Prerequisites**: [Bun](https://bun.sh/) (or Node.js 22+), [Rust toolchain](https://rustup.rs/), and Windows WebView2 Runtime (preinstalled on Windows 10/11).

```powershell
# 1. Install dependencies
bun install

# 2. Run DokAI desktop app in live dev mode
bun run tauri dev

# 3. Verify TypeScript/Svelte, production bundle, and Rust unit tests
bun run check
bun run build
cargo test --manifest-path src-tauri/Cargo.toml

# 4. Build BOTH the custom SFX installer AND standalone portable .exe into ./dist/
bun run build:release

# (Optional) Build standalone portable .exe only
bun run build:portable
```

---

## Native Antigravity MCP Integration

DokAI is designed from the ground up to work hand-in-hand with **Antigravity** (as well as Gemini CLI, Claude Code, Cursor, and any MCP client).

### 1-Click Live Registration (Recommended)
1. Launch DokAI and click **🛸 Antigravity** in the title bar.
2. Click **Register Streamable HTTP MCP** to safely register `dokai` inside `~/.gemini/config/mcp_config.json` (DokAI always creates a `mcp_config.json.dokai.bak` backup first).
3. Switch your AI provider in **Settings → AI Engine** to **🛸 Antigravity (Direct MCP)**.
4. Now **AI Creator**, **Section/Full-Doc Enhancer**, and **Document Auditor** queue tasks directly on DokAI's live MCP server (or auto-dispatch via Antigravity `ConversationService` when configured) and apply results directly into your open editor and Living Mind Map!

### Offline-Capable Stdio MCP Server
Prefer a standard Stdio MCP command that works even when DokAI's GUI is closed? Add `mcp-server/index.mjs`:

```json
{
  "mcpServers": {
    "dokai": {
      "command": "node",
      "args": ["C:/path/to/dokai/mcp-server/index.mjs"]
    }
  }
}
```

When DokAI is open, `mcp-server/index.mjs` proxies live to DokAI's authenticated loopback bridge; when closed, it reads and atomically writes `workspace.json` so edits sync automatically on next launch.

See **[docs/ANTIGRAVITY_INTEGRATION.md](docs/ANTIGRAVITY_INTEGRATION.md)** and **[mcp-server/README.md](mcp-server/README.md)** for the full 12-tool MCP specification.

---

## Per-Article Living Mind Map & Change Timeline

Every article in DokAI has its own **Living Mind Map** (toggle via the **Mind Map** button in the Editor toolbar, Sidebar quick action, or `Ctrl+Shift+M`):

- **Automatic Organic Growth**: Adding sections, headings (`H2–H4`), fenced code blocks, GitHub alerts (`[!NOTE]`/`[!WARNING]`), or custom concept notes instantly expands the SVG node graph in either **Radial** or **Tree** layout.
- **Exact Timestamped Changelog**: A slide-out timeline drawer records every manual, AI, and Antigravity edit with exact clock times (`HH:MM:SS`), relative times (`2m ago`), word deltas (`+142 words`), newly added headings, newly added code languages, and diff previews.
- **Click-to-Focus & Bidirectional Editing**: Click any history card to pan/zoom to that exact branch, double-click any node to jump straight to the Markdown editor, add new sections/concept notes directly from the Mind Map, or click **🤖 Copy AI Graph** to copy a token-efficient JSON graph + recent changelog for Antigravity or any LLM.

---

## Code Execution Engine

Markdown code blocks include an interactive **▶ Run** toolbar with:
- **Interactive Stdin Input**, **Configurable Timeout (2–60s)**, **⏹ Stop (Process-Tree Kill)**, **Copy Output**, and **✨ Fix Error with AI / Antigravity**.
- **Isolated Web Worker Sandbox** for JavaScript/TypeScript when native Node/Bun/Deno is unavailable (zero `new Function` on the main WebView thread).
- **Toolchain Scanner** inside **Settings → Code Runner** to inspect installed compilers/interpreters and install missing runtimes safely via a strict Winget ID allowlist.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl + K` | Open Quick Search & Command Palette |
| `Ctrl + Shift + M` | Toggle Living Mind Map view |
| `Ctrl + Shift + A` | Open Antigravity Live MCP Hub |
| `Ctrl + Shift + E` | Open AI Section / Document Enhancer |
| `Ctrl + Shift + D` | Open AI Document Auditor |
| `Ctrl + B` | Toggle Sections Sidebar |
| `Ctrl + \` | Toggle Docs Library Drawer |
| `Ctrl + N` | Create New Manual Document |
| `Ctrl + S` | Save & Sync Workspace Immediately |
| `Ctrl + Z` / `Ctrl + Y` | Undo / Redo Active Section Content |

---

## Documentation & AI Agent Files

- **[SECURITY.md](SECURITY.md)** — Threat model, security invariants, secret vault, CSP, and vulnerability reporting.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — System architecture, IPC layer, and data flow diagrams.
- **[docs/ANTIGRAVITY_INTEGRATION.md](docs/ANTIGRAVITY_INTEGRATION.md)** — Full Antigravity MCP, ConversationService, and task handoff guide.
- **[AGENTS.md](AGENTS.md)** & **[GEMINI.md](GEMINI.md)** — Authoritative repository rules for AI coding agents.
- **[.agents/skills/dokai-studio/SKILL.md](.agents/skills/dokai-studio/SKILL.md)** — Progressive-disclosure Antigravity workspace skill.
- **[llms.txt](llms.txt)** & **[llms-full.txt](llms-full.txt)** — Token-efficient and full LLM specifications.

---

## Release & Auto-Updater Configuration

DokAI uses **Tauri v2 Updater (`tauri-plugin-updater`)** pointing to `https://github.com/kmaksuut/dokai/releases/latest/download/latest.json` (with automatic GitHub Releases API fallback for portable `.exe` builds).

To enable cryptographically signed one-click in-app auto-updates in your releases:
1. Generate a Tauri signing keypair locally (never commit the private key):
   ```powershell
   bun run tauri signer generate -- -w "$HOME/.tauri/dokai.key"
   ```
2. Paste the generated public key string into `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`.
3. Add `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to GitHub Actions Secrets.
4. Tag and push (`git tag v0.2.0 && git push origin v0.2.0`) — `.github/workflows/release.yml` automatically publishes `DokAI-Setup-0.2.0-x64.exe`, `DokAI-0.2.0-x64-portable.exe`, signed updater assets, `latest.json`, and `SHA256SUMS.txt`.

---

## License

MIT License — see [LICENSE](LICENSE) for details.
