import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const wasmDir = path.join(pkgRoot, 'wasm');
const buildDir = path.join(wasmDir, 'build');

const isWin = process.platform === 'win32';
const studioCacheRoot = path.join(os.homedir(), '.cache', 'brookesia-ui-studio');
const defaultLvglDir = process.env.LVGL_DIR || path.join(studioCacheRoot, 'lvgl');
const defaultEmsdkRoot =
  process.env.EMSDK_ROOT ||
  process.env.EMSDK ||
  (fs.existsSync(path.join(pkgRoot, '.cache', 'emsdk'))
    ? path.join(pkgRoot, '.cache', 'emsdk')
    : path.join(studioCacheRoot, 'emsdk'));

function commandExists(cmd) {
  const probe = spawnSync(isWin ? 'where.exe' : 'which', [cmd], { stdio: 'ignore' });
  return probe.status === 0;
}

function runOrThrow(command, args, env) {
  const res = spawnSync(command, args, {
    cwd: pkgRoot,
    env,
    stdio: 'inherit',
    shell: isWin && (command.endsWith('.bat') || command.endsWith('.cmd')),
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function ensureLvglSource(lvglDir) {
  if (fs.existsSync(path.join(lvglDir, 'CMakeLists.txt'))) {
    return;
  }
  if (process.env.LVGL_DIR) {
    console.error(`LVGL source tree not found at LVGL_DIR=${lvglDir}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(lvglDir), { recursive: true });
  console.log(`Cloning LVGL v9.5.0 into ${lvglDir}...`);
  runOrThrow(
    'git',
    ['clone', '--depth', '1', '--branch', 'v9.5.0', 'https://github.com/lvgl/lvgl.git', lvglDir],
    process.env,
  );
}

function verifyBuiltWasmAssets(env) {
  runOrThrow(process.execPath, [path.join(__dirname, 'check-wasm-assets.mjs')], env);
}

function main() {
  const jobs = process.env.BUILD_JOBS || String(Math.max(2, Math.min(8, os.cpus().length || 4)));
  const env = { ...process.env, EMSDK_QUIET: '1' };
  const lvglDir = path.resolve(defaultLvglDir);
  ensureLvglSource(lvglDir);
  const cmakeLvglArg = `-DLVGL_DIR=${lvglDir}`;

  const localEmcmake = path.join(
    defaultEmsdkRoot,
    'upstream',
    'emscripten',
    isWin ? 'emcmake.bat' : 'emcmake',
  );
  const localEmsdkEnvSh = path.join(defaultEmsdkRoot, 'emsdk_env.sh');
  const localEmsdkEnvPs1 = path.join(defaultEmsdkRoot, 'emsdk_env.ps1');

  if (!isWin && fs.existsSync(localEmsdkEnvSh)) {
    const cmd = `set -euo pipefail; source "${localEmsdkEnvSh}" >/dev/null 2>&1; emcmake cmake -S "${wasmDir}" -B "${buildDir}" -G Ninja "${cmakeLvglArg}" && cmake --build "${buildDir}" --parallel ${jobs}`;
    runOrThrow('bash', ['-lc', cmd], env);
    verifyBuiltWasmAssets(env);
    return;
  }

  if (isWin && fs.existsSync(localEmsdkEnvPs1)) {
    const psCmd = `$ErrorActionPreference='Stop'; . '${localEmsdkEnvPs1}'; emcmake cmake -S '${wasmDir}' -B '${buildDir}' -G Ninja '${cmakeLvglArg}'; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; cmake --build '${buildDir}' --parallel ${jobs}; exit $LASTEXITCODE`;
    runOrThrow('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], env);
    verifyBuiltWasmAssets(env);
    return;
  }

  if (fs.existsSync(localEmcmake)) {
    runOrThrow(
      localEmcmake,
      ['cmake', '-S', wasmDir, '-B', buildDir, '-G', 'Ninja', cmakeLvglArg],
      env,
    );
    runOrThrow('cmake', ['--build', buildDir, '--parallel', jobs], env);
    verifyBuiltWasmAssets(env);
    return;
  }

  if (commandExists('emcmake')) {
    runOrThrow('emcmake', ['cmake', '-S', wasmDir, '-B', buildDir, '-G', 'Ninja', cmakeLvglArg], env);
    runOrThrow('cmake', ['--build', buildDir, '--parallel', jobs], env);
    verifyBuiltWasmAssets(env);
    return;
  }

  console.error(
    `Emscripten SDK not found. Activate emsdk, set EMSDK_ROOT/EMSDK, or install emsdk under ${defaultEmsdkRoot} before running build:wasm.`,
  );
  process.exit(1);
}

main();
