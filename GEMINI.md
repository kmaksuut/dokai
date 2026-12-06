# GEMINI.md — Antigravity Workspace Rules for DokAI

Follow `AGENTS.md` and `.agents/skills/dokai-studio/SKILL.md` whenever working in this repository or interacting with a live DokAI instance.

## Quick Rules
- **Stack**: Tauri v2 (Rust) + Svelte 5 Runes (`$state`, `$derived`, `$effect`, `$props`) + TypeScript + Vite 8 + Bun.
- **Security First**: Keep DOMPurify sanitization, strict CSP, DPAPI secret vault, isolated Web Worker JS/TS sandbox, constant-time loopback MCP auth, and strict Winget allowlist intact.
- **Living Mind Map Discipline**: Whenever mutating a document (`docs`), record a `DocChangeEvent` via `appendDocChange()` with accurate `actor` (`'user' | 'ai' | 'antigravity' | 'system'`) so the per-article Mind Map timeline stays exact to the second.
- **Antigravity Live MCP**: DokAI exposes 12 live MCP tools over Streamable HTTP (`http://127.0.0.1:17420/mcp`) and Stdio (`node mcp-server/index.mjs`). Always use `dokai_list_pending_tasks` -> `dokai_complete_task` when fulfilling tasks triggered from DokAI's AI Creator, Enhancer, or Auditor.
- **Verification**: Always run `bun run check`, `bun run build`, and `cargo test --manifest-path src-tauri/Cargo.toml` before finalizing changes.
