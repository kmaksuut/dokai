<script lang="ts">
  import { onMount } from 'svelte';
  import {
    InstallerApi,
    type InstallProgress,
    type PathValidation,
  } from '@tauri-custom-installer/client';
  import installerConfig from './installer.config.json';

  let appName = $state(installerConfig.appName || 'DokAI');
  let appId = $state(installerConfig.appId || 'com.kmaksuut.dokai');
  let appVersion = $state(installerConfig.appVersion || '0.2.0');
  let publisher = $state(installerConfig.publisher || 'kmaksuut');
  let executableName = $state(installerConfig.executableName || 'dokai.exe');
  let requiredBytes = $state(installerConfig.requiredBytes || 50 * 1024 * 1024);

  let step = $state<
    'welcome' | 'running_warning' | 'installing' | 'completed' | 'error' | 'uninstall'
  >('welcome');
  let action = $state('install');
  let installPath = $state('');
  let createDesktop = $state(true);
  let createStartMenu = $state(true);
  let autoLaunch = $state(false);
  let launchAfter = $state(true);
  let purgeUserData = $state(false);
  let errorMessage = $state('');
  let runningPids = $state<number[]>([]);
  let validation = $state<PathValidation | null>(null);
  let progress = $state<InstallProgress>({
    stage: 'idle',
    current_file: '',
    files_completed: 0,
    total_files: 0,
    bytes_extracted: 0,
    total_bytes: 0,
    percent: 0,
  });

  onMount(async () => {
    try {
      const info = await InstallerApi.getSystemInfo(appName, appId, requiredBytes);
      if (info.manifest) {
        appName = info.manifest.appName;
        appId = info.manifest.appId;
        appVersion = info.manifest.version;
        publisher = info.manifest.publisher;
        executableName = info.manifest.executableName;
        requiredBytes = info.manifest.uncompressedSizeBytes || requiredBytes;
      }
      installPath = info.default_install_path;
      action = info.action || 'install';
      if (info.is_uninstall_mode) {
        step = 'uninstall';
      }
      validation = await InstallerApi.validateInstallPath(installPath, requiredBytes);
    } catch (e) {
      errorMessage = e instanceof Error ? e.message : String(e);
      step = 'error';
    }
  });

  async function handlePathChange(newPath: string) {
    installPath = newPath;
    validation = await InstallerApi.validateInstallPath(newPath, requiredBytes);
  }

  async function handleBrowse() {
    const selected = await InstallerApi.selectFolder(installPath, appName);
    if (selected) {
      await handlePathChange(selected);
    }
  }

  async function startInstallFlow() {
    try {
      const checked = await InstallerApi.validateInstallPath(installPath, requiredBytes);
      validation = checked;
      if (!checked.is_valid) {
        errorMessage = checked.error_message || 'Selected installation path is invalid.';
        return;
      }
      const running = await InstallerApi.checkRunning(executableName, installPath);
      if (running.is_running) {
        runningPids = running.process_ids ?? [];
        step = 'running_warning';
        return;
      }
      runningPids = [];
      await performInstall();
    } catch (e) {
      errorMessage = e instanceof Error ? e.message : String(e);
      step = 'error';
    }
  }

  async function closeRunningAndInstall() {
    try {
      await InstallerApi.killRunning(runningPids, executableName, installPath);
      runningPids = [];
      await performInstall();
    } catch (e) {
      errorMessage = e instanceof Error ? e.message : String(e);
      step = 'error';
    }
  }

  async function performInstall() {
    step = 'installing';
    errorMessage = '';
    try {
      await InstallerApi.startInstallation(
        {
          app_name: appName,
          app_id: appId,
          app_version: appVersion,
          publisher,
          executable_name: executableName,
          install_dir: installPath,
          create_desktop_shortcut: createDesktop,
          create_start_menu_shortcut: createStartMenu,
          auto_launch_on_startup: autoLaunch,
          launch_after_install: launchAfter,
        },
        (p) => {
          progress = p;
        }
      );
      step = 'completed';
    } catch (e) {
      errorMessage = e instanceof Error ? e.message : String(e);
      step = 'error';
    }
  }

  async function handleCancel() {
    await InstallerApi.cancelInstallation();
  }

  async function handleUninstall() {
    try {
      const running = await InstallerApi.checkRunning(executableName, installPath);
      if (running.is_running) {
        await InstallerApi.killRunning(running.process_ids ?? [], executableName, installPath);
      }
      await InstallerApi.startUninstallation(
        {
          app_id: appId,
          install_dir: installPath,
          purge_user_data: purgeUserData,
        },
        appName,
        executableName,
        () => {}
      );
      await InstallerApi.exitInstaller();
    } catch (e) {
      errorMessage = e instanceof Error ? e.message : String(e);
      step = 'error';
    }
  }

  async function handleFinish() {
    if (launchAfter) {
      const cleanDir = installPath.replace(/[\\/]+$/, '');
      await InstallerApi.launchInstalledApp(`${cleanDir}\\${executableName}`);
    }
    await InstallerApi.exitInstaller();
  }
