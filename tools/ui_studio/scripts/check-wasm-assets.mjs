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
