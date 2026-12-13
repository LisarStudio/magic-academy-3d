import { getControlModePreference, setControlModePreference, type ControlModePreference } from '../core/ControlMode';
import { getActiveSaveSlot, getSaveSlots } from '../core/SaveSlotStore';
import type { SaveData } from '../core/SaveSlotStore';
import { getSaveProgress } from '../core/GameProgress';
import { CAMPAIGN_CARDS, CAMPAIGN_LEVEL_COUNT, highestUnlockedLevel, isCampaignRewardComplete, keysRequiredForLevel, progressionKeyCount } from '../core/LevelProgression';
import { SaveSlotMenu, type ProgressExitDestination, type SaveSlotMenuMode } from './SaveSlotMenu';

export type MenuState = 'Loading' | 'Intro' | 'MenuIdle' | 'StartingGame' | 'Playing';
export type StartMode = 'new' | 'continue';

export interface MenuPreferences {
  music: number;
  effects: number;
  quality: number;
}

interface MainMenuCallbacks {
  onStateChange: (state: MenuState) => void;
  onStartIntroMusic: () => Promise<boolean>;
  onBeginTransition: (mode: StartMode, slotId: number) => void;
  onTransitionVideoReady?: (mode: StartMode) => void;
  onTransitionComplete: (mode: StartMode, slotId: number) => Promise<void> | void;
  onGameplayFrameReady?: () => Promise<void>;
  onNarrativeStart?: () => Promise<void> | void;
  onIntroPrologueStart?: () => void;
  onSaveSlotAction?: (mode: 'save' | 'load', slotId: number) => boolean;
  onSaveSlotClosed?: () => void;
  onPreferences: (preferences: MenuPreferences) => void;
  onSelect: () => void;
  onProgressCoinTick?: (index: number) => void;
  consumeLevelUnlockAnimation?: (level: number) => boolean;
  onReturnToMenu?: () => void;
}

const PREFERENCES_KEY = 'lisar_menu_preferences_v2';
const LEGACY_PREFERENCES_KEY = 'lisar_menu_preferences_v1';

export class MainMenu {
  private readonly callbacks: MainMenuCallbacks;
  private readonly studioIntroVideo = document.getElementById('studio-intro-video') as HTMLVideoElement;
  private readonly introVideo = document.getElementById('intro-video') as HTMLVideoElement;
  private readonly idleVideo = document.getElementById('idle-video') as HTMLVideoElement;
  private readonly startVideo = document.getElementById('start-video') as HTMLVideoElement;
  private readonly introSkipButton = document.getElementById('intro-skip') as HTMLButtonElement;
  private readonly loadingPanel = document.getElementById('loading-panel')!;
  private readonly startIntroButton = document.getElementById('btn-start-intro') as HTMLButtonElement;
  private readonly mainMenu = document.getElementById('main-menu')!;
  private readonly dialog = document.getElementById('menu-dialog')!;
  private readonly dialogTitle = document.getElementById('dialog-title')!;
  private readonly optionsContent = document.getElementById('options-content')!;
  private readonly creditsContent = document.getElementById('credits-content')!;
  private readonly creditsActions = document.querySelector('.credits-actions')!;
  private readonly confirmContent = document.getElementById('confirm-content')!;
  private readonly dialogError = document.getElementById('dialog-error')!;
  private readonly levelSelectorContent = document.getElementById('level-selector-content')!;
  private readonly levelSelectorHome = this.levelSelectorContent.parentElement!;
  private levelSelectorScreen: HTMLElement | null = null;
  private readonly saveSlotMenu: SaveSlotMenu;
  private readonly continueButton = document.getElementById('btn-continue') as HTMLButtonElement;
  private readonly newGameButton = document.getElementById('btn-new-game') as HTMLButtonElement;
  private readonly menuButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.menu-actions button'));
  private state: MenuState = 'Loading';
  private startMode: StartMode = 'new';
  private startSlotId = 0;
  private preferences: MenuPreferences = { music: 0.5, effects: 0.8, quality: 1 };
  private errorRetry: (() => void) | null = null;
  private loadingRetry: () => void = () => window.location.reload();
  private transitionStarted = false;
  private transitionFinishing = false;
  private startVideoExitStarted = false;
  private startVideoExitWatchdog = 0;
  private storyIrisOverlay: HTMLElement | null = null;
  private startVideoReady = false;
  private startVideoPreparation: Promise<void> | null = null;
  private loadingTipTimer = 0;
  private loadingTipIndex = 0;
  private readonly loadingTips = [
    'Pulsa Acción junto al cofre para recoger el Báculo.',
    'Golpe ataca; con el Báculo usarás nuevos movimientos.',
    'Esquiva el ataque anunciado del cangrejo y contraataca.',
    'Encuentra llaves para abrir cerraduras antiguas.',
    'Ayuda a Gekko para conseguir monedas.'
  ];
  private introStartPending = false;
  private studioIntroCompleted = false;
  private introFallbackStarted = false;
  private introSkipPending = false;
  private introExitPending = false;
  private storyPlayed = false;
  private inGameLoadingShownAt = 0;
  private inGameLoadingVideoPlay: Promise<boolean> = Promise.resolve(false);
  private inGameLoadingProgress = 0;
  private inGameLoadingProgressTimer = 0;
  private storyMusic: HTMLAudioElement | null = null;
  private storyVoice: HTMLAudioElement | null = null;
  private readonly storyVoicePool: HTMLAudioElement[] = [];
  private storyAudioPrimed = false;
  private readonly levelTransitionVoicePool: HTMLAudioElement[] = [];
  private levelTransitionAudioPrimed = false;
  private storyOverlay: HTMLElement | null = null;
  private storyTimer = 0;
  private storyMusicFadeToken = 0;

  constructor(callbacks: MainMenuCallbacks) {
    this.callbacks = callbacks;
    this.saveSlotMenu = new SaveSlotMenu((index) => callbacks.onProgressCoinTick?.(index));
    const base = import.meta.env.BASE_URL;
    // Keep the source in index.html so the browser can begin decoding the
    // muted studio ident before the 3D bootstrap has finished constructing.
    this.studioIntroVideo.muted = true;
    this.studioIntroVideo.playsInline = true;
    this.studioIntroVideo.addEventListener('error', () => {
      console.warn('[MainMenu] Lisar Studio ident is unavailable; continuing with the game intro.');
    });
    const mobileMedia = window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    const introPath = mobileMedia
      ? 'assets/cinematics/optimized/wukong-intro-mobile.mp4'
      : 'assets/cinematics/optimized/wukong-intro-desktop.mp4';
    const idlePath = mobileMedia
      ? 'assets/cinematics/optimized/wukong-menu-idle-mobile.mp4'
      : 'assets/cinematics/optimized/wukong-menu-idle-desktop.mp4';
    this.introVideo.setAttribute('fetchpriority', 'high');
    this.introVideo.src = `${base}${introPath}?v=${__APP_VERSION__}`;
    this.idleVideo.preload = 'none';
    this.idleVideo.src = `${base}${idlePath}?v=${__APP_VERSION__}`;
    this.idleVideo.loop = true;
    this.startVideo.preload = 'none';
    this.startVideo.src = `${base}assets/cinematics/wukong-start.mp4?v=${__APP_VERSION__}`;
    this.introVideo.addEventListener('progress', () => this.updateIntroProgress());
    this.introVideo.addEventListener('loadedmetadata', () => this.updateIntroProgress());
    this.loadPreferences();
    this.bindEvents();
    this.startIntroButton.addEventListener('click', () => void this.playIntro(true));
    this.refreshContinueButton();
    document.getElementById('project-version')!.textContent = `Edición Reino Celestial · v${__APP_VERSION__.split('+')[0]}`;
    document.getElementById('project-version')!.title = `Versión técnica ${__APP_VERSION__}\nCommit ${__BUILD_COMMIT__}\nBuild ${__BUILD_ID__}\n${__BUILD_TIME_UTC__} UTC`;
  }

  private setState(state: MenuState): void {
    this.state = state;
    this.callbacks.onStateChange(state);
  }

  /** Return to the existing animated main menu without reloading the page. */
  public async returnToMainMenu(waitForIdleVideoFrame = true): Promise<void> {
    this.transitionStarted = false;
    this.introExitPending = false;
    // Gameplay result and pause overlays are siblings of the title screen, so
    // they must be dismissed explicitly before bringing the menu back.
    ['victory-screen', 'game-over-screen', 'pause-screen', 'in-game-loading-screen'].forEach((id) => {
      document.getElementById(id)?.classList.add('hidden');
    });
    this.introVideo.pause();
    this.introVideo.classList.remove('is-visible');
    this.startVideo.pause();
    this.startVideo.classList.remove('is-visible');
    this.dialog.classList.add('hidden');
    this.loadingPanel.classList.add('hidden');
    this.mainMenu.classList.remove('hidden');
    this.mainMenu.classList.remove('is-leaving');
    document.getElementById('start-screen')?.classList.remove('hidden');
    const backdrop = document.getElementById('cinematic-backdrop');
    backdrop?.classList.remove('hidden', 'is-ending');
    backdrop?.classList.add('is-menu-idle');
    if (backdrop) backdrop.style.background = '';
    this.loadOfficialMenuLogo();
    this.setState('MenuIdle');
    this.refreshContinueButton();
    this.callbacks.onReturnToMenu?.();
    this.idleVideo.currentTime = 0;
    try {
      const playback = this.idleVideo.play();
      if (waitForIdleVideoFrame) {
        await playback;
        await this.waitForVideoFrame(this.idleVideo);
        this.idleVideo.classList.add('is-visible');
      } else {
        void playback.then(() => this.idleVideo.classList.add('is-visible')).catch(() => this.idleVideo.classList.remove('is-visible'));
      }
    } catch (error) {
      console.warn('[MainMenu] Idle menu video could not resume after returning from gameplay.', error);
      // Keep the main menu usable even when mobile Safari defers video playback.
      this.idleVideo.classList.remove('is-visible');
    }
  }

  public setLoadingProgress(loaded: number, total: number, asset?: string): void {
    const bar = document.getElementById('loading-progress')!;
    const percent = document.getElementById('loading-percent')!;
    const status = document.getElementById('loading-status')!;
    const ratio = total > 0 ? Math.max(0, Math.min(1, loaded / total)) : 0;
    bar.classList.remove('loading-progress-indeterminate');
    bar.style.width = `${Math.round(ratio * 100)}%`;
    percent.textContent = total > 0 ? `${Math.round(ratio * 100)}%` : 'Cargando…';
    if (asset) status.textContent = `Cargando ${this.friendlyAssetName(asset)}…`;
  }

