import type {
  ChangeActor,
  DocChangeEvent,
  DocChangeType,
  DocSection,
  Documentation,
  MindMapCustomNode
} from '../types';
import {
  computeSectionDiff,
  extractMarkdownStructure,
  type MarkdownCallout,
  type MarkdownCodeBlock,
  type MarkdownHeading
} from '../markdownUtils';

export type MindMapLayoutMode = 'radial' | 'tree';
export type MindMapNodeKind = 'root' | 'section' | 'heading' | 'code' | 'callout' | 'note';

export interface MindMapNode {
  id: string;
  kind: MindMapNodeKind;
  label: string;
  sublabel?: string;
  subtitle?: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  sectionId?: string;
  headingSlug?: string;
  parentId?: string;
  side?: 'left' | 'right' | 'center';
  depth: number;
  wordCount?: number;
  codeCount?: number;
  tableCount?: number;
  language?: string;
  calloutType?: string;
  updatedAt?: string;
  isRecent: boolean;
  isAntigravity: boolean;
  recentSummary?: string;
  recentActor?: ChangeActor;
  recentChange?: DocChangeEvent;
  childrenIds: string[];
}

export interface MindMapEdge {
  id: string;
  from: string;
  to: string;
  kind: MindMapNodeKind;
  color: string;
  highlighted: boolean;
  dashed: boolean;
  isRecent: boolean;
}

export interface MindMapGraph {
  docId: string;
  title: string;
  rootId: string;
  layout: MindMapLayoutMode;
  nodes: MindMapNode[];
  edges: MindMapEdge[];
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
  stats: {
    sectionCount: number;
    headingCount: number;
    codeBlockCount: number;
    calloutCount: number;
    noteCount: number;
    tableCount: number;
    totalWords: number;
    totalNodes: number;
    recentChangeCount: number;
    lastUpdatedAt: string;
  };
  changeHistory: DocChangeEvent[];
}

const RECENT_THRESHOLD_MS = 30 * 60 * 1000; // 30 minutes
const SECTION_PALETTE = [
  '#6366f1',
  '#06b6d4',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#3b82f6',
  '#14b8a6'
];

export function isTimestampRecent(iso?: string, windowMs = RECENT_THRESHOLD_MS): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts <= windowMs;
}

export function formatExactTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const formatExactClockTime = formatExactTime;

