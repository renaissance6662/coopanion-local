#!/usr/bin/env node
/**
 * Offline build self-check: verifies that the removed features are not reachable in the
 * active source / staged console and that the packaged app declares no TCC permissions.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = join(ROOT, 'Coopanion');
const APP = join(ROOT, 'dist', 'Coopanion.app');
const results = [];

function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || !detail ? '' : ` — ${detail}`}`);
}

function read(path) {
  return readFileSync(path, 'utf8');
}

function listHasNo(path, patterns) {
  const text = read(path);
  const hits = patterns.filter((p) => (p instanceof RegExp ? p.test(text) : text.includes(p)));
  check(`${path.replace(`${ROOT}/`, '')} clean`, hits.length === 0, hits.map(String).join(', '));
}

// 1. Deliverables and code signature
const dmg = join(ROOT, 'dist', 'Coopanion-0.2.28-mac-arm64.dmg');
const zip = join(ROOT, 'dist', 'Coopanion-0.2.28-mac-arm64.zip');
check('dmg artifact exists', existsSync(dmg) && statSync(dmg).size > 100_000_000);
check('zip artifact exists', existsSync(zip) && statSync(zip).size > 100_000_000);
check('Coopanion.app exists', existsSync(APP));
try {
  execFileSync('codesign', ['--verify', '--deep', '--strict', APP], { stdio: 'pipe' });
  check('codesign --verify --deep --strict', true);
} catch (err) {
  check('codesign --verify --deep --strict', false, String(err.stderr ?? err));
}

// 2. No permission usage descriptions in the built app
if (existsSync(APP)) {
  let plist = '';
  try {
    plist = execFileSync('plutil', ['-p', join(APP, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  } catch (err) {
    check('Info.plist readable', false, String(err));
  }
  const usage = plist.split('\n').filter((line) => line.includes('UsageDescription'));
  check('Info.plist has no privacy UsageDescription keys', usage.length === 0, usage.join(' | '));
  check('Info.plist is LSUIElement', plist.includes('"LSUIElement" => 1'));
}

// 3. Active source: removed modules and network paths
const active = [
  'app/main.cjs',
  'app/settings-preload.cjs',
  'core/companion.ts',
  'core/seed.ts',
  'core/persona.ts',
  'console/features/release.ts',
  'console/features/pet/index.ts',
  'console/advanced/features/providers/index.ts',
  'console/advanced/console-pages/host.ts',
  'console/index.ts',
  'packages/cortico-world-desktop-pet/src/world.ts',
  'packages/cortico-world-desktop-pet/src/definition.ts',
  'packages/cortico-world-desktop-pet/src/config.ts',
  'packages/cortico-world-desktop-pet/host/electron-main.cjs',
  'packages/cortico-world-desktop-pet/web/pet-app.js',
  'vendor/cortico/src/core/usage-rates.ts',
  'vendor/cortico/src/web/framework-release.ts',
];
for (const file of active) {
  const path = join(REPO, file);
  check(`active file exists: ${file}`, existsSync(path));
  if (!existsSync(path)) continue;
  const forbidden = [
    /survey\.palailab/,
    /open\.er-api/,
    /api\.github\.com\/repos\/Pal-AI-Lab\/Coopanion/,
    /releases\/latest/,
    /startUpdater/,
    /askForMediaAccess/,
    /getUserMedia/,
    /new ExtensionMarket/,
  ];
  if (file.endsWith('pet-app.js') || file.endsWith('electron-main.cjs') || file.endsWith('world.ts') || file.endsWith('definition.ts')) {
    forbidden.push(/pet_cua_/);
  }
  if (file === 'core/seed.ts') forbidden.push(/firstVendor|vendorEntry/);
  if (file.includes('usage-rates.ts') || file.includes('framework-release.ts')) forbidden.push(/fetch\s*\(/);
  listHasNo(path, forbidden);
}

// 4. Removed modules really gone
for (const gone of ['core/telemetry.ts', 'core/update-settings.ts', 'app/updater.cjs', 'packages/cortico-world-desktop-pet/web/mic.js', 'telemetry-server']) {
  check(`removed: ${gone}`, !existsSync(join(REPO, gone)));
}

// 5. Seed points to the local proxy and no computer-use / voice defaults
const seed = read(join(REPO, 'core/seed.ts'));
check('seed uses local-proxy endpoint', seed.includes("LOCAL_PROXY_ENDPOINT = 'local-proxy'") && seed.includes('http://127.0.0.1:8787/v1'));
check('seed writes no cua config', !/cua:\s*\{\s*permission/.test(seed));

// 6. Desktop pet config / world gates
const config = read(join(REPO, 'packages/cortico-world-desktop-pet/src/config.ts'));
check('PET_ACTIONS has no voice/cua', !/['"]voice['"]/.test(config.match(/export const PET_ACTIONS[^\n]+/)?.[0] ?? '') && !/['"]cua['"]/.test(config.match(/export const PET_ACTIONS[^\n]+/)?.[0] ?? ''));
check('config groups only pet and sound', config.includes('return [pet, sound];'));
check('asr and cua defaults disabled', config.includes('enabled: false,\n    serviceEnabled: false') && config.includes('cua: { ...CUA_DEFAULTS, enabled: false, risksConfirmed: false }'));
const world = read(join(REPO, 'packages/cortico-world-desktop-pet/src/world.ts'));
check('voice recognition disabled in world', /recognitionWanted\(\): boolean \{\s*return false;\s*\}/.test(world) && /micWanted\(\): boolean \{\s*return false;\s*\}/.test(world));
check('hotkey watchers disabled', world.includes('private async syncHotkey()') && world.includes('private async syncTypeKey()') && world.includes('private async syncThroughPauseKey()'));
check('voice panel removed', !world.includes("{ id: 'voice'"));
check('cua tool declarations removed', !world.includes('pet_cua_'));

// 7. Memory disabled
const persona = read(join(REPO, 'core/persona.ts'));
check('memory snapshot no-op', /snapshot\(_version: string\): void \{\}/.test(persona));
check('partner notes empty', /partnerDoc\(\): string \{\s*return '';\s*\}/.test(persona));
check('memory tools removed', /protected override tools\(\): ToolDef\[\] \{\s*return \[\];\s*\}/.test(persona));

// 8. Staged console & pet page
const consoleJs = join(REPO, 'build/console/index.js');
if (existsSync(consoleJs)) {
  listHasNo(consoleJs, [/survey\.palailab/, /open\.er-api/, /releases\/latest/, /coopanionUpdate/, /cortico-extensions/, /mountWorldExtensionDetails/]);
} else {
  check('staged console exists', false, 'run pnpm run build:cortico');
}
const petApp = join(REPO, 'packages/cortico-world-desktop-pet/web/pet-app.js');
listHasNo(petApp, [/getUserMedia/, /mediaDevices/, /createMic/, /mic\.js/, /action: 'cua'/]);

// 9. Local proxy
const proxy = join(ROOT, 'api-proxy/server.mjs');
check('api-proxy server exists', existsSync(proxy));
listHasNo(proxy, [/0\.0\.0\.0/]);
check('api-proxy binds loopback by default', /DEFAULTS = Object\.freeze\(\{[\s\S]*?host: '127\.0\.0\.1'/.test(read(proxy)));
check('api-proxy supports upstreamModel override', read(proxy).includes('upstreamModel'));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.error('Failed checks:');
  for (const f of failed) console.error(` - ${f.name}${f.detail ? `: ${f.detail}` : ''}`);
  process.exit(1);
}
