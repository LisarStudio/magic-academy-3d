import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/core/StartupHandoff.ts', import.meta.url), 'utf8');
const menuSource = await readFile(new URL('../src/ui/MainMenu.ts', import.meta.url), 'utf8');
const gameSource = await readFile(new URL('../src/core/Game.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { prepareStartupHandoff } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

let optionalFinished = false;
let optionalStarted = false;
const errors = [];
await prepareStartupHandoff(
  async () => {},
  async () => {
    optionalStarted = true;
    await new Promise((resolve) => setTimeout(resolve, 60));
    optionalFinished = true;
  },
  (error) => errors.push(error),
);
assert.equal(optionalStarted, true, 'optional scenery must start alongside essential preparation');
assert.equal(optionalFinished, false, 'loading handoff must not wait for optional scenery');
await new Promise((resolve) => setTimeout(resolve, 80));
assert.equal(optionalFinished, true, 'optional scenery must continue after handoff');

const optionalError = new Error('optional asset failed');
await prepareStartupHandoff(async () => {}, async () => { throw optionalError; }, (error) => errors.push(error));
assert.deepEqual(errors, [optionalError], 'optional errors must be reported without failing the handoff');

const transitionStart = menuSource.indexOf('private async finishTransition(): Promise<void>');
const transitionEnd = menuSource.indexOf('private async clearStartCinematicUnderLoading()', transitionStart);
assert.notEqual(transitionStart, -1, 'start transition implementation must exist');
assert.notEqual(transitionEnd, -1, 'start transition must end before cinematic cleanup helper');
const transition = menuSource.slice(transitionStart, transitionEnd);
const gameplayReady = transition.indexOf('await this.callbacks.onTransitionComplete');
const gameplayState = transition.indexOf("this.setState('Playing')");
const firstDraw = transition.indexOf('await this.callbacks.onGameplayFrameReady?.()');
const loadingReveal = transition.indexOf('await this.completeInGameLoading()');
assert.ok(gameplayReady >= 0 && gameplayReady < gameplayState, 'gameplay must be initialized before activating the gameplay loop');
assert.ok(gameplayState >= 0 && gameplayState < firstDraw && firstDraw < loadingReveal, 'confirm a rendered gameplay frame before lifting the loading veil');
assert.match(transition, /onGameplayFrameReady[\s\S]*failInGameLoading\(/, 'keep a visible retry state if the world never renders');

const loopStart = gameSource.indexOf('private loop(currentTime: number): void');
const loopEnd = gameSource.indexOf('private scheduleLoopFrame(): void', loopStart);
assert.notEqual(loopStart, -1, 'gameplay frame loop must exist');
assert.notEqual(loopEnd, -1, 'gameplay frame loop must end before its scheduler');
const loop = gameSource.slice(loopStart, loopEnd);
assert.match(loop, /catch \(error\)[\s\S]*Gameplay update failed; keeping the render loop alive/, 'world update failures must be caught');
assert.match(loop, /finally \{[\s\S]*this\.scheduleLoopFrame\(\)/, 'every recoverable frame must schedule another RAF');
assert.match(loop, /if \(!gameplayRendered[\s\S]*this\.sceneManager\.render\(\)/, 'try rendering independently after a failed gameplay update');
const frameWaitStart = gameSource.indexOf('private waitForFirstGameplayFrame(): Promise<void>');
const frameWaitEnd = gameSource.indexOf('private confirmGameplayFrame(): void', frameWaitStart);
assert.notEqual(frameWaitStart, -1, 'first gameplay frame wait must exist');
assert.notEqual(frameWaitEnd, -1, 'first gameplay frame confirmation must exist');
const frameWait = gameSource.slice(frameWaitStart, frameWaitEnd);
assert.doesNotMatch(frameWait, /if\s*\(renderer\.info\.render\.calls\s*>\s*0\)\s*return Promise\.resolve/, 'stale draw-call stats from the menu must not skip the fresh gameplay render');
assert.match(gameSource, /private confirmGameplayFrame\(\): void[\s\S]*renderer\.info\.render\.calls > 0[\s\S]*firstGameplayFrameWaiter/, 'only acknowledge startup after WebGL submits a fresh scene render');
const beginGameplayStart = gameSource.indexOf('private beginGameplay(');
const beginGameplayEnd = gameSource.indexOf('private scheduleDeferredAnimationStreaming()', beginGameplayStart);
const beginGameplay = gameSource.slice(beginGameplayStart, beginGameplayEnd);
assert.match(beginGameplay, /this\.hud\.fadeScreenIn\(0\)/, 'clear any interrupted full-screen fade before revealing loaded gameplay');

const beginTransitionStart = menuSource.indexOf('private async beginTransition(');
const beginTransitionEnd = menuSource.indexOf('private async finishTransition()', beginTransitionStart);
assert.notEqual(beginTransitionStart, -1, 'new-game and continue transitions must exist');
assert.notEqual(beginTransitionEnd, -1, 'transition setup must end before its completion handler');
const beginTransition = menuSource.slice(beginTransitionStart, beginTransitionEnd);
assert.match(beginTransition, /if \(mode === 'new'\) this\.primeStoryMedia\(\);\s*else this\.primeLevelTransitionMedia\(\)/, 'new-game gesture must prime prologue media while continue primes level-transition clips');
const prologuePrimeStart = menuSource.indexOf('private primeStoryMedia(): void');
const prologuePrimeEnd = menuSource.indexOf('private primeStorySoundtrack(): void', prologuePrimeStart);
const prologuePrime = menuSource.slice(prologuePrimeStart, prologuePrimeEnd);
assert.match(prologuePrime, /for \(const page of \[1, 2, 3, 5\][\s\S]*voice\.volume = 0;[\s\S]*voice\.muted = true[\s\S]*voice\.play\(\)/, 'silently unlock only the four clips in the prologue');
assert.match(prologuePrime, /if \(this\.storyVoice === voice\) return/, 'a late primer must not pause a narration clip already in use');
const transitionPrimeStart = menuSource.indexOf('private primeLevelTransitionMedia(): void');
const transitionPrimeEnd = menuSource.indexOf('private primeStoryMedia(): void', transitionPrimeStart);
const transitionPrime = menuSource.slice(transitionPrimeStart, transitionPrimeEnd);
assert.match(transitionPrime, /voice\.volume = 0;[\s\S]*voice\.muted = true[\s\S]*if \(this\.storyVoice === voice\) return/, 'later-level clips must also be primed silently without interrupting active narration');
const soundtrackPrimeStart = menuSource.indexOf('private primeStorySoundtrack(): void');
const soundtrackPrimeEnd = menuSource.indexOf('private async fadeStoryMusic(', soundtrackPrimeStart);
const soundtrackPrime = menuSource.slice(soundtrackPrimeStart, soundtrackPrimeEnd);
assert.match(soundtrackPrime, /music\.volume = 0;[\s\S]*music\.muted = true[\s\S]*if \(this\.storyOverlay\) return[\s\S]*music\.pause\(\)/, 'a delayed soundtrack primer must not stop the live story music');

const essentialError = new Error('essential player failed');
await assert.rejects(
  prepareStartupHandoff(async () => { throw essentialError; }, async () => {}, () => {}),
  essentialError,
  'essential preparation errors must still fail the handoff',
);

console.log(JSON.stringify({ result: 'PASS', checks: 15 }, null, 2));
