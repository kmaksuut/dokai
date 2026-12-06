#!/usr/bin/env node
/**
 * DokAI Unified Release Builder
 *
 * Produces BOTH release distribution artifacts in `./dist`:
 *   1. Custom Branded Single-File SFX Installer via `tauri-custom-installer`:
 *      `dist/DokAI-Setup-<version>-x64.exe`
 *   2. Standalone Single-File Portable Executable:
 *      `dist/DokAI-<version>-x64-portable.exe`
 *   3. Cryptographic Integrity Checksums:
 *      `dist/SHA256SUMS.txt`
 *
 * Flags:
 *   --portable-only   Build only the standalone portable `.exe` (skip SFX installer)
 *   --skip-app-build  Reuse already-built `src-tauri/target/release/dokai.exe`
 *   --allow-unpinned  Forward `--allow-unpinned` to `tci build` (for local unsigned tests)
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const portableOnly = args.has('--portable-only');
const skipAppBuild = args.has('--skip-app-build') || args.has('--skip-app');
const allowUnpinned = args.has('--allow-unpinned');
const signInstaller = args.has('--sign');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version || '0.2.0';
const distDir = path.join(ROOT, 'dist');
const exeName = process.platform === 'win32' ? 'dokai.exe' : 'dokai';
const releaseBinaryPath = path.join(ROOT, 'src-tauri', 'target', 'release', exeName);

function run(cmd, cmdArgs, cwd = ROOT) {
  const bin = process.platform === 'win32' && !cmd.includes('.') ? `${cmd}.exe` : cmd;
  console.log(`\n▶ ${cmd} ${cmdArgs.join(' ')}`);
  const res = spawnSync(bin, cmdArgs, {
    cwd,
    stdio: 'inherit',
    shell: false
  });
  if (res.error) {
    console.error(`❌ Failed to execute ${bin}: ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function main() {
  fs.mkdirSync(distDir, { recursive: true });

  // 1. Build DokAI main application (frontend + Tauri release binary)
  if (!skipAppBuild) {
    console.log(`\n=== [1/3] Building DokAI v${version} Release Binary ===`);
    // `--no-bundle` compiles the release binary cleanly without requiring NSIS/WiX locally;
    // when TAURI_SIGNING_PRIVATE_KEY is present in CI, `tci build` or `tauri build` signs updater artifacts.
    run('bun', ['run', 'tauri', 'build', '--no-bundle']);
  }

  if (!fs.existsSync(releaseBinaryPath)) {
    console.error(`❌ Release binary not found at: ${releaseBinaryPath}`);
    process.exit(1);
  }

  // 2. Package Standalone Portable `.exe`
  console.log(`\n=== [2/3] Packaging Standalone Portable Executable ===`);
  const portableFileName =
    process.platform === 'win32'
      ? `DokAI-${version}-x64-portable.exe`
      : `DokAI-${version}-portable`;
  const portableTarget = path.join(distDir, portableFileName);
  fs.copyFileSync(releaseBinaryPath, portableTarget);
  console.log(`✔ Portable executable created: dist/${portableFileName}`);

  // 3. Build Custom Branded SFX Installer via `tauri-custom-installer`
  if (!portableOnly) {
    console.log(`\n=== [3/3] Building Custom Branded SFX Installer (tauri-custom-installer) ===`);
    const installerDir = path.join(ROOT, 'installer');
    if (!fs.existsSync(path.join(installerDir, 'node_modules'))) {
      run('bun', ['install'], installerDir);
    }

    const tciArgs = ['tci', 'build', '--skip-app-build'];
    if (allowUnpinned) tciArgs.push('--allow-unpinned');
    if (signInstaller) tciArgs.push('--sign');
    run('bunx', tciArgs);
  }

  // 4. Write SHA256SUMS.txt for all release artifacts in `./dist`
  const artifacts = fs
    .readdirSync(distDir)
    .filter((f) => /\.(exe|msi|zip|tar\.gz|sig|json)$/i.test(f) && f !== 'SHA256SUMS.txt')
    .sort();

  const lines = artifacts.map((file) => {
    const fullPath = path.join(distDir, file);
    const sizeMb = (fs.statSync(fullPath).size / (1024 * 1024)).toFixed(2);
    console.log(`   • ${file} (${sizeMb} MB)`);
    return `${sha256File(fullPath)}  ${file}`;
  });

  if (lines.length > 0) {
    fs.writeFileSync(path.join(distDir, 'SHA256SUMS.txt'), lines.join('\n') + '\n', 'utf8');
    console.log(`\n✔ Checksums written to dist/SHA256SUMS.txt (${lines.length} files)`);
  }

  console.log(`\n🎉 DokAI v${version} release artifacts ready in ./dist/`);
}

main();
