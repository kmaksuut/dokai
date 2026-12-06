use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VaultSecrets {
    #[serde(default)]
    pub gemini: String,
    #[serde(default)]
    pub claude: String,
    #[serde(default)]
    pub openai: String,
    #[serde(default)]
    pub openrouter: String,
    #[serde(default)]
    pub extra: HashMap<String, String>,
}

/// Resolves DokAI's persistent local data directory (e.g. `%APPDATA%\com.kmaksuut.dokai`).
pub fn resolve_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {}", e))?;
    Ok(dir)
}

/// Atomically writes UTF-8 text via a temporary sibling file + rename to prevent corruption.
pub fn atomic_write_string(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dir: {}", e))?;
    }
    let tmp = path.with_extension(format!(
        "tmp.{}.{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("Failed to write temp file: {}", e))?;
    #[cfg(windows)]
    {
        if path.exists() {
            let _ = fs::remove_file(path);
        }
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to finalize atomic write: {}", e)
    })
}

/// Generates a cryptographically strong random hex string of `byte_len * 2` characters.
pub fn generate_random_hex(byte_len: usize) -> Result<String, String> {
    let mut buf = vec![0u8; byte_len];
    getrandom::fill(&mut buf).map_err(|e| format!("OS CSPRNG error: {}", e))?;
    let mut out = String::with_capacity(byte_len * 2);
    for b in buf {
        out.push_str(&format!("{:02x}", b));
    }
    Ok(out)
}

#[cfg(windows)]
fn protect_bytes(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(plaintext.len()).map_err(|_| "Secret payload too large")?,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &input,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Windows DPAPI CryptProtectData failed".into());
    }

    let protected = unsafe {
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let vec = slice.to_vec();
        LocalFree(output.pbData as *mut _);
        vec
    };
    Ok(protected)
}

#[cfg(windows)]
fn unprotect_bytes(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(ciphertext.len()).map_err(|_| "Ciphertext too large")?,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &input,
            ptr::null_mut(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Windows DPAPI CryptUnprotectData failed".into());
    }

    let plain = unsafe {
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let vec = slice.to_vec();
        LocalFree(output.pbData as *mut _);
        vec
    };
    Ok(plain)
}

#[cfg(not(windows))]
fn protect_bytes(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plaintext.to_vec())
}

#[cfg(not(windows))]
fn unprotect_bytes(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    Ok(ciphertext.to_vec())
}

#[derive(Serialize, Deserialize)]
struct SealedVaultFile {
    version: u32,
    scheme: String,
    payload_b64: String,
}

#[tauri::command]
pub fn save_api_secrets(app: AppHandle, secrets: VaultSecrets) -> Result<bool, String> {
    let dir = resolve_data_dir(&app)?;
    let vault_path = dir.join("secrets.vault.json");
    let raw_json =
        serde_json::to_vec(&secrets).map_err(|e| format!("Failed to serialize secrets: {}", e))?;
    let protected = protect_bytes(&raw_json)?;
    let sealed = SealedVaultFile {
        version: 1,
        scheme: if cfg!(windows) {
            "win32-dpapi-current-user".to_string()
        } else {
            "app-data-local".to_string()
        },
        payload_b64: base64::engine::general_purpose::STANDARD.encode(protected),
    };
    let text = serde_json::to_string_pretty(&sealed)
        .map_err(|e| format!("Failed to format vault file: {}", e))?;
    atomic_write_string(&vault_path, &text)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&vault_path, fs::Permissions::from_mode(0o600));
    }

    Ok(true)
}

#[tauri::command]
pub fn load_api_secrets(app: AppHandle) -> Result<VaultSecrets, String> {
    let dir = resolve_data_dir(&app)?;
    let vault_path = dir.join("secrets.vault.json");
    if !vault_path.exists() {
        return Ok(VaultSecrets::default());
    }
    let text =
        fs::read_to_string(&vault_path).map_err(|e| format!("Failed to read vault file: {}", e))?;
    let sealed: SealedVaultFile =
        serde_json::from_str(&text).map_err(|e| format!("Corrupt vault envelope: {}", e))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(sealed.payload_b64)
        .map_err(|e| format!("Corrupt vault base64: {}", e))?;
    let plain = unprotect_bytes(&bytes)?;
    let secrets: VaultSecrets = serde_json::from_slice(&plain)
        .map_err(|e| format!("Corrupt decrypted vault JSON: {}", e))?;
    Ok(secrets)
}

#[tauri::command]
pub fn get_vault_info(app: AppHandle) -> Result<serde_json::Value, String> {
    let dir = resolve_data_dir(&app)?;
    let vault_path = dir.join("secrets.vault.json");
    Ok(serde_json::json!({
        "scheme": if cfg!(windows) { "Windows DPAPI (Current User)" } else { "Local AppData Vault (0600)" },
        "exists": vault_path.exists(),
        "dataDir": dir.to_string_lossy(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dpapi_roundtrip() {
        let original = b"{\"gemini\":\"AIzaTest123456\"}";
        let enc = protect_bytes(original).expect("protect should succeed");
        #[cfg(windows)]
        assert_ne!(enc, original);
        let dec = unprotect_bytes(&enc).expect("unprotect should succeed");
        assert_eq!(dec, original);
    }

    #[test]
    fn test_random_hex_length() {
        let h = generate_random_hex(32).expect("random hex");
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }
}
