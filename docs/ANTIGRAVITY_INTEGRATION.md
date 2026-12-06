# Antigravity & MCP Live Integration Guide

DokAI v0.2.0 ships with **first-class, native Antigravity compatibility** so users can run **AI Creator**, **Section & Full-Document Enhancer**, and **Document Auditor** directly through **Antigravity** — and let Antigravity read/write documents, inspect per-article **Living Mind Maps**, and execute code in real time.

---

## 1. Quick Setup (1-Click Inside DokAI)

1. Open DokAI and click the **🛸 Antigravity** button in the top title bar (or press `Ctrl+Shift+A`).
2. Under **Setup & Config**, click **1-Click Register Streamable HTTP MCP**.
   - DokAI writes the authenticated `dokai` entry into `~/.gemini/config/mcp_config.json`.
   - Before modifying anything, DokAI automatically writes a safety backup to `mcp_config.json.dokai.bak`.
3. Reload MCP servers in Antigravity. Antigravity now has direct access to all **12 DokAI tools** and **3 resources**.

### Manual Streamable HTTP Configuration
If you prefer to copy/paste manually, click **Copy Streamable HTTP JSON** inside **Antigravity Hub**:

```json
{
  "mcpServers": {
    "dokai": {
      "url": "http://127.0.0.1:17420/mcp?token=<YOUR_DOKAI_BRIDGE_TOKEN>"
    }
  }
}
```

### Offline-Capable Stdio Configuration (Antigravity / Gemini CLI / Claude Code / Cursor)
For hosts that prefer Stdio or when you want agents to edit DokAI documents even while the desktop app is closed:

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

---

## 2. Running AI Creator, Enhancer & Auditor Directly with Antigravity

1. Open **Settings (⚙️) → AI Engine** and select **🛸 Antigravity (Direct MCP)**.
2. Trigger any AI workflow inside DokAI:
   - **✨ AI Create** (`TitleBar → AI Create`)
   - **✨ Enhance Section / Full Document** (`Ctrl+Shift+E`)
   - **🔍 Audit Document** (`Ctrl+Shift+D`)
3. **What happens under the hood**:
   - DokAI queues a structured task on its embedded live MCP bridge (`dokai_list_pending_tasks`).
   - **Automatic Dispatch**: If Antigravity's local `ConversationService` (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN`, detected automatically or configured in Settings → AI Engine) is active on loopback, DokAI dispatches the prompt straight to Antigravity automatically.
   - **1-Paste MCP Handoff**: Otherwise, DokAI copies a concise 1-line handoff prompt to your clipboard. Paste it into your open Antigravity chat, and Antigravity fetches full document + Mind Map context, runs the task, and pushes the result live via `dokai_complete_task`.
4. The waiting modal inside DokAI receives the result live, updates your document and **Living Mind Map**, and logs a timestamped `🛸 Antigravity` event in the Change History drawer!

---

## 3. Complete MCP Tool Reference

| Tool | Direction | Description |
| --- | --- | --- |
| `dokai_get_workspace_overview` | Read | Workspace summary, active document/section, bridge status |
| `dokai_list_documents` | Read | All documents with versions, tags, section counts, timestamps |
| `dokai_get_document` | Read | Full document including sections, `mindMapNotes`, and `changeHistory` |
| `dokai_search_docs` | Read | Full-text search across every article and section |
| `dokai_get_mind_map` | Read | AI-optimized Living Mind Map topology + recent edits & exact timestamps |
| `dokai_create_document` | Write (Live) | Creates a new multi-section article and opens it live in DokAI |
| `dokai_update_section` | Write (Live) | Updates or appends a section live with `antigravity` attribution |
| `dokai_enhance_document` | Write (Live) | Atomically updates all sections of a document |
| `dokai_submit_audit_report` | Write (Live) | Opens DokAI's Document Auditor with scored issues (`0–100`) |
| `dokai_list_pending_tasks` | Queue | Lists queued Creator/Enhancer/Auditor requests waiting for Antigravity |
| `dokai_complete_task` | Queue | Resolves a queued task and delivers results directly to the waiting UI modal |
| `dokai_execute_code` | Compute | Executes code snippets via DokAI's hardened local runner (with timeout & output cap) |

---

## 4. Security Notes

- The embedded MCP bridge listens **only on `127.0.0.1`** and never binds to external network interfaces.
- Every MCP request requires a **192-bit CSPRNG token** checked with **constant-time comparison** plus an allowlisted localhost `Origin` header.
- You can invalidate and rotate the token at any moment from **Antigravity Hub → Rotate Bridge Token**.
- See [SECURITY.md](../SECURITY.md) for the complete threat model.