  public setStartupLoadingStatus(message: string): void {
    document.getElementById('loading-status')!.textContent = message;
    const progress = document.getElementById('loading-progress')!;
    progress.style.width = '';
    progress.classList.add('loading-progress-indeterminate');
    document.getElementById('loading-percent')!.textContent = 'Preparando…';
  }

  /** Mobile browsers may defer video downloads until a user gesture. Offer the
   * gesture immediately so startup never waits on a preload that Safari/iOS
   * is allowed to postpone indefinitely. The actual cinematic still starts
   * only after both the music and its first decoded frame are ready. */
  public showMobileIntroGate(): void {
    if (this.state !== 'Loading') return;
    this.loadingPanel.classList.remove('hidden');
    this.loadingPanel.classList.remove('is-dismissing');
    this.mainMenu.classList.add('hidden');
    this.startIntroButton.textContent = 'Comenzar';
    this.startIntroButton.classList.remove('hidden');
    document.getElementById('btn-retry-loading')!.classList.add('hidden');
    document.getElementById('loading-status')!.textContent = 'Toca Comenzar para preparar y reproducir la introducción.';
    document.getElementById('loading-percent')!.textContent = 'Listo para iniciar';
    const progress = document.getElementById('loading-progress')!;
    progress.classList.add('loading-progress-indeterminate');
    progress.style.width = '';
  }

