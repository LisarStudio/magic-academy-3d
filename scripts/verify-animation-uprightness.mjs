import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import * as THREE from 'three';

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
const animationAssetRoot = process.env.WUKONG_ANIMATION_INPUT_ROOT
  ? pathToFileURL(path.resolve(process.env.WUKONG_ANIMATION_INPUT_ROOT) + path.sep)
  : new URL('../public/assets/characters/wukong/', import.meta.url);
const defaultAnimationAssetRoot = new URL('../public/assets/characters/wukong/', import.meta.url);
try {
  const { AnimationController } = await vite.ssrLoadModule('/src/player/AnimationController.ts');
  const glb = await readFile(new URL('../public/assets/characters/wukong_2.0_rigged.glb', import.meta.url));
  let offset = 12;
  let modelJson;
  while (offset < glb.length) {
    const size = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    if (type === 0x4e4f534a) modelJson = JSON.parse(glb.toString('utf8', offset + 8, offset + 8 + size));
    offset += 8 + size;
  }
  assert.ok(modelJson, 'Wukong GLB skeleton JSON must be present');

  const jointIndices = new Set((modelJson.skins ?? []).flatMap((skin) => skin.joints));
  const nodes = modelJson.nodes.map((definition, index) => {
    const node = jointIndices.has(index) ? new THREE.Bone() : new THREE.Group();
    node.name = THREE.PropertyBinding.sanitizeNodeName(definition.name ?? `node_${index}`);
    if (definition.matrix) {
      new THREE.Matrix4().fromArray(definition.matrix).decompose(node.position, node.quaternion, node.scale);
    } else {
      if (definition.translation) node.position.fromArray(definition.translation);
      if (definition.rotation) node.quaternion.fromArray(definition.rotation);
      if (definition.scale) node.scale.fromArray(definition.scale);
    }
    return node;
  });
  for (let index = 0; index < modelJson.nodes.length; index++) {
    for (const child of modelJson.nodes[index].children ?? []) nodes[index].add(nodes[child]);
  }
  const rig = new THREE.Group();
  for (const rootIndex of modelJson.scenes[modelJson.scene ?? 0].nodes) rig.add(nodes[rootIndex]);

  const clipEntries = [
    ['idle-armed.json', 'Idle_Armed'],
    ['run-unarmed.json', 'Run_Unarmed'],
    ['jump-unarmed.json', 'Jump_Unarmed'],
    ['double-jump.json', 'Wukong_NoWood_DoubleJump'],
    ['kick.json', 'Wukong_NoWood_Kick'],
    ['staff-attack.json', 'atack_wood'],
    ['take-item.json', 'TakeItem'],
    ['fall.json', 'Fall_Unarmed'],
    ['hard-landing.json', 'Wukong_NoWood_HardLanding'],
    ['dodge-back.json', 'Dodge_Back'],
    ['swing-to-land.json', 'Swing_To_Land'],
    ['swing-to-land2.json', 'Swing_To_Land2'],
    ['reaction.json', 'Reaction'],
    ['continue.json', 'Continue'],
  ];
  const targetNames = new Map();
  rig.traverse((node) => {
    if (node.isBone) targetNames.set(node.name.toLowerCase().replace(/[^a-z]/g, ''), node.name);
  });
  const clips = [];
  for (const [file, name] of clipEntries) {
    let animationJson;
    try {
      animationJson = await readFile(new URL(file, animationAssetRoot), 'utf8');
    } catch {
      animationJson = await readFile(new URL(file, defaultAnimationAssetRoot), 'utf8');
    }
    const clip = THREE.AnimationClip.parse(JSON.parse(animationJson));
    clip.name = name;
    clip.tracks = clip.tracks.filter((track) => {
      if (!track.name.endsWith('.quaternion')) return false;
      const split = track.name.lastIndexOf('.');
      const boneKey = track.name.slice(0, split).toLowerCase().replace(/[^a-z]/g, '');
      const targetName = targetNames.get(boneKey);
      if (!targetName) return false;
      track.name = `${targetName}.quaternion`;
      return true;
    });
    clips.push(clip);
  }

  const controller = new AnimationController(rig, clips);
  const actionMap = controller.allActions;
  const mixer = controller.mixer;
  const doubleJumpStates = [];
  controller.playState = (state) => doubleJumpStates.push(state);
  controller.isArmed = false;
  controller.playDoubleJump();
  assert.equal(doubleJumpStates.pop(), 'Wukong_NoWood_DoubleJump', 'unarmed Wukong must keep his dedicated double-jump animation');
  controller.isArmed = true;
  controller.playDoubleJump();
  assert.equal(doubleJumpStates.pop(), 'Jump', 'armed Wukong must use the staff-safe jump animation');
  const hips = nodes.find((node) => node.name.toLowerCase() === 'mixamorighips');
  const head = nodes.find((node) => node.name.toLowerCase() === 'mixamorighead');
  assert.ok(hips && head, 'sanitized GLB must expose hips and head bones');
  const results = [];

  for (const [, name] of clipEntries) {
    const action = actionMap.get(name);
    assert.ok(action, `${name} must be registered`);
    const hasPelvisTrack = action.getClip().tracks.some((track) => /^(?:mixamorig)?hips\.quaternion$/i.test(track.name));
    assert.ok(!hasPelvisTrack, `${name} must not apply an unsafe full-body root tilt/flip`);
    mixer.stopAllAction();
    action.reset().play();
    let minimumUpDot = 1;
    for (let sample = 0; sample <= 60; sample++) {
      mixer.setTime(action.getClip().duration * sample / 60);
      rig.updateMatrixWorld(true);
      const hipsPosition = hips.getWorldPosition(new THREE.Vector3());
      const headPosition = head.getWorldPosition(new THREE.Vector3());
      const upDot = headPosition.sub(hipsPosition).normalize().y;
      minimumUpDot = Math.min(minimumUpDot, upDot);
    }
    const minimumAllowedUpDot = name === 'Wukong_NoWood_Kick' ? 0.94 : 0.72;
    assert.ok(minimumUpDot > minimumAllowedUpDot, `${name} tilts the body too far from upright: minimum up dot ${minimumUpDot.toFixed(3)}`);
    results.push({ clip: name, minimumUpDot: +minimumUpDot.toFixed(3) });
  }

  console.log(JSON.stringify({ result: 'PASS', checkedClips: results.length, results }, null, 2));
} finally {
  await vite.close();
}
