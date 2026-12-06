use crate::antigravity::build_agent_task_prompt;
use crate::runner::execute_code_sync_for_bridge;
use crate::vault::{atomic_write_string, generate_random_hex, resolve_data_dir};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const DEFAULT_BRIDGE_PORT: u16 = 17420;
const MAX_HTTP_BODY_BYTES: usize = 4 * 1024 * 1024; // 4 MB
const MAX_ACTIVITY_ENTRIES: usize = 80;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgeRuntimeInfo {
    pub running: bool,
    pub port: u16,
    pub mcp_url: String,
    pub api_url: String,
    pub token: String,
    pub data_dir: String,
    pub workspace_file: String,
    pub bridge_file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AntigravityTask {
    pub id: String,
    pub kind: String, // "generate" | "enhance-section" | "enhance-doc" | "audit"
    pub title: String,
    pub status: String, // "pending" | "completed" | "cancelled"
    pub created_at: String,
    pub doc_id: Option<String>,
    pub section_id: Option<String>,
    pub payload: Value,
    pub prompt_hint: String,
    pub result: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgeActivityEntry {
    pub id: String,
    pub timestamp: String,
    pub source: String,
    pub method: String,
    pub summary: String,
    pub ok: bool,
}

pub struct BridgeSharedState {
    pub docs: Vec<Value>,
    pub active_doc_id: Option<String>,
    pub active_section_id: Option<String>,
    pub pending_tasks: Vec<AntigravityTask>,
    pub activity_log: Vec<BridgeActivityEntry>,
    pub last_client_ping: Option<String>,
    pub info: BridgeRuntimeInfo,
}

pub struct BridgeHandle {
    pub state: Arc<Mutex<BridgeSharedState>>,
}

fn now_iso() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Clean RFC 3339 UTC timestamp without extra chrono dependency
    let (y, m, d, hh, mm, ss) = unix_to_utc(secs);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, m, d, hh, mm, ss)
}

fn unix_to_utc(secs: u64) -> (i64, u32, u32, u32, u32, u32) {
    let ss = (secs % 60) as u32;
    let mins = secs / 60;
    let mm = (mins % 60) as u32;
    let hours = mins / 60;
    let hh = (hours % 24) as u32;
    let days = (hours / 24) as i64;
    // Howard Hinnant's civil_from_days algorithm
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = if m <= 2 { y + 1 } else { y };
    (year, m, d, hh, mm, ss)
}

fn load_or_create_token(data_dir: &Path) -> String {
    let token_path = data_dir.join("bridge.token");
    if let Ok(existing) = fs::read_to_string(&token_path) {
        let trimmed = existing.trim().to_string();
        if trimmed.len() >= 32 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
            return trimmed;
        }
    }
    let fresh = generate_random_hex(24).unwrap_or_else(|_| "dokai_local_bridge_token_fallback_000000".into());
    let _ = atomic_write_string(&token_path, &fresh);
    fresh
}

fn load_persisted_docs(workspace_file: &Path) -> Vec<Value> {
    if let Ok(raw) = fs::read_to_string(workspace_file)
        && let Ok(parsed) = serde_json::from_str::<Value>(&raw)
    {
        if let Some(arr) = parsed.get("documents").and_then(|v| v.as_array()) {
            return arr.clone();
        }
        if let Some(arr) = parsed.as_array() {
            return arr.clone();
        }
    }
    Vec::new()
}

fn persist_workspace_file(state: &BridgeSharedState) {
    let payload = json!({
        "app": "DokAI",
        "schemaVersion": 2,
        "updatedAt": now_iso(),
        "activeDocId": state.active_doc_id,
        "activeSectionId": state.active_section_id,
        "documents": state.docs,
    });
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        let _ = atomic_write_string(&PathBuf::from(&state.info.workspace_file), &text);
    }
}

fn record_activity(state: &mut BridgeSharedState, app: &AppHandle, source: &str, method: &str, summary: &str, ok: bool) {
    let entry = BridgeActivityEntry {
        id: format!("act-{}-{}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0), state.activity_log.len()),
        timestamp: now_iso(),
        source: source.to_string(),
        method: method.to_string(),
        summary: summary.to_string(),
        ok,
    };
    state.activity_log.insert(0, entry.clone());
    if state.activity_log.len() > MAX_ACTIVITY_ENTRIES {
        state.activity_log.truncate(MAX_ACTIVITY_ENTRIES);
    }
    state.last_client_ping = Some(entry.timestamp.clone());
    let _ = app.emit("dokai://bridge-activity", &entry);
}

/// Starts the loopback-only HTTP + Streamable HTTP MCP Server inside DokAI.
pub fn start_bridge_server(app: AppHandle) -> Result<BridgeHandle, String> {
    let data_dir = resolve_data_dir(&app)?;
    let token = load_or_create_token(&data_dir);
    let workspace_file = data_dir.join("workspace.json");
    let bridge_file = data_dir.join("bridge.json");

    let listener = TcpListener::bind(("127.0.0.1", DEFAULT_BRIDGE_PORT))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))
        .map_err(|e| format!("Failed to bind local DokAI MCP bridge: {}", e))?;

    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bridge port: {}", e))?
        .port();

    let info = BridgeRuntimeInfo {
        running: true,
        port,
        mcp_url: format!("http://127.0.0.1:{}/mcp", port),
        api_url: format!("http://127.0.0.1:{}/api/v1", port),
        token: token.clone(),
        data_dir: data_dir.to_string_lossy().to_string(),
        workspace_file: workspace_file.to_string_lossy().to_string(),
        bridge_file: bridge_file.to_string_lossy().to_string(),
    };

    // Write discovery metadata for the standalone stdio MCP server (`mcp-server/index.mjs`)
    let discovery = json!({
        "pid": std::process::id(),
        "port": port,
        "token": token,
        "mcpUrl": info.mcp_url,
        "apiUrl": info.api_url,
        "workspaceFile": info.workspace_file,
        "startedAt": now_iso(),
        "version": env!("CARGO_PKG_VERSION"),
    });
    if let Ok(text) = serde_json::to_string_pretty(&discovery) {
        let _ = atomic_write_string(&bridge_file, &text);
    }

    let initial_docs = load_persisted_docs(&workspace_file);
    let shared = Arc::new(Mutex::new(BridgeSharedState {
        docs: initial_docs,
        active_doc_id: None,
        active_section_id: None,
        pending_tasks: Vec::new(),
        activity_log: Vec::new(),
        last_client_ping: None,
        info,
    }));

    let server_state = Arc::clone(&shared);
    let server_app = app.clone();

    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let st = Arc::clone(&server_state);
            let app_clone = server_app.clone();
            thread::spawn(move || {
                let _ = handle_http_connection(stream, st, app_clone);
            });
        }
    });

    Ok(BridgeHandle { state: shared })
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: String,
}

