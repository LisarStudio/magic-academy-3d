import fs from 'node:fs';
import path from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';

const input = path.resolve('public/assets/environment/wukong-chinese-temple-textured.glb');
const farLod = process.argv[2] === 'far';
const output = path.resolve(`public/assets/environment/wukong-chinese-temple${farLod ? '-far' : ''}-lod.bin`);
const glb = fs.readFileSync(input);
if (glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2) throw new Error('Unsupported temple GLB.');
const jsonLength = glb.readUInt32LE(12);
const document = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength).trimEnd());
const binary = glb.subarray(20 + jsonLength + 8);

await MeshoptSimplifier.ready;
const lods = [];
for (const [meshIndex, mesh] of document.meshes.entries()) {
  for (const [primitiveIndex, primitive] of mesh.primitives.entries()) {
    const positionAccessor = document.accessors[primitive.attributes.POSITION];
    const indexAccessor = document.accessors[primitive.indices];
    if (!positionAccessor || !indexAccessor) throw new Error(`Temple primitive ${meshIndex}/${primitiveIndex} lacks indexed positions.`);
    const positionView = document.bufferViews[positionAccessor.bufferView];
    const indexView = document.bufferViews[indexAccessor.bufferView];
    const positions = new Float32Array(
      binary.buffer,
      binary.byteOffset + (positionView.byteOffset ?? 0) + (positionAccessor.byteOffset ?? 0),
      positionAccessor.count * 3,
    );
    const indexOffset = binary.byteOffset + (indexView.byteOffset ?? 0) + (indexAccessor.byteOffset ?? 0);
    const source = indexAccessor.componentType === 5123
      ? new Uint16Array(binary.buffer, indexOffset, indexAccessor.count)
      : indexAccessor.componentType === 5125
        ? new Uint32Array(binary.buffer, indexOffset, indexAccessor.count)
        : null;
    if (!source) throw new Error(`Unsupported temple index type ${indexAccessor.componentType}.`);
    const targetCount = Math.max(3, Math.floor(source.length * (farLod ? 0.06 : 0.25) / 3) * 3);
    const [indices, maxError] = MeshoptSimplifier.simplifySloppy(
      new Uint32Array(source), positions, 3, null, targetCount, farLod ? 0.06 : 0.035,
    );
    if (!indices.length || indices.length % 3 || indices.length >= source.length) {
      throw new Error(`Temple primitive ${meshIndex}/${primitiveIndex} did not simplify safely.`);
    }
    const materialName = document.materials[primitive.material]?.name ?? `material-${primitive.material ?? 0}`;
    const normalizedMaterial = materialName.replace(/\.\d+$/, '');
    let materialHash = 2166136261;
    for (let char = 0; char < normalizedMaterial.length; char++) {
      materialHash ^= normalizedMaterial.charCodeAt(char);
      materialHash = Math.imul(materialHash, 16777619) >>> 0;
    }
    lods.push({ meshIndex, primitiveIndex, materialHash, indices, sourceTriangles: source.length / 3, maxError });
  }
}

// WCL3: 8-byte header, then (byteOffset, lodIndexCount, normalizedMaterialFNV1a) triples, then uint32 indices.
const dataStart = 8 + lods.length * 12;
const outputBytes = Buffer.alloc(dataStart + lods.reduce((sum, lod) => sum + lod.indices.byteLength, 0));
outputBytes.write('WCL3', 0, 'ascii');
outputBytes.writeUInt32LE(lods.length, 4);
let offset = dataStart;
for (const [lodIndex, lod] of lods.entries()) {
  outputBytes.writeUInt32LE(offset, 8 + lodIndex * 12);
  outputBytes.writeUInt32LE(lod.indices.length, 12 + lodIndex * 12);
  outputBytes.writeUInt32LE(lod.materialHash, 16 + lodIndex * 12);
  outputBytes.set(Buffer.from(lod.indices.buffer, lod.indices.byteOffset, lod.indices.byteLength), offset);
  offset += lod.indices.byteLength;
}
fs.writeFileSync(output, outputBytes);
console.log(JSON.stringify({
  output: path.relative(process.cwd(), output),
  bytes: outputBytes.byteLength,
  sourceTriangles: lods.reduce((sum, lod) => sum + lod.sourceTriangles, 0),
  lodTriangles: lods.reduce((sum, lod) => sum + lod.indices.length / 3, 0),
  reductionPercent: Number((100 - lods.reduce((sum, lod) => sum + lod.indices.length / 3, 0) /
    lods.reduce((sum, lod) => sum + lod.sourceTriangles, 0) * 100).toFixed(1)),
  primitives: lods.length,
  maxError: Math.max(...lods.map((lod) => lod.maxError)),
}, null, 2));
