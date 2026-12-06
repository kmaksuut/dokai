import { showToast } from './stores/toastStore.svelte';

export const CURRENT_APP_VERSION = '0.2.0';
export const APP_VERSION = CURRENT_APP_VERSION;
export const GITHUB_REPO = 'kmaksuut/dokai';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'installing'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  checking: boolean;
  available: boolean;
  installing: boolean;
  canAutoInstall: boolean;
  currentVersion: string;
  latestVersion: string | null;
  releaseNotes: string;
  releaseUrl: string;
  downloadProgress: number; // 0 - 100
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  checkedAt: string | null;
  mode: 'tauri-updater' | 'github-api' | 'idle';
  dismissed: boolean;
}

export const updateState = $state<UpdateState>({
  status: 'idle',
  checking: false,
  available: false,
  installing: false,
  canAutoInstall: false,
  currentVersion: CURRENT_APP_VERSION,
  latestVersion: null,
  releaseNotes: '',
  releaseUrl: `https://github.com/${GITHUB_REPO}/releases/latest`,
  downloadProgress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  checkedAt: null,
  mode: 'idle',
  dismissed: false
});

export const updaterState = updateState;

let pendingTauriUpdate: any = null;

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function dismissUpdateBanner(): void {
  updateState.dismissed = true;
}

/**
 * Checks for DokAI updates using Tauri's cryptographically verified `tauri-plugin-updater`,
 * gracefully falling back to GitHub Releases API when running portable `.exe` or dev builds.
 */
export async function checkForUpdates(silent = false): Promise<boolean> {
  if (updateState.checking) return updateState.available;

  updateState.status = 'checking';
  updateState.checking = true;
  updateState.error = null;

  try {
    // 1. Primary path: official Tauri v2 Updater Plugin (verifies minisign `.sig` against pubkey)
    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();
      updateState.checkedAt = new Date().toISOString();
      if (update) {
        pendingTauriUpdate = update;
        updateState.status = 'available';
        updateState.available = true;
        updateState.canAutoInstall = true;
        updateState.latestVersion = update.version;
        updateState.releaseNotes = update.body || 'New DokAI release is available on GitHub.';
        updateState.releaseUrl = `https://github.com/${GITHUB_REPO}/releases/tag/v${update.version.replace(/^v/, '')}`;
        updateState.mode = 'tauri-updater';
        updateState.dismissed = false;
        if (!silent) {
          showToast({
            type: 'info',
            title: `Update Available: v${update.version}`,
            message: 'Click the update pill in the title bar or Settings → Updates to download and restart.'
          });
        }
        return true;
      } else {
        updateState.status = 'up-to-date';
        updateState.available = false;
        updateState.canAutoInstall = false;
        updateState.latestVersion = CURRENT_APP_VERSION;
        updateState.mode = 'tauri-updater';
        if (!silent) {
          showToast({
            type: 'success',
            title: 'DokAI is Up to Date',
            message: `You are running the latest version (v${CURRENT_APP_VERSION}).`
          });
        }
        return false;
      }
    } catch {
      // Tauri updater unavailable (dev mode, unsigned placeholder key, or portable build) -> check GitHub Releases API
    }

    // 2. Graceful fallback: GitHub Releases API check
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' }
    });
    updateState.checkedAt = new Date().toISOString();
    if (res.status === 404) {
      updateState.status = 'up-to-date';
      updateState.available = false;
      updateState.canAutoInstall = false;
      updateState.latestVersion = CURRENT_APP_VERSION;
      updateState.mode = 'github-api';
      if (!silent) {
        showToast({
          type: 'info',
          title: 'Up to Date',
          message: `Current version v${CURRENT_APP_VERSION}. No newer GitHub release published yet.`
        });
      }
      return false;
    }
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const data = await res.json();
    const tag = String(data.tag_name || '').replace(/^v/i, '');
    updateState.mode = 'github-api';
    if (tag && compareSemver(tag, CURRENT_APP_VERSION) > 0) {
      updateState.status = 'available';
      updateState.available = true;
      updateState.canAutoInstall = false;
      updateState.latestVersion = tag;
      updateState.releaseNotes = data.body || 'A newer DokAI release is available on GitHub.';
      updateState.releaseUrl = data.html_url || `https://github.com/${GITHUB_REPO}/releases/latest`;
      updateState.dismissed = false;
      if (!silent) {
        showToast({
          type: 'info',
          title: `New GitHub Release: v${tag}`,
          message: 'Open Settings → Updates to download the latest installer or portable .exe.'
        });
      }
      return true;
    }

    updateState.status = 'up-to-date';
    updateState.available = false;
    updateState.canAutoInstall = false;
    updateState.latestVersion = tag || CURRENT_APP_VERSION;
    if (!silent) {
      showToast({
        type: 'success',
        title: 'DokAI is Up to Date',
        message: `You are running the latest version (v${CURRENT_APP_VERSION}).`
      });
    }
    return false;
  } catch (err: any) {
    updateState.status = 'error';
    if (!silent) {
      updateState.error = err?.message || 'Failed to check for updates.';
      showToast({
        type: 'warning',
        title: 'Update Check Failed',
        message: updateState.error || 'Could not reach GitHub Releases.'
      });
    }
    return false;
  } finally {
    updateState.checking = false;
  }
}

export const checkForAppUpdates = checkForUpdates;

/**
 * Downloads and installs the verified Tauri update, then relaunches DokAI automatically.
 * If only GitHub Release URL is available, opens the GitHub Releases page in the system browser.
 */
export async function downloadAndInstallUpdate(): Promise<void> {
  if (updateState.installing) return;

  if (pendingTauriUpdate && updateState.mode === 'tauri-updater') {
    updateState.status = 'downloading';
    updateState.installing = true;
    updateState.downloadProgress = 0;
    updateState.downloadedBytes = 0;
    updateState.totalBytes = 0;
    updateState.error = null;

    try {
      await pendingTauriUpdate.downloadAndInstall((event: any) => {
        if (event.event === 'Started') {
          updateState.totalBytes = event.data?.contentLength || 0;
        } else if (event.event === 'Progress') {
          updateState.downloadedBytes += event.data?.chunkLength || 0;
          if (updateState.totalBytes > 0) {
            updateState.downloadProgress = Math.min(
              100,
              Math.round((updateState.downloadedBytes / updateState.totalBytes) * 100)
            );
          }
        } else if (event.event === 'Finished') {
          updateState.downloadProgress = 100;
          updateState.status = 'installing';
        }
      });

      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (err: any) {
      updateState.status = 'error';
      updateState.error = err?.message || 'Update installation failed.';
      showToast({
        type: 'error',
        title: 'Update Installation Error',
        message: updateState.error || 'Failed to install update.'
      });
    } finally {
      updateState.installing = false;
    }
    return;
  }

  // Fallback: open GitHub release download page safely
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(updateState.releaseUrl);
  } catch {
    window.open(updateState.releaseUrl, '_blank', 'noopener,noreferrer');
  }
}

export const installAvailableUpdate = downloadAndInstallUpdate;
