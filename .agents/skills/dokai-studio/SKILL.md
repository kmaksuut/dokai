---
name: dokai-studio
description: Use when interacting with DokAI via its live Antigravity MCP bridge or Stdio MCP server — creating/enhancing/auditing technical documentation, inspecting per-article Living Mind Maps & change histories, fulfilling queued DokAI UI tasks, or developing DokAI itself.
---

# DokAI Studio — Antigravity & Coding Agent Skill

## When to Activate
- The user asks you to create, enhance, audit, search, or inspect documentation in **DokAI**.
- The user queued a task inside DokAI's **AI Creator**, **Section/Document Enhancer**, or **Document Auditor** with provider set to **Antigravity**.
- You are reading or modifying the DokAI codebase (`Tauri v2` + `Svelte 5` + `Rust`).

## 1. Connecting to DokAI MCP

DokAI provides two MCP transports exposing the exact same 12 tools:
1. **Embedded Live Streamable HTTP (Recommended when DokAI is open)**:
   - Endpoint: `http://127.0.0.1:17420/mcp` (actual port & token stored in `%APPDATA%\com.kmaksuut.dokai\bridge.json`).
   - Registered automatically when the user clicks **Antigravity Hub -> One-Click Register Streamable HTTP MCP**.
2. **Standalone Stdio MCP Server (Works live AND offline)**:
   - Command: `node <repo>/mcp-server/index.mjs`
   - Proxies to the live bridge when DokAI is open; falls back to atomic `workspace.json` disk operations when DokAI is closed.

## 2. Fulfilling Queued DokAI UI Tasks (Direct Antigravity Mode)

When a user triggers AI Creator, Enhancer, or Auditor inside DokAI using the **Antigravity** provider:

1. Call `dokai_list_pending_tasks` to see waiting tasks (`status: "pending"`).
2. Read existing context if `doc_id` is present using `dokai_get_document` and `dokai_get_mind_map`.
3. Produce high-signal technical Markdown (well-structured headings, GitHub callouts `[!NOTE]`/`[!TIP]`/`[!WARNING]`, verified syntax-highlighted code blocks, comparison tables).
4. Call `dokai_complete_task` with `{ taskId, result }` using the exact schema for `task.kind`:

### `kind: "generate"` (AI Creator)
```json
{
  "title": "Document Title",
  "description": "Concise 1-2 sentence technical summary",
  "category": "Architecture",
  "tags": ["rust", "tauri", "mcp"],
  "sections": [
    {
      "title": "1. Overview",
      "content": "## 1. Overview\n\nDetailed technical markdown..."
    }
  ]
}
```

### `kind: "enhance-section"` (Section Enhancer)
```json
{
  "title": "Updated Section Title",
  "content": "## Updated Section Title\n\nEnhanced technical markdown...",
  "changeSummary": "Added benchmarks, error handling, and runnable TypeScript snippet"
}
```

### `kind: "enhance-doc"` (Full Document Enhancer)
```json
{
  "changeSummary": "Upgraded architecture diagrams, security checklists, and code samples across all sections",
  "sections": [
    {
      "id": "existing-section-id",
      "title": "1. Overview",
      "content": "## 1. Overview\n\n..."
    }
  ]
}
```

### `kind: "audit"` (Document Auditor)
```json
{
  "summary": "Executive audit summary covering accuracy, security, and completeness",
  "healthScore": 88,
  "issues": [
    {
      "id": "issue-1",
      "sectionId": "sec-123",
      "sectionTitle": "2. Authentication",
      "severity": "critical",
      "title": "API key passed in query string",
      "explanation": "Query parameters leak into proxies, browser history, and access logs.",
      "suggestedFix": "Pass the key in the `x-goog-api-key` or `Authorization: Bearer` request header.",
      "snippet": "fetch(url, { headers: { 'x-goog-api-key': apiKey } })"
    }
  ]
}
```
Allowed `severity` values: `"critical" | "inaccuracy" | "warning" | "suggestion"`.

## 3. Direct Push Mutations (Without Queued Task)

You can also update DokAI's open workspace proactively at any time:
- `dokai_create_document` — adds a new document tab immediately and populates its Living Mind Map.
- `dokai_update_section` — updates or appends a section live and appends an `antigravity` timestamped event to `changeHistory`.
- `dokai_enhance_document` — replaces all sections atomically.
- `dokai_submit_audit_report` — pushes a scored audit report straight into DokAI's Document Auditor modal.
- `dokai_execute_code` — verifies code examples inside DokAI's hardened timeout-enforced local runner.

## 4. Living Mind Map Awareness

Always call `dokai_get_mind_map` before restructuring a large document:
- Shows every section, subheading hierarchy, word count, custom concept notes, and recent timestamped edits (`changeHistory`) with exact actor attribution (`user`, `ai`, `antigravity`).
- Keeps edits focused and prevents overwriting fresh human edits.
