import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import * as THREE from 'three';

const source = await readFile(new URL('../src/player/StaffBackSocket.ts', import.meta.url), 'utf8');
const playerSource = await readFile(new URL('../src/player/PlayerController.ts', import.meta.url), 'utf8');
const weaponConfigSource = await readFile(new URL('../src/player/WeaponConfig.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText;
const require = createRequire(import.meta.url);
const threeUrl = pathToFileURL(require.resolve('three')).href;
const executable = compiled.replaceAll("from 'three'", `from '${threeUrl}'`);
const { attachStaffBackSocket, captureStaffBackRestPose } = await import(
  `data:text/javascript;base64,${Buffer.from(executable).toString('base64')}`
);

const playerRoot = new THREE.Group();
const torso = new THREE.Group();
const socket = new THREE.Group();
playerRoot.add(torso, socket);
socket.position.set(0.22, 1.08, -0.31);
socket.rotation.set(0.18, -0.42, 0.11);
socket.scale.set(0.8, 0.8, 0.8);
const restPose = captureStaffBackRestPose(socket);

playerRoot.updateMatrixWorld(true);
const initialWorldPosition = socket.getWorldPosition(new THREE.Vector3());
const initialWorldQuaternion = socket.getWorldQuaternion(new THREE.Quaternion());
attachStaffBackSocket(socket, torso);
assert.equal(socket.parent, torso, 'the socket must follow the torso during the aerial roll');
assert.ok(socket.getWorldPosition(new THREE.Vector3()).distanceTo(initialWorldPosition) < 1e-5,
  'reparenting to the torso must preserve the current world position');

torso.position.set(0.5, -0.35, 0.24);
torso.rotation.set(-0.7, 0.3, 1.1);
playerRoot.updateMatrixWorld(true);
assert.ok(socket.getWorldPosition(new THREE.Vector3()).distanceTo(initialWorldPosition) > 0.1,
  'the socket must move with the animated torso during the roll');

playerRoot.position.set(4, 2, -3);
playerRoot.rotation.y = 0.8;
playerRoot.updateMatrixWorld(true);
attachStaffBackSocket(socket, playerRoot, restPose);
assert.equal(socket.parent, playerRoot, 'the socket must return to the player root after landing');
assert.ok(socket.position.distanceTo(restPose.position) < 1e-8, 'the original local back position must be restored');
assert.ok(socket.quaternion.angleTo(restPose.quaternion) < 1e-8, 'the original local back orientation must be restored');
assert.ok(socket.scale.distanceTo(restPose.scale) < 1e-8, 'the original local back scale must be restored');

playerRoot.updateMatrixWorld(true);
const expectedWorldPosition = restPose.position.clone().applyMatrix4(playerRoot.matrixWorld);
assert.ok(socket.getWorldPosition(new THREE.Vector3()).distanceTo(expectedWorldPosition) < 1e-5,
  'after landing, the staff must follow Wukong at the authored back mount');
const expectedWorldQuaternion = playerRoot.getWorldQuaternion(new THREE.Quaternion()).multiply(restPose.quaternion);
assert.ok(socket.getWorldQuaternion(new THREE.Quaternion()).angleTo(expectedWorldQuaternion) < 1e-5,
  'after landing, the staff orientation must follow Wukong without retaining the roll pose');
assert.ok(initialWorldQuaternion.length() > 0.99, 'the initial socket world transform is valid');

// AssetManager centers baculo.glb by storing the inverse center in the root
// wrapper's position. Scaling that root directly changes its vertex scale but
// leaves the translation untouched; scale a separate mount so both scale
// together and the equipped staff remains centered on the back socket.
const staffFactoryStart = playerSource.indexOf('private createStaffVisual(');
const staffFactoryEnd = playerSource.indexOf('public initStaffMeshes()', staffFactoryStart);
const staffFactory = playerSource.slice(staffFactoryStart, staffFactoryEnd);
assert.match(staffFactory, /mount\.scale\.setScalar\(scale\)[\s\S]*mount\.add\(authoredStaff\)/,
  'the normalized staff wrapper and its center offset must scale together in an outer mount');
assert.doesNotMatch(staffFactory, /authoredStaff\.scale\.multiplyScalar\(scale\)/,
  'do not scale the normalized GLB root while leaving its center-compensation offset unchanged');
assert.doesNotMatch(playerSource, /backStaff\.scale\.setScalar\(1\)/,
  'do not reset the back mount scale after creating its scaled visual');

const staffDefinitionStart = weaponConfigSource.indexOf("STAFF: {");
const nextWeaponStart = weaponConfigSource.indexOf("SWORD: {", staffDefinitionStart);
const staffDefinition = weaponConfigSource.slice(staffDefinitionStart, nextWeaponStart);
assert.match(staffDefinition, /backAttachment:[\s\S]*position: new THREE\.Vector3\(0\.00, 0\.12, -0\.115\)[\s\S]*rotation: new THREE\.Euler\(0\.06, -0\.08, 0\.68/,
  'the collected staff must sit diagonally on the authored back-facing side, not through the front of Wukong');

console.log(JSON.stringify({ result: 'PASS', assertions: 14, aerialFollow: true, authoredRestored: true, centeredStaffScale: true, backFacingMount: true }));