fn parse_http_request(stream: &mut TcpStream) -> Option<ParsedHttpRequest> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut reader = BufReader::new(stream.try_clone().ok()?);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).ok()? == 0 {
        return None;
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return None;
    }
    let method = parts[0].to_uppercase();
    let full_target = parts[1];
    let (raw_path, raw_query) = match full_target.split_once('?') {
        Some((p, q)) => (p.to_string(), Some(q)),
        None => (full_target.to_string(), None),
    };

    let mut query = HashMap::new();
    if let Some(q) = raw_query {
        for pair in q.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                query.insert(k.to_string(), v.to_string());
            }
        }
    }

    let mut headers = HashMap::new();
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).ok()?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if content_len > MAX_HTTP_BODY_BYTES {
        return None;
    }

    let mut body_bytes = vec![0u8; content_len];
    if content_len > 0 {
        reader.read_exact(&mut body_bytes).ok()?;
    }
    let body = String::from_utf8_lossy(&body_bytes).to_string();

    Some(ParsedHttpRequest {
        method,
        path: raw_path,
        query,
        headers,
        body,
    })
}

fn write_http_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n{}",
        status,
        content_type,
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_authorized(req: &ParsedHttpRequest, expected_token: &str) -> bool {
    if let Some(auth) = req.headers.get("authorization")
        && let Some(bearer) = auth
            .strip_prefix("Bearer ")
            .or_else(|| auth.strip_prefix("bearer "))
        && constant_time_eq(bearer.trim(), expected_token)
    {
        return true;
    }
    if let Some(tok) = req.headers.get("x-dokai-token")
        && constant_time_eq(tok.trim(), expected_token)
    {
        return true;
    }
    if let Some(tok) = req.query.get("token")
        && constant_time_eq(tok.trim(), expected_token)
    {
        return true;
    }
    false
}

fn is_origin_allowed(req: &ParsedHttpRequest) -> bool {
    let Some(origin) = req.headers.get("origin") else {
        return true; // Non-browser clients (Antigravity, Node, curl) send no Origin
    };
    let o = origin.to_lowercase();
    o.starts_with("http://localhost")
        || o.starts_with("http://127.0.0.1")
        || o.starts_with("tauri://")
        || o == "http://tauri.localhost"
        || o == "https://tauri.localhost"
}

fn handle_http_connection(
    mut stream: TcpStream,
    shared: Arc<Mutex<BridgeSharedState>>,
    app: AppHandle,
) -> Result<(), ()> {
    let Some(req) = parse_http_request(&mut stream) else {
        return Ok(());
    };

    if !is_origin_allowed(&req) {
        write_http_response(
            &mut stream,
            "403 Forbidden",
            "application/json",
            r#"{"error":"Origin not permitted"}"#,
        );
        return Ok(());
    }

    if req.path == "/health" && req.method == "GET" {
        let body = json!({
            "ok": true,
            "app": "DokAI",
            "version": env!("CARGO_PKG_VERSION"),
            "protocol": "mcp-streamable-http-2025-03-26"
        })
        .to_string();
        write_http_response(&mut stream, "200 OK", "application/json", &body);
        return Ok(());
    }

    let expected_token = {
        let guard = shared.lock().map_err(|_| ())?;
        guard.info.token.clone()
    };

    if !is_authorized(&req, &expected_token) {
        write_http_response(
            &mut stream,
            "401 Unauthorized",
            "application/json",
            r#"{"error":"Unauthorized: provide Authorization: Bearer <token>, x-dokai-token, or ?token=<token>"}"#,
        );
        return Ok(());
    }

    if req.path == "/mcp" && req.method == "POST" {
        let parsed: Value = match serde_json::from_str(&req.body) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                });
                write_http_response(&mut stream, "400 Bad Request", "application/json", &err.to_string());
                return Ok(());
            }
        };

        if let Some(reply) = handle_mcp_jsonrpc(&parsed, &shared, &app) {
            write_http_response(&mut stream, "200 OK", "application/json", &reply.to_string());
        } else {
            write_http_response(&mut stream, "202 Accepted", "application/json", "");
        }
        return Ok(());
    }

    if req.path == "/api/v1/status" && req.method == "GET" {
        let body = {
            let guard = shared.lock().map_err(|_| ())?;
            json!({
                "ok": true,
                "docCount": guard.docs.len(),
                "activeDocId": guard.active_doc_id,
                "activeSectionId": guard.active_section_id,
                "pendingTaskCount": guard.pending_tasks.iter().filter(|t| t.status == "pending").count(),
                "lastClientPing": guard.last_client_ping,
            })
            .to_string()
        };
        write_http_response(&mut stream, "200 OK", "application/json", &body);
        return Ok(());
    }

    write_http_response(
        &mut stream,
        "404 Not Found",
        "application/json",
        r#"{"error":"Endpoint not found. Use POST /mcp or GET /health."}"#,
    );
    Ok(())
}