</script>

<div class="window" role="main">
  <div class="ambient-glow"></div>

  <div class="titlebar" data-tauri-drag-region>
    <div class="title" data-tauri-drag-region>
      <svg class="mini-logo" viewBox="0 0 512 512" width="18" height="18" aria-hidden="true">
        <defs>
          <linearGradient id="tci-dokai-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#38BDF8" />
            <stop offset="50%" stop-color="#6366F1" />
            <stop offset="100%" stop-color="#8B5CF6" />
          </linearGradient>
        </defs>
        <path
          d="M 140 108 C 140 92.5, 152.5 80, 168 80 L 286 80 L 364 158 L 364 396 C 364 411.5, 351.5 424, 336 424 L 168 424 C 152.5 424, 140 411.5, 140 396 Z"
          fill="#0F172A"
          stroke="url(#tci-dokai-grad)"
          stroke-width="24"
          stroke-linejoin="round"
        />
        <path d="M 286 80 L 286 146 C 286 153, 291 158, 298 158 L 364 158 Z" fill="url(#tci-dokai-grad)" />
        <circle cx="346" cy="326" r="42" fill="#EC4899" />
      </svg>
      <span class="title-text">{appName} {step === 'uninstall' ? 'Uninstaller' : 'Setup'}</span>
      <span class="ver-chip">v{appVersion}</span>
    </div>
    <div class="win-controls">
      <button
        type="button"
        class="win-btn"
        aria-label="Minimize"
        onclick={() => InstallerApi.minimizeInstaller()}
      >
        ─
      </button>
      <button
        type="button"
        class="win-btn close"
        aria-label="Close"
        onclick={() => InstallerApi.exitInstaller()}
      >
        ✕
      </button>
    </div>
  </div>

  <div class="content">
    {#if step === 'welcome'}
      <div class="welcome-top">
        <div class="hero-row">
          <div class="hero-icon-wrap">
            <svg viewBox="0 0 512 512" width="44" height="44" aria-hidden="true">
              <defs>
                <linearGradient id="tci-dokai-hero" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#38BDF8" />
                  <stop offset="50%" stop-color="#6366F1" />
                  <stop offset="100%" stop-color="#8B5CF6" />
                </linearGradient>
                <linearGradient id="tci-dokai-spark" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#F472B6" />
                  <stop offset="100%" stop-color="#38BDF8" />
                </linearGradient>
              </defs>
              <path
                d="M 140 108 C 140 92.5, 152.5 80, 168 80 L 286 80 L 364 158 L 364 396 C 364 411.5, 351.5 424, 336 424 L 168 424 C 152.5 424, 140 411.5, 140 396 Z"
                fill="#131624"
                stroke="url(#tci-dokai-hero)"
                stroke-width="18"
                stroke-linejoin="round"
              />
              <path d="M 286 80 L 286 146 C 286 153, 291 158, 298 158 L 364 158 Z" fill="url(#tci-dokai-hero)" />
              <line x1="190" y1="220" x2="262" y2="220" stroke="#38BDF8" stroke-width="14" stroke-linecap="round" />
              <line x1="190" y1="268" x2="310" y2="268" stroke="#818CF8" stroke-width="14" stroke-linecap="round" />
              <line x1="190" y1="316" x2="275" y2="316" stroke="#A78BFA" stroke-width="14" stroke-linecap="round" />
              <path
                d="M 346 274 C 346 312, 358 324, 396 324 C 358 324, 346 336, 346 374 C 346 336, 334 324, 296 324 C 334 324, 346 312, 346 274 Z"
                fill="url(#tci-dokai-spark)"
              />
            </svg>
          </div>
          <div>
            <h1>
              {appName}
              {#if action === 'upgrade'}
                <span class="badge upgrade">Upgrade</span>
              {:else if action === 'repair'}
                <span class="badge">Repair</span>
              {:else}
                <span class="badge">Studio</span>
              {/if}
            </h1>
            <p class="subtitle">
              Local-First AI Technical Docs Studio · Antigravity MCP · Living Mind Maps · {publisher}
            </p>
          </div>
        </div>

        <div class="feature-pills">
          <span>🛸 Antigravity Live MCP</span>
          <span>🧠 Living Mind Maps</span>
          <span>⚡ Sandboxed Code Runner</span>
          <span>🔄 Auto-Updater</span>
        </div>

        <label class="field-label" for="dokai-install-path">Installation Directory</label>
        <div class="path-row">
          <input
            id="dokai-install-path"
            class="path-input"
            type="text"
            value={installPath}
            oninput={(e) => handlePathChange((e.target as HTMLInputElement).value)}
          />
          <button type="button" class="secondary-btn" onclick={handleBrowse}>Browse…</button>
        </div>

        {#if validation && !validation.is_valid}
          <p class="validation-err" role="alert">{validation.error_message}</p>
        {:else if validation}
          <p class="space-info">
            Free Space: {(validation.available_bytes / (1024 * 1024 * 1024)).toFixed(1)} GB · Per-user install (no admin required)
          </p>
        {/if}

        <div class="options">
          <label class="check-label">
            <input type="checkbox" bind:checked={createDesktop} />
            <span>Create Desktop shortcut</span>
          </label>
          <label class="check-label">
            <input type="checkbox" bind:checked={createStartMenu} />
            <span>Create Start Menu shortcut</span>
          </label>
          <label class="check-label">
            <input type="checkbox" bind:checked={autoLaunch} />
            <span>Launch DokAI on Windows startup</span>
          </label>
        </div>
      </div>

      <div class="actions">
        <span class="footer-note">Powered by tauri-custom-installer · Zstd SFX</span>
        <button
          type="button"
          class="primary-btn"
          disabled={validation !== null && !validation.is_valid}
          onclick={startInstallFlow}
        >
          {action === 'upgrade' ? 'Upgrade DokAI' : action === 'repair' ? 'Repair DokAI' : 'Install DokAI'}
        </button>
      </div>
    {:else if step === 'running_warning'}
      <div class="center-content" role="alert">
        <h2>{appName} is Currently Running</h2>
        <p class="subtitle">Please close active DokAI windows before applying files cleanly.</p>
        <div class="btn-row">
          <button type="button" class="secondary-btn" onclick={() => (step = 'welcome')}>Back</button>
          <button type="button" class="primary-btn" onclick={closeRunningAndInstall}>
            Close App &amp; Continue
          </button>
        </div>
      </div>
    {:else if step === 'installing'}
      <div class="center-content" aria-live="polite">
        <h2>Installing {appName} v{appVersion}… <span class="pct">{Math.round(progress.percent)}%</span></h2>
        <div class="progress-bar">
          <div class="progress-fill" style="width: {progress.percent}%"></div>
        </div>
        <p class="file-name">{progress.current_file || 'Extracting verified Zstd payload...'}</p>
        <div class="actions compact">
          <span class="footer-note">Transactional install with automatic rollback</span>
          <button type="button" class="secondary-btn" onclick={handleCancel}>Cancel</button>
        </div>
      </div>
    {:else if step === 'completed'}
      <div class="center-content">
        <div class="done-badge">✓ Ready</div>
        <h2>{appName} v{appVersion} Installed!</h2>
        <p class="subtitle">
          Installed to <code>{installPath}</code>. Connect Antigravity in one click from the title bar.
        </p>
        <label class="check-label" style="margin-bottom: 18px;">
          <input type="checkbox" bind:checked={launchAfter} />
          <span>Launch {appName} right now</span>
        </label>
        <button type="button" class="primary-btn" onclick={handleFinish}>Launch &amp; Finish</button>
      </div>
    {:else if step === 'error'}
      <div class="center-content" role="alert">
        <h2>Setup Encountered an Issue</h2>
        <p class="validation-err">{errorMessage}</p>
        <button type="button" class="secondary-btn" onclick={() => (step = 'welcome')}>Back to Setup</button>
      </div>
    {:else if step === 'uninstall'}
      <div class="center-content">
        <h2>Uninstall {appName}?</h2>
        <p class="subtitle">This removes {appName} binaries and shortcuts from {installPath}.</p>
        <label class="check-label" style="margin-bottom: 18px;">
          <input type="checkbox" bind:checked={purgeUserData} />
          <span>Also delete local workspace, DPAPI vault, and WebView2 cache</span>
        </label>
        <div class="btn-row">
          <button type="button" class="secondary-btn" onclick={() => InstallerApi.exitInstaller()}>Cancel</button>
          <button type="button" class="danger-btn" onclick={handleUninstall}>Confirm Uninstall</button>
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  .window {
    position: relative;
    width: 100vw;
    height: 100vh;
    max-width: 680px;
    max-height: 450px;
    background: #090b10;
    border: 1px solid #242a3d;
    border-radius: 16px;
    color: #f4f6fb;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-sizing: border-box;
  }

  .ambient-glow {
    position: absolute;
    inset: -80px -60px auto auto;
    width: 300px;
    height: 300px;
    background: radial-gradient(circle, rgba(99, 102, 241, 0.22) 0%, rgba(56, 189, 248, 0.06) 45%, transparent 72%);
    pointer-events: none;
  }

  .titlebar {
    position: relative;
    z-index: 2;
    height: 40px;
    background: rgba(13, 16, 24, 0.94);
    border-bottom: 1px solid #1c2233;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 14px;
  }

  .title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    font-weight: 600;
  }

  .mini-logo {
    flex-shrink: 0;
  }

  .ver-chip {
    font-size: 10.5px;
    font-weight: 600;
    color: #a5b4fc;
    background: rgba(99, 102, 241, 0.16);
    border: 1px solid rgba(99, 102, 241, 0.35);
    padding: 1px 7px;
    border-radius: 999px;
  }

  .win-controls {
    display: flex;
    gap: 4px;
  }

  .win-btn {
    background: transparent;
    border: none;
    color: #94a3b8;
    cursor: pointer;
    font-size: 13px;
    padding: 4px 8px;
    border-radius: 6px;
  }

  .win-btn:hover {
    background: #1b2234;
    color: #ffffff;
  }

  .win-btn.close:hover {
    background: rgba(239, 68, 68, 0.18);
    color: #f87171;
  }

  .content {
    position: relative;
    z-index: 2;
    flex: 1;
    padding: 20px 24px 18px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  .hero-row {
    display: flex;
    align-items: center;
    gap: 14px;
    margin-bottom: 10px;
  }

  .hero-icon-wrap {
    width: 54px;
    height: 54px;
    border-radius: 14px;
    background: linear-gradient(135deg, rgba(99, 102, 241, 0.18), rgba(56, 189, 248, 0.12));
    border: 1px solid rgba(99, 102, 241, 0.35);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  h1 {
    font-size: 21px;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  h2 {
    font-size: 18px;
    margin: 0 0 8px 0;
  }

  .pct {
    color: #818cf8;
  }

  .badge {
    font-size: 10.5px;
    font-weight: 700;
    background: rgba(99, 102, 241, 0.18);
    color: #a5b4fc;
    border: 1px solid rgba(99, 102, 241, 0.35);
    padding: 2px 8px;
    border-radius: 999px;
  }

  .badge.upgrade {
    background: rgba(16, 185, 129, 0.18);
    color: #34d399;
    border-color: rgba(16, 185, 129, 0.35);
  }

  .subtitle {
    font-size: 12px;
    color: #94a3b8;
    margin: 4px 0 0 0;
  }

  .subtitle code {
    color: #cbd5e1;
    background: #141927;
    padding: 1px 5px;
    border-radius: 4px;
  }

  .feature-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
  }

  .feature-pills span {
    font-size: 11px;
    color: #cbd5e1;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid #1e2538;
    padding: 3px 9px;
    border-radius: 999px;
  }

  .field-label {
    display: block;
    font-size: 11px;
    font-weight: 600;
    color: #94a3b8;
    margin-bottom: 5px;
  }

  .path-row {
    display: flex;
    gap: 8px;
    margin-bottom: 5px;
  }

  .path-input {
    flex: 1;
    background: #121622;
    border: 1px solid #262f46;
    color: #f8fafc;
    padding: 8px 11px;
    border-radius: 8px;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
    outline: none;
  }

  .path-input:focus {
    border-color: #6366f1;
  }

  .validation-err {
    font-size: 12px;
    color: #f87171;
    margin: 4px 0 10px 0;
  }

  .space-info {
    font-size: 11px;
    color: #64748b;
    margin: 3px 0 10px 0;
  }

  .options {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .check-label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    color: #cbd5e1;
    cursor: pointer;
  }

  .check-label input {
    accent-color: #6366f1;
  }

  .center-content {
    margin: auto 0;
  }

  .done-badge {
    display: inline-block;
    font-size: 11px;
    font-weight: 700;
    color: #34d399;
    background: rgba(16, 185, 129, 0.16);
    border: 1px solid rgba(16, 185, 129, 0.35);
    padding: 2px 10px;
    border-radius: 999px;
    margin-bottom: 10px;
  }

  .progress-bar {
    width: 100%;
    height: 11px;
    background: #151b2b;
    border: 1px solid #232c44;
    border-radius: 999px;
    overflow: hidden;
    margin: 14px 0 8px 0;
  }

  .progress-fill {
    height: 100%;
    background: linear-gradient(90deg, #38bdf8, #6366f1, #8b5cf6);
    transition: width 0.2s ease;
  }

  .file-name {
    font-size: 11px;
    font-family: 'Cascadia Code', Consolas, monospace;
    color: #94a3b8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-top: 1px solid #1b2132;
    padding-top: 12px;
  }

  .actions.compact {
    margin-top: 18px;
  }

  .footer-note {
    font-size: 11px;
    color: #64748b;
  }

  .btn-row {
    display: flex;
    gap: 10px;
    margin-top: 16px;
  }

  .secondary-btn {
    background: #141927;
    border: 1px solid #28324b;
    color: #e2e8f0;
    padding: 8px 14px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .secondary-btn:hover {
    background: #1c2438;
  }

  .primary-btn {
    background: linear-gradient(135deg, #6366f1, #7c3aed);
    color: #ffffff;
    border: none;
    padding: 9px 22px;
    border-radius: 9px;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    box-shadow: 0 6px 20px rgba(99, 102, 241, 0.3);
  }

  .primary-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .primary-btn:hover:not(:disabled) {
    filter: brightness(1.08);
  }

  .danger-btn {
    background: #dc2626;
    color: #ffffff;
    border: none;
    padding: 9px 18px;
    border-radius: 9px;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
  }

  .danger-btn:hover {
    background: #ef4444;
  }
</style>
