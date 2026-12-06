<script lang="ts">
  import {
    updateState,
    downloadAndInstallUpdate,
    dismissUpdateBanner
  } from '../updater.svelte';

  interface Props {
    isOpen: boolean;
    onClose: () => void;
  }

  let { isOpen, onClose }: Props = $props();
</script>

{#if isOpen && updateState.latestVersion}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="upd-backdrop"
    onclick={(e) => e.target === e.currentTarget && onClose()}
    role="dialog"
    aria-modal="true"
    tabindex="-1"
  >
    <div class="upd-modal">
      <div class="upd-header">
        <div class="upd-title-wrap">
          <span class="upd-icon">🚀</span>
          <div>
            <h3>DokAI v{updateState.latestVersion} Available</h3>
            <span>Current version: v{updateState.currentVersion} → New: v{updateState.latestVersion}</span>
          </div>
        </div>
        <button type="button" class="upd-close" onclick={onClose}>✕</button>
      </div>

      <div class="upd-body">
        {#if updateState.releaseNotes}
          <div class="upd-notes">
            <strong>Release Notes</strong>
            <pre>{updateState.releaseNotes}</pre>
          </div>
        {/if}

        {#if updateState.status === 'downloading' || updateState.status === 'installing'}
          <div class="upd-progress-wrap">
            <div class="upd-prog-top">
              <span>{updateState.status === 'installing' ? 'Installing update & preparing restart...' : 'Downloading signed release package...'}</span>
              <span>{updateState.downloadProgress}%</span>
            </div>
            <div class="upd-track">
              <div class="upd-fill" style="width: {updateState.downloadProgress}%"></div>
            </div>
          </div>
        {/if}

        {#if updateState.error}
          <div class="upd-err">⚠️ {updateState.error}</div>
        {/if}
      </div>

      <div class="upd-footer">
        <button
          type="button"
          class="upd-btn secondary"
          onclick={() => {
            dismissUpdateBanner();
            onClose();
          }}
        >
          Later
        </button>
        <button
          type="button"
          class="upd-btn primary"
          disabled={updateState.status === 'downloading' || updateState.status === 'installing'}
          onclick={downloadAndInstallUpdate}
        >
          {#if updateState.status === 'downloading'}
            Downloading ({updateState.downloadProgress}%)...
          {:else if updateState.status === 'installing'}
            Restarting...
          {:else if updateState.canAutoInstall}
            ⬇ Download & Install Update
          {:else}
            ↗ Open GitHub Release Page
          {/if}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .upd-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.7);
    backdrop-filter: blur(4px);
    z-index: 1300;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .upd-modal {
    width: 100%;
    max-width: 500px;
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: 12px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.6);
    overflow: hidden;
  }

  .upd-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 18px;
    border-bottom: 1px solid var(--border-color);
  }

  .upd-title-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .upd-icon {
    font-size: 22px;
  }

  .upd-header h3 {
    margin: 0;
    font-size: 15px;
    color: var(--text-primary);
  }

  .upd-header span {
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  .upd-close {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 14px;
  }

  .upd-body {
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .upd-notes {
    background: var(--bg-base);
    border: 1px solid var(--border-color);
    border-radius: 8px;
    padding: 10px 12px;
  }

  .upd-notes strong {
    display: block;
    font-size: 11.5px;
    color: var(--text-secondary);
    margin-bottom: 6px;
  }

  .upd-notes pre {
    margin: 0;
    font-family: inherit;
    font-size: 12px;
    color: var(--text-primary);
    white-space: pre-wrap;
    max-height: 200px;
    overflow-y: auto;
    line-height: 1.5;
  }

  .upd-progress-wrap {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .upd-prog-top {
    display: flex;
    justify-content: space-between;
    font-size: 11.5px;
    color: var(--accent-color);
    font-weight: 600;
  }

  .upd-track {
    height: 6px;
    border-radius: 3px;
    background: var(--btn-bg);
    overflow: hidden;
  }

  .upd-fill {
    height: 100%;
    background: linear-gradient(90deg, #10b981, #6366f1);
    transition: width 0.2s ease;
  }

  .upd-err {
    padding: 8px 10px;
    border-radius: 6px;
    background: rgba(239, 68, 68, 0.12);
    border: 1px solid rgba(239, 68, 68, 0.35);
    color: #ef4444;
    font-size: 12px;
  }

  .upd-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 18px;
    background: var(--toolbar-bg);
    border-top: 1px solid var(--border-color);
  }

  .upd-btn {
    padding: 7px 14px;
    border-radius: 6px;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
  }

  .upd-btn.secondary {
    background: var(--btn-bg);
    border-color: var(--border-color);
    color: var(--text-secondary);
  }

  .upd-btn.primary {
    background: linear-gradient(135deg, #10b981, #6366f1);
    color: #ffffff;
  }

  .upd-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
</style>