/// Builds a compact, AI-friendly semantic Mind Map JSON for a document (fence-aware headings, code blocks, change history).
fn build_doc_mindmap_value(doc: &Value) -> Value {
    let sections = doc
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut section_nodes = Vec::new();
    let mut total_words = 0usize;
    let mut total_code_blocks = 0usize;

    for sec in &sections {
        let content = sec.get("content").and_then(|v| v.as_str()).unwrap_or("");
        let mut headings = Vec::new();
        let mut code_langs = Vec::new();
        let mut callouts = Vec::new();
        let mut in_fence = false;
        let mut prose_words = 0usize;

        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                if !in_fence {
                    let lang = trimmed.trim_start_matches('`').trim_start_matches('~').trim();
                    if !lang.is_empty() {
                        code_langs.push(lang.to_string());
                    } else {
                        code_langs.push("text".to_string());
                    }
                    total_code_blocks += 1;
                }
                in_fence = !in_fence;
                continue;
            }
            if in_fence {
                continue;
            }
            prose_words += trimmed.split_whitespace().count();
            if trimmed.starts_with('#') {
                let level = trimmed.chars().take_while(|c| *c == '#').count();
                if (1..=6).contains(&level) {
                    let text = trimmed[level..].trim();
                    if !text.is_empty() {
                        headings.push(json!({ "level": level, "text": text }));
                    }
                }
            } else if trimmed.starts_with("> [!")
                && let Some(end) = trimmed.find(']')
            {
                let kind = &trimmed[4..end];
                callouts.push(kind.to_uppercase());
            }
        }

        total_words += prose_words;
        section_nodes.push(json!({
            "id": sec.get("id").cloned().unwrap_or(Value::Null),
            "title": sec.get("title").cloned().unwrap_or(Value::Null),
            "order": sec.get("order").cloned().unwrap_or(Value::Null),
            "wordCount": prose_words,
            "headings": headings,
            "codeBlocks": code_langs,
            "callouts": callouts,
        }));
    }

    let recent_changes = doc
        .get("changeHistory")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().take(25).cloned().collect::<Vec<_>>())
        .unwrap_or_default();

    json!({
        "docId": doc.get("id").cloned().unwrap_or(Value::Null),
        "title": doc.get("title").cloned().unwrap_or(Value::Null),
        "category": doc.get("category").cloned().unwrap_or(Value::Null),
        "version": doc.get("version").cloned().unwrap_or(Value::Null),
        "updatedAt": doc.get("updatedAt").cloned().unwrap_or(Value::Null),
        "stats": {
            "sectionCount": sections.len(),
            "totalWords": total_words,
            "totalCodeBlocks": total_code_blocks,
            "changeCount": recent_changes.len(),
        },
        "branches": section_nodes,
        "recentChanges": recent_changes,
    })
}

