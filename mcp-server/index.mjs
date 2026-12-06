#!/usr/bin/env node
/**
 * DokAI MCP Server (Stdio JSON-RPC 2.0)
 *
 * Zero-dependency Model Context Protocol server for DokAI v0.2.0.
 * - Live Mode: Auto-discovers DokAI's running embedded loopback bridge (`bridge.json`)
 *   and forwards tool/resource calls in real time so changes immediately appear in the
 *   open DokAI editor, Living Mind Map, and Change History timeline.
 * - Offline Mode: When DokAI desktop app is closed, reads and atomically writes
 *   `workspace.json` so AI agents can continue authoring/auditing seamlessly; DokAI
 *   automatically syncs those edits on next launch.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const SERVER_NAME = 'dokai-mcp';
const SERVER_VERSION = '0.2.0';
const PROTOCOL_VERSION = '2024-11-05';
const APP_IDENTIFIER = 'com.kmaksuut.dokai';

function resolveDataDir() {
  if (process.env.DOKAI_DATA_DIR && process.env.DOKAI_DATA_DIR.trim()) {
    return path.resolve(process.env.DOKAI_DATA_DIR.trim());
  }
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, APP_IDENTIFIER);
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_IDENTIFIER);
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(xdg, APP_IDENTIFIER);
}

const DATA_DIR = resolveDataDir();
const BRIDGE_FILE = path.join(DATA_DIR, 'bridge.json');
const WORKSPACE_FILE = path.join(DATA_DIR, 'workspace.json');

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function isLoopbackUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1')
    );
  } catch {
    return false;
  }
}

/**
 * Attempts to forward a JSON-RPC request to the running DokAI embedded HTTP MCP bridge.
 * Returns null if DokAI is closed or unreachable.
 */
async function tryLiveBridgeRpc(method, params) {
  const bridge = readJsonSafe(BRIDGE_FILE);
  if (!bridge || !bridge.mcp_url || !bridge.token || !isLoopbackUrl(bridge.mcp_url)) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(bridge.mcp_url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bridge.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method,
        params
      }),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json && (json.result !== undefined || json.error !== undefined)) {
      return json;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function loadOfflineDocs() {
  const raw = readJsonSafe(WORKSPACE_FILE);
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.docs)) return raw.docs;
  return [];
}

function saveOfflineDocs(docs) {
  atomicWriteJson(WORKSPACE_FILE, docs);
}

function slugify(text) {
  return (
    String(text || '')
      .toLowerCase()
      .replace(/ı/g, 'i')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'section'
  );
}

function countWords(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function extractHeadings(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+)$/);
    if (m) out.push({ level: m[1].length, text: m[2].trim(), line: i + 1 });
  }
  return out;
}

const TOOL_DEFINITIONS = [
  {
    name: 'dokai_get_workspace_overview',
    description: 'Returns DokAI workspace overview: document list, counts, active selection, and live bridge status.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'dokai_list_documents',
    description: 'Lists all documents in DokAI with metadata, section count, word estimate, and timestamps.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'dokai_get_document',
    description: 'Fetches a full DokAI document including all sections, Mind Map notes, and recent change history.',
    inputSchema: {
      type: 'object',
      properties: { docId: { type: 'string', description: 'Document ID to fetch.' } },
      required: ['docId']
    }
  },
  {
    name: 'dokai_search_docs',
    description: 'Full-text search across all DokAI documents, section titles, tags, and Markdown content.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Search keywords.' } },
      required: ['query']
    }
  },
  {
    name: 'dokai_get_mind_map',
    description:
      'Returns the AI-friendly Living Mind Map topology (root, sections, headings, code blocks, concept notes) and recent timestamped changes for a document.',
    inputSchema: {
      type: 'object',
      properties: { docId: { type: 'string', description: 'Document ID.' } },
      required: ['docId']
    }
  },
  {
    name: 'dokai_create_document',
    description: 'Creates a brand-new multi-section documentation article directly inside DokAI.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        category: { type: 'string' },
        version: { type: 'string' },
        author: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              content: { type: 'string' }
            },
            required: ['title', 'content']
          }
        }
      },
      required: ['title', 'sections']
    }
  },
  {
    name: 'dokai_update_section',
    description: 'Updates or appends a Markdown section in a DokAI document and logs a timestamped change entry.',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string' },
        sectionId: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        changeSummary: { type: 'string' }
      },
      required: ['docId', 'content']
    }
  },
  {
    name: 'dokai_enhance_document',
    description: 'Replaces or enhances all sections of a DokAI document in one atomic live sync.',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string' },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              content: { type: 'string' }
            },
            required: ['title', 'content']
          }
        },
        changeSummary: { type: 'string' }
      },
      required: ['docId', 'sections']
    }
  },
  {
    name: 'dokai_submit_audit_report',
    description: 'Submits a structured documentation audit report (healthScore 0-100 + actionable issues) directly into DokAI UI.',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string' },
        summary: { type: 'string' },
        healthScore: { type: 'number' },
        issues: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              sectionId: { type: 'string' },
              sectionTitle: { type: 'string' },
              severity: { type: 'string', enum: ['critical', 'inaccuracy', 'warning', 'suggestion'] },
              title: { type: 'string' },
              explanation: { type: 'string' },
              suggestedFix: { type: 'string' }
            },
            required: ['severity', 'title', 'explanation', 'suggestedFix']
          }
        }
      },
      required: ['docId', 'summary', 'healthScore', 'issues']
    }
  },
  {
    name: 'dokai_list_pending_tasks',
    description: 'Lists pending Creator, Enhancer, or Auditor tasks queued by the user inside DokAI for Antigravity to execute.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'dokai_complete_task',
    description: 'Completes a queued DokAI task (`taskId`) and pushes the structured result live back to the waiting DokAI modal.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        result: { type: 'object' }
      },
      required: ['taskId', 'result']
    }
  },
  {
    name: 'dokai_execute_code',
    description: 'Executes a code snippet using DokAI’s hardened local code runner (requires DokAI desktop app running).',
    inputSchema: {
      type: 'object',
      properties: {
        language: { type: 'string' },
        code: { type: 'string' },
        stdin: { type: 'string' },
        timeoutSecs: { type: 'number' }
      },
      required: ['language', 'code']
    }
  }
];

