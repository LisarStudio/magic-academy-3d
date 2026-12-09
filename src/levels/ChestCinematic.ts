import * as THREE from 'three';
import type { PlayerController } from '../player/PlayerController';

export interface ChestCinematicDeps {
  scene: THREE.Scene;
  player: PlayerController;
  chestPosition: THREE.Vector3;
  hud: {
    fadeScreenOut: (ms: number) => Promise<void>;
    fadeScreenIn: (ms: number) => Promise<void>;
    setObjective: (text: string) => void;
  };
  onComplete: () => void;
}

/** Keeps the pickup in the live game render loop: it never covers the scene with a black fade. */
export class ChestCinematic {
  private running = false;
  private deps: ChestCinematicDeps;

  constructor(deps: ChestCinematicDeps) {
    this.deps = deps;
  }

  public async run(): Promise<void> {
    if (this.running || this.deps.player.hasStaff) return;
    this.running = true;
    const { player, hud, onComplete } = this.deps;
    // A chest can be opened straight after a hit/attack. The normal state
    // selector intentionally ignores commands while a one-shot is active, so
    // explicitly clear that action before locking Wukong for the pickup.
    player.isAttacking = false;
    player.animationController.forceIdle();
    player.isControlsLocked = true;
    player.isMovementLocked = true;
    player.velocity.set(0, 0, 0);

    try {
      // Commit the reward in this interaction frame. The old pickup sequence
      // spawned and animated a second 3D staff while the chest lid and full
      // level were rendering; on mobile that extra first-use work caused a
      // visible stall. The lid keeps its own non-blocking opening animation.
      this.faceChestInPlace();
      player.obtainWeapon('STAFF', false);
      player.releasePreparedStaffPickupProp();
      player.equipWeapon('STAFF');
      player.isAttacking = false;
      player.animationController.forceIdle();
      hud.setObjective('Explora el Reino y reúne 4 llaves para abrir el portal');
    } catch (error) {
      console.error('[ChestCinematic] Pickup failed; restoring a playable state:', error);
      player.releasePreparedStaffPickupProp();
      // The chest has already opened, so preserve the acquired item on recovery.
      if (!player.hasStaff) player.obtainWeapon('STAFF', false);
      player.equipWeapon('STAFF');
      player.isAttacking = false;
      player.animationController.forceIdle();
    } finally {
      player.animationController.forceIdle();
      player.isControlsLocked = false;
      player.isMovementLocked = false;
      player.velocity.set(0, 0, 0);
      this.running = false;
      onComplete();
    }
  }

  private faceChestInPlace(): void {
    const { player, chestPosition } = this.deps;
    const position = player.mesh.position;
    const radial = new THREE.Vector2(position.x - chestPosition.x, position.z - chestPosition.z);
    if (radial.lengthSq() < 0.0001) radial.set(0, 1);
    radial.normalize();
    player.mesh.rotation.y = Math.atan2(-radial.x, -radial.y);
  }

}
