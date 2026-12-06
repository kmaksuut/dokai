export interface CodeRunOutput {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number;
  executionTimeMs?: number;
  timedOut?: boolean;
  truncated?: boolean;
  runtimeUsed?: string;
  source: 'local-native' | 'rust-playground' | 'worker-sandbox';
  missingToolchain?: boolean;
  toolchainName?: string;
  installCommand?: string;
  wingetId?: string;
}

export interface CodeRunOptions {
  stdin?: string;
  timeoutSecs?: number;
  runId?: string;
}

export interface ToolchainStatus {
  id: string;
  name: string;
  installed: boolean;
  version?: string | null;
  binary?: string | null;
  winget_id?: string | null;
}

const NON_EXECUTABLE_LANGS = new Set([
  'text',
  'plaintext',
  'txt',
  'json',
  'jsonc',
  'yaml',
  'yml',
  'toml',
  'ini',
  'xml',
  'html',
  'css',
  'scss',
  'markdown',
  'md',
  'sql',
  'dockerfile',
  'env',
  'conf',
  'http',
  'diff',
  'output',
  'console'
]);

const activeWorkers = new Map<string, Worker>();

export function isLanguageRunnable(lang: string): boolean {
  const clean = (lang || 'text').trim().toLowerCase();
  return !NON_EXECUTABLE_LANGS.has(clean);
}

const TOOLCHAIN_GUIDES: Record<string, { name: string; cmd: string; wingetId: string }> = {
  cpp: {
    name: 'C++ Compiler (GCC g++ / MinGW-w64 or Clang)',
    cmd: 'winget install -e --id BrechtSanders.WinLibs.POSIX.UCRT',
    wingetId: 'BrechtSanders.WinLibs.POSIX.UCRT'
  },
  'c++': {
    name: 'C++ Compiler (GCC g++ / MinGW-w64 or Clang)',
    cmd: 'winget install -e --id BrechtSanders.WinLibs.POSIX.UCRT',
    wingetId: 'BrechtSanders.WinLibs.POSIX.UCRT'
  },
  c: {
    name: 'C Compiler (GCC / MinGW-w64 or Clang)',
    cmd: 'winget install -e --id BrechtSanders.WinLibs.POSIX.UCRT',
    wingetId: 'BrechtSanders.WinLibs.POSIX.UCRT'
  },
  python: {
    name: 'Python 3 Interpreter',
    cmd: 'winget install -e --id Python.Python.3.12',
    wingetId: 'Python.Python.3.12'
  },
  py: {
    name: 'Python 3 Interpreter',
    cmd: 'winget install -e --id Python.Python.3.12',
    wingetId: 'Python.Python.3.12'
  },
  go: {
    name: 'Go Toolchain (golang)',
    cmd: 'winget install -e --id GoLang.Go',
    wingetId: 'GoLang.Go'
  },
  golang: {
    name: 'Go Toolchain (golang)',
    cmd: 'winget install -e --id GoLang.Go',
    wingetId: 'GoLang.Go'
  },
  java: {
    name: 'Java Development Kit (JDK 21)',
    cmd: 'winget install -e --id EclipseAdoptium.Temurin.21.JDK',
    wingetId: 'EclipseAdoptium.Temurin.21.JDK'
  },
  csharp: {
    name: '.NET 8 SDK',
    cmd: 'winget install -e --id Microsoft.DotNet.SDK.8',
    wingetId: 'Microsoft.DotNet.SDK.8'
  },
  cs: {
    name: '.NET 8 SDK',
    cmd: 'winget install -e --id Microsoft.DotNet.SDK.8',
    wingetId: 'Microsoft.DotNet.SDK.8'
  },
  bash: {
    name: 'Git Bash / Bash Shell',
    cmd: 'winget install -e --id Git.Git',
    wingetId: 'Git.Git'
  },
  sh: {
    name: 'Git Bash / Bash Shell',
    cmd: 'winget install -e --id Git.Git',
    wingetId: 'Git.Git'
  },
  ruby: {
    name: 'Ruby 3 Interpreter',
    cmd: 'winget install -e --id RubyInstallerTeam.Ruby.3.3',
    wingetId: 'RubyInstallerTeam.Ruby.3.3'
  },
  php: {
    name: 'PHP CLI Runtime',
    cmd: 'winget install -e --id PHP.PHP',
    wingetId: 'PHP.PHP'
  },
  lua: {
    name: 'Lua Interpreter',
    cmd: 'winget install -e --id DEVCOM.Lua',
    wingetId: 'DEVCOM.Lua'
  },
  zig: {
    name: 'Zig Toolchain',
    cmd: 'winget install -e --id zig.zig',
    wingetId: 'zig.zig'
  }
};

