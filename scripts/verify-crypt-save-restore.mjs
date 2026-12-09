import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [game, level, saveStore] = await Promise.all([
  readFile(new URL('../src/core/Game.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/levels/LevelToyStory.ts', import.meta.url), 'utf8'),
  readFile(new URL('../src/core/SaveSlotStore.ts', import.meta.url), 'utf8'),
]);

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
assert.match(level, /legacySaveLooksUnderground[\s\S]*savedInside \?\? legacySaveLooksUnderground/,
  'old saves infer underground state from the authored crypt floor');
assert.match(level, /worldTerrainMesh\.visible = !this\.isInsideCuriosityCrypt/,
  'restore hides the outdoor terrain when the saved player is inside');
assert.match(level, /grassSectors\.forEach\(\(sector\) => \{ sector\.visible = !this\.isInsideCuriosityCrypt; \}\)/,
  'restore also hides outdoor grass underground');

console.log(JSON.stringify({ result: 'PASS', checks: 7 }));
