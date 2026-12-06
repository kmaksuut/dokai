use crate::bridge::{AntigravityTask, BridgeRuntimeInfo};
use crate::vault::atomic_write_string;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AntigravityEnvironment {
    pub agy_cli_installed: bool,
    pub agy_cli_version: Option<String>,
    pub ls_env_detected: bool,
    pub ls_address: Option<String>,
    pub mcp_config_path: Option<String>,
    pub mcp_config_exists: bool,
    pub dokai_mcp_registered: bool,
    pub dokai_mcp_mode: Option<String>,
    pub home_dir: Option<String>,
}

fn resolve_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn resolve_mcp_config_path() -> Option<PathBuf> {
    let home = resolve_home_dir()?;
    Some(home.join(".gemini").join("config").join("mcp_config.json"))
}

fn probe_agy_cli() -> Option<String> {
    let mut cmd = Command::new("agy");
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if txt.is_empty() {
        Some("installed".to_string())
    } else {
        Some(txt.lines().next().unwrap_or("installed").to_string())
    }
}

/// Detects Antigravity CLI, ConversationService environment variables, and MCP configuration status.
/// Uses ONLY documented Antigravity paths & env vars; never probes undocumented ports.
#[tauri::command]
pub fn detect_antigravity_env() -> Result<AntigravityEnvironment, String> {
    let agy_ver = probe_agy_cli();
    let ls_addr = std::env::var("ANTIGRAVITY_LS_ADDRESS").ok().filter(|s| !s.trim().is_empty());
    let ls_token = std::env::var("ANTIGRAVITY_CSRF_TOKEN").ok().filter(|s| !s.trim().is_empty());
    let ls_env_detected = ls_addr.is_some() && ls_token.is_some();

    let home = resolve_home_dir();
    let mcp_path = resolve_mcp_config_path();
    let mcp_exists = mcp_path.as_ref().map(|p| p.exists()).unwrap_or(false);

    let mut dokai_registered = false;
    let mut dokai_mode: Option<String> = None;

    if let Some(ref p) = mcp_path
        && let Ok(raw) = fs::read_to_string(p)
        && let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw)
        && let Some(entry) = parsed.get("mcpServers").and_then(|s| s.get("dokai"))
    {
        dokai_registered = true;
        if entry.get("url").is_some() {
            dokai_mode = Some("streamable-http".to_string());
        } else if entry.get("command").is_some() {
            dokai_mode = Some("stdio".to_string());
        }
    }

    Ok(AntigravityEnvironment {
        agy_cli_installed: agy_ver.is_some(),
        agy_cli_version: agy_ver,
        ls_env_detected,
        ls_address: ls_addr,
        mcp_config_path: mcp_path.map(|p| p.to_string_lossy().to_string()),
        mcp_config_exists: mcp_exists,
        dokai_mcp_registered: dokai_registered,
        dokai_mcp_mode: dokai_mode,
        home_dir: home.map(|p| p.to_string_lossy().to_string()),
    })
}

/// Explicitly triggered by user click: safely registers DokAI's MCP server into `~/.gemini/config/mcp_config.json`.
/// Always writes a `.dokai.bak` backup first and preserves all existing MCP server configurations.
#[tauri::command]
pub fn register_antigravity_mcp(
    mode: String,
    bridge_info: BridgeRuntimeInfo,
    stdio_script_path: Option<String>,
) -> Result<serde_json::Value, String> {
    let config_path =
        resolve_mcp_config_path().ok_or("Could not resolve user home directory for ~/.gemini/config/mcp_config.json")?;

    let mut root: serde_json::Value = if config_path.exists() {
        let raw = fs::read_to_string(&config_path)
            .map_err(|e| format!("Failed to read existing mcp_config.json: {}", e))?;
        // Create safe backup before mutating
        let backup_path = config_path.with_file_name("mcp_config.json.dokai.bak");
        let _ = fs::write(&backup_path, &raw);
        serde_json::from_str(&raw)
            .map_err(|e| format!("Existing mcp_config.json is invalid JSON: {}", e))?
    } else {
        serde_json::json!({ "mcpServers": {} })
    };

    if !root.is_object() {
        return Err("mcp_config.json root must be a JSON object.".into());
    }
    if root.get("mcpServers").and_then(|v| v.as_object()).is_none() {
        root["mcpServers"] = serde_json::json!({});
    }

    let entry = if mode == "stdio" {
        let script = stdio_script_path
            .filter(|s| !s.trim().is_empty())
            .ok_or("Missing stdio_script_path for stdio MCP registration.")?;
        serde_json::json!({
            "command": "node",
            "args": [script],
            "env": {
                "DOKAI_BRIDGE_URL": format!("http://127.0.0.1:{}", bridge_info.port),
                "DOKAI_DATA_DIR": bridge_info.data_dir
            }
        })
    } else {
        // Streamable HTTP MCP directly served by DokAI's embedded loopback server
        serde_json::json!({
            "url": format!("http://127.0.0.1:{}/mcp?token={}", bridge_info.port, bridge_info.token)
        })
    };

    root["mcpServers"]["dokai"] = entry.clone();

    let formatted = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("Failed to format mcp_config.json: {}", e))?;
    atomic_write_string(&config_path, &formatted)?;

    Ok(serde_json::json!({
        "registered": true,
        "mode": mode,
        "path": config_path.to_string_lossy(),
        "entry": entry
    }))
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConversationDispatchRequest {
    pub ls_address: Option<String>,
    pub csrf_token: Option<String>,
    pub model: Option<String>,
    pub title: String,
    pub prompt: String,
}

