import assert from 'node:assert/strict';
import { createServer } from 'vite';
import * as THREE from 'three';

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
const originalRAF = globalThis.requestAnimationFrame;
const originalCancelRAF = globalThis.cancelAnimationFrame;
const originalPerformance = globalThis.performance;
const rafCallbacks = new Map();
const timers = new Map();
let nextTimer = 1;
let virtualNow = 0;
let rafEnabled = true;
globalThis.requestAnimationFrame = (callback) => {
  const id = nextTimer++;
  rafCallbacks.set(id, callback);
  return id;
};
globalThis.cancelAnimationFrame = (id) => rafCallbacks.delete(id);
globalThis.window = {
  setTimeout: (callback, delay = 0) => {
    const id = nextTimer++;
    timers.set(id, { callback, due: virtualNow + delay });
    return id;
  },
  clearTimeout: (id) => timers.delete(id),
};

try {
  const { ChestCinematic } = await vite.ssrLoadModule('/src/levels/ChestCinematic.ts');
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => virtualNow } });
  const scenarioNames = ['normal 60 Hz frames', 'requestAnimationFrame suspended'];
  for (let scenarioIndex = 0; scenarioIndex < scenarioNames.length; scenarioIndex++) {
    rafEnabled = scenarioIndex === 0;
    rafCallbacks.clear();
    timers.clear();
    const scene = new THREE.Scene();
    const playerMesh = new THREE.Group();
    playerMesh.position.set(2, 0, 3);
    const startingPosition = playerMesh.position.toArray();
    const staffHandMesh = new THREE.Group();
    playerMesh.add(staffHandMesh);
    scene.add(playerMesh);
    const pickupProp = new THREE.Group();
    pickupProp.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    let hasStaff = false;
    let equipped = false;
    let completed = 0;
    let movementUnlocks = 0;
    const player = {
      mesh: playerMesh,
      staffHandMesh,
      velocity: new THREE.Vector3(1, 0, 1),
      isControlsLocked: false,
      isMovementLocked: false,
      isAttacking: true,
      animationController: { forceIdle() {} },
      get hasStaff() { return hasStaff; },
      obtainWeapon(type) { assert.equal(type, 'STAFF'); hasStaff = true; },
      equipWeapon(type) { assert.equal(type, 'STAFF'); equipped = true; },
      takePreparedStaffPickupProp() { return pickupProp; },
      releasePreparedStaffPickupProp() { if (pickupProp.parent) pickupProp.parent.remove(pickupProp); },
    };
    const cinematic = new ChestCinematic({
      scene,
      player,
      chestPosition: new THREE.Vector3(0, 0, 0),
      hud: { fadeScreenOut: async () => {}, fadeScreenIn: async () => {}, setObjective() {} },
      onComplete() { completed++; movementUnlocks += Number(!player.isMovementLocked && !player.isControlsLocked); },
    });
    let settled = false;
    let failure;
    cinematic.run().then(() => { settled = true; }, (error) => { failure = error; settled = true; });
    let frames = 0;
    while (!settled && frames < 600) {
      virtualNow += 1000 / 60;
      for (const [id, timer] of [...timers]) {
        if (timer.due <= virtualNow) {
          timers.delete(id);
          timer.callback();
        }
      }
      if (rafEnabled) {
        const frameBatch = [...rafCallbacks.values()];
        rafCallbacks.clear();
        for (const callback of frameBatch) callback(virtualNow);
      }
      frames++;
      await Promise.resolve();
    }
    assert.equal(settled, true, `${scenarioNames[scenarioIndex]}: chest sequence must complete within 10 simulated seconds`);
    if (failure) throw failure;
    assert.equal(hasStaff, true, `${scenarioNames[scenarioIndex]}: chest must award the staff`);
    assert.equal(equipped, true, `${scenarioNames[scenarioIndex]}: staff must finish equipped`);
    assert.equal(completed, 1, `${scenarioNames[scenarioIndex]}: completion callback fires once`);
    assert.equal(movementUnlocks, 1, `${scenarioNames[scenarioIndex]}: controls are restored before completion`);
    assert.equal(player.isAttacking, false, `${scenarioNames[scenarioIndex]}: stale attack state is cleared`);
    assert.deepEqual(player.velocity.toArray(), [0, 0, 0], `${scenarioNames[scenarioIndex]}: velocity is cleared`);
    assert.deepEqual(player.mesh.position.toArray(), startingPosition, `${scenarioNames[scenarioIndex]}: pickup must not snap Wukong into the chest or pavilion pillars`);
    assert.ok(virtualNow < 1000, `${scenarioNames[scenarioIndex]}: chest interaction must restore control in under one second`);
    assert.equal(staffHandMesh.children.length, 0, `${scenarioNames[scenarioIndex]}: pickup prop must never be attached in front of the player`);
    assert.equal(pickupProp.parent, null, `${scenarioNames[scenarioIndex]}: temporary prop is removed`);
    assert.equal(rafCallbacks.size, 0, `${scenarioNames[scenarioIndex]}: pickup must not leave a second animation loop behind`);
    assert.equal(timers.size, 0, `${scenarioNames[scenarioIndex]}: pickup must not wait on a cinematic timer`);
    console.log(JSON.stringify({ result: 'PASS', scenario: scenarioNames[scenarioIndex], simulatedMs: +virtualNow.toFixed(1), checks: 13 }));
  }
} finally {
  timers.clear();
  rafCallbacks.clear();
  globalThis.requestAnimationFrame = originalRAF;
  globalThis.cancelAnimationFrame = originalCancelRAF;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: originalPerformance });
  delete globalThis.window;
  await vite.close();
}