fn mcp_tools_catalog() -> Value {
    json!([
        {
            "name": "dokai_get_workspace_overview",
            "description": "Returns DokAI's live workspace overview: active document, active section, all document summaries, and any pending AI tasks queued from DokAI UI.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "dokai_list_documents",
            "description": "Lists all documents in the live DokAI Studio workspace with IDs, titles, categories, tags, section counts, and timestamps.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "dokai_get_document",
            "description": "Retrieves a complete DokAI document including all sections, Markdown content, metadata, and timestamped change history.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": "Document ID (omit to fetch the currently active document)" }
                }
            }
        },
        {
            "name": "dokai_search_docs",
            "description": "Full-text search across all documents, section titles, tags, and Markdown content in DokAI.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search keywords" }
                },
                "required": ["query"]
            }
        },
        {
            "name": "dokai_get_mind_map",
            "description": "Returns the living semantic Mind Map graph for a document: root metadata, section branches, subheadings, code languages, callouts, growth metrics, and timestamped recent changes.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": "Document ID (omit for active document)" }
                }
            }
        },
        {
            "name": "dokai_create_document",
            "description": "Creates a new multi-section technical document directly in the live DokAI UI, opens it in a tab, and initializes its Mind Map.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "category": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "sections": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": { "type": "string" },
                                "content": { "type": "string" }
                            },
                            "required": ["title", "content"]
                        }
                    }
                },
                "required": ["title", "sections"]
            }
        },
        {
            "name": "dokai_update_section",
            "description": "Updates an existing section or appends a new section inside a DokAI document in real time, updating the Mind Map and recording a timestamped Antigravity change entry.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string", "description": "Target document ID (omit for active document)" },
                    "sectionId": { "type": "string", "description": "Existing section ID to update (omit to append a new section)" },
                    "title": { "type": "string", "description": "Section title" },
                    "content": { "type": "string", "description": "Clean GitHub-Flavored Markdown content starting with ## Title" },
                    "changeSummary": { "type": "string", "description": "Brief summary of what was added or improved" }
                },
                "required": ["content"]
            }
        },
        {
            "name": "dokai_enhance_document",
            "description": "Replaces/enhances multiple or all sections of a DokAI document in one atomic live update, logging an Antigravity enhancement event in the Mind Map timeline.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string" },
                    "sections": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "content": { "type": "string" }
                            },
                            "required": ["title", "content"]
                        }
                    },
                    "changeSummary": { "type": "string" }
                },
                "required": ["docId", "sections"]
            }
        },
        {
            "name": "dokai_submit_audit_report",
            "description": "Pushes a structured technical audit report (healthScore 0-100, summary, prioritized issues with suggestedFix) directly into DokAI's AI Audit modal.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "docId": { "type": "string" },
                    "summary": { "type": "string" },
                    "healthScore": { "type": "number" },
                    "issues": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "sectionId": { "type": "string" },
                                "sectionTitle": { "type": "string" },
                                "severity": { "type": "string", "enum": ["critical", "inaccuracy", "warning", "suggestion"] },
                                "title": { "type": "string" },
                                "explanation": { "type": "string" },
                                "suggestedFix": { "type": "string" }
                            },
                            "required": ["severity", "title", "explanation", "suggestedFix"]
                        }
                    }
                },
                "required": ["docId", "summary", "healthScore", "issues"]
            }
        },
        {
            "name": "dokai_list_pending_tasks",
            "description": "Lists pending AI Creator, Section/Document Enhancer, or Auditor tasks queued by the user from inside DokAI Studio UI for Antigravity to execute.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "dokai_complete_task",
            "description": "Completes a pending DokAI UI task (generate / enhance-section / enhance-doc / audit) and streams the result live into the open DokAI modal and editor.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string" },
                    "result": {
                        "type": "object",
                        "description": "For generate: {title, description, category, tags, sections}. For enhance-section: {sectionId, title, content}. For enhance-doc: {sections}. For audit: {summary, healthScore, issues}."
                    }
                },
                "required": ["taskId", "result"]
            }
        },
        {
            "name": "dokai_execute_code",
            "description": "Executes a code snippet inside DokAI's isolated timeout-guarded local runtime sandbox (Rust, Python, JS/TS, Go, C/C++, PowerShell, Bash, Java, C#, etc.).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": { "type": "string" },
                    "language": { "type": "string" },
                    "stdin": { "type": "string" },
                    "timeoutSecs": { "type": "number" }
                },
                "required": ["code", "language"]
            }
        }
    ])
}

fn handle_mcp_jsonrpc(
    req: &Value,
    shared: &Arc<Mutex<BridgeSharedState>>,
    app: &AppHandle,
) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications (no id) return 202 with empty body
    if id.is_none() || method.starts_with("notifications/") {
        if let Ok(mut st) = shared.lock() {
            st.last_client_ping = Some(now_iso());
        }
        return None;
    }
    let req_id = id.unwrap();

    match method {
        "initialize" => {
            if let Ok(mut st) = shared.lock() {
                record_activity(&mut st, app, "antigravity-mcp", "initialize", "Antigravity MCP client connected", true);
            }
            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "dokai-live-mcp",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": "DokAI Studio Live MCP Server. Use dokai_list_pending_tasks to fulfill Creator/Enhancer/Audit requests triggered inside DokAI, dokai_get_mind_map to inspect document structure & recent edits, and dokai_create_document / dokai_update_section / dokai_submit_audit_report to mutate DokAI live."
                }
            }))
        }

        "ping" => Some(json!({ "jsonrpc": "2.0", "id": req_id, "result": {} })),

        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "tools": mcp_tools_catalog() }
        })),

        "resources/list" => {
            let resources = if let Ok(st) = shared.lock() {
                let mut list = vec![
                    json!({ "uri": "dokai://workspace", "name": "DokAI Workspace Overview", "mimeType": "application/json" }),
                    json!({ "uri": "dokai://tasks/pending", "name": "Pending Antigravity Tasks", "mimeType": "application/json" }),
                ];
                for doc in &st.docs {
                    if let (Some(did), Some(title)) = (doc.get("id").and_then(|v| v.as_str()), doc.get("title").and_then(|v| v.as_str())) {
                        list.push(json!({
                            "uri": format!("dokai://mindmap/{}", did),
                            "name": format!("Mind Map: {}", title),
                            "mimeType": "application/json"
                        }));
                    }
                }
                list
            } else {
                vec![]
            };
            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": { "resources": resources }
            }))
        }

        "resources/read" => {
            let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
            let content_val = if let Ok(st) = shared.lock() {
                if uri == "dokai://workspace" {
                    json!({
                        "activeDocId": st.active_doc_id,
                        "activeSectionId": st.active_section_id,
                        "documents": st.docs.iter().map(|d| json!({
                            "id": d.get("id"),
                            "title": d.get("title"),
                            "category": d.get("category"),
                            "updatedAt": d.get("updatedAt"),
                            "sections": d.get("sections").and_then(|s| s.as_array()).map(|a| a.len()).unwrap_or(0)
                        })).collect::<Vec<_>>()
                    })
                } else if uri == "dokai://tasks/pending" {
                    json!(st.pending_tasks.iter().filter(|t| t.status == "pending").collect::<Vec<_>>())
                } else if let Some(doc_id) = uri.strip_prefix("dokai://mindmap/") {
                    st.docs
                        .iter()
                        .find(|d| d.get("id").and_then(|v| v.as_str()) == Some(doc_id))
                        .map(build_doc_mindmap_value)
                        .unwrap_or_else(|| json!({ "error": "Document not found" }))
                } else {
                    json!({ "error": format!("Unknown resource URI: {}", uri) })
                }
            } else {
                json!({ "error": "Lock error" })
            };

            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "contents": [{
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": serde_json::to_string_pretty(&content_val).unwrap_or_default()
                    }]
                }
            }))
        }

        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let tool_res = execute_mcp_tool(tool_name, &args, shared, app);
            match tool_res {
                Ok(val) => Some(json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{
                            "type": "text",
                            "text": serde_json::to_string_pretty(&val).unwrap_or_default()
                        }],
                        "isError": false
                    }
                })),
                Err(msg) => Some(json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{ "type": "text", "text": msg }],
                        "isError": true
                    }
                })),
            }
        }

        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": { "code": -32601, "message": format!("Method not found: {}", method) }
        })),
    }
}