/// Dispatches a task directly to Antigravity's documented `product.v1.ConversationService/CreateConversation`
/// Connect HTTP+JSON endpoint when `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` are available
/// (either inherited from environment or explicitly configured by the user).
#[tauri::command]
pub async fn dispatch_antigravity_conversation(
    req: ConversationDispatchRequest,
) -> Result<serde_json::Value, String> {
    let addr = req
        .ls_address
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("ANTIGRAVITY_LS_ADDRESS").ok())
        .ok_or("ANTIGRAVITY_LS_ADDRESS is not configured.")?;
    let csrf = req
        .csrf_token
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("ANTIGRAVITY_CSRF_TOKEN").ok())
        .ok_or("ANTIGRAVITY_CSRF_TOKEN is not configured.")?;

    // Strict loopback guard: never send CSRF tokens to non-local hosts
    let clean_addr = addr.trim().trim_start_matches("http://").trim_start_matches("https://");
    let host_part = clean_addr.split(':').next().unwrap_or("");
    if host_part != "127.0.0.1" && host_part != "localhost" && host_part != "[::1]" {
        return Err("Refused: Antigravity ConversationService address must be a loopback host (127.0.0.1 / localhost).".into());
    }

    let url = format!(
        "http://{}/product.v1.ConversationService/CreateConversation",
        clean_addr
    );

    let mut payload = serde_json::json!({
        "title": req.title,
        "model": req.model.unwrap_or_else(|| "pro".to_string()),
        "tags": ["dokai", "mcp-bridge"],
        "prompt": [{ "text": req.prompt }]
    });

    if let Ok(proj_id) = std::env::var("ANTIGRAVITY_PROJECT_ID")
        && !proj_id.trim().is_empty()
    {
        payload["projectId"] = serde_json::Value::String(proj_id);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let resp = client
        .post(&url)
        .header("Content-Type", "application/json")
        .header("Connect-Protocol-Version", "1")
        .header("x-antigravity-csrf-token", csrf.trim())
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Failed to reach Antigravity ConversationService: {}", e))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Antigravity ConversationService returned HTTP {}: {}",
            status.as_u16(),
            body_text
        ));
    }

    serde_json::from_str(&body_text).map_err(|e| format!("Invalid JSON response from Antigravity: {}", e))
}

/// Builds a concise, agent-optimized prompt telling Antigravity exactly which DokAI MCP task to complete.
pub fn build_agent_task_prompt(task: &AntigravityTask) -> String {
    format!(
        "A live DokAI Studio task is waiting in your DokAI MCP server.\n\
         - Task ID: `{}`\n\
         - Kind: `{}`\n\
         - Target: {}\n\n\
         Please call `dokai_list_pending_tasks` (or inspect task `{}`) via the `dokai` MCP server, \
         inspect the document context (`dokai_get_document` / `dokai_get_mind_map` if relevant), \
         perform the requested authoring/enhancement/audit following DokAI's strict GitHub-Flavored Markdown protocol, \
         and submit the final result back using `dokai_complete_task` so DokAI updates live in real time.",
        task.id, task.kind, task.title, task.id
    )
}
