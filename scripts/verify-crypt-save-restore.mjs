import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const [game, level, saveStore, boundsSource] = await Promise.all([
  readFile(new URL('../src/core/Game.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/levels/LevelToyStory.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/core/SaveSlotStore.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/levels/CryptSaveRestore.ts', import.meta.url), 'utf8'),
]);
const compiledBounds = ts.transpileModule(boundsSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { isPositionInsideCryptSaveBounds } = await import(`data:text/javascript;base64,${Buffer.from(compiledBounds).toString('base64')}`);

assert.match(saveStore, /curiosityCryptEntered\?: boolean/,
  'save data accepts the crypt room state');
assert.match(game, /curiosityCryptEntered: this\.level01\.isPlayerInsideCuriosityCrypt\(\)/,
  'saving while underground records the crypt state');

const restorePuzzle = game.indexOf('this.level01.restoreCuriosityPuzzle(');
const restorePresence = game.indexOf('this.level01.restoreCryptPresence(data.curiosityCryptEntered)', restorePuzzle);
assert.ok(restorePuzzle >= 0 && restorePresence > restorePuzzle,
  'Continue restores the room after restoring its puzzle and hatch');
assert.match(level, /public restoreCryptPresence\(savedInside\?: boolean\): void/,
  'level exposes an explicit crypt restore step');
assert.match(level, /savedInside === false \? false : positionIsInsideCrypt/,
  'a stale true room flag cannot restore an unrelated surface position underground');
assert.match(level, /public isPlayerInsideCuriosityCrypt\(\): boolean \{[\s\S]*return this\.isInsideCuriosityCrypt &&[\s\S]*Math\.abs\(position\.x - this\.curiosityCryptRoomEntry\.x\)[\s\S]*Math\.abs\(position\.z - this\.curiosityCryptRoomEntry\.z\)/,
  'airborne height must not switch the active crypt ground resolver to outdoor terrain');
const gameplayBounds = level.slice(level.indexOf('public isPlayerInsideCuriosityCrypt'), level.indexOf('private getCuriosityCryptExteriorLandingPosition'));
assert.doesNotMatch(gameplayBounds, /position\.y|isPositionInsideCryptSaveBounds/,
  'the gameplay room check must not treat a high jump as leaving the crypt');
assert.match(level, /player\.mesh\.position\.copy\(this\.getCuriosityCryptExteriorLandingPosition\(\)\);[\s\S]{0,180}this\.isInsideCuriosityCrypt = false;[\s\S]{0,100}this\.restoreExteriorGroundVisibility\(\)/,
  'the real crypt exit must restore the outdoor terrain and grass sectors before fade-in');
const roomCenter = { x: -22.25, z: -40 };
assert.equal(isPositionInsideCryptSaveBounds({ x: -22.25, y: -5.9, z: -40 }, roomCenter, -5.9), true,
  'a valid chamber position remains inside on Continue');
assert.equal(isPositionInsideCryptSaveBounds({ x: -61, y: 0.2, z: -107 }, roomCenter, -5.9), false,
  'a surface return point cannot be mistaken for the underground chamber');
assert.equal(isPositionInsideCryptSaveBounds({ x: -22.25, y: 0.2, z: -40 }, roomCenter, -5.9), false,
  'surface height cannot be forced down to the crypt floor');
assert.equal(isPositionInsideCryptSaveBounds({ x: Number.NaN, y: -5.9, z: -40 }, roomCenter, -5.9), false,
  'malformed save coordinates cannot hide the outdoor world');
assert.match(level, /worldTerrainMesh\.visible = !this\.isInsideCuriosityCrypt/,
  'restore hides the outdoor terrain when the saved player is inside');
assert.match(level, /grassSectors\.forEach\(\(sector\) => \{ sector\.visible = !this\.isInsideCuriosityCrypt; \}\)/,
  'restore also hides outdoor grass underground');

console.log(JSON.stringify({ result: 'PASS', checks: 14, cryptJumpKeepsInteriorGround: true, exitRestoresTerrainAndGrass: true }));