  private updateIntroProgress(): void {
    if (this.state !== 'Loading') return;
    const video = this.introVideo;
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0 || video.buffered.length === 0) return;
    const buffered = video.buffered.end(video.buffered.length - 1);
    const percent = Math.round(Math.max(0, Math.min(1, buffered / duration)) * 100);
    const bar = document.getElementById('loading-progress')!;
    bar.classList.remove('loading-progress-indeterminate');
    bar.style.width = `${percent}%`;
    document.getElementById('loading-status')!.textContent = 'Preparando la introducción…';
    document.getElementById('loading-percent')!.textContent = `${percent}% del video disponible`;
  }

  public prepareIntroVideo(): Promise<void> {
    return this.waitForVideoData(this.introVideo, 'La_leyenda_de_Wukong_Intro');
  }

  public showInGameLoading(): void {
    const screen = document.getElementById('in-game-loading');
    if (!screen) return;
    this.inGameLoadingShownAt = performance.now();
    screen.dataset.loadingShownAt = String(this.inGameLoadingShownAt);
    delete screen.dataset.loadingHiddenAt;
    document.getElementById('btn-retry-in-game-loading')?.classList.add('hidden');
    const video = document.getElementById('in-game-loading-video') as HTMLVideoElement | null;
    const base = import.meta.env.BASE_URL;
    const poster = document.getElementById('in-game-loading-poster') as HTMLImageElement | null;
    if (poster) {
      poster.fetchPriority = 'high';
      poster.src = `${base}assets/ui/wukong-loading-poster.webp?v=${__APP_VERSION__}`;
      poster.onerror = () => { poster.hidden = true; };
    }
    screen.querySelectorAll<HTMLImageElement>('img[data-loading-src]').forEach((image) => {
      image.fetchPriority = 'high';
      const assetPath = image.dataset.loadingSrc ?? '';
      const cleanPath = assetPath.replace(/^\/+/, '');
      const candidates = [
        `${base}${cleanPath}?v=${__APP_VERSION__}`,
        new URL(cleanPath, document.baseURI).href,
        new URL(`/magic-academy-3d/${cleanPath}`, window.location.href).href,
      ].filter((url, index, all) => all.indexOf(url) === index);
      let candidateIndex = 0;
      image.onerror = () => {
        candidateIndex++;
        if (candidateIndex < candidates.length) {
          image.src = candidates[candidateIndex];
          return;
        }
        console.error(`[LoadingScreen] Could not load UI art: ${assetPath}`, candidates);
        image.hidden = true;
      };
      image.src = candidates[0];
      delete image.dataset.loadingSrc;
    });
    if (video) {
      video.poster = poster?.src || `${base}assets/ui/wukong-loading-poster.webp?v=${__APP_VERSION__}`;
      // Let the transformed video element display its own poster, so its fallback
      // framing matches the live animation and never puts Wukong back under the UI.
      screen.style.backgroundImage = 'none';
      video.setAttribute('fetchpriority', 'high');
      video.preload = 'auto';
      this.primeInGameLoadingAnimation();
      video.loop = true;
      video.onplaying = () => screen.classList.add('has-playing-video');
      video.onwaiting = () => screen.classList.remove('has-playing-video');
      video.onerror = () => screen.classList.remove('has-playing-video');
    }
    // Keep the work completed underneath the story and visibly advance while
    // the final scene initialization steps finish.
    const bar = document.getElementById('in-game-loading-progress');
    bar?.classList.remove('is-indeterminate');
    if (bar) bar.style.width = `${this.inGameLoadingProgress}%`;
    const label = document.getElementById('in-game-loading-status');
    if (label) label.textContent = 'Preparando el nivel…';
    const count = document.getElementById('in-game-loading-count');
    if (count) count.textContent = 'Cargando recursos del nivel';
    window.clearInterval(this.inGameLoadingProgressTimer);
    const progressStarted = performance.now();
    this.inGameLoadingProgressTimer = window.setInterval(() => {
      const timedProgress = Math.min(90, Math.round((performance.now() - progressStarted) / 5000 * 90));
      this.inGameLoadingProgress = Math.max(this.inGameLoadingProgress, timedProgress);
      const progressBar = document.getElementById('in-game-loading-progress');
      if (progressBar) progressBar.style.width = `${this.inGameLoadingProgress}%`;
    }, 100);
    this.loadingTipIndex = Math.floor(Math.random() * this.loadingTips.length);
    this.updateLoadingTip();
    window.clearInterval(this.loadingTipTimer);
    this.loadingTipTimer = window.setInterval(() => this.updateLoadingTip(), 5000);
    screen.classList.remove('hidden');
    screen.classList.add('is-visible');
  }

  /** Fetch the short loading movie under the story, ahead of level resources. */
  public primeInGameLoadingAnimation(): void {
    const video = document.getElementById('in-game-loading-video') as HTMLVideoElement | null;
    if (!video) return;
    const base = import.meta.env.BASE_URL;
    video.preload = 'auto';
    video.setAttribute('fetchpriority', 'high');
    video.poster = `${base}assets/ui/wukong-loading-poster.webp?v=${__APP_VERSION__}`;
    if (!video.src.includes('wukong-loading-background-4s.mp4')) {
      video.src = `${base}assets/ui/wukong-loading-background-4s.mp4?v=${__APP_VERSION__}`;
      video.load();
    }
  }

  /** Start the full loading movie as soon as the loading screen is shown, while
   * remaining level resources prepare underneath it. */
  public startInGameLoadingAnimation(): void {
    const video = document.getElementById('in-game-loading-video') as HTMLVideoElement | null;
    if (!video) return;
    video.loop = false;
    this.inGameLoadingVideoPlay = new Promise<boolean>((resolve) => {
      let settled = false;
      let metadataTimer = 0;
      let playbackStartTimer = 0;
      let playbackStarted = false;
      const finish = (played: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(metadataTimer);
        window.clearTimeout(playbackStartTimer);
        video.removeEventListener('playing', onPlaying);
        resolve(played);
      };
      const onPlaying = () => finish(true);
      const startPlayback = () => {
        if (playbackStarted) return;
        playbackStarted = true;
        video.removeEventListener('loadedmetadata', startPlayback);
        video.addEventListener('playing', onPlaying, { once: true });
        if (Number.isFinite(video.duration) && video.duration > 0) {
          // Keep the transition clip moving without making it part of gameplay readiness.
          video.playbackRate = 1.1;
        }
        try { video.currentTime = 0; } catch { /* Metadata can still be settling. */ }
        // Some embedded browsers leave play() pending until a decoded frame
        // arrives. Do not let that promise hold the gameplay handoff hostage.
        playbackStartTimer = window.setTimeout(() => finish(false), 1200);
        void video.play().then(() => finish(true)).catch(() => finish(false));
      };
      const mediaFailed = () => {
        video.removeEventListener('loadedmetadata', startPlayback);
        finish(false);
      };
      video.addEventListener('error', mediaFailed, { once: true });
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) startPlayback();
      else {
        video.addEventListener('loadedmetadata', startPlayback, { once: true });
        // If the timeout elapses, leave the metadata listener alive so the
        // animation can still begin during a slow level preparation.
        metadataTimer = window.setTimeout(() => {
          if (video.readyState >= HTMLMediaElement.HAVE_METADATA) startPlayback();
          else finish(false);
        }, 3000);
      }
    });
  }

  public setInGameLoadingProgress(loaded: number, total: number, asset?: string, phase = 'Cargando recursos'): void {
    const bar = document.getElementById('in-game-loading-progress');
    const label = document.getElementById('in-game-loading-status');
    const count = document.getElementById('in-game-loading-count');
    if (!bar || !label || !count) return;
    if (total <= 0) {
      this.setInGameLoadingIndeterminate(phase);
      return;
    }
    const ratio = Math.max(0, Math.min(1, loaded / total));
    this.inGameLoadingProgress = Math.max(this.inGameLoadingProgress, Math.round(ratio * 90));
    bar.classList.remove('is-indeterminate');
    bar.style.width = `${this.inGameLoadingProgress}%`;
    bar.parentElement?.parentElement?.setAttribute('aria-valuenow', `${this.inGameLoadingProgress}`);
    label.textContent = asset ? `${phase}: ${this.friendlyAssetName(asset)}` : phase;
    count.textContent = `${loaded} de ${total} recursos`;
  }

  public setInGameLoadingIndeterminate(message: string): void {
    const bar = document.getElementById('in-game-loading-progress');
    if (bar) {
      bar.classList.add('is-indeterminate');
      bar.style.width = '';
    }
    bar?.parentElement?.parentElement?.removeAttribute('aria-valuenow');
    const label = document.getElementById('in-game-loading-status');
    if (label) label.textContent = message;
    const count = document.getElementById('in-game-loading-count');
    if (count) count.textContent = 'Preparando la partida…';
  }

  public async completeInGameLoading(minimumVisibleMs = 1100): Promise<void> {
    // Continue is a direct save restore, so keep its decorative loading veil
    // brief once a real gameplay frame has rendered. New Game keeps a longer
    // minimum to make the story-to-world handoff readable.
    const loadingDeadline = this.inGameLoadingShownAt + minimumVisibleMs;
    const bar = document.getElementById('in-game-loading-progress');
    if (bar) {
      bar.classList.remove('is-indeterminate');
      bar.style.width = '100%';
    }
    bar?.parentElement?.parentElement?.setAttribute('aria-valuenow', '100');
    const label = document.getElementById('in-game-loading-status');
    if (label) label.textContent = 'Partida lista';
    const count = document.getElementById('in-game-loading-count');
    if (count) count.textContent = 'Recursos esenciales preparados';
    const screen = document.getElementById('in-game-loading');
    if (!screen) return;
    const video = document.getElementById('in-game-loading-video') as HTMLVideoElement | null;
    // Loading media is decorative. The world frame is already ready, so never
    // wait on metadata, decoding, or the clip's end before revealing gameplay.
    void this.inGameLoadingVideoPlay;
    if (video && !video.error && video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      video.loop = false;
      if (video.paused && !video.ended) {
        // Start playback opportunistically; decoding is never a gameplay gate.
        void video.play().catch(() => { /* The poster remains as a visual fallback. */ });
      }
      if (!video.ended && !video.error && !video.paused) await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(fallback);
          video.removeEventListener('ended', finish);
          video.removeEventListener('error', finish);
          resolve();
        };
        video.addEventListener('ended', finish, { once: true });
        video.addEventListener('error', finish, { once: true });
        // A damaged/unsupported media file must not strand the player here.
        // The scene is ready before this method is called. Finish the loading
        // veil at the short minimum display time even if video decode stalls.
        const fallback = window.setTimeout(finish, Math.max(0, loadingDeadline - performance.now()));
        if (video.ended || video.error) finish();
      });
    }
    const minimumDisplayRemaining = loadingDeadline - performance.now();
    if (minimumDisplayRemaining > 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, minimumDisplayRemaining));
    }
    // Fade the moving scene and UI to a real black frame first, then lift that
    // black overlay to reveal the already-rendered level cleanly.
    screen.classList.add('is-fading-to-black');
    await new Promise<void>((resolve) => window.setTimeout(resolve, 320));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    screen.classList.remove('is-visible');
    await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
    screen.classList.add('hidden');
    screen.classList.remove('is-fading-to-black');
    const loadingVisibleMs = performance.now() - this.inGameLoadingShownAt;
    screen.dataset.loadingHiddenAt = String(performance.now());
    console.info(`[LoadingPerf] Loading veil visible for ${loadingVisibleMs.toFixed(1)} ms.`);
    window.clearInterval(this.loadingTipTimer);
    window.clearInterval(this.inGameLoadingProgressTimer);
    const loadingVideo = document.getElementById('in-game-loading-video') as HTMLVideoElement | null;
    if (loadingVideo) {
      loadingVideo.pause();
      loadingVideo.loop = false;
    }
    screen.classList.remove('has-playing-video');
    this.inGameLoadingProgress = 100;
  }

  public failInGameLoading(message: string): void {
    const status = document.getElementById('in-game-loading-status');
    if (status) status.textContent = message;
    document.getElementById('btn-retry-in-game-loading')?.classList.remove('hidden');
    window.clearInterval(this.loadingTipTimer);
  }

  private updateLoadingTip(): void {
    const tip = document.getElementById('in-game-loading-tip');
    if (!tip) return;
    const offset = 1 + Math.floor(Math.random() * (this.loadingTips.length - 1));
    this.loadingTipIndex = (this.loadingTipIndex + offset) % this.loadingTips.length;
    tip.textContent = this.loadingTips[this.loadingTipIndex];
  }

  private loadOfficialMenuLogo(): void {
    const logo = document.querySelector<HTMLImageElement>('.wukong-logo');
    const path = logo?.dataset.menuLogo;
    if (!logo || !path || logo.src) return;
    logo.fetchPriority = 'low';
    logo.src = `${import.meta.env.BASE_URL}${path}?v=${__APP_VERSION__}`;
    delete logo.dataset.menuLogo;
  }

  private friendlyAssetName(url: string): string {
    const name = decodeURIComponent(url.split('/').pop()?.split('?')[0] || 'recursos');
    if (/wukong|player/i.test(name)) return 'a Wukong';
    if (/fbx|idle|run|jump/i.test(name)) return 'las animaciones';
    return 'los recursos';
  }

  public async playIntro(userInitiated = false): Promise<void> {
    if (this.introStartPending || this.state === 'Intro') return;
    this.introStartPending = true;
    try {
      this.setState('Loading');
      await this.playStudioIntro();
      const audioStart = this.callbacks.onStartIntroMusic();
      // Video playback is muted so browsers can autoplay it on first visit.
      // Audio can be denied until the first user gesture; never hold the
      // cinematic or show a "Comenzar" gate while that happens.
      void audioStart.then((started) => {
        if (!started) console.info('[MainMenu] Intro music will start after the browser receives a user gesture.');
      }).catch((error: unknown) => console.warn('[MainMenu] Intro music is deferred by the browser.', error));
      await this.startIntroVideo();
    } catch (error) {
      const mediaError = error instanceof Error ? error : new Error(String(error));
      console.error('[MainMenu] Intro playback failed:', this.describeVideoFailure(this.introVideo, mediaError));
      if (mediaError.name === 'NotAllowedError' && !userInitiated) {
        console.warn('[MainMenu] Browser blocked the studio ident; continuing directly to the game intro.', mediaError);
        this.studioIntroCompleted = true;
        try {
          await this.startIntroVideo();
        } catch (fallbackError) {
          console.error('[MainMenu] Game intro autoplay is also blocked.', fallbackError);
          this.handleIntroMediaError();
        }
      }
      else this.handleIntroMediaError();
    } finally {
      this.introStartPending = false;
    }
  }

  private async playStudioIntro(): Promise<void> {
    if (this.studioIntroCompleted) return;
    const video = this.studioIntroVideo;
    // The HTML element starts autoplay while the renderer bootstraps. Preserve
    // that head start instead of seeking back and visibly restarting the ident.
    if (video.ended || (Number.isFinite(video.duration) && video.currentTime >= video.duration)) {
      video.currentTime = 0;
    }
    video.onended = null;
    video.onerror = null;
    video.classList.add('is-visible');
    let endWatchdog = 0;
    const ended = new Promise<void>((resolve) => {
      const finish = () => {
        window.clearTimeout(endWatchdog);
        resolve();
      };
      video.onended = finish;
      video.onerror = finish;
      // A stalled/corrupt ident must not trap startup indefinitely.
      endWatchdog = window.setTimeout(() => {
        video.pause();
        finish();
      }, 30_000);
    });
    try {
      // Muted inline playback is allowed to autoplay on mobile Safari and
      // desktop browsers, so the ident can begin without a startup prompt.
      await video.play();
      await this.waitForVideoFrame(video);
      await ended;
      this.studioIntroCompleted = true;
    } catch (error) {
      video.pause();
      video.classList.remove('is-visible');
      if (error instanceof Error && error.name === 'NotAllowedError') throw error;
      console.warn('[MainMenu] Lisar Studio ident playback failed; continuing with the game intro.', error);
      // Missing or unreadable studio video must never strand the user before
      // the game intro.
      this.studioIntroCompleted = true;
    } finally {
      video.onended = null;
      video.onerror = null;
    }
    video.classList.remove('is-visible');
  }

  private async startIntroVideo(): Promise<void> {
    this.introFallbackStarted = false;
    this.introSkipPending = false;
    this.introExitPending = false;
    this.startIntroButton.classList.add('hidden');
    this.mainMenu.classList.add('hidden');
    this.introVideo.currentTime = 0;
    this.introVideo.onended = () => void this.enterMenuIdle();
    this.introVideo.onerror = () => this.handleIntroMediaError();
    this.introVideo.classList.add('is-visible');
    this.setState('Intro');
    // Calling play() from the Comenzar gesture also starts the media request on
    // mobile Safari, where preload="auto" is only a hint and may be ignored.
    await this.introVideo.play();
    await this.waitForVideoFrame(this.introVideo);
    this.loadingPanel.classList.add('is-dismissing');
    await this.waitForOpacityTransition(this.loadingPanel);
    this.loadingPanel.classList.add('hidden');
    this.loadingPanel.classList.remove('is-dismissing');
    if (this.state === 'Intro' && !this.introExitPending && !this.introSkipPending && !this.introFallbackStarted) {
      this.introSkipButton.classList.remove('hidden', 'is-dismissing');
      requestAnimationFrame(() => {
        if (this.state === 'Intro' && !this.introExitPending) this.introSkipButton.classList.add('is-visible');
      });
    }
  }

  private handleIntroMediaError(): void {
    if (this.state !== 'Intro' || this.introFallbackStarted) return;
    this.introFallbackStarted = true;
    this.hideIntroSkip();
    console.error('[MainMenu] Intro media error:', this.describeVideoFailure(this.introVideo));
    this.introVideo.pause();
    this.showLoadingError('No se pudo cargar la intro. Revisa la conexión e inténtalo otra vez.', () => {
      this.introFallbackStarted = false;
      this.introVideo.load();
      // Keep Retry's tap as the gesture that calls play(); do not await a
      // preload that mobile browsers may defer until that same gesture.
      void this.playIntro(true);
    });
  }

  private async enterMenuIdle(): Promise<void> {
    if (this.state !== 'Intro' || this.introExitPending) return;
    this.introExitPending = true;
    this.hideIntroSkip();
    this.introVideo.onended = null;
    this.introVideo.onerror = null;
    this.introVideo.pause();
    this.idleVideo.currentTime = 0;
    try {
      await this.idleVideo.play();
      await this.waitForVideoFrame(this.idleVideo);
      this.idleVideo.classList.add('is-visible');
      this.introVideo.classList.remove('is-visible');
      document.getElementById('cinematic-backdrop')?.classList.add('is-menu-idle');
      this.loadOfficialMenuLogo();
      this.mainMenu.classList.remove('hidden');
      this.setState('MenuIdle');
      this.introExitPending = false;
      this.refreshContinueButton();
      void this.prepareStartVideo().catch((error: unknown) => {
        console.error('[MainMenu] Start-video preparation failed:', this.describeVideoFailure(this.startVideo, error));
        this.showDialogError('No se pudo preparar la transición. Reintenta para volver a cargarla.', () => void this.retryStartTransition('new'));
      });
      window.setTimeout(() => {
        if (this.state === 'MenuIdle') {
          this.introVideo.pause();
          this.introVideo.currentTime = 0;
        }
      }, 800);
    } catch (error) {
      this.introExitPending = false;
      console.error('[MainMenu] Menu-idle playback failed:', this.describeVideoFailure(this.idleVideo, error));
      this.showLoadingError('No se pudo reproducir el fondo animado del menú. Reintenta para volver a cargarlo.', () => void this.retryMenuIdleVideo());
    }
  }

  private hideIntroSkip(): void {
    this.introSkipButton.classList.remove('is-visible', 'is-dismissing');
    this.introSkipButton.classList.add('hidden');
  }

  private async skipIntro(): Promise<void> {
    if (this.state !== 'Intro' || this.introSkipPending || this.introExitPending) return;
    this.introSkipPending = true;
    this.introSkipButton.classList.remove('is-visible');
    this.introSkipButton.classList.add('is-dismissing');
    // Detach the natural-end/error callbacks before stopping the video so an
    // already queued media event cannot start a second menu transition.
    this.introVideo.onended = null;
    this.introVideo.onerror = null;
    this.introVideo.pause();
    this.introVideo.currentTime = 0;
    try {
      await this.enterMenuIdle();
    } finally {
      this.introSkipPending = false;
    }
  }

  private readonly onIntroScreenPointerDown = (event: PointerEvent): void => {
    if (this.state !== 'Intro' || event.pointerType === 'mouse' || event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    event.stopPropagation();
    void this.skipIntro();
  };

  private async retryMenuIdleVideo(): Promise<void> {
    this.idleVideo.pause();
    this.idleVideo.load();
    try {
      await this.waitForVideoData(this.idleVideo, 'MenuIdle_3x_preview');
      await this.idleVideo.play();
      await this.waitForVideoFrame(this.idleVideo);
      this.idleVideo.classList.add('is-visible');
      this.introVideo.classList.remove('is-visible');
      document.getElementById('cinematic-backdrop')?.classList.add('is-menu-idle');
      this.loadOfficialMenuLogo();
      this.loadingPanel.classList.add('hidden');
      this.mainMenu.classList.remove('hidden');
      this.setState('MenuIdle');
      this.refreshContinueButton();
      void this.prepareStartVideo().catch((retryError: unknown) => {
        console.error('[MainMenu] Start-video retry failed:', this.describeVideoFailure(this.startVideo, retryError));
        this.showDialogError('No se pudo preparar la transición. Reintenta para volver a cargarla.', () => void this.retryStartTransition('new'));
      });
    } catch (retryError) {
      console.error('[MainMenu] Menu-idle retry failed:', this.describeVideoFailure(this.idleVideo, retryError));
      this.showLoadingError('El fondo animado sigue sin estar disponible. Revisa el recurso e inténtalo de nuevo.', () => void this.retryMenuIdleVideo());
    }
  }

  public showLoadingError(message: string, retry: () => void = () => window.location.reload()): void {
    this.loadingRetry = retry;
    this.loadingPanel.classList.remove('hidden');
    this.loadingPanel.classList.remove('is-dismissing');
    this.mainMenu.classList.add('hidden');
    document.getElementById('loading-status')!.textContent = message;
    document.getElementById('loading-percent')!.textContent = 'No se pudo completar la carga';
    const progress = document.getElementById('loading-progress')!;
    progress.classList.remove('loading-progress-indeterminate');
    progress.style.width = '0';
    document.getElementById('btn-retry-loading')!.classList.remove('hidden');
    this.startIntroButton.classList.add('hidden');
    this.setState('Loading');
  }

  private bindEvents(): void {
    this.introVideo.addEventListener('error', () => {
      this.handleIntroMediaError();
    });
    this.introSkipButton.addEventListener('click', () => void this.skipIntro());
    // The cinematic video is intentionally non-interactive and the visible
    // prompt is subtle. Accept a tap anywhere on the active intro so mobile
    // players are not forced to hit a small control over the video.
    document.addEventListener('pointerdown', this.onIntroScreenPointerDown, { capture: true });
    document.getElementById('btn-retry-loading')!.addEventListener('click', () => this.loadingRetry());
    this.newGameButton.addEventListener('click', () => this.requestStart('new'));
    this.continueButton.addEventListener('click', () => this.requestStart('continue'));
    document.getElementById('btn-options')!.addEventListener('click', () => this.openDialog('options'));
    document.getElementById('btn-credits')!.addEventListener('click', () => this.openDialog('credits'));
    document.getElementById('btn-dialog-close')!.addEventListener('click', () => this.closeDialog());
    document.getElementById('btn-level-selector-back')!.addEventListener('click', () => this.closeLevelSelector());
    const levelCards = document.getElementById('level-selector-cards')!;
    levelCards.addEventListener('click', (event) => {
      const card = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-level]');
      if (!card) return;
      const level = Number(card.dataset.level);
      const save = getSaveSlots()[getActiveSaveSlot()] ?? getSaveSlots().find((entry) => entry !== null) ?? null;
      const keys = progressionKeyCount(save);
      const required = keysRequiredForLevel(level);
      const status = document.getElementById('level-selector-status');
      if (level > highestUnlockedLevel(keys)) {
        if (status) status.textContent = `Nivel ${level} bloqueado: necesitas ${required} llaves; tienes ${keys}. Te faltan ${required - keys}.`;
        this.callbacks.onSelect();
        return;
      }
      if (level !== 1) {
        if (status) status.textContent = `Nivel ${level} desbloqueado. Su escenario y arte se integrarán en una próxima actualización.`;
        this.callbacks.onSelect();
        return;
      }
      this.closeLevelSelector();
      this.openSaveSlots(this.hasValidSave() ? 'continue' : 'new');
    });
    document.getElementById('btn-credits-back')!.addEventListener('click', () => this.closeDialog());
    document.getElementById('btn-cancel-new')!.addEventListener('click', () => this.closeDialog());
    document.getElementById('btn-confirm-new')!.addEventListener('click', () => {
      this.closeDialog();
      this.openSaveSlots('new');
    });

    const retryButton = document.createElement('button');
    retryButton.id = 'btn-dialog-retry';
    retryButton.className = 'dialog-button hidden';
    retryButton.type = 'button';
    retryButton.textContent = 'Reintentar';
    this.dialogError.insertAdjacentElement('afterend', retryButton);
    retryButton.addEventListener('click', () => {
      const retry = this.errorRetry;
      this.closeDialog();
      retry?.();
    });

    document.getElementById('music-volume')!.addEventListener('input', (event) => {
      this.preferences.music = Number((event.target as HTMLInputElement).value);
      this.persistPreferences();
    });
    document.getElementById('sfx-volume')!.addEventListener('input', (event) => {
      this.preferences.effects = Number((event.target as HTMLInputElement).value);
      this.persistPreferences();
    });
    document.getElementById('render-quality')!.addEventListener('change', (event) => {
      this.preferences.quality = Number((event.target as HTMLSelectElement).value);
      this.persistPreferences();
    });
    document.getElementById('control-mode')!.addEventListener('change', (event) => {
      setControlModePreference((event.target as HTMLSelectElement).value as ControlModePreference);
    });

    this.menuButtons.forEach((button) => {
      button.addEventListener('pointerenter', () => this.callbacks.onSelect());
      button.addEventListener('focus', () => this.callbacks.onSelect());
    });

    window.addEventListener('keydown', (event) => {
      if (this.saveSlotMenu.isOpen()) return;
      if (event.code === 'Enter' && this.state === 'Intro') {
        event.preventDefault();
        void this.skipIntro();
        return;
      }
      if (this.state !== 'MenuIdle') {
        if (event.code === 'Escape' && !this.dialog.classList.contains('hidden')) this.closeDialog();
        return;
      }
      if (!this.dialog.classList.contains('hidden')) {
        if (event.code === 'Escape') { event.preventDefault(); this.closeDialog(); }
        return;
      }
      if (event.code === 'ArrowDown' || event.code === 'ArrowUp') {
        event.preventDefault();
        const enabled = this.menuButtons.filter((button) => !button.disabled);
        const current = enabled.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.code === 'ArrowDown' ? 1 : -1;
        enabled[(current + step + enabled.length) % enabled.length]?.focus();
      }
      if (event.code === 'Enter' && !this.menuButtons.includes(document.activeElement as HTMLButtonElement)) {
        event.preventDefault();
        this.menuButtons.find((button) => !button.disabled)?.click();
      }
    });

    this.startVideo.addEventListener('timeupdate', () => this.maybeFinishStartVideo());
    this.startVideo.addEventListener('ended', () => this.beginStartVideoExit());
    this.startVideo.addEventListener('error', () => {
      if (this.state === 'StartingGame') {
        this.recoverStartTransition('No se pudo reproducir la transición. Reintenta para volver a cargar el vídeo.');
      } else {
        this.refreshContinueButton();
      }
    });
  }

  private requestStart(mode: StartMode): void {
    if (this.state !== 'MenuIdle' || this.transitionStarted) return;
    if (mode === 'continue') {
      const slots = getSaveSlots();
      const activeSlot = getActiveSaveSlot();
      const slotId = slots[activeSlot]
        ? activeSlot
        : slots.reduce((latestSlot, save, index) => save && (!slots[latestSlot] || (save.timestamp ?? 0) > (slots[latestSlot]?.timestamp ?? 0)) ? index : latestSlot, -1);
      if (slotId < 0) { this.refreshContinueButton(); return; }
      // Continue means resume the last active save. Start the loading veil on
      // the very same click instead of making the player open the slot picker
      // first; the full slot manager remains available from the pause menu.
      void this.beginTransition('continue', slotId);
      return;
    }
    if (!this.startVideoReady) return;
    if (this.hasValidSave()) {
      this.openDialog('confirm');
      return;
    }
    this.openSaveSlots('new');
  }

  /** The same three-slot selector serves title-screen start/continue and the
   * pause-menu save/load actions, while gameplay persistence stays in Game. */
  public openSaveSlots(mode: SaveSlotMenuMode): void {
    this.saveSlotMenu.open(mode, (selectedMode, slotId) => {
      if (selectedMode === 'new' || selectedMode === 'continue') {
        this.beginTransition(selectedMode, slotId);
        return true;
      }
      const result = this.callbacks.onSaveSlotAction?.(selectedMode, slotId) ?? false;
      if (result) this.refreshContinueButton();
      return result;
    }, () => {
      this.refreshContinueButton();
      this.callbacks.onSaveSlotClosed?.();
    });
  }

  public presentLevelProgress(
    save: SaveData,
    slotId: number,
    saveAction: (slotId: number) => boolean,
    exitDestination: ProgressExitDestination | null = null,
  ): Promise<boolean> {
    return this.saveSlotMenu.presentLevelProgress(save, slotId, saveAction, exitDestination);
  }

  /** Show the implemented level selection entry and route into the slot flow. */
  public showLevelSelector(animateDiscovery = false): void {
    this.callbacks.onSelect();
    this.dialog.classList.add('hidden');
    this.optionsContent.classList.add('hidden');
    this.creditsContent.classList.add('hidden');
    this.confirmContent.classList.add('hidden');
    this.mainMenu.classList.add('hidden');
    document.getElementById('start-screen')?.classList.add('hidden');
    const backdrop = document.getElementById('cinematic-backdrop');
    backdrop?.classList.add('hidden');
    this.idleVideo.pause();
    this.idleVideo.classList.remove('is-visible');
    this.levelSelectorScreen?.remove();
    const screen = document.createElement('section');
    screen.id = 'campaign-level-screen';
    screen.className = 'campaign-level-screen';
    screen.setAttribute('aria-label', 'Selección de niveles');
    screen.innerHTML = '<header class="campaign-level-heading"><span>REINO CELESTIAL</span><h1 id="campaign-level-title">Selección de nivel</h1><p>Descubre cada destino al reunir las llaves necesarias.</p></header>';
    document.body.append(screen);
    screen.append(this.levelSelectorContent);
    this.levelSelectorContent.setAttribute('aria-labelledby', 'campaign-level-title');
    this.levelSelectorScreen = screen;
    this.levelSelectorContent.classList.remove('hidden');
    const saves = getSaveSlots();
    const selected = saves[getActiveSaveSlot()] ?? saves.find((save) => save !== null) ?? null;
    const cards = document.getElementById('level-selector-cards');
    const status = document.getElementById('level-selector-status');
    if (!cards) return;
    cards.replaceChildren();
    if (status) status.textContent = '';
    const keys = progressionKeyCount(selected);
    const unlockedThrough = highestUnlockedLevel(keys);
    const completedLevels = new Set(selected?.completedLevelIds ?? []);
    for (const [cardIndex, campaignLevel] of CAMPAIGN_CARDS.entries()) {
      const level = campaignLevel.number;
      const required = keysRequiredForLevel(level);
      const unlocked = level <= unlockedThrough;
      const available = campaignLevel.implemented;
      const reveal = unlocked && this.callbacks.consumeLevelUnlockAnimation?.(level) === true;
      const progress = level === 1 && selected ? getSaveProgress(selected).levelPercent : 0;
      const card = document.createElement('button');
      card.type = 'button';
      card.id = level === 1 ? 'btn-level-1-select' : `btn-level-${level}-select`;
      card.dataset.level = String(level);
      card.className = `level-selector-card${unlocked ? ' is-unlocked' : ' is-locked'}${!available ? ' level-selector-coming-soon' : ''}${reveal ? ' is-unlock-reveal' : ''}`;
      if (animateDiscovery) {
        card.classList.add('is-campaign-arriving');
        card.style.setProperty('--arrival-delay', `${cardIndex * 240}ms`);
      }
      card.disabled = !unlocked || !available;
      card.setAttribute('aria-disabled', String(card.disabled));
      card.setAttribute('aria-label', `Nivel ${level}: ${campaignLevel.name}. ${!unlocked ? `Bloqueado; requiere ${required} llaves` : available ? 'Disponible' : 'Próximamente'}.`);
      const image = document.createElement('img');
      image.src = `${import.meta.env.BASE_URL}${campaignLevel.image}?v=${__APP_VERSION__}`;
      image.alt = '';
      image.loading = level <= 4 ? 'eager' : 'lazy';
      image.decoding = 'async';
      image.fetchPriority = level <= 4 ? 'high' : 'low';
      card.append(image);
      if (!unlocked) card.insertAdjacentHTML('beforeend', '<span class="level-card-lock" aria-hidden="true">🔒</span>');
      if (unlocked && !available) card.insertAdjacentHTML('beforeend', '<span class="level-card-upcoming">PRÓXIMAMENTE</span>');
      const kicker = unlocked ? (available ? 'REINO CELESTIAL' : 'NUEVO DESTINO') : 'BLOQUEADO';
      const detail = !unlocked
        ? `Llaves: ${keys} / ${required} · te faltan ${required - keys}`
        : available ? (selected ? 'Progreso del nivel' : 'Sin partida guardada') : 'Contenido en preparación';
      card.insertAdjacentHTML('beforeend', `<span class="level-selector-card-kicker">${kicker}</span><strong>NIVEL ${level}</strong><span class="level-selector-card-name">${campaignLevel.name}</span><span class="level-card-progress">${progress}%</span><small>${detail}</small><span class="level-card-progress-label">PROGRESO DEL NIVEL</span>`);
      cards.append(card);
    }
    const nextLevel = Math.min(CAMPAIGN_LEVEL_COUNT, unlockedThrough + 1);
    const reward = this.levelSelectorContent.querySelector<HTMLElement>('.level-selector-reward');
    if (reward) reward.textContent = isCampaignRewardComplete([...completedLevels])
      ? 'RECOMPENSA DESBLOQUEADA · Emblema de la Ascensión Celestial'
      : `RECOMPENSA SECRETA · Completa los ${CAMPAIGN_LEVEL_COUNT} niveles al 100% (${completedLevels.size}/${CAMPAIGN_LEVEL_COUNT}).`;
    if (status) status.textContent = unlockedThrough >= CAMPAIGN_LEVEL_COUNT
      ? `Los ${CAMPAIGN_LEVEL_COUNT} niveles están desbloqueados · ${keys} llaves de campaña`
      : `Llaves de campaña: ${keys} · Siguiente nivel: ${nextLevel}, requiere ${keysRequiredForLevel(nextLevel)}`;
    cards.querySelector<HTMLButtonElement>('#btn-level-1-select')?.focus();
  }

  private closeLevelSelector(): void {
    this.levelSelectorContent.classList.add('hidden');
    this.levelSelectorHome.append(this.levelSelectorContent);
    this.levelSelectorContent.setAttribute('aria-labelledby', 'dialog-title');
    this.levelSelectorScreen?.remove();
    this.levelSelectorScreen = null;
    this.mainMenu.classList.remove('hidden');
    document.getElementById('start-screen')?.classList.remove('hidden');
    const backdrop = document.getElementById('cinematic-backdrop');
    backdrop?.classList.remove('hidden', 'is-ending');
    backdrop?.classList.add('is-menu-idle');
    this.loadOfficialMenuLogo();
    this.setState('MenuIdle');
    this.refreshContinueButton();
    this.callbacks.onReturnToMenu?.();
    this.idleVideo.currentTime = 0;
    void this.idleVideo.play().then(() => this.idleVideo.classList.add('is-visible')).catch(() => this.idleVideo.classList.remove('is-visible'));
    document.getElementById('btn-new-game')?.focus();
  }
  public showLevelUnlocked(level: number, keyCount: number): void {
    document.getElementById('campaign-unlock-overlay')?.remove();
    const overlay = document.createElement('section');
    overlay.id = 'campaign-unlock-overlay';
    overlay.className = 'campaign-unlock-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'campaign-unlock-title');
    overlay.innerHTML = `<div class="campaign-unlock-card"><span>LLAVES CELESTIALES · ${keyCount}</span><h2 id="campaign-unlock-title">¡NUEVO NIVEL DESBLOQUEADO!</h2><strong>NIVEL ${level}</strong><p>El portal volcánico ya puede abrirse. Llega al puente de salida para elegir si continúas.</p><button type="button">SEGUIR EXPLORANDO</button></div>`;
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' || event.key === 'Enter') { event.preventDefault(); event.stopImmediatePropagation(); close(); } };
    overlay.querySelector('button')?.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    overlay.querySelector<HTMLButtonElement>('button')?.focus();
  }

  public showCampaignRewardUnlocked(): void {
    const completedLevelIds = getSaveSlots()[getActiveSaveSlot()]?.completedLevelIds ?? [];
    if (!isCampaignRewardComplete(completedLevelIds)) return;
    document.getElementById('campaign-unlock-overlay')?.remove();
    const overlay = document.createElement('section');
    overlay.id = 'campaign-unlock-overlay';
    overlay.className = 'campaign-unlock-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'campaign-unlock-title');
    overlay.innerHTML = `<div class="campaign-unlock-card campaign-reward-card"><span>CAMPAÑA COMPLETADA AL 100%</span><h2 id="campaign-unlock-title">¡RECOMPENSA DESBLOQUEADA!</h2><strong>EMBLEMA CELESTIAL</strong><p>Has completado los ${CAMPAIGN_LEVEL_COUNT} niveles al 100%. El Emblema de la Ascensión Celestial ya forma parte de tus logros.</p><button type="button">CONTINUAR</button></div>`;
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' || event.key === 'Enter') { event.preventDefault(); event.stopImmediatePropagation(); close(); } };
    overlay.querySelector('button')?.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    overlay.querySelector<HTMLButtonElement>('button')?.focus();
  }

  private async prepareStartVideo(): Promise<void> {
    if (this.startVideoReady) return;
    if (this.startVideoPreparation) return this.startVideoPreparation;

    this.refreshContinueButton();
    this.startVideo.preload = 'auto';
    this.startVideoPreparation = new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        this.startVideo.removeEventListener('loadeddata', onLoadedData);
        this.startVideo.removeEventListener('error', onError);
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const framePresented = () => {
        if (settled) return;
        settled = true;
        cleanup();
        this.startVideo.pause();
        this.startVideo.currentTime = 0;
        this.startVideoReady = true;
        this.refreshContinueButton();
        resolve();
      };
      const onError = () => fail(new Error(this.describeVideoFailure(this.startVideo)));
      const onLoadedData = () => {
        if (this.startVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        void this.waitForVideoFrame(this.startVideo).then(framePresented, fail);
        this.startVideo.play().catch((error: unknown) => fail(error instanceof Error ? error : new Error('Start video playback was blocked.')));
      };

      this.startVideo.addEventListener('loadeddata', onLoadedData);
      this.startVideo.addEventListener('error', onError);
      if (this.startVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) onLoadedData();
      else this.startVideo.load();
    }).catch((error: unknown) => {
      this.startVideo.pause();
      this.startVideo.currentTime = 0;
      this.refreshContinueButton();
      throw error;
    }).finally(() => {
      this.startVideoPreparation = null;
    });

    return this.startVideoPreparation;
  }

  private async beginTransition(mode: StartMode, slotId = this.startSlotId): Promise<void> {
    if (this.transitionStarted) return;
    if (mode === 'new') this.primeStoryMedia();
    this.transitionStarted = true;
    this.transitionFinishing = false;
    this.startVideoExitStarted = false;
    window.clearTimeout(this.startVideoExitWatchdog);
    this.startMode = mode;
    this.startSlotId = slotId;
    if (mode === 'new') this.storyPlayed = false;
    this.setState('StartingGame');
    document.getElementById('cinematic-backdrop')?.classList.remove('is-menu-idle');
    this.callbacks.onBeginTransition(mode, slotId);
    // Continue resumes an existing save. Skip the new-game studio clip so the
    // loading screen appears as soon as a slot is chosen and the saved world
    // can be restored without waiting for an unrelated cinematic download.
    if (mode === 'continue') {
      this.mainMenu.classList.add('is-leaving');
      this.idleVideo.pause();
      void this.finishTransition();
      return;
    }
    this.startVideo.currentTime = 0;

    try {
      const firstFrame = this.waitForVideoFrame(this.startVideo);
      await this.startVideo.play();
      await firstFrame;
      if (this.state !== 'StartingGame') return;

      // The clip is short, but media `ended` is not reliable in every embedded
      // browser. Start the iris close near its final frame and keep a watchdog
      // so New Game can never remain trapped on the transition video.
      const expectedDuration = Number.isFinite(this.startVideo.duration) && this.startVideo.duration > 0
        ? this.startVideo.duration * 1000
        : 8_000;
      this.startVideoExitWatchdog = window.setTimeout(() => this.beginStartVideoExit(), Math.min(12_000, Math.max(6_000, expectedDuration + 2_000)));

      // Keep the levitating menu visible until a decoded start-video frame is presented.
      this.startVideo.classList.add('is-visible');
      this.mainMenu.classList.add('is-leaving');
      // Start preparing gameplay only after the first cinematic frame is on
      // screen. This overlaps level setup with the transition without delaying
      // video startup or starving its initial decode.
      this.callbacks.onTransitionVideoReady?.(mode);
      await Promise.all([
        this.waitForOpacityTransition(this.startVideo),
        this.waitForOpacityTransition(this.mainMenu)
      ]);
      this.idleVideo.pause();
    } catch {
      this.recoverStartTransition('El vídeo de inicio no pudo prepararse. Reintenta para volver a cargarlo.');
    }
  }

  private maybeFinishStartVideo(): void {
    if (!this.transitionStarted || this.state !== 'StartingGame' || this.startVideoExitStarted) return;
    const duration = this.startVideo.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    if (duration - this.startVideo.currentTime <= Math.min(0.75, duration * 0.18)) this.beginStartVideoExit();
  }

  private beginStartVideoExit(): void {
    if (this.startVideoExitStarted || !this.transitionStarted || this.state !== 'StartingGame') return;
    this.startVideoExitStarted = true;
    window.clearTimeout(this.startVideoExitWatchdog);
    this.startVideo.pause();
    void this.closeStoryIris(520).then(() => this.finishTransition());
  }

  private async closeStoryIris(durationMs: number): Promise<void> {
    const overlay = document.createElement('div');
    overlay.setAttribute('aria-hidden', 'true');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '11001', pointerEvents: 'none', background: '#000',
      WebkitMaskImage: '', maskImage: '',
    });
    document.body.append(overlay);
    this.storyIrisOverlay = overlay;
    await this.animateStoryIris(overlay, true, durationMs);
  }

  private async openStoryIris(): Promise<void> {
    const overlay = this.storyIrisOverlay;
    if (!overlay) return;
    await this.animateStoryIris(overlay, false, 480);
    overlay.remove();
    if (this.storyIrisOverlay === overlay) this.storyIrisOverlay = null;
  }

  private async animateStoryIris(overlay: HTMLElement, closing: boolean, durationMs: number): Promise<void> {
    const radius = () => Math.ceil(Math.hypot(window.innerWidth / 2, window.innerHeight / 2)) + 2;
    const maxRadius = radius();
    const startedAt = performance.now();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reducedMotion ? 120 : durationMs;
    await new Promise<void>((resolve) => {
      const frame = (now: number) => {
        const progress = Math.min(1, (now - startedAt) / duration);
        const eased = progress * progress * (3 - 2 * progress);
        const currentRadius = closing ? maxRadius * (1 - eased) : maxRadius * eased;
        overlay.style.maskImage = `radial-gradient(circle at 50% 50%, transparent 0 ${currentRadius}px, #000 ${currentRadius + 1}px)`;
        overlay.style.webkitMaskImage = overlay.style.maskImage;
        if (progress < 1) requestAnimationFrame(frame);
        else resolve();
      };
      requestAnimationFrame(frame);
    });
  }

  private waitForVideoFrame(video: HTMLVideoElement): Promise<void> {
    return new Promise((resolve, reject) => {
      let timeoutId = 0;
      const cleanup = () => {
        window.clearTimeout(timeoutId);
        video.removeEventListener('error', onError);
        video.removeEventListener('loadeddata', onData);
        video.removeEventListener('playing', onPlaying);
      };
      const onError = () => { cleanup(); reject(new Error(this.describeVideoFailure(video))); };
      const onFrameReady = () => {
        if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth <= 0) return;
        cleanup();
        // HAVE_CURRENT_DATA means the decoded current frame is available. Let one
        // paint happen before swapping the layer so the compositor has a frame.
        requestAnimationFrame(() => resolve());
      };
      const onData = () => onFrameReady();
      const onPlaying = () => onFrameReady();
      video.addEventListener('error', onError, { once: true });
      video.addEventListener('loadeddata', onData);
      video.addEventListener('playing', onPlaying);
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
        onFrameReady();
        return;
      }
      timeoutId = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for decoded video frame: ${this.describeVideoFailure(video)}`));
      }, 10_000);
    });
  }

  private waitForVideoData(video: HTMLVideoElement, label = video.currentSrc || video.id): Promise<void> {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return Promise.resolve();
    if (video.error) return Promise.reject(new Error(this.describeVideoFailure(video)));

    return new Promise<void>((resolve, reject) => {
      let timeoutId = 0;
      const cleanup = () => {
        window.clearTimeout(timeoutId);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('error', onError);
        video.removeEventListener('abort', onAbort);
      };
      const onReady = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error(this.describeVideoFailure(video))); };
      const onAbort = () => { cleanup(); reject(new Error(`Video request aborted: ${label}`)); };
      video.addEventListener('loadeddata', onReady, { once: true });
      video.addEventListener('error', onError, { once: true });
      video.addEventListener('abort', onAbort, { once: true });
      timeoutId = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out loading video data: ${label} (readyState=${video.readyState}, networkState=${video.networkState})`));
      }, 30_000);
      if (video.networkState === HTMLMediaElement.NETWORK_EMPTY) video.load();
    });
  }

  private describeVideoFailure(video: HTMLVideoElement, cause?: unknown): string {
    const mediaError = video.error;
    const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause || 'media element error');
    return `${video.currentSrc || video.src || video.id}; mediaError=${mediaError?.code ?? 'none'}; readyState=${video.readyState}; networkState=${video.networkState}; ${reason}`;
  }

  private waitForOpacityTransition(element: HTMLElement): Promise<void> {
    const duration = getComputedStyle(element).transitionDuration.split(',').reduce((max, value) => {
      const seconds = Number.parseFloat(value) * (value.trim().endsWith('ms') ? 0.001 : 1);
      return Math.max(max, Number.isFinite(seconds) ? seconds : 0);
    }, 0);
    if (duration === 0) return new Promise((resolve) => requestAnimationFrame(() => resolve()));

    return new Promise((resolve) => {
      let finished = false;
      const complete = () => {
        if (finished) return;
        finished = true;
        element.removeEventListener('transitionend', onEnd);
        window.clearTimeout(fallback);
        resolve();
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target === element && event.propertyName === 'opacity') complete();
      };
      const fallback = window.setTimeout(complete, Math.ceil(duration * 1000) + 50);
      element.addEventListener('transitionend', onEnd);
    });
  }

  private recoverStartTransition(message: string): void {
    if (this.state !== 'StartingGame') return;
    this.transitionStarted = false;
    this.startVideo.pause();
    this.startVideo.classList.remove('is-visible');
    this.mainMenu.classList.remove('is-leaving');
    void this.idleVideo.play();
    document.getElementById('cinematic-backdrop')?.classList.add('is-menu-idle');
    this.setState('MenuIdle');
    this.showDialogError(message, () => void this.retryStartTransition(this.startMode));
  }

  private async retryStartTransition(mode: StartMode): Promise<void> {
    this.startVideoReady = false;
    this.refreshContinueButton();
    this.startVideo.currentTime = 0;
    try {
      await this.prepareStartVideo();
      await this.beginTransition(mode, this.startSlotId);
    } catch {
      this.showDialogError('El vídeo de inicio sigue sin estar disponible. Comprueba la conexión e inténtalo otra vez.', () => void this.retryStartTransition(mode));
    }
  }

  private async finishTransition(): Promise<void> {
    if (!this.transitionStarted || this.state !== 'StartingGame' || this.transitionFinishing) return;
    this.transitionFinishing = true;
    if (this.startMode === 'new' && !this.storyPlayed) {
      this.storyPlayed = true;
      await this.playStoryPrologue();
      await this.openStoryIris();
      this.transitionFinishing = false;
      if (this.state === 'StartingGame') await this.finishTransition();
      return;
    }
    window.clearTimeout(this.startVideoExitWatchdog);
    this.transitionStarted = false;
    this.hideIntroSkip();
    // Both start paths need a visible loading movie before level preparation
    // begins. Only New Game plays the story; Continue resumes its saved slot.
    try {
      this.showInGameLoading();
      this.startInGameLoadingAnimation();
      await this.clearStartCinematicUnderLoading();
      await this.callbacks.onTransitionComplete(this.startMode, this.startSlotId);
    } catch (error) {
      console.error('[MainMenu] Could not enter gameplay after the transition:', error);
      this.failInGameLoading('No se pudo preparar la partida. Reintenta para volver a intentarlo.');
      this.transitionFinishing = false;
      return;
    }

    // Activate the gameplay RAF while the loading veil still covers the canvas.
    // Otherwise the veil can disappear before the first world render, exposing
    // the canvas' initial black buffer (especially on Continue and mobile GPUs).
    this.setState('Playing');
    try {
      // Keep the loading veil until WebGL has actually submitted a world frame.
      await this.callbacks.onGameplayFrameReady?.();
    } catch (error) {
      console.error('[MainMenu] Gameplay did not produce a visible frame:', error);
      this.failInGameLoading('El mundo todavía no se dibujó. Reintenta para volver a cargar la partida.');
      this.transitionFinishing = false;
      return;
    }
    await this.completeInGameLoading(this.startMode === 'continue' ? 450 : 1100);
    this.transitionFinishing = false;
  }

  private async clearStartCinematicUnderLoading(): Promise<void> {
    this.mainMenu.classList.add('hidden');
    this.dialog.classList.add('hidden');
    document.getElementById('start-screen')?.classList.add('hidden');
    this.introVideo.pause();
    this.idleVideo.pause();
    this.introVideo.classList.remove('is-visible');
    this.idleVideo.classList.remove('is-visible');
    const backdrop = document.getElementById('cinematic-backdrop');
    // The loading movie is already visible above this layer, so the start
    // cinematic can fade away without exposing a black frame or the menu.
    backdrop?.classList.add('is-ending');
    if (backdrop) backdrop.style.background = 'transparent';
    this.startVideo.classList.remove('is-visible');
    await this.waitForOpacityTransition(this.startVideo);
    this.startVideo.pause();
    backdrop?.classList.add('hidden');
    backdrop?.classList.remove('is-ending');
  }

  private async playStoryPrologue(): Promise<void> {
    // The prologue gives the first level time to prepare while the player
    // watches the pages, keeping the post-story loading handoff short.
    this.callbacks.onIntroPrologueStart?.();
    const base = import.meta.env.BASE_URL;
    // Keep the opening concise and include Silvio's page as requested.
    const storyPageNumbers = [1, 2, 3, 5];
    const pages = storyPageNumbers.map((page) => `${base}assets/story/pagina${page}.png?v=${__APP_VERSION__}`);
    await this.playStorySequence(pages, this.storyVoicePool, 'Cinematográfica de introducción');
  }

  /** Play the level 1 → 2 story through the same page, input, and audio
   * controller as the four-page prologue. */
  public async playLevel1ToLevel2Story(): Promise<void> {
    if (this.storyOverlay) throw new Error('A story cinematic is already active.');
    const base = import.meta.env.BASE_URL;
    const folder = `${base}assets/story/level1-to-level2/`;
    const imageFiles = ['Pagina_1_nivel2.png', 'Pagina_2_Nivel2.png', 'pagina_3_nivel2.png'];
    const pages = imageFiles.map((file) => `${folder}${file}?v=${__APP_VERSION__}`);
    if (!this.levelTransitionVoicePool.length) this.primeLevelTransitionMedia();
    await this.callbacks.onNarrativeStart?.();
    await this.playStorySequence(pages, this.levelTransitionVoicePool, 'Historia de transición del nivel 1 al nivel 2', 0.45);
  }

  private async playStorySequence(pages: string[], voicePool: HTMLAudioElement[], label: string, musicMix = 0.65): Promise<void> {
    if (this.storyOverlay) return;
    const base = import.meta.env.BASE_URL;
    const decodedPages = new Map<number, Promise<void>>();
    const preloadPage = (index: number): Promise<void> => {
      const existing = decodedPages.get(index);
      if (existing) return existing;
      const promise = new Promise<void>((resolve, reject) => {
        const pageImage = new Image();
        pageImage.decoding = 'async';
        const source = new URL(pages[index], document.baseURI);
        const relativePath = source.pathname.replace(/^\/magic-academy-3d\//, '').replace(/^\/+/, '');
        const candidates = [
          source.href,
          new URL(relativePath, document.baseURI).href,
          new URL(`/magic-academy-3d/${relativePath}`, window.location.href).href,
        ].filter((url, candidateIndex, all) => all.indexOf(url) === candidateIndex);
        let candidateIndex = 0;
        pageImage.onload = () => {
          void pageImage.decode().then(() => {
            pages[index] = pageImage.src;
            resolve();
          }).catch(() => {
            if (pageImage.naturalWidth > 0) { pages[index] = pageImage.src; resolve(); }
            else reject(new Error(`No se pudo decodificar ${pages[index]}`));
          });
        };
        pageImage.onerror = () => {
          candidateIndex++;
          if (candidateIndex < candidates.length) pageImage.src = candidates[candidateIndex];
          else reject(new Error(`No se pudo cargar ${pages[index]} desde ${candidates.join(' o ')}`));
        };
        pageImage.src = candidates[0];
        if (pageImage.complete && pageImage.naturalWidth > 0) {
          void pageImage.decode().then(() => { pages[index] = pageImage.src; resolve(); }).catch(() => { pages[index] = pageImage.src; resolve(); });
        }
      });
      decodedPages.set(index, promise);
      return promise;
    };
    // Create the story surface immediately. Waiting for page 1 to download
    // here kept the black iris on screen on slow mobile connections.
    void preloadPage(0).catch((error) => console.error('[Story] First page is loading on demand.', error));
    const overlay = document.createElement('section');
    overlay.className = 'story-prologue';
    overlay.setAttribute('aria-label', label);
    overlay.innerHTML = `<img class="story-prologue-page" alt="Página 1 de ${pages.length}"><button class="story-prologue-next" type="button" aria-label="Continuar a la página siguiente"></button><div class="story-prologue-controls"><span>ENTER · Continuar</span><button type="button" class="story-prologue-skip">ESC · Omitir</button></div>`;
    document.body.append(overlay);
    this.storyOverlay = overlay;
    const image = overlay.querySelector<HTMLImageElement>('.story-prologue-page')!;
    const next = overlay.querySelector<HTMLButtonElement>('.story-prologue-next')!;
    const skip = overlay.querySelector<HTMLButtonElement>('.story-prologue-skip')!;
    overlay.style.touchAction = 'manipulation';
    const music = this.storyMusic ?? new Audio(`${base}assets/story/history_ost.mp3?v=${__APP_VERSION__}`);
    this.storyMusic = music;
    music.loop = true;
    music.muted = false;
    try { music.currentTime = 0; } catch { /* Metadata may still be arriving on a cold cache. */ }
    music.volume = 0;
    music.preload = 'auto';
    void music.play().then(() => this.fadeStoryMusic(this.preferences.music * musicMix, 700)).catch((error) => console.warn('[Story] history_ost could not play after the start gesture:', error));
    let page = 0;
    let pageRenderToken = 0;
    let finishingStory = false;
    let narrativeReady = false;
    const stopVoice = () => {
      window.clearTimeout(this.storyTimer);
      // A page change is a hard cut: never leave the previous narration
      // playing while a mobile browser buffers the next clip.
      for (const voice of [...this.storyVoicePool, ...this.levelTransitionVoicePool]) {
        voice.pause();
        voice.onended = null;
        try { voice.currentTime = 0; } catch { /* Keep the decoded page clip cached. */ }
      }
      this.storyVoice = null;
    };
    const showPage = (index: number) => {
      page = index;
      const renderToken = ++pageRenderToken;
      if (index + 1 < pages.length) void preloadPage(index + 1).catch((error) => console.error(`[Story] Next page ${index + 2} failed to preload.`, error));
      image.classList.remove('is-visible');
      image.src = pages[index];
      void image.offsetWidth;
      window.setTimeout(() => {
        if (!this.storyOverlay || renderToken !== pageRenderToken) return;
        image.src = pages[index];
        image.alt = `Página ${index + 1} de ${pages.length}`;
        requestAnimationFrame(() => {
          if (!this.storyOverlay || renderToken !== pageRenderToken) return;
          image.classList.add('is-visible');
        });
        const startNarration = () => {
          if (!this.storyOverlay || renderToken !== pageRenderToken) return;
          if (!narrativeReady) { requestAnimationFrame(startNarration); return; }
          // Let the browser paint the page before starting either speech or
          // its reading timer. This also waits for the opening iris to clear.
          requestAnimationFrame(() => requestAnimationFrame(() => {
          if (!this.storyOverlay || renderToken !== pageRenderToken) return;
          const voice = voicePool[index];
          if (!voice) {
            this.storyTimer = window.setTimeout(() => advance(), 9000);
            return;
          }
          this.storyVoice = voice;
          voice.volume = 1;
          voice.muted = false;
          // Keep the narration at its authored speed. Some Chromium/Electron
          // builds can report an early ended event after a stalled audio
          // decode; the page must remain visible for the clip's full duration.
          voice.defaultPlaybackRate = 1;
          voice.playbackRate = 1;
          const expectedVoiceDurationMs = () => Number.isFinite(voice.duration) && voice.duration > 0
            ? voice.duration * 1000
            : 22_000;
          try { voice.currentTime = 0; } catch { /* The loaded page clip starts at its first decoded sample. */ }
          let fallbackScheduled = false;
          const scheduleFallback = () => {
            if (fallbackScheduled) return;
            fallbackScheduled = true;
            this.storyTimer = window.setTimeout(() => advance(), Math.max(9000, expectedVoiceDurationMs()));
          };
          const voiceStartedAt = performance.now();
          voice.onended = () => {
            if (this.storyVoice !== voice || renderToken !== pageRenderToken) return;
            // Do not let a premature media ended event silently remove a
            // story page. Preserve its complete authored reading/narration
            // window, with Enter still available to advance immediately.
            const remainingNarrationMs = Math.max(0, expectedVoiceDurationMs() - (performance.now() - voiceStartedAt));
            this.storyTimer = window.setTimeout(() => advance(), remainingNarrationMs + 800);
          };
          void (async () => {
            if (voice.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
              await new Promise<void>((resolve) => {
                let settled = false;
                const finish = () => { if (settled) return; settled = true; window.clearTimeout(timeout); voice.removeEventListener('canplay', finish); voice.removeEventListener('error', finish); resolve(); };
                const timeout = window.setTimeout(finish, 5000);
                voice.addEventListener('canplay', finish, { once: true });
                voice.addEventListener('error', finish, { once: true });
              });
            }
            if (!this.storyOverlay || this.storyVoice !== voice || renderToken !== pageRenderToken) return;
            try {
              await voice.play();
              // Chromium/Electron can leave play() pending while it buffers or
              // waits for an audio device. Enter may advance the story during
              // that wait, so cancel a late start after the promise settles.
              // Otherwise skipped page narrations begin behind the next page
              // and sound like a queue of repeated dialogue.
              if (!this.storyOverlay || this.storyVoice !== voice || renderToken !== pageRenderToken) {
                voice.pause();
                voice.onended = null;
                try { voice.currentTime = 0; } catch { /* A stale clip may not have metadata yet. */ }
              }
            } catch (error) {
              if (!this.storyOverlay || this.storyVoice !== voice || renderToken !== pageRenderToken) return;
              console.warn(`[Story] Narration page ${index + 1} could not start:`, error);
              scheduleFallback();
            }
          })();
          }));
        };
        const armImage = () => {
          if (!this.storyOverlay || renderToken !== pageRenderToken) return;
          image.alt = `Página ${index + 1} de ${pages.length}`;
          image.classList.add('is-visible');
          startNarration();
        };
        if (image.complete && image.naturalWidth > 0) armImage();
        else {
          image.addEventListener('load', armImage, { once: true });
          image.addEventListener('error', () => {
            if (this.storyOverlay && renderToken === pageRenderToken) {
              console.error(`[Story] Page ${index + 1} image failed; skipping it instead of trapping the story.`);
              if (index < pages.length - 1) advance(); else void finishStory();
            }
          }, { once: true });
          // A broken mobile cache/request must not leave the narrative input
          // locked forever. Continue after a short fallback, without audio.
          this.storyTimer = window.setTimeout(() => {
            if (this.storyOverlay && renderToken === pageRenderToken) {
              image.classList.add('is-visible');
              startNarration();
            }
          }, 1800);
        }
      }, 0);
    };
    const advance = () => {
      if (!this.storyOverlay || finishingStory) return;
      stopVoice();
      if (page < pages.length - 1) {
        const nextPage = page + 1;
        // Keep preloading opportunistic. Input and narration never wait for
        // network/decode completion on a phone.
        void preloadPage(nextPage).catch((error) => console.warn(`[Story] Page ${nextPage + 1} is loading on demand.`, error));
        showPage(nextPage);
      }
      else void finishStory();
    };
    const finishStory = async () => {
      if (!this.storyOverlay || finishingStory) return;
      finishingStory = true;
      pageRenderToken++;
      stopVoice();
      overlay.classList.add('is-ending');
      await this.fadeStoryMusic(0, 650);
      music.pause();
      try { music.currentTime = 0; } catch { /* Leave the primed soundtrack reusable for another new game. */ }
      music.volume = 0;
      music.muted = false;
      voicePool.forEach((voice) => { voice.pause(); voice.onended = null; });
      overlay.remove();
      this.storyOverlay = null;
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (event: KeyboardEvent) => {
      if (!this.storyOverlay) return;
      if (event.code === 'Enter' || event.code === 'ArrowRight') { event.preventDefault(); event.stopImmediatePropagation(); if (!event.repeat) advance(); }
      if (event.code === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); void finishStory(); }
    };
    document.addEventListener('keydown', onKey, true);
    next.addEventListener('click', advance);
    skip.addEventListener('click', () => void finishStory());
    image.addEventListener('click', (event) => { if (event.clientX > window.innerWidth * 0.68) advance(); });
    showPage(0);
    if (this.storyIrisOverlay) await this.openStoryIris();
    await this.callbacks.onNarrativeStart?.();
    narrativeReady = true;
    await new Promise<void>((resolve) => {
      const poll = window.setInterval(() => { if (!this.storyOverlay) { window.clearInterval(poll); resolve(); } }, 100);
    });
  }

  /** Prime story audio during the new-game click, then keep decoded voice
   * elements ready for page changes so MP3 startup latency cannot clip speech. */
  private primeLevelTransitionMedia(): void {
    if (this.levelTransitionAudioPrimed) return;
    this.levelTransitionAudioPrimed = true;
    const base = import.meta.env.BASE_URL;
    this.primeStorySoundtrack();
    for (let i = 1; i <= 3; i++) {
      const voice = new Audio(`${base}assets/story/level1-to-level2/Pagina_${i}.mp3?v=${__APP_VERSION__}-normalized`);
      voice.preload = 'auto';
      voice.volume = 0;
      voice.muted = true;
      voice.load();
      this.levelTransitionVoicePool.push(voice);
      // Unlock this clip on the action that starts its own cinematic. Never
      // allow a delayed primer to pause narration that has already begun.
      void voice.play().then(() => {
        if (this.storyVoice === voice) return;
        voice.pause();
        try { voice.currentTime = 0; } catch { /* Metadata can still be loading. */ }
        voice.volume = 1;
        voice.muted = false;
      }).catch((error) => console.info(`[Story] Narration ${i} awaits the next gameplay gesture.`, error));
    }
  }

  private primeStoryMedia(): void {
    if (this.storyAudioPrimed) return;
    this.storyAudioPrimed = true;
    this.primeStorySoundtrack();
    const base = import.meta.env.BASE_URL;
    for (const page of [1, 2, 3, 5]) {
      const voice = new Audio(`${base}assets/story/pagina${page}.mp3?v=${__APP_VERSION__}`);
      voice.preload = 'auto';
      voice.volume = 0;
      voice.muted = true;
      voice.load();
      this.storyVoicePool.push(voice);
      // New Game is the player's audio gesture. Prime only the four clips
      // used by this prologue; priming later-level dialogue here made it
      // start in the background on mobile and could queue narration early.
      void voice.play().then(() => {
        if (this.storyVoice === voice) return;
        voice.pause();
        try { voice.currentTime = 0; } catch { /* Metadata may still be loading. */ }
      }).catch((error) => console.info(`[Story] Prologue narration ${page} awaits the next gameplay gesture.`, error));
    }
  }

  private primeStorySoundtrack(): void {
    if (this.storyMusic) return;
    const base = import.meta.env.BASE_URL;
    const music = new Audio(`${base}assets/story/history_ost.mp3?v=${__APP_VERSION__}`);
    music.preload = 'auto';
    music.loop = true;
    music.volume = 0;
    music.muted = true;
    this.storyMusic = music;
    music.load();
    void music.play().then(() => {
      // Playback can resolve after the story overlay has taken ownership.
      // In that case leave the live soundtrack running.
      if (this.storyOverlay) return;
      music.pause();
      try { music.currentTime = 0; } catch { /* Wait until metadata when story begins. */ }
      music.volume = 0;
      music.muted = false;
    }).catch((error) => console.info('[Story] Soundtrack is being preloaded for the cinematic.', error));
  }

  private async fadeStoryMusic(target: number, duration: number): Promise<void> {
    const music = this.storyMusic;
    if (!music) return;
    const token = ++this.storyMusicFadeToken;
    const initial = music.volume;
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const step = (now: number) => {
        if (this.storyMusic !== music || token !== this.storyMusicFadeToken) { resolve(); return; }
        // Keep the interpolation inside the media element's [0, 1] range even
        // if a platform supplies an rAF timestamp slightly before `started`.
        const progress = Math.max(0, Math.min(1, (now - started) / Math.max(1, duration)));
        const volume = initial + (target - initial) * progress;
        music.volume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
        if (progress >= 1) resolve(); else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  private hasValidSave(): boolean {
    return getSaveSlots().some((slot) => slot !== null);
  }

  private refreshContinueButton(): void {
    const canContinue = this.hasValidSave();
    const canStart = this.startVideoReady;
    this.continueButton.disabled = !canContinue;
    this.newGameButton.disabled = !canStart;
    const loadingStatus = document.getElementById('menu-loading-status');
    if (loadingStatus) {
      loadingStatus.textContent = !this.startVideoReady ? 'Preparando la transición…' : '';
      loadingStatus.classList.toggle('hidden', this.state !== 'MenuIdle' || canStart);
    }
  }

  private openDialog(view: 'options' | 'credits' | 'confirm'): void {
    this.callbacks.onSelect();
    this.dialog.querySelector('.dialog-card')?.classList.toggle('credits-open', view === 'credits');
    this.dialog.querySelector('.dialog-card')?.classList.remove('level-selector-open');
    this.optionsContent.classList.toggle('hidden', view !== 'options');
    this.creditsContent.classList.toggle('hidden', view !== 'credits');
    this.creditsActions.classList.toggle('hidden', view !== 'credits');
    this.confirmContent.classList.toggle('hidden', view !== 'confirm');
    this.levelSelectorContent.classList.add('hidden');
    this.dialogTitle.textContent = view === 'options' ? 'Opciones' : view === 'credits' ? 'Créditos' : 'Nueva partida';
    this.dialogError.classList.add('hidden');
    document.getElementById('btn-dialog-retry')?.classList.add('hidden');
    this.dialog.classList.remove('hidden');
    if (view === 'options') this.syncPreferenceControls();
    (this.dialog.querySelector('button:not(.hidden)') as HTMLButtonElement | null)?.focus();
  }

  private closeDialog(): void {
    this.dialog.classList.add('hidden');
    this.dialogError.classList.add('hidden');
    this.levelSelectorContent.classList.add('hidden');
    this.dialog.querySelector('.dialog-card')?.classList.remove('level-selector-open');
    document.getElementById('btn-dialog-retry')?.classList.add('hidden');
    document.getElementById('btn-new-game')?.focus();
  }

  private showDialogError(message: string, retry: () => void): void {
    this.openDialog('options');
    this.optionsContent.classList.add('hidden');
    this.dialogTitle.textContent = 'No se pudo iniciar';
    this.dialogError.textContent = message;
    this.dialogError.classList.remove('hidden');
    document.getElementById('btn-dialog-retry')?.classList.remove('hidden');
    this.errorRetry = retry;
  }

  private loadPreferences(): void {
    try {
      const stored = localStorage.getItem(PREFERENCES_KEY) ?? localStorage.getItem(LEGACY_PREFERENCES_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<MenuPreferences>;
        const savedQuality = Number(parsed.quality);
        this.preferences = {
          music: this.clamp(parsed.music, 0.5),
          effects: this.clamp(parsed.effects, 0.8),
          // 0.85 was the former out-of-box preset and caused a soft image on
          // standard-density screens. Migrate that implicit default to High;
          // an explicitly chosen power-saving preset remains respected.
          quality: Number.isFinite(savedQuality) && [0.65, 0.85, 1].includes(savedQuality)
            ? (savedQuality === 0.85 ? 1 : savedQuality)
            : 1
        };
        if (!localStorage.getItem(PREFERENCES_KEY)) {
          localStorage.setItem(PREFERENCES_KEY, JSON.stringify(this.preferences));
        }
      }
    } catch { /* Use safe defaults when local storage is unavailable. */ }
    this.callbacks.onPreferences(this.preferences);
    this.syncPreferenceControls();
  }

  private clamp(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
  }

  private syncPreferenceControls(): void {
    (document.getElementById('music-volume') as HTMLInputElement).value = String(this.preferences.music);
    (document.getElementById('sfx-volume') as HTMLInputElement).value = String(this.preferences.effects);
    (document.getElementById('render-quality') as HTMLSelectElement).value = String(this.preferences.quality);
    (document.getElementById('control-mode') as HTMLSelectElement).value = getControlModePreference();
  }

  private persistPreferences(): void {
    this.callbacks.onPreferences(this.preferences);
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(this.preferences)); } catch { /* Preferences still apply for this session. */ }
  }

  public updateAudioPreferences(music: number, effects: number): void {
    this.preferences.music = this.clamp(music, this.preferences.music);
    this.preferences.effects = this.clamp(effects, this.preferences.effects);
    this.persistPreferences();
    this.syncPreferenceControls();
  }
}
