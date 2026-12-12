import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.env.BUILD_DIR || 'dist';
const basePath = '/magic-academy-3d/';
const html = await readFile(join(root, 'index.html'), 'utf8');
const manifest = JSON.parse(await readFile(join(root, 'version.json'), 'utf8'));
const expectedCommit = process.env.GITHUB_SHA?.toLowerCase();

if (!html.includes(basePath)) throw new Error(`Built HTML is missing GitHub Pages base path ${basePath}`);
if (!manifest.commit || manifest.commit === 'unknown') throw new Error('Build manifest has no Git commit SHA.');
if (expectedCommit && manifest.commit !== expectedCommit) throw new Error(`Build manifest SHA ${manifest.commit} differs from ${expectedCommit}.`);
if (!manifest.buildId || !manifest.builtAtUTC || !manifest.version) throw new Error('Build manifest is missing version, build ID, or UTC timestamp.');

const bundledFiles = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css)(?:\?[^"]*)?)"/g)]
  .map((match) => match[1].split('?')[0])
  .filter((path) => path.startsWith(basePath));
if (!bundledFiles.some((path) => path.endsWith('.js'))) throw new Error('No hashed JavaScript entry was found in dist/index.html.');
if (!bundledFiles.some((path) => path.endsWith('.css'))) throw new Error('No hashed stylesheet was found in dist/index.html.');
for (const path of bundledFiles) await access(join(root, path.slice(basePath.length)));
if (!html.includes('id="studio-intro-video"')) throw new Error('The Lisar Studio intro video element is missing from the built HTML.');
if (!html.includes(`src="./assets/cinematics/lisar-studio-startup.mp4?v=${manifest.version}" autoplay muted playsinline preload="auto"`)) {
  throw new Error('The Lisar Studio intro is not configured for immediate muted autoplay in the built HTML.');
}
const entryJs = bundledFiles.find((path) => path.endsWith('.js'));
const entrySource = await readFile(join(root, entryJs.slice(basePath.length)), 'utf8');
for (const marker of ['Wukong_NoWood_DoubleJump']) {
  if (!entrySource.includes(marker)) throw new Error(`The built JavaScript entry is missing ${marker}.`);
}

const missionAssets = ['silvio', 'loki'].map((name) => `assets/npc/twin-cats/${name}.glb`);
missionAssets.push('assets/npc/twin-cats/hud-silvio-loki.png');
missionAssets.push('assets/quest/maneki_neko.png');
missionAssets.push('assets/quest/maneki_neko.glb');
missionAssets.push('assets/dialogue-huds/Silvio_Loki_Dialogue.png');
missionAssets.push('assets/dialogue-huds/Gekko_Dialogue.png');
missionAssets.push('assets/dialogue-huds/Nezha_X_Dialogue.png');
for (const letter of ['w', 'u', 'k', 'o', 'n', 'g']) {
  missionAssets.push(`assets/letter-challenge/letter-${letter}.glb`);
  missionAssets.push(`assets/letter-challenge/${letter.toUpperCase()}.png`);
  missionAssets.push(`assets/letter-challenge/hud-${letter.toUpperCase()}.png`);
}

