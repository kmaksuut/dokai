<script lang="ts">
  import type { Documentation, MindMapCustomNode } from '../types';
  import {
    buildMindMapGraph,
    exportMindMapForAi,
    formatExactTime,
    formatRelativeTime,
    type MindMapLayoutMode,
    type MindMapNode
  } from '../mindmap/mindmapEngine';
  import { saveFileWithDialog } from '../fileExporter';
  import { showToast } from '../stores/toastStore.svelte';
  import { t } from '../i18n/index.svelte';

  interface Props {
    doc: Documentation | null;
    activeSectionId?: string;
    onSelectSection: (sectionId: string, switchToEditor?: boolean) => void;
    onAddSection: (title?: string) => void;
    onAddMindMapNote: (note: Omit<MindMapCustomNode, 'id' | 'createdAt'>) => void;
    onDeleteMindMapNote: (noteId: string) => void;
    onEnhanceSection: (sectionId: string) => void;
    onOpenAntigravityHub: () => void;
  }

  let {
    doc,
    activeSectionId = '',
    onSelectSection,
    onAddSection,
    onAddMindMapNote,
    onDeleteMindMapNote,
    onEnhanceSection,
    onOpenAntigravityHub
  }: Props = $props();

  let layout = $state<MindMapLayoutMode>('radial');
  let showHeadings = $state(true);
  let showCodeNodes = $state(true);
  let showCallouts = $state(true);
  let showTimeline = $state(true);
  let onlyRecentHighlight = $state(false);
  let nodeSearch = $state('');

  // Interactive Canvas Pan & Zoom
  let scale = $state(0.92);
  let panX = $state(0);
  let panY = $state(0);
  let isPanning = $state(false);
  let panStartX = 0;
  let panStartY = 0;
  let canvasEl = $state<HTMLDivElement | null>(null);
  let svgEl = $state<SVGSVGElement | null>(null);

  let selectedNodeId = $state<string | null>(null);
  let isAddingNote = $state(false);
  let newNoteLabel = $state('');
  let newNoteDetail = $state('');
  let newNoteParent = $state('root');
  let newSectionTitleInput = $state('');
  let isAddingSectionInline = $state(false);

  let graph = $derived.by(() => {
    if (!doc) return null;
    return buildMindMapGraph(doc, {
      layout,
      showHeadings,
      showCodeNodes,
      showCallouts
    });
  });

  let nodeById = $derived.by(() => {
    const map = new Map<string, MindMapNode>();
    if (graph) {
      for (const n of graph.nodes) map.set(n.id, n);
    }
    return map;
  });

  let selectedNode = $derived(selectedNodeId ? nodeById.get(selectedNodeId) || null : null);

  let searchLower = $derived(nodeSearch.trim().toLowerCase());

  let changeHistory = $derived(doc?.changeHistory || []);

  // Auto-fit when switching documents or layout
  let lastFitKey = '';
  $effect(() => {
    const key = `${doc?.id || ''}:${layout}`;
    if (graph && canvasEl && key !== lastFitKey) {
      lastFitKey = key;
      fitToView();
    }
  });

  function fitToView() {
    if (!graph || !canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pad = 48;
    const scaleX = (rect.width - pad) / Math.max(graph.bounds.width, 320);
    const scaleY = (rect.height - pad) / Math.max(graph.bounds.height, 260);
    const nextScale = Math.max(0.35, Math.min(1.15, Math.min(scaleX, scaleY)));
    const cx = (graph.bounds.minX + graph.bounds.maxX) / 2;
    const cy = (graph.bounds.minY + graph.bounds.maxY) / 2;
    scale = Math.round(nextScale * 100) / 100;
    panX = rect.width / 2 - cx * scale;
    panY = rect.height / 2 - cy * scale;
  }

  function focusNode(node: MindMapNode) {
    selectedNodeId = node.id;
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    const targetScale = Math.max(scale, 0.95);
    scale = targetScale;
    panX = rect.width / 2 - node.x * targetScale;
    panY = rect.height / 2 - node.y * targetScale;
  }

  function handleWheel(e: WheelEvent) {
    e.preventDefault();
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextScale = Math.max(0.28, Math.min(2.2, scale * factor));
    const ratio = nextScale / scale;
    panX = mouseX - (mouseX - panX) * ratio;
    panY = mouseY - (mouseY - panY) * ratio;
    scale = nextScale;
  }

  function handlePointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.mm-node-group')) return;
    isPanning = true;
    panStartX = e.clientX - panX;
    panStartY = e.clientY - panY;
  }

  function handlePointerMove(e: PointerEvent) {
    if (!isPanning) return;
    panX = e.clientX - panStartX;
    panY = e.clientY - panStartY;
  }

  function handlePointerUp() {
    isPanning = false;
  }

  function buildCurvePath(from: MindMapNode, to: MindMapNode): string {
    const goingLeft = to.x < from.x;
    const startX = goingLeft ? from.x - from.width / 2 : from.x + from.width / 2;
    const startY = from.y;
    const endX = goingLeft ? to.x + to.width / 2 : to.x - to.width / 2;
    const endY = to.y;
    const midX = (startX + endX) / 2;
    return `M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`;
  }

  function isNodeMatched(node: MindMapNode): boolean {
    if (!searchLower) return true;
    return (
      node.label.toLowerCase().includes(searchLower) ||
      (node.sublabel || '').toLowerCase().includes(searchLower) ||
      (node.language || '').toLowerCase().includes(searchLower)
    );
  }

  function getActorBadge(actor?: string): string {
    switch (actor) {
      case 'antigravity':
        return '🛸 Antigravity';
      case 'ai':
        return '✨ AI';
      case 'system':
        return '⚙️ System';
      default:
        return '👤 User';
    }
  }

  function getChangeTypeIcon(type: string): string {
    switch (type) {
      case 'created':
        return '🆕';
      case 'section_added':
        return '➕';
      case 'section_edited':
        return '✏️';
      case 'section_renamed':
        return '🏷️';
      case 'section_deleted':
        return '🗑️';
      case 'section_reordered':
        return '↕️';
      case 'ai_enhanced':
        return '✨';
      case 'ai_audited':
        return '🔍';
      case 'antigravity_sync':
        return '🛸';
      default:
        return '📝';
    }
  }

  async function handleCopyAiGraph() {
    if (!doc) return;
    const jsonStr = exportMindMapForAi(doc);
    await navigator.clipboard.writeText(jsonStr);
    showToast({
      type: 'success',
      title: 'AI Context Graph Copied',
      message: `Copied structured Mind Map JSON (${graph?.stats.totalNodes || 0} nodes + recent change history) ready for Antigravity or any LLM.`,
      durationMs: 7000
    });
  }

  async function handleExportSvg() {
    if (!svgEl || !doc || !graph) return;
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute(
      'viewBox',
      `${graph.bounds.minX} ${graph.bounds.minY} ${graph.bounds.width} ${graph.bounds.height}`
    );
    clone.setAttribute('width', String(Math.round(graph.bounds.width)));
    clone.setAttribute('height', String(Math.round(graph.bounds.height)));
    const innerG = clone.querySelector('g.mm-transform-root');
    if (innerG) innerG.removeAttribute('transform');

    const safeName = doc.title.toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '_') || 'mindmap';
    const ok = await saveFileWithDialog(
      `dokai_mindmap_${safeName}.svg`,
      clone.outerHTML,
      'image/svg+xml',
      'svg',
      'Mind Map Vector Graphic (*.svg)'
    );
    if (ok) {
      showToast({ type: 'success', title: 'Mind Map Exported', message: 'Saved vector SVG successfully.', durationMs: 5000 });
    }
  }

  function submitNewNote() {
    if (!newNoteLabel.trim()) return;
    onAddMindMapNote({
      parentId: newNoteParent,
      label: newNoteLabel.trim(),
      note: newNoteDetail.trim() || undefined,
      color: '#a855f7',
      actor: 'user'
    });
    newNoteLabel = '';
    newNoteDetail = '';
    isAddingNote = false;
  }

  function submitNewSection() {
    const clean = newSectionTitleInput.trim();
    onAddSection(clean || undefined);
    newSectionTitleInput = '';
    isAddingSectionInline = false;
  }
