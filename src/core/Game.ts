import * as THREE from 'three';
import { SceneManager } from './SceneManager';
import { InputManager } from './InputManager';
import { AudioManager } from './AudioManager';
import { AssetManager } from './AssetManager';
import { PlayerController } from '../player/PlayerController';
import { AnimationController } from '../player/AnimationController';
import { CameraController } from '../camera/CameraController';
import { CinematicCamera } from '../camera/CinematicCamera';
import { CinematicManager } from '../cinematics/CinematicManager';
import { SpellSystem } from '../spells/SpellSystem';
import { CheckpointManager } from '../world/CheckpointManager';
import { CollectibleSystem } from '../collectibles/CollectibleSystem';
import { HUD } from '../ui/HUD';
import { SubtitleSystem } from '../ui/SubtitleSystem';
import type { LevelToyStory } from '../levels/LevelToyStory';
import { EquipmentViewer } from '../ui/EquipmentViewer';
import { MobileTouchControls } from '../ui/MobileTouchControls';
import { MainMenu, type MenuState, type StartMode } from '../ui/MainMenu';
import { isLowPowerDevice, isMobileDevice, renderPixelRatio } from './DevicePerformance';
import { RuntimeDiagnostics } from './RuntimeDiagnostics';
import { prepareStartupHandoff } from './StartupHandoff';
import { warmVisibleSceneShaders } from './SceneShaderWarmup';
import { getActiveSaveSlot, getSaveSlots, setSaveSlot, type SaveData } from './SaveSlotStore';
import { CAMPAIGN_CARDS, CAMPAIGN_LEVEL_COUNT, highestUnlockedLevel, isCampaignRewardComplete } from './LevelProgression';
import { LEVEL_PROGRESS_KEY_IDS } from '../collectibles/KeyAssetCatalog';
import { getSaveProgress } from './GameProgress';

export class Game {
  private sceneManager: SceneManager;
  private diagnostics: RuntimeDiagnostics;
  private inputManager: InputManager;
  private audioManager: AudioManager;
  private assetManager: AssetManager;
  private mainMenu: MainMenu;
  private menuState: MenuState = 'Loading';
  private hud: HUD;
  private subtitleSystem: SubtitleSystem;

  private player!: PlayerController;
  private animationController!: AnimationController;
  private cameraController!: CameraController;
  private cinematicCamera!: CinematicCamera;
  private cinematicManager!: CinematicManager;
  private spellSystem!: SpellSystem;
  private checkpointManager!: CheckpointManager;
  private collectibleSystem!: CollectibleSystem;
  private level01!: LevelToyStory;

  private lastFrameTime = 0;
  private frameCount = 0;
  private lastFpsCalcTime = 0;
  private currentFps = 60;
  private isPaused = false;
  private renderQuality = 1;
  private gameplayPrepared = false;
  private gameplayPreparation: Promise<void> | null = null;
  private startupMode: 'new' | 'continue' | null = null;
  private firstGameplayWorldAssetsPreparation: Promise<void> | null = null;
  private staffVisualWarmup: Promise<void> | null = null;
  private startupPrefetchStarted = false;
  private grassStreamingScheduled = false;
  private deferredAnimationStreamingScheduled = false;
  private pendingSaveTimer: number | null = null;
  private pendingSaveUsesIdleCallback = false;
  private activeSaveSlot = getActiveSaveSlot();
  private playTimeBaseSeconds = 0;
  private sessionPlayTimeSeconds = 0;
  private frameTimeAverageMs = 16.67;
  private renderScale = 1;
  private performanceSampleElapsed = 0;
  private performanceAdjustCooldown = 0;
  private fastFrameSeconds = 0;
  private sustainedSlowFrameSeconds = 0;
  private sustainedFastFrameSeconds = 0;
  private adaptiveGrassReduced = false;
  private adaptiveShadowsDisabled = false;
  private loopFrameScheduled = false;
  private loopFailureReported = false;
  private firstGameplayFrameWaiter: (() => void) | null = null;
  private contextRestoreHandler: (() => void) | null = null;
  private gameOverActive = false;
  private gameOverElapsed = 0;
  private gameOverSpot: THREE.SpotLight | null = null;
  private gameOverTarget = new THREE.Object3D();
  private attackInputHeld = false;
  private staffChargeStartedAt = 0;
  private staffChargeActive = false;
  private pendingStaffDamageMultiplier = 1;
  private continueAllKeysPromptPending = false;
  private continueAllKeysPromptElapsed = 0;
  private suppressProgressWrites = false;
  private pauseProgressTransitionActive = false;
  private exitBridgePromptActive = false;
  private exitCinematicActive = false;
  private keyLevelExitActive = false;
  private progressionKeyIds = new Set<string>();
  private completedLevelIds = new Set<string>();
  private level1ToLevel2StorySeen = false;
  private level1ToLevel2StoryFlow: Promise<void> | null = null;
  private pendingLevelUnlocks = new Set<number>();

  constructor(canvas: HTMLCanvasElement) {
    this.sceneManager = new SceneManager(canvas);
    // Start every platform with GPU headroom instead of giving the first
    // gameplay frame full native resolution while shaders and materials are
    // being initialized. Sustained headroom raises scale gradually to 1x.
    // This particularly avoids a first-second resolution drop on discrete
    // GPUs, where the shader compilation burst arrives before the adaptive
    // controller has enough frame samples.
    this.renderScale = isMobileDevice() ? 0.84 : 0.82;
    this.adaptiveShadowsDisabled = this.sceneManager.integratedGraphics;
    this.applyRenderResolution();
    this.diagnostics = new RuntimeDiagnostics();
    this.diagnostics.attachRenderer(canvas);
    window.addEventListener('pagehide', () => {
      if (this.pendingSaveTimer === null || !this.gameplayPrepared) return;
      this.saveGameNow(false);
    });
    canvas.addEventListener('webglcontextlost', () => {
      this.loopFrameScheduled = false;
    });
    this.contextRestoreHandler = () => {
      this.lastFrameTime = performance.now();
      this.scheduleLoopFrame();
    };
    canvas.addEventListener('webglcontextrestored', this.contextRestoreHandler);
    document.addEventListener('visibilitychange', () => {
      this.lastFrameTime = performance.now();
      if (!document.hidden) this.scheduleLoopFrame();
    });
    this.inputManager = new InputManager(canvas);
    this.audioManager = new AudioManager();
    this.assetManager = new AssetManager();
    this.hud = new HUD();
    this.subtitleSystem = new SubtitleSystem();
    document.getElementById('debug-build-version')!.textContent = `Reino Celestial · v${__APP_VERSION__.split('+')[0]}`;
    document.getElementById('debug-build-time')!.textContent = __BUILD_TIME_UTC__;
    document.getElementById('debug-build-commit')!.textContent = __BUILD_COMMIT__;
    document.getElementById('debug-build-env')!.textContent = import.meta.env.DEV ? 'desarrollo' : 'producción';

    this.mainMenu = new MainMenu({
      onStateChange: (state) => {
        this.diagnostics.recordTransition(this.menuState, state);
        this.menuState = state;
        if (state !== 'Playing') {
          this.hud.hideBossHealth();
          this.level01?.cancelLetterChallenge();
        }
        if (state === 'MenuIdle') this.startupMode = null;
        // Warm the playable scene and its visible landmarks beneath the menu.
        // Keep opening-camera LOD generation and shader compilation out of
        // this shared path: Continue can restore anywhere in the world, and
        // those new-game-only passes used to compete with saved-world restore.
        if (state === 'MenuIdle' && !this.startupPrefetchStarted && !this.gameplayPrepared) {
          this.startupPrefetchStarted = true;
          void this.ensureGameplayPrepared()
            .then(() => this.level01?.loadIntroEnvironmentAssets())
            .catch((error: unknown) => {
              this.startupPrefetchStarted = false;
              console.error('[Game] Could not prefetch the playable scene during menu idle:', error);
            });
        }
      },
      onStartIntroMusic: () => this.audioManager.startIntroMusic(),
      onBeginTransition: (mode, slotId) => {
        this.startupMode = mode;
        this.activeSaveSlot = slotId;
        this.hud.hideBossHealth();
        this.audioManager.resume();
        this.inputManager.resetInputs();
        // Keep the pointer available for the story and transition controls.
        // Gameplay captures it on the first direct click over the canvas.
        this.inputManager.exitPointerLock();
        // Start building the first playable level on the New Game click,
        // before the transition movie and story. If the player advances the
        // story quickly, this earlier head start keeps the loading handoff
        // from beginning with the expensive work still queued.
        void this.ensureGameplayPrepared().catch((error: unknown) => {
          console.error('[Game] Gameplay preparation failed after starting a new game:', error);
        });
        if (mode === 'new') {
          void this.ensureGameplayPrepared().then(() => this.prepareFirstGameplayWorldAssets()).catch((error: unknown) => {
            console.error('[Game] First-level visual preparation failed during the transition:', error);
          });
        }
      },
      onTransitionVideoReady: () => {
        // Prepare new and continued games beneath their transition video and
        // story so the final loading animation only covers the remaining work.
        void this.ensureGameplayPrepared().catch((error: unknown) => {
          console.error('[Game] Gameplay preparation failed during the start cinematic:', error);
        });
        void this.ensureGameplayPrepared().then(() => this.prepareFirstGameplayWorldAssets()).catch((error: unknown) => {
          console.error('[Game] First-level visual preparation failed during the start cinematic:', error);
        });
      },
      onNarrativeStart: () => this.audioManager.fadeOutForNarrative(),
      onIntroPrologueStart: () => {
        const startedAt = performance.now();
        this.mainMenu.primeInGameLoadingAnimation();
        void this.ensureGameplayPrepared().then(() => {
          void this.prepareFirstGameplayWorldAssets().catch((error: unknown) => {
            console.error('[Game] First-level visual preparation failed during the story prologue:', error);
          });
          console.info('[StartupPerf] First level prepared during the story prologue', {
            durationMs: +(performance.now() - startedAt).toFixed(1),
          });
        }).catch((error: unknown) => {
          console.error('[Game] Gameplay preparation failed during the story prologue:', error);
        });
      },
      onTransitionComplete: async (mode, slotId) => {
        const handoffStartedAt = performance.now();
        if (mode === 'continue') this.mainMenu.setInGameLoadingIndeterminate('Restaurando tu partida guardada…');
        // Keep the gameplay score audible under the original loading screen,
        // rather than starting it only after the level has finished preparing.
        this.audioManager.startGameplayMusic();
        // Trees, grass instances, and distant landmarks are presentation-only:
        // their network/GLTF decode and placement can take far longer than the
        // loading movie on slower PCs. They have already been warming beneath
        // the story; if a player skips it, keep them streaming in the
        // background instead of trapping the player on the loading card.
        if (mode === 'continue') {
          // The title menu has already been warming the opening scene in the
          // background. Do not launch another opening-camera shader/LOD pass
          // while a saved position is being restored; it can compete with the
          // first visible frame, and that camera pose is unrelated to the save.
          await this.ensureGameplayPrepared();
        } else {
          await prepareStartupHandoff(
            async () => {
              await this.ensureGameplayPrepared();
            },
            () => this.prepareFirstGameplayWorldAssets(),
            (error) => console.error('[Game] Optional first-level scenery preparation failed:', error),
          );
        }
        console.info('[StartupPerf] In-game loading wait after story', {
          durationMs: +(performance.now() - handoffStartedAt).toFixed(1),
          optionalScenery: 'streaming in background',
        });
        if (mode === 'continue') {
          this.suppressProgressWrites = true;
          let loaded = false;
          try { loaded = this.loadGame(slotId, true); }
          finally { this.suppressProgressWrites = false; }
          if (!loaded) throw new Error(`No se pudo restaurar la partida ${slotId + 1}.`);
          const save = getSaveSlots()[slotId];
          if (!save) throw new Error(`La ranura ${slotId + 1} dejó de estar disponible.`);
          // Continue resumes the saved slot directly after loading. The
          // progress-review presentation is reserved for level exits.
          this.beginGameplay(mode, slotId, true);
        } else this.beginGameplay(mode, slotId);
        // Do not synchronously draw the full level here. The first WebGL
        // submission compiles every visible environment material and can
        // monopolize the main thread for many seconds on software or mobile
        // GPUs, freezing the loading video and its progress bar. The normal
        // gameplay RAF renders after MainMenu removes the loading veil.
      },
      onGameplayFrameReady: () => this.waitForFirstGameplayFrame(),
      onSaveSlotAction: (mode, slotId) => {
        try {
          if (mode === 'save') {
            this.saveGameNow(false, slotId);
            this.subtitleSystem.show('Guardado', `Partida ${slotId + 1} guardada correctamente.`);
            return true;
          }
          this.activeSaveSlot = slotId;
          const loaded = this.loadGame(slotId);
          if (loaded) this.setPauseContext('Partida cargada', `Se restauró la Partida ${slotId + 1}.`);
          return loaded;
        } catch (error) {
          console.error('[SaveSystem] Slot action failed:', error);
          return false;
        }
      },
      onSaveSlotClosed: () => {
        if (this.menuState === 'Playing' && this.isPaused) this.showPausePanel('home');
      },
      onPreferences: ({ music, effects, quality }) => {
        this.audioManager.setMusicVolume(music);
        this.audioManager.setSFXVolume(effects);
        this.renderQuality = quality;
        this.level01?.setGrassQuality(this.adaptiveGrassReduced ? Math.min(quality, 0.65) : quality);
        this.applyRenderResolution();
        this.sceneManager.renderer.setSize(window.innerWidth, window.innerHeight);
      },
      onSelect: () => this.audioManager.playMenuSelect(),
      onProgressCoinTick: (index) => this.audioManager.playProgressCoinTick(index),
      consumeLevelUnlockAnimation: (level) => this.consumeLevelUnlockAnimation(level),
      onReturnToMenu: () => { void this.audioManager.startIntroMusic(); }
    });
    this.assetManager.onProgress = (loaded, total, url) => this.mainMenu.setInGameLoadingProgress(loaded, total, url, 'Cargando a Wukong');

    this.initUIListeners();
  }

