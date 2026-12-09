export class InputManager {
  public keys: { [key: string]: boolean } = {};
  public mouseDeltaX = 0;
  public mouseDeltaY = 0;
  public isPointerLocked = false;
  private gameplayMouseLookEnabled = false;
  
  public onLeftClick: (() => void) | null = null;
  public onAttackPress: (() => void) | null = null;
  public onAttackRelease: (() => void) | null = null;
  public onKick: (() => void) | null = null;
  public onJumpPress: (() => void) | null = null;
  public onInteract: (() => void) | null = null;
  public onSkipSubtitle: (() => void) | null = null;
  public onToggleDebug: (() => void) | null = null;
  public onSelectSpell: ((spellIndex: number) => void) | null = null;
  public onPointerLockChange: ((isLocked: boolean) => void) | null = null;
  public onPauseToggle: (() => void) | null = null;
  /** Called on a fresh gameplay command so transient hit reactions can yield immediately. */
  public onPlayerCommand: (() => void) | null = null;
  public canInteract: (() => boolean) | null = null;
  public canAttack: (() => boolean) | null = null;

  private ctrlDown = false;
  private interactionQueued = false;
  private interactionFramePressed = false;
  private interactionConsumed = false;
  private canvas: HTMLCanvasElement;
  private leftAttackPointerDown = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.initListeners();
  }

  public resetInputs(): void {
    this.releaseLeftAttack();
    this.keys = {};
    this.interactionQueued = false;
    this.interactionFramePressed = false;
    this.interactionConsumed = false;
    this.touchAnalogX = 0;
    this.touchAnalogZ = 0;
    this.touchIsRunning = false;
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
  }

  private initListeners(): void {
    window.addEventListener('keydown', (e) => {
      // Toggle Pause with KeyP or Escape only (Enter is reserved for dialogue & skipping)
      if (e.code === 'KeyP' || e.code === 'Escape') {
        if (this.onPauseToggle) {
          e.preventDefault();
          this.onPauseToggle();
          return;
        }
      }

      this.keys[e.code] = true;

      // A movement command should immediately release a damage flinch. Do
      // this on the initial key edge only so key repeat cannot restart blends.
      if (!e.repeat && ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'].includes(e.code)) {
        this.onPlayerCommand?.();
      }

      if (e.code === 'Digit1' || e.code === 'Numpad1') {
        this.onPlayerCommand?.();
        this.onSelectSpell?.(0);
      }
      if (e.code === 'Digit2' || e.code === 'Numpad2') {
        this.onPlayerCommand?.();
        this.onSelectSpell?.(1);
      }
      if (e.code === 'Digit3' || e.code === 'Numpad3') {
        this.onPlayerCommand?.();
        this.onSelectSpell?.(2);
      }

      if (e.code === 'Space') {
        if (!e.repeat) {
          this.onPlayerCommand?.();
          if (this.onJumpPress) this.onJumpPress();
        }
      }

      if (e.key === 'Control' || e.code === 'ControlLeft' || e.code === 'ControlRight') {
        if (!this.ctrlDown) {
          this.ctrlDown = true;
          console.log('[InputManager] Control key down, firing onKick callback');
          this.onPlayerCommand?.();
          if (this.onKick) this.onKick();
        }
      }

      if (e.code === 'KeyE' && !e.repeat) {
        this.queueInteractPress();
      }

      if (e.code === 'Space' || e.code === 'Escape') {
        if (this.onSkipSubtitle) this.onSkipSubtitle();
      }

      if (e.code === 'F3') {
        e.preventDefault();
        if (this.onToggleDebug) this.onToggleDebug();
      }
    });

    window.addEventListener('wheel', (e) => {
      if (this.isPointerLocked && this.onSelectSpell) {
        this.onSelectSpell(e.deltaY > 0 ? 1 : 0);
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys[e.code] = false;
      if (e.key === 'Control' || e.code === 'ControlLeft' || e.code === 'ControlRight') {
        this.ctrlDown = false;
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (this.isPointerLocked) {
        this.mouseDeltaX += e.movementX;
        this.mouseDeltaY += e.movementY;
      }
    });

    document.addEventListener('pointerlockchange', () => {
      this.isPointerLocked = document.pointerLockElement === this.canvas;
      if (!this.isPointerLocked) this.releaseLeftAttack();
      this.updateGameplayCursor();
      if (this.onPointerLockChange) this.onPointerLockChange(this.isPointerLocked);
    });
    document.addEventListener('pointerlockerror', () => {
      this.isPointerLocked = false;
      this.updateGameplayCursor();
      console.warn('[InputManager] Pointer lock was denied; click inside gameplay to capture the mouse.');
    });

    // Reacquire relative mouse motion on a trusted gameplay click. Pointer
    // lock keeps camera turning continuous even when the pointer reaches a
    // window edge; the ordinary mousemove fallback cannot do that.
    this.canvas.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && this.gameplayMouseLookEnabled && !this.isPointerLocked) {
        this.requestPointerLock();
      }
    }, true);

    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.isPointerLocked) {
        return;
      }

      if (e.button === 0) { // Left Click
        this.onPlayerCommand?.();
        this.leftAttackPointerDown = true;
        this.onAttackPress?.();
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button !== 0 || !this.leftAttackPointerDown) return;
      this.releaseLeftAttack();
    });
    window.addEventListener('blur', () => {
      this.releaseLeftAttack();
    });
  }

  private releaseLeftAttack(): void {
    if (!this.leftAttackPointerDown) return;
    this.leftAttackPointerDown = false;
    this.onAttackRelease?.();
  }

  public requestPointerLock(): void {
    if (!this.gameplayMouseLookEnabled || this.isPointerLocked) return;
    try {
      const lockPromise = this.canvas.requestPointerLock() as Promise<void> | void;
      void Promise.resolve(lockPromise).catch((error) => {
        this.isPointerLocked = document.pointerLockElement === this.canvas;
        this.updateGameplayCursor();
        console.warn('[InputManager] Pointer capture was denied; click inside gameplay to retry.', error);
      });
    } catch (error) {
      this.updateGameplayCursor();
      console.warn('[InputManager] Could not capture the pointer.', error);
    }
  }

  public setGameplayMouseLookEnabled(enabled: boolean): void {
    this.gameplayMouseLookEnabled = enabled;
    if (!enabled) this.exitPointerLock();
    this.updateGameplayCursor();
  }

  private updateGameplayCursor(): void {
    const desktopPointer = window.matchMedia('(pointer: fine)').matches;
    document.documentElement.classList.toggle('gameplay-mouse-active', this.gameplayMouseLookEnabled && this.isPointerLocked && desktopPointer);
  }

  public exitPointerLock(): void {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  public consumeMouseDelta(): { x: number; y: number } {
    const delta = { x: this.mouseDeltaX, y: this.mouseDeltaY };
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    return delta;
  }

  // Touch / Mobile Analog inputs
  public touchAnalogX = 0;
  public touchAnalogZ = 0;
  public touchIsRunning = false;

  public triggerKick(): void {
    if (this.canAttack && !this.canAttack()) return;
    this.onPlayerCommand?.();
    if (this.onKick) this.onKick();
  }

  public triggerMagicSpell(): void {
    if (this.canAttack && !this.canAttack()) return;
    this.onPlayerCommand?.();
    if (this.onLeftClick) this.onLeftClick();
  }

  public triggerAttack(): void {
    if (this.canAttack && !this.canAttack()) return;
    this.onPlayerCommand?.();
    this.onAttackPress?.();
    this.onAttackRelease?.();
    if (!this.onAttackPress && this.onLeftClick) this.onLeftClick();
    else if (!this.onAttackPress && this.onKick) this.onKick();
  }

  public triggerAttackPress(): void {
    if (this.canAttack && !this.canAttack()) return;
    this.onPlayerCommand?.();
    this.onAttackPress?.();
  }

  public triggerAttackRelease(): void {
    this.onAttackRelease?.();
  }

  public triggerJump(): void {
    this.onPlayerCommand?.();
    if (this.onJumpPress) this.onJumpPress();
  }

  public triggerInteract(): void {
    this.queueInteractPress();
  }

  /** Capture one interaction edge for the next game update, shared by E and touch. */
  private queueInteractPress(): void {
    if (this.canInteract && !this.canInteract()) return;
    this.onPlayerCommand?.();
    this.interactionQueued = true;
    this.onInteract?.();
  }

  /** Move pending input into a one-frame pulse before updating nearby interactables. */
  public beginFrame(): void {
    this.interactionFramePressed = this.interactionQueued;
    this.interactionQueued = false;
    this.interactionConsumed = false;
  }

  /** Only the first nearby interactable in the update order can consume a press. */
  public consumeInteractPress(): boolean {
    if (!this.interactionFramePressed || this.interactionConsumed) return false;
    this.interactionConsumed = true;
    return true;
  }

  // Key getters (combined Keyboard + Touch Analog)
  public get moveForward(): boolean {
    return !!(this.keys['KeyW'] || this.keys['ArrowUp']) || this.touchAnalogZ > 0.15;
  }

  public get moveBackward(): boolean {
    return !!(this.keys['KeyS'] || this.keys['ArrowDown']) || this.touchAnalogZ < -0.15;
  }

  public get moveLeft(): boolean {
    return !!(this.keys['KeyA'] || this.keys['ArrowLeft']) || this.touchAnalogX < -0.15;
  }

  public get moveRight(): boolean {
    return !!(this.keys['KeyD'] || this.keys['ArrowRight']) || this.touchAnalogX > 0.15;
  }

  public get isRunning(): boolean {
    return !!(this.keys['ShiftLeft'] || this.keys['ShiftRight']) || this.touchIsRunning;
  }

  public get isJumping(): boolean {
    return !!this.keys['Space'];
  }
}
