use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

const MAX_CODE_BYTES: usize = 131_072; // 128 KB
const MAX_STDIN_BYTES: usize = 65_536; // 64 KB
const MAX_OUTPUT_BYTES: usize = 524_288; // 512 KB per stream
const DEFAULT_TIMEOUT_SECS: u64 = 15;
const MAX_TIMEOUT_SECS: u64 = 60;

/// Strict allow-list of trusted Windows Package Manager (Winget) IDs that `install_toolchain` permits.
const ALLOWED_WINGET_IDS: &[&str] = &[
    "Rustlang.Rustup",
    "OpenJS.NodeJS.LTS",
    "OpenJS.NodeJS",
    "Oven-sh.Bun",
    "Python.Python.3.12",
    "GoLang.Go",
    "BrechtSanders.WinLibs.POSIX.UCRT",
    "EclipseAdoptium.Temurin.21.JDK",
    "Microsoft.DotNet.SDK.8",
    "Microsoft.PowerShell",
    "Git.Git",
    "RubyInstallerTeam.Ruby.3.3",
    "PHP.PHP",
    "DEVCOM.Lua",
    "zig.zig",
];

#[derive(Debug, Clone, Serialize)]
pub struct CodeExecutionResult {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub execution_time_ms: u64,
    pub timed_out: bool,
    pub truncated: bool,
    pub runtime_used: Option<String>,
    pub missing_toolchain: bool,
    pub toolchain_name: Option<String>,
    pub install_command: Option<String>,
    pub winget_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolchainStatus {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub version: Option<String>,
    pub binary: Option<String>,
    pub winget_id: Option<String>,
}

impl CodeExecutionResult {
    fn missing(name: &str, cmd: &str, winget: &str, lang: &str) -> Self {
        Self {
            success: false,
            stdout: String::new(),
            stderr: format!(
                "The required compiler/runtime for '{}' ({}) is not installed on your system.\n\nInstall via terminal or click the Winget installer button below:\n  {}",
                lang.to_uppercase(),
                name,
                cmd
            ),
            exit_code: 127,
            execution_time_ms: 0,
            timed_out: false,
            truncated: false,
            runtime_used: None,
            missing_toolchain: true,
            toolchain_name: Some(name.to_string()),
            install_command: Some(cmd.to_string()),
            winget_id: if winget.is_empty() {
                None
            } else {
                Some(winget.to_string())
            },
        }
    }
}

/// Active running child PIDs keyed by client-provided `run_id`, allowing instant cancellation.
fn active_runs() -> &'static Mutex<HashMap<String, u32>> {
    static RUNS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// RAII temporary working directory that cleans up all compiled artifacts & temp files on Drop.
struct TempRunDir {
    path: PathBuf,
}

impl TempRunDir {
    fn new(run_tag: &str) -> Result<Self, String> {
        let safe_tag: String = run_tag
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .take(32)
            .collect();
        let unique = format!(
            "dokai_run_{}_{}_{}",
            if safe_tag.is_empty() { "exec" } else { &safe_tag },
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let path = std::env::temp_dir().join("dokai_sandbox").join(unique);
        fs::create_dir_all(&path)
            .map_err(|e| format!("Failed to create isolated temp directory: {}", e))?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempRunDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// Configures platform-specific flags (`CREATE_NO_WINDOW` on Windows) so child runs never flash CMD windows.
fn configure_command(cmd: &mut Command, cwd: &Path) {
    cmd.current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0");

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn read_capped<R: Read + Send + 'static>(mut reader: R, limit: usize) -> thread::JoinHandle<(Vec<u8>, bool)> {
    thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let mut truncated = false;
        loop {
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if buf.len() < limit {
                        let remaining = limit - buf.len();
                        let take = n.min(remaining);
                        buf.extend_from_slice(&chunk[..take]);
                        if n > remaining {
                            truncated = true;
                        }
                    } else {
                        truncated = true;
                    }
                }
                Err(_) => break,
            }
        }
        (buf, truncated)
    })
}

fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

struct SubprocessOutcome {
    success: bool,
    stdout: String,
    stderr: String,
    exit_code: i32,
    timed_out: bool,
    truncated: bool,
}