  public async start(): Promise<void> {
    console.log('[Game] Initializing 3D Magic Academy Vertical Slice...');
    // Show Lisar Studio's muted ident immediately; do not gate it on music,
    // intro buffering, or a mobile-only "Comenzar" interaction. Prepare audio
    // and the following cinematic in parallel, behind the ident itself.
    this.lastFrameTime = performance.now();
    this.scheduleLoopFrame();
    void this.audioManager.prepareMusic().catch((error: unknown) => {
      console.warn('[Game] Music preparation continues after the studio ident:', error);
    });
    void this.mainMenu.prepareIntroVideo().catch((error: unknown) => {
      console.error('[Game] Intro video preparation failed:', error);
    });
    void this.mainMenu.playIntro();

    // The first-level scene is prefetched during menu idle time, then kept warm
    // under the start cinematic and story if preparation is still in progress.
  }

  private async prepareGameplay(): Promise<void> {
    if (this.gameplayPrepared) return;
    const preparationStartedAt = performance.now();
    // 1. Load Player Model (GLB or Procedural Fallback)
    const playerLoadStartedAt = performance.now();
    const playerData = await this.assetManager.loadPlayerModel();
    console.info('[Startup] Wukong ready', {
      durationMs: +(performance.now() - playerLoadStartedAt).toFixed(1),
      clips: playerData.clips.length,
      idleAvailable: playerData.clips.some((clip) => clip.name === 'Idle_Unarmed' || clip.name === 'Idle_Armed'),
      runAvailable: playerData.clips.some((clip) => clip.name === 'Run_Unarmed' || clip.name === 'Run_Armed'),
    });
    // 2. Apply the first idle pose before the model becomes renderable. The
    // bind pose is a T-pose on this rig, so adding it to the scene first caused
    // the spawn flash users reported on slower devices.
    this.animationController = new AnimationController(playerData.model, playerData.clips);
    this.sceneManager.scene.add(playerData.model);
    this.player = new PlayerController(playerData.model as THREE.Group, this.animationController, playerData.staffModel);
    this.player.isControlsLocked = true;
    this.player.isMovementLocked = true;
    this.player.onLivesChange = (lives) => this.hud.setLives(lives);
    this.player.onStaminaChange = (value, max, visible) => this.hud.setStamina(value, max, visible);
    this.hud.setStamina(this.player.stamina, 100, false);
    this.player.onGameOver = () => this.enterGameOver();
    this.player.onAbyssRespawn = () => this.checkpointManager?.getActiveCheckpointPosition();
    this.inputManager.onPlayerCommand = () => this.player?.interruptHitReactionForCommand(this.inputManager);
    // Interactions are valid during an attack animation. The HUD prompt and
    // world triggers remain gated by locks/pause, while combat's separate
    // canAttack gate continues to reject attacks during one-shots.
    this.inputManager.canInteract = () => this.menuState === 'Playing' && !this.isPaused && !!this.player &&
      !this.player.isControlsLocked && !this.player.isMovementLocked;
    this.inputManager.canAttack = () => this.canUseGameplayActions();

    this.inputManager.onAttackPress = () => this.beginAttackInput();
    this.inputManager.onAttackRelease = () => this.finishAttackInput();

    // Register the defeat spotlight before scene shader preparation. Adding a
    // new light at the moment of death changes Three.js light defines and can
    // trigger a costly material recompile on desktop and mobile GPUs.
    this.gameOverSpot = new THREE.SpotLight(0xffe0a4, 0, 24, Math.PI / 5, 0.62, 1.5);
    this.gameOverSpot.name = 'game_over_prepared_spotlight';
    this.gameOverSpot.castShadow = false;
    this.gameOverSpot.target = this.gameOverTarget;
    this.sceneManager.scene.add(this.gameOverSpot, this.gameOverTarget);

    // 3. Setup Cameras
    this.cameraController = new CameraController(this.sceneManager.camera);
    this.cinematicCamera = new CinematicCamera(this.sceneManager.camera);

    // 4. Setup Managers
    this.cinematicManager = new CinematicManager(
      this.cinematicCamera,
      this.cameraController,
      this.player,
      this.subtitleSystem,
      this.audioManager
    );

    this.spellSystem = new SpellSystem(this.sceneManager.scene, this.audioManager);
    this.checkpointManager = new CheckpointManager();
    this.collectibleSystem = new CollectibleSystem(this.sceneManager.scene, this.audioManager);

    // 5. Setup Level Toy Story
    // Keep the map, scenery and hazard systems out of the initial mobile
    // bootstrap bundle. They load only after the intro frame and hero assets.
    const { LevelToyStory: LevelConstructor } = await import('../levels/LevelToyStory');
    this.level01 = new LevelConstructor(
      this.sceneManager,
      this.cameraController,
      this.player,
      this.inputManager,
      this.spellSystem,
      this.checkpointManager,
      this.collectibleSystem,
      this.subtitleSystem,
      this.audioManager,
      (loaded, total, url) => this.mainMenu.setInGameLoadingProgress(loaded, total, url, 'Cargando el templo')
    );
    this.level01.setGrassQuality(this.renderQuality);

    // The continue pose is presentation-only. Do not hold the first playable
    // frame for another multi-megabyte FBX download and retarget pass.
    const levelInitializationStartedAt = performance.now();
    await this.level01.init();
    console.info('[StartupPerf] Level initialization ready', {
      durationMs: +(performance.now() - levelInitializationStartedAt).toFixed(1),
      totalMs: +(performance.now() - preparationStartedAt).toFixed(1),
    });

    // Optional animation batches are scheduled after gameplay stabilizes;
    // parsing and retargeting them alongside the first visible frames caused
    // CPU spikes on PCs with limited headroom.

    // Support clips are presentation polish, not a prerequisite for control.
    // Their compact versions normally finish under the story; if a file is
    // absent, the optional legacy fallback must never hold the loading screen.

    // Focus camera on target AFTER the level is initialized and player is spawned at Checkpoint 0!
    this.cameraController.setTarget(this.player.mesh);
    this.cameraController.snapBehindTarget(true);

    // Do not await a separate shader warmup here: on some Electron/GPU driver
    // combinations compileAsync can remain pending even after the level is
    // ready. The covered scene render at the handoff compiles visible shaders.

    // 6. Bind Player & HUD Status Callbacks
    this.player.onHealthChange = (hp, maxHp) => this.hud.setHealth(hp, maxHp);
    this.hud.setLives(this.player.lives);
    this.hud.mobileControls = new MobileTouchControls(this.inputManager);
    this.hud.equipmentViewer = new EquipmentViewer(this.player, this.level01);

    this.spellSystem.onCollectStaffCallback = () => {
      this.player.equipStaff();
      this.subtitleSystem.show('Báculo Mágico', '¡Has encontrado el Báculo Mágico en el cofre! Hechizos desbloqueados.');
    };

    // Bind Pause Menu Save / Load buttons
    document.getElementById('btn-save-game')?.addEventListener('click', () => this.mainMenu.openSaveSlots('save'));
    document.getElementById('btn-load-game')?.addEventListener('click', () => this.mainMenu.openSaveSlots('load'));

    // 7. Bind Input Actions
    this.inputManager.onLeftClick = () => {
      if (!this.canUseGameplayActions()) return;
      if (!this.player.isGrounded) {
        this.performAirAttack();
        return;
      }

      if (!this.player.isArmed()) {
        // Unarmed: Execute martial arts kick attack
        this.inputManager.onKick?.();
        return;
      }

      // Armed with staff: Execute sacred bo staff attack swing
      this.player.isAttacking = true;
      
      // Align player character rotation towards camera forward / target direction when starting attack
      const rawDir = this.cameraController.getForwardVector();
      const targetRot = Math.atan2(rawDir.x, rawDir.z);
      this.player.mesh.rotation.y = targetRot;

      // Switch weapon socket: Back -> Hand
      this.player.attachStaffToHand();
      this.player.triggerAttackAura();
      
      // Play atack_wood (atack_wood.glb) animation.
      this.animationController.playAtackWood(
        // OnCastAtMarker callback — exact moment of physical staff swing impact
        () => {
          this.audioManager.playAttackGrunt(); // Energetic hero strike shout & impact
          const playerPos = this.player.mesh.position;
          const forwardDir = new THREE.Vector3(0, 0, 1).applyQuaternion(this.player.mesh.quaternion);

          // 1. Physical Melee Hit Test against Enemies (within 3.0m in front cone)
          this.level01.enemies.forEach(enemy => {
            if (enemy.isAlive() && enemy.isBossVulnerable) {
              const enemyPos = enemy.getPosition();
              const dist = enemy.id === 'crab_boss' ? enemy.distanceToBossHurtbox(playerPos) : playerPos.distanceTo(enemyPos);
              const maxHitDist = enemy.id === 'crab_boss' ? 5.2 : 3.0;
              if (dist < maxHitDist) {
                const toEnemy = enemyPos.clone().sub(playerPos);
                toEnemy.y = 0;
                if (toEnemy.lengthSq() > 0.0001) toEnemy.normalize();
                else toEnemy.copy(forwardDir);
                const dot = forwardDir.dot(toEnemy);
                if (dot > 0.15 || dist < 1.8 || enemy.id === 'crab_boss') {
                  console.log(`[Game] Physical Staff Hit on '${enemy.id}'!`);
                  try {
                    enemy.takeHit(playerPos, this.level01.getStaffDamage(1) * this.pendingStaffDamageMultiplier);
                    this.audioManager.playHitImpact();
                    this.spellSystem.createImpactParticles(enemyPos.clone().add(new THREE.Vector3(0, 0.5, 0)), 0xffd700);
                  } catch (err) {
                    console.warn('[Game] Error taking hit on enemy:', err);
                  }
                }
              }
            }
          });

          // 2. Physical Melee Hit Test against Destructible Pots (within 2.5m)
          this.level01.pots.forEach(pot => {
            if (!pot.isBroken) {
              const dist = playerPos.distanceTo(pot.mesh.position);
              if (dist < 2.5) {
                const toPot = pot.mesh.position.clone().sub(playerPos).normalize();
                if (forwardDir.dot(toPot) > 0.3) {
                  pot.shatter(this.audioManager, (this.level01 as any).collectibleSystem);
                }
              }
            }
          });
          this.level01.damageTreeSnakes(playerPos, forwardDir, 2.8, this.pendingStaffDamageMultiplier);
        },
        // OnComplete callback — animation finished, return staff to back cleanly and fade aura off
        () => {
          this.player.attachStaffToBack();
          this.player.stopAttackAura();
          this.player.isAttacking = false;
          this.pendingStaffDamageMultiplier = 1;
        }
      );
    };

    this.inputManager.onKick = () => {
      console.log('[Game] onKick callback triggered. HasStaff:', this.player.hasStaff, 'isControlsLocked:', this.player.isControlsLocked, 'isAttacking:', this.player.isAttacking);
      if (this.canUseGameplayActions()) {
        if (!this.player.isGrounded) {
          this.performAirAttack();
          return;
        }
        this.player.isAttacking = true;
        this.player.isMovementLocked = true;
        this.player.isControlsLocked = true;
        this.player.velocity.set(0, 0, 0);

        // Soft target assist (max 4.5 meters, prioritized by front cone & proximity)
        let bestEnemy = null;
        let bestScore = Infinity;
        const playerPos = this.player.mesh.position;
        const forwardDir = new THREE.Vector3(0, 0, 1).applyQuaternion(this.player.mesh.quaternion);

        this.level01.enemies.forEach(enemy => {
          if (enemy.isAlive()) {
            const enemyPos = enemy.getPosition();
            const toEnemy = enemyPos.clone().sub(playerPos);
            const dist = toEnemy.length();
            if (dist < 4.5) {
              toEnemy.normalize();
              const dot = forwardDir.dot(toEnemy);
              const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
              
              // Only assist if enemy is within front cone (<= 70 degrees)
              // or extremely close (< 1.5m, then allow up to 110 degrees)
              if (angle < 1.22 || (dist < 1.5 && angle < 1.91)) {
                // Score combines distance and angle deviation
                const score = dist * (1.0 + angle);
                if (score < bestScore) {
                  bestScore = score;
                  bestEnemy = enemy;
                }
              }
            }
          }
        });

        if (bestEnemy) {
          const enemyPos = (bestEnemy as any).getPosition();
          const targetDir = enemyPos.clone().sub(playerPos);
          targetDir.y = 0;
          const tdLen = targetDir.length();
          // SAFETY: skip rotation assist if player is on top of enemy (avoids NaN in rotation)
          if (tdLen > 0.001) {
            targetDir.divideScalar(tdLen);
            const targetRot = Math.atan2(targetDir.x, targetDir.z);
            let diff = targetRot - this.player.mesh.rotation.y;
            while (diff < -Math.PI) diff += Math.PI * 2;
            while (diff > Math.PI) diff -= Math.PI * 2;

            // Limit the correction to maximum 45 degrees (Math.PI / 4) to keep it subtle
            const maxGiro = Math.PI / 4;
            const actualGiro = Math.max(-maxGiro, Math.min(maxGiro, diff));
            this.player.mesh.rotation.y += actualGiro;
            console.log('[Game] Soft Assist applied. Rotating Wukong by', (actualGiro * 180 / Math.PI).toFixed(1), 'deg');
          }
        }

        this.audioManager.playAttackGrunt();

        this.animationController.playWukongKick(
          () => {
            const playerPos = this.player.mesh.position;
            const forwardDir = new THREE.Vector3(0, 0, 1).applyQuaternion(this.player.mesh.quaternion);
            this.level01.reactToTreeKick(playerPos, forwardDir);
            const staffDamage = this.player.isArmed() ? this.level01.getStaffDamage(1) : 1;
            this.level01.damageTreeSnakes(playerPos, forwardDir, 2.8, staffDamage);

            this.level01.enemies.forEach(enemy => {
              if (enemy.isAlive() && enemy.isBossVulnerable) {
                const enemyPos = enemy.getPosition();
                const dist = enemy.id === 'crab_boss' ? enemy.distanceToBossHurtbox(playerPos) : playerPos.distanceTo(enemyPos);
                const maxHitDist = enemy.id === 'crab_boss' ? 5.2 : 2.6;
                if (dist < maxHitDist) {
                  const dirToEnemy = enemyPos.clone().sub(playerPos);
                  dirToEnemy.y = 0;
                  if (dirToEnemy.lengthSq() > 0.0001) {
                    dirToEnemy.normalize();
                  } else {
                    dirToEnemy.copy(forwardDir);
                  }
                  const dot = forwardDir.dot(dirToEnemy);
                  if (dot > 0.20 || dist < 1.8 || enemy.id === 'crab_boss') {
                    try {
                      enemy.takeHit(playerPos, staffDamage);
                      this.audioManager.playHitImpact();
                      this.spellSystem.createImpactParticles(enemyPos.clone().add(new THREE.Vector3(0, 0.5, 0)), 0xffa500);
                    } catch (err) {
                      console.warn('[Game] Error taking hit on enemy:', err);
                    }
                  }
                }
              }
            });
          },
          () => {
            this.player.isAttacking = false;
            this.player.isMovementLocked = false;
            this.player.isControlsLocked = false;
          }
        );
      }
    };

    this.inputManager.onSelectSpell = (idx: number) => {
      const spells: import('../spells/SpellProjectile').SpellType[] = ['FLIPENDO', 'ALOHOMORA', 'LUMOS'];
      const spellName = spells[idx % spells.length] || 'FLIPENDO';
      this.spellSystem.setActiveSpell(spellName);
      this.hud.setActiveSpellSlot(spellName);
    };

    this.inputManager.onSkipSubtitle = () => {
      this.cinematicManager.requestSkip();
    };

    this.inputManager.onToggleDebug = () => {
      this.hud.toggleDebug();
    };

    this.inputManager.onPointerLockChange = (isLocked) => {
      if (isLocked) {
        this.audioManager.resume();
      }
      if (this.menuState !== 'Playing') return;
      if (this.gameOverActive) return;
      if (this.level01?.stateFlags?.levelCompleted) return; // Don't pause if dead/won
      
      this.isPaused = !isLocked;
      const pauseScreen = document.getElementById('pause-screen');
      if (this.isPaused) {
        pauseScreen?.classList.remove('hidden');
      } else {
        pauseScreen?.classList.add('hidden');
      }
    };
    this.gameplayPrepared = true;
  }

