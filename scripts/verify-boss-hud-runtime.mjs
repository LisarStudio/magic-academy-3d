import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import * as THREE from 'three';

const { version: appVersion } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

// This test only uses Vite's SSR module loader. Disable HMR's WebSocket server
// so it can run beside a developer server or another runtime verifier.
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
try {
  globalThis.window = { location: { search: '', href: 'https://example.test/magic-academy-3d/' }, gameInstance: { level01: { getTerrainHeight: () => 0 } } };
  const [{ HUD }, { EnemyController }] = await Promise.all([
    vite.ssrLoadModule('/src/ui/HUD.ts'),
    vite.ssrLoadModule('/src/enemies/EnemyController.ts'),
  ]);

  const attributes = new Map();
  globalThis.document = { baseURI: 'https://example.test/magic-academy-3d/' };
  const style = () => ({
    width: '0%',
    properties: new Map(),
    setProperty(key, value) { this.properties.set(key, value); },
    getPropertyValue(key) { return this.properties.get(key) ?? ''; },
    removeProperty(key) { this.properties.delete(key); },
  });
  const fill = { style: style(), parentElement: {
    setAttribute(key, value) { attributes.set(key, value); },
    removeAttribute(key) { attributes.delete(key); },
  } };
  const mask = { style: style() };
  const frame = {
    dataset: {}, alt: 'HUD de combate de Nezha-X', src: '', onerror: null, onload: null,
    setAttribute() {}, removeAttribute() {}, getAttribute: (name) => name === 'src' ? null : null,
  };
  const panelClasses = new Set();
  const panel = {
    hidden: false,
    classList: { contains: () => false, remove(name) { panelClasses.delete(name); }, add(name) { panelClasses.add(name); } },
    querySelector: (selector) => selector === '.boss-hud-frame' ? frame : mask,
  };
  const hud = Object.create(HUD.prototype);
  hud.bossHealthPanelEl = panel;
  hud.bossHealthFillEl = fill;
  hud.bossHealthActive = true;
  hud.openBossHealthPanel();
  assert.ok(frame.src.startsWith(`https://example.test/magic-academy-3d/assets/ui/boss_nezha-x_hud-transparent.png?v=${appVersion}+`), 'boss HUD image should resolve under the site subpath with the current cache-busting app version');
  assert.equal(typeof frame.onerror, 'function', 'boss HUD image should have a path fallback');
  assert.equal(typeof frame.onload, 'function', 'boss HUD should clear its fallback once the artwork loads');
  assert.equal(frame.alt, '', 'broken-image fallback text should not be rendered over gameplay');
  frame.onerror();
  assert.ok(panelClasses.has('boss-hud-fallback'), 'boss HUD should keep a usable health bar if its artwork cannot load');

  const checkHp = (health, expectedColor) => {
    hud.updateBossHealth(health, 9);
    assert.equal(fill.style.width, `${health / 9 * 100}%`);
    assert.equal(fill.style.getPropertyValue('--boss-health-color'), expectedColor);
  };
  checkHp(9, 'rgb(54,208,95)');
  checkHp(5, 'rgb(237,218,62)');
  hud.updateBossHealth(4.5, 9);
  assert.equal(fill.style.getPropertyValue('--boss-health-color'), 'rgb(255,218,61)', '50% health should be yellow');
  checkHp(1, 'rgb(236,55,47)');
  checkHp(0, 'rgb(235,48,48)');

  const boss = new EnemyController('crab_boss', new THREE.Vector3());
  boss.health = 9;
  boss.maxHealth = 9;
  boss.state = 'STUNNED';
  boss.bossAttackPhase = 'RECOVERY';
  boss.onHealthChange = hud.updateBossHealth.bind(hud);
  boss.takeHit(undefined, 2);
  assert.equal(boss.health, 7, 'damage should change the real boss HP');
  assert.equal(fill.style.width, `${7 / 9 * 100}%`, 'boss HUD should follow the real onHealthChange event');

  const eyeMaterial = new THREE.MeshStandardMaterial({ emissive: 0xff0000, emissiveIntensity: 2.5 });
  boss.bossRedEmissionMaterials.push({ material: eyeMaterial, baseIntensity: 2.5 });
  boss.state = 'ATTACK';
  boss.bossPattern = 'SLAM';
  boss.bossAttackPhase = 'TELEGRAPH';
  for (let i = 0; i < 8; i++) boss.updateBossEyeEmission(0.1);
  assert.ok(eyeMaterial.emissiveIntensity > 2.5, 'red eye emission should rise during a dangerous attack telegraph');
  boss.bossAttackPhase = 'EXECUTE';
  for (let i = 0; i < 30; i++) boss.updateBossEyeEmission(0.1);
  assert.ok(Math.abs(eyeMaterial.emissiveIntensity - 2.5) < 0.01, 'red eye emission should return to its source intensity after windup');
  boss.meshMaterials.push(eyeMaterial);
  boss.meshMaterialEmissionBases.set(eyeMaterial, { color: new THREE.Color(0xff0000), intensity: 2.5 });
  boss.state = 'FLIPPED';
  boss.stunTimer = 1;
  boss.hitFlashTimer = 0.35;
  boss.update(0.1, new THREE.Vector3());
  assert.notEqual(eyeMaterial.emissive.getHex(), 0xff0000, 'hit flash should briefly affect the material');
  boss.update(0.3, new THREE.Vector3());
  boss.update(0.016, new THREE.Vector3());
  assert.equal(eyeMaterial.emissive.getHex(), 0xff0000, 'hit flash should restore the source eye color');
  assert.equal(eyeMaterial.emissiveIntensity, 2.5, 'hit flash should preserve source emission strength');

  const [html, css, audioSource] = await Promise.all([
    readFile('index.html', 'utf8'),
    readFile('src/style.css', 'utf8'),
    readFile('src/core/AudioManager.ts', 'utf8'),
  ]);
  const glb = await readFile('public/assets/enemies/boss-crab.glb');
  let gltfJson;
  for (let offset = 12; offset < glb.length;) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    if (type === 0x4e4f534a) gltfJson = JSON.parse(glb.toString('utf8', offset + 8, offset + 8 + length));
    offset += length + 8;
  }
  const originalRedEye = gltfJson?.materials?.find((material) =>
    material.emissiveFactor?.[0] > 0.95
    && material.emissiveFactor?.[1] < 0.02
    && material.extensions?.KHR_materials_emissive_strength?.emissiveStrength >= 2.4,
  );
  assert.ok(originalRedEye, 'boss GLB should preserve its original red emission and intensity');
  assert.ok(!html.includes('boss-health-value'), 'visible numeric boss HP markup should be absent');
  assert.match(css, /\.boss-health-track[^\n]*opacity:\s*1/, 'boss fill track should be visible');
  assert.match(css, /\.boss-health-fill[^\n]*var\(--boss-health-color/, 'solid dynamic health color should reach the fill');
  assert.match(audioSource, /public async startBossMusic\(\): Promise<void>/, 'boss music transition should be available');
  assert.doesNotMatch(audioSource, /if \(!this\.musicPrepared \|\| this\.musicMode === 'boss'\)/, 'boss transition should not be blocked by intro preload state');
  assert.match(audioSource, /this\.setMusicSource\('crabBoss'\)/, 'boss encounter should switch to its dedicated streamed track');
  assert.ok(audioSource.indexOf("this.setMusicSource('crabBoss')") < audioSource.indexOf('await this.fadeMusicTo(1, 650)'), 'boss music should switch source before its fade-in');
  assert.match(html, /class="boss-hud-frame" alt="" aria-hidden="true"/, 'boss artwork should not expose a fragile relative asset path or broken-image text before runtime path resolution');

  console.log(JSON.stringify({
    result: 'PASS',
    assertions: [
      '9/9, 5/9, 1/9 and 0/9 fill/color values',
      'real boss damage event updates the bar',
      'dangerous telegraph raises the original red emissive intensity',
      'emission returns to source intensity after windup',
      'hit flash restores the original red emissive color and strength',
      `boss GLB retains ${originalRedEye.name} red emission at ${originalRedEye.extensions.KHR_materials_emissive_strength.emissiveStrength}`,
      'numeric HP markup removed and fill visible',
      'HUD artwork is requested directly and a styled health bar survives artwork failure',
      'boss music swaps immediately and fades up without intro preparation or duplicate blob fetch',
    ],
  }, null, 2));
} finally {
  delete globalThis.window;
  delete globalThis.document;
  await vite.close();
}