fn execute_mcp_tool(
    name: &str,
    args: &Value,
    shared: &Arc<Mutex<BridgeSharedState>>,
    app: &AppHandle,
) -> Result<Value, String> {
    match name {
        "dokai_get_workspace_overview" => {
            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let summaries: Vec<Value> = st
                .docs
                .iter()
                .map(|d| {
                    json!({
                        "id": d.get("id"),
                        "title": d.get("title"),
                        "category": d.get("category"),
                        "version": d.get("version"),
                        "tags": d.get("tags"),
                        "updatedAt": d.get("updatedAt"),
                        "sectionCount": d.get("sections").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
                        "changeCount": d.get("changeHistory").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
                    })
                })
                .collect();
            let pending: Vec<AntigravityTask> = st
                .pending_tasks
                .iter()
                .filter(|t| t.status == "pending")
                .cloned()
                .collect();
            let out = json!({
                "activeDocId": st.active_doc_id,
                "activeSectionId": st.active_section_id,
                "documentCount": summaries.len(),
                "documents": summaries,
                "pendingTasks": pending,
            });
            record_activity(&mut st, app, "antigravity-mcp", name, "Fetched workspace overview", true);
            Ok(out)
        }

        "dokai_list_documents" => {
            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let list: Vec<Value> = st
                .docs
                .iter()
                .map(|d| {
                    json!({
                        "id": d.get("id"),
                        "title": d.get("title"),
                        "description": d.get("description"),
                        "category": d.get("category"),
                        "version": d.get("version"),
                        "tags": d.get("tags"),
                        "updatedAt": d.get("updatedAt"),
                        "sections": d.get("sections").and_then(|s| s.as_array()).map(|arr| {
                            arr.iter().map(|s| json!({ "id": s.get("id"), "title": s.get("title") })).collect::<Vec<_>>()
                        }).unwrap_or_default()
                    })
                })
                .collect();
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Listed {} documents", list.len()), true);
            Ok(json!({ "documents": list }))
        }

        "dokai_get_document" => {
            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let target_id = args
                .get("docId")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| st.active_doc_id.clone());
            let doc = target_id
                .as_ref()
                .and_then(|id| st.docs.iter().find(|d| d.get("id").and_then(|v| v.as_str()) == Some(id)))
                .or_else(|| st.docs.first())
                .cloned()
                .ok_or("No matching document found in DokAI workspace.")?;
            let title = doc.get("title").and_then(|v| v.as_str()).unwrap_or("Doc").to_string();
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Read document \"{}\"", title), true);
            Ok(doc)
        }

        "dokai_search_docs" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
            if query.is_empty() {
                return Err("query must not be empty".into());
            }
            let tokens: Vec<&str> = query.split_whitespace().collect();
            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let mut matches = Vec::new();
            for doc in &st.docs {
                let doc_id = doc.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let doc_title = doc.get("title").and_then(|v| v.as_str()).unwrap_or("");
                if let Some(sections) = doc.get("sections").and_then(|v| v.as_array()) {
                    for sec in sections {
                        let sec_id = sec.get("id").and_then(|v| v.as_str()).unwrap_or("");
                        let sec_title = sec.get("title").and_then(|v| v.as_str()).unwrap_or("");
                        let content = sec.get("content").and_then(|v| v.as_str()).unwrap_or("");
                        let hay = format!("{} {} {}", doc_title, sec_title, content).to_lowercase();
                        if tokens.iter().all(|t| hay.contains(t)) {
                            matches.push(json!({
                                "docId": doc_id,
                                "docTitle": doc_title,
                                "sectionId": sec_id,
                                "sectionTitle": sec_title,
                                "snippet": content.chars().take(220).collect::<String>()
                            }));
                        }
                    }
                }
            }
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Search '{}' -> {} matches", query, matches.len()), true);
            Ok(json!({ "query": query, "matches": matches }))
        }

        "dokai_get_mind_map" => {
            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let target_id = args
                .get("docId")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| st.active_doc_id.clone());
            let doc = target_id
                .as_ref()
                .and_then(|id| st.docs.iter().find(|d| d.get("id").and_then(|v| v.as_str()) == Some(id)))
                .or_else(|| st.docs.first())
                .cloned()
                .ok_or("No matching document found.")?;
            let mm = build_doc_mindmap_value(&doc);
            let title = doc.get("title").and_then(|v| v.as_str()).unwrap_or("Doc").to_string();
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Inspected Mind Map for \"{}\"", title), true);
            Ok(mm)
        }

        "dokai_create_document" => {
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            if title.is_empty() {
                return Err("title is required".into());
            }
            let raw_sections = args
                .get("sections")
                .and_then(|v| v.as_array())
                .filter(|a| !a.is_empty())
                .ok_or("sections array must contain at least one section")?;

            let now = now_iso();
            let doc_id = format!(
                "doc-agy-{}",
                SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
            );
            let sections: Vec<Value> = raw_sections
                .iter()
                .enumerate()
                .map(|(i, s)| {
                    let s_title = s.get("title").and_then(|v| v.as_str()).unwrap_or("Section").trim();
                    let s_content = s.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    json!({
                        "id": format!("sec-agy-{}-{}", i + 1, SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() % 100_000).unwrap_or(0)),
                        "title": s_title,
                        "slug": s_title.to_lowercase().replace(' ', "-"),
                        "order": i + 1,
                        "content": s_content,
                        "updatedAt": now
                    })
                })
                .collect();

            let new_doc = json!({
                "id": doc_id,
                "title": title,
                "description": args.get("description").and_then(|v| v.as_str()).unwrap_or("Authored directly via Antigravity MCP"),
                "version": "1.0.0",
                "category": args.get("category").and_then(|v| v.as_str()).unwrap_or("Antigravity Docs"),
                "author": "Antigravity AI",
                "tags": args.get("tags").cloned().unwrap_or_else(|| json!(["antigravity", "mcp"])),
                "createdAt": now,
                "updatedAt": now,
                "sections": sections,
                "changeHistory": [{
                    "id": format!("chg-{}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)),
                    "timestamp": now,
                    "type": "antigravity_sync",
                    "actor": "antigravity",
                    "summary": format!("Created document \"{}\" with {} section(s) via Antigravity MCP", title, raw_sections.len()),
                    "wordDelta": 0
                }]
            });

            let mut st = shared.lock().map_err(|_| "State lock error")?;
            st.docs.insert(0, new_doc.clone());
            st.active_doc_id = Some(doc_id.clone());
            persist_workspace_file(&st);
            let _ = app.emit("dokai://mcp-mutation", json!({ "action": "create_document", "document": new_doc }));
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Created document \"{}\"", title), true);
            Ok(json!({ "ok": true, "docId": doc_id, "title": title }))
        }

        "dokai_update_section" => {
            let content = args.get("content").and_then(|v| v.as_str()).ok_or("content is required")?;
            let title_opt = args.get("title").and_then(|v| v.as_str()).map(|s| s.trim().to_string());
            let change_summary = args
                .get("changeSummary")
                .and_then(|v| v.as_str())
                .unwrap_or("Updated section via Antigravity MCP")
                .to_string();

            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let doc_id = args
                .get("docId")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| st.active_doc_id.clone())
                .ok_or("No active document found")?;

            let now = now_iso();
            let section_id_arg = args.get("sectionId").and_then(|v| v.as_str()).map(String::from);

            let doc = st
                .docs
                .iter_mut()
                .find(|d| d.get("id").and_then(|v| v.as_str()) == Some(&doc_id))
                .ok_or(format!("Document '{}' not found", doc_id))?;

            let mut target_sec_id = String::new();
            let mut target_sec_title = String::new();

            if let Some(sections) = doc.get_mut("sections").and_then(|v| v.as_array_mut()) {
                if let Some(ref sid) = section_id_arg
                    && let Some(sec) = sections
                        .iter_mut()
                        .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(sid))
                {
                    sec["content"] = Value::String(content.to_string());
                    sec["updatedAt"] = Value::String(now.clone());
                    if let Some(ref t) = title_opt
                        && !t.is_empty()
                    {
                        sec["title"] = Value::String(t.clone());
                    }
                    target_sec_id = sid.clone();
                    target_sec_title = sec
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Section")
                        .to_string();
                }
                if target_sec_id.is_empty() {
                    let next_order = sections.len() + 1;
                    let new_title = title_opt.filter(|t| !t.is_empty()).unwrap_or_else(|| format!("Section {}", next_order));
                    let new_id = format!("sec-agy-{}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
                    sections.push(json!({
                        "id": new_id,
                        "title": new_title,
                        "slug": new_title.to_lowercase().replace(' ', "-"),
                        "order": next_order,
                        "content": content,
                        "updatedAt": now
                    }));
                    target_sec_id = new_id;
                    target_sec_title = new_title;
                }
            }
            doc["updatedAt"] = Value::String(now.clone());
            let updated_doc = doc.clone();

            persist_workspace_file(&st);
            let _ = app.emit(
                "dokai://mcp-mutation",
                json!({
                    "action": "update_section",
                    "docId": doc_id,
                    "sectionId": target_sec_id,
                    "title": target_sec_title,
                    "content": content,
                    "changeSummary": change_summary,
                    "document": updated_doc
                }),
            );
            record_activity(
                &mut st,
                app,
                "antigravity-mcp",
                name,
                &format!("Updated section \"{}\" in {}", target_sec_title, doc_id),
                true,
            );
            Ok(json!({ "ok": true, "docId": doc_id, "sectionId": target_sec_id, "title": target_sec_title }))
        }

        "dokai_enhance_document" => {
            let doc_id = args.get("docId").and_then(|v| v.as_str()).ok_or("docId is required")?;
            let raw_sections = args.get("sections").and_then(|v| v.as_array()).ok_or("sections array is required")?;
            let change_summary = args
                .get("changeSummary")
                .and_then(|v| v.as_str())
                .unwrap_or("Enhanced full document via Antigravity MCP")
                .to_string();
            let now = now_iso();

            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let doc = st
                .docs
                .iter_mut()
                .find(|d| d.get("id").and_then(|v| v.as_str()) == Some(doc_id))
                .ok_or(format!("Document '{}' not found", doc_id))?;

            let mapped: Vec<Value> = raw_sections
                .iter()
                .enumerate()
                .map(|(i, s)| {
                    let s_title = s.get("title").and_then(|v| v.as_str()).unwrap_or("Section");
                    let s_id = s
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(String::from)
                        .unwrap_or_else(|| format!("sec-agy-{}", i + 1));
                    json!({
                        "id": s_id,
                        "title": s_title,
                        "slug": s_title.to_lowercase().replace(' ', "-"),
                        "order": i + 1,
                        "content": s.get("content").and_then(|v| v.as_str()).unwrap_or(""),
                        "updatedAt": now
                    })
                })
                .collect();

            doc["sections"] = Value::Array(mapped.clone());
            doc["updatedAt"] = Value::String(now);

            persist_workspace_file(&st);
            let _ = app.emit(
                "dokai://mcp-mutation",
                json!({
                    "action": "enhance_document",
                    "docId": doc_id,
                    "sections": mapped,
                    "changeSummary": change_summary
                }),
            );
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Enhanced {} sections in {}", raw_sections.len(), doc_id), true);
            Ok(json!({ "ok": true, "docId": doc_id, "updatedSections": raw_sections.len() }))
        }

        "dokai_submit_audit_report" => {
            let doc_id = args.get("docId").and_then(|v| v.as_str()).ok_or("docId is required")?;
            let summary = args.get("summary").and_then(|v| v.as_str()).unwrap_or("Audit completed by Antigravity.");
            let score = args.get("healthScore").and_then(|v| v.as_f64()).unwrap_or(85.0).clamp(0.0, 100.0).round() as u32;
            let issues = args.get("issues").cloned().unwrap_or_else(|| json!([]));

            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let doc_title = st
                .docs
                .iter()
                .find(|d| d.get("id").and_then(|v| v.as_str()) == Some(doc_id))
                .and_then(|d| d.get("title").and_then(|v| v.as_str()))
                .unwrap_or("Document")
                .to_string();

            let report = json!({
                "docId": doc_id,
                "docTitle": doc_title,
                "summary": summary,
                "healthScore": score,
                "totalIssues": issues.as_array().map(|a| a.len()).unwrap_or(0),
                "issues": issues,
                "analyzedAt": now_iso(),
                "source": "antigravity"
            });

            let _ = app.emit("dokai://mcp-mutation", json!({ "action": "audit_report", "report": report }));
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Submitted audit for \"{}\" ({}/100)", doc_title, score), true);
            Ok(json!({ "ok": true, "report": report }))
        }

        "dokai_list_pending_tasks" => {
            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let pending: Vec<AntigravityTask> = st
                .pending_tasks
                .iter()
                .filter(|t| t.status == "pending")
                .cloned()
                .collect();
            record_activity(&mut st, app, "antigravity-mcp", name, &format!("Polled {} pending task(s)", pending.len()), true);
            Ok(json!({ "pendingTasks": pending }))
        }

        "dokai_complete_task" => {
            let task_id = args.get("taskId").and_then(|v| v.as_str()).ok_or("taskId is required")?;
            let result = args.get("result").cloned().ok_or("result object is required")?;

            let mut st = shared.lock().map_err(|_| "State lock error")?;
            let task = st
                .pending_tasks
                .iter_mut()
                .find(|t| t.id == task_id)
                .ok_or(format!("Pending task '{}' not found", task_id))?;

            task.status = "completed".to_string();
            task.result = Some(result.clone());
            let completed_task = task.clone();

            let _ = app.emit("dokai://task-completed", &completed_task);
            record_activity(
                &mut st,
                app,
                "antigravity-mcp",
                name,
                &format!("Completed task \"{}\" ({})", completed_task.title, completed_task.kind),
                true,
            );
            Ok(json!({ "ok": true, "taskId": task_id, "status": "completed" }))
        }

        "dokai_execute_code" => {
            let code = args.get("code").and_then(|v| v.as_str()).ok_or("code is required")?.to_string();
            let language = args.get("language").and_then(|v| v.as_str()).ok_or("language is required")?.to_string();
            let stdin = args.get("stdin").and_then(|v| v.as_str()).map(String::from);
            let timeout = args.get("timeoutSecs").and_then(|v| v.as_u64());

            let res = execute_code_sync_for_bridge(code, language.clone(), stdin, timeout)?;
            if let Ok(mut st) = shared.lock() {
                record_activity(&mut st, app, "antigravity-mcp", name, &format!("Executed {} snippet (exit {})", language, res.exit_code), res.success);
            }
            serde_json::to_value(res).map_err(|e| format!("Serialize error: {}", e))
        }

        _ => Err(format!("Unknown DokAI MCP tool: {}", name)),
    }
}

