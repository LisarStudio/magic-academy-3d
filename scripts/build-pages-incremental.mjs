import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { resolve, relative, dirname, extname, basename, join, sep } from 'node:path';
import { build } from 'vite';

const projectRoot = resolve(import.meta.dirname, '..');
const buildMode = process.argv[2] || 'production';
const defaultOutputRoot = buildMode === 'desktop'
  ? resolve(projectRoot, 'dist-desktop')
  : join(projectRoot, '..', '_wukong-pages-deploy');
const outputRoot = resolve(process.env.WUKONG_OUTPUT_DIR || process.env.PAGES_WORKTREE || defaultOutputRoot);
const allowedRoot = resolve(projectRoot, '..') + sep;
if (!outputRoot.startsWith(allowedRoot) || outputRoot === projectRoot) {
  throw new Error(`Refusing to update a build directory outside ${allowedRoot}: ${outputRoot}`);
}
const stageId = (process.env.BUILD_ID || `local-${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '-');
const stageRoot = resolve(projectRoot, '.build-tmp', `pages-incremental-${stageId}`);
const publicRoot = resolve(projectRoot, 'public');

async function listFiles(root) {
  const result = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) result.push(full);
    }
  }
  await visit(root);
  return result;
}

async function digest(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

const outputIndex = resolve(outputRoot, 'index.html');
const outputManifest = resolve(outputRoot, 'version.json');
await stat(outputIndex);
await stat(outputManifest);
try { await stat(stageRoot); throw new Error(`Build staging folder already exists; preserve it and choose another BUILD_ID: ${stageRoot}`); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

// Pages already carries most immutable game assets. Calculate the exact delta
// before building so a low-disk machine fails safely instead of half-copying.
const publicFiles = await listFiles(publicRoot);
let changedBytes = 0;
const changedAssets = [];
for (const source of publicFiles) {
  const output = resolve(outputRoot, relative(publicRoot, source));
  let unchanged = false;
  try { unchanged = (await digest(source)) === (await digest(output)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!unchanged) {
    changedAssets.push({ source, output });
    changedBytes += (await stat(source)).size;
  }
}
const driveStats = (await import('node:fs')).statfsSync(outputRoot);
const availableBytes = BigInt(driveStats.bavail) * BigInt(driveStats.bsize);
const requiredBytes = BigInt(changedBytes + 8 * 1024 * 1024);
if (requiredBytes > availableBytes) {
  throw new Error(`Pages asset delta needs about ${Math.ceil(Number(requiredBytes) / 1048576)} MiB; only ${Math.floor(Number(availableBytes) / 1048576)} MiB is free.`);
}

await mkdir(dirname(stageRoot), { recursive: true });
await build({
  configFile: resolve(projectRoot, 'vite.config.ts'),
  mode: buildMode,
  publicDir: false,
  build: { outDir: stageRoot, emptyOutDir: true },
});

const builtFiles = await listFiles(stageRoot);
const renameMap = new Map();
for (const source of builtFiles) {
  const rel = relative(stageRoot, source).split(sep).join('/');
  if (rel === 'index.html' || rel === 'version.json') continue;
  const output = resolve(outputRoot, rel);
  let exists = false;
  try { await stat(output); exists = true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!exists || (await digest(source)) === (await digest(output))) continue;

  // Keep previous releases and cached bundles untouched. If a file with the
  // same content hash in the old Pages tree is damaged, publish the replacement
  // under a versioned name and update references in this new build.
  const extension = extname(rel);
  const stem = rel.slice(0, -extension.length);
  let candidate = `${stem}-v${process.env.WUKONG_VERSION || 'current'}${extension}`;
  let suffix = 2;
  while (true) {
    try { await stat(resolve(outputRoot, candidate)); candidate = `${stem}-v${process.env.WUKONG_VERSION || 'current'}-${suffix++}${extension}`; }
    catch (error) { if (error.code === 'ENOENT') break; throw error; }
  }
  renameMap.set(rel, candidate);
}

const textFiles = new Set(['.html', '.css', '.js', '.json']);
for (const source of builtFiles) {
  const rel = relative(stageRoot, source).split(sep).join('/');
  if (rel === 'index.html' || rel === 'version.json') continue;
  const mapped = renameMap.get(rel) || rel;
  const output = resolve(outputRoot, mapped);
  await mkdir(dirname(output), { recursive: true });
  if (renameMap.has(rel) || !(await exists(output))) {
    let data = await readFile(source);
    if (textFiles.has(extname(rel))) {
      let text = data.toString('utf8');
      for (const [oldPath, newPath] of renameMap) {
        text = text.replaceAll(oldPath, newPath).replaceAll(basename(oldPath), basename(newPath));
      }
      data = Buffer.from(text, 'utf8');
    }
    await writeFile(output, data);
  }
}

for (const { source, output } of changedAssets) {
  await mkdir(dirname(output), { recursive: true });
  await copyFile(source, output);
}

for (const rel of ['index.html', 'version.json']) {
  let text = await readFile(resolve(stageRoot, rel), 'utf8');
  for (const [oldPath, newPath] of renameMap) {
    text = text.replaceAll(oldPath, newPath).replaceAll(basename(oldPath), basename(newPath));
  }
  await writeFile(resolve(outputRoot, rel), text, 'utf8');
}

// Verify the published tree contains every public asset byte-for-byte.
for (const source of publicFiles) {
  const output = resolve(outputRoot, relative(publicRoot, source));
  if ((await digest(source)) !== (await digest(output))) {
    throw new Error(`Pages asset mismatch after build: ${relative(publicRoot, source)}`);
  }
}

async function exists(path) {
  try { await stat(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

console.log(JSON.stringify({
  result: 'PASS',
  outputRoot,
  buildMode,
  version: JSON.parse(await readFile(outputManifest, 'utf8')).version,
  copiedPublicAssets: changedAssets.length,
  copiedPublicMiB: +(changedBytes / 1048576).toFixed(2),
  verifiedPublicAssets: publicFiles.length,
  rewrittenBuildAssetNames: renameMap.size,
  stagingDirectory: stageRoot,
}, null, 2));