</script>

{#if doc && graph}
  <div class="mindmap-shell">
    <!-- Top Control Strip -->
    <div class="mm-toolbar">
      <div class="mm-toolbar-left">
        <span class="mm-badge-live">
          <span class="mm-live-dot"></span>
          {t('mindmap.title', 'Living Document Mind Map')}
        </span>
        <span class="mm-stat-pill">{graph.stats.totalNodes} {t('mindmap.nodes', 'nodes')}</span>
        <span class="mm-stat-pill">{graph.stats.sectionCount} sec</span>
        <span class="mm-stat-pill">{graph.stats.totalWords} words</span>
        {#if graph.stats.recentChangeCount > 0}
          <span class="mm-stat-pill recent">⚡ {graph.stats.recentChangeCount} {t('mindmap.recentChanges', 'recent edits')}</span>
        {/if}
      </div>

      <div class="mm-toolbar-controls">
        <input
          type="text"
          bind:value={nodeSearch}
          placeholder="Filter nodes..."
          class="mm-search-input"
        />

        <div class="mm-seg-group">
          <button type="button" class="mm-seg-btn" class:active={layout === 'radial'} onclick={() => (layout = 'radial')}>
            {t('mindmap.radial', 'Radial')}
          </button>
          <button type="button" class="mm-seg-btn" class:active={layout === 'tree'} onclick={() => (layout = 'tree')}>
            {t('mindmap.tree', 'Tree')}
          </button>
        </div>

        <button type="button" class="mm-chip-btn" class:active={showHeadings} onclick={() => (showHeadings = !showHeadings)}>
          H2-H4
        </button>
        <button type="button" class="mm-chip-btn" class:active={showCodeNodes} onclick={() => (showCodeNodes = !showCodeNodes)}>
          &lt;/&gt;
        </button>
        <button type="button" class="mm-chip-btn" class:active={showCallouts} onclick={() => (showCallouts = !showCallouts)}>
          Alerts
        </button>
        <button
          type="button"
          class="mm-chip-btn"
          class:active={onlyRecentHighlight}
          onclick={() => (onlyRecentHighlight = !onlyRecentHighlight)}
          title="Emphasize nodes changed in the last 30 minutes"
        >
          ⏱ Recent
        </button>

        <div class="mm-divider"></div>

        <button type="button" class="mm-action-btn" onclick={() => (isAddingSectionInline = !isAddingSectionInline)}>
          + {t('mindmap.addSection', 'Add Section')}
        </button>
        <button type="button" class="mm-action-btn" onclick={() => {
          newNoteParent = selectedNode?.sectionId || 'root';
          isAddingNote = !isAddingNote;
        }}>
          + {t('mindmap.addNote', 'Concept')}
        </button>
        <button type="button" class="mm-action-btn accent" onclick={handleCopyAiGraph} title="Copy structured JSON Mind Map + Changelog for LLMs">
          🤖 {t('mindmap.copyAiGraph', 'Copy AI Graph')}
        </button>
        <button type="button" class="mm-action-btn agy" onclick={onOpenAntigravityHub} title="Open Antigravity Live MCP Hub">
          🛸 Antigravity
        </button>
        <button type="button" class="mm-action-btn" onclick={handleExportSvg} title="Save Mind Map as SVG">
          SVG
        </button>
        <button
          type="button"
          class="mm-chip-btn"
          class:active={showTimeline}
          onclick={() => (showTimeline = !showTimeline)}
          title="Toggle Change History Timeline"
        >
          🕒 {changeHistory.length}
        </button>
      </div>
    </div>

    <!-- Inline Quick Add Bars (Bidirectional Mind Map -> Document Growth!) -->
    {#if isAddingSectionInline}
      <div class="mm-inline-bar">
        <span class="mm-inline-label">➕ New Document Section (grows both Document & Mind Map):</span>
        <input
          type="text"
          bind:value={newSectionTitleInput}
          placeholder="e.g. Security Architecture & Rate Limiting"
          class="mm-inline-input"
          onkeydown={(e) => e.key === 'Enter' && submitNewSection()}
        />
        <button type="button" class="mm-inline-submit" onclick={submitNewSection}>Create Section</button>
        <button type="button" class="mm-inline-cancel" onclick={() => (isAddingSectionInline = false)}>✕</button>
      </div>
    {/if}

    {#if isAddingNote}
      <div class="mm-inline-bar">
        <span class="mm-inline-label">💡 New Concept Node:</span>
        <select bind:value={newNoteParent} class="mm-inline-select">
          <option value="root">Root: {doc.title}</option>
          {#each doc.sections as sec}
            <option value={sec.id}>Branch: {sec.title}</option>
          {/each}
        </select>
        <input
          type="text"
          bind:value={newNoteLabel}
          placeholder="Concept label..."
          class="mm-inline-input"
          onkeydown={(e) => e.key === 'Enter' && submitNewNote()}
        />
        <input
          type="text"
          bind:value={newNoteDetail}
          placeholder="Optional detail note..."
          class="mm-inline-input"
          onkeydown={(e) => e.key === 'Enter' && submitNewNote()}
        />
        <button type="button" class="mm-inline-submit" onclick={submitNewNote}>Add Node</button>
        <button type="button" class="mm-inline-cancel" onclick={() => (isAddingNote = false)}>✕</button>
      </div>
    {/if}

    <!-- Main Body: Interactive SVG Canvas + Change History Timeline Drawer -->
    <div class="mm-workspace">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="mm-canvas-wrap"
        class:panning={isPanning}
        bind:this={canvasEl}
        onwheel={handleWheel}
        onpointerdown={handlePointerDown}
        onpointermove={handlePointerMove}
        onpointerup={handlePointerUp}
        onpointerleave={handlePointerUp}
      >
        <svg class="mm-svg" bind:this={svgEl}>
          <defs>
            <pattern id="dokai-mm-grid" width="28" height="28" patternUnits="userSpaceOnUse">
              <circle cx="1.5" cy="1.5" r="1" fill="var(--border-color)" opacity="0.65" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#dokai-mm-grid)" />

          <g class="mm-transform-root" transform="translate({panX}, {panY}) scale({scale})">
            <!-- Curved Mind Map Branches -->
            {#each graph.edges as edge (edge.id)}
              {@const fromNode = nodeById.get(edge.from)}
              {@const toNode = nodeById.get(edge.to)}
              {#if fromNode && toNode}
                <path
                  d={buildCurvePath(fromNode, toNode)}
                  fill="none"
                  stroke={edge.color}
                  stroke-width={edge.highlighted ? 2.8 : fromNode.kind === 'root' ? 2.2 : 1.5}
                  stroke-dasharray={edge.dashed ? '5 4' : undefined}
                  opacity={onlyRecentHighlight && !toNode.isRecent ? 0.16 : edge.highlighted ? 0.95 : 0.55}
                />
              {/if}
            {/each}

            <!-- Interactive Mind Map Nodes -->
            {#each graph.nodes as node (node.id)}
              {@const matched = isNodeMatched(node)}
              {@const dimmed = (!matched && Boolean(searchLower)) || (onlyRecentHighlight && !node.isRecent && node.kind !== 'root')}
              {@const isSelected = selectedNodeId === node.id}
              {@const isActiveSec = node.kind === 'section' && node.sectionId === activeSectionId}

              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <g
                class="mm-node-group kind-{node.kind}"
                class:selected={isSelected}
                class:dimmed={dimmed}
                transform="translate({node.x - node.width / 2}, {node.y - node.height / 2})"
                onclick={(e) => {
                  e.stopPropagation();
                  selectedNodeId = node.id;
                }}
                ondblclick={(e) => {
                  e.stopPropagation();
                  if (node.sectionId) onSelectSection(node.sectionId, true);
                }}
                role="button"
                tabindex="0"
              >
                <!-- Pulsing halo for recently modified / newly grown nodes -->
                {#if node.isRecent && node.kind !== 'root'}
                  <rect
                    x="-4"
                    y="-4"
                    width={node.width + 8}
                    height={node.height + 8}
                    rx={node.kind === 'section' ? 14 : 10}
                    fill="none"
                    stroke={node.color}
                    stroke-width="2"
                    opacity="0.45"
                    class="mm-recent-halo"
                  />
                {/if}

                <!-- Main Node Pill -->
                <rect
                  x="0"
                  y="0"
                  width={node.width}
                  height={node.height}
                  rx={node.kind === 'root' ? 16 : node.kind === 'section' ? 11 : 8}
                  fill={node.kind === 'root' ? '#4f46e5' : 'var(--bg-surface)'}
                  stroke={isSelected || isActiveSec ? '#38bdf8' : node.color}
                  stroke-width={isSelected || isActiveSec ? 2.4 : node.kind === 'root' ? 2.5 : 1.5}
                />

                <!-- Color Accent Stripe on Left for Branch Nodes -->
                {#if node.kind === 'section'}
                  <rect x="0" y="0" width="5" height={node.height} rx="2" fill={node.color} />
                {/if}

                <!-- Primary Label -->
                <text
                  x={node.kind === 'root' ? node.width / 2 : 14}
                  y={node.sublabel ? node.height / 2 - 4 : node.height / 2 + 4}
                  text-anchor={node.kind === 'root' ? 'middle' : 'start'}
                  fill={node.kind === 'root' ? '#ffffff' : 'var(--text-primary)'}
                  font-size={node.kind === 'root' ? 13.5 : node.kind === 'section' ? 12 : 11}
                  font-weight={node.kind === 'root' ? 800 : node.kind === 'section' ? 700 : 500}
                >
                  {node.kind === 'code' ? '⚡ ' : node.kind === 'note' ? '💡 ' : ''}{node.label}
                </text>

                <!-- Sublabel (Word Count / Timestamp / Lang) -->
                {#if node.sublabel}
                  <text
                    x={node.kind === 'root' ? node.width / 2 : 14}
                    y={node.height / 2 + 13}
                    text-anchor={node.kind === 'root' ? 'middle' : 'start'}
                    fill={node.kind === 'root' ? 'rgba(255,255,255,0.82)' : 'var(--text-secondary)'}
                    font-size="10"
                  >
                    {node.sublabel}{node.isRecent && node.updatedAt ? ` · ${formatExactTime(node.updatedAt)}` : ''}
                  </text>
                {/if}

                <!-- Freshness Dot -->
                {#if node.isRecent && node.kind !== 'root'}
                  <circle cx={node.width - 10} cy="10" r="4" fill="#10b981" />
                {/if}
              </g>
            {/each}
          </g>
        </svg>

        <!-- Floating Zoom Controls -->
        <div class="mm-zoom-bar">
          <button type="button" onclick={() => (scale = Math.min(2.2, Math.round((scale + 0.15) * 100) / 100))} title="Zoom In">+</button>
          <span class="mm-zoom-pct">{Math.round(scale * 100)}%</span>
          <button type="button" onclick={() => (scale = Math.max(0.28, Math.round((scale - 0.15) * 100) / 100))} title="Zoom Out">−</button>
          <button type="button" onclick={fitToView} title={t('mindmap.fitView', 'Fit View')}>⊡</button>
        </div>

        <!-- Floating Selected Node Inspector -->
        {#if selectedNode}
          <div class="mm-inspector-card">
            <div class="insp-header">
              <span class="insp-kind-pill" style="border-color: {selectedNode.color}; color: {selectedNode.color};">
                {selectedNode.kind.toUpperCase()}
              </span>
              <button type="button" class="insp-close" onclick={() => (selectedNodeId = null)}>✕</button>
            </div>
            <h4 class="insp-title">{selectedNode.label}</h4>
            {#if selectedNode.sublabel}
              <p class="insp-sub">{selectedNode.sublabel}</p>
            {/if}
            {#if selectedNode.updatedAt}
              <div class="insp-meta-row">
                <span>🕒 Last updated: <strong>{formatExactTime(selectedNode.updatedAt)}</strong> ({formatRelativeTime(selectedNode.updatedAt)})</span>
              </div>
            {/if}
            {#if selectedNode.recentSummary}
              <div class="insp-recent-box">
                <span class="insp-actor">{getActorBadge(selectedNode.recentActor)}</span>
                <p>{selectedNode.recentSummary}</p>
              </div>
            {/if}
            <div class="insp-actions">
              {#if selectedNode.sectionId}
                <button
                  type="button"
                  class="insp-btn primary"
                  onclick={() => selectedNode?.sectionId && onSelectSection(selectedNode.sectionId, true)}
                >
                  ✏️ {t('mindmap.jumpToEditor', 'Open in Editor')}
                </button>
                <button
                  type="button"
                  class="insp-btn agy"
                  onclick={() => selectedNode?.sectionId && onEnhanceSection(selectedNode.sectionId)}
                >
                  ✨ {t('mindmap.enhanceNode', 'Enhance')}
                </button>
              {/if}
              {#if selectedNode.kind === 'note'}
                <button
                  type="button"
                  class="insp-btn danger"
                  onclick={() => {
                    onDeleteMindMapNote(selectedNode.id.replace(/^note:/, ''));
                    selectedNodeId = null;
                  }}
                >
                  🗑️ Remove Note
                </button>
              {/if}
            </div>
          </div>
        {/if}
      </div>

      <!-- Right Timeline Drawer: Exact Timestamps, What Was Added, Who Changed It -->
      {#if showTimeline}
        <aside class="mm-timeline-drawer">
          <div class="tl-header">
            <div>
              <h3>🕒 {t('mindmap.timelineTitle', 'Change History & Growth')}</h3>
              <span class="tl-sub">Last update: {formatExactTime(doc.updatedAt)} ({formatRelativeTime(doc.updatedAt)})</span>
            </div>
          </div>

          <div class="tl-summary-grid">
            <div class="tl-kpi">
              <span class="kpi-val">{graph.stats.sectionCount}</span>
              <span class="kpi-lbl">Sections</span>
            </div>
            <div class="tl-kpi">
              <span class="kpi-val">{graph.stats.headingCount}</span>
              <span class="kpi-lbl">Headings</span>
            </div>
            <div class="tl-kpi">
              <span class="kpi-val">{graph.stats.codeBlockCount}</span>
              <span class="kpi-lbl">Code</span>
            </div>
            <div class="tl-kpi">
              <span class="kpi-val">{graph.stats.tableCount}</span>
              <span class="kpi-lbl">Tables</span>
            </div>
          </div>

          <div class="tl-feed">
            {#if changeHistory.length === 0}
              <div class="tl-empty">
                <p>{t('mindmap.noChangesYet', 'Edits, new sections, and AI/Antigravity updates will appear here with exact timestamps.')}</p>
              </div>
            {:else}
              {#each changeHistory as ev (ev.id)}
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <div
                  class="tl-event-card actor-{ev.actor}"
                  onclick={() => {
                    if (ev.sectionId) {
                      const target = nodeById.get(`sec:${ev.sectionId}`);
                      if (target) focusNode(target);
                    }
                  }}
                  role="button"
                  tabindex="0"
                >
                  <div class="tl-ev-top">
                    <span class="tl-ev-actor">{getChangeTypeIcon(ev.type)} {getActorBadge(ev.actor)}</span>
                    <span class="tl-ev-time" title={ev.timestamp}>
                      {formatExactTime(ev.timestamp)} · {formatRelativeTime(ev.timestamp)}
                    </span>
                  </div>

                  <p class="tl-ev-summary">{ev.summary}</p>

                  <div class="tl-ev-chips">
                    {#if ev.sectionTitle}
                      <span class="tl-chip sec">📄 {ev.sectionTitle}</span>
                    {/if}
                    {#if typeof ev.wordDelta === 'number' && ev.wordDelta !== 0}
                      <span class="tl-chip" class:pos={ev.wordDelta > 0} class:neg={ev.wordDelta < 0}>
                        {ev.wordDelta > 0 ? `+${ev.wordDelta}` : ev.wordDelta} words
                      </span>
                    {/if}
                    {#if ev.addedHeadings && ev.addedHeadings.length > 0}
                      {#each ev.addedHeadings.slice(0, 2) as h}
                        <span class="tl-chip heading">+ H: {h}</span>
                      {/each}
                    {/if}
                    {#if ev.addedCodeBlocks && ev.addedCodeBlocks.length > 0}
                      {#each ev.addedCodeBlocks.slice(0, 2) as lang}
                        <span class="tl-chip code">+ {lang.toUpperCase()}</span>
                      {/each}
                    {/if}
                  </div>

                  {#if ev.diffPreview}
                    <div class="tl-diff-preview">+ {ev.diffPreview}</div>
                  {/if}
                </div>
              {/each}
            {/if}
          </div>
        </aside>
      {/if}
    </div>
  </div>
{/if}

<style>
  .mindmap-shell {
    display: flex;
    flex-direction: column;
    flex: 1;
    height: 100%;
    min-height: 0;
    background: var(--bg-base);
    overflow: hidden;
  }

  .mm-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px 14px;
    background: var(--toolbar-bg);
    border-bottom: 1px solid var(--border-color);
    flex-shrink: 0;
  }

  .mm-toolbar-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .mm-badge-live {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .mm-live-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #10b981;
    box-shadow: 0 0 8px #10b981;
  }

  .mm-stat-pill {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 99px;
    background: var(--btn-bg);
    border: 1px solid var(--border-color);
    color: var(--text-secondary);
  }

  .mm-stat-pill.recent {
    background: rgba(16, 185, 129, 0.14);
    border-color: rgba(16, 185, 129, 0.35);
    color: #10b981;
  }

  .mm-toolbar-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .mm-search-input {
    width: 135px;
    padding: 4px 8px;
    border-radius: 5px;
    border: 1px solid var(--border-color);
    background: var(--input-bg);
    color: var(--text-primary);
    font-size: 11.5px;
    outline: none;
  }

  .mm-search-input:focus {
    border-color: var(--accent-color);
  }

  .mm-seg-group {
    display: inline-flex;
    background: var(--btn-bg);
    border: 1px solid var(--border-color);
    border-radius: 6px;
    padding: 2px;
  }

  .mm-seg-btn {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 4px;
    cursor: pointer;
  }

  .mm-seg-btn.active {
    background: var(--accent-color);
    color: #ffffff;
  }

  .mm-chip-btn,
  .mm-action-btn {
    padding: 4px 8px;
    border-radius: 5px;
    border: 1px solid var(--border-color);
    background: var(--btn-bg);
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.14s ease;
    white-space: nowrap;
  }

  .mm-chip-btn:hover,
  .mm-action-btn:hover {
    background: var(--btn-hover-bg);
    color: var(--text-primary);
  }

  .mm-chip-btn.active {
    background: var(--accent-subtle);
    border-color: var(--accent-color);
    color: var(--accent-color);
  }

  .mm-action-btn.accent {
    background: rgba(99, 102, 241, 0.14);
    border-color: rgba(99, 102, 241, 0.35);
    color: var(--accent-color);
  }

  .mm-action-btn.agy {
    background: linear-gradient(135deg, rgba(16, 185, 129, 0.16), rgba(56, 189, 248, 0.16));
    border-color: rgba(16, 185, 129, 0.4);
    color: #10b981;
  }

  .mm-divider {
    width: 1px;
    height: 16px;
    background: var(--border-color);
  }

  .mm-inline-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px 14px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-color);
  }

  .mm-inline-label {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-primary);
  }

  .mm-inline-input,
  .mm-inline-select {
    padding: 5px 9px;
    border-radius: 5px;
    border: 1px solid var(--border-color);
    background: var(--input-bg);
    color: var(--text-primary);
    font-size: 12px;
    outline: none;
  }

  .mm-inline-input {
    min-width: 180px;
  }

  .mm-inline-submit {
    padding: 5px 12px;
    border-radius: 5px;
    border: none;
    background: var(--accent-color);
    color: #ffffff;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }

  .mm-inline-cancel {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 13px;
  }

  .mm-workspace {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .mm-canvas-wrap {
    flex: 1;
    position: relative;
    overflow: hidden;
    cursor: grab;
    min-width: 0;
  }

  .mm-canvas-wrap.panning {
    cursor: grabbing;
  }

  .mm-svg {
    width: 100%;
    height: 100%;
    display: block;
    user-select: none;
  }

  .mm-node-group {
    cursor: pointer;
    transition: opacity 0.16s ease;
  }

  .mm-node-group.dimmed {
    opacity: 0.2;
  }

  .mm-recent-halo {
    animation: mmPulse 2.4s ease-in-out infinite;
  }

  @keyframes mmPulse {
    0%, 100% { opacity: 0.25; }
    50% { opacity: 0.72; }
  }

  .mm-zoom-bar {
    position: absolute;
    left: 14px;
    bottom: 14px;
    display: flex;
    align-items: center;
    gap: 4px;
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: 8px;
    padding: 4px 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }

  .mm-zoom-bar button {
    width: 26px;
    height: 24px;
    border-radius: 4px;
    border: none;
    background: var(--btn-bg);
    color: var(--text-primary);
    font-weight: 700;
    cursor: pointer;
  }

  .mm-zoom-bar button:hover {
    background: var(--accent-color);
    color: #fff;
  }

  .mm-zoom-pct {
    font-size: 11px;
    font-family: monospace;
    color: var(--text-secondary);
    min-width: 38px;
    text-align: center;
  }

  .mm-inspector-card {
    position: absolute;
    left: 14px;
    top: 14px;
    width: 280px;
    max-width: calc(100% - 28px);
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: 10px;
    padding: 12px 14px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 20;
  }

  .insp-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .insp-kind-pill {
    font-size: 10px;
    font-weight: 800;
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid;
  }

  .insp-close {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }

  .insp-title {
    margin: 0;
    font-size: 13.5px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .insp-sub {
    margin: 0;
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  .insp-meta-row {
    font-size: 11px;
    color: var(--text-secondary);
  }

  .insp-recent-box {
    background: var(--bg-base);
    border: 1px solid var(--border-color);
    border-radius: 6px;
    padding: 8px;
    font-size: 11px;
  }

  .insp-recent-box p {
    margin: 4px 0 0 0;
    color: var(--text-primary);
    line-height: 1.4;
  }

  .insp-actor {
    font-weight: 700;
    color: #10b981;
  }

  .insp-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 2px;
  }

  .insp-btn {
    padding: 5px 9px;
    border-radius: 5px;
    border: 1px solid var(--border-color);
    background: var(--btn-bg);
    color: var(--text-primary);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .insp-btn.primary {
    background: var(--accent-color);
    border-color: var(--accent-color);
    color: #fff;
  }

  .insp-btn.agy {
    background: rgba(16, 185, 129, 0.14);
    border-color: rgba(16, 185, 129, 0.35);
    color: #10b981;
  }

  .insp-btn.danger {
    background: rgba(239, 68, 68, 0.12);
    border-color: rgba(239, 68, 68, 0.35);
    color: #ef4444;
  }

  /* Timeline Drawer */
  .mm-timeline-drawer {
    width: 310px;
    max-width: 38%;
    border-left: 1px solid var(--border-color);
    background: var(--sidebar-bg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex-shrink: 0;
  }

  .tl-header {
    padding: 12px 14px;
    border-bottom: 1px solid var(--border-color);
  }

  .tl-header h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .tl-sub {
    font-size: 11px;
    color: var(--text-secondary);
  }

  .tl-summary-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border-color);
  }

  .tl-kpi {
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-radius: 6px;
    padding: 6px 4px;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .kpi-val {
    font-size: 14px;
    font-weight: 800;
    color: var(--accent-color);
  }

  .kpi-lbl {
    font-size: 10px;
    color: var(--text-secondary);
  }

  .tl-feed {
    flex: 1;
    overflow-y: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .tl-empty {
    padding: 24px 10px;
    text-align: center;
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.5;
  }

  .tl-event-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-color);
    border-left: 3px solid var(--accent-color);
    border-radius: 7px;
    padding: 9px 10px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 5px;
    transition: border-color 0.14s ease, background 0.14s ease;
  }

  .tl-event-card:hover {
    background: var(--bg-hover);
  }

  .tl-event-card.actor-antigravity {
    border-left-color: #10b981;
  }

  .tl-event-card.actor-ai {
    border-left-color: #a855f7;
  }

  .tl-ev-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 10.5px;
  }

  .tl-ev-actor {
    font-weight: 700;
    color: var(--text-primary);
  }

  .tl-ev-time {
    color: var(--text-secondary);
    font-family: monospace;
    font-size: 10px;
  }

  .tl-ev-summary {
    margin: 0;
    font-size: 11.5px;
    color: var(--text-primary);
    line-height: 1.4;
  }

  .tl-ev-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .tl-chip {
    font-size: 10px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--btn-bg);
    color: var(--text-secondary);
  }

  .tl-chip.pos {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
  }

  .tl-chip.neg {
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
  }

  .tl-chip.heading {
    background: rgba(99, 102, 241, 0.14);
    color: var(--accent-color);
  }

  .tl-chip.code {
    background: rgba(56, 189, 248, 0.14);
    color: #38bdf8;
  }

  .tl-diff-preview {
    font-family: monospace;
    font-size: 10.5px;
    color: #10b981;
    background: rgba(16, 185, 129, 0.06);
    border-radius: 4px;
    padding: 4px 6px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
