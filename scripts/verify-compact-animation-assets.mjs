import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';

const animationFiles = [
  'idle-unarmed.json', 'run-unarmed.json', 'jump-unarmed.json',
  'reaction.json', 'kick.json', 'atack-jump.json', 'double-jump.json', 'fall.json',
  'idle-armed.json', 'staff-attack.json', 'take-item.json',
  'continue.json', 'hard-landing.json', 'dodge-back.json',
  'swing-to-land.json', 'swing-to-land2.json',
];
const model = await readFile(new URL('../public/assets/characters/wukong_2.0_rigged.glb', import.meta.url));
let offset = 12;
let modelJson;
while (offset < model.length) {
  const size = model.readUInt32LE(offset);
  const type = model.readUInt32LE(offset + 4);
  if (type === 0x4e4f534a) modelJson = JSON.parse(model.toString('utf8', offset + 8, offset + 8 + size));
  offset += 8 + size;
}
assert.ok(modelJson, 'rigged Wukong GLB must contain a JSON chunk');
const normalizeBoneName = (name) => name.toLowerCase().replace(/[^a-z]/g, '');
const rigBones = new Set((modelJson.skins ?? []).flatMap((skin) => skin.joints).map((index) => normalizeBoneName(modelJson.nodes[index]?.name ?? '')));
assert.ok(rigBones.size >= 25, 'rig must expose its authored skeleton');

let totalBytes = 0;
for (const file of animationFiles) {
  const raw = await readFile(new URL(`../public/assets/characters/wukong/${file}`, import.meta.url));
  totalBytes += raw.byteLength;
  const clip = THREE.AnimationClip.parse(JSON.parse(raw.toString('utf8')));
  assert.ok(clip.duration > 0, `${file} must have a positive animation duration`);
  assert.ok(clip.tracks.length > 0, `${file} must retain animation tracks`);
  for (const track of clip.tracks) {
    assert.ok(track.name.endsWith('.quaternion'), `${file} must contain quaternion-only tracks`);
    const sourceBone = track.name.slice(0, track.name.lastIndexOf('.'));
    assert.ok(rigBones.has(normalizeBoneName(sourceBone)), `${file} has an unmatched rig track: ${track.name}`);
    assert.ok([...track.times, ...track.values].every(Number.isFinite), `${file} contains non-finite keyframe data`);
  }
}

console.log(JSON.stringify({ result: 'PASS', clips: animationFiles.length, compactBytes: totalBytes, rigBones: rigBones.size }, null, 2));
