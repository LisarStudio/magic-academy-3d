import * as THREE from 'three';
import { InputManager } from '../core/InputManager';
import { CameraController } from '../camera/CameraController';
import { AnimationController } from './AnimationController';
import { WandEffect } from '../spells/WandEffect';
import { StaffFactory } from './StaffFactory';
import { AttackAuraEffect } from './AttackAuraEffect';
import { type WeaponType, WEAPON_DEFINITIONS } from './WeaponConfig';
import { attachStaffBackSocket, captureStaffBackRestPose, type StaffBackRestPose } from './StaffBackSocket';

export const PLAYER_NAME = 'LISAR';

// Free movement uses the previous sprint's comfortable travel speed. Holding
// Shift doubles it, so walking stays brisk and sprint remains clearly faster.
const BASE_WALK_SPEED = 9.5;
const BASE_SPRINT_SPEED = BASE_WALK_SPEED * 2;
const LOCOMOTION_SPEED_SCALE = 1.25;
// Preserve the brisk walk while reducing the former sprint top speed by 25%.
const SPRINT_SPEED_SCALE = LOCOMOTION_SPEED_SCALE * 0.75;
// Strong, bounded acceleration makes the controller answer the player's
// direction immediately; firmer ground braking removes the long foot-slide
// that was visible after releasing or changing direction.
const HORIZONTAL_ACCELERATION = 96;
const HORIZONTAL_BRAKING = 180;
const DOUBLE_JUMP_DESCENT_GRAVITY = -30;
const JUMP_BUFFER_SECONDS = 0.14;
const COYOTE_TIME_SECONDS = 0.12;

export class PlayerController {
  /** Pickups may extend the current stock; keep the cap centralized for balance tuning. */
  public static readonly MAX_LIVES = 99;
  public mesh: THREE.Group;
  public animationController: AnimationController;
  public wandEffect: WandEffect;
  public attackAura: AttackAuraEffect;

  public velocity = new THREE.Vector3();
  public isGrounded = true;
  public moveSpeed = BASE_WALK_SPEED * LOCOMOTION_SPEED_SCALE;
  public runSpeed = BASE_SPRINT_SPEED * SPRINT_SPEED_SCALE;
  public jumpForce = 8.0;
  public gravity = -20.0;
  /** Tracks the top of the current airborne arc so short jumps don't use the
   * supplied free-fall pose. That clip is reserved for genuinely high drops. */
  private airApexY = 0;
  private visualModelBasePosition = new THREE.Vector3();
  private dodgeCooldown = 0;
  private dodgeInvulnerability = 0;
  private readonly dodgeDirection = new THREE.Vector3();
  private damageFlinchRemaining = 0;
  private isDying = false;
  /** Sticky input/physics lock while the no-lives decision is on screen. */
  public isGameOverLocked = false;
  private snakeAlertRemaining = 0;
  private snakeAlertElapsed = 0;
  private snakeAlertSprite: THREE.Sprite | null = null;
  private defaultVisualRotationZ = 0;
  private footstepClock = 0;
  private jumpBufferRemaining = 0;
  private coyoteTimeRemaining = 0;

  public health = 100;
  public maxHealth = 100;
  public lives = 3;
  public mana = 100;
  public maxMana = 100;
  public manaRegenRate = 12.0; // Mana per second
  public static readonly SPRINT_STAMINA_MAX = 100;
  public static readonly SPRINT_STAMINA_DRAIN_PER_SECOND = 20;
  public static readonly SPRINT_STAMINA_REGEN_PER_SECOND = 15;
  public static readonly SPRINT_REGEN_DELAY = 0.6;
  public static readonly SPRINT_RECOVERY_THRESHOLD = 25;
  public stamina = PlayerController.SPRINT_STAMINA_MAX;
  private sprintRegenDelay = 0;
  private sprintExhausted = false;
  private sprintingThisFrame = false;
  /** True only while a staff swing or charge deliberately moves the weapon into the hand. */
  private staffHandActive = false;

  public isControlsLocked = false;
  public isMovementLocked = false;
  private groundRaycaster = new THREE.Raycaster();
  private colliders: THREE.Object3D[] = [];
  private colliderMeshes: Array<{ mesh: THREE.Mesh; bounds: THREE.Box3; worldMatrix: THREE.Matrix4 }> = [];
  private colliderRaycastCandidates: THREE.Object3D[] = [];
  private colliderRayBounds = new THREE.Box3();
  private colliderRayEnd = new THREE.Vector3();
  private solidBlockerBounds: Array<{ mesh: THREE.Mesh; bounds: THREE.Box3 }> = [];
  private mountainSurfaceColliders: Array<{ mesh: THREE.InstancedMesh; bounds: THREE.Box3 }> = [];
  private readonly mountainRaycastCandidates: THREE.Object3D[] = [];
  private readonly mountainInstanceMatrix = new THREE.Matrix4();
  private readonly mountainWorldMatrix = new THREE.Matrix4();
  private readonly mountainNormalMatrix = new THREE.Matrix3();
  private readonly mountainRayOrigin = new THREE.Vector3();
  private readonly mountainRaySide = new THREE.Vector3();
  private worldBoundary: readonly (readonly [number, number])[] | null = null;

  public onHealthChange?: (hp: number, maxHp: number) => void;
  public onManaChange?: (mp: number, maxMp: number) => void;
  public onStaminaChange?: (value: number, maxValue: number, visible: boolean) => void;

  /** Actual horizontal sprint speed, normalized for the gameplay camera effect. */
  public getSprintCameraIntensity(): number {
    if (!this.sprintingThisFrame || !this.isGrounded) return 0;
    return THREE.MathUtils.clamp(Math.hypot(this.velocity.x, this.velocity.z) / this.runSpeed, 0, 1);
  }

  private approachHorizontalVelocity(targetX: number, targetZ: number, maxChange: number): void {
    const diffX = targetX - this.velocity.x;
    const diffZ = targetZ - this.velocity.z;
    const distance = Math.hypot(diffX, diffZ);
    if (distance <= maxChange || distance < 1e-5) {
      this.velocity.x = targetX;
      this.velocity.z = targetZ;
      return;
    }
    const blend = maxChange / distance;
    this.velocity.x += diffX * blend;
    this.velocity.z += diffZ * blend;
  }

  // ── EXTENSIBLE WEAPON INVENTORY SYSTEM ──────────────────────────────────
  public ownedWeapons: Set<WeaponType> = new Set();
  public equippedWeapon: WeaponType | null = null;

  public get hasStaff(): boolean {
    return this.ownedWeapons.has('STAFF');
  }
  public set hasStaff(val: boolean) {
    if (val) this.ownedWeapons.add('STAFF');
    else this.ownedWeapons.delete('STAFF');
  }

  public get staffEquipped(): boolean {
    return this.equippedWeapon === 'STAFF';
  }
  public set staffEquipped(val: boolean) {
    if (val) this.equipWeapon('STAFF');
    else if (this.equippedWeapon === 'STAFF') this.unequipWeapon();
  }

  public jumpCount = 0;
  public isAttacking = false;
  public isChargingStaff = false;
  
  public visualModel: THREE.Object3D;

  public isArmed(): boolean {
    return this.equippedWeapon !== null;
  }

  public obtainWeapon(weaponId: WeaponType, autoEquip = true): void {
    this.ownedWeapons.add(weaponId);
    console.log(`[PlayerController] ⚔️ Weapon acquired: ${weaponId}`);
    if (autoEquip) {
      this.equipWeapon(weaponId);
    }
  }

  public equipWeapon(weaponId: WeaponType): void {
    if (!this.ownedWeapons.has(weaponId)) {
      console.warn(`[PlayerController] Cannot equip unowned weapon: ${weaponId}`);
      return;
    }
    this.equippedWeapon = weaponId;
    const def = WEAPON_DEFINITIONS[weaponId];
    this.animationController.setArmed(def.animationSet === 'WOOD');
    this.attachStaffToBack();
    console.log(`[PlayerController] ⚔️ Equipped weapon: ${weaponId} (Mode: ${def.animationSet})`);
  }

  public unequipWeapon(): void {
    this.equippedWeapon = null;
    this.staffHandActive = false;
    this.animationController.setArmed(false);
    if (this.staffBackMesh) this.staffBackMesh.visible = false;
    if (this.staffHandMesh) this.staffHandMesh.visible = false;
    this.attackAura.stop();
    console.log('[PlayerController] 🤲 Unequipped all weapons (Mode: NOWOOD)');
  }

  public equipStaff(): void {
    this.equipWeapon('STAFF');
  }

  public unequipStaff(): void {
    this.unequipWeapon();
  }

  constructor(modelOrGroup: THREE.Group, animationController: AnimationController, staffModel: THREE.Group | null = null) {
    this.mesh = modelOrGroup;
    // The AssetManager returns a Group containing the actual playerModel as its first child
    this.visualModel = this.mesh.children.find(c => c.type === 'Group') || this.mesh.children[0] || this.mesh;
    this.defaultVisualRotationZ = this.visualModel.rotation.z;
    this.visualModelBasePosition.copy(this.visualModel.position);
    
    this.animationController = animationController;
    this.staffModelTemplate = staffModel;
    this.mesh.position.set(0, 0, 0);
    this.createSnakeAlertSprite();

    // Create the WandEffect glow (light + particles).
    this.wandEffect = new WandEffect();

    // Create smooth attack energy aura (active ONLY during atack_wood, attached to hand staff)
    this.attackAura = new AttackAuraEffect();

    // Initialize proportional dual-mount staff system (back mount & hand mount)
    this.initStaffMeshes();
    // Prepare the chest presentation mesh up front. The weapon pickup must not
    // clone/rebuild a rigged attachment during the interaction.
    this.staffPickupProp = this.createStaffVisual('staff_pickup_prop', 0.62);
    this.staffPickupProp.visible = false;
    this.setStaffVisibility(false);
  }

  public staffBackMesh: THREE.Group | null = null;
  public staffHandMesh: THREE.Group | null = null;
  private staffModelTemplate: THREE.Group | null = null;
  private staffPickupProp: THREE.Group | null = null;
  private staffBackSocket: THREE.Group | null = null;
  private staffBackBone: THREE.Object3D | null = null;
  private staffBackRestPose: StaffBackRestPose | null = null;