const campaignAssets = Array.from({ length: 10 }, (_, index) => `assets/ui/level_${index + 1}_card.png`);
const storyAssets = [
  'assets/story/history_ost.mp3',
  ...Array.from({ length: 6 }, (_, index) => [
    `assets/story/pagina${index + 1}.png`,
    `assets/story/pagina${index + 1}.mp3`,
  ]).flat(),
  'assets/story/level1-to-level2/Pagina_1_nivel2.png',
  'assets/story/level1-to-level2/Pagina_1.mp3',
  'assets/story/level1-to-level2/Pagina_2_Nivel2.png',
  'assets/story/level1-to-level2/Pagina_2.mp3',
  'assets/story/level1-to-level2/pagina_3_nivel2.png',
  'assets/story/level1-to-level2/Pagina_3.mp3',
];
const compactAnimationAssets = [
  'assets/characters/wukong/idle-unarmed.json',
  'assets/characters/wukong/run-unarmed.json',
  'assets/characters/wukong/jump-unarmed.json',
  'assets/characters/wukong/idle-armed.json',
  'assets/characters/wukong/staff-attack.json',
  'assets/characters/wukong/reaction.json',
  'assets/characters/wukong/kick.json',
  'assets/characters/wukong/atack-jump.json',
  'assets/characters/wukong/double-jump.json',
  'assets/characters/wukong/fall.json',
  'assets/characters/wukong/take-item.json',
  'assets/characters/wukong/continue.json',
  'assets/characters/wukong/hard-landing.json',
  'assets/characters/wukong/dodge-back.json',
  'assets/characters/wukong/swing-to-land.json',
  'assets/characters/wukong/swing-to-land2.json',
];
const cabinAssets = ['assets/environment/wukong-chinese-high-house-lod.glb'];
const pauseAndSkyAssets = [
  'assets/ui/pause-kit/frame_9slice.svg',
  'assets/ui/pause-kit/button_idle.svg',
  'assets/ui/pause-kit/button_selected.svg',
  'assets/ui/pause-kit/panel_options.svg',
  'assets/ui/pause-kit/slider_track.svg',
  'assets/ui/pause-kit/slider_knob.svg',
  'assets/ui/pause-kit/divider.svg',
  'assets/ui/pause-kit/landscape_reference.png',
  'assets/environment/sky-cycle/wukong_sky_noche.webp',
  'assets/environment/sky-cycle/wukong_sky_dia.webp',
  'assets/environment/sky-cycle/wukong_sky_atardecer.webp',
  'assets/environment/sky-cycle/wukong_sky_amanecer.webp',
];

for (const path of [
  'assets/characters/wukong_2.0_rigged.glb',
  'assets/cinematics/optimized/wukong-intro-desktop.mp4',
  'assets/cinematics/lisar-studio-startup.mp4',
  'assets/ui/wukong-loading-background-4s.mp4',
  'assets/collectibles/teara-wukong-vida.glb',
  'assets/environment/wukong-chinese-temple-lod.bin',
  'assets/environment/wukong-chinese-temple-far-lod.bin',
  'assets/environment/chinese-pavilion-lod.bin',
  'assets/environment/wukong-chinese-croton-far-lod.bin',
  'assets/enemies/boss-crab.glb',
  'assets/ui/hud-boss-imperial.png',
  'assets/ui/boss_nezha-x_hud.png',
  'assets/ui/boss_nezha-x_hud-transparent.png',
  'assets/ui/Wukong_Tarjeta_Nivel_2.png',
  'assets/music/Silvio_OST.mp3',
  'assets/music/crab-boss-theme.mp3',
  'assets/save-slots/empty-game.glb',
  'assets/save-slots/saved-game.glb',
  ...campaignAssets,
  ...compactAnimationAssets,
  ...cabinAssets,
  ...pauseAndSkyAssets,
  ...storyAssets,
  ...missionAssets,
]) {
  await access(join(root, path));
}

console.log(JSON.stringify({
  result: 'PASS',
  version: manifest.version,
  cacheVersion: manifest.cacheVersion,
  commit: manifest.commit,
  buildId: manifest.buildId,
  builtAtUTC: manifest.builtAtUTC,
  dirtyWorkingTree: manifest.dirtyWorkingTree,
  bundledFiles,
  checkedCampaignCards: campaignAssets.length,
  checkedCompactAnimationAssets: compactAnimationAssets.length,
  checkedStoryAssets: storyAssets.length,
  checkedPauseAndSkyAssets: pauseAndSkyAssets.length,
  criticalAssets: [
    'assets/characters/wukong_2.0_rigged.glb',
    'assets/cinematics/optimized/wukong-intro-desktop.mp4',
    'assets/ui/wukong-loading-background-4s.mp4',
    'assets/collectibles/teara-wukong-vida.glb',
    'assets/environment/wukong-chinese-temple-lod.bin',
    'assets/environment/wukong-chinese-temple-far-lod.bin',
    'assets/environment/chinese-pavilion-lod.bin',
    'assets/environment/wukong-chinese-croton-far-lod.bin',
    'assets/enemies/boss-crab.glb',
    'assets/ui/hud-boss-imperial.png',
    'assets/ui/boss_nezha-x_hud.png',
    'assets/ui/boss_nezha-x_hud-transparent.png',
    'assets/music/Silvio_OST.mp3',
    'assets/music/crab-boss-theme.mp3',
    'assets/save-slots/empty-game.glb',
    'assets/save-slots/saved-game.glb',
    ...campaignAssets, ...compactAnimationAssets, ...storyAssets, ...missionAssets,
    ...cabinAssets, ...pauseAndSkyAssets,
  ].length,
}, null, 2));
