import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const challenge = await readFile(new URL('../src/levels/TwinCatsChallenge.ts', import.meta.url), 'utf8');
const player = await readFile(new URL('../src/player/PlayerController.ts', import.meta.url), 'utf8');
const hud = await readFile(new URL('../src/ui/HUD.ts', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

assert.match(challenge, /new THREE\.Vector2\(38, -92\)/, 'one letter must be placed inside the abandoned cabin footprint');
assert.match(challenge, /new THREE\.Vector2\(6\.2, -43\)/, 'one letter must be placed on the walkable central temple deck');
assert.equal([...challenge.matchAll(/new THREE\.Vector2\(/g)].length, 6, 'the hunt must place all six letters across the map');
assert.match(challenge, /sin l\\u00edmite de tiempo/, 'Silvito must explicitly tell the player there is no timer');
assert.doesNotMatch(challenge, /\bSTARTING\b|\bFAILED\b|this\.elapsed|60\s*-\s*this\./, 'the challenge must not contain staged letter reveals or a countdown/failure state');
assert.match(challenge, /this\.setAllLettersVisible\(\)/, 'all prepared letters must be activated together when the challenge begins');
assert.match(challenge, /this\.letterAssetsReady = true;[\s\S]{0,220}keep every collectible hidden until the player accepts/, 'preloading must keep all letters hidden until the player accepts');
assert.match(challenge, /private beginChallenge\(\): void \{[\s\S]{0,520}this\.setAllLettersVisible\(\)/, 'all six letters must appear together when the player accepts');
assert.match(challenge, /this\.collectedLetters\.fill\(false\);[\s\S]{0,350}if \(!this\.savedCompleted && this\.letterAssetsReady && this\.challengeAccepted\) this\.setAllLettersVisible\(\)/, 'leaving an accepted challenge must restore uncollected letters around the map');
assert.match(challenge, /letter\.visible = true/, 'uncollected letters must be visible in the world');
assert.match(challenge, /this\.position\.x - point\.x, this\.position\.z - point\.y/, 'letter orientation must point to Silvito instead of implying an ordered route');
assert.doesNotMatch(challenge, /LETTER_POSITIONS\[index - 1\]/, 'letter orientation must not reference the previous letter');
assert.match(challenge, /if \(this\.collectedLetters\[index\]\) continue/, 'already collected letters must stop updating and cannot be collected twice');
assert.match(challenge, /this\.collectLetter\(index\)/, 'each letter must be collected by its own index instead of a forced sequence');
assert.match(challenge, /opacity: 0\.28/, 'letters must keep their warm visibility glow');
assert.match(hud, /\$\{count\}\/6 recuperadas/, 'the HUD must show the collected letter count');
assert.doesNotMatch(hud + html, /letter-challenge-next|Siguiente:/, 'the challenge must not show a next-letter marker');
assert.match(player, /this\.animationController\.playDoubleJump\(\)/, 'the second jump must play its authored front-flip animation');
assert.match(player, /setStaffBackFollowTorso\(true\)[\s\S]{0,120}this\.animationController\.playDoubleJump\(\)/, 'the staff must follow the torso through the double-jump flip');
assert.doesNotMatch(player, /DOUBLE_JUMP_SPIN_SECONDS|visualModel\.rotation\.y = this\.defaultVisualRotationY \+ Math\.PI \* 2/, 'the authored flip must not be stacked with a sideways 360-degree yaw');

console.log(JSON.stringify({ result: 'PASS', checks: 14, lettersVisibleTogether: true, timer: false, orderedCollection: false, authoredDoubleJumpFlip: true }, null, 2));
