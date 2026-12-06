<script lang="ts">
  import type { Documentation, DocSection } from '../types';
  import { extractMarkdownStructure } from '../markdownUtils';
  import { formatExactTime, formatRelativeTime } from '../mindmap/mindmapEngine';
  import { t } from '$lib/i18n/index.svelte';

  interface Props {
    currentDoc: Documentation | null;
    activeSectionId: string;
    isOpen: boolean;
    sidebarWidth: number;
    onSelectSection: (sectionId: string) => void;
    onAddSection: () => void;
    onDuplicateSection?: (sectionId: string) => void;
    onDeleteSection: (sectionId: string) => void;
    onRenameSection: (sectionId: string, newTitle: string) => void;
    onMoveSection: (sectionId: string, direction: 'up' | 'down') => void;
    onReorderSections?: (fromIndex: number, toIndex: number) => void;
    onEditDocMeta: () => void;
    onToggleSidebar: () => void;
    onResizeWidth: (newWidth: number) => void;
    onOpenMindMap?: () => void;
    onOpenAudit?: () => void;
    onOpenAntigravity?: () => void;
  }

  let {
    currentDoc,
    activeSectionId,
    isOpen,
    sidebarWidth,
    onSelectSection,
    onAddSection,
    onDuplicateSection,
    onDeleteSection,
    onRenameSection,
    onMoveSection,
    onReorderSections,
    onEditDocMeta,
    onToggleSidebar,
    onResizeWidth,
    onOpenMindMap,
    onOpenAudit,
    onOpenAntigravity
  }: Props = $props();

  let searchQuery = $state('');
  let editingSectionId = $state<string | null>(null);
  let editInputTitle = $state('');
  let isResizing = $state(false);
  let liveWidth = $state<number | null>(null);
  let sidebarEl = $state<HTMLElement | null>(null);
  let effectiveWidth = $derived(isResizing && liveWidth !== null ? liveWidth : sidebarWidth);
  let tocCollapsed = $state(false);

  // Drag-and-drop section reordering state
  let dragFromIdx = $state<number | null>(null);
  let dragOverIdx = $state<number | null>(null);

  // Confirm delete modal state
  let sectionPendingDelete = $state<DocSection | null>(null);

  let activeSection = $derived(
    currentDoc?.sections.find((s) => s.id === activeSectionId) || currentDoc?.sections[0] || null
  );

  // Fence-aware section metrics (words & code blocks)
  let sectionMetricsMap = $derived.by(() => {
    const map = new Map<string, { words: number; codes: number; recent: boolean }>();
    const now = Date.now();
    for (const sec of currentDoc?.sections || []) {
      const struct = extractMarkdownStructure(sec.content || '');
      const ts = sec.updatedAt ? Date.parse(sec.updatedAt) : NaN;
      const recent = !Number.isNaN(ts) && now - ts <= 30 * 60 * 1000;
      map.set(sec.id, { words: struct.wordCount, codes: struct.codeBlocks.length, recent });
    }
    return map;
  });

  let docTotalWords = $derived.by(() => {
    let sum = 0;
    for (const m of sectionMetricsMap.values()) sum += m.words;
    return sum;
  });

  let filteredSections = $derived(
    (currentDoc?.sections || []).filter((sec) => {
      if (!searchQuery.trim()) return true;
      const tokens = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return true;
      const combined = `${currentDoc?.title || ''} ${sec.title} ${sec.content || ''}`.toLowerCase();
      return tokens.every((token) => combined.includes(token));
    })
  );

  // Fence-aware Table of Contents (ignores `# comments` inside code blocks!)
  let tableOfContents = $derived.by(() => {
    if (!activeSection) return [];
    return extractMarkdownStructure(activeSection.content || '').headings;
  });

  function startRename(sec: DocSection) {
    editingSectionId = sec.id;
    editInputTitle = sec.title;
  }

  function saveRename(secId: string) {
    if (editInputTitle.trim()) {
      onRenameSection(secId, editInputTitle.trim());
    }
    editingSectionId = null;
  }

  function handleKeydown(e: KeyboardEvent, secId: string) {
    if (e.key === 'Enter') saveRename(secId);
    else if (e.key === 'Escape') editingSectionId = null;
  }

  function scrollToHeading(slug: string) {
    const el = document.getElementById(slug);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function handleSectionDragStart(e: DragEvent, idx: number) {
    if (searchQuery.trim()) return;
    dragFromIdx = idx;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(idx));
    }
  }

  function handleSectionDragOver(e: DragEvent, idx: number) {
    if (dragFromIdx === null || searchQuery.trim()) return;
    e.preventDefault();
    dragOverIdx = idx;
  }

  function handleSectionDrop(e: DragEvent, targetIdx: number) {
    e.preventDefault();
    if (dragFromIdx !== null && dragFromIdx !== targetIdx && onReorderSections) {
      onReorderSections(dragFromIdx, targetIdx);
    }
    dragFromIdx = null;
    dragOverIdx = null;
  }

  function handleSectionDragEnd() {
    dragFromIdx = null;
    dragOverIdx = null;
  }

  function startResizing(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    isResizing = true;

    const startX = e.clientX;
    const startWidth = sidebarEl ? sidebarEl.getBoundingClientRect().width : sidebarWidth;
    let latestWidth = startWidth;
    let rafId: number | null = null;

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    function handleMouseMove(moveEvent: MouseEvent) {
      if (!isResizing) return;
      const delta = moveEvent.clientX - startX;
      latestWidth = Math.min(Math.max(Math.round(startWidth + delta), 200), 560);
      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          liveWidth = latestWidth;
          onResizeWidth(latestWidth);
          rafId = null;
        });
      }
    }

    function handleMouseUp() {
      isResizing = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      liveWidth = null;
      onResizeWidth(latestWidth);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    }

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('mouseup', handleMouseUp);
  }