  private createStaffVisual(name: string, scale: number): THREE.Group {
    const mount = new THREE.Group();
    mount.name = name;
    if (this.staffModelTemplate) {
      // Object3D.clone shares immutable geometry and materials, so the back
      // and hand sockets do not duplicate GPU buffers or parse the GLB again.
      const authoredStaff = this.staffModelTemplate.clone(true);
      authoredStaff.name = `${name}_baculo_glb`;
      authoredStaff.scale.multiplyScalar(scale);
      if (name === 'staff_on_back') {
        // The GLB's nested transforms offset the visible shaft from its root.
        // Center this carried copy so the back socket positions the geometry,
        // instead of leaving the staff floating across the chest.
        authoredStaff.updateWorldMatrix(true, true);
        const visibleBounds = new THREE.Box3().setFromObject(authoredStaff);
        if (!visibleBounds.isEmpty()) {
          authoredStaff.position.sub(visibleBounds.getCenter(new THREE.Vector3()));
        }
      }
      authoredStaff.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.castShadow = false;
          mesh.receiveShadow = false;
        }
      });
      mount.add(authoredStaff);
    } else {
      // Keep a known-safe fallback if the optional weapon asset cannot load.
      const fallback = StaffFactory.createStaff(`${name}_fallback`);
      fallback.scale.setScalar(scale);
      mount.add(fallback);
    }
    return mount;
  }

  public initStaffMeshes(): void {
    // 1. Permanently hide any embedded Vaculo from player.glb
    const embeddedStaff = this.mesh.getObjectByName('Vaculo');
    if (embeddedStaff) embeddedStaff.visible = false;

    // Remove any existing back/hand staff meshes if re-binding
    if (this.staffBackMesh && this.staffBackMesh.parent) {
      this.staffBackMesh.parent.remove(this.staffBackMesh);
    }
    if (this.staffHandMesh && this.staffHandMesh.parent) {
      this.staffHandMesh.parent.remove(this.staffHandMesh);
    }

    const def = WEAPON_DEFINITIONS.STAFF;

    // Follow the torso bone so the carried staff stays on Wukong's back while
    // the animated shoulders and spine move.
    const backBoneNames = def.backAttachment.boneNameSubstrings.map((name) => name.toLowerCase());
    const fallbackBackBoneNames = def.backAttachment.fallbackBoneNames.map((name) => name.toLowerCase());
    const bones: THREE.Object3D[] = [];
    let rightHandBone: THREE.Object3D | null = null;

    this.mesh.traverse((child) => {
      if ((child as THREE.Bone).isBone) bones.push(child);
      const n = child.name.toLowerCase();
      if (def.handAttachment.boneNameSubstrings.some(sub => n.includes(sub)) && !n.includes('thumb') && !n.includes('index') && !n.includes('middle') && !n.includes('ring') && !n.includes('pinky')) {
        rightHandBone = child;
      }
    });
    const backBone = backBoneNames
      .map((needle) => bones.find((bone) => bone.name.toLowerCase().includes(needle)))
      .find((bone): bone is THREE.Object3D => !!bone)
      ?? fallbackBackBoneNames
        .map((needle) => bones.find((bone) => bone.name.toLowerCase().includes(needle)))
        .find((bone): bone is THREE.Object3D => !!bone)
      ?? null;
    const handName = rightHandBone ? (rightHandBone as THREE.Object3D).name : 'root';
    const backName = backBone?.name ?? 'visual root fallback';
    console.log(`[PlayerController] Binding staff sockets — Back: ${backName}, RightHand: ${handName}`);

    // 3. Calibrate the back socket against the torso bone once, then keep it
    // on the player pivot. Parenting it to an animated bone/model root makes
    // the staff swing across Wukong's front whenever a run/attack clip twists
    // the spine or applies a root correction.
    // Preserving the calibrated world transform keeps the established idle
    // placement while preventing animation tracks from rotating the staff.
    const backStaff = this.createStaffVisual('staff_on_back', 0.82);
    backStaff.visible = false;
    this.staffBackMesh = backStaff;

    const backSocket = new THREE.Group();
    backSocket.name = 'wukong_sacred_staff_back_socket';
    // The GLB is normalized once on load and shares immutable mesh resources.
    backStaff.scale.setScalar(1);
    backStaff.position.set(0, 0, 0);
    backStaff.rotation.set(0, 0, 0);
    backSocket.add(backStaff);
    this.staffBackSocket = backSocket;
    this.staffBackBone = backBone;

    this.mesh.updateMatrixWorld(true);
    const parentScale = new THREE.Vector3();
    const backParent = backBone ?? this.visualModel;
    backParent.updateWorldMatrix(true, false);
    this.mesh.updateWorldMatrix(true, false);
    backParent.getWorldScale(parentScale);
    const safeParentScale = new THREE.Vector3(
      Math.max(Math.abs(parentScale.x), 0.00001),
      Math.max(Math.abs(parentScale.y), 0.00001),
      Math.max(Math.abs(parentScale.z), 0.00001)
    );
    backSocket.position.copy(def.backAttachment.position).divide(safeParentScale);
    backSocket.rotation.copy(def.backAttachment.rotation);
    backSocket.scale.set(1 / safeParentScale.x, 1 / safeParentScale.y, 1 / safeParentScale.z);
    backParent.add(backSocket);
    if (backParent !== this.mesh) {
      backSocket.updateWorldMatrix(true, false);
      const socketInPlayerSpace = new THREE.Matrix4()
        .copy(this.mesh.matrixWorld)
        .invert()
        .multiply(backSocket.matrixWorld);
      backParent.remove(backSocket);
      this.mesh.add(backSocket);
      socketInPlayerSpace.decompose(backSocket.position, backSocket.quaternion, backSocket.scale);
      backSocket.updateMatrix();
    }
    // Keep the authored back mount as the canonical pose. Reparenting it to
    // the torso for an aerial roll preserves its world transform, so attaching
    // it back later must restore these local values instead of preserving the
    // transformed in-air pose (which drifts the staff off Wukong's back).
    this.staffBackRestPose = captureStaffBackRestPose(backSocket);

    // 4. Create Staff Hand Mesh (firmly gripped in right hand for attacking)
    const handStaff = this.createStaffVisual('staff_in_hand', 0.82);
    handStaff.visible = false;
    this.staffHandMesh = handStaff;

    // Attach attack aura sheath strictly to hand staff (active ONLY during atack_wood swing)
    handStaff.add(this.attackAura.mesh);

    if (rightHandBone) {
      this.mesh.updateMatrixWorld(true);
      const handWorldScale = new THREE.Vector3();
      (rightHandBone as THREE.Object3D).getWorldScale(handWorldScale);
      const uniformInv = handWorldScale.x > 0.00001 ? 1.0 / handWorldScale.x : 1.0;
      handStaff.scale.set(uniformInv, uniformInv, uniformInv);

      handStaff.position.copy(def.handAttachment.position).divide(handWorldScale);
      handStaff.rotation.copy(def.handAttachment.rotation);
      (rightHandBone as THREE.Object3D).add(handStaff);
    } else {
      handStaff.position.set(0.4, 1.0, 0.3);
      this.mesh.add(handStaff);
    }
  }

  public setStaffVisibility(visible: boolean): void {
    this.attackAura.stop();
    if (this.staffBackMesh) this.staffBackMesh.visible = visible;
    if (this.staffHandMesh) this.staffHandMesh.visible = false;

    const embeddedStaff = this.mesh.getObjectByName('Vaculo');
    if (embeddedStaff) embeddedStaff.visible = false;

    const attachedStaff = this.mesh.getObjectByName('magic_wand');
    if (attachedStaff) attachedStaff.visible = false;

    // Clean staff on back: NO permanent aura, NO particles, NO constant light
    if (this.wandEffect && this.wandEffect.wandMesh) {
      this.wandEffect.wandMesh.visible = false;
    }
  }

  /** Keep the back-mounted staff linked to the torso only for the full aerial roll. */
  private setStaffBackFollowTorso(active: boolean): void {
    const socket = this.staffBackSocket;
    const parent = active ? this.staffBackBone : this.mesh;
    if (!socket || !parent) return;
    attachStaffBackSocket(socket, parent, active ? null : this.staffBackRestPose);
  }

  /** Clone the already-built staff geometry/materials for chest presentation. */
  public cloneStaffProp(name = 'staff_pickup_prop'): THREE.Group | null {
    // Shader warmup gets a cheap shared-geometry clone of the neutral pickup
    // prefab. Never clone the back socket: its inverse parent-scale is specific
    // to that mount and sends the chest prop to the wrong transform space.
    const source = this.staffPickupProp;
    if (!source) return null;
    const prop = source.clone(true);
    prop.name = name;
    prop.position.set(0, 0, 0);
    prop.rotation.set(0, 0, 0);
    prop.scale.set(1, 1, 1);
    prop.visible = true;
    return prop;
  }

  /** Reuse the prebuilt 3D pickup prop; ownership transfers to the chest scene. */
  public takePreparedStaffPickupProp(): THREE.Group | null {
    const prop = this.staffPickupProp;
    if (!prop) return null;
    if (prop.parent) prop.parent.remove(prop);
    prop.name = 'chest_staff_prop';
    prop.position.set(0, 0, 0);
    prop.rotation.set(0, 0, 0);
    prop.scale.set(1, 1, 1);
    prop.visible = true;
    return prop;
  }

  public releasePreparedStaffPickupProp(): void {
    if (!this.staffPickupProp) return;
    if (this.staffPickupProp.parent) this.staffPickupProp.parent.remove(this.staffPickupProp);
    this.staffPickupProp.visible = false;
    this.staffPickupProp.position.set(0, 0, 0);
    this.staffPickupProp.rotation.set(0, 0, 0);
    this.staffPickupProp.scale.set(1, 1, 1);
  }

  /** Upload the already-loaded staff textures while the opening story covers
   * gameplay, so first equipping it beside the chest does not upload them. */
  public prewarmStaffTextures(renderer: THREE.WebGLRenderer): void {
    if (!this.staffPickupProp) return;
    const warmed = new Set<THREE.Texture>();
    const textureProperties = ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap', 'bumpMap'] as const;
    this.staffPickupProp.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        for (const property of textureProperties) {
          const texture = (material as THREE.MeshStandardMaterial)[property];
          if (texture?.isTexture && !warmed.has(texture)) {
            warmed.add(texture);
            renderer.initTexture(texture);
          }
        }
      }
    });
  }

  /** Compile the staff's first visible material programs during the intro.
   * Uploading textures alone does not prevent Three.js from compiling the
   * material the first time the staff is shown beside the chest. */
  public async prewarmStaffShaders(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    targetScene: THREE.Scene
  ): Promise<void> {
    if (!this.staffPickupProp || typeof renderer.compileAsync !== 'function') return;
    const warmScene = new THREE.Scene();
    const warmProp = this.staffPickupProp.clone(true);
    warmProp.visible = true;
    warmScene.add(warmProp);
    const startedAt = performance.now();
    try {
      await renderer.compileAsync(warmScene, camera, targetScene);
      console.info(`[StaffPerf] Staff render programs ready in ${(performance.now() - startedAt).toFixed(1)} ms.`);
    } finally {
      warmScene.remove(warmProp);
    }
  }

  public useMana(amount: number): boolean {
    if (this.mana >= amount) {
      this.mana = Math.max(0, this.mana - amount);
      this.onManaChange?.(this.mana, this.maxMana);
      return true;
    }
    return false;
  }

  public restoreMana(amount: number): void {
    this.mana = Math.min(this.maxMana, this.mana + amount);
    this.onManaChange?.(this.mana, this.maxMana);
  }

  public heal(amount: number): void {
    this.health = Math.min(this.maxHealth, this.health + amount);
    this.onHealthChange?.(this.health, this.maxHealth);
    const hud = (window as any).gameInstance?.hud;
    if (hud) {
      hud.setHealth(this.health, this.maxHealth);
    }
  }

  public isInvulnerable = false;
  public onRespawn?: () => void;
  public onAbyssRespawn?: () => THREE.Vector3 | void;
  public onLivesChange?: (lives: number) => void;
  public onGameOver?: () => void;

  public grantLife(amount = 1): boolean {
    const nextLives = Math.min(PlayerController.MAX_LIVES, this.lives + Math.max(0, Math.floor(amount)));
    if (nextLives === this.lives) return false;
    this.lives = nextLives;
    this.onLivesChange?.(this.lives);
    return true;
  }

  public takeDamage(amount: number, respawnPos?: THREE.Vector3): boolean {
    if (this.isDying || this.isInvulnerable || this.isControlsLocked || this.isMovementLocked) {
      // Immune while performing TakeItem animation or watching cinematics
      return false;
    }
    this.health = Math.max(0, this.health - amount);
    this.onHealthChange?.(this.health, this.maxHealth);

    if (this.health <= 0) {
      this.lives = Math.max(0, this.lives - 1);
      this.onLivesChange?.(this.lives);
      if (this.lives === 0) this.isGameOverLocked = true;
      this.isDying = true;
      this.isControlsLocked = true;
      this.isMovementLocked = true;
      this.isAttacking = false;
      this.velocity.set(0, 0, 0);
      this.animationController.playDeathAnimation(() => {
        this.isDying = false;
        if (this.lives === 0) {
          this.onGameOver?.();
          return;
        }
        // Preserve existing life/checkpoint rules; only sequence the supplied death clip first.
        this.health = this.maxHealth;
        this.mana = this.maxMana;
        this.onHealthChange?.(this.health, this.maxHealth);
        this.onManaChange?.(this.mana, this.maxMana);
        if (respawnPos) this.mesh.position.copy(respawnPos);
        this.onRespawn?.();
        this.isControlsLocked = false;
        this.isMovementLocked = false;
        this.forceIdle();
      });
      return true;
    }
    this.damageFlinchRemaining = 0.28;
    this.animationController.playImpactReaction();
    return true;
  }

  public reactToSnakeAmbush(onReactionStart: () => void = () => {}): void {
    this.animationController.playSnakeSurprise(() => {
      this.showSnakeAlert();
      onReactionStart();
    });
  }

  private createSnakeAlertSprite(): void {
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.shadowColor = '#ff7a22'; ctx.shadowBlur = 18;
    ctx.fillStyle = '#24120b'; ctx.strokeStyle = '#ffe08a'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.roundRect(28, 10, 72, 108, 32); ctx.fill(); ctx.stroke();
    ctx.shadowBlur = 0; ctx.fillStyle = '#ffcf55'; ctx.font = 'bold 88px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('!', 64, 62);
    ctx.fillStyle = '#ff8b36'; ctx.beginPath(); ctx.arc(64, 100, 6, 0, Math.PI * 2); ctx.fill();
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0 });
    this.snakeAlertSprite = new THREE.Sprite(material);
    this.snakeAlertSprite.name = 'snake_surprise_alert';
    this.snakeAlertSprite.position.set(0, 2.35, 0);
    this.snakeAlertSprite.scale.set(0.42, 0.42, 1);
    this.snakeAlertSprite.visible = false;
    this.mesh.add(this.snakeAlertSprite);
  }

  private showSnakeAlert(): void {
    if (!this.snakeAlertSprite) return;
    this.snakeAlertRemaining = 0.9;
    this.snakeAlertElapsed = 0;
    this.snakeAlertSprite.visible = true;
    this.snakeAlertSprite.material.opacity = 1;
  }

  private updateSnakeAlert(delta: number): void {
    if (!this.snakeAlertSprite || this.snakeAlertRemaining <= 0) return;
    this.snakeAlertElapsed += delta;
    this.snakeAlertRemaining = Math.max(0, this.snakeAlertRemaining - delta);
    this.snakeAlertSprite.position.y = 2.35 + Math.sin(this.snakeAlertElapsed * 8) * 0.08;
    this.snakeAlertSprite.material.opacity = Math.min(1, this.snakeAlertRemaining * 2.2);
    if (this.snakeAlertRemaining === 0) this.snakeAlertSprite.visible = false;
  }

  public setColliders(colliders: THREE.Object3D[]): void {
    // Mountain blocker proxies are dedicated to the swept-box collision and
    // camera boom. Keep them out of the broad ground/wall raycast tree so the
    // added perimeter safety does not make every player frame more expensive.
    this.colliders = colliders.filter((collider) => collider.userData.decorativeMountainBlocker !== true);
    this.colliderMeshes.length = 0;
    this.colliderRaycastCandidates.length = 0;
    const includeRaycastMesh = (object: THREE.Object3D) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (!mesh.geometry.boundingBox) return;
      mesh.updateWorldMatrix(true, false);
      this.colliderMeshes.push({
        mesh,
        bounds: mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld),
        worldMatrix: mesh.matrixWorld.clone(),
      });
    };
    this.solidBlockerBounds = [];
    const includeBlocker = (object: THREE.Object3D) => {
      const name = (object.name || '').toLowerCase();
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh && (mesh.userData.solidPlayerBlocker === true || name === 'porcelain_guardian_blocker')) {
        object.updateWorldMatrix(true, false);
        this.solidBlockerBounds.push({ mesh, bounds: new THREE.Box3().setFromObject(mesh) });
      }
    };
    for (const collider of this.colliders) {
      collider.traverse(includeBlocker);
      collider.traverse(includeRaycastMesh);
    }
  }

  /** Raycast only collider meshes whose cached world bounds overlap this ray.
   * Triangle tests stay unchanged; this removes repeated recursive scene walks. */
  private intersectColliderMeshes(raycaster: THREE.Raycaster): THREE.Intersection[] {
    const ray = raycaster.ray;
    const far = Number.isFinite(raycaster.far) ? raycaster.far : 10_000;
    this.colliderRayEnd.copy(ray.direction).multiplyScalar(far).add(ray.origin);
    this.colliderRayBounds.makeEmpty().expandByPoint(ray.origin).expandByPoint(this.colliderRayEnd);
    const candidates = this.colliderRaycastCandidates;
    candidates.length = 0;
    for (const entry of this.colliderMeshes) {
      const { mesh, bounds, worldMatrix } = entry;
      if (!worldMatrix.equals(mesh.matrixWorld)) {
        worldMatrix.copy(mesh.matrixWorld);
        bounds.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
      }
      if (bounds.intersectsBox(this.colliderRayBounds)) candidates.push(mesh);
    }
    return raycaster.intersectObjects(candidates, false);
  }

  /** Install the exact visible rock surfaces as movement-only colliders. They
   * stay out of the ground ray tree; spatial chunk bounds select just the
   * nearby instanced chunks before the real source mesh is raycast. */
  public setMountainSurfaceColliders(meshes: readonly THREE.InstancedMesh[]): void {
    this.mountainSurfaceColliders.length = 0;
    for (const mesh of meshes) {
      mesh.updateMatrixWorld(true);
      if (!mesh.boundingBox) mesh.computeBoundingBox();
      if (!mesh.boundingBox) continue;
      this.mountainSurfaceColliders.push({ mesh, bounds: mesh.boundingBox.clone().applyMatrix4(mesh.matrixWorld) });
    }
  }

  /** A final swept-position guard for the outdoor map edge. Mesh raycasts are
   * still used for ordinary walls; this polygon clamp also stops sprint/jump
   * tunnelling through invisible perimeter segments or decorative mountains. */
  public setWorldBoundary(points: readonly (readonly [number, number])[]): void {
    this.worldBoundary = points.map(([x, z]) => [x, z] as const);
  }

  private constrainToWorldBoundary(): void {
    const polygon = this.worldBoundary;
    if (!polygon || polygon.length < 3) return;
    let area2 = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!;
      const b = polygon[(i + 1) % polygon.length]!;
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    const inwardSign = area2 >= 0 ? 1 : -1;
    // Stop before the terrain lip and the inward overhang of the decorative
    // boulders. This swept-position clamp also catches sprint/jump movement
    // that can cross a mesh proxy between collision frames.
    const margin = this.PLAYER_RADIUS + 5.0;
    let x = this.mesh.position.x;
    let z = this.mesh.position.z;
    const isInside = (px: number, pz: number): boolean => {
      let inside = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, zi] = polygon[i]!;
        const [xj, zj] = polygon[j]!;
        if (((zi > pz) !== (zj > pz)) && px < (xj - xi) * (pz - zi) / ((zj - zi) || 1e-9) + xi) inside = !inside;
      }
      return inside;
    };
    let correctionX = 0;
    let correctionZ = 0;

    // Four passes resolve acute corners of the concave western map wing too.
    for (let pass = 0; pass < 4; pass++) {
      let bestDistanceSq = Infinity;
      let bestX = x;
      let bestZ = z;
      let bestInwardX = 0;
      let bestInwardZ = 0;
      for (let i = 0; i < polygon.length; i++) {
        const [ax, az] = polygon[i]!;
        const [bx, bz] = polygon[(i + 1) % polygon.length]!;
        const dx = bx - ax;
        const dz = bz - az;
        const lengthSq = dx * dx + dz * dz;
        if (lengthSq < 1e-8) continue;
        const t = THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / lengthSq, 0, 1);
        const qx = ax + dx * t;
        const qz = az + dz * t;
        const distanceSq = (x - qx) ** 2 + (z - qz) ** 2;
        if (distanceSq >= bestDistanceSq) continue;
        const length = Math.sqrt(lengthSq);
        bestDistanceSq = distanceSq;
        bestX = qx;
        bestZ = qz;
        bestInwardX = (-dz / length) * inwardSign;
        bestInwardZ = (dx / length) * inwardSign;
      }
      if (!Number.isFinite(bestDistanceSq)) return;
      if (isInside(x, z) && bestDistanceSq >= margin * margin) break;
      const oldX = x;
      const oldZ = z;
      x = bestX + bestInwardX * margin;
      z = bestZ + bestInwardZ * margin;
      correctionX += x - oldX;
      correctionZ += z - oldZ;
    }

    if (!isInside(x, z)) {
      // Safe fallback for a position restored beyond a concave boundary.
      x = 0;
      z = -40;
      correctionX = x - this.mesh.position.x;
      correctionZ = z - this.mesh.position.z;
    }
    this.mesh.position.x = x;
    this.mesh.position.z = z;

    if (correctionX || correctionZ) {
      const correctionLength = Math.hypot(correctionX, correctionZ) || 1;
      const inwardX = correctionX / correctionLength;
      const inwardZ = correctionZ / correctionLength;
      const outwardVelocity = this.velocity.x * inwardX + this.velocity.z * inwardZ;
      if (outwardVelocity < 0) {
        this.velocity.x -= inwardX * outwardVelocity;
        this.velocity.z -= inwardZ * outwardVelocity;
      }
    }
  }

  public forceIdle(): void {
    this.animationController.forceIdle();
    this.velocity.set(0, 0, 0);
  }

  private wallRaycaster = new THREE.Raycaster();
  private readonly PLAYER_RADIUS = 0.4;
  private static readonly TEMP_GROUND_ORIGIN = new THREE.Vector3();
  // Start well above the root and cast through a generous recovery window.
  // A short foot ray could start underneath the thin temple paving after a
  // missed frame, then fall back to the lower terrain forever (visible as
  // Wukong sinking through paths and landings).
  private static readonly RAY_OFFSET = new THREE.Vector3(0, 2.2, 0);
  private static readonly DOWN_DIR = new THREE.Vector3(0, -1, 0);
  private static readonly TEMP_NORM = new THREE.Vector3();

  public update(delta: number, input: InputManager, cameraController: CameraController, animationDelta = delta): void {
    this.updateSnakeAlert(delta);
    if (this.isDying) {
      cameraController.setSprintIntensity(0, false);
      this.isControlsLocked = true;
      this.isMovementLocked = true;
      this.velocity.set(0, 0, 0);
      this.animationController.update(animationDelta);
      return;
    }
    if (this.isGameOverLocked) {
      // The game-over modal can outlast the death one-shot. Keep both input
      // and residual horizontal momentum frozen until Continue/Abandon.
      this.isControlsLocked = true;
      this.isMovementLocked = true;
      this.velocity.set(0, 0, 0);
      cameraController.setSprintIntensity(0, false);
      this.animationController.update(animationDelta);
      return;
    }
    const wasGroundedAtFrameStart = this.isGrounded;
    this.jumpBufferRemaining = Math.max(0, this.jumpBufferRemaining - delta);
    this.coyoteTimeRemaining = wasGroundedAtFrameStart
      ? COYOTE_TIME_SECONDS
      : Math.max(0, this.coyoteTimeRemaining - delta);
    // ── Fail-Safe Control Recovery ──────────────────────────────────────────
    // If controls are locked but NO cinematic or pickup sequence is active, force-unlock!
    const level = (window as any).gameInstance?.level01;
    const isGameOver = (window as any).gameInstance?.isGameOver?.() === true;
    const isExitSequence = (window as any).gameInstance?.isExitPromptActive?.() === true;
    const isCinematic = level?.isCinematicPlaying;
    const isOneShot = (this.animationController as any)?.isPlayingOneShot;

    if (this.isControlsLocked && !this.isGameOverLocked && !isCinematic && !isOneShot && !isGameOver && !isExitSequence) {
      console.warn('[PlayerController] 🔓 Safety Recovery: Clearing stuck control lock flag for gameplay!');
      this.isControlsLocked = false;
      this.isMovementLocked = false;
      this.isAttacking = false;
    }

    this.dodgeCooldown = Math.max(0, this.dodgeCooldown - delta);
    if (this.dodgeInvulnerability > 0) {
      this.dodgeInvulnerability = Math.max(0, this.dodgeInvulnerability - delta);
      if (this.dodgeInvulnerability === 0) this.isInvulnerable = false;
    }
    const nearbyBossWindup = !this.isControlsLocked && !this.isMovementLocked && !this.isAttacking &&
      (level?.enemies as Array<{ isAttackWindup?: boolean; getPosition?: () => THREE.Vector3 }> | undefined)?.some(enemy =>
        enemy.isAttackWindup && enemy.getPosition && enemy.getPosition().distanceToSquared(this.mesh.position) < 36
      ) === true;
    (window as any).gameInstance?.hud?.showDodgeWarning?.(nearbyBossWindup);
    // Backward dodge is shared by S/Down and the existing touch stick. The
    // analog stick does not set moveBackward, so checking only the keyboard
    // flag made the promised dodge impossible on phones.
    const pressingBack = input.moveBackward || (input.touchAnalogZ < -0.55 && Math.abs(input.touchAnalogX) < 0.5);
    if (nearbyBossWindup && pressingBack && this.dodgeCooldown <= 0) {
      this.dodgeCooldown = 1.15;
      this.dodgeInvulnerability = 0.48;
      this.isInvulnerable = true;
      this.dodgeDirection.set(0, 0, -1).applyQuaternion(this.mesh.quaternion).setY(0).normalize();
      this.velocity.x = this.dodgeDirection.x * 7.2;
      this.velocity.z = this.dodgeDirection.z * 7.2;
      this.animationController.playBackwardDodge(() => {
        if (!this.isControlsLocked && !this.isAttacking) this.animationController.playState(this.isGrounded ? 'Idle' : 'Fall', 0.14);
      });
    }

    // ── Enforce Strict Staff Weapon Visibility and WOOD/NOWOOD Animation Sync ──
    if (this.isArmed()) {
      if (!this.animationController.isArmed) {
        this.animationController.setArmed(true);
      }
      // Once a real swing starts, the staff belongs in Wukong's hand even if
      // movement input is active. Hiding it during locomotion made moving
      // attacks play empty-handed while the weapon appeared on his back.
      // The animation controller is authoritative for the swing window. The
      // attack flag can be cleared early by movement/mobile input recovery;
      // coupling the socket to it made the staff snap back to Wukong's back
      // while the staff-hit animation was still playing.
      const staffActionOwnsHand = this.animationController.isStaffSwingPlaying();
      if (this.staffHandActive && staffActionOwnsHand) {
        if (this.staffBackMesh && this.staffBackMesh.visible) this.staffBackMesh.visible = false;
        if (this.staffHandMesh && !this.staffHandMesh.visible) this.staffHandMesh.visible = true;
      } else {
        if (this.staffHandMesh && this.staffHandMesh.visible) this.staffHandMesh.visible = false;
        if (!staffActionOwnsHand) this.staffHandActive = false;
        // An equipped staff remains visible on Wukong's back at every camera
        // distance. Hiding it based on camera distance made it disappear in
        // overview shots and on some desktop/mobile camera framings.
        const backStaffShouldShow = !staffActionOwnsHand;
        if (this.staffBackMesh && this.staffBackMesh.visible !== backStaffShouldShow) {
          this.staffBackMesh.visible = backStaffShouldShow;
        }
      }
    } else {
      if (this.animationController.isArmed) {
        this.animationController.setArmed(false);
      }
      if (this.staffBackMesh && this.staffBackMesh.visible) this.staffBackMesh.visible = false;
      if (this.staffHandMesh && this.staffHandMesh.visible) this.staffHandMesh.visible = false;
    }

    // A control lock must suppress player input, not suspend airborne physics.
    // Returning here while airborne skipped the ground resolver and gravity
    // integration altogether, leaving Wukong frozen in the air until the lock
    // ended (which looked like zero gravity during jump/pickup transitions).
    if (this.isControlsLocked && this.isGrounded) {
      cameraController.setSprintIntensity(0, false);
      this.animationController.update(animationDelta);
      return;
    }

    const isPlayerChild = (obj: THREE.Object3D): boolean => {
      let curr: THREE.Object3D | null = obj;
      while (curr) {
        if (curr === this.mesh) return true;
        curr = curr.parent;
      }
      return false;
    };
    const isCollisionDisabled = (obj: THREE.Object3D): boolean => {
      let current: THREE.Object3D | null = obj;
      while (current) {
        if (current.userData.collisionDisabled === true) return true;
        current = current.parent;
      }
      return false;
    };

    // 1. Ground Check (Surface normal validation + Self-mesh exclusion)
    PlayerController.TEMP_GROUND_ORIGIN.copy(this.mesh.position).add(PlayerController.RAY_OFFSET);
    this.groundRaycaster.set(PlayerController.TEMP_GROUND_ORIGIN, PlayerController.DOWN_DIR);
    this.groundRaycaster.far = 4.8;
    const rawGroundHits = this.intersectColliderMeshes(this.groundRaycaster);
    const isInCrypt = level?.isPlayerInsideCuriosityCrypt?.() === true;

    let validGroundHit: THREE.Intersection | null = null;
    for (const hit of rawGroundHits) {
      if (isPlayerChild(hit.object) || isCollisionDisabled(hit.object)) continue;
      if (!hit.face) continue;
      PlayerController.TEMP_NORM.copy(hit.face.normal).transformDirection(hit.object.matrixWorld);
      const isAuthoredRecoverySurface = hit.object.userData.walkableSupport === true;
      // Accept walkable floors, including a nearby surface above the terrain.
      // The lower bound also recovers from a shallow fall-through instead of
      // letting the player keep descending below a valid path/floor collider.
      // Explicit temple/stair supports get a larger upward recovery window:
      // if a landing frame was missed at the doorway, Wukong can settle onto
      // the deck instead of remaining embedded below it. The snap itself still
      // only happens while descending, never during an upward jump.
      const isCryptWalkableSupport = isInCrypt && hit.object.userData.cryptWalkableSupport === true;
      const maxSupportAboveRoot = isAuthoredRecoverySurface ? 2.25 : 0.45;
      if (isInCrypt && !isCryptWalkableSupport && !isAuthoredRecoverySurface) continue;
      if (PlayerController.TEMP_NORM.y >= 0.40 && hit.point.y <= this.mesh.position.y + maxSupportAboveRoot && hit.point.y >= this.mesh.position.y - 2.4) {
        validGroundHit = hit;
        break;
      }
    }

    const prevVelY = this.velocity.y;
    const terrainY = level?.getTerrainHeight ? level.getTerrainHeight(this.mesh.position.x, this.mesh.position.z) : 0.0;
    
    // Exact floor level: static collider if walked on, otherwise natural terrain
    // Outdoor floors cannot resolve below the sampled terrain surface: during
    // fast diagonal movement a nearby decorative/platform collider could
    // otherwise win the ray and pull Wukong underneath a hillside. The lower
    // crypt keeps its explicit collision floor without snapping back outdoors.
    // Use the same sampled ground and walkable surface regardless of the
    // character's current height. Previously a fall below -1.5 m switched to
    // collider-only resolution, which could leave Wukong embedded underground.
    const cryptFloorY = level?.getCuriosityCryptFloorY?.();
    const cryptAltarSupportY = isInCrypt && validGroundHit?.object.userData.cryptWalkableSupport === true
      ? validGroundHit.point.y
      : null;
    const floorY = isInCrypt
      // The cave's enclosing roof/terrain colliders can produce a misleading
      // ray hit at the surface. Its authored chamber floor is authoritative;
      // use it before any ray result so underground entry cannot snap outdoors.
      ? (cryptAltarSupportY !== null && cryptAltarSupportY >= (cryptFloorY ?? -Infinity) - 0.05 &&
         cryptAltarSupportY <= (cryptFloorY ?? Infinity) + 0.45
        ? cryptAltarSupportY
        : (cryptFloorY ?? terrainY))
      : Math.max(terrainY, validGroundHit?.point.y ?? -Infinity);

    if (this.mesh.position.y <= floorY + 0.45 && this.velocity.y <= 0) {
      this.isGrounded = true;
      this.velocity.y = 0;
      this.mesh.position.y = floorY; // feet snap cleanly to floor
      this.airApexY = floorY;

      const dangerousFall = prevVelY < -12.0;

      this.jumpCount = 0;
      this.coyoteTimeRemaining = COYOTE_TIME_SECONDS;

      if (dangerousFall) {
        this.triggerHardLanding();
      }
    } else if (!isInCrypt && this.mesh.position.y < floorY - 0.45) {
      // Recovery for a missed collision frame / steep terrain seam. Clamp the
      // root to the actual terrain immediately rather than letting gravity
      // carry the character through the surface for seconds.
      this.mesh.position.y = floorY;
      this.velocity.y = 0;
      this.isGrounded = true;
      this.jumpCount = 0;
      this.coyoteTimeRemaining = COYOTE_TIME_SECONDS;
      this.airApexY = floorY;
    } else {
      this.isGrounded = false;
      if (wasGroundedAtFrameStart) this.airApexY = this.mesh.position.y;
      else this.airApexY = Math.max(this.airApexY, this.mesh.position.y);
      // Gravity continues while gameplay input is locked. Scripted sequences
      // can freeze horizontal control, but must not suspend a jump or fall.
      const descendingAfterDoubleJump = this.jumpCount >= 2 && this.velocity.y < 0;
      this.velocity.y += (descendingAfterDoubleJump ? DOUBLE_JUMP_DESCENT_GRAVITY : this.gravity) * delta;
    }

    // Keep the second-jump somersault looping through the full airtime, then
    // release it on the exact frame ground support is reacquired.
    if (this.isGrounded) {
      this.animationController.finishDoubleJump();
      this.setStaffBackFollowTorso(false);
    }

    // Buffer a fresh jump edge so a press just before landing is honored, and
    // retain a short coyote window when walking off a ledge.
    if (!input.onJumpPress) {
      input.onJumpPress = () => {
        if (this.isControlsLocked || this.isMovementLocked) return;
        this.jumpBufferRemaining = JUMP_BUFFER_SECONDS;
      };
    }

    if (this.jumpBufferRemaining > 0 && !this.isControlsLocked && !this.isMovementLocked) {
      const audioManager = (window as any).gameInstance?.audioManager;
      if (this.jumpCount === 0 && (this.isGrounded || this.coyoteTimeRemaining > 0)) {
          this.velocity.y = this.jumpForce;
          this.isGrounded = false;
          this.airApexY = this.mesh.position.y;
          this.jumpCount = 1;
          this.coyoteTimeRemaining = 0;
          this.jumpBufferRemaining = 0;
          this.animationController.playState('Jump');
          if (audioManager) audioManager.playJumpGrunt();
      } else if (!this.isGrounded && this.jumpCount === 1) {
          this.velocity.y = this.jumpForce * 0.95;
          this.airApexY = this.mesh.position.y;
          this.jumpCount = 2;
          this.jumpBufferRemaining = 0;
          // The authored somersault loops until the landing resolver above
          // reacquires the floor, so the roll remains visible throughout flight.
          this.setStaffBackFollowTorso(true);
          this.animationController.playDoubleJump();
          if (audioManager) audioManager.playJumpGrunt();
      }
    }

    // 2. Movement Direction relative to Camera
    const forward = cameraController.getForwardVector();
    const right = cameraController.getRightVector();

    let moveX = 0;
    let moveZ = 0;

    if (!this.isMovementLocked && !this.isControlsLocked) {
      const touchMag = Math.hypot(input.touchAnalogX, input.touchAnalogZ);
      if (touchMag > 0.05) {
        moveX = input.touchAnalogX;
        moveZ = input.touchAnalogZ;
      } else {
        if (input.moveForward) moveZ += 1;
        if (input.moveBackward) moveZ -= 1;
        if (input.moveLeft) moveX -= 1;
        if (input.moveRight) moveX += 1;
      }
    }

    const moveDir = new THREE.Vector3()
      .addScaledVector(forward, moveZ)
      .addScaledVector(right, moveX)
      .normalize();

    const isMoving = moveDir.lengthSq() > 0.01;
    const touchMag = Math.hypot(input.touchAnalogX, input.touchAnalogZ);
    const wantsSprint = input.isRunning || touchMag > 0.45;
    const gamePaused = (window as any).gameInstance?.isPaused === true;
    const canSprintThisFrame = wantsSprint && isMoving && this.isGrounded && !this.isMovementLocked && !gamePaused && !this.sprintExhausted && this.stamina > 0;
    const wasSprinting = this.sprintingThisFrame;
    this.sprintingThisFrame = canSprintThisFrame;
    if (canSprintThisFrame) {
      this.stamina = Math.max(0, this.stamina - PlayerController.SPRINT_STAMINA_DRAIN_PER_SECOND * delta);
      this.sprintRegenDelay = PlayerController.SPRINT_REGEN_DELAY;
      if (this.stamina <= 0) this.sprintExhausted = true;
    } else if (!gamePaused) {
      if (wasSprinting) this.sprintRegenDelay = PlayerController.SPRINT_REGEN_DELAY;
      this.sprintRegenDelay = Math.max(0, this.sprintRegenDelay - delta);
      if (this.sprintRegenDelay <= 0) {
        this.stamina = Math.min(PlayerController.SPRINT_STAMINA_MAX, this.stamina + PlayerController.SPRINT_STAMINA_REGEN_PER_SECOND * delta);
        if (this.sprintExhausted && this.stamina >= PlayerController.SPRINT_RECOVERY_THRESHOLD) this.sprintExhausted = false;
      }
    }
    // The HUD is foreground-only while Shift is actively sprinting; it keeps
    // receiving the recovering value so the curved gauge fills as it fades out.
    this.onStaminaChange?.(this.stamina, PlayerController.SPRINT_STAMINA_MAX, this.sprintingThisFrame);
    const isSprinting = this.sprintingThisFrame;
    const currentSpeed = isSprinting ? this.runSpeed : this.moveSpeed;

    if (isMoving) {
      const accel = HORIZONTAL_ACCELERATION * delta;
      this.approachHorizontalVelocity(moveDir.x * currentSpeed, moveDir.z * currentSpeed, accel);

      // Smooth Rotation to facing direction
      const targetRotation = Math.atan2(moveDir.x, moveDir.z);
      const currentRot = this.mesh.rotation.y;
      let diff = targetRotation - currentRot;
      while (diff < -Math.PI) diff += Math.PI * 2;
      while (diff > Math.PI) diff -= Math.PI * 2;
      this.mesh.rotation.y += diff * Math.min(1.0, delta * 15.0);
    } else {
      if (this.isGrounded) {
        this.approachHorizontalVelocity(0, 0, HORIZONTAL_BRAKING * delta);
        if (Math.hypot(this.velocity.x, this.velocity.z) < 0.12) {
          this.velocity.x = 0;
          this.velocity.z = 0;
        }
      }
      else {
        this.velocity.x *= 0.85;
        this.velocity.z *= 0.85;
      }
    }
    cameraController.setSprintIntensity(this.getSprintCameraIntensity(), true);

    // 4. Wall Collision — Raycast in movement direction before applying position
    const horizontalVel = new THREE.Vector3(this.velocity.x, 0, this.velocity.z);
    const horizontalSpeed = horizontalVel.length();
    let stepUpTargetY: number | null = null;

    if (horizontalSpeed > 0.1 && (this.colliders.length > 0 || this.mountainSurfaceColliders.length > 0)) {
      const moveAmount = horizontalSpeed * delta;
      const moveNorm = horizontalVel.clone().normalize();

      // Cast ray from upper body height (0.85m) so step risers (0.35m) don't block movement as walls
      const rayOrigin = this.mesh.position.clone().add(new THREE.Vector3(0, 0.85, 0));
      this.wallRaycaster.set(rayOrigin, moveNorm);
      this.wallRaycaster.far = this.PLAYER_RADIUS + moveAmount;

      // The scenery is drawn as InstancedMeshes, but a single giant instance
      // bounds box cannot describe its actual outer faces. Broad-phase only
      // the nearby chunks, then raycast their original GLB triangles.
      const rayEndX = rayOrigin.x + moveNorm.x * this.wallRaycaster.far;
      const rayEndZ = rayOrigin.z + moveNorm.z * this.wallRaycaster.far;
      const sweepMinX = Math.min(rayOrigin.x, rayEndX) - this.PLAYER_RADIUS;
      const sweepMaxX = Math.max(rayOrigin.x, rayEndX) + this.PLAYER_RADIUS;
      const sweepMinY = this.mesh.position.y + 0.08;
      const sweepMaxY = this.mesh.position.y + 1.45;
      const sweepMinZ = Math.min(rayOrigin.z, rayEndZ) - this.PLAYER_RADIUS;
      const sweepMaxZ = Math.max(rayOrigin.z, rayEndZ) + this.PLAYER_RADIUS;
      const mountainCandidates = this.mountainRaycastCandidates;
      mountainCandidates.length = 0;
      for (const entry of this.mountainSurfaceColliders) {
        const box = entry.bounds;
        if (box.max.x < sweepMinX || box.min.x > sweepMaxX ||
            box.max.y < sweepMinY || box.min.y > sweepMaxY ||
            box.max.z < sweepMinZ || box.min.z > sweepMaxZ) continue;
        mountainCandidates.push(entry.mesh);
      }

      // The collider list is flattened and spatially filtered when it is
      // installed. Reuse that broad phase here instead of recursively walking
      // every level collider on every movement frame.
      const rawWallHits = this.colliderMeshes.length > 0
        ? this.intersectColliderMeshes(this.wallRaycaster)
        : [];
      let wallHit = rawWallHits.find((hit) => !isPlayerChild(hit.object) && !isCollisionDisabled(hit.object));
      if (mountainCandidates.length > 0) {
        // Sweep the character's occupied width and height against the real
        // rock triangles. A single chest-height center ray can miss sloped
        // surfaces or let Wukong clip through an overhang at shoulder height.
        this.mountainRaySide.set(-moveNorm.z, 0, moveNorm.x).multiplyScalar(this.PLAYER_RADIUS * 0.72);
        let nearestMountainHit: THREE.Intersection | null = null;
        for (const [heightOffset, sideSign] of [[-0.48, 0], [0, 0], [0.48, 0], [0, -1], [0, 1]] as const) {
          this.mountainRayOrigin.copy(rayOrigin);
          this.mountainRayOrigin.y += heightOffset;
          if (sideSign !== 0) this.mountainRayOrigin.addScaledVector(this.mountainRaySide, sideSign);
          this.wallRaycaster.set(this.mountainRayOrigin, moveNorm);
          const hits = this.wallRaycaster.intersectObjects(mountainCandidates, false);
          const hit = hits.find((candidate) => !isPlayerChild(candidate.object));
          if (hit && (!nearestMountainHit || hit.distance < nearestMountainHit.distance)) nearestMountainHit = hit;
        }
        if (nearestMountainHit && (!wallHit || nearestMountainHit.distance < wallHit.distance)) wallHit = nearestMountainHit;
      }

      if (wallHit && wallHit.distance < this.PLAYER_RADIUS + moveAmount) {
        const hitObject = wallHit.object;
        const objName = (hitObject.name || '').toLowerCase();
        const isMountainSurface = hitObject.userData.horizonMountainSurface === true;
        // Guard rails may include "stair" in their node name, but must remain
        // solid walls. Only the tread/ramp surfaces should bypass wall blocking.
        const isStairGuard = objName.includes('guard') || objName.includes('handrail');
        const isStairStep = !isStairGuard && (objName.includes('step') || objName.includes('stair') || objName.includes('ramp'));
        let canClimbActualStep = false;
        const wallNormal = wallHit.face?.normal?.clone() || new THREE.Vector3(0, 0, 1);
        if ((hitObject as THREE.InstancedMesh).isInstancedMesh && wallHit.instanceId !== undefined) {
          const instancedHit = hitObject as THREE.InstancedMesh;
          instancedHit.getMatrixAt(wallHit.instanceId, this.mountainInstanceMatrix);
          this.mountainWorldMatrix.multiplyMatrices(instancedHit.matrixWorld, this.mountainInstanceMatrix);
          this.mountainNormalMatrix.getNormalMatrix(this.mountainWorldMatrix);
          wallNormal.applyNormalMatrix(this.mountainNormalMatrix);
        } else {
          wallNormal.transformDirection(hitObject.matrixWorld);
        }
        if (isMountainSurface) {
          // Mountain faces are solid regardless of slope; they must not act as
          // climbable ramps. Leave the fallback perimeter behind the ridge.
          this.velocity.x = 0;
          this.velocity.z = 0;
          stepUpTargetY = null;
          canClimbActualStep = false;
        }
        if (!isMountainSurface && !isStairStep && this.isGrounded && Math.abs(wallNormal.y) < 0.35) {
          // Imported temple risers don't necessarily have useful names. Probe
          // the walkable top just ahead; climb only if it is genuinely within
          // the same 45 cm step limit used by the grounding solver.
          const ahead = this.mesh.position.clone().addScaledVector(moveNorm, this.PLAYER_RADIUS + moveAmount + 0.08);
          ahead.y += 0.62;
          this.groundRaycaster.set(ahead, PlayerController.DOWN_DIR);
          this.groundRaycaster.far = 1.12;
          const support = this.intersectColliderMeshes(this.groundRaycaster)
            .find((hit) => {
              if (isPlayerChild(hit.object) || isCollisionDisabled(hit.object) || !hit.face) return false;
              const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
              return normal.y >= 0.4 && hit.point.y > this.mesh.position.y + 0.025 && hit.point.y <= this.mesh.position.y + 0.45;
            });
          if (support) {
            stepUpTargetY = support.point.y;
            canClimbActualStep = true;
          }
        }

        // Ignore named steps and unnamed risers only when a walkable top was found.
        if (isMountainSurface) {
          // Already stopped above; do not project against the triangle's
          // vertical component or the character can be pushed into the mesh.
        } else if (!isStairStep && !canClimbActualStep) {
          // Only treat as a wall if it is a steep vertical surface (abs(normal.y) < 0.35)
          if (Math.abs(wallNormal.y) < 0.35) {
            wallNormal.y = 0;
            wallNormal.normalize();
            // Double-sided structural colliders can be hit from either side.
            // Orient the response normal against movement so the inward and
            // outward approaches are both stopped instead of only one face.
            if (wallNormal.dot(moveNorm) > 0) wallNormal.negate();

            // Remove the component of velocity going into the wall
            const dot = this.velocity.x * wallNormal.x + this.velocity.z * wallNormal.z;
            if (dot < 0) {
              this.velocity.x -= dot * wallNormal.x;
              this.velocity.z -= dot * wallNormal.z;
            }
          }
        }
      }

    }

    // Sweep the player's horizontal footprint against static temple/guardian
    // blockers. A ray can miss when a frame starts inside a proxy, and a
    // destination-only overlap test can tunnel through a thin wall on a long
    // frame. Axis-separated sweeps also preserve sliding along the wall.
    if (horizontalSpeed > 0.001 && this.solidBlockerBounds.length > 0) {
      const currentX = this.mesh.position.x;
      const currentZ = this.mesh.position.z;
      const desiredX = currentX + this.velocity.x * delta;
      const desiredZ = currentZ + this.velocity.z * delta;
      const bodyBottom = this.mesh.position.y + 0.08;
      const bodyTop = this.mesh.position.y + 1.45;
      const axisIsBlocked = (axis: 'x' | 'z', startX: number, startZ: number, endX: number, endZ: number): boolean => {
        for (const entry of this.solidBlockerBounds) {
          const box = entry.bounds;
          if (bodyTop <= box.min.y || bodyBottom >= box.max.y) continue;
          const minX = box.min.x - this.PLAYER_RADIUS;
          const maxX = box.max.x + this.PLAYER_RADIUS;
          const minZ = box.min.z - this.PLAYER_RADIUS;
          const maxZ = box.max.z + this.PLAYER_RADIUS;
          const startInside = startX >= minX && startX <= maxX && startZ >= minZ && startZ <= maxZ;
          if (startInside) {
            // If a saved position or earlier frame already put Wukong inside
            // a wall, permit recovery only through the nearest face. Without
            // this guard an endpoint outside the box could tunnel completely
            // through it while starting from an overlap.
            const faceXMin = startX - minX;
            const faceXMax = maxX - startX;
            const faceZMin = startZ - minZ;
            const faceZMax = maxZ - startZ;
            let nearestDistance = faceXMin;
            let nearestAxis: 'x' | 'z' = 'x';
            let nearestEdge = minX;
            let nearestDirection = -1;
            if (faceXMax < nearestDistance) { nearestDistance = faceXMax; nearestEdge = maxX; nearestDirection = 1; }
            if (faceZMin < nearestDistance) { nearestDistance = faceZMin; nearestAxis = 'z'; nearestEdge = minZ; nearestDirection = -1; }
            if (faceZMax < nearestDistance) { nearestAxis = 'z'; nearestEdge = maxZ; nearestDirection = 1; }
            if (nearestAxis !== axis) return true;
            const startAxis = axis === 'x' ? startX : startZ;
            const endAxis = axis === 'x' ? endX : endZ;
            const otherAxis = axis === 'x' ? endZ : endX;
            const otherMin = axis === 'x' ? minZ : minX;
            const otherMax = axis === 'x' ? maxZ : maxX;
            if (nearestDirection < 0) {
              if (endAxis >= startAxis || endAxis < nearestEdge || otherAxis < otherMin || otherAxis > otherMax) return true;
              continue;
            }
            if (endAxis <= startAxis || endAxis > nearestEdge || otherAxis < otherMin || otherAxis > otherMax) return true;
            continue;
          }

          // Because this is an axis-only sweep, the orthogonal coordinate is
          // constant. Test directional entry across either expanded face so
          // touching a wall while moving away does not trap the player.
          if (axis === 'x') {
            const overlapsWall = startZ >= minZ && startZ <= maxZ;
            const entersWall = (startX <= minX && endX > minX) || (startX >= maxX && endX < maxX);
            if (overlapsWall && entersWall) return true;
          } else {
            const overlapsWall = startX >= minX && startX <= maxX;
            const entersWall = (startZ <= minZ && endZ > minZ) || (startZ >= maxZ && endZ < maxZ);
            if (overlapsWall && entersWall) return true;
          }
        }
        return false;
      };

      let resolvedX = currentX;
      if (Math.abs(desiredX - currentX) > 1e-6 && !axisIsBlocked('x', currentX, currentZ, desiredX, currentZ)) {
        resolvedX = desiredX;
      } else if (Math.abs(desiredX - currentX) > 1e-6) {
        this.velocity.x = 0;
      }

      let resolvedZ = currentZ;
      if (Math.abs(desiredZ - currentZ) > 1e-6 && !axisIsBlocked('z', resolvedX, currentZ, resolvedX, desiredZ)) {
        resolvedZ = desiredZ;
      } else if (Math.abs(desiredZ - currentZ) > 1e-6) {
        this.velocity.z = 0;
      }

      this.velocity.x = (resolvedX - currentX) / Math.max(delta, 0.0001);
      this.velocity.z = (resolvedZ - currentZ) / Math.max(delta, 0.0001);
    }

    // Apply final position
    this.mesh.position.x += this.velocity.x * delta;
    if (stepUpTargetY !== null && this.isGrounded) {
      this.mesh.position.y = stepUpTargetY;
      this.velocity.y = 0;
    } else {
      this.mesh.position.y += this.velocity.y * delta;
    }
    this.mesh.position.z += this.velocity.z * delta;
    this.constrainToWorldBoundary();

    // Re-sample support at the *new* X/Z after horizontal movement. Using only
    // the pre-move height let Wukong trail behind terrain on slopes and sink at
    // seams, especially where the approach meets the temple apron.
    if (this.isGrounded && this.velocity.y === 0) {
      const levelAfterMove = (window as any).gameInstance?.level01;
      const isInsideCrypt = levelAfterMove?.isPlayerInsideCuriosityCrypt?.() === true;
      // Keep the post-movement support sample on the same authored floor as
      // the initial ground resolver. Sampling outdoor terrain here used to
      // overwrite the crypt landing with y=0 every grounded frame, visibly
      // placing Wukong back above the central temple.
      let supportY = isInsideCrypt
        ? (levelAfterMove?.getCuriosityCryptFloorY?.() ?? this.mesh.position.y)
        : (levelAfterMove?.getTerrainHeight
          ? levelAfterMove.getTerrainHeight(this.mesh.position.x, this.mesh.position.z)
          : 0);
      if (isInsideCrypt) {
        const cryptSupports = levelAfterMove?.getCuriosityCryptWalkableSurfaces?.() ?? [];
        if (cryptSupports.length > 0) {
          PlayerController.TEMP_GROUND_ORIGIN.copy(this.mesh.position).add(PlayerController.RAY_OFFSET);
          this.groundRaycaster.set(PlayerController.TEMP_GROUND_ORIGIN, PlayerController.DOWN_DIR);
          this.groundRaycaster.far = 4.8;
          const supportHits = this.groundRaycaster.intersectObjects(cryptSupports, false);
          for (const hit of supportHits) {
            if (!hit.face) continue;
            const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
            if (normal.y >= 0.4 && hit.point.y >= supportY - 0.05 && hit.point.y <= supportY + 0.45) {
              supportY = hit.point.y;
              break;
            }
          }
        }
      } else if (this.colliders.length > 0) {
        PlayerController.TEMP_GROUND_ORIGIN.copy(this.mesh.position).add(PlayerController.RAY_OFFSET);
        this.groundRaycaster.set(PlayerController.TEMP_GROUND_ORIGIN, PlayerController.DOWN_DIR);
        this.groundRaycaster.far = 4.8;
        const rawSnapHits = this.intersectColliderMeshes(this.groundRaycaster);
        for (const hit of rawSnapHits) {
          if (isPlayerChild(hit.object) || isCollisionDisabled(hit.object) || !hit.face) continue;
          const norm = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
          const isWalkableSupport = hit.object.userData.walkableSupport === true;
          const maxSupportAboveRoot = isWalkableSupport ? 2.25 : 0.55;
          if (norm.y >= 0.4 && hit.point.y <= this.mesh.position.y + maxSupportAboveRoot && hit.point.y >= this.mesh.position.y - 2.4) {
            supportY = Math.max(supportY, hit.point.y);
            break;
          }
        }
      }
      this.mesh.position.y = supportY;
    }

    // Trigger recorded footsteps from grounded locomotion, after movement and
    // floor snapping. The source material selects a random prepared sample.
    const canStep = isMoving && this.isGrounded && !this.isAttacking && !this.isMovementLocked;
    if (canStep) {
      this.footstepClock += Math.min(delta, 0.1);
      const stepPeriod = isSprinting ? 0.272 : 0.392;
      if (this.footstepClock >= stepPeriod) {
        this.footstepClock %= stepPeriod;
        const audioManager = (window as any).gameInstance?.audioManager;
        if (audioManager?.playFootstep) {
          const object = validGroundHit?.object;
          const surfaceParts: string[] = [];
          let surfaceObject: THREE.Object3D | null = object ?? null;
          while (surfaceObject) {
            if (surfaceObject.name) surfaceParts.push(surfaceObject.name.toLowerCase());
            const materials = (surfaceObject as THREE.Mesh).material;
            if (materials) {
              for (const material of Array.isArray(materials) ? materials : [materials]) {
                if (material.name) surfaceParts.push(material.name.toLowerCase());
              }
            }
            surfaceObject = surfaceObject.parent;
          }
          const surfaceId = surfaceParts.join(' ');
          const naturalSurface = /grass|terrain|ground|soil|earth|sand|dirt|lawn|field|meadow/.test(surfaceId);
          const hardSurface = /stone|path|pavement|brick|wood|timber|floor|temple|pavilion|stair|step|bridge|platform|basalt|marble|tile|causeway|crypt/.test(surfaceId);
          // Natural terrain has no collision mesh and therefore falls back to
          // grass; named structure/path colliders use the supplied walk set.
          audioManager.playFootstep(hardSurface && !naturalSurface ? 'walk' : 'grass', isSprinting);
        }
      }
    } else {
      this.footstepClock = 0;
    }

    // Resolve radial collisions at hip and shoulder heights ONLY when airborne.
    // When grounded, the forward-direction wall raycast above already handles true walls.
    // Running this pass while grounded causes the player to be pushed sideways against
    // the faces of individual stair steps, blocking forward movement up inclines.
    if (this.colliders.length > 0 && !this.isGrounded) {
      const checkHeights = [0.5, 1.0];
      const checkDirs = [
        new THREE.Vector3(1, 0, 0),
        new THREE.Vector3(-1, 0, 0),
        new THREE.Vector3(0, 0, 1),
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0.707, 0, 0.707),
        new THREE.Vector3(-0.707, 0, 0.707),
        new THREE.Vector3(0.707, 0, -0.707),
        new THREE.Vector3(-0.707, 0, -0.707)
      ];

      for (const height of checkHeights) {
        const rayOrigin = this.mesh.position.clone().add(new THREE.Vector3(0, height, 0));
        for (const dir of checkDirs) {
          this.wallRaycaster.set(rayOrigin, dir);
          this.wallRaycaster.far = this.PLAYER_RADIUS;
          const hits = this.intersectColliderMeshes(this.wallRaycaster);

          const hit = hits.find((candidate) => !isCollisionDisabled(candidate.object));
          if (hit && hit.distance < this.PLAYER_RADIUS) {
            const normal = hit.face?.normal?.clone() || dir.clone().negate();
            normal.transformDirection(hit.object.matrixWorld);

            // Only push away from steep vertical surfaces (abs(normal.y) < 0.35)
            if (Math.abs(normal.y) < 0.35) {
              if (normal.dot(dir) > 0) normal.negate();
              const overlap = this.PLAYER_RADIUS - hit.distance;
              normal.y = 0;
              const nLen = normal.length();
              if (nLen > 0.0001) {
                normal.divideScalar(nLen);
                this.mesh.position.addScaledVector(normal, overlap);
                const dot = this.velocity.x * normal.x + this.velocity.z * normal.z;
                if (dot < 0) {
                  this.velocity.x -= dot * normal.x;
                  this.velocity.z -= dot * normal.z;
                }
              }
            }
          }
        }
      }
    }

    // Align visual model to ground perfectly during Hard Landing squat pose
    const targetVisualY = (this.animationController.getCurrentState() === 'Wukong_NoWood_HardLanding') ? -0.18 : 0.0;
    const targetModelY = this.visualModelBasePosition.y + targetVisualY;
    this.visualModel.position.y = THREE.MathUtils.lerp(this.visualModel.position.y, targetModelY, delta * 12.0);
    this.damageFlinchRemaining = Math.max(0, this.damageFlinchRemaining - delta);
    const flinchProgress = 1 - this.damageFlinchRemaining / 0.28;
    this.visualModel.rotation.z = this.defaultVisualRotationZ + Math.sin(flinchProgress * Math.PI) * 0.09;

    // 5. Select Animation State — always use Run for any movement (Walk = Run at lower speed)
    // The supplied wukong_falling_air clip is for high falls. Normal jumps keep
    // their jump pose through the short descent instead of snapping into a
    // slow, hunched free-fall animation at the apex.
    const highFall = this.velocity.y < -8.0 && this.airApexY - this.mesh.position.y > 2.0;
    if (!this.isGrounded && !this.isAttacking && highFall) {
      this.animationController.playState('Fall', 0.12);
    } else if (this.isGrounded && !this.isAttacking) {
      const actualHorizontalSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      // Animate the short, controlled deceleration too. Selecting Idle from
      // input alone made the model stop running while momentum still moved it.
      if (isMoving || actualHorizontalSpeed > 0.2) {
        const movementSpeedRatio = actualHorizontalSpeed / Math.max(0.01, currentSpeed);
        this.animationController.playState(isSprinting ? 'Sprint' : 'Run', 0.12, movementSpeedRatio);
      } else {
        this.animationController.playState('Idle');
      }
    }

    // 6. Passive Mana Regeneration & Wand Effect Update
    if (this.mana < this.maxMana) {
      this.mana = Math.min(this.maxMana, this.mana + this.manaRegenRate * delta);
      this.onManaChange?.(this.mana, this.maxMana);
    }

    this.wandEffect.update(delta);
    this.attackAura.update(delta);
    this.animationController.update(animationDelta);

    // 7. Abyss Death (Fall off map)
    if (this.mesh.position.y < -10 && !this.isMovementLocked) {
      this.respawnFromAbyss();
    }
  }

  /** Let a new player command cancel only the temporary damage reaction. */
  public interruptHitReactionForCommand(input?: InputManager): void {
    if (this.isDying || this.isControlsLocked || this.isMovementLocked) return;

    let nextState: 'Idle' | 'Run' | 'Sprint' | 'Jump' | 'Fall' = 'Idle';
    if (!this.isGrounded) {
      const highFall = this.velocity.y < -8 && this.airApexY - this.mesh.position.y > 2;
      nextState = highFall ? 'Fall' : 'Jump';
    } else if (input) {
      const moving = input.moveForward || input.moveBackward || input.moveLeft || input.moveRight ||
        Math.hypot(input.touchAnalogX, input.touchAnalogZ) > 0.15;
      if (moving) {
        nextState = this.sprintingThisFrame ? 'Sprint' : 'Run';
      }
    } else if (Math.hypot(this.velocity.x, this.velocity.z) > 0.08) {
      nextState = 'Run';
    }

    this.animationController.interruptHitReaction(nextState);
  }

  public triggerAttackAura(): void {
    this.attackAura.trigger();
  }

  public setStaffCharge(level: number): void {
    this.attackAura.setChargeLevel(level);
  }

  public beginStaffCharge(): void {
    if (!this.hasStaff || !this.staffEquipped) return;
    this.isChargingStaff = true;
    // Charging is a wind-up, not the swing itself. Keep the equipped staff on
    // its back socket until Game starts the actual staff attack animation;
    // mounting it to the hand here made it appear in front during movement.
    // Explicitly restore the back socket too, so an interrupted prior swing
    // cannot leave the hand copy visible when the next charge begins.
    this.attachStaffToBack();
    this.attackAura.beginCharge();
  }

  public endStaffCharge(): void {
    this.isChargingStaff = false;
    // Charging is not a finished swing. Return the weapon to its back socket
    // immediately; Game switches it back to the hand only if a real attack
    // animation starts on this same input release. This prevents a released,
    // cancelled, or interrupted mobile touch from leaving the staff in front.
    this.attachStaffToBack();
  }

  public stopAttackAura(): void {
    this.attackAura.stop();
  }

  private isRespawning = false;
  private respawnFromAbyss(): void {
    if (this.isRespawning) return;
    this.isRespawning = true;
    this.isControlsLocked = this.isMovementLocked = true;
    this.velocity.set(0, 0, 0);
    const hud = (window as any).gameInstance?.hud;
    void (hud?.fadeScreenOut(140) ?? Promise.resolve()).then(() => {
      const checkpoint = this.onAbyssRespawn?.();
      if (checkpoint) this.mesh.position.copy(checkpoint);
      else this.mesh.position.set(0, 0.2, 10);
      this.velocity.set(0, 0, 0);
      this.health = Math.max(1, this.health - 20);
      this.onHealthChange?.(this.health, this.maxHealth);
      this.forceIdle();
      return hud?.fadeScreenIn(180) ?? Promise.resolve();
    }).finally(() => {
      this.isControlsLocked = this.isMovementLocked = false;
      this.isRespawning = false;
    });
  }

  public attachStaffToHand(): void {
    if (!this.hasStaff) return;
    this.staffHandActive = true;
    if (this.staffBackMesh) this.staffBackMesh.visible = false;
    if (this.staffHandMesh) {
      this.staffHandMesh.visible = true;
      this.attackAura.trigger();
    }
  }

  public attachStaffToBack(): void {
    this.staffHandActive = false;
    if (!this.hasStaff) return;
    // Aerial double-jump temporarily reparents the back socket to the torso
    // bone. Weapon pickup/equip can happen after an interrupted jump state;
    // always restore the authored back mount before showing the staff again.
    this.setStaffBackFollowTorso(false);
    this.attackAura.stop();
    if (this.staffHandMesh) this.staffHandMesh.visible = false;
    if (this.staffBackMesh) {
      this.staffBackMesh.visible = true;
      // Clean staff on back: NO permanent aura, NO glow, NO floating particles
      if (this.wandEffect && this.wandEffect.wandMesh) {
        this.wandEffect.wandMesh.visible = false;
      }
    }
  }

  public getSpellLaunchPosition(): THREE.Vector3 {
    // 1. Get exact world position of the wand's tip glow effect
    if (this.wandEffect && this.wandEffect.wandMesh.visible) {
      const tipPos = new THREE.Vector3();
      this.wandEffect.wandMesh.getWorldPosition(tipPos);
      return tipPos;
    }

    // 2. Check for attached procedural/fallback staff crystal tip

    // 2. Check for right hand bone of player.glb
    let rightHand: THREE.Object3D | null = null;
    this.mesh.traverse((child) => {
      const n = child.name.toLowerCase();
      if (n.includes('righthand') && !n.includes('thumb') && !n.includes('index') && !n.includes('middle') && !n.includes('ring') && !n.includes('pinky')) {
        rightHand = child;
      }
    });

    if (rightHand) {
      const handPos = new THREE.Vector3();
      (rightHand as THREE.Object3D).getWorldPosition(handPos);
      // Project slightly forward/upward from hand bone position
      const forwardDir = new THREE.Vector3(0, 0, 1).applyQuaternion(this.mesh.quaternion);
      return handPos.add(new THREE.Vector3(0, 0.3, 0)).addScaledVector(forwardDir, 0.5);
    }

    // 3. Fallback: use player head position and project forward
    const fallback = new THREE.Vector3().copy(this.mesh.position);
    fallback.y += 1.4;
    return fallback.addScaledVector(new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.mesh.rotation.y), 0.6);
  }

  private createDustImpactVFX(origin: THREE.Vector3): void {
    if (!this.mesh.parent) return;
    const scene = this.mesh.parent;
    const dustCount = 18;
    const dustMeshes: THREE.Mesh[] = [];
    const dustVels: THREE.Vector3[] = [];

    const geo = new THREE.SphereGeometry(0.12, 6, 6);
    for (let i = 0; i < dustCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xccccaa,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
      });
      const dust = new THREE.Mesh(geo, mat);
      dust.position.copy(origin).add(new THREE.Vector3(0, 0.05, 0));

      const angle = (i / dustCount) * Math.PI * 2;
      const speed = 2.0 + Math.random() * 2.5;
      const vel = new THREE.Vector3(
        Math.cos(angle) * speed,
        0.4 + Math.random() * 0.8,
        Math.sin(angle) * speed
      );

      scene.add(dust);
      dustMeshes.push(dust);
      dustVels.push(vel);
    }

    let age = 0;
    const duration = 0.55;
    const anim = () => {
      age += 0.016;
      const t = age / duration;
      dustMeshes.forEach((d, idx) => {
        d.position.addScaledVector(dustVels[idx], 0.016);
        dustVels[idx].y -= 4.0 * 0.016;
        d.scale.addScalar(0.016 * 3.0);
        (d.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.7 - t * 1.3);
      });

      if (age < duration) {
        requestAnimationFrame(anim);
      } else {
        dustMeshes.forEach(d => {
          scene.remove(d);
          d.geometry.dispose();
          (d.material as THREE.Material).dispose();
        });
      }
    };
    requestAnimationFrame(anim);
  }

  private triggerHardLanding(): void {
    if (this.isControlsLocked || this.isMovementLocked) return;

    this.isControlsLocked = true;
    this.isMovementLocked = true;
    this.velocity.set(0, 0, 0);

    const dmg = this.maxHealth * 0.15;
    this.takeDamage(dmg);

    const audioManager = (window as any).gameInstance?.audioManager;
    if (audioManager) {
      audioManager.playHardLandingImpact('stone');
      audioManager.playHardLandingGrunt();
    }

    this.createDustImpactVFX(this.mesh.position.clone());

    console.log('[PlayerController] Triggered dangerous fall: playing Wukong_NoWood_HardLanding with dust VFX...');
    this.animationController.playHardLanding(() => {
      this.isControlsLocked = false;
      this.isMovementLocked = false;
    });
  }
}
