import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/core/StartupHandoff.ts', import.meta.url), 'utf8');
const menuSource = await readFile(new URL('../src/ui/MainMenu.ts', import.meta.url), 'utf8');
const gameSource = await readFile(new URL('../src/core/Game.ts', import.meta.url), 'utf8');
const weaponSource = await readFile(new URL('../src/player/WeaponConfig.ts', import.meta.url), 'utf8');
const chestSource = await readFile(new URL('../src/levels/ChestCinematic.ts', import.meta.url), 'utf8');
const htmlSource = await readFile(new URL('../index.html', import.meta.url), 'utf8');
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

assert.match(htmlSource, /id="studio-intro-video"[^>]*src="\.\/assets\/cinematics\/lisar-studio-startup\.mp4\?v=__WUKONG_RELEASE_VERSION__"[^>]*autoplay muted playsinline preload="auto" fetchpriority="high"/, 'the studio ident must begin loading and muted autoplay directly from the page markup');
assert.match(await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8'), /transformIndexHtml\(html\)[\s\S]*replaceAll\('__WUKONG_RELEASE_VERSION__', version\)/, 'the intro asset cache key must always match the package version in the current build');
assert.match(htmlSource, /id="loading-panel" class="loading-panel hidden"/, 'the preparation card must not be visible during normal first-page startup');
const startupStart = gameSource.indexOf('public async start(): Promise<void>');
const startupEnd = gameSource.indexOf('private async prepareGameplay()', startupStart);
const startup = gameSource.slice(startupStart, startupEnd);
assert.match(startup, /scheduleLoopFrame\(\)[\s\S]*prepareMusic\(\)[\s\S]*prepareIntroVideo\(\)[\s\S]*playIntro\(\)/, 'start the cinematic immediately while music and the next video prepare in the background');
assert.doesNotMatch(startup, /showMobileIntroGate|await Promise\.all\(\[musicPreparation, introVideoPreparation\]\)/, 'do not gate mobile or desktop startup on a Comenzar prompt or media readiness');
const playIntroStart = menuSource.indexOf('public async playIntro(');
const playIntroEnd = menuSource.indexOf('private async playStudioIntro()', playIntroStart);
const playIntro = menuSource.slice(playIntroStart, playIntroEnd);
assert.match(playIntro, /await this\.playStudioIntro\(\)[\s\S]*const audioStart[\s\S]*void audioStart\.then[\s\S]*await this\.startIntroVideo\(\)/, 'play the studio ident, then continue the intro without waiting for audio permission');
assert.doesNotMatch(playIntro, /showIntroStartPrompt/, 'an autoplay audio restriction must not restore the startup gate');

const transitionStart = menuSource.indexOf('private async finishTransition(): Promise<void>');
const transitionEnd = menuSource.indexOf('private async clearStartCinematicUnderLoading(', transitionStart);
assert.notEqual(transitionStart, -1, 'start transition implementation must exist');
assert.notEqual(transitionEnd, -1, 'start transition must end before cinematic cleanup helper');
const transition = menuSource.slice(transitionStart, transitionEnd);
const gameplayReady = transition.indexOf('await this.callbacks.onTransitionComplete');
const gameplayState = transition.indexOf("this.setState('Playing')");
const firstDraw = transition.indexOf('await this.callbacks.onGameplayFrameReady?.()');
const loadingReveal = transition.indexOf('await this.completeInGameLoading(this.startMode === \'continue\' ? 450 : 1100)');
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
assert.match(gameSource, /worldFloorReady[\s\S]*isGameplayWorldVisible\(\)[\s\S]*playerInScene[\s\S]*renderer\.info\.render\.calls > 0 && worldFloorReady && playerInScene/, 'keep the loading veil up until the active level floor and Wukong are in the rendered scene');
assert.match(await readFile(new URL('../src/levels/LevelToyStory.ts', import.meta.url), 'utf8'), /public isGameplayWorldVisible\(\): boolean[\s\S]*this\.cryptWalkableSurfaces\.some\(hasGeometry\)[\s\S]*this\.worldTerrainMesh/, 'validate the outdoor terrain or crypt floor for both Continue and New Game');
const beginGameplayStart = gameSource.indexOf('private beginGameplay(');
const beginGameplayEnd = gameSource.indexOf('private scheduleDeferredAnimationStreaming()', beginGameplayStart);
const beginGameplay = gameSource.slice(beginGameplayStart, beginGameplayEnd);
assert.match(beginGameplay, /this\.hud\.fadeScreenIn\(0\)/, 'clear any interrupted full-screen fade before revealing loaded gameplay');

const beginTransitionStart = menuSource.indexOf('private async beginTransition(');
const beginTransitionEnd = menuSource.indexOf('private async finishTransition()', beginTransitionStart);
assert.notEqual(beginTransitionStart, -1, 'new-game and continue transitions must exist');
assert.notEqual(beginTransitionEnd, -1, 'transition setup must end before its completion handler');
const beginTransition = menuSource.slice(beginTransitionStart, beginTransitionEnd);
assert.match(beginTransition, /if \(mode === 'new'\) this\.primeStoryMedia\(\);/, 'only New Game should prime prologue media before the transition');
assert.match(beginTransition, /if \(mode === 'continue'\)[\s\S]*this\.idleVideo\.pause\(\)[\s\S]*void this\.finishTransition\(\)[\s\S]*return;/, 'Continue must bypass the new-game transition video and enter the loading handoff immediately');
const requestStartStart = menuSource.indexOf('private requestStart(mode: StartMode): void');
const requestStartEnd = menuSource.indexOf('/** The same three-slot selector', requestStartStart);
const requestStart = menuSource.slice(requestStartStart, requestStartEnd);
assert.match(requestStart, /const slots = getSaveSlots\(\)[\s\S]*const activeSlot = getActiveSaveSlot\(\)[\s\S]*void this\.beginTransition\('continue', slotId\)/, 'Continue from the title screen must resume the active save directly without an intermediate slot picker');
assert.match(requestStart, /slots\[activeSlot\][\s\S]*slots\.reduce\(\(latestSlot/, 'when the active slot is empty, Continue must choose the newest valid save');
assert.match(menuSource, /this\.continueButton\.disabled = !canContinue;/, 'Continue must remain available while the unrelated new-game video is preparing');
assert.match(menuSource, /loadingDeadline = this\.inGameLoadingShownAt \+ minimumVisibleMs/, 'bound the loading veil by its mode-specific minimum after a real gameplay frame renders');
assert.match(menuSource, /completeInGameLoading\(this\.startMode === 'continue' \? 450 : 1100\)/, 'keep Continue loading visible immediately while avoiding an unnecessary long decorative hold on fast restores');
assert.match(menuSource, /Loading media is decorative[\s\S]*never[\s\S]*wait on metadata, decoding, or the clip's end/, 'a ready Continue save must not wait for the decorative loading movie to finish');
const loadingFinishStart = menuSource.indexOf('public async completeInGameLoading(');
const loadingFinishEnd = menuSource.indexOf('public failInGameLoading(', loadingFinishStart);
const loadingFinish = menuSource.slice(loadingFinishStart, loadingFinishEnd);
assert.doesNotMatch(loadingFinish, /await new Promise[\s\S]*addEventListener\('ended'/, 'do not wait for the decorative loading movie end event after the gameplay frame is ready');
assert.match(menuSource, /minimumDisplayRemaining = loadingDeadline - performance\.now\(\)/, 'keep a brief loading-screen handoff on fast machines');
const continueCallbackStart = gameSource.indexOf('onTransitionComplete: async (mode, slotId) =>');
const continueCallbackEnd = gameSource.indexOf('onGameplayFrameReady:', continueCallbackStart);
const continueCallback = gameSource.slice(continueCallbackStart, continueCallbackEnd);
assert.match(continueCallback, /if \(mode === 'continue'\)[\s\S]*await this\.ensureGameplayPrepared\(\);[\s\S]*else \{[\s\S]*prepareStartupHandoff\([\s\S]*this\.prepareFirstGameplayWorldAssets\(\)/, 'Continue must reuse prepared essentials without starting a second opening-camera shader warmup during save restoration');
assert.match(gameSource, /onBeginTransition: \(mode, slotId\)[\s\S]*this\.startupMode = mode[\s\S]*if \(mode === 'new'\)[\s\S]*prepareFirstGameplayWorldAssets\(\)/, 'Continue must not start optional opening-scene visual preparation when restoring a saved position');
const menuIdlePreparation = gameSource.slice(gameSource.indexOf("if (state === 'MenuIdle' && !this.startupPrefetchStarted"), gameSource.indexOf("onStartIntroMusic:"));
assert.match(menuIdlePreparation, /ensureGameplayPrepared\(\)[\s\S]*loadIntroEnvironmentAssets\(\)/, 'warm the core scene and landmarks under the title menu');
assert.doesNotMatch(menuIdlePreparation, /prepareFirstGameplayWorldAssets\(\)/, 'do not run new-game opening LOD or shader warmups during Continue prefetch');
assert.match(gameSource, /private prepareFirstGameplayWorldAssets\(\): Promise<void> \{[\s\S]*this\.startupMode === 'continue'[\s\S]*waitForInitialEnvironmentAssets\(\)[\s\S]*this\.startupMode === 'continue'\) return/, 'stop optional opening-scene warmup if Continue was selected while it was already in flight');
assert.match(continueCallback, /if \(mode === 'continue'\) this\.mainMenu\.setInGameLoadingIndeterminate\('Restaurando tu partida guardada/,'Continue must label the visible loading state while the saved world is restored');
assert.match(chestSource, /player\.obtainWeapon\('STAFF', false\)[\s\S]*player\.equipWeapon\('STAFF'\)/, 'collecting the chest staff must equip the restored back mount');
const playerSource = await readFile(new URL('../src/player/PlayerController.ts', import.meta.url), 'utf8');
assert.match(playerSource, /this\.staffBackRestPose = captureStaffBackRestPose\(backSocket\)/, 'capture the authored back mount before any temporary aerial reparenting');
assert.match(weaponSource, /backAttachment:[\s\S]{0,500}position: new THREE\.Vector3\(0\.00, 0\.12, -0\.115\)[\s\S]*rotation: new THREE\.Euler\(0\.06, -0\.08, 0\.68, 'XYZ'\)/, 'keep the staff on the back-facing side in the shoulder-to-opposite-hip pose after pickup');
assert.match(playerSource, /attachStaffBackSocket\(socket, parent, active \? null : this\.staffBackRestPose\)/, 'restore the original staff mount after the double-jump roll');
assert.match(await readFile(new URL('../src/player/StaffBackSocket.ts', import.meta.url), 'utf8'), /if \(socket\.parent !== parent\) parent\.attach\(socket\)[\s\S]*socket\.position\.copy\(restPose\.position\)[\s\S]*socket\.quaternion\.copy\(restPose\.quaternion\)[\s\S]*socket\.scale\.copy\(restPose\.scale\)/, 'socket helper must restore the original position, orientation, and scale');
assert.match(await readFile(new URL('./verify-staff-back-socket.mjs', import.meta.url), 'utf8'), /assert\.equal\(socket\.parent, torso[\s\S]*assert\.ok\(socket\.position\.distanceTo\(restPose\.position\)/, 'staff socket transform must be exercised with Three.js runtime assertions');
assert.match(playerSource, /public attachStaffToBack\(\): void \{[\s\S]*this\.setStaffBackFollowTorso\(false\)[\s\S]*this\.staffBackMesh\.visible = true/, 'equipping or collecting the staff must restore its authored back socket before showing it');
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

const storyVoiceStart = menuSource.indexOf('await voice.play();', menuSource.indexOf('const startNarration ='));
const storyVoiceEnd = menuSource.indexOf('})();', storyVoiceStart);
assert.notEqual(storyVoiceStart, -1, 'page narration playback must be awaited so delayed browser starts can be cancelled');
const storyVoicePlayback = menuSource.slice(storyVoiceStart, storyVoiceEnd);
assert.match(storyVoicePlayback, /await voice\.play\(\)[\s\S]*!this\.storyOverlay \|\| this\.storyVoice !== voice \|\| renderToken !== pageRenderToken[\s\S]*voice\.pause\(\)/, 'a narration that starts after Enter advances must immediately stop instead of speaking over later pages');
assert.match(storyVoicePlayback, /catch \(error\) \{[\s\S]*!this\.storyOverlay \|\| this\.storyVoice !== voice \|\| renderToken !== pageRenderToken[\s\S]*scheduleFallback\(\)/, 'a delayed failure from a skipped page must not install a timer on the next page');

const essentialError = new Error('essential player failed');
await assert.rejects(
  prepareStartupHandoff(async () => { throw essentialError; }, async () => {}, () => {}),
  essentialError,
  'essential preparation errors must still fail the handoff',
);

console.log(JSON.stringify({ result: 'PASS', checks: 26 }, null, 2));