fn run_subprocess_with_limits(
    mut cmd: Command,
    cwd: &Path,
    stdin_data: Option<&str>,
    timeout: Duration,
    run_id: Option<&str>,
) -> Result<SubprocessOutcome, std::io::Error> {
    configure_command(&mut cmd, cwd);
    let mut child = cmd.spawn()?;
    let pid = child.id();

    if let Some(id) = run_id
        && let Ok(mut guard) = active_runs().lock()
    {
        guard.insert(id.to_string(), pid);
    }

    if let Some(mut child_stdin) = child.stdin.take() {
        if let Some(input) = stdin_data {
            let _ = child_stdin.write_all(input.as_bytes());
        }
        drop(child_stdin);
    }

    let stdout_handle = child
        .stdout
        .take()
        .map(|out| read_capped(out, MAX_OUTPUT_BYTES));
    let stderr_handle = child
        .stderr
        .take()
        .map(|err| read_capped(err, MAX_OUTPUT_BYTES));

    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait()? {
            Some(status) => break Some(status),
            None => {
                if started.elapsed() >= timeout {
                    timed_out = true;
                    kill_process_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                thread::sleep(Duration::from_millis(20));
            }
        }
    };

    if let Some(id) = run_id
        && let Ok(mut guard) = active_runs().lock()
    {
        guard.remove(id);
    }

    let (stdout_bytes, out_trunc) = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let (stderr_bytes, err_trunc) = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    let truncated = out_trunc || err_trunc;
    let stdout = String::from_utf8_lossy(&stdout_bytes).to_string();
    let mut stderr = String::from_utf8_lossy(&stderr_bytes).to_string();

    if truncated {
        stderr.push_str("\n[DokAI Sandbox: output exceeded 512 KB limit and was truncated]");
    }
    if timed_out {
        stderr.push_str(&format!(
            "\n[DokAI Sandbox: execution timed out after {}s and process was terminated]",
            timeout.as_secs()
        ));
    }

    let (success, exit_code) = match status {
        Some(s) => (s.success() && !timed_out, s.code().unwrap_or(if s.success() { 0 } else { 1 })),
        None => (false, 124),
    };

    Ok(SubprocessOutcome {
        success,
        stdout,
        stderr,
        exit_code,
        timed_out,
        truncated,
    })
}

fn outcome_to_result(outcome: SubprocessOutcome, start: Instant, runtime_used: &str) -> CodeExecutionResult {
    CodeExecutionResult {
        success: outcome.success,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        exit_code: outcome.exit_code,
        execution_time_ms: start.elapsed().as_millis() as u64,
        timed_out: outcome.timed_out,
        truncated: outcome.truncated,
        runtime_used: Some(runtime_used.to_string()),
        missing_toolchain: false,
        toolchain_name: None,
        install_command: None,
        winget_id: None,
    }
}

/// Checks if a binary responds cleanly to a version flag (filters out Windows Store stubs).
fn probe_binary(bin: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let line = combined
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_string();
    if line.is_empty() || line.to_lowercase().contains("microsoft store") {
        return None;
    }
    Some(line)
}

