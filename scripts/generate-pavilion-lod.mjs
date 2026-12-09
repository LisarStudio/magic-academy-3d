import fs from 'node:fs';
import path from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';

const input = path.resolve('public/assets/environment/chinese-pavilion.glb');
const output = path.resolve('public/assets/environment/chinese-pavilion-lod.bin');
const glb = fs.readFileSync(input);
if (glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2) throw new Error('Unsupported pavilion GLB.');
const jsonLength = glb.readUInt32LE(12);
const document = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength).trimEnd());
const binary = glb.subarray(20 + jsonLength + 8);
const materialHash = (name) => {
  let hash = 2166136261;
  for (const char of name.replace(/\.\d+$/, '')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash;
};

await MeshoptSimplifier.ready;
const lods = [];
for (const [meshIndex, mesh] of document.meshes.entries()) {
  for (const [primitiveIndex, primitive] of mesh.primitives.entries()) {
    const positionsAccessor = document.accessors[primitive.attributes.POSITION];
    const indexAccessor = document.accessors[primitive.indices];
    if (!positionsAccessor || !indexAccessor) throw new Error(`Pavilion primitive ${meshIndex}/${primitiveIndex} lacks indexed positions.`);
    const positionsView = document.bufferViews[positionsAccessor.bufferView];
    const indexView = document.bufferViews[indexAccessor.bufferView];
    const positions = new Float32Array(
      binary.buffer,
      binary.byteOffset + (positionsView.byteOffset ?? 0) + (positionsAccessor.byteOffset ?? 0),
      positionsAccessor.count * 3,
    );
    const indexOffset = binary.byteOffset + (indexView.byteOffset ?? 0) + (indexAccessor.byteOffset ?? 0);
    const source = indexAccessor.componentType === 5123
      ? new Uint16Array(binary.buffer, indexOffset, indexAccessor.count)
      : indexAccessor.componentType === 5125
        ? new Uint32Array(binary.buffer, indexOffset, indexAccessor.count)
        : null;
    if (!source) throw new Error(`Unsupported pavilion index type ${indexAccessor.componentType}.`);
    const targetCount = Math.max(3, Math.floor(source.length * 0.3 / 3) * 3);
    const [indices, maxError] = MeshoptSimplifier.simplifySloppy(
      new Uint32Array(source), positions, 3, null, targetCount, 0.045,
    );
    if (!indices.length || indices.length % 3 || indices.length >= source.length) {
      throw new Error(`Pavilion primitive ${meshIndex}/${primitiveIndex} did not simplify safely.`);
    }
    const name = document.materials[primitive.material]?.name ?? `material-${primitive.material ?? 0}`;
    lods.push({ materialHash: materialHash(name), indices, sourceTriangles: source.length / 3, maxError });
  }
}

// WCP1: byteOffset, indexCount, and normalized material hash per primitive.
const dataStart = 8 + lods.length * 12;
const bytes = Buffer.alloc(dataStart + lods.reduce((sum, lod) => sum + lod.indices.byteLength, 0));
bytes.write('WCP1', 0, 'ascii');
bytes.writeUInt32LE(lods.length, 4);
let offset = dataStart;
for (const [index, lod] of lods.entries()) {
  bytes.writeUInt32LE(offset, 8 + index * 12);
  bytes.writeUInt32LE(lod.indices.length, 12 + index * 12);
  bytes.writeUInt32LE(lod.materialHash, 16 + index * 12);
  bytes.set(Buffer.from(lod.indices.buffer, lod.indices.byteOffset, lod.indices.byteLength), offset);
  offset += lod.indices.byteLength;
}
fs.writeFileSync(output, bytes);
const sourceTriangles = lods.reduce((sum, lod) => sum + lod.sourceTriangles, 0);
const lodTriangles = lods.reduce((sum, lod) => sum + lod.indices.length / 3, 0);
console.log(JSON.stringify({
  output: path.relative(process.cwd(), output),
  bytes: bytes.byteLength,
  sourceTriangles,
  lodTriangles,
  reductionPercent: Number((100 - lodTriangles / sourceTriangles * 100).toFixed(1)),
  primitives: lods.length,
  maxError: Math.max(...lods.map((lod) => lod.maxError)),
}, null, 2));
