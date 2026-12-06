import type { Documentation, TabItem, AppSettings, DocChangeEvent } from './types';
import { initialDocs } from './defaultDocs';
import { showToast } from './stores/toastStore.svelte';

export function appendDocChange(
  doc: Documentation,
  event: Omit<DocChangeEvent, 'id' | 'timestamp'> & { timestamp?: string }
): Documentation {
  const entry: DocChangeEvent = {
    id: `chg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: event.timestamp || new Date().toISOString(),
    type: event.type,
    actor: event.actor,
    sectionId: event.sectionId,
    sectionTitle: event.sectionTitle,
    summary: event.summary,
    addedHeadings: event.addedHeadings,
    addedCodeBlocks: event.addedCodeBlocks,
    wordDelta: event.wordDelta,
    diffPreview: event.diffPreview
  };
  return {
    ...doc,
    updatedAt: entry.timestamp,
    changeHistory: [entry, ...(doc.changeHistory || [])].slice(0, 120)
  };
}

const STORAGE_KEYS = {
  DOCS: 'dokai_documents_v2',
  TABS: 'dokai_open_tabs_v2',
  ACTIVE_TAB: 'dokai_active_tab_id_v2',
  SETTINGS: 'dokai_settings_v2',
  SEEDED_BUILTINS: 'dokai_seeded_builtins_v1'
};

export const DEFAULT_SETTINGS: AppSettings = {
  aiProvider: 'gemini',
  geminiApiKey: '',
  claudeApiKey: '',
  openaiApiKey: '',
  openrouterApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  claudeModel: 'claude-sonnet-4-5-latest',
  openaiModel: 'gpt-4o',
  openrouterModel: 'anthropic/claude-sonnet-4.5',
  antigravityModel: 'pro',
  antigravityLsAddress: '',
  antigravityCsrfToken: '',
  apiKey: '',
  themeMode: 'dark',
  sidebarWidth: 280,
  appFontFamily: 'Inter',
  uiLanguage: 'en',
  autoCheckUpdates: true,
  codeTimeoutSecs: 15
};

let quotaWarned = false;

export function loadDocs(): Documentation[] {
  if (typeof window === 'undefined') return initialDocs;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DOCS);
    if (!raw) {
      saveDocs(initialDocs);
      localStorage.setItem(STORAGE_KEYS.SEEDED_BUILTINS, JSON.stringify(initialDocs.map((d) => d.id)));
      return initialDocs;
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      let seededIds: string[] = [];
      try {
        seededIds = JSON.parse(localStorage.getItem(STORAGE_KEYS.SEEDED_BUILTINS) || '[]');
      } catch {
        seededIds = [];
      }

      let updated = false;
      const merged: Documentation[] = [...parsed];

      // Only seed newly introduced built-in docs that were never seeded before — NEVER clobber user edits!
      for (const builtIn of initialDocs) {
        const exists = merged.some((d) => d.id === builtIn.id);
        if (!exists && !seededIds.includes(builtIn.id)) {
          if (builtIn.id === 'welcome-to-dokai') {
            merged.unshift(builtIn);
          } else {
            merged.push(builtIn);
          }
          seededIds.push(builtIn.id);
          updated = true;
        }
      }

      if (updated) {
        localStorage.setItem(STORAGE_KEYS.SEEDED_BUILTINS, JSON.stringify(seededIds));
        saveDocs(merged);
      }
      return merged;
    }
    return initialDocs;
  } catch (err) {
    console.error('Failed to load documents:', err);
    return initialDocs;
  }
}

/**
 * Hydrates documents from Tauri's disk-persisted `workspace.json` when available
 * (supports >5 MB libraries & syncs changes written offline by Antigravity MCP!).
 */
export async function hydrateDocsFromDisk(fallbackDocs?: Documentation[]): Promise<Documentation[]> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const diskDocs = await invoke<Documentation[]>('load_workspace_from_disk');
    if (Array.isArray(diskDocs) && diskDocs.length > 0) {
      if (!fallbackDocs) {
        return diskDocs;
      }
      // Merge disk docs with local docs keeping whichever has the newer updatedAt per ID
      const map = new Map<string, Documentation>();
      for (const d of fallbackDocs) map.set(d.id, d);
      for (const d of diskDocs) {
        const prev = map.get(d.id);
        if (!prev || Date.parse(d.updatedAt || '0') > Date.parse(prev.updatedAt || '0')) {
          map.set(d.id, d);
        }
      }
      const merged = Array.from(map.values());
      saveDocs(merged);
      return merged;
    }
  } catch {
    // Web preview mode or first launch before workspace.json exists
  }
  return fallbackDocs || [];
}

export function saveDocs(docs: Documentation[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEYS.DOCS, JSON.stringify(docs));
    quotaWarned = false;
  } catch (err: any) {
    console.error('Failed to save documents to localStorage:', err);
    if (!quotaWarned) {
      quotaWarned = true;
      showToast({
        type: 'warning',
        title: 'LocalStorage Quota Reached',
        message: 'Your library exceeded browser storage cache (~5 MB). Desktop disk persistence (workspace.json) remains active.'
      });
    }
  }
}

export function loadTabs(availableDocs: Documentation[]): TabItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.TABS);
    if (raw) {
      const parsed: TabItem[] = JSON.parse(raw);
      const valid = parsed.filter((t) => availableDocs.some((d) => d.id === t.docId));
      if (valid.length > 0) {
        return valid;
      }
    }
  } catch (e) {
    console.warn('Failed to load tabs:', e);
  }

  return availableDocs.slice(0, 4).map((doc) => ({
    docId: doc.id,
    title: doc.title,
    activeSectionId: doc.sections[0]?.id || ''
  }));
}

export function saveTabs(tabs: TabItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEYS.TABS, JSON.stringify(tabs));
  } catch (err) {
    console.error('Failed to save tabs:', err);
  }
}

export function loadActiveTabId(defaultId: string): string {
  if (typeof window === 'undefined') return defaultId;
  return localStorage.getItem(STORAGE_KEYS.ACTIVE_TAB) || defaultId;
}

export function saveActiveTabId(docId: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_TAB, docId);
  } catch {
    // ignore
  }
}

export function loadSettings(): AppSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (raw) {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    }
  } catch (e) {
    console.warn('Failed to load settings:', e);
  }
  return { ...DEFAULT_SETTINGS };
}

/**
 * Loads API keys securely from Tauri's Windows DPAPI vault (`secrets.vault.json`),
 * automatically migrating any legacy plaintext keys out of `localStorage`!
 */
export async function hydrateSecretsFromVault(current: AppSettings): Promise<AppSettings> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const vault = await invoke<{
      gemini: string;
      claude: string;
      openai: string;
      openrouter: string;
      extra?: Record<string, string>;
    }>('load_api_secrets');

    const hasLegacyPlaintext = Boolean(
      current.geminiApiKey ||
        current.claudeApiKey ||
        current.openaiApiKey ||
        current.openrouterApiKey ||
        current.apiKey
    );

    const merged: AppSettings = {
      ...current,
      geminiApiKey: vault.gemini || current.geminiApiKey || current.apiKey || '',
      claudeApiKey: vault.claude || current.claudeApiKey || '',
      openaiApiKey: vault.openai || current.openaiApiKey || '',
      openrouterApiKey: vault.openrouter || current.openrouterApiKey || '',
      antigravityCsrfToken: vault.extra?.antigravityCsrfToken || current.antigravityCsrfToken || '',
      apiKey: vault.gemini || current.geminiApiKey || current.apiKey || ''
    };

    // Migrate legacy plaintext keys into DPAPI vault and strip them from localStorage
    if (hasLegacyPlaintext && !vault.gemini && !vault.claude && !vault.openai && !vault.openrouter) {
      await persistSecretsToVault(merged);
      saveSettings(merged, true);
    }

    return merged;
  } catch {
    // Web preview mode: keep localStorage fallback
    return current;
  }
}

export async function persistSecretsToVault(settings: AppSettings): Promise<boolean> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('save_api_secrets', {
      secrets: {
        gemini: (settings.geminiApiKey || '').trim(),
        claude: (settings.claudeApiKey || '').trim(),
        openai: (settings.openaiApiKey || '').trim(),
        openrouter: (settings.openrouterApiKey || '').trim(),
        extra: settings.antigravityCsrfToken
          ? { antigravityCsrfToken: settings.antigravityCsrfToken.trim() }
          : {}
      }
    });
    return true;
  } catch {
    return false;
  }
}

export const saveSecretsToVault = persistSecretsToVault;

/**
 * Persists application settings. When running inside Tauri (`vaultProtected = true`),
 * API keys are stripped before writing to `localStorage` because they live encrypted in the DPAPI vault.
 */
export function saveSettings(settings: AppSettings, vaultProtected = false): void {
  if (typeof window === 'undefined') return;
  try {
    const toStore: AppSettings = vaultProtected
      ? {
          ...settings,
          geminiApiKey: '',
          claudeApiKey: '',
          openaiApiKey: '',
          openrouterApiKey: '',
          antigravityCsrfToken: '',
          apiKey: ''
        }
      : settings;
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(toStore));
  } catch (err) {
    console.error('Failed to save settings:', err);
  }
}