const PROMPT_DEFINITIONS = [
  {
    name: 'dokai_process_pending_tasks',
    description: 'Inspect and execute all pending AI Creator, Enhancer, or Auditor tasks queued in DokAI.',
    arguments: []
  },
  {
    name: 'dokai_audit_document',
    description: 'Perform a deep technical & security audit of a DokAI document and submit the report directly into DokAI.',
    arguments: [{ name: 'docId', description: 'Target DokAI document ID', required: true }]
  },
  {
    name: 'dokai_enhance_document',
    description: 'Enhance a DokAI document using its Living Mind Map topology and push improvements live.',
    arguments: [
      { name: 'docId', description: 'Target DokAI document ID', required: true },
      { name: 'focus', description: 'Enhancement focus (architecture, security, code, comprehensive)', required: false }
    ]
  }
];

function wrapTextResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {})
  };
}

function handleOfflineToolCall(name, args = {}) {
  const docs = loadOfflineDocs();
  const now = new Date().toISOString();

  switch (name) {
    case 'dokai_get_workspace_overview':
      return wrapTextResult({
        mode: 'offline-disk',
        note: 'DokAI desktop GUI is not currently running; operating on persisted workspace.json.',
        dataDir: DATA_DIR,
        documentCount: docs.length,
        documents: docs.map((d) => ({
          id: d.id,
          title: d.title,
          version: d.version,
          category: d.category,
          sections: (d.sections || []).length,
          updatedAt: d.updatedAt
        }))
      });

    case 'dokai_list_documents':
      return wrapTextResult({
        mode: 'offline-disk',
        documents: docs.map((d) => ({
          id: d.id,
          title: d.title,
          description: d.description,
          category: d.category,
          version: d.version,
          tags: d.tags || [],
          sectionCount: (d.sections || []).length,
          updatedAt: d.updatedAt
        }))
      });

    case 'dokai_get_document': {
      const doc = docs.find((d) => d.id === args.docId);
      if (!doc) return wrapTextResult({ error: `Document not found: ${args.docId}` }, true);
      return wrapTextResult({ mode: 'offline-disk', document: doc });
    }

    case 'dokai_search_docs': {
      const q = String(args.query || '').trim().toLowerCase();
      if (!q) return wrapTextResult({ mode: 'offline-disk', matches: [] });
      const matches = [];
      for (const d of docs) {
        for (const s of d.sections || []) {
          const hay = `${d.title}\n${s.title}\n${s.content || ''}`.toLowerCase();
          if (hay.includes(q)) {
            matches.push({
              docId: d.id,
              docTitle: d.title,
              sectionId: s.id,
              sectionTitle: s.title,
              snippet: String(s.content || '').slice(0, 260)
            });
          }
        }
      }
      return wrapTextResult({ mode: 'offline-disk', query: q, total: matches.length, matches: matches.slice(0, 25) });
    }

    case 'dokai_get_mind_map': {
      const doc = docs.find((d) => d.id === args.docId);
      if (!doc) return wrapTextResult({ error: `Document not found: ${args.docId}` }, true);
      const branches = (doc.sections || []).map((s) => ({
        sectionId: s.id,
        title: s.title,
        words: countWords(s.content),
        updatedAt: s.updatedAt || doc.updatedAt,
        headings: extractHeadings(s.content)
      }));
      return wrapTextResult({
        mode: 'offline-disk',
        docId: doc.id,
        title: doc.title,
        updatedAt: doc.updatedAt,
        branches,
        customNotes: doc.mindMapNotes || [],
        recentChanges: (doc.changeHistory || []).slice(0, 20)
      });
    }

    case 'dokai_create_document': {
      const id = `doc-mcp-${Date.now()}`;
      const sections = (args.sections || []).map((s, idx) => ({
        id: `sec-${Date.now()}-${idx}`,
        title: s.title || `Section ${idx + 1}`,
        slug: slugify(s.title || `section-${idx + 1}`),
        order: idx + 1,
        content: s.content || '',
        createdAt: now,
        updatedAt: now
      }));
      const newDoc = {
        id,
        title: args.title || 'Untitled AI Document',
        description: args.description || '',
        version: args.version || '1.0.0',
        category: args.category || 'Engineering',
        author: args.author || 'Antigravity AI',
        tags: Array.isArray(args.tags) ? args.tags : ['antigravity', 'mcp'],
        createdAt: now,
        updatedAt: now,
        sections,
        changeHistory: [
          {
            id: `chg-${Date.now()}`,
            timestamp: now,
            type: 'created',
            actor: 'antigravity',
            summary: `Created via DokAI Stdio MCP (${sections.length} sections)`
          }
        ]
      };
      saveOfflineDocs([newDoc, ...docs]);
      return wrapTextResult({ mode: 'offline-disk', ok: true, docId: id, sectionCount: sections.length });
    }

    case 'dokai_update_section': {
      const idx = docs.findIndex((d) => d.id === args.docId);
      if (idx === -1) return wrapTextResult({ error: `Document not found: ${args.docId}` }, true);
      const doc = { ...docs[idx] };
      const sections = [...(doc.sections || [])];
      const sIdx = args.sectionId ? sections.findIndex((s) => s.id === args.sectionId) : -1;
      let targetId = args.sectionId || `sec-mcp-${Date.now()}`;
      let targetTitle = args.title || `Section ${sections.length + 1}`;
      if (sIdx >= 0) {
        targetTitle = args.title || sections[sIdx].title;
        sections[sIdx] = { ...sections[sIdx], title: targetTitle, content: args.content, updatedAt: now };
      } else {
        sections.push({
          id: targetId,
          title: targetTitle,
          slug: slugify(targetTitle),
          order: sections.length + 1,
          content: args.content,
          createdAt: now,
          updatedAt: now
        });
      }
      doc.sections = sections;
      doc.updatedAt = now;
      doc.changeHistory = [
        {
          id: `chg-${Date.now()}`,
          timestamp: now,
          type: 'antigravity_sync',
          actor: 'antigravity',
          sectionId: targetId,
          sectionTitle: targetTitle,
          summary: args.changeSummary || `Updated "${targetTitle}" via DokAI Stdio MCP`
        },
        ...(doc.changeHistory || [])
      ].slice(0, 120);
      docs[idx] = doc;
      saveOfflineDocs(docs);
      return wrapTextResult({ mode: 'offline-disk', ok: true, docId: doc.id, sectionId: targetId });
    }

    case 'dokai_enhance_document': {
      const idx = docs.findIndex((d) => d.id === args.docId);
      if (idx === -1) return wrapTextResult({ error: `Document not found: ${args.docId}` }, true);
      const doc = { ...docs[idx] };
      doc.sections = (args.sections || []).map((s, i) => ({
        id: s.id || `sec-enh-${Date.now()}-${i}`,
        title: s.title || `Section ${i + 1}`,
        slug: slugify(s.title || `section-${i + 1}`),
        order: i + 1,
        content: s.content || '',
        updatedAt: now
      }));
      doc.updatedAt = now;
      doc.changeHistory = [
        {
          id: `chg-${Date.now()}`,
          timestamp: now,
          type: 'ai_enhanced',
          actor: 'antigravity',
          summary: args.changeSummary || `Enhanced ${doc.sections.length} section(s) via DokAI Stdio MCP`
        },
        ...(doc.changeHistory || [])
      ].slice(0, 120);
      docs[idx] = doc;
      saveOfflineDocs(docs);
      return wrapTextResult({ mode: 'offline-disk', ok: true, docId: doc.id, sectionsUpdated: doc.sections.length });
    }

    case 'dokai_list_pending_tasks':
      return wrapTextResult({
        mode: 'offline-disk',
        tasks: [],
        note: 'Start the DokAI desktop application to receive live interactive Creator/Enhancer/Auditor tasks.'
      });

    case 'dokai_complete_task':
    case 'dokai_submit_audit_report':
    case 'dokai_execute_code':
      return wrapTextResult(
        {
          error: `Tool "${name}" requires the DokAI desktop app running with its embedded MCP bridge active.`
        },
        true
      );

    default:
      return wrapTextResult({ error: `Unknown tool: ${name}` }, true);
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  // Notifications have no id and expect no response
  if (id === undefined || id === null) {
    return null;
  }

  try {
    switch (method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false }
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION
            }
          }
        };

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };

      case 'tools/list': {
        const live = await tryLiveBridgeRpc('tools/list', {});
        if (live?.result) return { jsonrpc: '2.0', id, result: live.result };
        return { jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } };
      }

      case 'tools/call': {
        const live = await tryLiveBridgeRpc('tools/call', params || {});
        if (live?.result) return { jsonrpc: '2.0', id, result: live.result };
        if (live?.error) return { jsonrpc: '2.0', id, error: live.error };
        const result = handleOfflineToolCall(params?.name, params?.arguments || {});
        return { jsonrpc: '2.0', id, result };
      }

      case 'resources/list': {
        const live = await tryLiveBridgeRpc('resources/list', {});
        if (live?.result) return { jsonrpc: '2.0', id, result: live.result };
        const docs = loadOfflineDocs();
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resources: [
              {
                uri: 'dokai://workspace',
                name: 'DokAI Workspace Overview',
                mimeType: 'application/json',
                description: 'Summary of all documents in DokAI workspace.'
              },
              ...docs.map((d) => ({
                uri: `dokai://mindmap/${d.id}`,
                name: `Mind Map: ${d.title}`,
                mimeType: 'application/json',
                description: `Living Mind Map & change history for "${d.title}".`
              }))
            ]
          }
        };
      }

      case 'resources/read': {
        const live = await tryLiveBridgeRpc('resources/read', params || {});
        if (live?.result) return { jsonrpc: '2.0', id, result: live.result };
        const uri = String(params?.uri || '');
        if (uri === 'dokai://workspace') {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: 'application/json',
                  text: JSON.stringify(loadOfflineDocs(), null, 2)
                }
              ]
            }
          };
        }
        if (uri.startsWith('dokai://mindmap/')) {
          const docId = uri.slice('dokai://mindmap/'.length);
          const res = handleOfflineToolCall('dokai_get_mind_map', { docId });
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [{ uri, mimeType: 'application/json', text: res.content[0].text }]
            }
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` }
        };
      }

      case 'prompts/list':
        return { jsonrpc: '2.0', id, result: { prompts: PROMPT_DEFINITIONS } };

      case 'prompts/get': {
        const pName = params?.name;
        const pArgs = params?.arguments || {};
        if (pName === 'dokai_process_pending_tasks') {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Process all queued DokAI Creator, Enhancer, and Auditor tasks.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: 'Call `dokai_list_pending_tasks`, execute each pending task carefully using DokAI document & Mind Map context, and finish by calling `dokai_complete_task` with the structured JSON result.'
                  }
                }
              ]
            }
          };
        }
        if (pName === 'dokai_audit_document') {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Audit a DokAI document and push findings live.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: `Fetch document "${pArgs.docId || ''}" with \`dokai_get_document\` and its Living Mind Map with \`dokai_get_mind_map\`. Audit for technical inaccuracies, security flaws, broken code, and missing details, then submit the structured report via \`dokai_submit_audit_report\`.`
                  }
                }
              ]
            }
          };
        }
        if (pName === 'dokai_enhance_document') {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              description: 'Enhance a DokAI document live.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: `Fetch document "${pArgs.docId || ''}" via \`dokai_get_document\` and \`dokai_get_mind_map\`. Enhance its technical depth (focus: ${pArgs.focus || 'comprehensive'}) preserving clean GFM Markdown and accurate code blocks, then push live via \`dokai_enhance_document\`.`
                  }
                }
              ]
            }
          };
        }
        return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown prompt: ${pName}` } };
      }

      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || 'Internal MCP server error' }
    };
  }
}

function writeMessage(obj) {
  if (!obj) return;
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('Content-Length:') || trimmed.startsWith('Content-Type:')) {
    return;
  }
  try {
    const parsed = JSON.parse(trimmed);
    const response = await handleRequest(parsed);
    if (response) writeMessage(response);
  } catch (err) {
    writeMessage({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: `Parse error: ${err?.message || 'Invalid JSON'}` }
    });
  }
});
