import { access, copyFile, cp, lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const node = process.env.PAGEDOCK_NODE_EXE || process.execPath;
const nodeLicense = process.env.PAGEDOCK_NODE_LICENSE || path.join(path.dirname(node), 'LICENSE');
const [platform, arch, major] = execFileSync(node, ['-p', '[process.platform, process.arch, process.versions.node.split(".")[0]].join(" ")'],
  { encoding: 'utf8', windowsHide: true }).trim().split(' ');
if (platform !== 'win32' || arch !== 'x64' || Number(major) < 24) throw new Error('A Windows x64 Node.js 24+ runtime is required.');
await access(nodeLicense);

const destination = path.join(repo, 'dist-tauri');
await mkdir(destination, { recursive: true });
if (await realpath(destination) !== path.join(await realpath(repo), 'dist-tauri')) throw new Error('Unexpected runtime output directory.');
const runtime = path.join(destination, 'runtime');
const existing = await lstat(runtime).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
if (existing?.isSymbolicLink()) throw new Error('Unexpected runtime output link.');
if (existing) await rm(runtime, { recursive: true });
await mkdir(runtime);

const app = path.join(runtime, 'app');
const standalone = path.join(repo, '.next', 'standalone');
const runtimeEntries = new Set(['.next', 'node_modules', 'package.json', 'server.js']);
await cp(standalone, app, { recursive: true, verbatimSymlinks: true,
  filter: (source) => source === standalone || runtimeEntries.has(path.relative(standalone, source).split(path.sep)[0]),
});
await access(path.join(app, 'server.js'));
await cp(path.join(repo, '.next', 'static'), path.join(app, '.next', 'static'), { recursive: true });
await cp(path.join(repo, 'public'), path.join(app, 'public'), { recursive: true });
const productionRuntime = 'node_modules/next/dist/compiled/next-server';
for (const file of await readdir(path.join(repo, productionRuntime))) {
  if (file.endsWith('.runtime.prod.js')) await copyFile(path.join(repo, productionRuntime, file), path.join(app, productionRuntime, file));
}
const pdfjs = 'node_modules/pdfjs-dist';
for (const file of ['package.json', 'LICENSE', 'legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs', 'cmaps', 'standard_fonts', 'wasm']) {
  const target = path.join(app, pdfjs, file);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(path.join(repo, pdfjs, file), target, { recursive: true });
}
await Promise.all([
  copyFile(node, path.join(runtime, 'node.exe')),
  copyFile(nodeLicense, path.join(runtime, 'NODE-LICENSE.txt')),
  copyFile(path.join(repo, 'LICENSE'), path.join(runtime, 'LICENSE.txt')),
  copyFile(path.join(repo, 'NOTICE'), path.join(runtime, 'NOTICE.txt')),
  copyFile(path.join(repo, 'scripts', 'tauri-desktop-parent.cjs'), path.join(app, 'desktop-parent.cjs')),
]);
console.log('Prepared the Windows x64 PageDock runtime for Tauri.');
