<script lang="ts">
  import { onMount } from 'svelte';
  import type {
    Documentation,
    TabItem,
    AppSettings,
    DocSection,
    ViewMode,
    DocAnalysisReport,
    MindMapCustomNode
  } from '$lib/types';
  import {
    DEFAULT_SETTINGS,
    loadDocs,
    saveDocs,
    loadTabs,
    saveTabs,
    loadActiveTabId,
    saveActiveTabId,
    loadSettings,
    saveSettings,
    saveSecretsToVault,
    hydrateSecretsFromVault,
    hydrateDocsFromDisk,
    appendDocChange
  } from '$lib/storage';
  import { applyThemePalette } from '$lib/themeRandomizer';
  import { initI18n } from '$lib/i18n/index.svelte';
  import { showToast } from '$lib/stores/toastStore.svelte';
  import { applyAppFont, registerCustomFontData } from '$lib/fontManager';
  import { computeSectionDiff, slugifyHeading } from '$lib/markdownUtils';
  import {
    initAntigravityBridge,
    onMcpMutation,
    syncWorkspaceToBridgeDebounced,
    configureAntigravityConnection
  } from '$lib/antigravity/antigravityBridge.svelte';
  import { checkForUpdates, updateState } from '$lib/updater.svelte';

  import TitleBar from '$lib/components/TitleBar.svelte';
  import DocsBar from '$lib/components/DocsBar.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import EditorPreview from '$lib/components/EditorPreview.svelte';
  import AiModal from '$lib/components/AiModal.svelte';
  import AiSectionEnhanceModal from '$lib/components/AiSectionEnhanceModal.svelte';
  import AiDocAnalysisModal from '$lib/components/AiDocAnalysisModal.svelte';
  import AntigravityHubModal from '$lib/components/AntigravityHubModal.svelte';
  import UpdateBanner from '$lib/components/UpdateBanner.svelte';
  import NewDocModal from '$lib/components/NewDocModal.svelte';
  import ImportExportModal from '$lib/components/ImportExportModal.svelte';
  import SettingsModal from '$lib/components/SettingsModal.svelte';
  import CommandPaletteModal from '$lib/components/CommandPaletteModal.svelte';
  import ToastContainer from '$lib/components/ToastContainer.svelte';
  import ContextMenu from '$lib/components/ContextMenu.svelte';

  // Core App State
  let docs = $state<Documentation[]>([]);
  let tabs = $state<TabItem[]>([]);
  let activeTabId = $state<string>('');
  let settings = $state<AppSettings>({ ...DEFAULT_SETTINGS });
  let viewMode = $state<ViewMode>('split');

  let isSidebarOpen = $state<boolean>(true);
  let isDocsBarOpen = $state<boolean>(true);
  let docsBarPosition = $state<'left' | 'right'>('left');

  // Modals Visibility
  let isAiModalOpen = $state<boolean>(false);
  let isSectionEnhanceModalOpen = $state<boolean>(false);
  let enhanceModalScope = $state<'section' | 'document'>('section');
  let enhanceInitialDirective = $state<string>('');
  let isDocAnalysisModalOpen = $state<boolean>(false);
  let pushedAuditReport = $state<DocAnalysisReport | null>(null);
  let isAntigravityHubOpen = $state<boolean>(false);
  let isUpdateModalOpen = $state<boolean>(false);
  let isNewDocModalOpen = $state<boolean>(false);
  let isImportExportModalOpen = $state<boolean>(false);
  let isSettingsModalOpen = $state<boolean>(false);
  let isCommandPaletteOpen = $state<boolean>(false);
  let editingDocForMeta = $state<Documentation | null>(null);

  // Debounced edit snapshot tracker for clean Mind Map change history
  let editSnapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let editBaselineMap = new Map<string, string>();

  // Derived active workspace entities
  let currentDoc = $derived(
    docs.find((d) => d.id === activeTabId) || (docs.length > 0 ? docs[0] : null)
  );

  let currentTab = $derived(tabs.find((t) => t.docId === activeTabId) || null);

  let activeSectionId = $derived.by(() => {
    if (!currentDoc) return '';
    if (
      currentTab?.activeSectionId &&
      currentDoc.sections.some((s) => s.id === currentTab.activeSectionId)
    ) {
      return currentTab.activeSectionId;
    }
    return currentDoc.sections[0]?.id || '';
  });

  let currentSection = $derived(
    currentDoc?.sections.find((s) => s.id === activeSectionId) || null
  );

  let activeAiApiKey = $derived.by(() => {
    if (settings.aiProvider === 'antigravity') return '';
    if (settings.aiProvider === 'gemini') return (settings.geminiApiKey || settings.apiKey || '').trim();
    if (settings.aiProvider === 'claude') return (settings.claudeApiKey || '').trim();
    if (settings.aiProvider === 'openrouter') return (settings.openrouterApiKey || '').trim();
    if (settings.aiProvider === 'openai') return (settings.openaiApiKey || '').trim();
    return (settings.apiKey || '').trim();
  });

  let activeAiModel = $derived.by(() => {
    if (settings.aiProvider === 'antigravity') return (settings.antigravityModel || 'pro').trim();
    if (settings.aiProvider === 'gemini') return (settings.geminiModel || 'gemini-2.5-flash').trim();
    if (settings.aiProvider === 'claude') return (settings.claudeModel || 'claude-sonnet-4-20250514').trim();
    if (settings.aiProvider === 'openai') return (settings.openaiModel || 'gpt-4o').trim();
    if (settings.aiProvider === 'openrouter') return (settings.openrouterModel || 'anthropic/claude-sonnet-4.5').trim();
    return '';
  });

  function flushAutoSave() {
    if (docs.length > 0) saveDocs(docs);
    if (tabs.length > 0) saveTabs(tabs);
    if (activeTabId) saveActiveTabId(activeTabId);
    if (settings) saveSettings(settings, true);
  }

  function closeTopmostModal(): boolean {
    if (isCommandPaletteOpen) { isCommandPaletteOpen = false; return true; }
    if (isAntigravityHubOpen) { isAntigravityHubOpen = false; return true; }
    if (isUpdateModalOpen) { isUpdateModalOpen = false; return true; }
    if (isSettingsModalOpen) { isSettingsModalOpen = false; return true; }
    if (isImportExportModalOpen) { isImportExportModalOpen = false; return true; }
    if (isNewDocModalOpen) { isNewDocModalOpen = false; editingDocForMeta = null; return true; }
    if (isAiModalOpen) { isAiModalOpen = false; return true; }
    if (isSectionEnhanceModalOpen) { isSectionEnhanceModalOpen = false; return true; }
    if (isDocAnalysisModalOpen) { isDocAnalysisModalOpen = false; return true; }
    return false;
  }

  onMount(() => {
    // 1. Load documents & tabs
    const initialLoadedDocs = loadDocs();
    docs = initialLoadedDocs;

    const initialLoadedTabs = loadTabs(initialLoadedDocs);
    tabs = initialLoadedTabs;

    const initialActive = loadActiveTabId(initialLoadedTabs[0]?.docId || initialLoadedDocs[0]?.id || '');
    activeTabId = initialActive;

    // 2. Load settings, theme, font & i18n
    const initialSettings = loadSettings();
    settings = initialSettings;
    applyThemePalette(initialSettings.customPalette || null, initialSettings.themeMode);
    initI18n(initialSettings.uiLanguage);

    if (initialSettings.customFontData && initialSettings.customFontName) {
      registerCustomFontData(initialSettings.customFontName, initialSettings.customFontData);
      applyAppFont(`'${initialSettings.customFontName}', sans-serif`);
    } else if (initialSettings.appFontFamily) {
      applyAppFont(initialSettings.appFontFamily);
    }

    if (window.innerWidth < 768) {
      isSidebarOpen = false;
      isDocsBarOpen = false;
    }

    // 3. Hydrate OS DPAPI Vault secrets, Disk workspace, Antigravity Live MCP Bridge & GitHub Auto-Updater
    (async () => {
      const hydratedSettings = await hydrateSecretsFromVault(initialSettings);
      settings = hydratedSettings;
      configureAntigravityConnection({
        lsAddress: hydratedSettings.antigravityLsAddress || '',
        csrfToken: hydratedSettings.antigravityCsrfToken || '',
        model: hydratedSettings.antigravityModel || 'pro'
      });

      const diskDocs = await hydrateDocsFromDisk();
      if (diskDocs && diskDocs.length > 0 && docs.length <= initialLoadedDocs.length) {
        // Merge any extra documents created while DokAI was closed via stdio MCP server
        const localIds = new Set(docs.map((d) => d.id));
        const newFromDisk = diskDocs.filter((d) => !localIds.has(d.id));
        if (newFromDisk.length > 0) {
          docs = [...newFromDisk, ...docs];
        }
      }

      await initAntigravityBridge();
      syncWorkspaceToBridgeDebounced(docs, currentDoc?.id, activeSectionId);

      if (hydratedSettings.autoCheckUpdates !== false) {
        setTimeout(() => {
          checkForUpdates(true).then((hasUpdate) => {
            if (hasUpdate && !updateState.dismissed) {
              // Subtle badge appears in TitleBar; toast already shown
            }
          });
        }, 3000);
      }
    })();

    // 4. Live Antigravity MCP Mutation Listener (real-time editor & Mind Map sync!)
    const unlistenMcp = onMcpMutation((ev) => {
      if (ev.action === 'create_document' && ev.document) {
        const newDoc = ev.document as Documentation;
        if (!docs.some((d) => d.id === newDoc.id)) {
          docs = [newDoc, ...docs];
        }
        openDocInTab(newDoc.id);
        showToast({
          type: 'success',
          title: 'Antigravity Created Document',
          message: `"${newDoc.title}" was pushed live via Antigravity MCP.`
        });
      } else if (ev.action === 'update_section' && ev.docId) {
        const now = new Date().toISOString();
        docs = docs.map((d) => {
          if (d.id !== ev.docId) return d;
          const existing = d.sections.find((s) => s.id === ev.sectionId);
          const diff = computeSectionDiff(existing?.content || '', ev.content || '');
          let nextSections: DocSection[];
          if (existing) {
            nextSections = d.sections.map((s) =>
              s.id === ev.sectionId
                ? {
                    ...s,
                    title: ev.title || s.title,
                    content: ev.content || s.content,
                    updatedAt: now
                  }
                : s
            );
          } else {
            nextSections = [
              ...d.sections,
              {
                id: ev.sectionId || `sec-agy-${Date.now()}`,
                title: ev.title || `Section ${d.sections.length + 1}`,
                slug: slugifyHeading(ev.title || 'section'),
                order: d.sections.length + 1,
                content: ev.content || '',
                createdAt: now,
                updatedAt: now
              }
            ];
          }
          return appendDocChange(
            { ...d, sections: nextSections },
            {
              type: 'antigravity_sync',
              actor: 'antigravity',
              sectionId: ev.sectionId,
              sectionTitle: ev.title || existing?.title,
              summary: ev.changeSummary || `Updated section "${ev.title || existing?.title}" via Antigravity MCP`,
              wordDelta: diff.wordDelta,
              addedHeadings: diff.addedHeadings,
              addedCodeBlocks: diff.addedCodeBlocks,
              diffPreview: diff.diffPreview
            }
          );
        });
        showToast({
          type: 'success',
          title: 'Antigravity Synced Section',
          message: `Live update applied to "${ev.title || ev.sectionId}".`
        });
      } else if (ev.action === 'enhance_document' && ev.docId && Array.isArray(ev.sections)) {
        handleDocEnhanced(ev.docId, ev.sections as DocSection[], 'antigravity', ev.changeSummary);
        showToast({
          type: 'success',
          title: 'Antigravity Enhanced Document',
          message: ev.changeSummary || 'All sections updated live via Antigravity MCP.'
        });
      } else if (ev.action === 'audit_report' && ev.report) {
        const report = ev.report as DocAnalysisReport;
        pushedAuditReport = report;
        if (report.docId) openDocInTab(report.docId);
        isDocAnalysisModalOpen = true;
        docs = docs.map((d) =>
          d.id === report.docId
            ? appendDocChange(d, {
                type: 'ai_audited',
                actor: 'antigravity',
                summary: `Antigravity audit completed (Health Score: ${report.healthScore}/100, ${report.totalIssues} findings)`
              })
            : d
        );
        showToast({
          type: 'info',
          title: 'Antigravity Audit Ready',
          message: `Health Score: ${ev.report.healthScore}/100 (${ev.report.totalIssues} findings).`
        });
      }
    });

    // 5. Complete Global Keyboard Shortcuts (matching README 100%)
    function handleGlobalKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        if (closeTopmostModal()) e.preventDefault();
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === 'k') {
        e.preventDefault();
        isCommandPaletteOpen = !isCommandPaletteOpen;
      } else if (key === 'n' && !e.shiftKey) {
        e.preventDefault();
        handleNewTabClick();
      } else if (key === 'a' && e.shiftKey) {
        e.preventDefault();
        isAiModalOpen = true;
      } else if (key === 's' && e.shiftKey) {
        e.preventDefault();
        isSettingsModalOpen = true;
      } else if (key === 'e' && e.shiftKey) {
        e.preventDefault();
        isImportExportModalOpen = true;
      } else if (key === 'g' && e.shiftKey) {
        e.preventDefault();
        isAntigravityHubOpen = !isAntigravityHubOpen;
      } else if (key === 'm' && (e.shiftKey || !inEditable)) {
        e.preventDefault();
        viewMode = viewMode === 'mindmap' ? 'split' : 'mindmap';
      } else if (key === 'e' && !e.shiftKey && !inEditable) {
        e.preventDefault();
        const order: ViewMode[] = ['edit', 'split', 'preview'];
        const idx = order.indexOf(viewMode);
        viewMode = order[(idx + 1) % order.length];
      } else if (key === 'b' && !e.shiftKey && !inEditable) {
        e.preventDefault();
        isSidebarOpen = !isSidebarOpen;
      } else if (key === 's' && !e.shiftKey) {
        e.preventDefault();
        flushAutoSave();
        showToast({ type: 'success', title: 'Saved', message: 'Workspace synced locally.', durationMs: 2500 });
      }
    }

    window.addEventListener('beforeunload', flushAutoSave);
    window.addEventListener('pagehide', flushAutoSave);
    window.addEventListener('keydown', handleGlobalKeyDown);

    return () => {
      unlistenMcp();
      if (editSnapshotTimer) clearTimeout(editSnapshotTimer);
      flushAutoSave();
      window.removeEventListener('beforeunload', flushAutoSave);
      window.removeEventListener('pagehide', flushAutoSave);
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  });

  // State Persistence & Live Antigravity Bridge Sync Effects
  $effect(() => {
    if (docs.length > 0) {
      saveDocs(docs);
      syncWorkspaceToBridgeDebounced(docs, currentDoc?.id, activeSectionId);
    }
  });

  $effect(() => {
    if (tabs.length > 0) saveTabs(tabs);
  });

  $effect(() => {
    if (activeTabId) saveActiveTabId(activeTabId);
  });

  // Tab Switching & Management
  function selectTab(docId: string) {
    activeTabId = docId;
  }

  function closeTab(docIdToClose: string) {
    if (tabs.length <= 1) return;
    const index = tabs.findIndex((t) => t.docId === docIdToClose);
    const newTabs = tabs.filter((t) => t.docId !== docIdToClose);
    tabs = newTabs;
    if (activeTabId === docIdToClose) {
      const nextIndex = Math.min(index, newTabs.length - 1);
      activeTabId = newTabs[nextIndex].docId;
    }
  }

  function openDocInTab(docId: string) {
    const doc = docs.find((d) => d.id === docId);
    if (!doc) return;
    const existingTab = tabs.find((t) => t.docId === docId);
    if (existingTab) {
      activeTabId = docId;
    } else {
      tabs = [
        ...tabs,
        {
          docId: doc.id,
          title: doc.title,
          activeSectionId: doc.sections[0]?.id || ''
        }
      ];
      activeTabId = docId;
    }
  }

  function handleNewTabClick() {
    editingDocForMeta = null;
    isNewDocModalOpen = true;
  }

  function handleReorderTabs(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
    const reordered = [...tabs];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    tabs = reordered;
  }

  function handleSelectSection(secId: string) {
    if (!currentTab) return;
    tabs = tabs.map((t) => (t.docId === activeTabId ? { ...t, activeSectionId: secId } : t));
  }

  // Content Auto-Save + Debounced Mind Map Diff History
  function handleUpdateContent(newContent: string) {
    if (!currentDoc || !activeSectionId) return;
    const docId = currentDoc.id;
    const secId = activeSectionId;
    const secObj = currentDoc.sections.find((s) => s.id === secId);
    const secTitle = secObj?.title || 'Section';
    const key = `${docId}:${secId}`;
    if (!editBaselineMap.has(key)) {
      editBaselineMap.set(key, secObj?.content || '');
    }

    const now = new Date().toISOString();
    docs = docs.map((d) => {
      if (d.id !== docId) return d;
      return {
        ...d,
        updatedAt: now,
        sections: d.sections.map((s) =>
          s.id === secId ? { ...s, content: newContent, updatedAt: now } : s
        )
      };
    });

    if (editSnapshotTimer) clearTimeout(editSnapshotTimer);
    editSnapshotTimer = setTimeout(() => {
      const baseline = editBaselineMap.get(key) ?? '';
      editBaselineMap.delete(key);
      if (baseline === newContent) return;
      const diff = computeSectionDiff(baseline, newContent);
      const parts: string[] = [];
      if (diff.addedHeadings.length > 0) parts.push(`+${diff.addedHeadings.length} heading(s)`);
      if (diff.addedCodeBlocks.length > 0) parts.push(`+${diff.addedCodeBlocks.join('/')} code`);
      if (diff.wordDelta !== 0) parts.push(`${diff.wordDelta > 0 ? '+' : ''}${diff.wordDelta} words`);
      const detail = parts.length > 0 ? ` (${parts.join(', ')})` : '';
      docs = docs.map((d) =>
        d.id === docId
          ? appendDocChange(d, {
              type: 'section_edited',
              actor: 'user',
              sectionId: secId,
              sectionTitle: secTitle,
              summary: `Edited "${secTitle}"${detail}`,
              wordDelta: diff.wordDelta,
              addedHeadings: diff.addedHeadings,
              addedCodeBlocks: diff.addedCodeBlocks,
              diffPreview: diff.diffPreview
            })
          : d
      );
    }, 2200);
  }

  function handleAddSection(customTitle?: string) {
    if (!currentDoc) return;
    const now = new Date().toISOString();
    const newOrder = currentDoc.sections.length + 1;
    const newSecId = 'sec-' + Date.now();
    const newTitle = customTitle?.trim() || `${newOrder}. New Section`;
    const newSection: DocSection = {
      id: newSecId,
      title: newTitle,
      slug: slugifyHeading(newTitle),
      order: newOrder,
      content: `## ${newTitle}\n\nAuthor your technical content here.`,
      createdAt: now,
      updatedAt: now
    };

    docs = docs.map((d) =>
      d.id === currentDoc.id
        ? appendDocChange(
            { ...d, sections: [...d.sections, newSection] },
            {
              type: 'section_added',
              actor: 'user',
              sectionId: newSecId,
              sectionTitle: newTitle,
              summary: `Added new section "${newTitle}"`,
              wordDelta: 6
            }
          )
        : d
    );
    handleSelectSection(newSecId);
  }

  function handleDuplicateSection(secId: string) {
    if (!currentDoc) return;
    const orig = currentDoc.sections.find((s) => s.id === secId);
    if (!orig) return;
    const now = new Date().toISOString();
    const copyId = 'sec-' + Date.now();
    const copyTitle = `${orig.title} (Copy)`;
    const idx = currentDoc.sections.findIndex((s) => s.id === secId);
    const list = [...currentDoc.sections];
    list.splice(idx + 1, 0, {
      ...orig,
      id: copyId,
      title: copyTitle,
      slug: slugifyHeading(copyTitle),
      createdAt: now,
      updatedAt: now
    });
    const reordered = list.map((s, i) => ({ ...s, order: i + 1 }));

    docs = docs.map((d) =>
      d.id === currentDoc.id
        ? appendDocChange(
            { ...d, sections: reordered },
            {
              type: 'section_added',
              actor: 'user',
              sectionId: copyId,
              sectionTitle: copyTitle,
              summary: `Duplicated section "${orig.title}"`
            }
          )
        : d
    );
    handleSelectSection(copyId);
  }

  function handleDeleteSection(secId: string) {
    if (!currentDoc || currentDoc.sections.length <= 1) return;
    const target = currentDoc.sections.find((s) => s.id === secId);
    const remaining = currentDoc.sections
      .filter((s) => s.id !== secId)
      .map((s, i) => ({ ...s, order: i + 1 }));

    docs = docs.map((d) =>
      d.id === currentDoc.id
        ? appendDocChange(
            { ...d, sections: remaining },
            {
              type: 'section_deleted',
              actor: 'user',
              sectionTitle: target?.title,
              summary: `Deleted section "${target?.title || secId}"`
            }
          )
        : d
    );

    if (activeSectionId === secId && remaining[0]) {
      handleSelectSection(remaining[0].id);
    }
  }

  function handleRenameSection(secId: string, newTitle: string) {
    if (!currentDoc) return;
    const now = new Date().toISOString();
    const oldTitle = currentDoc.sections.find((s) => s.id === secId)?.title || '';
    docs = docs.map((d) =>
      d.id === currentDoc.id
        ? appendDocChange(
            {
              ...d,
              sections: d.sections.map((s) =>
                s.id === secId
                  ? { ...s, title: newTitle, slug: slugifyHeading(newTitle), updatedAt: now }
                  : s
              )
            },
            {
              type: 'section_renamed',
              actor: 'user',
              sectionId: secId,
              sectionTitle: newTitle,
              summary: `Renamed "${oldTitle}" → "${newTitle}"`
            }
          )
        : d
    );
  }

  function handleReorderSections(fromIndex: number, toIndex: number) {
    if (!currentDoc || fromIndex === toIndex) return;
    const list = [...currentDoc.sections];
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    const reordered = list.map((s, i) => ({ ...s, order: i + 1 }));

    docs = docs.map((d) =>
      d.id === currentDoc.id
        ? appendDocChange(
            { ...d, sections: reordered },
            {
              type: 'section_reordered',
              actor: 'user',
              sectionId: moved.id,
              sectionTitle: moved.title,
              summary: `Reordered section "${moved.title}" to position #${toIndex + 1}`
            }
          )
        : d
    );
  }

  function handleMoveSection(secId: string, direction: 'up' | 'down') {
    if (!currentDoc) return;
    const index = currentDoc.sections.findIndex((s) => s.id === secId);
    if (index === -1) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= currentDoc.sections.length) return;
    handleReorderSections(index, targetIndex);
  }

  function handleAddMindMapNode(node: Omit<MindMapCustomNode, 'id' | 'createdAt'>) {
    if (!currentDoc) return;
    const now = new Date().toISOString();
    const newNode: MindMapCustomNode = {
      ...node,
      id: `mmn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: now
    };
    docs = docs.map((d) =>
      d.id === currentDoc.id
        ? appendDocChange(
            { ...d, mindMapNotes: [...(d.mindMapNotes || []), newNode] },
            {
              type: 'section_edited',
              actor: node.actor,
              sectionId: node.parentId === 'root' ? undefined : node.parentId,
              summary: `Added Mind Map concept node "${node.label}"`
            }
          )
        : d
    );
  }

  function handleDeleteMindMapNode(noteId: string) {
    if (!currentDoc) return;
    const removed = (currentDoc.mindMapNotes || []).find((n) => n.id === noteId);
    docs = docs.map((d) =>
      d.id === currentDoc.id
        ? appendDocChange(
            { ...d, mindMapNotes: (d.mindMapNotes || []).filter((n) => n.id !== noteId) },
            {
              type: 'section_edited',
              actor: 'user',
              summary: `Removed Mind Map concept node "${removed?.label || noteId}"`
            }
          )
        : d
    );
  }

  function handleEditDocMeta() {
    if (!currentDoc) return;
    editingDocForMeta = currentDoc;
    isNewDocModalOpen = true;
  }

  function handleSaveDoc(docData: Partial<Documentation>) {
    const now = new Date().toISOString();
    if (editingDocForMeta) {
      const targetId = editingDocForMeta.id;
      docs = docs.map((d) =>
        d.id === targetId
          ? appendDocChange(
              { ...d, ...docData },
              {
                type: 'meta_updated',
                actor: 'user',
                summary: `Updated metadata (${docData.title || d.title} · v${docData.version || d.version})`
              }
            )
          : d
      );
      tabs = tabs.map((t) =>
        t.docId === targetId ? { ...t, title: docData.title || t.title } : t
      );
      showToast({
        type: 'success',
        title: 'Document Updated',
        message: `"${docData.title || editingDocForMeta.title}" metadata saved.`
      });
      editingDocForMeta = null;
    } else {
      const newDocId = 'doc-' + Date.now();
      const newDoc: Documentation = {
        id: newDocId,
        title: docData.title || 'New Document',
        description: docData.description || '',
        version: docData.version || '1.0.0',
        category: docData.category || 'General',
        author: docData.author || 'DokAI Team',
        tags: docData.tags || ['dokai'],
        createdAt: now,
        updatedAt: now,
        sections: docData.sections || [
          {
            id: 'sec-1',
            title: '1. Introduction',
            slug: 'intro',
            order: 1,
            content: `## 1. Introduction\n\nStart authoring content here.`,
            createdAt: now,
            updatedAt: now
          }
        ],
        changeHistory: [
          {
            id: `chg-${Date.now()}`,
            timestamp: now,
            type: 'created',
            actor: 'user',
            summary: `Created document "${docData.title || 'New Document'}"`
          }
        ]
      };
      docs = [newDoc, ...docs];
      openDocInTab(newDoc.id);
      showToast({
        type: 'success',
        title: 'Document Created',
        message: `"${newDoc.title}" was created with ${newDoc.sections.length} section(s).`
      });
    }
  }

  function handleDocCreatedByAi(newDoc: Documentation) {
    const withHistory: Documentation =
      newDoc.changeHistory && newDoc.changeHistory.length > 0
        ? newDoc
        : appendDocChange(newDoc, {
            type: 'created',
            actor: newDoc.author === 'Antigravity AI' ? 'antigravity' : 'ai',
            summary: `AI generated "${newDoc.title}" (${newDoc.sections.length} sections)`
          });
    docs = [withHistory, ...docs];
    openDocInTab(withHistory.id);
  }

  function handleDocEnhanced(
    docId: string,
    updatedSections: DocSection[],
    actor: 'ai' | 'antigravity' = 'ai',
    customSummary?: string
  ) {
    const now = new Date().toISOString();
    docs = docs.map((d) =>
      d.id === docId
        ? appendDocChange(
            {
              ...d,
              sections: updatedSections.map((s) => ({ ...s, updatedAt: now }))
            },
            {
              type: actor === 'antigravity' ? 'antigravity_sync' : 'ai_enhanced',
              actor,
              summary:
                customSummary ||
                `${actor === 'antigravity' ? 'Antigravity' : 'AI'} revised all ${updatedSections.length} sections`
            }
          )
        : d
    );
    flushAutoSave();
  }

  function handleSectionUpdated(
    updatedSection: DocSection,
    targetDocId?: string,
    actor: 'ai' | 'antigravity' = 'ai'
  ) {
    const docId = targetDocId || currentDoc?.id;
    if (!docId) return;
    const now = new Date().toISOString();
    docs = docs.map((d) => {
      if (d.id !== docId) return d;
      const orig = d.sections.find((s) => s.id === updatedSection.id);
      const diff = computeSectionDiff(orig?.content || '', updatedSection.content);
      return appendDocChange(
        {
          ...d,
          sections: d.sections.map((s) =>
            s.id === updatedSection.id ? { ...updatedSection, updatedAt: now } : s
          )
        },
        {
          type: actor === 'antigravity' ? 'antigravity_sync' : 'ai_enhanced',
          actor,
          sectionId: updatedSection.id,
          sectionTitle: updatedSection.title,
          summary: `${actor === 'antigravity' ? 'Antigravity' : 'AI'} enhanced section "${updatedSection.title}"`,
          wordDelta: diff.wordDelta,
          addedHeadings: diff.addedHeadings,
          addedCodeBlocks: diff.addedCodeBlocks,
          diffPreview: diff.diffPreview
        }
      );
    });
    flushAutoSave();
  }

  function handleDeleteDoc(docIdToDelete: string) {
    if (docs.length <= 1) return;
    docs = docs.filter((d) => d.id !== docIdToDelete);
    tabs = tabs.filter((t) => t.docId !== docIdToDelete);
    if (activeTabId === docIdToDelete) {
      activeTabId = tabs[0]?.docId || docs[0]?.id || '';
    }
  }

  function handleTogglePinDoc(docId: string) {
    docs = docs.map((d) => (d.id === docId ? { ...d, pinned: !d.pinned } : d));
  }

  function handleCloneDoc(docIdToClone: string) {
    const original = docs.find((d) => d.id === docIdToClone);
    if (!original) return;
    const now = new Date().toISOString();
    const clonedId = 'doc-' + Date.now();
    const clonedDoc: Documentation = {
      ...original,
      id: clonedId,
      title: `${original.title} (Copy)`,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      sections: original.sections.map((s) => ({
        ...s,
        id: 'sec-' + Math.random().toString(36).substring(2, 8)
      })),
      changeHistory: [
        {
          id: `chg-${Date.now()}`,
          timestamp: now,
          type: 'created',
          actor: 'user',
          summary: `Cloned from "${original.title}"`
        }
      ]
    };
    docs = [clonedDoc, ...docs];
    openDocInTab(clonedId);
  }

  function handleImportSuccess(importedDocs: Documentation[]) {
    const newDocsList = [...docs];
    for (const imp of importedDocs) {
      const idx = newDocsList.findIndex((d) => d.id === imp.id);
      if (idx >= 0) newDocsList[idx] = imp;
      else newDocsList.unshift(imp);
    }
    docs = newDocsList;
    if (importedDocs[0]) openDocInTab(importedDocs[0].id);
    showToast({
      type: 'success',
      title: 'Documents Imported',
      message: `Successfully imported ${importedDocs.length} document(s).`
    });
  }

  async function handleUpdateSettings(newSettings: AppSettings) {
    settings = newSettings;
    applyThemePalette(newSettings.customPalette || null, newSettings.themeMode);
    if (newSettings.customFontData && newSettings.customFontName) {
      registerCustomFontData(newSettings.customFontName, newSettings.customFontData);
      applyAppFont(`'${newSettings.customFontName}', sans-serif`);
    } else if (newSettings.appFontFamily) {
      applyAppFont(newSettings.appFontFamily);
    }
    await saveSecretsToVault(newSettings);
    showToast({
      type: 'success',
      title: 'Settings Saved',
      message: 'Preferences, encrypted credentials, font, and theme updated.'
    });
  }

  function handleResizeSidebarWidth(newWidth: number) {
    settings = { ...settings, sidebarWidth: newWidth };
    saveSettings(settings, true);
  }

  function handleSelectDocSectionFromPalette(docId: string, secId: string) {
    openDocInTab(docId);
    setTimeout(() => {
      tabs = tabs.map((t) => (t.docId === docId ? { ...t, activeSectionId: secId } : t));
    }, 0);
  }

  function switchProviderToAntigravity() {
    if (settings.aiProvider !== 'antigravity') {
      settings = { ...settings, aiProvider: 'antigravity' };
      saveSettings(settings, true);
    }
  }