  /** Share one in-flight preparation between the cinematic and its end event.
   * Without this guard both callbacks could build a second player/level while
   * the first request was still loading. */
  private ensureGameplayPrepared(): Promise<void> {
    if (this.gameplayPrepared) return Promise.resolve();
    if (!this.gameplayPreparation) {
      const preparation = this.prepareGameplay();
      this.gameplayPreparation = preparation;
      void preparation.catch(() => {
        if (this.gameplayPreparation === preparation) this.gameplayPreparation = null;
      });
    }
    return this.gameplayPreparation!;
  }

  private prepareStaffVisualWarmup(): Promise<void> {
    if (this.staffVisualWarmup) return this.staffVisualWarmup;
    const player = this.player;
    if (!player) return Promise.resolve();
    const renderer = this.sceneManager.renderer;
    this.staffVisualWarmup = (async () => {
      player.prewarmStaffTextures(renderer);
      await player.prewarmStaffShaders(renderer, this.sceneManager.camera, this.sceneManager.scene);
    })().catch((error: unknown) => {
      console.warn('[StaffPerf] Staff warmup failed; the chest interaction remains available.', error);
      this.staffVisualWarmup = null;
    });
    return this.staffVisualWarmup;
  }

  /** Warm the essential opening environment while the intro still masks the world. */
  private prepareFirstGameplayWorldAssets(): Promise<void> {
    // Continue can restore a save anywhere in the world (including the crypt).
    // Opening-scene LODs and their shader warmup compete with that restore but
    // are not required to make the saved position playable.
    if (this.startupMode === 'continue') return Promise.resolve();
    if (this.firstGameplayWorldAssetsPreparation) return this.firstGameplayWorldAssetsPreparation;
    const level = this.level01;
    if (!level) return Promise.resolve();
    const startedAt = performance.now();
    const preparation = Promise.all([
      level.waitForInitialEnvironmentAssets(),
      level.loadIntroEnvironmentAssets(),
    ]).then(async () => {
      if (this.startupMode === 'continue') return;
      // Build the compact pavilion and temple distance meshes before the
      // story ends. Otherwise the first gameplay RAF can submit the complete
      // landmarks and compile hundreds of visible material variants at once.
      await level.prepareOpeningDistanceLods();
      // The staff GLB is already loaded with the player. Upload its small set
      // of shared textures behind the story veil instead of on the first chest
      // render, which otherwise caused a long visible hitch on some GPUs.
      await this.prepareStaffVisualWarmup();
      // Prime the exact first new-game camera pose and nearby gameplay
      // materials behind the story. The live camera is still at the menu/story
      // framing here; warming that view left the temple-overview meshes cold,
      // which forced a large synchronous shader compile on the first gameplay
      // render after the loading veil disappeared.
      // Compiling the whole level took 12.3 s on the mobile emulation and could
      // keep competing with gameplay if the player skipped the story quickly.
      const sceneShaderStartedAt = performance.now();
      const playerFocus = new THREE.Vector3(0, 0.2, 10);
      const openingCamera = this.sceneManager.camera.clone();
      const openingLookAt = playerFocus.clone().add(new THREE.Vector3(0, 1.65, 0));
      // beginGameplay('new') snaps into the regular third-person gameplay
      // distance. Match that first frame without moving the live story camera
      // or player.
      openingCamera.position.copy(openingLookAt).add(new THREE.Vector3(
        0,
        Math.sin(0.22) * 5.5,
        Math.cos(0.22) * 5.5,
      ));
      openingCamera.lookAt(openingLookAt);
      openingCamera.updateMatrixWorld(true);
      const shaderWarmup = await warmVisibleSceneShaders(
        this.sceneManager.renderer,
        this.sceneManager.scene,
        openingCamera,
        playerFocus,
        8,
        200,
        this.player ? [this.player.mesh] : [],
      );
      console.info('[StartupPerf] First gameplay scene shaders ready', {
        durationMs: +(performance.now() - sceneShaderStartedAt).toFixed(1),
        ...shaderWarmup,
      });
      console.info(`[StartupPerf] Opening environment and distance LODs ready in ${(performance.now() - startedAt).toFixed(1)} ms; vegetation stays deferred.`);
    });
    this.firstGameplayWorldAssetsPreparation = preparation;
    void preparation.catch(() => {
      if (this.firstGameplayWorldAssetsPreparation === preparation) this.firstGameplayWorldAssetsPreparation = null;
    });
    return preparation;
  }

