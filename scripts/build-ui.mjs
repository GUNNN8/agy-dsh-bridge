#!/usr/bin/env node
// Bundles ui-src/app.ts + ui-src/styles.css + ui-src/index.html into a single self-contained ui/settings.html.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_SRC = path.join(HERE, 'ui-src');
const OUT_FILE = path.join(HERE, 'ui', 'settings.html');

const externalBuildNm = process.env.BUILD_UI_NODE_MODULES;
const resolveBase = externalBuildNm ? path.join(externalBuildNm, '_anchor.js') : path.join(HERE, 'package.json');
const req = createRequire(resolveBase);

let esbuildPath;
try {
  esbuildPath = req.resolve('esbuild');
} catch {
  console.error('esbuild not found. Install devDependencies with `npm install` before running build:ui.');
  process.exit(1);
}

const esbuild = await import(pathToFileURL(esbuildPath).href);
const nodePaths = externalBuildNm ? [externalBuildNm] : undefined;

const result = await esbuild.build({
  entryPoints: [path.join(UI_SRC, 'app.ts')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: ['es2022'],
  platform: 'browser',
  ...(nodePaths ? { nodePaths } : {}),
});

const js = result.outputFiles[0].text;
const css = readFileSync(path.join(UI_SRC, 'styles.css'), 'utf8');
const template = readFileSync(path.join(UI_SRC, 'index.html'), 'utf8');

if (!existsSync(path.dirname(OUT_FILE))) mkdirSync(path.dirname(OUT_FILE), { recursive: true });
const html = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('/*__INLINE_JS__*/', () => js);

writeFileSync(OUT_FILE, html, 'utf8');
console.log(`Built ${OUT_FILE} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`);
