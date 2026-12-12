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
  const [controllerSource, startupAnimationSource] = await Promise.all([
    readFile(new URL('../src/player/AnimationController.ts', import.meta.url), 'utf8'),
    readFile(new URL('./prepare-startup-animations.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(startupAnimationSource, /\['Wukong_no_wood_kik\.fbx', 'wukong\/kick\.json'\]/,
    'the compact ground kick must be baked from Wukong’s original dedicated kick FBX');
  assert.match(controllerSource, /playAirAttack\(onImpact: \(\) => void, onComplete: \(\) => void\): void \{[\s\S]*playOneShot\('Atack_Jump'/,
    'air attacks must use their dedicated authored jump-attack clip');
  assert.match(controllerSource, /playWukongKick\(onImpact: \(\) => void, onComplete: \(\) => void\): void \{[\s\S]*playOneShot\('Wukong_NoWood_Kick', onComplete, 1\.1/,
    'the ground kick must retain its near-natural playback speed');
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
    ['atack-jump.json', 'Atack_Jump'],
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
  const doubleJumpAction = actionMap.get('Wukong_NoWood_DoubleJump');
  assert.ok(doubleJumpAction, 'the authored double-jump spin clip must be registered');
  controller.isArmed = false;
  controller.playDoubleJump();
  assert.equal(doubleJumpAction.isRunning(), true, 'unarmed Wukong must play his dedicated double-jump animation');
  controller.isArmed = true;
  controller.playDoubleJump();
  assert.equal(doubleJumpAction.isRunning(), true, 'armed Wukong must also play the authored double-jump animation');
  controller.isArmed = false;
  controller.playDoubleJump();
  assert.equal(controller.isOneShotPlaying(), true, 'double jump must start as a real one-shot, not only change the physics arc');
  assert.equal(actionMap.get('Wukong_NoWood_DoubleJump').isRunning(), true, 'the authored double-jump spin clip must be actively playing');
  mixer.stopAllAction();
  controller.forceIdle();
  const hips = nodes.find((node) => node.name.toLowerCase() === 'mixamorighips');
  const head = nodes.find((node) => node.name.toLowerCase() === 'mixamorighead');
  assert.ok(hips && head, 'sanitized GLB must expose hips and head bones');
  const hipsDefinition = modelJson.nodes.find((node) => node.name?.replace(/[^a-z]/gi, '').toLowerCase() === 'mixamorighips');
  const hipsBindRotation = new THREE.Quaternion(...(hipsDefinition?.rotation ?? [0, 0, 0, 1]));
  const results = [];

  for (const [, name] of clipEntries) {
    const action = actionMap.get(name);
    assert.ok(action, `${name} must be registered`);
    const hasPelvisTrack = action.getClip().tracks.some((track) => /^(?:mixamorig)?hips\.quaternion$/i.test(track.name));
    assert.equal(hasPelvisTrack, name === 'Wukong_NoWood_DoubleJump', `${name} must keep only the pelvis rotation that is required for the intentional double-jump somersault`);
    const pelvisTrack = action.getClip().tracks.find((track) => /^(?:mixamorig)?hips\.quaternion$/i.test(track.name));
    const maximumPelvisTwist = pelvisTrack ? Math.max(...Array.from({ length: pelvisTrack.values.length / 4 }, (_, frame) => {
      const offset = frame * 4;
      return new THREE.Quaternion(...pelvisTrack.values.slice(offset, offset + 4)).angleTo(hipsBindRotation);
    })) : 0;
    if (name === 'Wukong_NoWood_DoubleJump') {
      assert.ok(maximumPelvisTwist > 0.05, `${name} must retain a visible authored pelvis turn`);
    }
    mixer.stopAllAction();
    action.reset().play();
    let minimumUpDot = 1;
    let firstUpDot = 1;
    let lastUpDot = 1;
    for (let sample = 0; sample <= 60; sample++) {
      mixer.setTime(action.getClip().duration * sample / 60);
      rig.updateMatrixWorld(true);
      const hipsPosition = hips.getWorldPosition(new THREE.Vector3());
      const headPosition = head.getWorldPosition(new THREE.Vector3());
      const upDot = headPosition.sub(hipsPosition).normalize().y;
      if (sample === 0) firstUpDot = upDot;
      if (sample === 60) lastUpDot = upDot;
      minimumUpDot = Math.min(minimumUpDot, upDot);
    }
    if (name === 'Wukong_NoWood_DoubleJump') {
      assert.ok(firstUpDot > 0.9 && lastUpDot > 0.9, `double jump must begin and end upright: ${firstUpDot.toFixed(3)} -> ${lastUpDot.toFixed(3)}`);
      assert.ok(minimumUpDot < -0.8, `double jump must visibly complete its authored forward somersault: minimum up dot ${minimumUpDot.toFixed(3)}`);
    } else {
      const minimumAllowedUpDot = name === 'Wukong_NoWood_Kick' ? 0.94 : name === 'Atack_Jump' ? 0.8 : 0.72;
      assert.ok(minimumUpDot > minimumAllowedUpDot, `${name} tilts the body too far from upright: minimum up dot ${minimumUpDot.toFixed(3)}`);
    }
    results.push({ clip: name, minimumUpDot: +minimumUpDot.toFixed(3) });
  }

  console.log(JSON.stringify({ result: 'PASS', checkedClips: results.length, results }, null, 2));
} finally {
  await vite.close();
}
