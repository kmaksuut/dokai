import type { DocAnalysisReport, DocSection, Documentation } from '../types';
import { showToast } from '../stores/toastStore.svelte';

export interface BridgeRuntimeInfo {
  running: boolean;
  port: number;
  mcp_url: string;
  api_url: string;
  token: string;
  data_dir: string;
  workspace_file: string;
  bridge_file: string;
}

export interface AntigravityEnvironment {
  agy_cli_installed: boolean;
  agy_cli_version: string | null;
  ls_env_detected: boolean;
  ls_address: string | null;
  mcp_config_path: string | null;
  mcp_config_exists: boolean;
  dokai_mcp_registered: boolean;
  dokai_mcp_mode: string | null;
  home_dir: string | null;
}

export interface AntigravityPendingTask {
  id: string;
  kind: 'generate' | 'enhance-section' | 'enhance-doc' | 'audit' | string;
  title: string;
  status: 'pending' | 'completed' | 'cancelled' | string;
  created_at: string;
  doc_id?: string | null;
  section_id?: string | null;
  payload: any;
  prompt_hint: string;
  result?: any;
}

export interface BridgeActivityEntry {
  id: string;
  timestamp: string;
  source: string;
  method: string;
  summary: string;
  ok: boolean;
}

export interface AntigravityConnectionConfig {
  lsAddress?: string;
  csrfToken?: string;
  model?: string;
}

export interface McpMutationEvent {
  action: 'create_document' | 'update_section' | 'enhance_document' | 'audit_report' | string;
  document?: Documentation;
  docId?: string;
  sectionId?: string;
  title?: string;
  content?: string;
  sections?: DocSection[];
  report?: DocAnalysisReport;
  changeSummary?: string;
}

export interface McpMutationCallbacks {
  onCreateDocument?: (doc: Documentation) => void;
  onUpdateSection?: (payload: {
    docId: string;
    sectionId: string;
    title: string;
    content: string;
    changeSummary?: string;
  }) => void;
  onEnhanceDocument?: (docId: string, sections: DocSection[], changeSummary?: string) => void;
  onAuditReport?: (report: DocAnalysisReport) => void;
}

export const antigravityState = $state<{
  isTauri: boolean;
  bridgeInfo: BridgeRuntimeInfo | null;
  env: AntigravityEnvironment | null;
  envInfo: AntigravityEnvironment | null;
  pendingTasks: AntigravityPendingTask[];
  activityLog: BridgeActivityEntry[];
  lastClientPing: string | null;
  latestAuditFromMcp: DocAnalysisReport | null;
  isHubOpen: boolean;
  connectionConfig: AntigravityConnectionConfig;
}>({
  isTauri: false,
  bridgeInfo: null,
  env: null,
  envInfo: null,
  pendingTasks: [],
  activityLog: [],
  lastClientPing: null,
  latestAuditFromMcp: null,
  isHubOpen: false,
  connectionConfig: {
    lsAddress: '',
    csrfToken: '',
    model: 'pro'
  }
});

interface WaitingTaskResolver {
  resolve: (result: any) => void;
  reject: (err: Error) => void;
}

const waitingTaskMap = new Map<string, WaitingTaskResolver>();
const mutationListeners = new Set<(ev: McpMutationEvent) => void>();
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let unlistenFns: Array<() => void> = [];

export function configureAntigravityConnection(cfg: AntigravityConnectionConfig): void {
  antigravityState.connectionConfig = {
    lsAddress: (cfg.lsAddress || '').trim(),
    csrfToken: (cfg.csrfToken || '').trim(),
    model: (cfg.model || 'pro').trim() || 'pro'
  };
}

export function onMcpMutation(listener: (ev: McpMutationEvent) => void): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

export function isAntigravityActive(): boolean {
  if (!antigravityState.lastClientPing) return false;
  const ts = Date.parse(antigravityState.lastClientPing);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts < 15 * 60 * 1000;
}

