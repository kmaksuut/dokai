mod antigravity;
mod bridge;
mod runner;
mod vault;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Configure application window icon
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(icon) =
                    tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png"))
                {
                    let _ = window.set_icon(icon);
                } else if let Some(icon) = app.default_window_icon() {
                    let _ = window.set_icon(icon.clone());
                }
            }

            // Start DokAI's embedded loopback-only Live MCP + Antigravity Bridge server
            match bridge::start_bridge_server(app.handle().clone()) {
                Ok(handle) => {
                    app.manage(handle);
                }
                Err(err) => {
                    eprintln!("[DokAI] Warning: Failed to start local MCP bridge: {}", err);
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Hardened Code Execution & Toolchains
            runner::execute_code,
            runner::cancel_code_execution,
            runner::detect_toolchains,
            runner::install_toolchain,
            // Secure OS-Protected API Key Vault
            vault::save_api_secrets,
            vault::load_api_secrets,
            vault::get_vault_info,
            // Embedded Live MCP Bridge & Workspace Sync
            bridge::get_bridge_info,
            bridge::get_bridge_snapshot,
            bridge::sync_workspace_to_bridge,
            bridge::load_workspace_from_disk,
            bridge::enqueue_antigravity_task,
            bridge::cancel_antigravity_task,
            bridge::regenerate_bridge_token,
            // Native Antigravity Discovery, MCP Registration & Direct Dispatch
            antigravity::detect_antigravity_env,
            antigravity::register_antigravity_mcp,
            antigravity::dispatch_antigravity_conversation,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
