export interface CryptSavePosition {
  x: number;
  y: number;
  z: number;
}

export interface CryptSaveRoomCenter {
  x: number;
  z: number;
}

/** Reject stale transition flags that would restore a surface position underground. */
export function isPositionInsideCryptSaveBounds(
  position: CryptSavePosition,
  center: CryptSaveRoomCenter,
  floorY: number,
): boolean {
  return Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z) &&
    Math.abs(position.x - center.x) <= 16.25 &&
    Math.abs(position.z - center.z) <= 15.25 &&
    position.y >= floorY - 1.5 && position.y <= floorY + 2.5;
}
