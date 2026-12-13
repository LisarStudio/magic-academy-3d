import { access, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';

const require = createRequire(import.meta.url);
const { extractFile, listPackage } = require('@electron/asar');
const outputDir = process.argv[2];
if (!outputDir) throw new Error('Usage: node scripts/verify-desktop-package.mjs <electron-builder output directory or win-unpacked folder>');

const unpackedOnly = basename(outputDir).toLowerCase() === 'win-unpacked';
const releaseDir = outputDir;
const appDir = unpackedOnly ? outputDir : join(releaseDir, 'win-unpacked');
const asarPath = join(appDir, 'resources', 'app.asar');
const executablePath = join(appDir, 'Wukong.exe');
const setupPath = join(releaseDir, 'Wukong_Setup.exe');
const portablePath = join(releaseDir, 'Wukong_Portable.exe');
for (const path of [asarPath, executablePath]) await access(path);
let setup = null;
try { await access(setupPath); setup = await stat(setupPath); } catch { /* An unpacked-folder check doesn't require an installer. */ }
let portable = null;
try { await access(portablePath); portable = await stat(portablePath); } catch { /* Installer-only release. */ }
if (!unpackedOnly && !setup) throw new Error(`Release output is missing the Windows installer: ${setupPath}`);

const files = new Set(listPackage(asarPath).map((path) => path.replaceAll('\\', '/').replace(/^\//, '')));
const bundledPackage = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'));
const bundledVersion = JSON.parse(extractFile(asarPath, 'dist-desktop/version.json').toString('utf8'));
const bundledHtml = extractFile(asarPath, 'dist-desktop/index.html').toString('utf8');
if (bundledPackage.version !== bundledVersion.version) {
  throw new Error(`Packaged app version ${bundledPackage.version} differs from its desktop build ${bundledVersion.version}.`);
}
if (!bundledHtml.includes(`src="./assets/cinematics/lisar-studio-startup.mp4?v=${bundledVersion.version}" autoplay muted playsinline preload="auto"`)) {
  throw new Error('Packaged desktop HTML does not start the Lisar Studio ident immediately.');
}
if (!bundledHtml.includes('id="loading-panel" class="loading-panel hidden"')) {
  throw new Error('Packaged desktop HTML still shows the startup preparation card.');
}
const requiredAssets = [
  ...Array.from({ length: 10 }, (_, index) => `dist-desktop/assets/ui/level_${index + 1}_card.png`),
  'dist-desktop/assets/ui/boss_nezha-x_hud-transparent.png',
  'dist-desktop/assets/music/crab-boss-theme.mp3',
  'dist-desktop/assets/story/history_ost.mp3',
  'dist-desktop/assets/ui/wukong-loading-background-4s.mp4',
  'dist-desktop/assets/cinematics/lisar-studio-startup.mp4',
  ...Array.from({ length: 6 }, (_, index) => [
    `dist-desktop/assets/story/pagina${index + 1}.png`,
    `dist-desktop/assets/story/pagina${index + 1}.mp3`,
  ]).flat(),
  'dist-desktop/assets/environment/wukong-grass-clumps-lod-textured-medium-lod.bin',
  'dist-desktop/assets/environment/wukong-grass-clumps-lod-textured-far-lod.bin',
  'dist-desktop/assets/environment/wukong-chinese-croton-lod.bin',
  'dist-desktop/assets/environment/wukong-chinese-croton-far-lod.bin',
  'dist-desktop/assets/environment/wukong-pinus-lod.bin',
  'dist-desktop/assets/environment/wukong-chinese-temple-lod.bin',
  'dist-desktop/assets/environment/wukong-chinese-temple-far-lod.bin',
  'dist-desktop/assets/environment/chinese-pavilion-lod.bin',
  ...[
    'idle-unarmed', 'run-unarmed', 'jump-unarmed', 'idle-armed', 'staff-attack',
    'reaction', 'kick', 'atack-jump', 'double-jump', 'fall', 'take-item', 'continue',
    'hard-landing', 'dodge-back', 'swing-to-land', 'swing-to-land2',
  ].map((name) => `dist-desktop/assets/characters/wukong/${name}.json`),
];
const missingAssets = requiredAssets.filter((path) => !files.has(path));
if (missingAssets.length) throw new Error(`Packaged app.asar is missing: ${missingAssets.join(', ')}`);

if ((setup && setup.size < 100_000_000) || (portable && portable.size < 100_000_000)) {
  throw new Error(`Unexpectedly small installer/package: setup=${setup.size}, portable=${portable?.size ?? 'not built'}`);
}

console.log(JSON.stringify({
  result: 'PASS',
  packagedFiles: files.size,
  checkedAssets: requiredAssets.length,
  version: bundledPackage.version,
  packageMode: unpackedOnly ? 'unpacked-folder' : 'release-output',
  setupBytes: setup?.size ?? null,
  portableBytes: portable?.size ?? null,
}, null, 2));
