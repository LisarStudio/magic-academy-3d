import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/core/LevelProgression.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText;
const progression = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

assert.equal(progression.CAMPAIGN_LEVEL_COUNT, 10, 'campaign must expose the authored ten-card count');
assert.deepEqual(progression.CAMPAIGN_CARDS.map((card) => card.number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
assert.deepEqual([0, 1, 2, 3, 5, 6, 27, 999].map(progression.highestUnlockedLevel), [1, 1, 1, 2, 2, 3, 10, 10]);
assert.deepEqual([1, 2, 3, 10].map(progression.keysRequiredForLevel), [0, 3, 6, 27]);
assert.equal(progression.progressionKeyCount({ progressionKeyIds: ['n1:a', 'n1:a', 'n1:b'] }), 2, 'duplicate key IDs must not inflate campaign unlocks');
assert.equal(progression.progressionKeyCount({ collectedKeys: { key1: true, key5_pots: true, key2: false } }), 1, 'side-activity pot flags must not count as campaign keys');
assert.equal(progression.isCampaignRewardComplete(['magic-academy-3d', ...Array.from({ length: 9 }, (_, i) => `forged-${i}`)]), false, 'unimplemented levels and fabricated IDs cannot grant the campaign reward');

const completedCards = Array.from({ length: 10 }, (_, index) => ({
  number: index + 1,
  name: `Level ${index + 1}`,
  image: `level-${index + 1}.png`,
  implemented: true,
  saveId: `level-${index + 1}`,
}));
assert.equal(progression.isCampaignRewardComplete(completedCards.map((card) => card.saveId), completedCards), true, 'all implemented level completions must grant the campaign reward');
assert.equal(progression.isCampaignRewardComplete(completedCards.slice(1).map((card) => card.saveId), completedCards), false, 'missing any level completion must keep the reward locked');

console.log(JSON.stringify({ result: 'PASS', checks: 9 }, null, 2));
