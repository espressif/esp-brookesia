import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import requiredFunctions from '../src/wasm-bridge/studio-wasm-exports.json';

function wasmWithExports(names: string[]) {
  // Every named export points to the same empty () -> () function.
  const exports = Buffer.concat([
    Buffer.of(names.length),
    ...names.map((name) =>
      Buffer.concat([Buffer.of(name.length), Buffer.from(name), Buffer.of(0, 0)]),
    ),
  ]);
  const length = exports.length;
  const sectionLength =
    length < 128 ? Buffer.of(length) : Buffer.of((length & 127) | 128, length >> 7);
  return Buffer.concat([
    Buffer.of(0, 97, 115, 109, 1, 0, 0, 0), // WASM header
    Buffer.of(1, 4, 1, 0x60, 0, 0), // type section
    Buffer.of(3, 2, 1, 0), // function section
    Buffer.of(7),
    sectionLength,
    exports,
    Buffer.of(10, 4, 1, 2, 0, 0x0b), // code section
  ]);
}

it('gates the build on required WASM functions even when all three assets exist', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-wasm-assets-'));
  try {
    for (const dir of ['scripts', 'public/wasm', 'src/wasm-bridge']) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
    const copy = (relative: string) =>
      fs.copyFileSync(path.resolve(import.meta.dirname, '..', relative), path.join(root, relative));
    const scriptPath = 'scripts/check-wasm-assets.mjs';
    copy(scriptPath);
    copy('src/wasm-bridge/studio-wasm-exports.json');
    const wasm = path.join(root, 'public/wasm/brookesia_gui_wasm');
    fs.writeFileSync(`${wasm}.mjs`, 'export default function createBrookesiaGuiWasm() {}');
    fs.writeFileSync(`${wasm}.data`, 'non-empty-data');
    const check = () =>
      spawnSync(process.execPath, [path.join(root, scriptPath)], { encoding: 'utf8' });

    const missing = 'studio_wasm_visual_document_json';
    fs.writeFileSync(
      `${wasm}.wasm`,
      wasmWithExports(requiredFunctions.filter((name) => name !== missing)),
    );
    const stale = check();
    expect(stale.status, stale.stderr).toBe(1);
    expect(stale.stderr).toContain(`Missing exports: ${missing}`);
    expect(stale.stderr).toContain('run build:wasm');

    // Empty .data must fail
    fs.writeFileSync(`${wasm}.wasm`, wasmWithExports(requiredFunctions));
    fs.writeFileSync(`${wasm}.data`, '');
    const emptyData = check();
    expect(emptyData.status, emptyData.stderr).toBe(1);
    expect(emptyData.stderr).toContain('Invalid or empty gui-wasm asset');
    fs.writeFileSync(`${wasm}.data`, 'non-empty-data');

    // Stub .mjs without createBrookesiaGuiWasm must fail
    fs.writeFileSync(`${wasm}.mjs`, 'export default () => {};');
    const badMjs = check();
    expect(badMjs.status, badMjs.stderr).toBe(1);
    expect(badMjs.stderr).toContain('createBrookesiaGuiWasm');
    fs.writeFileSync(`${wasm}.mjs`, 'export default function createBrookesiaGuiWasm() {}');

    const compatible = check();
    expect(compatible.status, compatible.stderr).toBe(0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
