<script lang="ts">
  import {
    antigravityState,
    buildStdioMcpSnippet,
    buildStreamableHttpMcpSnippet,
    cancelPendingAntigravityTask,
    refreshAntigravityStatus,
    registerDokaiMcpInAntigravity,
    rotateBridgeToken
  } from '../antigravity/antigravityBridge.svelte';
  import { formatExactTime } from '../mindmap/mindmapEngine';
  import { showToast } from '../stores/toastStore.svelte';
  import { t } from '../i18n/index.svelte';

  interface Props {
    isOpen: boolean;
    onClose: () => void;
    onQuickCreateWithAntigravity: () => void;
    onQuickEnhanceWithAntigravity: () => void;
    onQuickAuditWithAntigravity: () => void;
  }

  let {
    isOpen,
    onClose,
    onQuickCreateWithAntigravity,
    onQuickEnhanceWithAntigravity,
    onQuickAuditWithAntigravity
  }: Props = $props();

  let activeTab = $state<'overview' | 'config' | 'activity'>('overview');
  let showToken = $state(false);
  let isRegistering = $state(false);
  let copiedId = $state<string | null>(null);

  $effect(() => {
    if (isOpen) {
      refreshAntigravityStatus();
    }
  });

  function handleWindowKeyDown(e: KeyboardEvent) {
    if (isOpen && e.key === 'Escape') onClose();
  }

  async function copyText(text: string, id: string, toastTitle = 'Copied to Clipboard') {
    await navigator.clipboard.writeText(text);
    copiedId = id;
    showToast({ type: 'success', title: toastTitle, message: 'Ready to paste into Antigravity.', durationMs: 5000 });
    setTimeout(() => {
      if (copiedId === id) copiedId = null;
    }, 2000);
  }

  async function handleAutoRegister(mode: 'streamable-http' | 'stdio') {
    isRegistering = true;
    try {
      const res = await registerDokaiMcpInAntigravity(mode);
      showToast({
        type: 'success',
        title: 'Antigravity MCP Registered!',
        message: `Added "dokai" (${mode}) to ${res.path} (backup created at mcp_config.json.dokai.bak). Reload Antigravity MCP servers to connect immediately!`,
        durationMs: 14000
      });
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Registration Failed',
        message: err?.message || 'Could not write ~/.gemini/config/mcp_config.json',
        durationMs: 12000
      });
    } finally {
      isRegistering = false;
    }
  }

  async function handleRotateToken() {
    try {
      await rotateBridgeToken();
      showToast({
        type: 'warning',
        title: 'Bridge Token Rotated',
        message: 'Generated a fresh 192-bit bearer token. Re-register or update your mcp_config.json URL.',
        durationMs: 10000
      });
    } catch (err: any) {
      showToast({ type: 'error', title: 'Token Rotation Error', message: err?.message || 'Failed', durationMs: 8000 });
    }
  }

  let pendingCount = $derived(antigravityState.pendingTasks.filter((tk) => tk.status === 'pending').length);
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if isOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="agy-backdrop"
    onclick={(e) => e.target === e.currentTarget && onClose()}
    role="dialog"
    aria-modal="true"
    tabindex="-1"
  >
    <div class="agy-modal">
      <div class="agy-header">
        <div class="agy-title-group">
          <div class="agy-logo">🛸</div>
          <div>
            <h2>{t('antigravity.title', 'Antigravity MCP & Live Bridge')}</h2>
            <p>{t('antigravity.subtitle', 'Direct two-way connection for AI Creator, Enhancer, Auditor, Mind Map & Live Sync')}</p>
          </div>
        </div>
        <button type="button" class="agy-close-btn" onclick={onClose}>✕</button>
      </div>

      <!-- Status Strip -->
      <div class="agy-status-strip">
        <div class="status-pill" class:ok={Boolean(antigravityState.bridgeInfo?.running)}>
          <span class="dot"></span>
          {#if antigravityState.bridgeInfo?.running}
            {t('antigravity.bridgeRunning', 'MCP Bridge Active')} · <code>127.0.0.1:{antigravityState.bridgeInfo.port}</code>
          {:else}
            {t('antigravity.bridgeOffline', 'Desktop Runtime Required')}
          {/if}
        </div>
        <div class="status-pill" class:ok={Boolean(antigravityState.envInfo?.dokai_mcp_registered)}>
          <span class="dot"></span>
          {antigravityState.envInfo?.dokai_mcp_registered
            ? `MCP Registered (${antigravityState.envInfo.dokai_mcp_mode || 'active'})`
            : 'MCP Not Yet Registered'}
        </div>
        <div class="status-pill" class:ok={Boolean(antigravityState.envInfo?.agy_cli_installed || antigravityState.envInfo?.ls_env_detected)}>
          <span class="dot"></span>
          {antigravityState.envInfo?.ls_env_detected
            ? 'ConversationService Live'
            : antigravityState.envInfo?.agy_cli_installed
              ? `agy CLI (${antigravityState.envInfo.agy_cli_version})`
              : 'MCP Task Handoff Ready'}
        </div>
      </div>

      <!-- Tabs -->
      <div class="agy-tabs">
        <button type="button" class="agy-tab" class:active={activeTab === 'overview'} onclick={() => (activeTab = 'overview')}>
          ⚡ Direct Workflows ({pendingCount})
        </button>
        <button type="button" class="agy-tab" class:active={activeTab === 'config'} onclick={() => (activeTab = 'config')}>
          🔌 MCP Setup & Token
        </button>
        <button type="button" class="agy-tab" class:active={activeTab === 'activity'} onclick={() => (activeTab = 'activity')}>
          📡 Live Activity ({antigravityState.activityLog.length})
        </button>
      </div>

      <div class="agy-body">
        {#if activeTab === 'overview'}
          <!-- One-Click Direct Antigravity Actions -->
          <div class="agy-quick-grid">
            <button type="button" class="agy-action-card" onclick={() => { onClose(); onQuickCreateWithAntigravity(); }}>
              <span class="card-icon">✨</span>
              <div>
                <strong>AI Creator via Antigravity</strong>
                <span>Generate full multi-section docs directly with Antigravity</span>
              </div>
            </button>
            <button type="button" class="agy-action-card" onclick={() => { onClose(); onQuickEnhanceWithAntigravity(); }}>
              <span class="card-icon">🚀</span>
              <div>
                <strong>Enhancer via Antigravity</strong>
                <span>Deepen a single section or entire document live via MCP</span>
              </div>
            </button>
            <button type="button" class="agy-action-card" onclick={() => { onClose(); onQuickAuditWithAntigravity(); }}>
              <span class="card-icon">🔍</span>
              <div>
                <strong>Auditor via Antigravity</strong>
                <span>Audit bugs, security issues & get one-click fixes from Antigravity</span>
              </div>
            </button>
          </div>

          <!-- Pending Tasks Queue -->
          <div class="agy-section">
            <div class="agy-section-head">
              <h3>{t('antigravity.pendingTasks', 'Pending Antigravity Tasks')}</h3>
              <button type="button" class="mini-btn" onclick={refreshAntigravityStatus}>🔄 Refresh</button>
            </div>
            {#if antigravityState.pendingTasks.length === 0}
              <div class="empty-box">{t('antigravity.noPendingTasks', 'No pending tasks. Select Antigravity inside AI Generator, Enhancer, or Auditor to dispatch live tasks!')}</div>
            {:else}
              <div class="task-list">
                {#each antigravityState.pendingTasks as task (task.id)}
                  <div class="task-card status-{task.status}">
                    <div class="task-top">
                      <span class="task-kind">{task.kind.toUpperCase()}</span>
                      <strong class="task-title">{task.title}</strong>
                      <span class="task-state">{task.status}</span>
                    </div>
                    <div class="task-meta">
                      <code>{task.id}</code> · {formatExactTime(task.created_at)}
                    </div>
                    {#if task.status === 'pending'}
                      <div class="task-btns">
                        <button
                          type="button"
                          class="mini-btn accent"
                          onclick={() => copyText(task.prompt_hint, task.id, 'Antigravity Task Prompt Copied')}
                        >
                          {copiedId === task.id ? 'Copied ✓' : '📋 Copy Prompt for Antigravity'}
                        </button>
                        <button type="button" class="mini-btn danger" onclick={() => cancelPendingAntigravityTask(task.id)}>
                          ✕ Cancel
                        </button>
                      </div>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {:else if activeTab === 'config'}
          <div class="agy-section">
            <div class="agy-section-head">
              <h3>1-Click Antigravity MCP Auto-Configuration</h3>
              {#if antigravityState.bridgeInfo}
                <button
                  type="button"
                  class="primary-btn"
                  disabled={isRegistering}
                  onclick={() => handleAutoRegister('streamable-http')}
                >
                  {isRegistering ? 'Registering...' : `⚡ ${t('antigravity.registerMcp', '1-Click Register in Antigravity')}`}
                </button>
              {/if}
            </div>
            <p class="hint-text">
              Writes the <code>dokai</code> Streamable HTTP MCP server cleanly into
              <code>{antigravityState.envInfo?.mcp_config_path || '~/.gemini/config/mcp_config.json'}</code>
              (always saves a <code>.dokai.bak</code> backup first). Exposes 12 live DokAI tools including
              <code>dokai_get_mind_map</code>, <code>dokai_create_document</code>, <code>dokai_update_section</code>,
              <code>dokai_submit_audit_report</code>, and <code>dokai_complete_task</code>.
            </p>

            {#if antigravityState.bridgeInfo}
              <div class="token-row">
                <span class="token-lbl">Loopback Auth Token:</span>
                <code class="token-val">
                  {showToken ? antigravityState.bridgeInfo.token : '••••••••••••••••••••••••••••••••'}
                </code>
                <button type="button" class="mini-btn" onclick={() => (showToken = !showToken)}>
                  {showToken ? 'Hide' : 'Show'}
                </button>
                <button type="button" class="mini-btn" onclick={handleRotateToken}>
                  🔁 {t('antigravity.rotateToken', 'Rotate Token')}
                </button>
              </div>
            {/if}

            <div class="code-card">
              <div class="code-card-head">
                <span>Streamable HTTP (`~/.gemini/config/mcp_config.json`) — Recommended</span>
                <button
                  type="button"
                  class="mini-btn"
                  onclick={() => copyText(buildStreamableHttpMcpSnippet(), 'http-cfg', 'Streamable HTTP MCP Config Copied')}
                >
                  {copiedId === 'http-cfg' ? 'Copied ✓' : '📋 Copy JSON'}
                </button>
              </div>
              <pre>{buildStreamableHttpMcpSnippet()}</pre>
            </div>

            <div class="code-card">
              <div class="code-card-head">
                <span>Stdio MCP Fallback (works even when DokAI GUI is closed)</span>
                <button
                  type="button"
                  class="mini-btn"
                  onclick={() => copyText(buildStdioMcpSnippet(), 'stdio-cfg', 'Stdio MCP Config Copied')}
                >
                  {copiedId === 'stdio-cfg' ? 'Copied ✓' : '📋 Copy JSON'}
                </button>
              </div>
              <pre>{buildStdioMcpSnippet()}</pre>
            </div>
          </div>
        {:else}
          <div class="agy-section">
            <div class="agy-section-head">
              <h3>{t('antigravity.activityLog', 'Live MCP Activity Log')}</h3>
              <button type="button" class="mini-btn" onclick={refreshAntigravityStatus}>🔄 Refresh</button>
            </div>
            {#if antigravityState.activityLog.length === 0}
              <div class="empty-box">{t('antigravity.noActivityYet', 'Waiting for Antigravity MCP calls...')}</div>
            {:else}
              <div class="activity-list">
                {#each antigravityState.activityLog as entry (entry.id)}
                  <div class="act-row" class:err={!entry.ok}>
                    <span class="act-time">{formatExactTime(entry.timestamp)}</span>
                    <span class="act-method">{entry.method}</span>
                    <span class="act-summary">{entry.summary}</span>
                    <span class="act-badge">{entry.ok ? 'OK' : 'ERR'}</span>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>

      <div class="agy-footer">
        <span class="footer-note">🔒 Loopback-only (`127.0.0.1`) · Constant-time Bearer auth · Zero external telemetry</span>
        <button type="button" class="mini-btn" onclick={onClose}>{t('common.close', 'Close')}</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .agy-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.72);
    backdrop-filter: blur(5px);
    z-index: 1200;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .agy-modal {
    width: 100%;
    max-width: 720px;
    max-height: calc(100vh - 36px);
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: 14px;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .agy-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border-color);
  }

  .agy-title-group {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .agy-logo {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: linear-gradient(135deg, #10b981, #06b6d4, #6366f1);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 20px;
    flex-shrink: 0;
  }

  .agy-header h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .agy-header p {
    margin: 2px 0 0 0;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .agy-close-btn {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    width: 28px;
    height: 28px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 14px;
  }

  .agy-close-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .agy-status-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px 20px;
    background: var(--bg-base);
    border-bottom: 1px solid var(--border-color);
  }

  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 99px;
    background: var(--btn-bg);
    border: 1px solid var(--border-color);
    color: var(--text-secondary);
  }

  .status-pill .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #64748b;
  }

  .status-pill.ok {
    background: rgba(16, 185, 129, 0.12);
    border-color: rgba(16, 185, 129, 0.35);
    color: #10b981;
  }

  .status-pill.ok .dot {
    background: #10b981;
    box-shadow: 0 0 8px #10b981;
  }

  .agy-tabs {
    display: flex;
    gap: 4px;
    padding: 8px 20px 0 20px;
    background: var(--toolbar-bg);
    border-bottom: 1px solid var(--border-color);
  }

  .agy-tab {
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    padding: 8px 12px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .agy-tab.active {
    color: #10b981;
    border-bottom-color: #10b981;
  }

  .agy-body {
    padding: 18px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
    flex: 1;
    min-height: 0;
  }

  .agy-quick-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
    gap: 10px;
  }

  .agy-action-card {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px;
    border-radius: 9px;
    border: 1px solid var(--border-color);
    background: var(--input-bg);
    text-align: left;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .agy-action-card:hover {
    border-color: #10b981;
    background: rgba(16, 185, 129, 0.08);
  }

  .card-icon {
    font-size: 18px;
    flex-shrink: 0;
  }

  .agy-action-card strong {
    display: block;
    font-size: 12.5px;
    color: var(--text-primary);
  }

  .agy-action-card span {
    display: block;
    font-size: 11px;
    color: var(--text-secondary);
    margin-top: 2px;
    line-height: 1.35;
  }

  .agy-section {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .agy-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }

  .agy-section-head h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .hint-text {
    margin: 0;
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.5;
  }

  .hint-text code {
    background: var(--code-inline-bg);
    color: var(--accent-color);
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 11px;
  }

  .primary-btn {
    padding: 7px 14px;
    border-radius: 7px;
    border: none;
    background: linear-gradient(135deg, #10b981, #06b6d4);
    color: #ffffff;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
  }

  .primary-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .mini-btn {
    padding: 4px 9px;
    border-radius: 5px;
    border: 1px solid var(--border-color);
    background: var(--btn-bg);
    color: var(--text-primary);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .mini-btn:hover {
    background: var(--btn-hover-bg);
  }

  .mini-btn.accent {
    border-color: rgba(16, 185, 129, 0.4);
    background: rgba(16, 185, 129, 0.14);
    color: #10b981;
  }

  .mini-btn.danger {
    border-color: rgba(239, 68, 68, 0.35);
    color: #ef4444;
  }

  .token-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px 10px;
    border-radius: 7px;
    background: var(--bg-base);
    border: 1px solid var(--border-color);
    font-size: 11.5px;
  }

  .token-lbl {
    color: var(--text-secondary);
    font-weight: 600;
  }

  .token-val {
    flex: 1;
    color: var(--text-primary);
    font-family: monospace;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .code-card {
    border: 1px solid var(--border-color);
    border-radius: 8px;
    overflow: hidden;
    background: var(--bg-base);
  }

  .code-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 7px 10px;
    background: var(--toolbar-bg);
    border-bottom: 1px solid var(--border-color);
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .code-card pre {
    margin: 0;
    padding: 10px 12px;
    font-size: 11.5px;
    font-family: monospace;
    color: var(--text-primary);
    overflow-x: auto;
  }

  .empty-box {
    padding: 20px;
    text-align: center;
    border-radius: 8px;
    border: 1px dashed var(--border-color);
    color: var(--text-secondary);
    font-size: 12px;
  }

  .task-list,
  .activity-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .task-card {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-color);
    background: var(--input-bg);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .task-card.status-pending {
    border-left: 3px solid #f59e0b;
  }

  .task-card.status-completed {
    border-left: 3px solid #10b981;
  }

  .task-top {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .task-kind {
    font-size: 10px;
    font-weight: 800;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--accent-subtle);
    color: var(--accent-color);
  }

  .task-title {
    flex: 1;
    font-size: 12.5px;
    color: var(--text-primary);
  }

  .task-state {
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    color: var(--text-secondary);
  }

  .task-meta {
    font-size: 11px;
    color: var(--text-secondary);
  }

  .task-btns {
    display: flex;
    gap: 6px;
  }

  .act-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;
    border-radius: 6px;
    background: var(--bg-base);
    border: 1px solid var(--border-color);
    font-size: 11.5px;
  }

  .act-time {
    font-family: monospace;
    font-size: 10.5px;
    color: var(--text-secondary);
  }

  .act-method {
    font-family: monospace;
    font-weight: 700;
    color: var(--accent-color);
  }

  .act-summary {
    flex: 1;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .act-badge {
    font-size: 10px;
    font-weight: 800;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(16, 185, 129, 0.14);
    color: #10b981;
  }

  .act-row.err .act-badge {
    background: rgba(239, 68, 68, 0.14);
    color: #ef4444;
  }

  .agy-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 20px;
    border-top: 1px solid var(--border-color);
    background: var(--toolbar-bg);
  }

  .footer-note {
    font-size: 11px;
    color: var(--text-secondary);
  }
</style>