</script>

{#if isOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="sidebar-backdrop" onclick={onToggleSidebar} aria-hidden="true"></div>
{/if}

<aside
  bind:this={sidebarEl}
  class="dokai-sidebar"
  class:open={isOpen}
  class:closed={!isOpen}
  class:resizing={isResizing}
  style="width: {isOpen ? effectiveWidth : 0}px;"
>
  {#if isOpen}
    <!-- Sidebar Header: Document Meta -->
    <div class="sidebar-header">
      {#if currentDoc}
        <div class="doc-badge-row">
          <span class="category-tag">{currentDoc.category || 'General'}</span>
          <span class="version-tag">v{currentDoc.version || '1.0.0'}</span>
          <button
            type="button"
            class="collapse-self-btn"
            onclick={onToggleSidebar}
            title={t('toolbar.hideSidebar', 'Hide Sections Sidebar')}
          >
            ⇤
          </button>
        </div>
        <div class="doc-title-row">
          <h2 class="doc-title" title={currentDoc.title}>{currentDoc.title}</h2>
          <button type="button" class="edit-meta-btn" onclick={onEditDocMeta} title={t('sidebar.editDocMeta', 'Edit Document Information')}>
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>
        </div>
        {#if currentDoc.description}
          <p class="doc-desc">{currentDoc.description}</p>
        {/if}
        <div class="doc-meta-foot">
          {#if currentDoc.author}
            <span class="author-tag" title="Author: {currentDoc.author}">👤 {currentDoc.author}</span>
          {/if}
          <span class="updated-clock" title={currentDoc.updatedAt}>
            🕒 {formatExactTime(currentDoc.updatedAt)} · {formatRelativeTime(currentDoc.updatedAt)}
          </span>
        </div>
      {:else}
        <div class="no-doc-placeholder">No document selected</div>
      {/if}
    </div>

    <!-- Search Box -->
    <div class="search-box-wrapper">
      <div class="search-input-group">
        <svg class="search-icon" viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
        <input
          type="text"
          placeholder={t('sidebar.filterSections')}
          bind:value={searchQuery}
          class="search-input"
        />
        {#if searchQuery}
          <button type="button" class="clear-search-btn" onclick={() => (searchQuery = '')}>✕</button>
        {/if}
      </div>
    </div>

    <!-- Sections List with Drag & Drop Reorder -->
    <div class="sections-scroll-area">
      <div class="sections-header">
        <span class="sections-heading-label">{t('sidebar.sections')} ({currentDoc?.sections.length || 0})</span>
        <div class="sections-header-right">
          <button
            type="button"
            class="toc-toggle-mini"
            onclick={() => (tocCollapsed = !tocCollapsed)}
            title={t('sidebar.collapseToc', 'Toggle Outline')}
          >
            {tocCollapsed ? '▸ TOC' : '▾ TOC'}
          </button>
          <button type="button" class="add-section-btn" onclick={onAddSection} title={t('sidebar.addSection')}>
            + {t('sidebar.addSection')}
          </button>
        </div>
      </div>

      <div class="sections-list">
        {#if currentDoc && filteredSections.length > 0}
          {#each filteredSections as sec, index (sec.id)}
            {@const metric = sectionMetricsMap.get(sec.id)}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="section-item"
              class:active={sec.id === activeSectionId}
              class:drag-over={dragOverIdx === index && dragFromIdx !== index}
              draggable={!searchQuery.trim() && editingSectionId !== sec.id}
              ondragstart={(e) => handleSectionDragStart(e, index)}
              ondragover={(e) => handleSectionDragOver(e, index)}
              ondrop={(e) => handleSectionDrop(e, index)}
              ondragend={handleSectionDragEnd}
              onclick={() => onSelectSection(sec.id)}
              role="button"
              tabindex="0"
              onkeydown={(e) => e.key === 'Enter' && onSelectSection(sec.id)}
            >
              <div class="section-main">
                <span class="drag-grip" title={t('sidebar.dragHint', 'Drag to reorder')}>⋮⋮</span>
                <span class="section-order-num">{index + 1}</span>

                {#if editingSectionId === sec.id}
                  <!-- svelte-ignore a11y_autofocus -->
                  <input
                    type="text"
                    class="rename-input"
                    bind:value={editInputTitle}
                    onblur={() => saveRename(sec.id)}
                    onkeydown={(e) => handleKeydown(e, sec.id)}
                    onclick={(e) => e.stopPropagation()}
                    autofocus
                  />
                {:else}
                  <div class="section-text-col">
                    <span class="section-title-text" title={sec.title}>{sec.title}</span>
                    {#if metric}
                      <span class="section-sub-meta">
                        {metric.words}w{#if metric.codes > 0} · {metric.codes} code{/if}
                        {#if metric.recent}<span class="recent-dot" title="Recently modified"></span>{/if}
                      </span>
                    {/if}
                  </div>
                {/if}
              </div>

              <!-- Section Item Actions -->
              <div class="section-actions">
                {#if index > 0}
                  <button
                    type="button"
                    class="sec-act-btn"
                    title={t('sidebar.moveUp', 'Move Up')}
                    onclick={(e) => { e.stopPropagation(); onMoveSection(sec.id, 'up'); }}
                  >▲</button>
                {/if}
                {#if index < filteredSections.length - 1}
                  <button
                    type="button"
                    class="sec-act-btn"
                    title={t('sidebar.moveDown', 'Move Down')}
                    onclick={(e) => { e.stopPropagation(); onMoveSection(sec.id, 'down'); }}
                  >▼</button>
                {/if}
                {#if onDuplicateSection}
                  <button
                    type="button"
                    class="sec-act-btn"
                    title={t('sidebar.duplicate', 'Duplicate Section')}
                    onclick={(e) => { e.stopPropagation(); onDuplicateSection(sec.id); }}
                  >⧉</button>
                {/if}
                <button
                  type="button"
                  class="sec-act-btn"
                  title={t('sidebar.renameSection', 'Rename Section')}
                  onclick={(e) => { e.stopPropagation(); startRename(sec); }}
                >✎</button>
                {#if currentDoc.sections.length > 1}
                  <button
                    type="button"
                    class="sec-act-btn delete"
                    title={t('sidebar.deleteSection', 'Delete Section')}
                    onclick={(e) => { e.stopPropagation(); sectionPendingDelete = sec; }}
                  >✕</button>
                {/if}
              </div>
            </div>

            <!-- Collapsible Fence-Aware Table of Contents -->
            {#if sec.id === activeSectionId && !tocCollapsed && tableOfContents.length > 0}
              <div class="section-toc-list">
                {#each tableOfContents as heading (heading.slug)}
                  <button
                    type="button"
                    class="toc-item level-{heading.level}"
                    onclick={() => scrollToHeading(heading.slug)}
                  >
                    <span class="toc-bullet">{'·'.repeat(Math.max(1, heading.level - 1))}</span>
                    <span class="toc-text">{heading.text}</span>
                  </button>
                {/each}
              </div>
            {/if}
          {/each}
        {:else if searchQuery}
          <div class="empty-state">
            <p>{t('sidebar.noMatchingSections', 'No matching sections found.')}</p>
          </div>
        {:else}
          <div class="empty-state">
            <p>{t('sidebar.noSectionsYet', 'No sections created yet.')}</p>
            <button type="button" class="add-first-btn" onclick={onAddSection}>{t('sidebar.addFirstSection', 'Add First Section')}</button>
          </div>
        {/if}
      </div>
    </div>

    <!-- Sidebar Quick Studio Footer: Stats + Mind Map + Audit + Antigravity -->
    {#if currentDoc}
      <div class="sidebar-footer">
        <div class="sf-stats">
          <span>{docTotalWords} {t('editor.words', 'words')}</span>
          <span>•</span>
          <span>~{Math.max(1, Math.ceil(docTotalWords / 200))} {t('editor.minRead', 'min read')}</span>
          <span>•</span>
          <span>{(currentDoc.changeHistory || []).length} edits</span>
        </div>
        <div class="sf-actions">
          {#if onOpenMindMap}
            <button type="button" class="sf-btn mm" onclick={onOpenMindMap} title="Open Living Mind Map (Ctrl+M)">
              🧠 {t('sidebar.mindMapBtn', 'Mind Map')}
            </button>
          {/if}
          {#if onOpenAudit}
            <button type="button" class="sf-btn" onclick={onOpenAudit} title="Run Technical Audit">
              🔍 {t('sidebar.auditBtn', 'Audit')}
            </button>
          {/if}
          {#if onOpenAntigravity}
            <button type="button" class="sf-btn agy" onclick={onOpenAntigravity} title="Antigravity MCP Live Hub">
              🛸
            </button>
          {/if}
        </div>
      </div>
    {/if}

    <!-- Resizable Divider Handle -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="sidebar-resizer"
      class:resizing={isResizing}
      onmousedown={startResizing}
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={sidebarWidth}
      title={t('sidebar.resizerTooltip', 'Drag horizontally to resize sidebar')}
    ></div>
  {/if}
</aside>

<!-- Section Delete Confirmation Modal -->
{#if sectionPendingDelete}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="confirm-backdrop" onclick={() => (sectionPendingDelete = null)} aria-hidden="true"></div>
  <div class="confirm-modal" role="dialog" aria-modal="true">
    <div class="confirm-header">
      <div class="confirm-icon-wrap">⚠️</div>
      <h3 class="confirm-title">{t('sidebar.deleteConfirmTitle', 'Delete Section?')}</h3>
    </div>
    <p class="confirm-body">
      {t('sidebar.deleteConfirmBody', 'Are you sure you want to delete "{title}"? All written Markdown content in this section will be permanently removed.').replace('{title}', sectionPendingDelete.title)}
    </p>
    <div class="confirm-actions">
      <button type="button" class="btn-cancel" onclick={() => (sectionPendingDelete = null)}>{t('common.cancel', 'Cancel')}</button>
      <button
        type="button"
        class="btn-delete-confirm"
        onclick={() => {
          if (sectionPendingDelete) {
            onDeleteSection(sectionPendingDelete.id);
            sectionPendingDelete = null;
          }
        }}
      >
        {t('sidebar.deleteSection', 'Delete Section')}
      </button>
    </div>
  </div>
{/if}

<style>
  .dokai-sidebar {
    height: 100%;
    background-color: var(--sidebar-bg);
    border-right: 1px solid var(--border-color);
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    user-select: none;
    position: relative;
    z-index: 50;
    overflow: hidden;
    transition: width 0.2s cubic-bezier(0.4, 0, 0.2, 1), background-color 0.2s ease, border-color 0.2s ease;
  }

  .dokai-sidebar.resizing {
    transition: none !important;
  }

  .dokai-sidebar.closed {
    width: 0 !important;
    min-width: 0 !important;
    border-right: none !important;
    overflow: hidden !important;
    visibility: hidden !important;
    pointer-events: none !important;
  }

  .sidebar-resizer {
    position: absolute;
    top: 0;
    right: -3px;
    width: 6px;
    height: 100%;
    cursor: col-resize;
    z-index: 60;
    transition: background 0.15s ease;
  }

  .sidebar-resizer:hover,
  .sidebar-resizer.resizing {
    background: var(--accent-color);
  }

  .sidebar-header {
    padding: 12px 12px 10px 12px;
    border-bottom: 1px solid var(--border-color);
  }

  .doc-badge-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
  }

  .category-tag {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--accent-color);
    background: var(--badge-bg);
    padding: 2px 7px;
    border-radius: 4px;
    max-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .version-tag {
    font-size: 10.5px;
    color: var(--text-secondary);
    background: var(--btn-bg);
    padding: 2px 6px;
    border-radius: 4px;
  }

  .collapse-self-btn {
    margin-left: auto;
    width: 22px;
    height: 22px;
    border-radius: 4px;
    border: 1px solid var(--border-color);
    background: var(--btn-bg);
    color: var(--text-secondary);
    font-size: 11px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .collapse-self-btn:hover {
    background: var(--btn-hover-bg);
    color: var(--text-primary);
  }

  .doc-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .doc-title {
    font-size: 14.5px;
    font-weight: 700;
    color: var(--text-primary);
    margin: 0;
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .edit-meta-btn {
    width: 24px;
    height: 24px;
    border-radius: 4px;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .edit-meta-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .doc-desc {
    font-size: 11.5px;
    color: var(--text-secondary);
    margin: 5px 0 0 0;
    line-height: 1.4;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .doc-meta-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-top: 7px;
    flex-wrap: wrap;
  }

  .author-tag {
    font-size: 10.5px;
    color: var(--text-primary);
    background: rgba(16, 185, 129, 0.12);
    border: 1px solid rgba(16, 185, 129, 0.25);
    padding: 1px 6px;
    border-radius: 4px;
    font-weight: 500;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .updated-clock {
    font-size: 10px;
    color: var(--text-secondary);
    font-family: 'JetBrains Mono', Consolas, monospace;
  }

  .no-doc-placeholder {
    font-size: 13px;
    color: var(--text-secondary);
  }

  .search-box-wrapper {
    padding: 8px 12px;
    border-bottom: 1px solid var(--border-color);
  }

  .search-input-group {
    display: flex;
    align-items: center;
    gap: 7px;
    background: var(--input-bg);
    border: 1px solid var(--border-color);
    border-radius: 6px;
    padding: 0 9px;
    height: 30px;
    transition: border-color 0.15s ease;
  }

  .search-input-group:focus-within {
    border-color: var(--accent-color);
  }

  .search-icon {
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .search-input {
    width: 100%;
    background: transparent;
    border: none;
    outline: none;
    font-size: 12px;
    color: var(--text-primary);
  }

  .clear-search-btn {
    background: transparent;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 11px;
    padding: 0;
  }

  .sections-scroll-area {
    flex: 1;
    overflow-y: auto;
    padding: 10px 8px;
  }

  .sections-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 4px 8px 4px;
    gap: 4px;
  }

  .sections-heading-label {
    font-size: 10.5px;
    font-weight: 700;
    color: var(--text-secondary);
    letter-spacing: 0.6px;
  }

  .sections-header-right {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .toc-toggle-mini {
    font-size: 10px;
    font-weight: 600;
    color: var(--text-secondary);
    background: var(--btn-bg);
    border: 1px solid var(--border-color);
    border-radius: 4px;
    padding: 2px 5px;
    cursor: pointer;
  }

  .toc-toggle-mini:hover {
    color: var(--text-primary);
  }

  .add-section-btn {
    font-size: 11px;
    font-weight: 700;
    color: var(--accent-color);
    background: var(--accent-subtle);
    border: 1px solid rgba(99, 102, 241, 0.3);
    cursor: pointer;
    padding: 2px 7px;
    border-radius: 4px;
    transition: all 0.14s ease;
  }

  .add-section-btn:hover {
    background: var(--accent-color);
    color: #ffffff;
  }

  .sections-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .section-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 6px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 12.5px;
    color: var(--text-secondary);
    transition: all 0.14s ease;
    position: relative;
    border-top: 2px solid transparent;
  }

  .section-item.drag-over {
    border-top-color: var(--accent-color);
    background: var(--accent-subtle);
  }

  .section-item:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .section-item.active {
    background: var(--accent-subtle);
    color: var(--accent-color);
    font-weight: 600;
  }

  .section-main {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
    flex: 1;
    min-width: 0;
  }

  .drag-grip {
    font-size: 10px;
    opacity: 0.25;
    cursor: grab;
    flex-shrink: 0;
    letter-spacing: -1px;
  }

  .section-item:hover .drag-grip {
    opacity: 0.7;
  }

  .section-order-num {
    font-size: 10.5px;
    font-family: monospace;
    opacity: 0.55;
    width: 14px;
    text-align: right;
    flex-shrink: 0;
  }

  .section-text-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }

  .section-title-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.3;
  }

  .section-sub-meta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 10px;
    font-weight: 500;
    color: var(--text-secondary);
    opacity: 0.75;
  }

  .recent-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #10b981;
    display: inline-block;
  }

  .rename-input {
    background: var(--input-bg);
    border: 1px solid var(--accent-color);
    border-radius: 4px;
    font-size: 12px;
    padding: 2px 6px;
    color: var(--text-primary);
    width: 100%;
    outline: none;
  }

  .section-actions {
    display: none;
    align-items: center;
    gap: 1px;
    flex-shrink: 0;
  }

  .section-item:hover .section-actions {
    display: flex;
  }

  .sec-act-btn {
    width: 19px;
    height: 19px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: 3px;
    font-size: 10px;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .sec-act-btn:hover {
    background: var(--bg-surface);
    color: var(--text-primary);
  }

  .sec-act-btn.delete:hover {
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
  }

  .section-toc-list {
    margin: 2px 0 6px 22px;
    padding-left: 6px;
    border-left: 1.5px solid var(--border-color);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .toc-item {
    display: flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    border: none;
    text-align: left;
    font-size: 11.5px;
    color: var(--text-secondary);
    cursor: pointer;
    padding: 3px 6px;
    border-radius: 4px;
  }

  .toc-item:hover {
    color: var(--accent-color);
    background: var(--bg-hover);
  }

  .toc-item.level-1 { padding-left: 2px; font-weight: 600; }
  .toc-item.level-2 { padding-left: 6px; }
  .toc-item.level-3 { padding-left: 12px; font-size: 11px; opacity: 0.9; }
  .toc-item.level-4 { padding-left: 18px; font-size: 10.5px; opacity: 0.85; }
  .toc-item.level-5 { padding-left: 24px; font-size: 10px; opacity: 0.8; }
  .toc-item.level-6 { padding-left: 30px; font-size: 10px; opacity: 0.75; }

  .toc-bullet {
    font-size: 10px;
    opacity: 0.5;
  }

  .toc-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .sidebar-footer {
    border-top: 1px solid var(--border-color);
    padding: 8px 10px;
    background: var(--toolbar-bg);
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex-shrink: 0;
  }

  .sf-stats {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-size: 10.5px;
    color: var(--text-secondary);
  }

  .sf-actions {
    display: flex;
    gap: 5px;
  }

  .sf-btn {
    flex: 1;
    padding: 5px 6px;
    border-radius: 5px;
    border: 1px solid var(--border-color);
    background: var(--btn-bg);
    color: var(--text-primary);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: all 0.14s ease;
  }

  .sf-btn:hover {
    background: var(--btn-hover-bg);
  }

  .sf-btn.mm {
    border-color: rgba(99, 102, 241, 0.35);
    color: var(--accent-color);
    background: var(--accent-subtle);
  }

  .sf-btn.agy {
    flex: 0 0 32px;
    border-color: rgba(16, 185, 129, 0.4);
    background: rgba(16, 185, 129, 0.12);
  }

  .empty-state {
    text-align: center;
    padding: 20px 10px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .add-first-btn {
    margin-top: 8px;
    padding: 6px 12px;
    border-radius: 6px;
    border: none;
    background: var(--accent-color);
    color: #fff;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .confirm-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(3px);
    z-index: 1000;
  }

  .confirm-modal {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 90%;
    max-width: 400px;
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: 10px;
    box-shadow: 0 15px 40px rgba(0, 0, 0, 0.45);
    padding: 20px;
    z-index: 1001;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .confirm-header {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .confirm-icon-wrap {
    font-size: 20px;
  }

  .confirm-title {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .confirm-body {
    margin: 0;
    font-size: 12.5px;
    color: var(--text-secondary);
    line-height: 1.5;
  }

  .confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }

  .btn-cancel,
  .btn-delete-confirm {
    padding: 7px 14px;
    border-radius: 6px;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid var(--border-color);
  }

  .btn-cancel {
    background: var(--btn-bg);
    color: var(--text-primary);
  }

  .btn-delete-confirm {
    background: #ef4444;
    border-color: #ef4444;
    color: #ffffff;
  }

  .sidebar-backdrop {
    display: none;
  }

  @media (max-width: 768px) {
    .sidebar-backdrop {
      display: block;
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.6);
      z-index: 130;
    }

    .dokai-sidebar.open {
      position: fixed;
      top: 44px;
      bottom: 0;
      left: 0;
      z-index: 135;
      max-width: 85vw;
      box-shadow: 8px 0 30px rgba(0, 0, 0, 0.6);
    }
  }
</style>
