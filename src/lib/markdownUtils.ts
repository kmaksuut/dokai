export interface MarkdownHeading {
  level: number;
  text: string;
  slug: string;
  line: number;
}

export interface MarkdownCodeBlock {
  language: string;
  lineCount: number;
  preview: string;
  line: number;
}

export interface MarkdownCallout {
  type: 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';
  preview: string;
  line: number;
}

export interface MarkdownStructure {
  headings: MarkdownHeading[];
  codeBlocks: MarkdownCodeBlock[];
  callouts: MarkdownCallout[];
  tableCount: number;
  wordCount: number;
}

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Unicode-safe heading slugifier (normalizes accents & Turkish dotted/dotless i).
 */
export function slugifyHeading(text: string): string {
  return (
    (text || '')
      .toLowerCase()
      .replace(/ı/g, 'i')
      .replace(/İ/gi, 'i')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-') || 'section'
  );
}

/**
 * Deduplicates heading slugs sequentially so identical headings never collide in DOM `id`s.
 */
export function createSlugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base = slugifyHeading(text);
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
}

/**
 * Fence-aware Markdown parser that extracts headings, code blocks, callouts, tables, and prose word count.
 * Ignores `# comments` inside fenced code blocks (e.g. Python, Bash, PowerShell) so TOC & Mind Maps stay accurate.
 */
export function extractMarkdownStructure(markdown: string): MarkdownStructure {
  const lines = (markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const headings: MarkdownHeading[] = [];
  const codeBlocks: MarkdownCodeBlock[] = [];
  const callouts: MarkdownCallout[] = [];
  const nextSlug = createSlugger();

  let fenceMarker: string | null = null;
  let currentCodeLang = 'text';
  let currentCodeStart = 0;
  let currentCodeLines: string[] = [];
  let inTable = false;
  let tableCount = 0;
  let wordCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(FENCE_RE);

    if (fenceMatch) {
      const marker = fenceMatch[1];
      const info = (fenceMatch[2] || '').trim();
      if (fenceMarker === null) {
        fenceMarker = marker[0].repeat(marker.length);
        currentCodeLang = info.split(/\s+/)[0]?.toLowerCase() || 'text';
        currentCodeStart = i + 1;
        currentCodeLines = [];
        continue;
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length && !info) {
        codeBlocks.push({
          language: currentCodeLang,
          lineCount: currentCodeLines.length,
          preview: currentCodeLines.find((l) => l.trim().length > 0)?.trim().slice(0, 80) || '',
          line: currentCodeStart
        });
        fenceMarker = null;
        currentCodeLines = [];
        continue;
      }
    }

    if (fenceMarker !== null) {
      currentCodeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (trimmed) {
      wordCount += trimmed.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cleanText = headingMatch[2].trim().replace(/[*_`~]/g, '');
      headings.push({
        level,
        text: cleanText,
        slug: nextSlug(cleanText),
        line: i + 1
      });
    }

    const calloutMatch = trimmed.match(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
    if (calloutMatch) {
      const nextLine = (lines[i + 1] || '').replace(/^\s*>\s*/, '').trim();
      callouts.push({
        type: calloutMatch[1].toUpperCase() as MarkdownCallout['type'],
        preview: (calloutMatch[2] || nextLine || calloutMatch[1]).slice(0, 90),
        line: i + 1
      });
    }

    const isTableLine = /^\|.*\|\s*$/.test(trimmed);
    if (isTableLine && !inTable) {
      inTable = true;
      tableCount++;
    } else if (!isTableLine) {
      inTable = false;
    }
  }

  return {
    headings,
    codeBlocks,
    callouts,
    tableCount,
    wordCount
  };
}

export interface SectionDiffSummary {
  wordDelta: number;
  addedHeadings: string[];
  addedCodeBlocks: string[];
  diffPreview?: string;
}

/**
 * Computes semantic diff between two Markdown snapshots of a section for the Living Mind Map timeline.
 */
export function computeSectionDiff(previousContent: string, nextContent: string): SectionDiffSummary {
  const prev = extractMarkdownStructure(previousContent || '');
  const next = extractMarkdownStructure(nextContent || '');

  const wordDelta = next.wordCount - prev.wordCount;
  const prevHeadingSet = new Set(prev.headings.map((h) => h.text.toLowerCase()));
  const addedHeadings = next.headings
    .filter((h) => !prevHeadingSet.has(h.text.toLowerCase()))
    .map((h) => h.text)
    .slice(0, 6);

  const prevLangCounts = new Map<string, number>();
  for (const cb of prev.codeBlocks) {
    prevLangCounts.set(cb.language, (prevLangCounts.get(cb.language) || 0) + 1);
  }
  const addedCodeBlocks: string[] = [];
  for (const cb of next.codeBlocks) {
    const remaining = prevLangCounts.get(cb.language) || 0;
    if (remaining > 0) {
      prevLangCounts.set(cb.language, remaining - 1);
    } else {
      addedCodeBlocks.push(cb.language);
    }
  }

  const prevLines = new Set(
    (previousContent || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
  );
  const addedLines = (nextContent || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !prevLines.has(l))
    .slice(0, 2);

  return {
    wordDelta,
    addedHeadings,
    addedCodeBlocks: addedCodeBlocks.slice(0, 6),
    diffPreview: addedLines.length > 0 ? addedLines.join(' · ').slice(0, 180) : undefined
  };
}