</script>

<div class="dokai-app-shell">
  <!-- Chrome-Style Custom Titlebar -->
  <TitleBar
    {tabs}
    {activeTabId}
    {isDocsBarOpen}
    onSelectTab={selectTab}
    onCloseTab={closeTab}
    onNewTabClick={handleNewTabClick}
    onReorderTabs={handleReorderTabs}
    onOpenAiModal={() => (isAiModalOpen = true)}
    onOpenAntigravityHub={() => (isAntigravityHubOpen = true)}
    onOpenUpdateModal={() => (isUpdateModalOpen = true)}
    onOpenImportExport={() => (isImportExportModalOpen = true)}
    onToggleDocsBar={() => (isDocsBarOpen = !isDocsBarOpen)}
    onOpenSettings={() => (isSettingsModalOpen = true)}
    onOpenCommandPalette={() => (isCommandPaletteOpen = true)}
    onBeforeClose={flushAutoSave}
  />

  <!-- Main Body Layout -->
  <div class="main-body-layout">
    {#if docsBarPosition === 'left'}
      <DocsBar
        allDocs={docs}
        activeDocId={currentDoc?.id || activeTabId}
        isOpen={isDocsBarOpen}
        position="left"
        onOpenDoc={openDocInTab}
        onCreateNewDoc={handleNewTabClick}
        onCloneDoc={handleCloneDoc}
        onDeleteDoc={handleDeleteDoc}
        onTogglePinDoc={handleTogglePinDoc}
        onToggleOpen={() => (isDocsBarOpen = false)}
        onTogglePosition={() => (docsBarPosition = 'right')}
      />
    {/if}

    <!-- Resizable Sections Sidebar -->
    <Sidebar
      {currentDoc}
      {activeSectionId}
      isOpen={isSidebarOpen}
      sidebarWidth={settings.sidebarWidth}
      onSelectSection={handleSelectSection}
      onAddSection={handleAddSection}
      onDuplicateSection={handleDuplicateSection}
      onDeleteSection={handleDeleteSection}
      onRenameSection={handleRenameSection}
      onMoveSection={handleMoveSection}
      onReorderSections={handleReorderSections}
      onEditDocMeta={handleEditDocMeta}
      onToggleSidebar={() => (isSidebarOpen = !isSidebarOpen)}
      onResizeWidth={handleResizeSidebarWidth}
      onOpenMindMap={() => (viewMode = viewMode === 'mindmap' ? 'split' : 'mindmap')}
      onOpenAudit={() => (isDocAnalysisModalOpen = true)}
      onOpenAntigravity={() => (isAntigravityHubOpen = true)}
    />

    <!-- Editor, Live Sanitized Preview & Living Mind Map Workspace -->
    <EditorPreview
      doc={currentDoc}
      section={currentSection}
      allSections={currentDoc?.sections || []}
      docTitle={currentDoc?.title || ''}
      docAuthor={currentDoc?.author || ''}
      bind:viewMode
      codeTimeoutSecs={settings.codeTimeoutSecs ?? 15}
      onUpdateContent={handleUpdateContent}
      onSelectSection={handleSelectSection}
      onAddSection={handleAddSection}
      onAddMindMapNode={handleAddMindMapNode}
      onDeleteMindMapNote={handleDeleteMindMapNode}
      onToggleSidebar={() => (isSidebarOpen = !isSidebarOpen)}
      onOpenAiEnhance={(prefill) => {
        enhanceModalScope = 'section';
        enhanceInitialDirective = prefill || '';
        isSectionEnhanceModalOpen = true;
      }}
      onOpenDocAnalysis={() => (isDocAnalysisModalOpen = true)}
      onOpenAntigravityHub={() => (isAntigravityHubOpen = true)}
      {isSidebarOpen}
    />

    {#if docsBarPosition === 'right'}
      <DocsBar
        allDocs={docs}
        activeDocId={currentDoc?.id || activeTabId}
        isOpen={isDocsBarOpen}
        position="right"
        onOpenDoc={openDocInTab}
        onCreateNewDoc={handleNewTabClick}
        onCloneDoc={handleCloneDoc}
        onDeleteDoc={handleDeleteDoc}
        onTogglePinDoc={handleTogglePinDoc}
        onToggleOpen={() => (isDocsBarOpen = false)}
        onTogglePosition={() => (docsBarPosition = 'left')}
      />
    {/if}
  </div>

  <!-- Dialog Modals -->
  <AiModal
    isOpen={isAiModalOpen}
    apiKey={activeAiApiKey}
    provider={settings.aiProvider}
    selectedModel={activeAiModel}
    openrouterModel={settings.openrouterModel}
    onClose={() => (isAiModalOpen = false)}
    onDocCreated={handleDocCreatedByAi}
  />

  <AiSectionEnhanceModal
    isOpen={isSectionEnhanceModalOpen}
    initialScope={enhanceModalScope}
    initialDirective={enhanceInitialDirective}
    doc={currentDoc}
    section={currentSection}
    apiKey={activeAiApiKey}
    provider={settings.aiProvider}
    selectedModel={activeAiModel}
    openrouterModel={settings.openrouterModel}
    onClose={() => {
      isSectionEnhanceModalOpen = false;
      enhanceInitialDirective = '';
    }}
    onSectionUpdated={handleSectionUpdated}
    onDocEnhanced={handleDocEnhanced}
  />

  <AiDocAnalysisModal
    isOpen={isDocAnalysisModalOpen}
    doc={currentDoc}
    externalReport={pushedAuditReport}
    apiKey={activeAiApiKey}
    provider={settings.aiProvider}
    selectedModel={activeAiModel}
    openrouterModel={settings.openrouterModel}
    onClose={() => (isDocAnalysisModalOpen = false)}
    onSelectSection={handleSelectSection}
    onSectionUpdated={handleSectionUpdated}
  />

  <AntigravityHubModal
    isOpen={isAntigravityHubOpen}
    onClose={() => (isAntigravityHubOpen = false)}
    onQuickCreateWithAntigravity={() => {
      switchProviderToAntigravity();
      isAntigravityHubOpen = false;
      isAiModalOpen = true;
    }}
    onQuickEnhanceWithAntigravity={() => {
      switchProviderToAntigravity();
      isAntigravityHubOpen = false;
      enhanceModalScope = 'section';
      isSectionEnhanceModalOpen = true;
    }}
    onQuickAuditWithAntigravity={() => {
      switchProviderToAntigravity();
      isAntigravityHubOpen = false;
      isDocAnalysisModalOpen = true;
    }}
  />

  <UpdateBanner
    isOpen={isUpdateModalOpen}
    onClose={() => (isUpdateModalOpen = false)}
  />

  <NewDocModal
    isOpen={isNewDocModalOpen}
    initialData={editingDocForMeta}
    onClose={() => {
      isNewDocModalOpen = false;
      editingDocForMeta = null;
    }}
    onSave={handleSaveDoc}
  />

  <ImportExportModal
    isOpen={isImportExportModalOpen}
    {currentDoc}
    allDocs={docs}
    onClose={() => (isImportExportModalOpen = false)}
    onImportSuccess={handleImportSuccess}
  />

  <SettingsModal
    isOpen={isSettingsModalOpen}
    {settings}
    onClose={() => (isSettingsModalOpen = false)}
    onUpdateSettings={handleUpdateSettings}
    onOpenAntigravityHub={() => (isAntigravityHubOpen = true)}
  />

  <CommandPaletteModal
    isOpen={isCommandPaletteOpen}
    {docs}
    onClose={() => (isCommandPaletteOpen = false)}
    onSelectDocSection={handleSelectDocSectionFromPalette}
    onCreateNewDoc={handleNewTabClick}
    onOpenAiGenerator={() => (isAiModalOpen = true)}
    onOpenAiSectionEnhance={() => (isSectionEnhanceModalOpen = true)}
    onOpenDocAnalysis={() => (isDocAnalysisModalOpen = true)}
    onOpenAntigravityHub={() => (isAntigravityHubOpen = true)}
    onOpenMindMap={() => (viewMode = viewMode === 'mindmap' ? 'split' : 'mindmap')}
    onOpenImportExport={() => (isImportExportModalOpen = true)}
    onOpenSettings={() => (isSettingsModalOpen = true)}
    onToggleSidebar={() => (isSidebarOpen = !isSidebarOpen)}
  />

  <ToastContainer />

  <ContextMenu
    onNewDoc={handleNewTabClick}
    onOpenSearch={() => (isCommandPaletteOpen = true)}
    onOpenAiModal={() => (isAiModalOpen = true)}
    onOpenAntigravityHub={() => (isAntigravityHubOpen = true)}
    onOpenSettings={() => (isSettingsModalOpen = true)}
    onEnhance={() => {
      enhanceModalScope = 'section';
      isSectionEnhanceModalOpen = true;
    }}
  />
</div>

<style>
  :global(:root) {
    --app-font: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;

    /* Default OLED True Black Theme */
    --bg-base: #000000;
    --bg-surface: #0a0a0a;
    --bg-hover: rgba(255, 255, 255, 0.06);
    --bg-elevated: #121216;
    --titlebar-bg: #050505;
    --toolbar-bg: #0c0c0c;
    --sidebar-bg: #050505;
    --editor-bg: #000000;
    --preview-bg: #050505;
    --border-color: #1a1a1a;
    --border-hover-color: #2e2e2e;

    --text-primary: #ededed;
    --text-secondary: #888888;
    --accent-color: #6366f1;
    --primary: #6366f1;
    --accent-subtle: rgba(99, 102, 241, 0.14);
    --badge-bg: rgba(99, 102, 241, 0.18);
    --danger-color: #ef4444;
    --success-color: #10b981;
    --warning-color: #f59e0b;

    --tab-inactive-text: #888888;
    --tab-hover-bg: rgba(255, 255, 255, 0.05);
    --close-hover-bg: rgba(255, 255, 255, 0.1);

    --btn-bg: #141414;
    --btn-hover-bg: #222222;
    --input-bg: #050505;

    --code-inline-bg: #141414;
    --code-block-bg: #06080f;

    --scrollbar-track: #050505;
    --scrollbar-thumb: #222222;
    --scrollbar-thumb-hover: #333333;
  }

  :global([data-theme='light']) {
    --bg-base: #f8fafc;
    --bg-surface: #ffffff;
    --bg-hover: rgba(15, 23, 42, 0.06);
    --bg-elevated: #f1f5f9;
    --titlebar-bg: #e2e8f0;
    --toolbar-bg: #f1f5f9;
    --sidebar-bg: #f8fafc;
    --editor-bg: #ffffff;
    --preview-bg: #f8fafc;
    --border-color: #e2e8f0;
    --border-hover-color: #cbd5e1;

    --text-primary: #0f172a;
    --text-secondary: #64748b;
    --accent-color: #4f46e5;
    --primary: #4f46e5;
    --accent-subtle: rgba(79, 70, 229, 0.09);
    --badge-bg: rgba(79, 70, 229, 0.12);

    --tab-inactive-text: #64748b;
    --tab-hover-bg: rgba(0, 0, 0, 0.05);
    --close-hover-bg: rgba(0, 0, 0, 0.08);

    --btn-bg: #e2e8f0;
    --btn-hover-bg: #cbd5e1;
    --input-bg: #f1f5f9;

    --code-inline-bg: #f1f5f9;
    --code-block-bg: #0f172a;

    --scrollbar-track: rgba(241, 245, 249, 0.6);
    --scrollbar-thumb: #cbd5e1;
    --scrollbar-thumb-hover: #94a3b8;
  }

  :global([data-theme='light'] .markdown-body pre) {
    color: #e2e8f0;
  }

  :global(body) {
    margin: 0;
    padding: 0;
    font-family: var(--app-font);
    background-color: var(--bg-surface);
    color: var(--text-primary);
    overflow: hidden;
    height: 100vh;
    width: 100vw;
  }

  :global(button),
  :global(input),
  :global(select),
  :global(textarea) {
    font-family: var(--app-font);
  }

  :global(*) {
    box-sizing: border-box;
  }

  :global(*::-webkit-scrollbar) {
    width: 6px;
    height: 6px;
  }

  :global(*::-webkit-scrollbar-track) {
    background: var(--scrollbar-track, rgba(0, 0, 0, 0.1));
    border-radius: 4px;
  }

  :global(*::-webkit-scrollbar-thumb) {
    background: var(--scrollbar-thumb, #475569);
    border-radius: 4px;
    transition: background 0.15s ease;
  }

  :global(*::-webkit-scrollbar-thumb:hover) {
    background: var(--scrollbar-thumb-hover, #64748b);
  }

  :global(*::-webkit-scrollbar-corner) {
    background: transparent;
  }

  :global(*) {
    scrollbar-width: thin;
    scrollbar-color: var(--scrollbar-thumb, #475569) var(--scrollbar-track, transparent);
  }

  .dokai-app-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
    background-color: var(--bg-surface);
    overflow: hidden;
  }

  .main-body-layout {
    display: flex;
    flex: 1;
    overflow: hidden;
    position: relative;
  }
</style>
