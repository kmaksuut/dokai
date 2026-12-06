# DokAI MCP Server (`dokai-mcp`)

Zero-dependency **Model Context Protocol (MCP)** server connecting **Antigravity**, **Gemini CLI**, **Claude Code**, **Cursor**, and any MCP-compatible AI coding agent directly to **DokAI**.

## Two Connection Modes

### 1. Direct Streamable HTTP (Recommended when DokAI is open)
DokAI runs an authenticated loopback-only MCP server automatically at `http://127.0.0.1:17420/mcp` (or an ephemeral port if busy).

- Open DokAI → click **🛸 Antigravity** in the title bar → click **1-Click Register in `~/.gemini/config/mcp_config.json`**.
- A `.dokai.bak` backup is created before modifying `mcp_config.json`.

### 2. Stdio MCP Wrapper (`mcp-server/index.mjs`) — Works Both Live & Offline
When DokAI is running, `mcp-server/index.mjs` reads `%APPDATA%\com.kmaksuut.dokai\bridge.json` and forwards every JSON-RPC request live to DokAI's HTTP bridge. When DokAI is closed, it safely falls back to reading/writing `workspace.json` atomically so agents can keep authoring offline.

```json
{
  "mcpServers": {
    "dokai": {
      "command": "node",
      "args": ["<ABSOLUTE_PATH_TO_DOKAI>/mcp-server/index.mjs"]
    }
  }
}
```

> Override the data directory with `DOKAI_DATA_DIR` if running in a custom or portable location.

## Exposed MCP Tools (12)

| Tool | Purpose |
| --- | --- |
| `dokai_get_workspace_overview` | Lists documents, active selection, counts, and bridge status |
| `dokai_list_documents` | Lists all documents with metadata, tags, and last-edited times |
| `dokai_get_document` | Reads full sections, Mind Map notes, and timestamped change history |
| `dokai_search_docs` | Full-text search across every document & section |
| `dokai_get_mind_map` | Returns the Living Mind Map topology + recent change events |
| `dokai_create_document` | Creates a complete multi-section article live in DokAI |
| `dokai_update_section` | Updates or appends a section live and records a Mind Map change event |
| `dokai_enhance_document` | Replaces/enhances all sections of a document atomically |
| `dokai_submit_audit_report` | Pushes a structured Health Score + issue audit directly into DokAI UI |
| `dokai_list_pending_tasks` | Lists Creator/Enhancer/Auditor tasks queued by the user in DokAI |
| `dokai_complete_task` | Resolves a queued task and pushes the result straight to the waiting modal |
| `dokai_execute_code` | Runs code via DokAI's hardened local runner (timeout + output cap) |

## Exposed MCP Resources & Prompts
- Resources: `dokai://workspace`, `dokai://tasks/pending`, `dokai://mindmap/{docId}`
- Prompts: `dokai_process_pending_tasks`, `dokai_audit_document`, `dokai_enhance_document`