  private initUIListeners(): void {
    const btnReplay = document.getElementById('btn-replay');
    const btnContinue = document.getElementById('btn-victory-continue');
    const btnResume = document.getElementById('btn-resume');
    document.getElementById('btn-retry-in-game-loading')?.addEventListener('click', () => window.location.reload());
    document.getElementById('btn-life-continue')?.addEventListener('click', () => this.continueAfterGameOver());
    document.getElementById('btn-life-abandon')?.addEventListener('click', () => this.abandonAfterGameOver());
    document.getElementById('btn-exit-bridge-no')?.addEventListener('click', () => this.resolveExitBridgePrompt(false));
    document.getElementById('btn-exit-bridge-yes')?.addEventListener('click', () => this.resolveExitBridgePrompt(true));
    this.inputManager.onPauseToggle = () => {
      if (this.menuState !== 'Playing') return;
      this.togglePause();
    };

    document.getElementById('btn-pause-options')?.addEventListener('click', () => {
      this.showPausePanel('options');
    });
    document.getElementById('btn-pause-equipment')?.addEventListener('click', () => {
      this.showPausePanel('equipment');
    });
    document.getElementById('btn-pause-main-menu')?.addEventListener('click', () => {
      void this.leavePauseThroughProgress('main-menu');
    });
    document.getElementById('btn-pause-level-select')?.addEventListener('click', () => {
      void this.leavePauseThroughProgress('level-select');
    });

    btnReplay?.addEventListener('click', () => {
      window.location.reload();
    });

    btnContinue?.addEventListener('click', () => {
      window.location.reload();
    });

    btnResume?.addEventListener('click', () => {
      this.audioManager.resume();
      this.togglePause(false);
    });

    const btnResumeEquip = document.getElementById('btn-resume-equip');
    btnResumeEquip?.addEventListener('click', () => {
      this.audioManager.resume();
      this.togglePause(false);
    });
    btnResumeEquip?.addEventListener('touchstart', (e) => {
      e.preventDefault();
      this.audioManager.resume();
      this.togglePause(false);
    }, { passive: false });
  }

  private beginGameplay(mode: StartMode, slotId = this.activeSaveSlot, alreadyLoaded = false): void {
    this.activeSaveSlot = slotId;
    this.hud.hideVictoryScreen();
    if (this.level01?.stateFlags) this.level01.stateFlags.levelCompleted = false;
    this.hud.hideBossHealth();
    this.audioManager.resume();
    this.audioManager.startGameplayMusic();
    this.inputManager.resetInputs();
    this.gameOverActive = false;
    this.player.isGameOverLocked = false;
    this.continueAllKeysPromptPending = false;
    this.continueAllKeysPromptElapsed = 0;
    if (mode === 'new') {
      this.progressionKeyIds.clear();
      this.completedLevelIds.clear();
      this.pendingLevelUnlocks.clear();
      this.level1ToLevel2StorySeen = false;
      this.playTimeBaseSeconds = 0;
      this.sessionPlayTimeSeconds = 0;
      this.player.lives = 3;
      this.hud.setLives(3);
      this.level01.resetLifePickups();
      document.getElementById('game-over-screen')?.classList.add('hidden');
    }

    if (mode === 'continue') {
      if (!alreadyLoaded && !this.loadGame(slotId, true)) throw new Error(`No se pudo restaurar la partida ${slotId + 1}.`);
      this.continueAllKeysPromptPending = this.level01.hasAllAvailableLevelKeys();
    } else {
      this.player.mesh.position.set(0, 0.2, 10);
      this.player.mesh.rotation.set(0, Math.PI, 0);
      this.player.velocity.set(0, 0, 0);
    }

    this.level01.stateFlags.introCompleted = true;
    this.player.isAttacking = false;
    this.player.isMovementLocked = false;
    this.player.isControlsLocked = false;
    this.player.forceIdle();
    this.cameraController.setTarget(this.player.mesh);
    // Start at the regular third-person distance. A wide temple overview put
    // hundreds of distant meshes into the first frame and caused a 7–50 s
    // first-render stall on measured WebGL devices. The opening world has
    // already had its nearby gameplay view prewarmed behind the story.
    this.cameraController.snapBehindTarget(false);
    this.isPaused = false;
    this.inputManager.setGameplayMouseLookEnabled(true);
    // A prior interrupted teleport/crypt fade can leave the full-screen black
    // layer opaque while the HUD remains above it. Always reset it at the
    // gameplay handoff (Continue and New Game) before revealing the world.
    void this.hud.fadeScreenIn(0);
    document.getElementById('pause-screen')?.classList.add('hidden');
    this.hud.showGameplayHUD();
    if (mode === 'new') this.saveGameNow(false, slotId);
    // Keep first contact with gameplay free of grass instance creation and
    // first-use GPU work. Stream the decorative field only after the opening
    // minute has settled and the frame rate has enough headroom.
    this.scheduleDeferredGrassStreaming();
    this.scheduleDeferredAnimationStreaming();
  }

  /** Load optional animation data only after the opening gameplay frame time settles. */
  private scheduleDeferredAnimationStreaming(): void {
    if (this.deferredAnimationStreamingScheduled || !this.level01 || !this.player) return;
    this.deferredAnimationStreamingScheduled = true;
    const waitForHeadroom = (): void => {
      if (this.menuState !== 'Playing' || !this.isPaused || this.gameOverActive || document.hidden ||
          this.sessionPlayTimeSeconds < 18 || this.currentFps < 57 || this.frameTimeAverageMs > 18.5 ||
          this.player.isControlsLocked || this.player.isMovementLocked || this.player.isAttacking) {
        window.setTimeout(waitForHeadroom, 3000);
        return;
      }
      const loadBatch = async (): Promise<void> => {
        if (this.menuState !== 'Playing' || !this.isPaused || this.gameOverActive || document.hidden ||
            this.currentFps < 57 || this.frameTimeAverageMs > 18.5 ||
            this.player.isControlsLocked || this.player.isMovementLocked || this.player.isAttacking) {
          window.setTimeout(waitForHeadroom, 3000);
          return;
        }
        try {
          const clips = await this.assetManager.loadDeferredStartupClips(this.player.mesh);
          if (clips.length) this.animationController.addClips(clips);
          // Separate batches so parsing and mixer setup don't land together.
          await new Promise<void>((resolve) => window.setTimeout(resolve, 2500));
          if (this.menuState !== 'Playing' || !this.isPaused || this.gameOverActive || document.hidden ||
              this.currentFps < 57 || this.frameTimeAverageMs > 18.5) {
            window.setTimeout(waitForHeadroom, 3000);
            return;
          }
          const supportClips = await this.assetManager.loadGameplaySupportClips(this.player.mesh);
          if (supportClips.length) this.animationController.addClips(supportClips);
        } catch (error) {
          console.warn('[Game] Optional animations could not be prepared.', error);
        }
      };
      const idleWindow = window as Window & {
        requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      };
      if (idleWindow.requestIdleCallback) idleWindow.requestIdleCallback(() => void loadBatch(), { timeout: 5000 });
      else window.setTimeout(() => void loadBatch(), 1000);
    };
    window.setTimeout(waitForHeadroom, 3000);
  }