fn find_git_bash() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        for candidate in [
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files\Git\usr\bin\bash.exe",
            r"C:\Program Files (x86)\Git\bin\bash.exe",
        ] {
            let p = PathBuf::from(candidate);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

fn extract_java_public_class(code: &str) -> Option<String> {
    for line in code.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("public class ") {
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    None
}

fn execute_code_blocking(
    code: String,
    language: String,
    stdin: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
) -> Result<CodeExecutionResult, String> {
    if code.len() > MAX_CODE_BYTES {
        return Err("Payload exceeds maximum permitted size of 128 KB.".into());
    }
    if let Some(ref s) = stdin
        && s.len() > MAX_STDIN_BYTES
    {
        return Err("Stdin input exceeds maximum permitted size of 64 KB.".into());
    }

    let timeout = Duration::from_secs(
        timeout_secs
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(2, MAX_TIMEOUT_SECS),
    );
    let lang = language.trim().to_lowercase();
    let start_time = Instant::now();
    let run_dir = TempRunDir::new(run_id.as_deref().unwrap_or(&lang))?;
    let dir = run_dir.path();
    let stdin_ref = stdin.as_deref();
    let rid = run_id.as_deref();

    match lang.as_str() {
        // 1. Windows CMD / Batch
        "cmd" | "bat" | "batch" | "dos" => {
            let cmd_file = dir.join("script.cmd");
            let script = format!(
                "@echo off\r\nchcp 65001 >nul\r\n{}",
                code.replace("\r\n", "\n").replace('\n', "\r\n")
            );
            fs::write(&cmd_file, script).map_err(|e| format!("Write error: {}", e))?;
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/d", "/c"]).arg(&cmd_file);
            match run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid) {
                Ok(out) => Ok(outcome_to_result(out, start_time, "cmd.exe")),
                Err(e) => Err(format!("CMD invocation failed: {}", e)),
            }
        }

        // 2. PowerShell (pwsh / powershell.exe with UTF-8 enforced)
        "powershell" | "pwsh" | "ps" | "ps1" => {
            let ps_file = dir.join("script.ps1");
            let utf8_wrapped = format!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$OutputEncoding = [System.Text.Encoding]::UTF8\n{}",
                code
            );
            fs::write(&ps_file, utf8_wrapped).map_err(|e| format!("Write error: {}", e))?;

            let (bin, args): (&str, Vec<&str>) = if probe_binary("pwsh", &["--version"]).is_some() {
                ("pwsh", vec!["-NoProfile", "-NonInteractive", "-File"])
            } else if cfg!(windows) {
                (
                    "powershell.exe",
                    vec!["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"],
                )
            } else {
                return Ok(CodeExecutionResult::missing(
                    "PowerShell (pwsh)",
                    "winget install -e --id Microsoft.PowerShell",
                    "Microsoft.PowerShell",
                    &lang,
                ));
            };

            let mut cmd = Command::new(bin);
            cmd.args(args).arg(&ps_file);
            match run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid) {
                Ok(out) => Ok(outcome_to_result(out, start_time, bin)),
                Err(_) => Ok(CodeExecutionResult::missing(
                    "PowerShell (pwsh)",
                    "winget install -e --id Microsoft.PowerShell",
                    "Microsoft.PowerShell",
                    &lang,
                )),
            }
        }

        // 3. JavaScript (Bun / Node, fallback to frontend isolated Web Worker sandbox)
        "javascript" | "js" | "node" | "mjs" | "cjs" => {
            let ext = if lang == "mjs" { "mjs" } else { "js" };
            let js_file = dir.join(format!("main.{}", ext));
            fs::write(&js_file, &code).map_err(|e| format!("Write error: {}", e))?;

            if probe_binary("bun", &["--version"]).is_some() {
                let mut cmd = Command::new("bun");
                cmd.arg("run").arg(&js_file);
                if let Ok(out) = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid) {
                    return Ok(outcome_to_result(out, start_time, "bun"));
                }
            }
            if probe_binary("node", &["--version"]).is_some() {
                let mut cmd = Command::new("node");
                cmd.arg(&js_file);
                if let Ok(out) = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid) {
                    return Ok(outcome_to_result(out, start_time, "node"));
                }
            }
            Err("Node/Bun runtime not in PATH; falling back to isolated Worker sandbox".into())
        }

        // 4. TypeScript (Bun / Deno / Node 22+ --experimental-strip-types / tsx)
        "typescript" | "ts" | "tsx" => {
            let ts_file = dir.join("main.ts");
            fs::write(&ts_file, &code).map_err(|e| format!("Write error: {}", e))?;

            if probe_binary("bun", &["--version"]).is_some() {
                let mut cmd = Command::new("bun");
                cmd.arg("run").arg(&ts_file);
                if let Ok(out) = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid) {
                    return Ok(outcome_to_result(out, start_time, "bun (TypeScript)"));
                }
            }
            if probe_binary("deno", &["--version"]).is_some() {
                let mut cmd = Command::new("deno");
                cmd.args(["run", "--quiet"]).arg(&ts_file);
                if let Ok(out) = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid) {
                    return Ok(outcome_to_result(out, start_time, "deno (TypeScript)"));
                }
            }
            if let Some(node_ver) = probe_binary("node", &["--version"]) {
                let major: u32 = node_ver
                    .trim_start_matches('v')
                    .split('.')
                    .next()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
                if major >= 22 {
                    let mut cmd = Command::new("node");
                    cmd.args(["--experimental-strip-types", "--no-warnings"])
                        .arg(&ts_file);
                    if let Ok(out) = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid) {
                        return Ok(outcome_to_result(out, start_time, "node (strip-types)"));
                    }
                }
            }
            Err("No native TypeScript runtime (bun/deno/node22+) found; falling back to Worker sandbox".into())
        }

        // 5. Rust (rustc --edition 2021, fallback to Rust Playground)
        "rust" | "rs" => {
            let final_code = if code.contains("fn main") {
                code.clone()
            } else {
                format!("fn main() {{\n{}\n}}", code)
            };

            let rs_file = dir.join("main.rs");
            let exe_file = dir.join(if cfg!(windows) { "main.exe" } else { "main" });
            fs::write(&rs_file, final_code).map_err(|e| format!("Write error: {}", e))?;

            if probe_binary("rustc", &["--version"]).is_none() {
                return Err("rustc not found locally; falling back to Rust Playground".into());
            }

            let mut compile_cmd = Command::new("rustc");
            compile_cmd
                .args(["--edition", "2021"])
                .arg(&rs_file)
                .arg("-o")
                .arg(&exe_file);
            let compile_out =
                run_subprocess_with_limits(compile_cmd, dir, None, timeout, rid)
                    .map_err(|e| format!("rustc failed: {}", e))?;

            if !compile_out.success {
                return Ok(CodeExecutionResult {
                    success: false,
                    stdout: String::new(),
                    stderr: format!("Rust Compilation Error:\n{}", compile_out.stderr),
                    exit_code: compile_out.exit_code,
                    execution_time_ms: start_time.elapsed().as_millis() as u64,
                    timed_out: compile_out.timed_out,
                    truncated: compile_out.truncated,
                    runtime_used: Some("rustc (edition 2021)".to_string()),
                    missing_toolchain: false,
                    toolchain_name: None,
                    install_command: None,
                    winget_id: None,
                });
            }

            let run_cmd = Command::new(&exe_file);
            let run_out = run_subprocess_with_limits(run_cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Failed to execute compiled Rust binary: {}", e))?;
            Ok(outcome_to_result(run_out, start_time, "rustc (edition 2021)"))
        }

        // 6. C++ (g++ / clang++ with C++20)
        "cpp" | "c++" | "cc" | "cxx" => {
            let final_code = if code.contains("main(") || code.contains("main (") {
                code.clone()
            } else {
                format!(
                    "#include <iostream>\n#include <vector>\n#include <string>\nusing namespace std;\nint main() {{\n{}\nreturn 0;\n}}",
                    code
                )
            };

            let cpp_file = dir.join("main.cpp");
            let exe_file = dir.join(if cfg!(windows) { "main.exe" } else { "main" });
            fs::write(&cpp_file, final_code).map_err(|e| format!("Write error: {}", e))?;

            let compiler = if probe_binary("g++", &["--version"]).is_some() {
                "g++"
            } else if probe_binary("clang++", &["--version"]).is_some() {
                "clang++"
            } else {
                return Ok(CodeExecutionResult::missing(
                    "C++ Compiler (GCC g++ / MinGW-w64 or Clang)",
                    "winget install -e --id BrechtSanders.WinLibs.POSIX.UCRT",
                    "BrechtSanders.WinLibs.POSIX.UCRT",
                    "C++",
                ));
            };

            let mut compile_cmd = Command::new(compiler);
            compile_cmd
                .arg("-std=c++20")
                .arg(&cpp_file)
                .arg("-o")
                .arg(&exe_file);
            let compile_out =
                run_subprocess_with_limits(compile_cmd, dir, None, timeout, rid)
                    .map_err(|e| format!("{} failed: {}", compiler, e))?;

            if !compile_out.success {
                return Ok(CodeExecutionResult {
                    success: false,
                    stdout: String::new(),
                    stderr: format!("C++ Compilation Error:\n{}", compile_out.stderr),
                    exit_code: compile_out.exit_code,
                    execution_time_ms: start_time.elapsed().as_millis() as u64,
                    timed_out: compile_out.timed_out,
                    truncated: compile_out.truncated,
                    runtime_used: Some(format!("{} (-std=c++20)", compiler)),
                    missing_toolchain: false,
                    toolchain_name: None,
                    install_command: None,
                    winget_id: None,
                });
            }

            let run_cmd = Command::new(&exe_file);
            let run_out = run_subprocess_with_limits(run_cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Failed to execute C++ binary: {}", e))?;
            Ok(outcome_to_result(run_out, start_time, compiler))
        }

        // 7. C (gcc / clang)
        "c" => {
            let final_code = if code.contains("main(") || code.contains("main (") {
                code.clone()
            } else {
                format!(
                    "#include <stdio.h>\n#include <stdlib.h>\nint main() {{\n{}\nreturn 0;\n}}",
                    code
                )
            };

            let c_file = dir.join("main.c");
            let exe_file = dir.join(if cfg!(windows) { "main.exe" } else { "main" });
            fs::write(&c_file, final_code).map_err(|e| format!("Write error: {}", e))?;

            let compiler = if probe_binary("gcc", &["--version"]).is_some() {
                "gcc"
            } else if probe_binary("clang", &["--version"]).is_some() {
                "clang"
            } else {
                return Ok(CodeExecutionResult::missing(
                    "C Compiler (GCC / MinGW-w64 or Clang)",
                    "winget install -e --id BrechtSanders.WinLibs.POSIX.UCRT",
                    "BrechtSanders.WinLibs.POSIX.UCRT",
                    "C",
                ));
            };

            let mut compile_cmd = Command::new(compiler);
            compile_cmd.arg(&c_file).arg("-o").arg(&exe_file);
            let compile_out =
                run_subprocess_with_limits(compile_cmd, dir, None, timeout, rid)
                    .map_err(|e| format!("{} failed: {}", compiler, e))?;

            if !compile_out.success {
                return Ok(CodeExecutionResult {
                    success: false,
                    stdout: String::new(),
                    stderr: format!("C Compilation Error:\n{}", compile_out.stderr),
                    exit_code: compile_out.exit_code,
                    execution_time_ms: start_time.elapsed().as_millis() as u64,
                    timed_out: compile_out.timed_out,
                    truncated: compile_out.truncated,
                    runtime_used: Some(compiler.to_string()),
                    missing_toolchain: false,
                    toolchain_name: None,
                    install_command: None,
                    winget_id: None,
                });
            }

            let run_cmd = Command::new(&exe_file);
            let run_out = run_subprocess_with_limits(run_cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Failed to execute C binary: {}", e))?;
            Ok(outcome_to_result(run_out, start_time, compiler))
        }

        // 8. Python 3 (UTF-8 enforced, skips Microsoft Store stub)
        "python" | "py" | "python3" => {
            let py_file = dir.join("main.py");
            fs::write(&py_file, &code).map_err(|e| format!("Write error: {}", e))?;

            let runner: Option<(&str, Vec<&str>)> = if probe_binary("python3", &["--version"]).is_some() {
                Some(("python3", vec![]))
            } else if probe_binary("python", &["--version"]).is_some() {
                Some(("python", vec![]))
            } else if cfg!(windows) && probe_binary("py", &["-3", "--version"]).is_some() {
                Some(("py", vec!["-3"]))
            } else {
                None
            };

            let Some((bin, base_args)) = runner else {
                return Ok(CodeExecutionResult::missing(
                    "Python 3 Interpreter",
                    "winget install -e --id Python.Python.3.12",
                    "Python.Python.3.12",
                    "Python",
                ));
            };

            let mut cmd = Command::new(bin);
            cmd.args(base_args).arg(&py_file);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Python execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, bin))
        }

        // 9. Go
        "go" | "golang" => {
            if probe_binary("go", &["version"]).is_none() {
                return Ok(CodeExecutionResult::missing(
                    "Go Toolchain (go)",
                    "winget install -e --id GoLang.Go",
                    "GoLang.Go",
                    "Go",
                ));
            }
            let final_code = if code.contains("package main") {
                code.clone()
            } else if code.contains("fmt.") {
                format!("package main\nimport \"fmt\"\nfunc main() {{\n{}\n}}", code)
            } else {
                format!("package main\nfunc main() {{\n{}\n}}", code)
            };
            let go_file = dir.join("main.go");
            fs::write(&go_file, final_code).map_err(|e| format!("Write error: {}", e))?;

            let mut cmd = Command::new("go");
            cmd.arg("run").arg(&go_file);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Go execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "go run"))
        }

        // 10. Bash / Shell (prefers Git Bash on Windows over empty WSL stub)
        "bash" | "sh" | "shell" | "zsh" => {
            let sh_file = dir.join("script.sh");
            fs::write(&sh_file, code.replace("\r\n", "\n"))
                .map_err(|e| format!("Write error: {}", e))?;

            let bash_bin: Option<PathBuf> = if let Some(git_bash) = find_git_bash() {
                Some(git_bash)
            } else if probe_binary("bash", &["--version"]).is_some() {
                Some(PathBuf::from("bash"))
            } else if probe_binary("sh", &["-c", "echo ok"]).is_some() {
                Some(PathBuf::from("sh"))
            } else {
                None
            };

            let Some(bin) = bash_bin else {
                return Ok(CodeExecutionResult::missing(
                    "Bash Shell (Git Bash / WSL)",
                    "winget install -e --id Git.Git",
                    "Git.Git",
                    "Bash",
                ));
            };

            let mut cmd = Command::new(&bin);
            cmd.arg(&sh_file);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Bash execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "bash"))
        }

        // 11. Java (JDK 11+ single-file source execution with automatic public class naming)
        "java" => {
            if probe_binary("java", &["-version"]).is_none() {
                return Ok(CodeExecutionResult::missing(
                    "Java Development Kit (JDK 21)",
                    "winget install -e --id EclipseAdoptium.Temurin.21.JDK",
                    "EclipseAdoptium.Temurin.21.JDK",
                    "Java",
                ));
            }
            let (class_name, final_code) = if let Some(pub_cls) = extract_java_public_class(&code) {
                (pub_cls, code.clone())
            } else if code.contains("class ") {
                ("Main".to_string(), code.clone())
            } else {
                (
                    "Main".to_string(),
                    format!("public class Main {{\n  public static void main(String[] args) {{\n{}\n  }}\n}}", code),
                )
            };

            let java_file = dir.join(format!("{}.java", class_name));
            fs::write(&java_file, final_code).map_err(|e| format!("Write error: {}", e))?;

            let mut cmd = Command::new("java");
            cmd.arg(&java_file);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Java execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "java"))
        }

        // 12. C# / .NET
        "csharp" | "cs" | "c#" | "dotnet" => {
            if probe_binary("dotnet", &["--version"]).is_none() {
                return Ok(CodeExecutionResult::missing(
                    ".NET 8 SDK",
                    "winget install -e --id Microsoft.DotNet.SDK.8",
                    "Microsoft.DotNet.SDK.8",
                    "C#",
                ));
            }
            let csproj = r#"<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
</Project>"#;
            fs::write(dir.join("DokaiRun.csproj"), csproj)
                .map_err(|e| format!("Write csproj error: {}", e))?;
            fs::write(dir.join("Program.cs"), &code)
                .map_err(|e| format!("Write Program.cs error: {}", e))?;

            let mut cmd = Command::new("dotnet");
            cmd.args(["run", "--nologo", "--verbosity", "quiet"]);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!(".NET execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "dotnet run"))
        }

        // 13. Ruby
        "ruby" | "rb" => {
            if probe_binary("ruby", &["--version"]).is_none() {
                return Ok(CodeExecutionResult::missing(
                    "Ruby 3 Interpreter",
                    "winget install -e --id RubyInstallerTeam.Ruby.3.3",
                    "RubyInstallerTeam.Ruby.3.3",
                    "Ruby",
                ));
            }
            let f = dir.join("main.rb");
            fs::write(&f, &code).map_err(|e| format!("Write error: {}", e))?;
            let mut cmd = Command::new("ruby");
            cmd.arg(&f);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Ruby execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "ruby"))
        }

        // 14. PHP
        "php" => {
            if probe_binary("php", &["--version"]).is_none() {
                return Ok(CodeExecutionResult::missing(
                    "PHP CLI Runtime",
                    "winget install -e --id PHP.PHP",
                    "PHP.PHP",
                    "PHP",
                ));
            }
            let final_code = if code.trim_start().starts_with("<?php") {
                code.clone()
            } else {
                format!("<?php\n{}", code)
            };
            let f = dir.join("main.php");
            fs::write(&f, final_code).map_err(|e| format!("Write error: {}", e))?;
            let mut cmd = Command::new("php");
            cmd.arg(&f);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("PHP execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "php"))
        }

        // 15. Lua
        "lua" => {
            if probe_binary("lua", &["-v"]).is_none() {
                return Ok(CodeExecutionResult::missing(
                    "Lua Interpreter",
                    "winget install -e --id DEVCOM.Lua",
                    "DEVCOM.Lua",
                    "Lua",
                ));
            }
            let f = dir.join("main.lua");
            fs::write(&f, &code).map_err(|e| format!("Write error: {}", e))?;
            let mut cmd = Command::new("lua");
            cmd.arg(&f);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Lua execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "lua"))
        }

        // 16. Zig
        "zig" => {
            if probe_binary("zig", &["version"]).is_none() {
                return Ok(CodeExecutionResult::missing(
                    "Zig Toolchain",
                    "winget install -e --id zig.zig",
                    "zig.zig",
                    "Zig",
                ));
            }
            let f = dir.join("main.zig");
            fs::write(&f, &code).map_err(|e| format!("Write error: {}", e))?;
            let mut cmd = Command::new("zig");
            cmd.arg("run").arg(&f);
            let out = run_subprocess_with_limits(cmd, dir, stdin_ref, timeout, rid)
                .map_err(|e| format!("Zig execution failed: {}", e))?;
            Ok(outcome_to_result(out, start_time, "zig run"))
        }

        _ => Ok(CodeExecutionResult::missing(
            &format!("{} Compiler / Runtime", lang.to_uppercase()),
            &format!("winget search {}", lang),
            "",
            &lang,
        )),
    }
}