/* -------------------------------------------------------------------------- */
/* Tauri Commands for Frontend <-> Live Bridge Synchronization                */
/* -------------------------------------------------------------------------- */

#[tauri::command]
pub fn get_bridge_info(bridge: tauri::State<'_, BridgeHandle>) -> Result<BridgeRuntimeInfo, String> {
    let st = bridge.state.lock().map_err(|_| "Bridge lock error")?;
    Ok(st.info.clone())
}

#[tauri::command]
pub fn get_bridge_snapshot(bridge: tauri::State<'_, BridgeHandle>) -> Result<Value, String> {
    let st = bridge.state.lock().map_err(|_| "Bridge lock error")?;
    Ok(json!({
        "info": st.info,
        "docCount": st.docs.len(),
        "lastClientPing": st.last_client_ping,
        "pendingTasks": st.pending_tasks,
        "activityLog": st.activity_log,
    }))
}

#[tauri::command]
pub fn sync_workspace_to_bridge(
    bridge: tauri::State<'_, BridgeHandle>,
    docs: Vec<Value>,
    active_doc_id: Option<String>,
    active_section_id: Option<String>,
) -> Result<bool, String> {
    let mut st = bridge.state.lock().map_err(|_| "Bridge lock error")?;
    st.docs = docs;
    st.active_doc_id = active_doc_id;
    st.active_section_id = active_section_id;
    persist_workspace_file(&st);
    Ok(true)
}