export async function refreshAntigravityStatus(): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const [snapshot, env] = await Promise.all([
      invoke<any>('get_bridge_snapshot'),
      invoke<AntigravityEnvironment>('detect_antigravity_env')
    ]);
    antigravityState.isTauri = true;
    antigravityState.bridgeInfo = snapshot.info || null;
    antigravityState.pendingTasks = snapshot.pendingTasks || [];
    antigravityState.activityLog = snapshot.activityLog || [];
    antigravityState.lastClientPing = snapshot.lastClientPing || null;
    antigravityState.env = env;
    antigravityState.envInfo = env;
  } catch {
    antigravityState.isTauri = false;
  }
}

/**
 * Connects the Svelte frontend to DokAI's embedded Rust MCP Bridge and listens
 * for real-time mutations and completed Antigravity tasks.
 */
export async function initAntigravityBridge(callbacks?: McpMutationCallbacks): Promise<() => void> {
  // Clean up prior listeners if re-initialized
  for (const fn of unlistenFns) fn();
  unlistenFns = [];

  await refreshAntigravityStatus();
  if (!antigravityState.isTauri) {
    return () => {};
  }

  try {
    const { listen } = await import('@tauri-apps/api/event');

    const unlistenMutation = await listen<McpMutationEvent>('dokai://mcp-mutation', (event) => {
      const data = event.payload;
      if (!data) return;

      if (data.action === 'audit_report' && data.report) {
        antigravityState.latestAuditFromMcp = data.report;
      }

      // Notify all registered listeners (`onMcpMutation`)
      for (const listener of mutationListeners) {
        try {
          listener(data);
        } catch (err) {
          console.error('MCP mutation listener error:', err);
        }
      }

      // Also support optional direct callback object
      if (callbacks) {
        if (data.action === 'create_document' && data.document) {
          callbacks.onCreateDocument?.(data.document);
        } else if (data.action === 'update_section' && data.docId && data.sectionId) {
          callbacks.onUpdateSection?.({
            docId: data.docId,
            sectionId: data.sectionId,
            title: data.title || '',
            content: data.content || '',
            changeSummary: data.changeSummary
          });
        } else if (data.action === 'enhance_document' && data.docId && Array.isArray(data.sections)) {
          callbacks.onEnhanceDocument?.(data.docId, data.sections, data.changeSummary);
        } else if (data.action === 'audit_report' && data.report) {
          callbacks.onAuditReport?.(data.report);
        }
      }
    });

    const unlistenTask = await listen<AntigravityPendingTask>('dokai://task-completed', (event) => {
      const completed = event.payload;
      if (!completed) return;
      antigravityState.pendingTasks = antigravityState.pendingTasks.map((t) =>
        t.id === completed.id ? completed : t
      );
      const waiter = waitingTaskMap.get(completed.id);
      if (waiter) {
        waitingTaskMap.delete(completed.id);
        waiter.resolve(completed.result);
      }
    });

    const unlistenActivity = await listen<BridgeActivityEntry>('dokai://bridge-activity', (event) => {
      if (!event.payload) return;
      antigravityState.activityLog = [event.payload, ...antigravityState.activityLog].slice(0, 80);
      if (event.payload.source === 'antigravity-mcp') {
        antigravityState.lastClientPing = event.payload.timestamp;
      }
    });

    unlistenFns.push(unlistenMutation, unlistenTask, unlistenActivity);
  } catch (err) {
    console.warn('Could not attach Tauri bridge event listeners:', err);
  }

  return () => {
    for (const fn of unlistenFns) fn();
    unlistenFns = [];
  };
}

/**
 * Debounced live sync of workspace documents to the Rust MCP Bridge & disk (`workspace.json`).
 */