export function formatDateAndClock(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} • ${formatExactTime(iso)}`;
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function truncateLabel(text: string, maxLen: number): string {
  const clean = (text || '').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function estimateNodeWidth(label: string, sublabel: string | undefined, kind: MindMapNodeKind): number {
  const base = kind === 'root' ? 230 : kind === 'section' ? 200 : 165;
  const maxWidth = kind === 'root' ? 300 : kind === 'section' ? 260 : 230;
  const labelW = label.length * (kind === 'root' ? 7.6 : 6.7) + 34;
  const subW = (sublabel?.length || 0) * 5.7 + 30;
  return Math.max(base, Math.min(maxWidth, Math.round(Math.max(labelW, subW))));
}

export interface BuildMindMapOptions {
  layout?: MindMapLayoutMode;
  showHeadings?: boolean;
  showCodeNodes?: boolean;
  showCallouts?: boolean;
  includeCode?: boolean;
  includeCallouts?: boolean;
  recentWindowMs?: number;
}

/**
 * Builds a complete, positioned, living Mind Map graph for a single DokAI document.
 * Automatically grows as sections, headings, code blocks, callouts, and custom concept notes are added,
 * and computes exact layout coordinates (`radial` or `tree`) + bounding box for SVG rendering.
 */
export function buildMindMapGraph(
  doc: Documentation,
  options: BuildMindMapOptions = {}
): MindMapGraph {
  const layout: MindMapLayoutMode = options.layout || 'radial';
  const showHeadings = options.showHeadings ?? true;
  const showCodeNodes = options.showCodeNodes ?? options.includeCode ?? true;
  const showCallouts = options.showCallouts ?? options.includeCallouts ?? true;
  const recentWindowMs = options.recentWindowMs ?? RECENT_THRESHOLD_MS;

  const history = doc.changeHistory || [];
  const customNotes: MindMapCustomNode[] = doc.mindMapNotes || [];
  const rootId = `root:${doc.id}`;
  const nodes: MindMapNode[] = [];
  const edges: MindMapEdge[] = [];

  let totalWords = 0;
  let headingCount = 0;
  let codeBlockCount = 0;
  let calloutCount = 0;
  let tableCount = 0;

  const latestChangeBySection = new Map<string, DocChangeEvent>();
  for (const ev of history) {
    if (ev.sectionId && !latestChangeBySection.has(ev.sectionId)) {
      latestChangeBySection.set(ev.sectionId, ev);
    }
  }

  interface BranchBundle {
    secNode: MindMapNode;
    children: MindMapNode[];
    side: 'left' | 'right';
    color: string;
  }

  const bundles: BranchBundle[] = [];
  const rootChildrenIds: string[] = [];

  doc.sections.forEach((sec, idx) => {
    const struct = extractMarkdownStructure(sec.content || '');
    totalWords += struct.wordCount;
    codeBlockCount += struct.codeBlocks.length;
    calloutCount += struct.callouts.length;
    tableCount += struct.tableCount;

    const branchColor = SECTION_PALETTE[idx % SECTION_PALETTE.length];
    const secChange = latestChangeBySection.get(sec.id);
    const secUpdated = sec.updatedAt || secChange?.timestamp || doc.updatedAt;
    const secIsRecent = isTimestampRecent(secUpdated, recentWindowMs);
    const secIsAgy = secChange?.actor === 'antigravity';
    const side: 'left' | 'right' = layout === 'tree' ? 'right' : idx % 2 === 0 ? 'right' : 'left';
    const secNodeId = `sec:${sec.id}`;
    rootChildrenIds.push(secNodeId);

    const secChildren: MindMapNode[] = [];

    // Filter out primary H1/H2 that repeats section title
    const subHeadings: MarkdownHeading[] = struct.headings.filter((h, hIdx) => {
      if (hIdx === 0 && h.level <= 2) {
        const a = h.text.toLowerCase().replace(/^\d+\.\s*/, '').trim();
        const b = sec.title.toLowerCase().replace(/^\d+\.\s*/, '').trim();
        if (a === b) return false;
      }
      return h.level <= 4;
    });
    headingCount += subHeadings.length;

    if (showHeadings) {
      subHeadings.slice(0, 8).forEach((h, hIdx) => {
        const hNodeId = `hdg:${sec.id}:${hIdx}`;
        const wasJustAdded = Boolean(
          secChange?.addedHeadings?.some((ah) => ah.toLowerCase() === h.text.toLowerCase())
        );
        const label = truncateLabel(h.text, 30);
        const sublabel = `H${h.level} · line ${h.line}`;
        secChildren.push({
          id: hNodeId,
          kind: 'heading',
          label,
          sublabel,
          subtitle: sublabel,
          color: branchColor,
          x: 0,
          y: 0,
          width: estimateNodeWidth(label, sublabel, 'heading'),
          height: 44,
          sectionId: sec.id,
          headingSlug: h.slug,
          parentId: secNodeId,
          side,
          depth: 2,
          updatedAt: wasJustAdded ? secChange?.timestamp : undefined,
          isRecent: wasJustAdded && secIsRecent,
          isAntigravity: wasJustAdded && secIsAgy,
          recentSummary: wasJustAdded ? `New heading added in "${sec.title}"` : undefined,
          recentActor: wasJustAdded ? secChange?.actor : undefined,
          childrenIds: []
        });
      });
    }

    if (showCodeNodes) {
      struct.codeBlocks.slice(0, 5).forEach((cb: MarkdownCodeBlock, cIdx: number) => {
        const cNodeId = `code:${sec.id}:${cIdx}`;
        const codeWasAdded = Boolean(
          secChange?.addedCodeBlocks && secChange.addedCodeBlocks.length > 0 && secIsRecent
        );
        const label = `${cb.language.toUpperCase()} (${cb.lineCount}L)`;
        const sublabel = truncateLabel(cb.preview || `Line ${cb.line}`, 28);
        secChildren.push({
          id: cNodeId,
          kind: 'code',
          label,
          sublabel,
          subtitle: sublabel,
          color: '#06b6d4',
          x: 0,
          y: 0,
          width: estimateNodeWidth(label, sublabel, 'code'),
          height: 44,
          sectionId: sec.id,
          parentId: secNodeId,
          side,
          depth: 2,
          language: cb.language,
          updatedAt: codeWasAdded ? secChange?.timestamp : undefined,
          isRecent: codeWasAdded,
          isAntigravity: codeWasAdded && secIsAgy,
          recentSummary: codeWasAdded ? `Added ${cb.language} code snippet` : undefined,
          recentActor: codeWasAdded ? secChange?.actor : undefined,
          childrenIds: []
        });
      });
    }

    if (showCallouts) {
      struct.callouts.slice(0, 3).forEach((co: MarkdownCallout, coIdx: number) => {
        const coNodeId = `callout:${sec.id}:${coIdx}`;
        const label = `[!${co.type}]`;
        const sublabel = truncateLabel(co.preview, 28);
        const coColor =
          co.type === 'CAUTION' || co.type === 'WARNING'
            ? '#f59e0b'
            : co.type === 'TIP'
              ? '#10b981'
              : '#3b82f6';
        secChildren.push({
          id: coNodeId,
          kind: 'callout',
          label,
          sublabel,
          subtitle: sublabel,
          color: coColor,
          x: 0,
          y: 0,
          width: estimateNodeWidth(label, sublabel, 'callout'),
          height: 44,
          sectionId: sec.id,
          parentId: secNodeId,
          side,
          depth: 2,
          calloutType: co.type,
          isRecent: false,
          isAntigravity: false,
          childrenIds: []
        });
      });
    }

    // Attach custom concept notes linked to this section
    customNotes
      .filter((n) => n.parentId === sec.id)
      .forEach((n) => {
        const nId = `note:${n.id}`;
        const label = truncateLabel(n.label, 28);
        const sublabel = truncateLabel(n.note || 'Custom concept', 28);
        const noteRecent = isTimestampRecent(n.createdAt, recentWindowMs);
        secChildren.push({
          id: nId,
          kind: 'note',
          label,
          sublabel,
          subtitle: sublabel,
          color: n.color || '#a855f7',
          x: 0,
          y: 0,
          width: estimateNodeWidth(label, sublabel, 'note'),
          height: 44,
          sectionId: sec.id,
          parentId: secNodeId,
          side,
          depth: 2,
          updatedAt: n.createdAt,
          isRecent: noteRecent,
          isAntigravity: n.actor === 'antigravity',
          recentSummary: n.note || `Added concept "${n.label}"`,
          recentActor: n.actor,
          childrenIds: []
        });
      });

    const secLabel = truncateLabel(sec.title, 30);
    const secSub = `${struct.wordCount}w${struct.codeBlocks.length ? ` · ${struct.codeBlocks.length} code` : ''}`;
    const secNode: MindMapNode = {
      id: secNodeId,
      kind: 'section',
      label: secLabel,
      sublabel: secSub,
      subtitle: secSub,
      color: branchColor,
      x: 0,
      y: 0,
      width: estimateNodeWidth(secLabel, secSub, 'section'),
      height: 52,
      sectionId: sec.id,
      parentId: rootId,
      side,
      depth: 1,
      wordCount: struct.wordCount,
      codeCount: struct.codeBlocks.length,
      tableCount: struct.tableCount,
      updatedAt: secUpdated,
      isRecent: secIsRecent,
      isAntigravity: secIsAgy,
      recentSummary: secChange?.summary,
      recentActor: secChange?.actor,
      recentChange: secChange,
      childrenIds: secChildren.map((c) => c.id)
    };

    bundles.push({ secNode, children: secChildren, side, color: branchColor });
  });

  // Root-attached custom concept notes
  const rootNotes = customNotes.filter((n) => !n.parentId || n.parentId === 'root' || n.parentId === rootId);
  rootNotes.forEach((n, idx) => {
    const nId = `note:${n.id}`;
    const side: 'left' | 'right' = layout === 'tree' ? 'right' : idx % 2 === 0 ? 'left' : 'right';
    const label = truncateLabel(n.label, 28);
    const sublabel = truncateLabel(n.note || 'Root concept note', 28);
    const noteRecent = isTimestampRecent(n.createdAt, recentWindowMs);
    rootChildrenIds.push(nId);
    bundles.push({
      secNode: {
        id: nId,
        kind: 'note',
        label,
        sublabel,
        subtitle: sublabel,
        color: n.color || '#a855f7',
        x: 0,
        y: 0,
        width: estimateNodeWidth(label, sublabel, 'note'),
        height: 48,
        parentId: rootId,
        side,
        depth: 1,
        updatedAt: n.createdAt,
        isRecent: noteRecent,
        isAntigravity: n.actor === 'antigravity',
        recentSummary: n.note || `Added concept "${n.label}"`,
        recentActor: n.actor,
        childrenIds: []
      },
      children: [],
      side,
      color: n.color || '#a855f7'
    });
  });

  const rootLabel = truncateLabel(doc.title, 34);
  const rootSub = `${doc.category || 'Docs'} · v${doc.version || '1.0.0'} · ${totalWords}w`;
  const rootNode: MindMapNode = {
    id: rootId,
    kind: 'root',
    label: rootLabel,
    sublabel: rootSub,
    subtitle: rootSub,
    color: '#6366f1',
    x: 0,
    y: 0,
    width: estimateNodeWidth(rootLabel, rootSub, 'root'),
    height: 62,
    side: 'center',
    depth: 0,
    wordCount: totalWords,
    codeCount: codeBlockCount,
    tableCount,
    updatedAt: doc.updatedAt,
    isRecent: isTimestampRecent(doc.updatedAt, recentWindowMs),
    isAntigravity: history[0]?.actor === 'antigravity',
    recentSummary: history[0]?.summary,
    recentActor: history[0]?.actor,
    recentChange: history[0],
    childrenIds: rootChildrenIds
  };

  nodes.push(rootNode);

  // Layout engine: compute non-overlapping X/Y coordinates for each side
  const CHILD_GAP_Y = 58;
  const BRANCH_GAP_Y = 36;
  const SEC_OFFSET_X = 310;
  const CHILD_OFFSET_X = 290;

  function layoutSide(sideBundles: BranchBundle[], dir: 1 | -1) {
    if (sideBundles.length === 0) return;

    const heights = sideBundles.map((b) =>
      Math.max(b.secNode.height + 16, b.children.length * CHILD_GAP_Y)
    );
    const totalHeight =
      heights.reduce((sum, h) => sum + h, 0) + Math.max(0, sideBundles.length - 1) * BRANCH_GAP_Y;

    let cursorY = -totalHeight / 2;

    sideBundles.forEach((b, i) => {
      const slotH = heights[i];
      const secY = cursorY + slotH / 2;
      const secX = dir * SEC_OFFSET_X;

      b.secNode.x = secX;
      b.secNode.y = secY;
      nodes.push(b.secNode);

      edges.push({
        id: `e:${rootId}->${b.secNode.id}`,
        from: rootId,
        to: b.secNode.id,
        kind: b.secNode.kind,
        color: b.color,
        highlighted: b.secNode.isRecent,
        dashed: b.secNode.kind === 'note',
        isRecent: b.secNode.isRecent
      });

      if (b.children.length > 0) {
        const childSpan = (b.children.length - 1) * CHILD_GAP_Y;
        const childStartY = secY - childSpan / 2;
        b.children.forEach((child, cIdx) => {
          child.x = secX + dir * CHILD_OFFSET_X;
          child.y = childStartY + cIdx * CHILD_GAP_Y;
          nodes.push(child);
          edges.push({
            id: `e:${b.secNode.id}->${child.id}`,
            from: b.secNode.id,
            to: child.id,
            kind: child.kind,
            color: child.color,
            highlighted: child.isRecent,
            dashed: child.kind === 'note' || child.kind === 'callout',
            isRecent: child.isRecent
          });
        });
      }

      cursorY += slotH + BRANCH_GAP_Y;
    });
  }

  if (layout === 'tree') {
    rootNode.x = 0;
    rootNode.y = 0;
    layoutSide(bundles, 1);
  } else {
    const rightBundles = bundles.filter((b) => b.side === 'right');
    const leftBundles = bundles.filter((b) => b.side === 'left');
    layoutSide(rightBundles, 1);
    layoutSide(leftBundles, -1);
  }

  // Compute graph bounds with comfortable padding
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.width / 2);
    maxX = Math.max(maxX, n.x + n.width / 2);
    minY = Math.min(minY, n.y - n.height / 2);
    maxY = Math.max(maxY, n.y + n.height / 2);
  }
  const PAD = 60;
  if (!Number.isFinite(minX)) {
    minX = -200;
    maxX = 200;
    minY = -120;
    maxY = 120;
  }
  const bounds = {
    minX: minX - PAD,
    minY: minY - PAD,
    maxX: maxX + PAD,
    maxY: maxY + PAD,
    width: Math.max(360, maxX - minX + PAD * 2),
    height: Math.max(240, maxY - minY + PAD * 2)
  };

  return {
    docId: doc.id,
    title: doc.title,
    rootId,
    layout,
    nodes,
    edges,
    bounds,
    stats: {
      sectionCount: doc.sections.length,
      headingCount,
      codeBlockCount,
      calloutCount,
      noteCount: customNotes.length,
      tableCount,
      totalWords,
      totalNodes: nodes.length,
      recentChangeCount: history.filter((h) => isTimestampRecent(h.timestamp, recentWindowMs)).length,
      lastUpdatedAt: doc.updatedAt
    },
    changeHistory: history
  };
}

export const buildDocumentMindMap = buildMindMapGraph;

/**
 * Computes a semantic, timestamped change event by diffing old vs new section content.
 */
export function buildSectionChangeEvent(params: {
  type: DocChangeType;
  actor: ChangeActor;
  section: DocSection;
  previousContent?: string;
  customSummary?: string;
}): DocChangeEvent {
  const { type, actor, section, previousContent = '', customSummary } = params;
  const diff = computeSectionDiff(previousContent, section.content || '');

  const parts: string[] = [];
  if (customSummary) {
    parts.push(customSummary);
  } else {
    if (diff.wordDelta > 0) parts.push(`+${diff.wordDelta} words`);
    else if (diff.wordDelta < 0) parts.push(`${diff.wordDelta} words`);
    if (diff.addedHeadings.length > 0) parts.push(`+${diff.addedHeadings.length} heading(s)`);
    if (diff.addedCodeBlocks.length > 0) parts.push(`+${diff.addedCodeBlocks.length} code block(s)`);
    if (parts.length === 0) parts.push(`Edited "${section.title}"`);
  }

  return {
    id: `chg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    type,
    actor,
    sectionId: section.id,
    sectionTitle: section.title,
    summary: parts.join(' · '),
    wordDelta: diff.wordDelta,
    addedHeadings: diff.addedHeadings.length > 0 ? diff.addedHeadings : undefined,
    addedCodeBlocks: diff.addedCodeBlocks.length > 0 ? diff.addedCodeBlocks : undefined,
    diffPreview: diff.diffPreview
  };
}