#[tauri::command]
pub fn load_workspace_from_disk(bridge: tauri::State<'_, BridgeHandle>) -> Result<Vec<Value>, String> {
    let st = bridge.state.lock().map_err(|_| "Bridge lock error")?;
    Ok(st.docs.clone())
}

#[tauri::command]
pub fn enqueue_antigravity_task(
    app: AppHandle,
    bridge: tauri::State<'_, BridgeHandle>,
    kind: String,
    title: String,
    doc_id: Option<String>,
    section_id: Option<String>,
    payload: Value,
) -> Result<AntigravityTask, String> {
    let task_id = format!(
        "agy-task-{}",
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
    );
    let mut task = AntigravityTask {
        id: task_id,
        kind: kind.clone(),
        title: title.clone(),
        status: "pending".to_string(),
        created_at: now_iso(),
        doc_id,
        section_id,
        payload,
        prompt_hint: String::new(),
        result: None,
    };
    task.prompt_hint = build_agent_task_prompt(&task);

    let mut st = bridge.state.lock().map_err(|_| "Bridge lock error")?;
    st.pending_tasks.insert(0, task.clone());
    if st.pending_tasks.len() > 30 {
        st.pending_tasks.truncate(30);
    }
    record_activity(&mut st, &app, "dokai-ui", "enqueue_task", &format!("Queued {} task: \"{}\"", kind, title), true);
    Ok(task)
}

