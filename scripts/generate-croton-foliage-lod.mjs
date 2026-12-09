import fs from 'node:fs';
import path from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';

const assets = [
  { name: 'wukong-chinese-croton', ratios: [0.2, 0.2, 0.2], errors: [0.02, 0.02, 0.02] },
  { name: 'wukong-chinese-croton-far', sourceName: 'wukong-chinese-croton', ratios: [0.05, 0.05, 0.05], errors: [0.025, 0.025, 0.025] },
  { name: 'wukong-pinus', ratios: [0.2, 0.1], errors: [0.02, 0.1] },
];
const requestedAsset = process.argv[2];
const selectedAssets = requestedAsset ? assets.filter((asset) => asset.name === requestedAsset) : assets;
if (requestedAsset && selectedAssets.length === 0) throw new Error(`Unknown foliage LOD asset: ${requestedAsset}`);

await MeshoptSimplifier.ready;
for (const asset of selectedAssets) {
  const sourcePath = path.resolve(`public/assets/environment/${asset.sourceName ?? asset.name}-original.glb`);
  const outputPath = path.resolve(`public/assets/environment/${asset.name}-lod.bin`);
  const glb = fs.readFileSync(sourcePath);
  if (glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2) {
    throw new Error(`Unsupported GLB header: ${sourcePath}`);
  }
  const jsonLength = glb.readUInt32LE(12);
  const document = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength).trimEnd());
  const binaryStart = 20 + jsonLength + 8;
  const binary = glb.subarray(binaryStart);
  const primitives = document.meshes?.[0]?.primitives;
  if (!primitives?.length) throw new Error(`${asset.name} GLB has no source mesh primitives.`);

  const simplified = [];
  const reports = [];
  for (const [primitiveIndex, primitive] of primitives.entries()) {
  const positionAccessor = document.accessors[primitive.attributes.POSITION];
  const indexAccessor = document.accessors[primitive.indices];
  if (!positionAccessor || !indexAccessor) throw new Error(`Primitive ${primitiveIndex} lacks POSITION/indices.`);
  const positionView = document.bufferViews[positionAccessor.bufferView];
  const indexView = document.bufferViews[indexAccessor.bufferView];
  const positions = new Float32Array(
    binary.buffer,
    binary.byteOffset + (positionView.byteOffset ?? 0) + (positionAccessor.byteOffset ?? 0),
    positionAccessor.count * 3,
  );
  const indexOffset = binary.byteOffset + (indexView.byteOffset ?? 0) + (indexAccessor.byteOffset ?? 0);
  const sourceIndices = indexAccessor.componentType === 5123
    ? new Uint16Array(binary.buffer, indexOffset, indexAccessor.count)
    : indexAccessor.componentType === 5125
      ? new Uint32Array(binary.buffer, indexOffset, indexAccessor.count)
      : null;
  if (!sourceIndices) throw new Error(`Primitive ${primitiveIndex} uses unsupported index type ${indexAccessor.componentType}.`);

  const targetRatio = asset.ratios[primitiveIndex] ?? 0.2;
  const targetError = asset.errors[primitiveIndex] ?? 0.02;
  const targetCount = Math.max(3, Math.floor(sourceIndices.length * targetRatio / 3) * 3);
  const [indices, error] = MeshoptSimplifier.simplifySloppy(
    new Uint32Array(sourceIndices), positions, 3, null, targetCount, targetError,
  );
  if (!indices.length || indices.length % 3 !== 0 || indices.length >= sourceIndices.length) {
    throw new Error(`Primitive ${primitiveIndex} did not produce a smaller valid triangle list.`);
  }
  simplified.push(indices);
    reports.push({
    primitive: primitiveIndex,
    material: primitive.material ?? null,
    sourceTriangles: sourceIndices.length / 3,
    lodTriangles: indices.length / 3,
    retainedPercent: Number((indices.length / sourceIndices.length * 100).toFixed(1)),
    maxError: Number(error.toFixed(6)),
    });
  }

  const tableStart = 8;
  const dataStart = tableStart + simplified.length * 8;
  const outputLength = dataStart + simplified.reduce((sum, indices) => sum + indices.byteLength, 0);
  const output = Buffer.alloc(outputLength);
  output.write('WCL1', 0, 'ascii');
  output.writeUInt32LE(simplified.length, 4);
  let offset = dataStart;
  for (let i = 0; i < simplified.length; i++) {
    const indices = simplified[i];
    output.writeUInt32LE(offset, tableStart + i * 8);
    output.writeUInt32LE(indices.length, tableStart + i * 8 + 4);
    output.set(Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength), offset);
    offset += indices.byteLength;
  }
  fs.writeFileSync(outputPath, output);

  const sourceTriangles = reports.reduce((sum, item) => sum + item.sourceTriangles, 0);
  const lodTriangles = reports.reduce((sum, item) => sum + item.lodTriangles, 0);
  console.log(JSON.stringify({
    source: path.relative(process.cwd(), sourcePath),
    output: path.relative(process.cwd(), outputPath),
    bytes: output.byteLength,
    triangles: { source: sourceTriangles, lod: lodTriangles, reductionPercent: Number((100 - lodTriangles / sourceTriangles * 100).toFixed(1)) },
    primitives: reports,
  }, null, 2));
}