#[tauri::command]
pub async fn execute_code(
    code: String,
    language: String,
    stdin: Option<String>,
    timeout_secs: Option<u64>,
    run_id: Option<String>,
) -> Result<CodeExecutionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        execute_code_blocking(code, language, stdin, timeout_secs, run_id)
    })
    .await
    .map_err(|e| format!("Execution task failed: {}", e))?
}

/// Immediately terminates an active code execution identified by `run_id`.
#[tauri::command]
pub fn cancel_code_execution(run_id: String) -> Result<bool, String> {
    let pid_opt = {
        let mut guard = active_runs()
            .lock()
            .map_err(|_| "Failed to lock active runs registry")?;
        guard.remove(&run_id)
    };
    if let Some(pid) = pid_opt {
        kill_process_tree(pid);
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Probes locally installed compilers, interpreters, and CLIs for Settings & Runner UI.
#[tauri::command]
pub async fn detect_toolchains() -> Result<Vec<ToolchainStatus>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        type ProbeCmd<'a> = (&'a str, &'a [&'a str]);
        type ToolchainSpec<'a> = (&'a str, &'a str, &'a [ProbeCmd<'a>], Option<&'a str>);
        let specs: Vec<ToolchainSpec<'_>> = vec![
            ("rust", "Rust (rustc)", &[("rustc", &["--version"])], Some("Rustlang.Rustup")),
            ("bun", "Bun (JS / TS)", &[("bun", &["--version"])], Some("Oven-sh.Bun")),
            ("node", "Node.js", &[("node", &["--version"])], Some("OpenJS.NodeJS.LTS")),
            ("python", "Python 3", &[("python3", &["--version"]), ("python", &["--version"]), ("py", &["-3", "--version"])], Some("Python.Python.3.12")),
            ("go", "Go", &[("go", &["version"])], Some("GoLang.Go")),
            ("cpp", "C / C++ (GCC / Clang)", &[("g++", &["--version"]), ("clang++", &["--version"])], Some("BrechtSanders.WinLibs.POSIX.UCRT")),
            ("java", "Java (JDK)", &[("java", &["-version"])], Some("EclipseAdoptium.Temurin.21.JDK")),
            ("dotnet", ".NET / C#", &[("dotnet", &["--version"])], Some("Microsoft.DotNet.SDK.8")),
            ("powershell", "PowerShell", &[("pwsh", &["--version"]), ("powershell.exe", &["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"])], Some("Microsoft.PowerShell")),
            ("bash", "Bash / Git Bash", &[("bash", &["--version"])], Some("Git.Git")),
            ("agy", "Antigravity CLI (agy)", &[("agy", &["--version"])], None),
        ];

        let mut results = Vec::with_capacity(specs.len());
        for (id, name, probes, winget) in specs {
            let mut found_ver = None;
            let mut found_bin = None;

            if id == "bash"
                && let Some(git_bash) = find_git_bash()
            {
                let bin_str = git_bash.to_string_lossy().to_string();
                if let Some(v) = probe_binary(&bin_str, &["--version"]) {
                    found_ver = Some(v);
                    found_bin = Some("Git Bash".to_string());
                }
            }

            if found_ver.is_none() {
                for (bin, args) in probes {
                    if let Some(v) = probe_binary(bin, args) {
                        found_ver = Some(v);
                        found_bin = Some((*bin).to_string());
                        break;
                    }
                }
            }

            results.push(ToolchainStatus {
                id: id.to_string(),
                name: name.to_string(),
                installed: found_ver.is_some(),
                version: found_ver,
                binary: found_bin,
                winget_id: winget.map(String::from),
            });
        }
        results
    })
    .await
    .map_err(|e| format!("Toolchain detection failed: {}", e))
}