#[tauri::command]
pub fn cancel_antigravity_task(
    bridge: tauri::State<'_, BridgeHandle>,
    task_id: String,
) -> Result<bool, String> {
    let mut st = bridge.state.lock().map_err(|_| "Bridge lock error")?;
    if let Some(t) = st.pending_tasks.iter_mut().find(|t| t.id == task_id) {
        t.status = "cancelled".to_string();
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub fn regenerate_bridge_token(bridge: tauri::State<'_, BridgeHandle>) -> Result<BridgeRuntimeInfo, String> {
    let mut st = bridge.state.lock().map_err(|_| "Bridge lock error")?;
    let fresh = generate_random_hex(24)?;
    let data_dir = PathBuf::from(&st.info.data_dir);
    atomic_write_string(&data_dir.join("bridge.token"), &fresh)?;
    st.info.token = fresh.clone();

    let discovery = json!({
        "pid": std::process::id(),
        "port": st.info.port,
        "token": fresh,
        "mcpUrl": st.info.mcp_url,
        "apiUrl": st.info.api_url,
        "workspaceFile": st.info.workspace_file,
        "startedAt": now_iso(),
        "version": env!("CARGO_PKG_VERSION"),
    });
    if let Ok(text) = serde_json::to_string_pretty(&discovery) {
        let _ = atomic_write_string(&PathBuf::from(&st.info.bridge_file), &text);
    }
    Ok(st.info.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_constant_time_eq() {
        assert!(constant_time_eq("secret123", "secret123"));
        assert!(!constant_time_eq("secret123", "secret124"));
        assert!(!constant_time_eq("short", "longer"));
    }

    #[test]
    fn test_mindmap_builder_ignores_fenced_headings() {
        let doc = json!({
            "id": "doc-1",
            "title": "Test Doc",
            "category": "Test",
            "version": "1.0.0",
            "updatedAt": "2026-01-01T00:00:00Z",
            "sections": [{
                "id": "s1",
                "title": "Intro",
                "order": 1,
                "content": "## Real Heading\n\n```python\n# Fake comment heading\nprint('hi')\n```\n\n### Sub Heading\n\n> [!TIP]\n> Useful tip"
            }]
        });
        let mm = build_doc_mindmap_value(&doc);
        let headings = mm["branches"][0]["headings"].as_array().unwrap();
        assert_eq!(headings.len(), 2);
        assert_eq!(headings[0]["text"], "Real Heading");
        assert_eq!(headings[1]["text"], "Sub Heading");
        assert_eq!(mm["branches"][0]["codeBlocks"][0], "python");
        assert_eq!(mm["branches"][0]["callouts"][0], "TIP");
    }
}