export function syncWorkspaceToBridgeDebounced(
  docs: Documentation[],
  activeDocId?: string | null,
  activeSectionId?: string | null
) {
  if (!antigravityState.isTauri) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('sync_workspace_to_bridge', {
        docs,
        activeDocId: activeDocId || null,
        activeSectionId: activeSectionId || null
      });
    } catch {
      // ignore if outside Tauri
    }
  }, 250);
}

export const syncWorkspaceToBridge = syncWorkspaceToBridgeDebounced;

/**
 * Registers DokAI's MCP server into `~/.gemini/config/mcp_config.json` (with `.dokai.bak` backup).
 */
export async function registerDokaiMcpInAntigravity(
  mode: 'streamable-http' | 'http' | 'stdio' = 'streamable-http',
  stdioScriptPath?: string
): Promise<{ path: string; mode: string }> {
  const { invoke } = await import('@tauri-apps/api/core');
  if (!antigravityState.bridgeInfo) {
    await refreshAntigravityStatus();
  }
  if (!antigravityState.bridgeInfo) {
    throw new Error('DokAI local MCP Bridge is not active. Run DokAI as a desktop app.');
  }
  const backendMode = mode === 'stdio' ? 'stdio' : 'http';
  const res = await invoke<any>('register_antigravity_mcp', {
    mode: backendMode,
    bridgeInfo: antigravityState.bridgeInfo,
    stdioScriptPath: stdioScriptPath || null
  });
  await refreshAntigravityStatus();
  return { path: res.path, mode: res.mode };
}

export const registerDokaiInAntigravity = registerDokaiMcpInAntigravity;

export async function rotateBridgeToken(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  const updated = await invoke<BridgeRuntimeInfo>('regenerate_bridge_token');
  antigravityState.bridgeInfo = updated;
}

export const regenerateBridgeToken = rotateBridgeToken;

export function buildStreamableHttpMcpSnippet(): string {
  const info = antigravityState.bridgeInfo;
  const url = info
    ? `http://127.0.0.1:${info.port}/mcp?token=${info.token}`
    : 'http://127.0.0.1:17420/mcp?token=<YOUR_DOKAI_BRIDGE_TOKEN>';
  return JSON.stringify(
    {
      mcpServers: {
        dokai: {
          url
        }
      }
    },
    null,
    2
  );
}

export function buildStdioMcpSnippet(): string {
  const info = antigravityState.bridgeInfo;
  return JSON.stringify(
    {
      mcpServers: {
        dokai: {
          command: 'node',
          args: ['<PATH_TO_DOKAI>/mcp-server/index.mjs'],
          env: {
            DOKAI_DATA_DIR: info?.data_dir || '%APPDATA%\\com.kmaksuut.dokai'
          }
        }
      }
    },
    null,
    2
  );
}

export function getAntigravityMcpSnippet(mode: 'http' | 'stdio' = 'http'): string {
  return mode === 'stdio' ? buildStdioMcpSnippet() : buildStreamableHttpMcpSnippet();
}

/**
 * Executes a Creator, Enhancer, or Audit task directly through Antigravity!
 * 1. Enqueues the structured task on DokAI's embedded live MCP server.
 * 2. If Antigravity ConversationService (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN`) is available,
 *    automatically dispatches a new Antigravity conversation to execute it immediately!
 * 3. Otherwise copies the 1-line Antigravity MCP prompt and waits live until Antigravity calls `dokai_complete_task`.
 */
