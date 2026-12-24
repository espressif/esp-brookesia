import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import requiredFunctions from '../src/wasm-bridge/studio-wasm-exports.json' with { type: 'json' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const wasmDir = path.join(pkgRoot, 'public', 'wasm');

const wasmName = 'brookesia_gui_wasm.wasm';
const requiredFiles = ['brookesia_gui_wasm.mjs', wasmName, 'brookesia_gui_wasm.data'];

function fail(message) {
  console.error(
    [
      message,
      'Run `pnpm run build:wasm` (inside `tools/ui_studio`) before building the frontend.',
    ].join('\n'),
  );
  process.exit(1);
}

const missingFiles = requiredFiles.filter((name) => !fs.existsSync(path.join(wasmDir, name)));
if (missingFiles.length > 0) {
  fail(`Missing prebuilt gui-wasm assets in ${wasmDir}: ${missingFiles.join(', ')}.`);
}

for (const name of requiredFiles) {
  const fullPath = path.join(wasmDir, name);
  const stat = fs.statSync(fullPath);
  if (!stat.isFile() || stat.size === 0) {
    fail(`Invalid or empty gui-wasm asset at ${fullPath} (${stat.size} bytes).`);
  }
}

const mjsPath = path.join(wasmDir, 'brookesia_gui_wasm.mjs');
const mjsText = fs.readFileSync(mjsPath, 'utf8');
if (!mjsText.includes('createBrookesiaGuiWasm')) {
  fail(`Incomplete gui-wasm JS loader at ${mjsPath}: missing createBrookesiaGuiWasm export.`);
}

const wasmPath = path.join(wasmDir, wasmName);
let module;
try {
  module = new WebAssembly.Module(fs.readFileSync(wasmPath));
} catch (error) {
  fail(`Cannot read gui-wasm exports from ${wasmPath}: ${error.message}`);
}
const exports = new Set(
  WebAssembly.Module.exports(module)
    .filter(({ kind }) => kind === 'function')
    .map(({ name }) => name),
);
const missingFunctions = requiredFunctions.filter((name) => !exports.has(name));
if (missingFunctions.length > 0) {
  fail(
    `Incompatible gui-wasm binary at ${wasmPath}. Missing exports: ${missingFunctions.join(', ')}.`,
  );
}

const cmakePath = path.join(pkgRoot, 'wasm', 'CMakeLists.txt');
if (fs.existsSync(cmakePath)) {
  const cmakeText = fs.readFileSync(cmakePath, 'utf8');
  const match = /-sEXPORTED_FUNCTIONS=\[([^\]]+)\]/.exec(cmakeText);
  if (match) {
    const cmakeExports = [...match[1].matchAll(/'_([^']+)'/g)].map((m) => m[1]).sort();
    const jsonExports = [...requiredFunctions].sort();
    if (JSON.stringify(cmakeExports) !== JSON.stringify(jsonExports)) {
      const onlyCmake = cmakeExports.filter((n) => !requiredFunctions.includes(n));
      const onlyJson = jsonExports.filter((n) => !cmakeExports.includes(n));
      fail(
        `Export list drift between wasm/CMakeLists.txt and src/wasm-bridge/studio-wasm-exports.json.` +
          (onlyCmake.length ? ` Only in CMake: ${onlyCmake.join(', ')}.` : '') +
          (onlyJson.length ? ` Only in JSON: ${onlyJson.join(', ')}.` : ''),
      );
    }
  }
}