/// Launches an interactive terminal to install an allow-listed language toolchain via Winget.
#[tauri::command]
pub fn install_toolchain(winget_id: String) -> Result<String, String> {
    let clean_id = winget_id.trim();
    if !ALLOWED_WINGET_IDS.contains(&clean_id) {
        return Err(format!(
            "Package '{}' is not in DokAI's verified toolchain allow-list.",
            clean_id
        ));
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("cmd.exe")
            .args([
                "/c",
                "start",
                "DokAI Toolchain Installer",
                "winget",
                "install",
                "-e",
                "--id",
                clean_id,
            ])
            .spawn()
            .map_err(|e| format!("Failed to launch Winget installer: {}", e))?;
        Ok(format!("Started Winget installation for {}", clean_id))
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Automatic Winget installer is only supported on Windows.".into())
    }
}

/// Helper exposed to the local MCP Bridge so agents can execute code through the same hardened sandbox.
pub fn execute_code_sync_for_bridge(
    code: String,
    language: String,
    stdin: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<CodeExecutionResult, String> {
    execute_code_blocking(code, language, stdin, timeout_secs, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_winget_allowlist_rejects_arbitrary_packages() {
        let res = install_toolchain("Evil.Package && calc.exe".into());
        assert!(res.is_err());
        let res2 = install_toolchain("Unknown.Package".into());
        assert!(res2.is_err());
    }

    #[test]
    fn test_java_public_class_extraction() {
        assert_eq!(
            extract_java_public_class("public class HelloDokai {\n public static void main(String[] args) {}\n}"),
            Some("HelloDokai".to_string())
        );
        assert_eq!(extract_java_public_class("System.out.println(1);"), None);
    }

    #[test]
    fn test_payload_size_limit() {
        let huge = "a".repeat(MAX_CODE_BYTES + 1);
        let res = execute_code_blocking(huge, "python".into(), None, Some(5), None);
        assert!(res.is_err());
    }
}
