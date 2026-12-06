export type ChangeActor = 'user' | 'ai' | 'antigravity' | 'system';
export type DocChangeActor = ChangeActor;

export type DocChangeType =
  | 'created'
  | 'doc_created'
  | 'section_added'
  | 'section_edited'
  | 'section_renamed'
  | 'section_deleted'
  | 'section_reordered'
  | 'ai_enhanced'
  | 'ai_audited'
  | 'antigravity_sync'
  | 'meta_updated';

export interface DocChangeEvent {
  id: string;
  timestamp: string; // ISO-8601 UTC timestamp
  type: DocChangeType;
  actor: ChangeActor;
  sectionId?: string;
  sectionTitle?: string;
  summary: string;
  wordDelta?: number;
  addedHeadings?: string[];
  addedCodeBlocks?: string[];
  diffPreview?: string;
}

export interface MindMapCustomNode {
  id: string;
  parentId: string; // 'root' or section.id
  label: string;
  note?: string;
  color?: string;
  createdAt: string;
  actor: ChangeActor;
}

export interface DocSection {
  id: string;
  title: string;
  slug: string;
  content: string;
  order: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface Documentation {
  id: string;
  title: string;
  description: string;
  version: string;
  category: string;
  author?: string;
  icon?: string;
  tags: string[];
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
  sections: DocSection[];
  changeHistory?: DocChangeEvent[];
  mindMapNotes?: MindMapCustomNode[];
}

export interface TabItem {
  docId: string;
  title: string;
  activeSectionId: string;
  isDirty?: boolean;
}

export type ViewMode = 'split' | 'preview' | 'edit' | 'mindmap';

export type DocTemplateType =
  | 'api'
  | 'guide'
  | 'architecture'
  | 'sdk'
  | 'code_to_doc'
  | 'custom';

export type ThemeMode = 'dark' | 'light' | 'custom';

export interface CustomThemePalette {
  primary: string;
  primarySubtle: string;
  badgeBg: string;
  bgBase: string;
  bgSurface: string;
  titlebarBg: string;
  toolbarBg: string;
  sidebarBg: string;
  editorBg: string;
  previewBg: string;
  borderColor: string;
  textPrimary: string;
  textSecondary: string;
}

export type AiProvider = 'antigravity' | 'gemini' | 'claude' | 'openai' | 'openrouter';

export type AiEnhanceMode = 'comprehensive' | 'code' | 'security' | 'architecture' | 'custom';

export type IssueSeverity = 'critical' | 'inaccuracy' | 'warning' | 'suggestion';

export interface DocAnalysisIssue {
  id: string;
  sectionId?: string;
  sectionTitle?: string;
  severity: IssueSeverity;
  title: string;
  explanation: string;
  suggestedFix: string;
  snippet?: string;
}

export interface DocAnalysisReport {
  docId: string;
  docTitle: string;
  summary: string;
  healthScore: number; // 0 - 100
  totalIssues: number;
  issues: DocAnalysisIssue[];
  analyzedAt: string;
  source?: 'cloud-ai' | 'local-linter' | 'antigravity';
}

export interface AiSectionEnhanceParams {
  docId?: string;
  docTitle: string;
  section: DocSection;
  instruction: string;
  apiKey?: string;
  provider?: AiProvider;
  selectedModel?: string;
  openrouterModel?: string;
  antigravityConfig?: {
    lsAddress?: string;
    csrfToken?: string;
    model?: string;
  };
  onProgress?: (step: string, percentage: number) => void;
}

export interface AiDocAnalysisParams {
  doc: Documentation;
  apiKey?: string;
  provider?: AiProvider;
  selectedModel?: string;
  openrouterModel?: string;
  antigravityConfig?: {
    lsAddress?: string;
    csrfToken?: string;
    model?: string;
  };
  onProgress?: (step: string, percentage: number) => void;
}

export interface AppSettings {
  aiProvider: AiProvider;
  geminiApiKey: string;
  claudeApiKey: string;
  openaiApiKey: string;
  openrouterApiKey: string;
  geminiModel?: string;
  claudeModel?: string;
  openaiModel?: string;
  openrouterModel?: string;
  antigravityModel?: string;
  antigravityLsAddress?: string;
  antigravityCsrfToken?: string;
  apiKey: string; // legacy fallback
  themeMode: ThemeMode;
  sidebarWidth: number;
  uiLanguage?: string;
  customPalette?: CustomThemePalette;
  appFontFamily?: string;
  customFontName?: string;
  customFontData?: string;
  autoCheckUpdates?: boolean;
  codeTimeoutSecs?: number;
}
