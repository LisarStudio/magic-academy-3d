import fs from 'node:fs';
import path from 'node:path';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// Build-time extraction: startup only needs animation tracks, never the FBX's
// embedded character mesh, materials, skin weights, or bind-pose geometry.
const root = path.resolve('public/assets/characters');
const animations = [
  ['wukong/Reaction.fbx', 'wukong/reaction.json'],
  // Keep the original dedicated no-weapon kick authored for Wukong. The
  // alternate wukong_kick export produced the awkward floating two-leg pose.
  ['Wukong_no_wood_kik.fbx', 'wukong/kick.json'],
  ['wukong/atack_jump.fbx', 'wukong/atack-jump.json'],
  ['wukong_no_wood_double_jumpFront Flip.fbx', 'wukong/double-jump.json'],
  ['wukong/wukong_falling_air.fbx', 'wukong/fall.json'],
  ['Idle.fbx', 'wukong/idle-armed.json'],
  ['wukong/wukong_atack_baculo.fbx', 'wukong/staff-attack.json'],
  ['Taking_item_nowood.fbx', 'wukong/take-item.json'],
  ['wukong/continue.fbx', 'wukong/continue.json'],
  ['wukong/Falling To Landing.fbx', 'wukong/hard-landing.json'],
  ['wukong/esquivar_paso_atras.fbx', 'wukong/dodge-back.json'],
  ['wukong/Swing To Land.fbx', 'wukong/swing-to-land.json'],
  ['wukong/Swing To Land2.fbx', 'wukong/swing-to-land2.json'],
];
const loader = new FBXLoader();
const retargetedOutputs = new Set(['wukong/kick.json', 'wukong/atack-jump.json', 'wukong/double-jump.json']);
const outputRoot = process.env.WUKONG_ANIMATION_OUTPUT_ROOT
  ? path.resolve(process.env.WUKONG_ANIMATION_OUTPUT_ROOT)
  : root;

// Kick and double-jump were previously copied straight from the FBX skeleton.
// Bake them against the shipped Wukong rig just like loadAndRetargetClip does
// at runtime. This keeps their authored poses while avoiding source/target
// bind-axis differences and the expensive FBX retarget during gameplay.
const rigBytes = fs.readFileSync(path.join(root, 'wukong_2.0_rigged.glb'));
let rigJson;
for (let offset = 12; offset < rigBytes.length;) {
  const size = rigBytes.readUInt32LE(offset);
  const type = rigBytes.readUInt32LE(offset + 4);
  if (type === 0x4e4f534a) rigJson = JSON.parse(rigBytes.toString('utf8', offset + 8, offset + 8 + size));
  offset += 8 + size;
}
if (!rigJson) throw new Error('Could not read the Wukong GLB skeleton.');
const jointIndices = new Set((rigJson.skins ?? []).flatMap((skin) => skin.joints));
const rigNodes = rigJson.nodes.map((definition, index) => {
  const node = jointIndices.has(index) ? new THREE.Bone() : new THREE.Group();
  node.name = THREE.PropertyBinding.sanitizeNodeName(definition.name ?? `node_${index}`);
  if (definition.matrix) new THREE.Matrix4().fromArray(definition.matrix).decompose(node.position, node.quaternion, node.scale);
  else {
    if (definition.translation) node.position.fromArray(definition.translation);
    if (definition.rotation) node.quaternion.fromArray(definition.rotation);
    if (definition.scale) node.scale.fromArray(definition.scale);
  }
  return node;
});
for (let index = 0; index < rigJson.nodes.length; index++) {
  for (const child of rigJson.nodes[index].children ?? []) rigNodes[index].add(rigNodes[child]);
}
const targetRig = new THREE.Group();
for (const nodeIndex of rigJson.scenes[rigJson.scene ?? 0].nodes) targetRig.add(rigNodes[nodeIndex]);
const targetBones = [];
targetRig.traverse((node) => { if (node.isBone) targetBones.push(node); });
targetRig.skeleton = new THREE.Skeleton(targetBones);
targetRig.updateMatrixWorld(true);

for (const [sourceName, outputName] of animations) {
  if (process.env.WUKONG_RETARGET_ONLY === '1' && !retargetedOutputs.has(outputName)) continue;
  const bytes = fs.readFileSync(path.join(root, sourceName));
  const fbx = loader.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const sourceClip = fbx.animations[0];
  if (!sourceClip) throw new Error(`No animation found in ${sourceName}`);
  const clip = sourceClip.clone();
  if (retargetedOutputs.has(outputName)) {
    clip.tracks = clip.tracks.filter((track) => !track.name.endsWith('.position') && !track.name.endsWith('.scale'));
    const sourceBones = [];
    fbx.traverse((node) => { if (node.isBone) sourceBones.push(node); });
    fbx.skeleton = new THREE.Skeleton(sourceBones);
    fbx.updateMatrixWorld(true);
    const sourceBoneNames = new Map(sourceBones.map((bone) => [bone.name.toLowerCase().replace(/[:_\-\s]/g, ''), bone.name]));
    const sourceHipName = sourceBoneNames.get('mixamorighips') || 'mixamorig:Hips';
    const retargeted = SkeletonUtils.retargetClip(targetRig, fbx, clip, {
      preserveBonePositions: true,
      hip: sourceHipName,
      getBoneName: (targetBone) => sourceBoneNames.get(targetBone.name.toLowerCase().replace(/[:_\-\s]/g, '')) || targetBone.name,
      fps: Math.min(24, Math.max(2 / Math.max(clip.duration, 0.001), clip.tracks.reduce((max, track) => Math.max(max, track.times.length / Math.max(clip.duration, 0.001)), 0))),
    });
    const validTargetNames = new Set(targetBones.map((bone) => bone.name));
    retargeted.tracks = retargeted.tracks.filter((track) => track.name.endsWith('.quaternion'));
    for (const track of retargeted.tracks) {
      const match = track.name.match(/\.bones\[(.*?)\]\.(.*)/);
      if (match) track.name = `${match[1]}.${match[2]}`;
    }
    retargeted.tracks = retargeted.tracks.filter((track) => validTargetNames.has(track.name.slice(0, track.name.lastIndexOf('.'))));
    retargeted.name = sourceClip.name;
    clip.tracks = retargeted.tracks;
    clip.duration = retargeted.duration;
  } else {
    clip.tracks = clip.tracks.filter((track) => track.name.endsWith('.quaternion'));
  }
  for (const track of clip.tracks) {
    const sourceFps = track.times.length / Math.max(clip.duration, 0.001);
    const targetCount = Math.max(2, Math.ceil(clip.duration * Math.min(30, sourceFps)));
    if (track.times.length <= targetCount) continue;
    const valuesPerKey = track.values.length / track.times.length;
    const times = new Float32Array(targetCount);
    const values = new Float32Array(targetCount * valuesPerKey);
    for (let i = 0; i < targetCount; i++) {
      const sourceIndex = Math.min(track.times.length - 1, Math.round(i * (track.times.length - 1) / (targetCount - 1)));
      times[i] = track.times[sourceIndex];
      values.set(track.values.subarray(sourceIndex * valuesPerKey, (sourceIndex + 1) * valuesPerKey), i * valuesPerKey);
    }
    track.times = times;
    track.values = values;
  }
  const outputPath = path.join(outputRoot, outputName);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(clip.toJSON()));
  console.log(`${sourceName} -> ${outputName}: ${clip.tracks.length} quaternion tracks, ${fs.statSync(outputPath).size} bytes`);
}
