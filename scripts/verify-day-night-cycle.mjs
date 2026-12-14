import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const THREE = require('three');

const source = await readFile(new URL('../src/world/DayNightCycle.ts', import.meta.url), 'utf8');
const levelSource = await readFile(new URL('../src/levels/LevelToyStory.ts', import.meta.url), 'utf8');
const skySource = await readFile(new URL('../src/world/SkyPanoramaSystem.ts', import.meta.url), 'utf8');
const threeUrl = pathToFileURL(require.resolve('three')).href;

async function importTypeScript(text) {
  const compiled = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText.replaceAll("from 'three'", `from '${threeUrl}'`);
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

const { DayNightCycle, daylightForHour, directionForHour, lanternLevelForHour } = await importTypeScript(source);
const { skyBlendForHour } = await importTypeScript(skySource);
assert.match(levelSource, /realSecondsPerGameHour:\s*120/,
  'gameplay clock must use 120 real seconds per game hour (48 minutes per day)');

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
scene.fog = new THREE.Fog(0x000000, 1, 100);
const key = new THREE.DirectionalLight(0xffffff, 1);
const ambient = new THREE.AmbientLight(0xffffff, 1);
const cycle = new DayNightCycle(scene, key, ambient, undefined, { initialHour: 21, realSecondsPerGameHour: 120 });
assert.equal(cycle.cycleDuration, 48 * 60, 'complete day duration is exactly 48 real minutes');
assert.equal(cycle.hour, 21, 'cycle starts at 21:00');

cycle.update(1, new THREE.Vector3());
assert.ok(Math.abs(cycle.time - 0.5) < 1e-9, 'a long frame cannot advance the clock by more than half a second');
const beforePause = cycle.time;
cycle.setPaused(true);
cycle.update(0.5, new THREE.Vector3());
assert.equal(cycle.time, beforePause, 'pause freezes the clock');
cycle.setPaused(false);
cycle.update(0.5, new THREE.Vector3());
assert.ok(cycle.time > beforePause, 'unpausing resumes the clock');
cycle.setTimeScale(0);
const atZeroScale = cycle.time;
cycle.update(0.5, new THREE.Vector3());
assert.equal(cycle.time, atZeroScale, 'zero time scale also freezes the clock');

const fullDay = new DayNightCycle(new THREE.Scene(), key, ambient, undefined, { initialHour: 21, realSecondsPerGameHour: 120 });
for (let frame = 0; frame < 48 * 60 * 2; frame++) fullDay.update(0.5, new THREE.Vector3());
assert.ok(Math.abs(fullDay.hour - 21) < 1e-8,
  '48 simulated real minutes complete exactly one 24-hour cycle');

assert.ok(Math.abs(directionForHour(6).y) < 1e-9, 'sun is on the horizon at sunrise');
assert.ok(directionForHour(12).y > 0.99, 'sun reaches its highest elevation at noon');
assert.ok(Math.abs(directionForHour(18).y) < 1e-9, 'sun is on the horizon at sunset');
assert.ok(directionForHour(0).y < 0, 'sun is below the horizon at midnight');

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual}`);
near(daylightForHour(5), 0, 'night ends at 05:00');
near(daylightForHour(8), 1, 'full daylight starts at 08:00');
near(daylightForHour(17), 1, 'full daylight ends at 17:00');
near(daylightForHour(20), 0, 'night starts at 20:00');
near(lanternLevelForHour(5), 1, 'night lamps remain fully on until dawn');
near(lanternLevelForHour(6), 0.35, 'dawn lamps hold at the dawn profile');
near(lanternLevelForHour(7), 0.35, 'dawn lamp level holds through 07:00');
near(lanternLevelForHour(8), 0.1, 'day lamp level begins at 08:00');
near(lanternLevelForHour(17), 0.1, 'day lamp level holds until dusk');
near(lanternLevelForHour(18), 0.65, 'dusk lamps hold at the dusk profile');
near(lanternLevelForHour(19), 0.65, 'dusk lamp level holds through 19:00');
near(lanternLevelForHour(20), 1, 'night lamp level begins at 20:00');

const expectedSkyPairs = [
  [5, 'noche', 'amanecer'], [6, 'amanecer', 'dia'], [7, 'amanecer', 'dia'],
  [8, 'dia', 'atardecer'], [17, 'dia', 'atardecer'], [18, 'atardecer', 'noche'],
  [19, 'atardecer', 'noche'], [20, 'noche', 'amanecer'], [0, 'noche', 'amanecer'],
];
for (const [hour, from, to] of expectedSkyPairs) {
  const state = skyBlendForHour(hour);
  assert.equal(state.from, from, `sky source phase at ${hour}:00`);
  assert.equal(state.to, to, `sky destination phase at ${hour}:00`);
}

for (const [hour, expected] of [[5, 0x0b1530], [6, 0xf3a982], [7, 0xf3a982], [8, 0x6ea9e9], [17, 0x6ea9e9], [18, 0xe78065], [19, 0xe78065], [20, 0x0b1530]]) {
  cycle.setHour(hour);
  assert.equal(scene.background.getHex(), expected, `world palette changes on the same timetable at ${hour}:00`);
}

console.log(JSON.stringify({ result: 'PASS', checks: 50, dayMinutes: 48, startsAt: '21:00', pauseAndSuspensionGuard: true, skyLightingLanternBoundaries: true }));
