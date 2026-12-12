import * as THREE from 'three';

export interface StaffBackRestPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

/** Capture the authored socket transform relative to Wukong's player root. */
export function captureStaffBackRestPose(socket: THREE.Object3D): StaffBackRestPose {
  return {
    position: socket.position.clone(),
    quaternion: socket.quaternion.clone(),
    scale: socket.scale.clone(),
  };
}

/**
 * Temporarily follow the torso during the double-jump roll. When the staff
 * returns to the player root, restore its authored local transform instead of
 * preserving the animated torso's world transform as a new resting pose.
 */
export function attachStaffBackSocket(
  socket: THREE.Object3D,
  parent: THREE.Object3D,
  restPose?: StaffBackRestPose | null,
): void {
  if (socket.parent !== parent) parent.attach(socket);
  if (!restPose) return;
  socket.position.copy(restPose.position);
  socket.quaternion.copy(restPose.quaternion);
  socket.scale.copy(restPose.scale);
  socket.updateMatrix();
}