export function appendChangeEvent(
  history: DocChangeEvent[] | undefined,
  event: DocChangeEvent
): DocChangeEvent[] {
  return [event, ...(history || [])].slice(0, 120);
}

/**
 * Generates an AI-optimized Markdown context bundle (Mind Map tree + Recent Changes + full sections)
 * suitable for Antigravity or any LLM coding agent (`llms.txt` style).
 */
export function exportDocumentAiBundleMarkdown(doc: Documentation): string {
  const graph = buildMindMapGraph(doc, { showHeadings: true, showCodeNodes: true, showCallouts: true });
  const lines: string[] = [
    `# DokAI AI Context Bundle: ${doc.title}`,
    `- Document ID: \`${doc.id}\``,
    `- Category: ${doc.category || 'General'} | Version: v${doc.version || '1.0.0'} | Author: ${doc.author || 'DokAI'}`,
    `- Last Updated: ${doc.updatedAt} (${formatDateAndClock(doc.updatedAt)})`,
    `- Tags: ${(doc.tags || []).join(', ') || 'none'}`,
    `- Metrics: ${graph.stats.sectionCount} sections, ${graph.stats.headingCount} subheadings, ${graph.stats.codeBlockCount} code blocks, ${graph.stats.totalWords} words`,
    '',
    '## Document Topology (Living Mind Map)'
  ];

  for (const sec of doc.sections) {
    const struct = extractMarkdownStructure(sec.content || '');
    const langs = struct.codeBlocks.map((c) => c.language).join(', ');
    lines.push(
      `- **[${sec.title}]** (\`id: ${sec.id}\`, ${struct.wordCount} words${langs ? `, code: ${langs}` : ''}${sec.updatedAt ? `, edited: ${formatDateAndClock(sec.updatedAt)}` : ''})`
    );
    for (const h of struct.headings.slice(0, 12)) {
      if (h.level > 1) {
        lines.push(`  ${'  '.repeat(Math.max(0, h.level - 2))}- ${h.text}`);
      }
    }
  }

  if ((doc.mindMapNotes || []).length > 0) {
    lines.push('', '## Custom Mind Map Concept Notes');
    for (const n of doc.mindMapNotes || []) {
      lines.push(`- **${n.label}** (parent: \`${n.parentId}\`, added ${formatDateAndClock(n.createdAt)}): ${n.note || ''}`);
    }
  }

  if (graph.changeHistory.length > 0) {
    lines.push('', '## Recent Changes Timeline');
    for (const ch of graph.changeHistory.slice(0, 20)) {
      const delta =
        typeof ch.wordDelta === 'number' && ch.wordDelta !== 0
          ? ` (${ch.wordDelta > 0 ? '+' : ''}${ch.wordDelta}w)`
          : '';
      lines.push(
        `- \`${ch.timestamp}\` [${ch.actor.toUpperCase()}] **${ch.type}**${ch.sectionTitle ? ` (${ch.sectionTitle})` : ''}: ${ch.summary}${delta}`
      );
    }
  }

  lines.push('', '---', '', '## Full Document Content');
  for (const sec of doc.sections) {
    lines.push('', `<!-- section id="${sec.id}" title="${sec.title}" -->`, sec.content || '');
  }

  return lines.join('\n');
}

export const exportMindMapAsAiContext = exportDocumentAiBundleMarkdown;

/**
 * Generates a structured, compact JSON Mind Map + Recent Changes graph ready for AI/Antigravity agents.
 */
export function exportMindMapForAi(doc: Documentation): string {
  const graph = buildMindMapGraph(doc, { showHeadings: true, showCodeNodes: true, showCallouts: true });
  return JSON.stringify(
    {
      schema: 'dokai.mindmap.v1',
      docId: doc.id,
      title: doc.title,
      version: doc.version,
      category: doc.category,
      updatedAt: doc.updatedAt,
      stats: graph.stats,
      nodes: graph.nodes.map((n) => ({
        id: n.id,
        kind: n.kind,
        label: n.label,
        sublabel: n.sublabel,
        parentId: n.parentId,
        sectionId: n.sectionId,
        language: n.language,
        updatedAt: n.updatedAt,
        isRecent: n.isRecent,
        recentActor: n.recentActor,
        recentSummary: n.recentSummary
      })),
      recentChanges: graph.changeHistory.slice(0, 25)
    },
    null,
    2
  );
}

export const exportMindMapAsJson = exportMindMapForAi;
