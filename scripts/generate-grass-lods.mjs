import fs from 'node:fs';
import path from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';

const input = path.resolve('public/assets/environment/wukong-grass-clumps-lod-textured.glb');
const glb = fs.readFileSync(input);
if (glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2) throw new Error('Unsupported grass GLB.');
const jsonLength = glb.readUInt32LE(12);
const document = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength).trimEnd());
const binary = glb.subarray(20 + jsonLength + 8);
const names = ['Grass_Short_LOD', 'Grass_Lush_LOD', 'Grass_Tall_LOD'];

await MeshoptSimplifier.ready;
const sourceIndices = names.map((name) => {
  const node = document.nodes.find((candidate) => candidate.name === name);
  const primitive = document.meshes[node?.mesh]?.primitives?.[0];
  if (!primitive) throw new Error(`Grass source is missing ${name}.`);
  const positionsAccessor = document.accessors[primitive.attributes.POSITION];
  const indexAccessor = document.accessors[primitive.indices];
  const positionsView = document.bufferViews[positionsAccessor.bufferView];
  const indexView = document.bufferViews[indexAccessor.bufferView];
  const positions = new Float32Array(
    binary.buffer,
    binary.byteOffset + (positionsView.byteOffset ?? 0) + (positionsAccessor.byteOffset ?? 0),
    positionsAccessor.count * 3,
  );
  const indexOffset = binary.byteOffset + (indexView.byteOffset ?? 0) + (indexAccessor.byteOffset ?? 0);
  const indices = indexAccessor.componentType === 5123
    ? new Uint16Array(binary.buffer, indexOffset, indexAccessor.count)
    : new Uint32Array(binary.buffer, indexOffset, indexAccessor.count);
  return { name, positions, indices: new Uint32Array(indices) };
});

for (const tier of [
  { name: 'medium', ratio: 0.2, error: 0.03 },
  { name: 'far', ratio: 0.05, error: 0.1 },
]) {
  const lods = sourceIndices.map(({ name, positions, indices }) => {
    const targetCount = Math.max(3, Math.floor(indices.length * tier.ratio / 3) * 3);
    const [simplified, maxError] = MeshoptSimplifier.simplifySloppy(
      indices, positions, 3, null, targetCount, tier.error,
    );
    if (!simplified.length || simplified.length % 3 || simplified.length >= indices.length) {
      throw new Error(`${name} ${tier.name} mesh did not simplify to a valid smaller triangle list.`);
    }
    return { name, sourceTriangles: indices.length / 3, indices: simplified, maxError };
  });
  const tableStart = 8;
  const dataStart = tableStart + lods.length * 8;
  const bytes = Buffer.alloc(dataStart + lods.reduce((sum, lod) => sum + lod.indices.byteLength, 0));
  bytes.write('WCL1', 0, 'ascii');
  bytes.writeUInt32LE(lods.length, 4);
  let offset = dataStart;
  for (const [index, lod] of lods.entries()) {
    bytes.writeUInt32LE(offset, tableStart + index * 8);
    bytes.writeUInt32LE(lod.indices.length, tableStart + index * 8 + 4);
    bytes.set(Buffer.from(lod.indices.buffer, lod.indices.byteOffset, lod.indices.byteLength), offset);
    offset += lod.indices.byteLength;
  }
  const output = path.resolve(`public/assets/environment/wukong-grass-clumps-lod-textured-${tier.name}-lod.bin`);
  fs.writeFileSync(output, bytes);
  console.log(JSON.stringify({
    tier: tier.name,
    output: path.relative(process.cwd(), output),
    bytes: bytes.byteLength,
    reductionPercent: Number((100 - lods.reduce((sum, lod) => sum + lod.indices.length / 3, 0) /
      lods.reduce((sum, lod) => sum + lod.sourceTriangles, 0) * 100).toFixed(1)),
    meshes: lods.map((lod) => ({
      name: lod.name,
      sourceTriangles: lod.sourceTriangles,
      lodTriangles: lod.indices.length / 3,
      maxError: Number(lod.maxError.toFixed(6)),
    })),
  }, null, 2));
}