export async function triggerToolchainInstall(wingetId: string): Promise<boolean> {
  if (!wingetId) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('install_toolchain', { wingetId });
    return true;
  } catch (err) {
    console.warn('Could not launch winget installer directly:', err);
    return false;
  }
}

export async function detectLocalToolchains(): Promise<ToolchainStatus[]> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<ToolchainStatus[]>('detect_toolchains');
  } catch {
    return [];
  }
}

export async function cancelCodeExecution(runId: string): Promise<boolean> {
  if (!runId) return false;
  const worker = activeWorkers.get(runId);
  if (worker) {
    worker.terminate();
    activeWorkers.delete(runId);
    return true;
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<boolean>('cancel_code_execution', { runId });
  } catch {
    return false;
  }
}

/**
 * Executes source code safely via either hardened Tauri native runtime (with timeout, output cap,
 * RAII temp dir & process kill) or an isolated Web Worker sandbox / Rust Playground fallback.
 */
export async function executeCode(
  code: string,
  language: string = 'rust',
  options: CodeRunOptions = {}
): Promise<CodeRunOutput> {
  const lang = (language || 'rust').trim().toLowerCase();
  const startTime = Date.now();
  const timeoutSecs = options.timeoutSecs ?? 15;
  const runId = options.runId || `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // 1. Try Local Tauri Native IPC execution
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result: any = await invoke('execute_code', {
      code,
      language: lang,
      stdin: options.stdin ?? null,
      timeoutSecs,
      runId
    });
    return {
      success: Boolean(result.success),
      stdout: result.stdout || '',
      stderr: result.stderr || '',
      exitCode: result.exit_code,
      executionTimeMs: result.execution_time_ms,
      timedOut: Boolean(result.timed_out),
      truncated: Boolean(result.truncated),
      runtimeUsed: result.runtime_used || undefined,
      source: 'local-native',
      missingToolchain: Boolean(result.missing_toolchain),
      toolchainName: result.toolchain_name || undefined,
      installCommand: result.install_command || undefined,
      wingetId: result.winget_id || undefined
    };
  } catch (tauriError: any) {
    console.info('Local native runner skipped, trying sandbox fallback:', tauriError);
  }

  // 2. Isolated Fallbacks (Rust Playground & Sandboxed Web Worker for JS/TS)
  if (lang === 'rust' || lang === 'rs') {
    return await executeRustViaPlayground(code, startTime);
  }
  if (
    lang === 'javascript' ||
    lang === 'js' ||
    lang === 'mjs' ||
    lang === 'cjs' ||
    lang === 'node' ||
    lang === 'ts' ||
    lang === 'typescript'
  ) {
    return await executeJsInIsolatedWorker(
      code,
      lang === 'ts' || lang === 'typescript',
      startTime,
      timeoutSecs * 1000,
      runId
    );
  }

  // 3. Guided Toolchain Installation Prompt for other languages
  const guide = TOOLCHAIN_GUIDES[lang];
  if (guide) {
    return {
      success: false,
      stdout: '',
      stderr: `The compiler/runtime environment for '${lang.toUpperCase()}' (${guide.name}) was not found on your system.\n\nInstall via terminal or click 'Install via Winget':\n  ${guide.cmd}`,
      exitCode: 127,
      executionTimeMs: Date.now() - startTime,
      source: 'local-native',
      missingToolchain: true,
      toolchainName: guide.name,
      installCommand: guide.cmd,
      wingetId: guide.wingetId
    };
  }

  return {
    success: false,
    stdout: '',
    stderr: `To run '${language.toUpperCase()}' code, install the corresponding compiler or runtime on your system.`,
    exitCode: 127,
    executionTimeMs: Date.now() - startTime,
    source: 'local-native',
    missingToolchain: true,
    toolchainName: `${language.toUpperCase()} Runtime / Compiler`,
    installCommand: `winget search ${lang}`
  };
}

async function executeRustViaPlayground(code: string, startTime: number): Promise<CodeRunOutput> {
  let finalCode = code.trim();
  if (!finalCode.includes('fn main')) {
    finalCode = `fn main() {\n${finalCode}\n}`;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const response = await fetch('https://play.rust-lang.org/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'stable',
        mode: 'debug',
        edition: '2021',
        crateType: 'bin',
        tests: false,
        code: finalCode,
        backtrace: false
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      throw new Error(`Rust Playground HTTP error ${response.status}`);
    }

    const data = await response.json();
    return {
      success: Boolean(data.success),
      stdout: data.stdout || '',
      stderr: data.stderr || '',
      exitCode: data.success ? 0 : 1,
      executionTimeMs: Date.now() - startTime,
      runtimeUsed: 'Rust Playground (2021)',
      source: 'rust-playground'
    };
  } catch (err: any) {
    return {
      success: false,
      stdout: '',
      stderr: `Execution Error: ${err?.message || 'Failed to reach Rust compiler environment.'}`,
      exitCode: 1,
      executionTimeMs: Date.now() - startTime,
      source: 'rust-playground'
    };
  }
}

/**
 * Lightweight TypeScript annotation stripper for browser-only fallback when Bun/Node22 isn't installed.
 */
function stripSimpleTypeScriptTypes(src: string): string {
  return src
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '')
    .replace(/^\s*(?:export\s+)?interface\s+\w+(?:<[^>]*>)?\s*\{[\s\S]*?\}\s*$/gm, '')
    .replace(/^\s*(?:export\s+)?type\s+\w+(?:<[^>]*>)?\s*=\s*[^;]+;\s*$/gm, '')
    .replace(/(\b(?:const|let|var)\s+\w+)\s*:\s*[^=;\n]+(?=\s*=)/g, '$1')
    .replace(/\(([^()]*)\)\s*:\s*[\w<>[\]|&\s.,?]+(?=\s*\{)/g, (_m, params) => {
      const cleaned = String(params)
        .split(',')
        .map((p: string) => p.replace(/(\w+)\??\s*:\s*[^=,]+/g, '$1'))
        .join(',');
      return `(${cleaned})`;
    });
}

/**
 * Executes JavaScript/TypeScript inside an isolated Blob Web Worker with:
 * - Zero access to DOM, `window`, `localStorage`, `document`, or `__TAURI_INTERNALS__`
 * - Shadowed network/import primitives (`fetch`, `importScripts`, `XMLHttpRequest`, `WebSocket`)
 * - Full async/await & pending `setTimeout` capture
 * - Hard timeout termination (`worker.terminate()`) to stop infinite loops cleanly!
 */
function executeJsInIsolatedWorker(
  rawCode: string,
  isTypeScript: boolean,
  startTime: number,
  timeoutMs: number,
  runId: string
): Promise<CodeRunOutput> {
  return new Promise((resolve) => {
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined') {
      resolve({
        success: false,
        stdout: '',
        stderr: 'Web Worker sandbox is unavailable in this environment.',
        exitCode: 1,
        executionTimeMs: Date.now() - startTime,
        source: 'worker-sandbox'
      });
      return;
    }

    const code = isTypeScript ? stripSimpleTypeScriptTypes(rawCode) : rawCode;
    const workerSource = `
      "use strict";
      const __logs = [];
      const __errs = [];
      let __pendingTimers = 0;
      let __mainDone = false;
      let __finished = false;
      const MAX_LINES = 2000;

      function __fmt(v) {
        if (typeof v === 'bigint') return v.toString() + 'n';
        if (typeof v === 'symbol') return v.toString();
        if (v instanceof Error) return v.stack || v.message;
        if (typeof v === 'object' && v !== null) {
          try { return JSON.stringify(v, (_, x) => typeof x === 'bigint' ? x.toString() + 'n' : x, 2); }
          catch { return String(v); }
        }
        return String(v);
      }

      const __console = {
        log: (...a) => { if (__logs.length < MAX_LINES) __logs.push(a.map(__fmt).join(' ')); },
        info: (...a) => { if (__logs.length < MAX_LINES) __logs.push(a.map(__fmt).join(' ')); },
        warn: (...a) => { if (__logs.length < MAX_LINES) __logs.push('[WARN] ' + a.map(__fmt).join(' ')); },
        error: (...a) => { if (__errs.length < MAX_LINES) __errs.push(a.map(__fmt).join(' ')); },
        table: (d) => { if (__logs.length < MAX_LINES) __logs.push(__fmt(d)); }
      };

      const __origSetTimeout = self.setTimeout.bind(self);
      const __trackedSetTimeout = (fn, ms = 0, ...args) => {
        __pendingTimers++;
        return __origSetTimeout(() => {
          try {
            if (typeof fn === 'function') fn(...args);
          } catch (e) {
            __errs.push(__fmt(e));
          } finally {
            __pendingTimers--;
            __maybeFinish();
          }
        }, Math.min(Number(ms) || 0, 5000));
      };

      function __finish() {
        if (__finished) return;
        __finished = true;
        self.postMessage({
          success: __errs.length === 0,
          stdout: __logs.join('\\n'),
          stderr: __errs.join('\\n')
        });
      }

      function __maybeFinish() {
        if (__mainDone && __pendingTimers <= 0) {
          __origSetTimeout(() => {
            if (__pendingTimers <= 0) __finish();
          }, 30);
        }
      }

      self.addEventListener('unhandledrejection', (ev) => {
        __errs.push('UnhandledPromiseRejection: ' + __fmt(ev.reason));
      });

      self.onmessage = async (ev) => {
        const userCode = ev.data && ev.data.code ? String(ev.data.code) : '';
        try {
          const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
          const fn = new AsyncFunction(
            'console', 'setTimeout', 'fetch', 'importScripts', 'XMLHttpRequest', 'WebSocket', 'indexedDB', 'caches',
            userCode
          );
          const result = await fn(
            __console,
            __trackedSetTimeout,
            () => { throw new Error('Network fetch() is disabled inside DokAI offline JS sandbox.'); },
            () => { throw new Error('importScripts() is disabled inside DokAI sandbox.'); },
            undefined,
            undefined,
            undefined,
            undefined
          );
          if (result !== undefined && __logs.length === 0) {
            __logs.push(__fmt(result));
          }
        } catch (err) {
          __errs.push(__fmt(err));
        } finally {
          __mainDone = true;
          __maybeFinish();
        }
      };
    `;

    const blob = new Blob([workerSource], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(blobUrl);
    activeWorkers.set(runId, worker);

    let settled = false;
    const cleanup = () => {
      activeWorkers.delete(runId);
      URL.revokeObjectURL(blobUrl);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      cleanup();
      resolve({
        success: false,
        stdout: '',
        stderr: `[DokAI Isolated Sandbox] Execution timed out after ${Math.round(timeoutMs / 1000)}s and worker was terminated.`,
        exitCode: 124,
        executionTimeMs: Date.now() - startTime,
        timedOut: true,
        runtimeUsed: isTypeScript ? 'Isolated Worker (TS)' : 'Isolated Worker (JS)',
        source: 'worker-sandbox'
      });
    }, Math.min(timeoutMs, 30000));

    worker.onmessage = (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      cleanup();
      const d = e.data || {};
      resolve({
        success: Boolean(d.success),
        stdout: String(d.stdout || ''),
        stderr: String(d.stderr || ''),
        exitCode: d.success ? 0 : 1,
        executionTimeMs: Date.now() - startTime,
        runtimeUsed: isTypeScript ? 'Isolated Worker (TS)' : 'Isolated Worker (JS)',
        source: 'worker-sandbox'
      });
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      cleanup();
      resolve({
        success: false,
        stdout: '',
        stderr: err.message || 'Worker sandbox error',
        exitCode: 1,
        executionTimeMs: Date.now() - startTime,
        runtimeUsed: isTypeScript ? 'Isolated Worker (TS)' : 'Isolated Worker (JS)',
        source: 'worker-sandbox'
      });
    };

    worker.postMessage({ code });
  });
}