  private scheduleDeferredGrassStreaming(): void {
    if (this.grassStreamingScheduled || !this.level01) return;
    this.grassStreamingScheduled = true;
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    };
    const waitForHeadroom = (): void => {
      if (this.menuState !== 'Playing' || this.isPaused || document.hidden || this.currentFps < 57 ||
          this.frameTimeAverageMs > 18.5 || !this.level01?.canStreamDecorativeGrass()) {
        window.setTimeout(waitForHeadroom, 5000);
        return;
      }
      const beginStreaming = (): void => {
        if (this.menuState !== 'Playing' || this.isPaused || document.hidden || this.currentFps < 57 ||
            this.frameTimeAverageMs > 18.5 || !this.level01?.canStreamDecorativeGrass()) {
          window.setTimeout(waitForHeadroom, 5000);
          return;
        }
        void this.level01.loadGrassInBackground(() => this.menuState === 'Playing' && !this.isPaused &&
          !document.hidden && this.currentFps >= 57 && this.frameTimeAverageMs <= 18.5 &&
          !!this.level01?.canStreamDecorativeGrass()).catch((error: unknown) => {
          console.warn('[Grass] Deferred decorative field could not be streamed.', error);
        });
      };
      if (idleWindow.requestIdleCallback) idleWindow.requestIdleCallback(beginStreaming);
      else window.setTimeout(beginStreaming, 1000);
    };
    window.setTimeout(waitForHeadroom, 25000);
  }

  private performAirAttack(): void {
    if (!this.canUseGameplayActions() || !this.player || this.player.isAttacking) return;
    this.player.isAttacking = true;
    this.audioManager.playAttackGrunt();
    this.animationController.playAirAttack(() => {
      const origin = this.player.mesh.position;
      const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.player.mesh.quaternion);
      const staffDamage = this.player.isArmed() ? this.level01.getStaffDamage(1) : 1;
      this.level01.damageTreeSnakes(origin, forward, 2.8, staffDamage);
      for (const enemy of this.level01.enemies) {
        if (!enemy.isAlive() || !enemy.isBossVulnerable) continue;
        const target = enemy.getPosition();
        const toTarget = target.clone().sub(origin);
        const distance = enemy.id === 'crab_boss' ? enemy.distanceToBossHurtbox(origin) : toTarget.length();
        toTarget.y = 0;
        if (distance < 2.8 && (toTarget.lengthSq() < 0.001 || forward.dot(toTarget.normalize()) > 0.05)) {
          enemy.takeHit(origin, staffDamage);
          this.audioManager.playHitImpact();
          this.spellSystem.createImpactParticles(target.add(new THREE.Vector3(0, 0.5, 0)), 0xffc45c);
        }
      }
    }, () => {
      this.player.isAttacking = false;
      // Keep the normal jump arc pose after the quick kick; the long free-fall
      // clip only starts when PlayerController detects a high drop.
      this.animationController.playState(this.player.isGrounded ? 'Idle' : 'Jump', 0.14);
    });
  }

  private enterGameOver(): void {
    if (this.gameOverActive) return;
    this.gameOverActive = true;
    this.player.isGameOverLocked = true;
    this.hud.hideBossHealth();
    this.inputManager.setGameplayMouseLookEnabled(false);
    this.gameOverElapsed = 0;
    this.inputManager.exitPointerLock();
    this.player.velocity.set(0, 0, 0);
    // Do not raycast recursively through every level mesh here. The death
    // transition must be immediate; the player's current contact pose is kept.
    this.player.isControlsLocked = true;
    this.player.isMovementLocked = true;
    document.getElementById('game-over-screen')?.classList.remove('hidden');
    this.gameOverTarget.position.copy(this.player.mesh.position).add(new THREE.Vector3(0, 1, 0));
    if (this.gameOverSpot) {
      this.gameOverSpot.position.copy(this.player.mesh.position).add(new THREE.Vector3(0, 8, 1));
      this.gameOverSpot.intensity = 24;
    }
    if (this.animationController.hasClip('Continue')) {
      this.animationController.playOneShot('Continue', () => {}, 1);
    } else {
      this.animationController.playState('Idle', 0.2);
    }
  }

  private continueAfterGameOver(): void {
    if (!this.gameOverActive) return;
    this.gameOverActive = false;
    this.player.isGameOverLocked = false;
    this.hud.hideVictoryScreen();
    this.level01.stateFlags.levelCompleted = false;
    void this.hud.fadeScreenIn(0);
    this.inputManager.setGameplayMouseLookEnabled(true);
    if (!this.hud.isTouchDevice()) this.inputManager.requestPointerLock();
    if (this.gameOverSpot) this.gameOverSpot.intensity = 0;
    this.player.lives = 3;
    this.player.health = this.player.maxHealth;
    this.player.mana = this.player.maxMana;
    this.player.mesh.position.copy(this.checkpointManager.getActiveCheckpointPosition());
    this.player.velocity.set(0, 0, 0);
    this.player.onLivesChange?.(3);
    this.player.onHealthChange?.(this.player.health, this.player.maxHealth);
    this.player.onManaChange?.(this.player.mana, this.player.maxMana);
    this.player.isControlsLocked = false;
    this.player.isMovementLocked = false;
    this.player.isAttacking = false;
    this.player.forceIdle();
    document.getElementById('game-over-screen')?.classList.add('hidden');
    this.cameraController.setTarget(this.player.mesh);
    this.cameraController.snapBehindTarget(false);
  }

  /** Opens a keyboard and mouse accessible exit choice at the volcanic bridge. */
  public startLevelExitPrompt(): void {
    if (this.exitBridgePromptActive || this.exitCinematicActive || this.gameOverActive || this.level01.stateFlags.levelCompleted) return;
    const modal = document.getElementById('exit-bridge-confirm');
    if (!modal) return;
    this.exitBridgePromptActive = true;
    this.player.isControlsLocked = this.player.isMovementLocked = true;
    this.inputManager.setGameplayMouseLookEnabled(false);
    this.player.velocity.set(0, 0, 0);
    this.player.animationController.playState('Idle', 0.16);
    this.inputManager.resetInputs();
    this.inputManager.exitPointerLock();
    modal.classList.remove('hidden');
    document.getElementById('btn-exit-bridge-no')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (!this.exitBridgePromptActive) return;
      if (event.key === 'Escape' || event.key.toLowerCase() === 'n') {
        event.preventDefault(); event.stopPropagation(); this.resolveExitBridgePrompt(false);
      } else if (event.key === 'Enter' || event.key.toLowerCase() === 'y') {
        event.preventDefault(); event.stopPropagation(); this.resolveExitBridgePrompt(true);
      }
    };
    document.addEventListener('keydown', onKey);
    modal.addEventListener('click', (event) => { if (event.target === modal) this.resolveExitBridgePrompt(false); }, { once: true });
    (this as any).exitPromptKeyHandler = onKey;
  }

  private resolveExitBridgePrompt(confirmed: boolean): void {
    if (!this.exitBridgePromptActive) return;
    this.exitBridgePromptActive = false;
    const modal = document.getElementById('exit-bridge-confirm');
    const keyHandler = (this as any).exitPromptKeyHandler as ((event: KeyboardEvent) => void) | undefined;
    if (keyHandler) document.removeEventListener('keydown', keyHandler);
    delete (this as any).exitPromptKeyHandler;
    modal?.classList.add('hidden');
    if (confirmed) void this.playLevelExitSequence();
    else {
      this.player.isControlsLocked = this.player.isMovementLocked = false;
      this.inputManager.setGameplayMouseLookEnabled(true);
      if (!this.hud.isTouchDevice()) this.inputManager.requestPointerLock();
      this.player.forceIdle();
    }
  }

  private async playLevelExitSequence(): Promise<void> {
    if (this.exitCinematicActive || this.gameOverActive) return;
    this.exitCinematicActive = true;
    document.exitPointerLock?.();
    this.player.isControlsLocked = this.player.isMovementLocked = true;
    this.player.velocity.set(0, 0, 0);
    this.player.animationController.playState('Run', 0.2);
    const from = this.player.mesh.position.clone();
    const to = new THREE.Vector3(77, -7.45, -112);
    this.cameraController.setTarget(this.player.mesh);
    const direction = to.clone().sub(from).setY(0).normalize();
    const sideView = new THREE.Vector3(direction.z, 0, -direction.x);
    const heading = Math.atan2(direction.x, direction.z);
    this.player.mesh.rotation.y = heading;
    const midpoint = from.clone().add(to).multiplyScalar(0.5);
    // A fixed side camera keeps Wukong on screen moving left to right through
    // the portal; following him would keep the character centered in frame.
    this.sceneManager.camera.position.copy(midpoint).addScaledVector(sideView, -26).add(new THREE.Vector3(0, 7, 0));
    this.sceneManager.camera.lookAt(midpoint.clone().add(new THREE.Vector3(0, 1.1, 0)));
    const startedAt = performance.now();
    const duration = 3200;
    await new Promise<void>((resolve) => {
      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / duration);
        const eased = t * t * (3 - 2 * t);
        this.player.mesh.position.set(THREE.MathUtils.lerp(from.x, to.x, eased), THREE.MathUtils.lerp(from.y, to.y, eased), THREE.MathUtils.lerp(from.z, to.z, eased));
        if (t < 1) requestAnimationFrame(step); else resolve();
      };
      requestAnimationFrame(step);
    });
    await this.hud.fadeScreenOut(400);
    this.level01.stateFlags.levelCompleted = true;
    this.player.isControlsLocked = this.player.isMovementLocked = true;
    this.isPaused = true;
    this.player.forceIdle();
    const snapshot = this.createCurrentSaveData();
    if (snapshot) {
      this.registerCampaignLevelCompletion('nivel-1', getSaveProgress(snapshot).levelPercent);
      // Consolidate completion with the pending narrative state before showing
      // the cinematic. A crash mid-story therefore leaves it pending in this slot.
      this.saveGameNow(false);
      await this.runLevel1ToLevel2Story('progress', async () => {
        const progressSnapshot = this.createCurrentSaveData() ?? snapshot;
        await this.hud.fadeScreenIn(350);
        await this.mainMenu.presentLevelProgress(progressSnapshot, this.activeSaveSlot, (slotId) => {
          if (slotId !== this.activeSaveSlot) return false;
          this.saveGameNow(false, slotId);
          return !!getSaveSlots()[slotId];
        }, 'level-select');
        this.inputManager.resetInputs();
        this.hud.hideVictoryScreen();
        await this.mainMenu.returnToMainMenu();
        this.isPaused = false;
        this.mainMenu.showLevelSelector(true);
      });
    } else {
      await this.hud.fadeScreenIn(350);
      this.player.isControlsLocked = this.player.isMovementLocked = false;
    }
    this.exitCinematicActive = false;
  }

  /** Single gate for the level 1 → 2 story. The first caller owns the route;
   * duplicate requests join its promise and cannot run a second destination. */
  private runLevel1ToLevel2Story(
    destination: 'progress' | 'level2',
    continueToDestination: () => Promise<void>,
  ): Promise<void> {
    if (this.level1ToLevel2StoryFlow) return this.level1ToLevel2StoryFlow;
    const flow = (async () => {
      const shouldShow = !this.level1ToLevel2StorySeen &&
        (destination === 'level2' || this.level01?.stateFlags.levelCompleted === true);
      if (shouldShow) {
        try {
          await this.mainMenu.playLevel1ToLevel2Story();
          // Persist only after the final page or explicit skip has completed.
          this.level1ToLevel2StorySeen = true;
          this.saveGameNow(false);
        } catch (error) {
          // Keep it pending if playback is interrupted; the requested route can
          // still continue, and the next valid request may retry the sequence.
          console.error('[Story] Level 1 → 2 cinematic did not finish:', error);
        }
      }
      await continueToDestination();
    })();
    this.level1ToLevel2StoryFlow = flow;
    void flow.then(
      () => { if (this.level1ToLevel2StoryFlow === flow) this.level1ToLevel2StoryFlow = null; },
      () => { if (this.level1ToLevel2StoryFlow === flow) this.level1ToLevel2StoryFlow = null; },
    );
    return flow;
  }

  private abandonAfterGameOver(): void {
    const screen = document.getElementById('game-over-screen');
    if (!screen) { window.location.reload(); return; }
    screen.style.transition = 'opacity 800ms ease';
    requestAnimationFrame(() => { screen.style.opacity = '0'; });
    screen.addEventListener('transitionend', () => window.location.reload(), { once: true });
    window.setTimeout(() => window.location.reload(), 950);
  }

  private async retryIntroMedia(): Promise<void> {
    try {
      const mobileMedia = window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
      if (mobileMedia) {
        // The retry tap is needed by iOS media policy; let play() initiate both
        // streams first, while the existing preload continues in the background.
        void this.audioManager.prepareMusic().catch((error: unknown) => console.warn('[Game] Music retry preload failed:', error));
        await this.mainMenu.playIntro(true);
        return;
      }
      await Promise.all([this.audioManager.prepareMusic(), this.mainMenu.prepareIntroVideo()]);
      await this.mainMenu.playIntro(true);
    } catch (error) {
      console.error('[Game] Intro media retry failed:', error);
      this.mainMenu.showLoadingError('El vídeo o la música todavía no están disponibles. Inténtalo de nuevo.', () => void this.retryIntroMedia());
    }
  }
  public togglePause(forceState?: boolean): void {
    const nextState = forceState !== undefined ? forceState : !this.isPaused;
    this.isPaused = nextState;

    if (this.isPaused) {
      this.inputManager.setGameplayMouseLookEnabled(false);
      this.cancelStaffCharge();
      this.inputManager.resetInputs();
      this.showPausePanel('home');
      this.hud.showPauseMenu(true);
      if (document.pointerLockElement) {
        document.exitPointerLock();
      }
    } else {
      this.inputManager.setGameplayMouseLookEnabled(true);
      this.inputManager.resetInputs();
      this.hud.showPauseMenu(false);
      if (!this.hud.isTouchDevice()) {
        this.inputManager.requestPointerLock();
      }
    }
  }

  private showPausePanel(panel: 'home' | 'options' | 'equipment' | 'context'): void {
    const screen = document.getElementById('pause-screen');
    if (!screen) return;
    screen.dataset.activePanel = panel;
    document.querySelector("#pause-screen .pause-footer")?.classList.toggle("hidden", panel === "equipment");
    const contents: Record<typeof panel, string> = {
      home: 'pause-tab-content-home',
      options: 'pause-tab-content-pause',
      equipment: 'pause-tab-content-equipment',
      context: 'pause-tab-content-context',
    };
    Object.values(contents).forEach((id) => {
      document.getElementById(id)?.classList.toggle('hidden', id !== contents[panel]);
    });

    const selectedButton: Partial<Record<typeof panel, string>> = {
      options: 'btn-pause-options',
      equipment: 'btn-pause-equipment',
      context: screen.dataset.contextAction === 'load' ? 'btn-load-game' : 'btn-save-game',
    };
    ['btn-pause-options', 'btn-pause-equipment', 'btn-save-game', 'btn-load-game'].forEach((id) => {
      document.getElementById(id)?.setAttribute('aria-pressed', String(selectedButton[panel] === id));
    });

    if (panel === 'options') document.getElementById('tab-btn-pause')?.click();
    else if (panel === 'equipment') document.getElementById('tab-btn-equipment')?.click();
    else this.hud.equipmentViewer?.onPauseClosed();
  }

  private setPauseContext(title: string, message: string): void {
    const titleElement = document.getElementById('pause-context-title');
    const messageElement = document.getElementById('pause-context-message');
    if (titleElement) titleElement.textContent = title;
    if (messageElement) messageElement.textContent = message;
  }

  private async leavePauseThroughProgress(destination: 'main-menu' | 'level-select'): Promise<void> {
    if (this.pauseProgressTransitionActive || !this.isPaused) return;
    const snapshot = this.createCurrentSaveData();
    if (!snapshot) {
      this.setPauseContext('Progreso no disponible', 'No se pudo leer el estado de la partida. Puedes reanudar y volver a intentarlo.');
      this.showPausePanel('home');
      return;
    }

    this.pauseProgressTransitionActive = true;
    // Freeze any deferred autosave so the player's explicit "Salir sin
    // guardar" choice remains meaningful. The live snapshot is read-only.
    if (this.pendingSaveTimer !== null) {
      const idleWindow = window as Window & { cancelIdleCallback?: (id: number) => void };
      if (this.pendingSaveUsesIdleCallback) idleWindow.cancelIdleCallback?.(this.pendingSaveTimer);
      else window.clearTimeout(this.pendingSaveTimer);
      this.pendingSaveTimer = null;
    }
    this.inputManager.resetInputs();
    this.hud.showPauseMenu(false);

    try {
      await this.mainMenu.presentLevelProgress(snapshot, this.activeSaveSlot, (slotId) => {
        if (slotId !== this.activeSaveSlot) return false;
        const before = getSaveSlots()[slotId]?.timestamp ?? 0;
        this.saveGameNow(false, slotId);
        const written = getSaveSlots()[slotId];
        return !!written && written.slotId === slotId && (Number(written.timestamp) || 0) >= before;
      }, destination);
      this.isPaused = false;
      this.inputManager.resetInputs();
      this.hud.hideDialogue();
      this.hud.showPauseMenu(false);
      this.hud.hideBossHealth();
      await this.mainMenu.returnToMainMenu();
      if (destination === 'level-select') this.mainMenu.showLevelSelector(true);
    } catch (error) {
      console.error('[Game] Could not open the pause progress route.', error);
      this.hud.showPauseMenu(true);
      this.showPausePanel('home');
    } finally {
      this.pauseProgressTransitionActive = false;
    }
  }

  public updatePauseAudioPreferences(music: number, effects: number): void {
    this.mainMenu.updateAudioPreferences(music, effects);
  }

  /** Save progress and return to the existing start menu. */
  public returnToMainMenu(): void {
    this.saveGameNow(false);
    this.isPaused = false;
    this.inputManager.resetInputs();
    this.hud.hideDialogue();
    this.hud.showPauseMenu(false);
    this.hud.hideBossHealth();
    void this.mainMenu.returnToMainMenu();
  }

  /** Camera framing used by the compact all-keys choice. */
  public setKeysRewardCloseup(active: boolean): void {
    this.cameraController?.setRewardCloseup(active);
  }

  /** Save the current exploration and open the campaign level selector. */
  public async openLevelSelectorFromGameplay(): Promise<void> {
    if (this.keyLevelExitActive || this.gameOverActive) return;
    this.keyLevelExitActive = true;
    this.inputManager.resetInputs();
    this.inputManager.setGameplayMouseLookEnabled(false);
    this.inputManager.exitPointerLock();
    this.player.isControlsLocked = this.player.isMovementLocked = true;
    this.player.velocity.set(0, 0, 0);
    this.hud.hideDialogue();
    this.player.forceIdle();
    try {
      await this.hud.fadeScreenOut(300);
      this.saveGameNow(false);
      await this.mainMenu.returnToMainMenu(false);
      this.mainMenu.showLevelSelector(true);
      await this.hud.fadeScreenIn(350);
      this.keyLevelExitActive = false;
    } catch (error) {
      console.error('[Progression] Could not open the level selector from gameplay.', error);
      this.player.isControlsLocked = this.player.isMovementLocked = false;
      this.inputManager.setGameplayMouseLookEnabled(true);
      this.keyLevelExitActive = false;
      await this.hud.fadeScreenIn(250);
    }
  }

  public showStartupError(error: unknown): void {
    console.error('[Game] Startup failed:', error);
    this.mainMenu.showLoadingError('No se pudo preparar la aventura. Comprueba los recursos y vuelve a intentarlo.');
  }

  private loop(currentTime: number): void {
    this.loopFrameScheduled = false;
    if (this.diagnostics.isContextLost) return;
    let gameplayRendered = false;
    let gameplayUpdateFailed = false;
    try {
    // Limit movement and collision updates after a slow mobile frame; a 100 ms
    // step moves Wukong almost a meter at sprint speed and looks like teleporting.
    const elapsed = Math.max(0, (currentTime - this.lastFrameTime) / 1000);
    const delta = Math.min(1 / 30, elapsed);
    // Keep animation playback on real elapsed time while movement/physics use
    // the bounded step above; otherwise the full pickup clip can take many
    // tens of seconds on a throttled device and outlive its timeline.
    const animationDelta = Math.min(0.5, elapsed);
    this.lastFrameTime = currentTime;
    if (this.menuState === 'Playing' && !document.hidden) {
      this.diagnostics.recordFrame(elapsed * 1000, this.sceneManager.renderer, this.menuState, this.isPaused, elapsed);
      if (!this.isPaused) this.sessionPlayTimeSeconds += elapsed;
      if (!this.isPaused && this.continueAllKeysPromptPending) {
        this.continueAllKeysPromptElapsed += elapsed;
        if (this.continueAllKeysPromptElapsed >= 20 && !this.gameOverActive && this.player.health > 0 &&
            this.level01.showAllKeysContinueDecision()) {
          this.continueAllKeysPromptPending = false;
        }
      }
    }
    this.updateAdaptiveResolution(elapsed);
    this.hud.mobileControls?.setGameplayEnabled(this.menuState === 'Playing' && !this.isPaused);
    if (this.isPaused || this.menuState !== 'Playing' || document.hidden) {
      // The render loop starts before gameplay preparation creates the camera.
      // A direct call here throws on the very first frame, aborting the RAF
      // chain and leaving the first rendered gameplay image frozen on screen.
      this.cameraController?.setSprintIntensity(0, false);
    }

    if (!this.isPaused && !document.hidden) {
      try {
        this.update(delta, animationDelta, elapsed);
        this.loopFailureReported = false;
      } catch (error) {
        gameplayUpdateFailed = true;
        if (!this.loopFailureReported) {
          console.error('[Game] Gameplay update failed; keeping the render loop alive.', error);
          this.loopFailureReported = true;
        }
      }
    }
    // HTML video owns the Loading, Intro, MenuIdle and StartingGame screens.
    // Redrawing an empty/covered WebGL scene at 60 Hz competes with video
    // decoding on phones; render continuously only after gameplay begins.
    const saveSlotMenuOpen = !document.getElementById('save-slot-screen')?.classList.contains('hidden');
    if (this.menuState === 'Playing' && !document.hidden && !saveSlotMenuOpen) {
      try {
        this.sceneManager.render();
        gameplayRendered = true;
        this.confirmGameplayFrame();
      } catch (error) {
        if (!this.loopFailureReported) {
          console.error('[Game] Gameplay render failed; retrying on the next frame.', error);
          this.loopFailureReported = true;
        }
      }
    }

    // Calculate FPS
    this.frameCount++;
    if (currentTime - this.lastFpsCalcTime >= 1000) {
      this.currentFps = this.frameCount;
      this.frameCount = 0;
      this.lastFpsCalcTime = currentTime;
    }

    } catch (error) {
      if (!this.loopFailureReported) {
        console.error('[Game] Frame processing failed; recovering on the next frame.', error);
        this.loopFailureReported = true;
      }
    } finally {
      // A world-update error must not hide a valid scene behind a permanent
      // black canvas. Attempt a render independently, then always queue RAF.
      const saveSlotMenuOpen = !document.getElementById('save-slot-screen')?.classList.contains('hidden');
      if (!gameplayRendered && this.menuState === 'Playing' && !document.hidden && !saveSlotMenuOpen) {
        try {
          this.sceneManager.render();
          this.confirmGameplayFrame();
          if (!gameplayUpdateFailed) this.loopFailureReported = false;
        } catch (error) {
          if (!this.loopFailureReported) {
            console.error('[Game] Gameplay recovery render failed.', error);
            this.loopFailureReported = true;
          }
        }
      }
      this.scheduleLoopFrame();
    }
  }

  private scheduleLoopFrame(): void {
    if (this.loopFrameScheduled || this.diagnostics.isContextLost) return;
    this.loopFrameScheduled = true;
    requestAnimationFrame((time) => this.loop(time));
  }

  /** Keep the loading veil up until WebGL submits a frame with scene geometry. */
  private waitForFirstGameplayFrame(): Promise<void> {
    const renderer = this.sceneManager.renderer;
    // renderer.info keeps the previous render's counters until another call to
    // renderer.render(). Those counters may belong to the menu or an earlier
    // session, so never use them as proof that this Continue handoff rendered.
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        this.firstGameplayFrameWaiter = null;
        reject(new Error('No gameplay draw calls were submitted within 15 seconds.'));
      }, 15_000);
      this.firstGameplayFrameWaiter = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        this.firstGameplayFrameWaiter = null;
        console.info('[StartupPerf] First playable scene frame submitted', {
          drawCalls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
        });
        resolve();
      };
    });
  }

  private confirmGameplayFrame(): void {
    const worldFloorReady = this.level01?.isGameplayWorldVisible() === true;
    const playerInScene = !!this.player?.mesh.visible && this.player.mesh.parent === this.sceneManager.scene;
    if (this.sceneManager.renderer.info.render.calls > 0 && worldFloorReady && playerInScene) {
      this.firstGameplayFrameWaiter?.();
    }
  }

  /**
   * Adjusts only the drawing resolution when real play-mode frame times fall
   * behind budget. Scene content and animation quality stay intact; this is a
   * best-effort safety net, not a promise that every device can sustain 60 FPS.
   */
  private updateAdaptiveResolution(elapsed: number): void {
    if (this.menuState !== 'Playing' || elapsed <= 0) return;
    const frameMs = Math.min(250, elapsed * 1000);
    const mobileDevice = isMobileDevice();
    // React to missed mobile frame budgets sooner so dynamic resolution and
    // distance LOD engage before several visible hitching seconds accumulate.
    this.frameTimeAverageMs += (frameMs - this.frameTimeAverageMs) * (mobileDevice ? 0.24 : 0.14);
    this.performanceSampleElapsed += elapsed;
    this.performanceAdjustCooldown = Math.max(0, this.performanceAdjustCooldown - elapsed);
    if (this.performanceSampleElapsed < 0.5 || this.performanceAdjustCooldown > 0) return;
    this.performanceSampleElapsed = 0;

    const lowPowerDevice = isLowPowerDevice();
    // Keep gameplay close to the 16.7 ms frame budget. Resolution scaling can
    // help fill rate, but it cannot relieve vegetation draw calls on an
    // integrated GPU. Engage distant-vegetation LOD before the frame average
    // has spent seconds in the visibly-stuttery 20+ ms range.
    const slowFrameThresholdMs = mobileDevice ? 18 : 19.5;
    if (this.frameTimeAverageMs > slowFrameThresholdMs) {
      this.sustainedSlowFrameSeconds += 0.5;
      this.sustainedFastFrameSeconds = 0;
      if (!this.adaptiveGrassReduced && this.sustainedSlowFrameSeconds >= 1) {
        this.adaptiveGrassReduced = true;
        // On a sustained frame-budget miss, shrink the visible vegetation radius
        // as well as its LOD. The terrain texture continues to cover the
        // distance, while near-player plants retain their authored detail.
        this.level01?.setGrassQuality(Math.min(this.renderQuality, 0.4));
      }
      if (!this.adaptiveShadowsDisabled && this.sustainedSlowFrameSeconds >= 1) {
        this.adaptiveShadowsDisabled = true;
        this.sceneManager.setDynamicShadowsEnabled(false);
      }
    } else if (this.frameTimeAverageMs < 15.5) {
      this.sustainedFastFrameSeconds += 0.5;
      this.sustainedSlowFrameSeconds = 0;
      if (this.adaptiveGrassReduced && this.sustainedFastFrameSeconds >= 8) {
        this.adaptiveGrassReduced = false;
        this.level01?.setGrassQuality(this.renderQuality);
      }
      if (this.adaptiveShadowsDisabled && this.sustainedFastFrameSeconds >= 8) {
        this.adaptiveShadowsDisabled = false;
        this.sceneManager.setDynamicShadowsEnabled(true);
      }
    } else {
      this.sustainedSlowFrameSeconds = 0;
      this.sustainedFastFrameSeconds = 0;
    }
    // Only the 3D canvas is scaled; touch controls and HUD keep native CSS
    // resolution. Allow a deeper mobile fallback for sustained GPU pressure.
    const minRenderScale = mobileDevice ? 0.6 : (lowPowerDevice ? 0.6 : 0.65);
    if (this.frameTimeAverageMs > (mobileDevice ? 16.9 : 17) && this.renderScale > minRenderScale) {
      this.renderScale = Math.max(minRenderScale, this.renderScale - (mobileDevice ? 0.16 : 0.12));
      this.fastFrameSeconds = 0;
      this.performanceAdjustCooldown = mobileDevice ? 0.75 : 0.9;
      this.applyRenderResolution();
      console.info(`[Performance] Frame time ${this.frameTimeAverageMs.toFixed(1)} ms; lowering render resolution to ${this.renderScale.toFixed(2)}x.`);
    } else if (this.frameTimeAverageMs < 15.5 && this.renderScale < 1) {
      this.fastFrameSeconds += 1;
      if (this.fastFrameSeconds >= 5) {
        this.renderScale = Math.min(1, this.renderScale + 0.04);
        this.fastFrameSeconds = 0;
        this.performanceAdjustCooldown = mobileDevice ? 2 : 1.5;
        this.applyRenderResolution();
      }
    } else {
      this.fastFrameSeconds = 0;
    }
  }

  private applyRenderResolution(): void {
    this.sceneManager.renderer.setPixelRatio(renderPixelRatio(this.renderQuality * this.renderScale));
  }

  private update(delta: number, animationDelta: number, realElapsed = delta): void {
    if (this.menuState !== 'Playing') return;
    this.inputManager.beginFrame();
    // Update Game Components
    if (this.gameOverActive) {
      this.cameraController.setSprintIntensity(0, false);
      this.player.update(delta, this.inputManager, this.cameraController, animationDelta);
      this.gameOverElapsed += delta;
      const center = this.player.mesh.position.clone().add(new THREE.Vector3(0, 1, 0));
      const angle = (this.gameOverElapsed / 12) * Math.PI * 2;
      this.sceneManager.camera.position.set(center.x + Math.sin(angle) * 6.2, center.y + 2.2 + Math.sin(angle * 0.5) * 0.25, center.z + Math.cos(angle) * 6.2);
      this.sceneManager.camera.lookAt(center);
      if (this.gameOverSpot) this.gameOverSpot.position.set(center.x, center.y + 8, center.z + 1);
    } else if (this.cinematicCamera.isActive()) {
      this.cameraController.setSprintIntensity(0, false);
      this.cinematicCamera.update(delta);
      // Still update player animations during cinematics
      this.player.update(delta, this.inputManager, this.cameraController, animationDelta);
    } else {
      this.player.update(delta, this.inputManager, this.cameraController, animationDelta);
      const specialCameraActive = this.player.isControlsLocked || this.player.isMovementLocked ||
        this.hud.isDialogueOpen();
      this.cameraController.setSprintIntensity(
        this.player.getSprintCameraIntensity(),
        !specialCameraActive,
      );
      if (!this.exitCinematicActive) this.cameraController.update(delta, this.inputManager);
    }
    this.hud.updateStaminaAnchor(this.player.mesh, this.sceneManager.camera, this.sceneManager.renderer.domElement);
    this.updateStaffCharge();

    // Freeze world simulation while the defeat vignette is active; keep the
    // render/mixer/camera loop alive so Continue remains animated and responsive.
    if (!this.gameOverActive && !this.exitBridgePromptActive && !this.exitCinematicActive) {
      this.spellSystem.update(delta, this.level01.levelColliders);
      this.level01.update(delta, this.player.mesh.position, Math.min(0.5, Math.max(0, realElapsed)));
    }

    // Update Debug Panel
    this.hud.updateDebugStats(
      this.currentFps,
      this.player.mesh.position.x,
      this.player.mesh.position.y,
      this.player.mesh.position.z,
      this.player.isGrounded ? 'Grounded' : 'Airborne',
      this.animationController.getCurrentState(),
      this.checkpointManager.getCurrentCheckpointId()
    );

    // Render is handled in loop()
  }

  private beginAttackInput(): void {
    if (!this.canUseGameplayActions() || this.attackInputHeld) return;
    this.attackInputHeld = true;
    if (this.player.isArmed() && this.player.staffEquipped && this.player.isGrounded) {
      this.staffChargeActive = true;
      this.staffChargeStartedAt = performance.now();
      this.player.beginStaffCharge();
      this.hud.setStaffCharge(true, 0);
    }
  }

  private finishAttackInput(): void {
    if (!this.attackInputHeld) return;
    this.attackInputHeld = false;
    if (this.staffChargeActive) {
      const heldSeconds = Math.max(0, (performance.now() - this.staffChargeStartedAt) / 1000);
      const chargeRatio = THREE.MathUtils.clamp(heldSeconds / 1.5, 0, 1);
      this.staffChargeActive = false;
      this.player.endStaffCharge();
      this.player.setStaffCharge(0);
      this.hud.setStaffCharge(false, 0);
      this.pendingStaffDamageMultiplier = heldSeconds < 0.15 ? 1 : 1 + 2 * chargeRatio;
      if (this.canUseGameplayActions()) this.inputManager.onLeftClick?.();
      else this.pendingStaffDamageMultiplier = 1;
      return;
    }
    if (this.canUseGameplayActions()) this.inputManager.onLeftClick?.();
  }

  private updateStaffCharge(): void {
    if (!this.staffChargeActive || !this.player || this.isPaused || this.menuState !== 'Playing') return;
    const ratio = THREE.MathUtils.clamp((performance.now() - this.staffChargeStartedAt) / 1500, 0, 1);
    this.player.setStaffCharge(ratio);
    this.hud.setStaffCharge(true, ratio);
  }

  private cancelStaffCharge(): void {
    this.attackInputHeld = false;
    this.staffChargeActive = false;
    this.pendingStaffDamageMultiplier = 1;
    if (this.player) {
      this.player.endStaffCharge();
      this.player.setStaffCharge(0);
      this.player.stopAttackAura();
      this.player.attachStaffToBack();
    }
    this.hud?.setStaffCharge(false, 0);
  }

  private canUseGameplayActions(): boolean {
    return this.menuState === 'Playing' && !this.isPaused && !!this.player &&
      !this.player.isControlsLocked && !this.player.isMovementLocked && !this.player.isAttacking;
  }

  public isGameOver(): boolean { return this.gameOverActive; }
  public isExitPromptActive(): boolean { return this.exitBridgePromptActive || this.exitCinematicActive; }

  public saveGame(showNotification = true): void {
    // Progress events call saveGame(false) from pickups/mechanisms. Coalesce
    // those writes outside the interaction frame so JSON serialization and
    // synchronous localStorage I/O cannot hitch the pickup animation.
    if (!showNotification) {
      if (this.suppressProgressWrites) return;
      this.scheduleProgressSave();
      return;
    }
    this.writeSaveGame(showNotification);
  }

  /** Explicit menu saves flush immediately; automatic progress saves are deferred. */
  public saveGameNow(showNotification = false, slotId = this.activeSaveSlot): void {
    this.activeSaveSlot = slotId;
    if (this.pendingSaveTimer !== null) {
      const idleWindow = window as Window & { cancelIdleCallback?: (id: number) => void };
      if (this.pendingSaveUsesIdleCallback) idleWindow.cancelIdleCallback?.(this.pendingSaveTimer);
      else window.clearTimeout(this.pendingSaveTimer);
      this.pendingSaveTimer = null;
    }
    this.writeSaveGame(showNotification);
  }

  private scheduleProgressSave(): void {
    if (this.pendingSaveTimer !== null) return;
    const flush = (): void => {
      this.pendingSaveTimer = null;
      this.writeSaveGame(false);
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (idleWindow.requestIdleCallback) {
      this.pendingSaveUsesIdleCallback = true;
      this.pendingSaveTimer = idleWindow.requestIdleCallback(flush, { timeout: 1800 });
    } else {
      this.pendingSaveUsesIdleCallback = false;
      this.pendingSaveTimer = window.setTimeout(flush, 400);
    }
  }

  private writeSaveGame(showNotification: boolean): void {
    const saveData = this.createCurrentSaveData();
    if (!saveData) return;
    setSaveSlot(this.activeSaveSlot, saveData);
    if (showNotification) this.subtitleSystem.show('Guardado', '¡Partida guardada exitosamente!');
  }

  private createCurrentSaveData(): SaveData | null {
    if (!this.gameplayPrepared || !this.player || !this.level01) return null;
    return {
      version: 8,
      slotId: this.activeSaveSlot,
      levelId: 'magic-academy-3d',
      playerPos: { x: this.player.mesh.position.x, y: this.player.mesh.position.y, z: this.player.mesh.position.z },
      playerRotY: this.player.mesh.rotation.y,
      health: this.player.health,
      lives: this.player.lives,
      maxHealth: this.player.maxHealth,
      mana: this.player.mana,
      maxMana: this.player.maxMana,
      hasStaff: this.player.hasStaff,
      staffEquipped: this.player.staffEquipped,
      ...this.level01.getStaffProgressionSaveData(),
      coinsCount: this.collectibleSystem.coinCount,
      collectedCoinIds: this.collectibleSystem.getCollectedCoinIds(),
      gekkoMissionState: this.level01.gekkoMissionState,
      checkpointId: this.checkpointManager.getCurrentCheckpointId(),
      collectedKeys: this.level01.collectedKeys,
      totalKeysCount: this.level01.totalKeysCount,
      progressionKeyIds: [...new Set([
        ...this.progressionKeyIds,
        ...LEVEL_PROGRESS_KEY_IDS.filter((keyId) => this.level01.collectedKeys[keyId]).map((keyId) => `nivel-1:${keyId}`),
      ])],
      completedLevelIds: [...this.completedLevelIds],
      pendingLevelUnlocks: [...this.pendingLevelUnlocks],
      curiosityHatchOpen: this.level01.isLavaVaultOpen,
      curiosityChestOpen: this.level01.curiosityChestOpen,
      curiosityCryptEntered: this.level01.isPlayerInsideCuriosityCrypt(),
      collectedLifePickupIds: this.level01.getCollectedLifePickupIds(),
      letterChallengeCompleted: this.level01.letterChallengeCompleted,
      manekiNekoCollected: this.level01.manekiNekoCollected,
      stateFlags: {
        staffFound: this.level01.stateFlags.staffFound,
        gekkoTalked: this.level01.stateFlags.gekkoTalked,
        bossCinematicPlayed: this.level01.stateFlags.bossCinematicPlayed,
        bossDefeated: this.level01.stateFlags.bossDefeated,
        introKeysCelebrated: this.level01.stateFlags.introKeysCelebrated,
        availableKeysCelebrated: this.level01.stateFlags.availableKeysCelebrated,
        level1_to_level2_story_seen: this.level1ToLevel2StorySeen
      },
      playTimeSeconds: Math.floor(this.playTimeBaseSeconds + this.sessionPlayTimeSeconds),
      timestamp: Date.now()
    };
  }

  public loadGame(slotId = this.activeSaveSlot, suppressAvailableKeysCelebration = false): boolean {
    const data = getSaveSlots()[slotId] as SaveData | null;
    if (!data) {
      this.subtitleSystem.show('Guardado', 'No se encontró ninguna partida guardada.');
      return false;
    }
    try {
      if (data.version !== undefined && ![1, 2, 3, 4, 5, 6, 7, 8].includes(data.version as number)) throw new Error('Versión de partida no compatible.');
      if (typeof data.lives === 'number' && Number.isFinite(data.lives)) this.player.lives = THREE.MathUtils.clamp(Math.floor(data.lives), 0, PlayerController.MAX_LIVES);
      this.hud.setLives(this.player.lives);
      if (data.playerPos) {
        this.player.mesh.position.set(data.playerPos.x ?? 0, data.playerPos.y ?? 0, data.playerPos.z ?? 0);
      }
      if (data.playerRotY !== undefined) {
        this.player.mesh.rotation.y = data.playerRotY;
      }
      if (data.health !== undefined) {
        this.player.health = data.health;
        this.hud.setHealth(this.player.health, this.player.maxHealth);
      }
      if (data.mana !== undefined) {
        this.player.mana = data.mana;
        this.hud.setMana(this.player.mana, this.player.maxMana);
      }
      if (data.hasStaff) {
        // Old saves only had hasStaff; treat that as equipped so continuing
        // a collected-staff save restores both the weapon mode and back socket.
        this.player.obtainWeapon('STAFF', data.staffEquipped !== false);
        if (data.staffEquipped === false) this.player.unequipStaff();
      }
      this.level01.restoreStaffProgression(Number(data.powerOrbs) || 0, Number(data.staffUpgradeLevel) || 1);
      this.level01.restoreCollectedLifePickupIds(data.collectedLifePickupIds);
      if (data.coinsCount !== undefined) {
        this.collectibleSystem.coinCount = data.coinsCount;
        this.hud.setCoinCount(this.collectibleSystem.coinCount);
      }
      this.collectibleSystem.restoreCollectedCoinIds(data.collectedCoinIds);
      if (data.gekkoMissionState) {
        this.level01.gekkoMissionState = data.gekkoMissionState;
      }
      if (typeof data.checkpointId === 'number') this.checkpointManager.setActiveCheckpoint(data.checkpointId);
      if (data.collectedKeys && typeof data.collectedKeys === 'object') {
        const migratedKeys = { ...data.collectedKeys };
        // Gargoyle lighting is a side activity, not one of the six key rewards.
        // Qi has its own sixth slot; migrate its temporary seventh-slot save ID.
        if (migratedKeys.key7_qi_celestial === true) migratedKeys.key6_qi_celestial = true;
        delete migratedKeys.key6_gargoyles;
        delete migratedKeys.key4_gargoyles;
        delete migratedKeys.key7_qi_celestial;
        this.level01.restoreCollectedKeys(migratedKeys);
      }
      this.progressionKeyIds = new Set(Array.isArray(data.progressionKeyIds)
        ? data.progressionKeyIds.filter((keyId): keyId is string => typeof keyId === 'string')
        : []);
      for (const keyId of LEVEL_PROGRESS_KEY_IDS) if (this.level01.collectedKeys[keyId]) this.progressionKeyIds.add(`nivel-1:${keyId}`);
      this.completedLevelIds = new Set(Array.isArray(data.completedLevelIds)
        ? data.completedLevelIds.filter((levelId): levelId is string =>
          typeof levelId === 'string' && CAMPAIGN_CARDS.some((card) => card.saveId === levelId)
        )
        : []);
      this.pendingLevelUnlocks = new Set(Array.isArray(data.pendingLevelUnlocks)
        ? data.pendingLevelUnlocks.filter((level): level is number => Number.isInteger(level) && level > 1 && level <= CAMPAIGN_LEVEL_COUNT)
        : []);
      if (data.stateFlags && typeof data.stateFlags === 'object') {
        Object.assign(this.level01.stateFlags, data.stateFlags);
      }
      this.level1ToLevel2StorySeen = data.stateFlags?.level1_to_level2_story_seen === true;
      this.level01.restoreLetterChallengeCompleted(data.letterChallengeCompleted === true);
      this.level01.restoreManekiNekoCollected(data.manekiNekoCollected === true);
      this.hud.setManekiNekoOwned(data.manekiNekoCollected === true);
      this.level01.restoreStaffChest();
      this.level01.restoreCuriosityPuzzle(
        data.curiosityHatchOpen === true || (data.version === 1 && (Number(data.totalKeysCount) || 0) >= 3),
        data.curiosityChestOpen === true,
        data.version === 1 && (Number(data.totalKeysCount) || 0) >= 3
      );
      // Older saves did not persist the room flag. Infer it from the authored
      // crypt floor location so Continue does not leave the camera below the
      // outdoor terrain, which looks like a black, frozen gameplay screen.
      this.level01.restoreCryptPresence(data.curiosityCryptEntered);
      // Older saves only recorded that the intro cinematic had played. Allow
      // that encounter to be attempted again unless its victory was saved.
      this.level01.stateFlags.bossDefeated = data.stateFlags?.bossDefeated === true;
      this.level01.stateFlags.bossCinematicPlayed = this.level01.stateFlags.bossDefeated;
      this.level01.restoreBossDefeated();
      // A saved boss victory can interrupt its reward cinematic. Resolve the
      // pending, mission-defined reward idempotently when the save is restored.
      if (this.level01.stateFlags.bossDefeated && !this.level01.collectedKeys.key2_boss) {
        this.level01.awardKey('key2_boss');
      }
      this.level01.stateFlags.introCompleted = true;
      this.activeSaveSlot = slotId;
      this.playTimeBaseSeconds = Math.max(0, Number(data.playTimeSeconds) || 0);
      this.sessionPlayTimeSeconds = 0;
      this.subtitleSystem.show('Cargado', '¡Partida cargada exitosamente!');
      this.level01.showAvailableKeysCelebrationIfReady(suppressAvailableKeysCelebration);
      console.log('[SaveSystem] Game loaded:', data);
      return true;
    } catch (e) {
      console.error('[SaveSystem] Error loading savegame:', e);
      this.subtitleSystem.show('Guardado', 'No se pudo cargar la partida guardada.');
      return false;
    }
  }

  /** Record a campaign key once and announce a newly crossed level threshold. */
  public registerProgressionKey(levelId: string, keyId: string): void {
    const previousUnlocked = highestUnlockedLevel(this.progressionKeyIds.size);
    this.progressionKeyIds.add(`${levelId}:${keyId}`);
    const unlocked = highestUnlockedLevel(this.progressionKeyIds.size);
    if (unlocked > previousUnlocked) {
      this.pendingLevelUnlocks.add(unlocked);
      this.showProgressionUnlockChoice(unlocked, this.progressionKeyIds.size);
      this.saveGameNow(false);
    }
  }

  /** Present the compact level-exit choice as soon as a key threshold unlocks a level. */
  private showProgressionUnlockChoice(level: number, keyCount: number): void {
    this.inputManager.resetInputs();
    this.player.isControlsLocked = true;
    this.player.isMovementLocked = true;
    this.player.velocity.set(0, 0, 0);
    this.player.forceIdle();
    this.hud.showDialogueChoices(
      `NIVEL ${level} DESBLOQUEADO`,
      `Reuniste ${keyCount} llaves celestiales. El portal ya está disponible. ¿Qué quieres hacer?`,
      [
        { label: 'Continuar explorando', value: 'accept' },
        { label: 'Ir a selección de nivel', value: 'decline' },
      ],
      (choice) => {
        if (choice === 'decline') {
          void this.openLevelSelectorFromGameplay();
          return;
        }
        this.player.isControlsLocked = false;
        this.player.isMovementLocked = false;
        this.player.forceIdle();
        this.saveGameNow(false);
      },
      {
        placement: 'bottom',
        type: level === 2 ? 'level-2-unlock' : 'level-exit',
        cameraBehavior: {
          onOpen: () => this.setKeysRewardCloseup(true),
          onClose: () => this.setKeysRewardCloseup(false),
        },
      },
    );
  }

  public consumeLevelUnlockAnimation(level: number): boolean {
    if (!this.pendingLevelUnlocks.delete(level)) return false;
    this.saveGameNow(false);
    return true;
  }

  public getCampaignKeyCount(): number { return this.progressionKeyIds.size; }
  public getHighestUnlockedCampaignLevel(): number { return highestUnlockedLevel(this.progressionKeyIds.size); }

  /** Only a fully completed level counts toward the all-levels secret reward. */
  public registerCampaignLevelCompletion(levelId: string, completionPercent: number): void {
    const campaignLevel = CAMPAIGN_CARDS.find((card) => card.saveId === levelId);
    if (completionPercent < 100 || !campaignLevel?.implemented || this.completedLevelIds.has(levelId)) return;
    this.completedLevelIds.add(levelId);
    this.saveGameNow(false);
    if (isCampaignRewardComplete([...this.completedLevelIds])) this.mainMenu.showCampaignRewardUnlocked();
  }
}