export async function executeTaskViaAntigravity(params: {
  kind: 'generate' | 'enhance-section' | 'enhance-doc' | 'audit';
  title: string;
  docId?: string;
  sectionId?: string;
  payload: any;
  lsAddress?: string;
  csrfToken?: string;
  model?: string;
  onProgress?: (step: string, pct: number) => void;
  signal?: AbortSignal;
}): Promise<any> {
  if (!antigravityState.isTauri) {
    throw new Error(
      'Direct Antigravity MCP Bridge requires the DokAI desktop application (Tauri runtime).'
    );
  }

  const { invoke } = await import('@tauri-apps/api/core');
  params.onProgress?.('Queueing structured task on DokAI Live MCP Bridge...', 20);

  const task = await invoke<AntigravityPendingTask>('enqueue_antigravity_task', {
    kind: params.kind,
    title: params.title,
    docId: params.docId || null,
    sectionId: params.sectionId || null,
    payload: params.payload
  });

  antigravityState.pendingTasks = [task, ...antigravityState.pendingTasks].slice(0, 30);

  const lsAddress = (params.lsAddress || antigravityState.connectionConfig.lsAddress || '').trim();
  const csrfToken = (params.csrfToken || antigravityState.connectionConfig.csrfToken || '').trim();
  const model = (params.model || antigravityState.connectionConfig.model || 'pro').trim() || 'pro';

  // Try automatic direct dispatch to Antigravity ConversationService if configured or env-present
  let autoDispatched = false;
  const hasExplicitLs = Boolean(lsAddress && csrfToken);
  const hasEnvLs = Boolean(antigravityState.envInfo?.ls_env_detected);

  if (hasExplicitLs || hasEnvLs) {
    try {
      params.onProgress?.('Dispatching task directly to Antigravity ConversationService...', 42);
      await invoke('dispatch_antigravity_conversation', {
        req: {
          ls_address: lsAddress || null,
          csrf_token: csrfToken || null,
          model,
          title: `DokAI: ${params.title}`,
          prompt: task.prompt_hint
        }
      });
      autoDispatched = true;
      params.onProgress?.(
        'Dispatched to Antigravity! Waiting for live MCP completion (`dokai_complete_task`)...',
        60
      );
    } catch (err: any) {
      console.warn('ConversationService dispatch skipped, falling back to MCP handoff:', err);
    }
  }

  if (!autoDispatched) {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(task.prompt_hint).catch(() => {});
    }
    params.onProgress?.(
      `Waiting for Antigravity MCP (${task.id}) — prompt copied! Open Antigravity Hub or ask Antigravity to process pending DokAI tasks.`,
      52
    );
    showToast({
      type: 'info',
      title: 'Waiting for Antigravity MCP',
      message: `Task "${params.title}" is queued on DokAI MCP (port ${antigravityState.bridgeInfo?.port}). Prompt copied to clipboard — paste in Antigravity to execute live!`,
      durationMs: 25000
    });
  }

  // Wait reactively until Antigravity calls `dokai_complete_task` or user aborts
  return await new Promise<any>((resolve, reject) => {
    const onAbort = () => {
      waitingTaskMap.delete(task.id);
      invoke('cancel_antigravity_task', { taskId: task.id }).catch(() => {});
      antigravityState.pendingTasks = antigravityState.pendingTasks.map((t) =>
        t.id === task.id ? { ...t, status: 'cancelled' } : t
      );
      reject(new DOMException('Cancelled by user', 'AbortError'));
    };

    if (params.signal?.aborted) {
      onAbort();
      return;
    }

    params.signal?.addEventListener('abort', onAbort, { once: true });

    waitingTaskMap.set(task.id, {
      resolve: (res) => {
        params.signal?.removeEventListener('abort', onAbort);
        params.onProgress?.('Received live result from Antigravity MCP!', 96);
        resolve(res);
      },
      reject: (err) => {
        params.signal?.removeEventListener('abort', onAbort);
        reject(err);
      }
    });
  });
}

export async function cancelPendingAntigravityTask(taskId: string): Promise<void> {
  const waiter = waitingTaskMap.get(taskId);
  if (waiter) {
    waitingTaskMap.delete(taskId);
    waiter.reject(new DOMException('Cancelled by user', 'AbortError'));
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('cancel_antigravity_task', { taskId });
  } catch {
    // ignore
  }
  antigravityState.pendingTasks = antigravityState.pendingTasks.map((t) =>
    t.id === taskId ? { ...t, status: 'cancelled' } : t
  );
}
