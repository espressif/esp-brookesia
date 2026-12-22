/**
 * Package an official versioned lightweight portable bundle of Brookesia UI Studio.
 *
 * Uses the exact same prebuilt frontend + LVGL 9.5 WASM (`dist/`) and zero-dependency
 * Studio server + `/mcp` + 6-character pairing code + local project directory workspace API.
 *
 * Modes:
 *   - Platform zero-Node release (`--bundle-node` or `--bundle-node=/path/to/node[.exe]`):
 *     Bundles the Node runtime into `runtime/node[.exe]` so designers unzip and double-click
 *     with ZERO Node.js / Python / Git / Emscripten installation.
 *     Keep the distribution LICENSE next to Node or pass `--node-license <file>`.
 *     Use `--node-sha256 <hex>` to verify a trusted checksum for the executable.
 *   - Universal lightweight bundle (default without `--bundle-node`):
 *     Ships `dist/` + `bin/*.mjs` + cross-platform launchers (`start-studio.{bat,sh,command}`).
 *
 * Output:
 *   tools/ui_studio/release/brookesia-ui-studio-v<version>-<platform>/
 *   tools/ui_studio/release/brookesia-ui-studio-v<version>-<platform>.zip
 *   tools/ui_studio/release/SHA256SUMS.txt
 */

import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import * as zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
const defaultDistDir = path.join(pkgRoot, 'dist');
const binDir = path.join(pkgRoot, 'bin');
const skillsDir = path.join(pkgRoot, 'skills');
const releaseRoot = path.join(pkgRoot, 'release');
const minStandaloneNodeBytes = 16 * 1024 * 1024;
const minThirdPartyNoticeBytes = 32 * 1024;
const runtimeArchitectures = new Map([
  ['x64', { pe: 0x8664, elf: 62, mach: 0x01000007 }],
  ['arm64', { pe: 0xaa64, elf: 183, mach: 0x0100000c }],
]);
const releasePlatforms = /^(?:portable|(?:win|macos|linux)-(?:x64|arm64))$/;
const versionNumber = '(?:0|[1-9][0-9]*)';
const prereleaseIdentifier = `(?:${versionNumber}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const releaseVersion = new RegExp(
  `^${versionNumber}\\.${versionNumber}\\.${versionNumber}` +
    `(?:-${prereleaseIdentifier}(?:\\.${prereleaseIdentifier})*)?` +
    '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
);

export function validateReleaseVersion(value) {
  const version = typeof value === 'string' ? value.replace(/^v/i, '') : '';
  if (version.length > 100 || version.trim() !== version || !releaseVersion.test(version)) {
    throw new Error('[package-offline] Release version must be a valid SemVer (e.g. 0.2.0).');
  }
  return version;
}

function validateReleasePlatform(platform, bundleNode) {
  if (
    typeof platform !== 'string' ||
    platform.trim() !== platform ||
    !releasePlatforms.test(platform) ||
    (bundleNode && platform === 'portable')
  ) {
    throw new Error(
      '[package-offline] Expected a supported platform (win, macos, or linux with x64 or arm64, or portable without bundled Node).',
    );
  }
  return platform;
}

const REQUIRED_DIST_ASSETS = [
  'index.html',
  'studio-save-worker.js',
  'wasm/brookesia_gui_wasm.mjs',
  'wasm/brookesia_gui_wasm.wasm',
  'wasm/brookesia_gui_wasm.data',
];

function* readHtmlAssetTags(html) {
  // Consume whole tags, comments and raw text before looking for another start tag.
  const tags =
    /<!--[^]*?(?:-->|$)|<![^>]*>|<\/?([a-z][^\t\n\f\r />]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  const rawTextEnd =
    /<\/(script|style|textarea|title|noscript|xmp|iframe|noembed|noframes)(?=[\t\n\f\r />])[^>]*>/gi;
  let templateDepth = 0;
  for (let match; (match = tags.exec(html)); ) {
    const [, name, attributes] = match;
    if (!name) continue;
    const tag = name.toLowerCase();
    if (match[0].startsWith('</')) {
      if (tag === 'template' && templateDepth > 0) templateDepth--;
      continue;
    }
    if (tag === 'plaintext') break;
    if (tag === 'template') templateDepth++;
    if (/^(script|style|textarea|title|noscript|xmp|iframe|noembed|noframes)$/.test(tag)) {
      rawTextEnd.lastIndex = tags.lastIndex;
      let end;
      do {
        end = rawTextEnd.exec(html);
      } while (end && end[1].toLowerCase() !== tag);
      tags.lastIndex = end ? rawTextEnd.lastIndex : html.length;
    }
    if (templateDepth || (tag !== 'script' && tag !== 'link' && tag !== 'base')) continue;
    const attrs = new Map();
    for (const [, key, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(
      /([^\t\n\f\r =/>]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]+)))?/g,
    )) {
      const attr = key.toLowerCase();
      if (!attrs.has(attr)) {
        attrs.set(attr, decodeAssetAttribute(doubleQuoted ?? singleQuoted ?? unquoted ?? ''));
      }
    }
    yield { tag, attrs };
  }
}

const assetAttributeReferences = new Map([
  ['amp', '&'],
  ['AMP', '&'],
  ['quot', '"'],
  ['QUOT', '"'],
  ['apos', "'"],
  ['lt', '<'],
  ['LT', '<'],
  ['gt', '>'],
  ['GT', '>'],
  ['comma', ','],
  ['Tab', '\t'],
  ['NewLine', '\n'],
]);

function decodeAssetAttribute(value) {
  return value.replace(/&(#(?:[xX][\da-fA-F]+|\d+));?|&([a-zA-Z]+);/g, (reference, code, name) => {
    if (!code) return assetAttributeReferences.get(name) ?? reference;
    const hexadecimal = code[1].toLowerCase() === 'x';
    const point = Number.parseInt(code.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point)
      : '\uFFFD';
  });
}

function* imageSrcsetUrls(srcset) {
  const nextUrl = /[\t\n\f\r ,]*([^\t\n\f\r ,][^\t\n\f\r ]*)/y;
  // Parenthesized descriptors can contain commas without ending the candidate.
  const nextDescriptors = /(?:\([^)]*(?:\)|$)|[^,(])*/y;
  const density = /^-?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?x$/;
  const width = /^0*[1-9]\d*w$/;
  const height = /^0*[1-9]\d*h$/;
  let candidate;
  while ((candidate = nextUrl.exec(srcset))) {
    const url = candidate[1];
    // A comma inside the URL is data (e.g. a query value or a data URL).
    if (url.endsWith(',')) {
      yield url.replace(/,+$/, '');
      continue;
    }
    nextDescriptors.lastIndex = nextUrl.lastIndex;
    const descriptors = nextDescriptors.exec(srcset)[0].match(/[^\t\n\f\r ]+/g) ?? [];
    nextUrl.lastIndex = nextDescriptors.lastIndex + 1;
    const [first, second] = descriptors;
    const pixelDensity = density.test(first) ? Number(first.slice(0, -1)) : NaN;
    if (
      descriptors.length === 0 ||
      (descriptors.length === 1 &&
        (width.test(first) || (Number.isFinite(pixelDensity) && pixelDensity >= 0))) ||
      (descriptors.length === 2 &&
        ((width.test(first) && height.test(second)) || (height.test(first) && width.test(second))))
    ) {
      yield url;
    }
  }
}

export function listLocalStudioAssets(html) {
  const documentUrl = new URL('http://studio.invalid/index.html');
  const tags = [...readHtmlAssetTags(html)];
  const baseHref = tags
    .find(({ tag, attrs }) => tag === 'base' && attrs.has('href'))
    ?.attrs.get('href');
  const base = URL.parse(baseHref ?? '', documentUrl);
  const baseUrl =
    base && base.protocol !== 'data:' && base.protocol !== 'javascript:' ? base : documentUrl;
  const assets = new Set();
  function addAsset(ref) {
    if (!ref?.trim()) return;
    const url = URL.parse(ref, baseUrl);
    if (!url || url.origin !== documentUrl.origin) return;
    const parts = url.pathname.slice(1).split('/').map(decodeURIComponent);
    if (
      parts.some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[/\\:]/.test(part) ||
          Array.from(part).some((char) => char.charCodeAt(0) < 32),
      )
    ) {
      throw new Error('[package-offline] Invalid local Studio asset URL: ' + ref);
    }
    assets.add(parts.join('/'));
  }
  for (const { tag, attrs } of tags) {
    if (tag === 'script') {
      addAsset(attrs.get('src'));
      continue;
    }
    if (tag !== 'link') continue;
    const rel =
      attrs
        .get('rel')
        ?.toLowerCase()
        .split(/[\t\n\f\r ]+/) ?? [];
    const preload = rel.includes('preload');
    if (preload || rel.includes('stylesheet') || rel.includes('modulepreload')) {
      addAsset(attrs.get('href'));
    }
    if (preload && attrs.get('as')?.toLowerCase() === 'image') {
      for (const candidate of imageSrcsetUrls(attrs.get('imagesrcset') ?? '')) addAsset(candidate);
    }
  }
  return [...assets];
}

const SERVER_BIN_FILES = [
  'brookesia-ui-studio.mjs',
  'brookesia-ui-studio-mcp.mjs',
  'studio-agent-hub.mjs',
  'studio-mcp-schema.mjs',
  'studio-workspace-fs.mjs',
];

function detectCurrentPlatformTag() {
  const osPart =
    process.platform === 'win32'
      ? 'win'
      : process.platform === 'darwin'
        ? 'macos'
        : process.platform;
  return `${osPart}-${process.arch}`;
}

export function parsePackageOfflineArgs(argv = process.argv.slice(2)) {
  const opts = {
    version: String(pkgJson.version || '0.1.0'),
    platform: undefined,
    bundleNode: false,
    nodeBinary: '',
    nodeLicense: '',
    nodeSha256: '',
    outDir: releaseRoot,
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, ...valueParts] = argv[i].split('=');
    const inlineValue = valueParts.length ? valueParts.join('=') : undefined;
    if (flag === '--bundle-node') {
      opts.bundleNode = true;
      if (inlineValue !== undefined) {
        if (!inlineValue) throw new Error('[package-offline] Empty --bundle-node path.');
        opts.nodeBinary = inlineValue;
      } else if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        opts.nodeBinary = argv[++i];
      }
      continue;
    }
    const option = new Map([
      ['--version', 'version'],
      ['--platform', 'platform'],
      ['--out-dir', 'outDir'],
      ['--node-license', 'nodeLicense'],
      ['--node-sha256', 'nodeSha256'],
    ]).get(flag);
    if (!option) throw new Error(`[package-offline] Unknown option: ${flag}`);
    const next = argv[i + 1];
    const value = inlineValue ?? (next && !next.startsWith('-') ? argv[++i] : '');
    if (!value) throw new Error(`[package-offline] Missing value for ${flag}.`);
    opts[option] = value;
  }
  opts.version = validateReleaseVersion(opts.version);
  opts.platform = validateReleasePlatform(
    opts.platform ?? (opts.bundleNode ? detectCurrentPlatformTag() : 'portable'),
    opts.bundleNode,
  );
  if ((opts.nodeLicense || opts.nodeSha256) && !opts.bundleNode) {
    throw new Error('[package-offline] --node-license and --node-sha256 require --bundle-node.');
  }
  if (opts.bundleNode && !opts.nodeBinary) opts.nodeBinary = process.execPath;
  return opts;
}

export function matchesRuntimePlatform(nodePath, platform) {
  return checkRuntimePlatform(nodePath, platform);
}

function checkRuntimePlatform(nodePath, platform) {
  const [os, arch] = platform.split('-');
  const machine = runtimeArchitectures.get(arch);
  if (!machine || !['win', 'linux', 'macos'].includes(os)) return false;
  const fd = fs.openSync(nodePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    // Standalone distributions carry V8. A system Node can use a shared libnode.
    if (size < minStandaloneNodeBytes) return false;
    function readHeader(offset, length) {
      if (offset + length > size) return null;
      const bytes = Buffer.alloc(length);
      return fs.readSync(fd, bytes, 0, length, offset) === length ? bytes : null;
    }
    const header = readHeader(0, 64);
    if (!header) return false;
    if (os === 'win') {
      if (header.toString('ascii', 0, 2) !== 'MZ') return false;
      const peOffset = header.readUInt32LE(0x3c);
      const pe = peOffset >= 64 ? readHeader(peOffset, 26) : null;
      if (
        !pe ||
        pe.readUInt32LE(0) !== 0x4550 ||
        pe.readUInt16LE(4) !== machine.pe ||
        pe.readUInt16LE(24) !== 0x20b ||
        !(pe.readUInt16LE(22) & 0x0002)
      )
        return false;
      const count = pe.readUInt16LE(6);
      const optSize = pe.readUInt16LE(20);
      if (!count || count > 96 || optSize < 112) return false;
      const sections = readHeader(peOffset + 24 + optSize, count * 40);
      if (!sections) return false;
      let executableSection = false;
      for (let offset = 0; offset < sections.length; offset += 40) {
        const bytes = sections.readUInt32LE(offset + 16);
        const start = sections.readUInt32LE(offset + 20);
        if (bytes && (!start || start + bytes > size)) return false;
        if (bytes && sections.readUInt32LE(offset + 36) & 0x20000000) executableSection = true;
      }
      return executableSection;
    }
    if (os === 'linux') {
      return (
        header.readUInt32BE(0) === 0x7f454c46 &&
        header[4] === 2 &&
        header[5] === 1 &&
        header[6] === 1 &&
        [0, 3].includes(header[7]) &&
        [2, 3].includes(header.readUInt16LE(16)) &&
        header.readUInt16LE(18) === machine.elf &&
        hasElfLoadSegment(header, readHeader, size)
      );
    }
    const isMachExecutable = (offset, sliceSize) => {
      if (sliceSize < minStandaloneNodeBytes) return false;
      const bytes = readHeader(offset, 32);
      return (
        bytes !== null &&
        bytes.readUInt32LE(0) === 0xfeedfacf &&
        bytes.readUInt32LE(4) === machine.mach &&
        bytes.readUInt32LE(12) === 2 &&
        hasMachTextSegment(bytes, offset, sliceSize, readHeader)
      );
    };
    if (isMachExecutable(0, size)) return true;
    const magic = header.readUInt32BE(0);
    if (magic !== 0xcafebabe && magic !== 0xcafebabf) return false;
    const count = header.readUInt32BE(4);
    const entrySize = magic === 0xcafebabe ? 20 : 32;
    if (count > 32 || 8 + count * entrySize > size) return false;
    for (let i = 0; i < count; i++) {
      const entry = readHeader(8 + i * entrySize, entrySize);
      if (!entry || entry.readUInt32BE(0) !== machine.mach) continue;
      const offset = entrySize === 20 ? entry.readUInt32BE(8) : Number(entry.readBigUInt64BE(8));
      const length = entrySize === 20 ? entry.readUInt32BE(12) : Number(entry.readBigUInt64BE(16));
      if (
        offset >= 8 + count * entrySize &&
        length >= 32 &&
        offset + length <= size &&
        isMachExecutable(offset, length)
      )
        return true;
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

function hasElfLoadSegment(header, readHeader, size) {
  const offset = Number(header.readBigUInt64LE(32));
  const count = header.readUInt16LE(56);
  if (offset < 64 || header.readUInt16LE(54) !== 56 || !count || count > 1024) return false;
  const table = readHeader(offset, count * 56);
  if (!table) return false;
  let executable = false;
  for (let i = 0; i < table.length; i += 56) {
    if (table.readUInt32LE(i) !== 1) continue;
    const start = table.readBigUInt64LE(i + 8);
    const length = table.readBigUInt64LE(i + 32);
    if (start + length > BigInt(size)) return false;
    if (length && table.readUInt32LE(i + 4) & 1) executable = true;
  }
  return executable;
}

function hasMachTextSegment(header, offset, size, readHeader) {
  const count = header.readUInt32LE(16);
  const length = header.readUInt32LE(20);
  if (!count || count > 1024 || length > size - 32 || length > 1024 * 1024) return false;
  const commands = readHeader(offset + 32, length);
  if (!commands) return false;
  let cursor = 0;
  let executable = false;
  for (let i = 0; i < count; i++) {
    if (cursor + 8 > length) return false;
    const command = commands.readUInt32LE(cursor);
    const bytes = commands.readUInt32LE(cursor + 4);
    if (bytes < 8 || cursor + bytes > length) return false;
    if (command === 0x19) {
      if (bytes < 72) return false;
      const start = commands.readBigUInt64LE(cursor + 40);
      const fileSize = commands.readBigUInt64LE(cursor + 48);
      if (start + fileSize > BigInt(size)) return false;
      if (fileSize && commands.readUInt32LE(cursor + 60) & 4) executable = true;
    }
    cursor += bytes;
  }
  return executable && cursor === length;
}

function readNodeLicense(nodePath, explicitLicense) {
  const locations = [path.dirname(nodePath), path.dirname(fs.realpathSync(nodePath))];
  const candidates = explicitLicense
    ? [path.resolve(explicitLicense)]
    : locations.flatMap((dir) => [
        path.join(dir, 'LICENSE'),
        ...(path.basename(dir) === 'bin' ? [path.join(dir, '..', 'LICENSE')] : []),
      ]);
  for (const candidate of new Set(candidates)) {
    const stat = fs.statSync(candidate, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size < minThirdPartyNoticeBytes) continue;
    const bytes = fs.readFileSync(candidate);
    const notice = bytes.toString('utf8').trim();
    const thirdPartyHeading = 'The externally maintained libraries used by Node.js are:';
    const heading = notice.indexOf(thirdPartyHeading);
    if (heading === -1) continue;
    const nodeTerms = notice.slice(0, heading);
    const thirdPartyTerms = notice.slice(heading + thirdPartyHeading.length).trim();
    if (
      nodeTerms.startsWith('Node.js is licensed for use as follows:') &&
      /Copyright (?:\(c\) )?Node\.js contributors/i.test(nodeTerms) &&
      nodeTerms.includes('Permission is hereby granted, free of charge') &&
      nodeTerms.includes('THE SOFTWARE IS PROVIDED "AS IS"') &&
      Buffer.byteLength(thirdPartyTerms) >= minThirdPartyNoticeBytes &&
      /^- .+\bdeps\/v8[, ]/m.test(thirdPartyTerms) &&
      /^- .+\bdeps\/(?:uv|libuv)[, ]/m.test(thirdPartyTerms) &&
      /^- .+\bdeps\/openssl[, ]/m.test(thirdPartyTerms) &&
      thirdPartyTerms.endsWith('"""')
    )
      return bytes;
  }
  throw new Error(
    '[package-offline] A complete Node.js distribution LICENSE is required. Keep LICENSE beside the Node distribution or pass --node-license <file>.',
  );
}

function verifyNodeChecksum(nodePath, expected) {
  if (!expected) return;
  if (!/^[a-fA-F0-9]{64}$/.test(expected))
    throw new Error('[package-offline] Invalid --node-sha256.');
  const actual = crypto.createHash('sha256').update(fs.readFileSync(nodePath)).digest('hex');
  if (actual !== expected.toLowerCase())
    throw new Error('[package-offline] Bundled Node SHA-256 mismatch.');
}

export function smokeTestBundledNode(executable) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const result = spawnSync(executable, ['-v'], {
    encoding: 'utf8',
    env,
    timeout: 5000,
    windowsHide: true,
  });
  if (
    result.error ||
    result.status !== 0 ||
    !/^v\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(result.stdout.trim())
  ) {
    throw new Error('[package-offline] Bundled Node failed "node -v": ' + executable, {
      cause: result.error,
    });
  }
}

function resolveReleaseOutput(root, name) {
  const output = path.resolve(root, name);
  if (path.dirname(output) !== root) {
    throw new Error('[package-offline] Bundle output must be inside the release directory.');
  }
  const existing = fs.lstatSync(output, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink() || (existing?.isFile() && existing.nlink > 1)) {
    throw new Error(
      `[package-offline] Bundle output cannot be a linked file or directory: ${output}`,
    );
  }
  return output;
}

function buildOfflineReadme({ version, platform, bundledRuntime }) {
  return `Brookesia UI Studio v${version} (${platform})
======================================================================

${
  bundledRuntime
    ? '本包内置 Node.js 运行环境。请完整解压，并保留 bin/、dist/ 和 runtime/ 目录。'
    : '本包使用本机安装的 Node.js 20+。准备好 Node.js 后，运行下面的启动脚本。'
}

打开 Studio
- Windows 用户双击 start-studio.bat。
- macOS 用户双击 start-studio.command，也可在终端执行 ./start-studio.sh。
- Linux 用户在终端执行 ./start-studio.sh。

浏览器通常会自动打开，也可手动访问启动窗口中的地址。
默认地址为 http://127.0.0.1:5178/，端口被占用时会顺延。
等待底部状态栏显示「LVGL 9.5 内核就绪」(英文界面为 Kernel Ready) 后开始编辑。可在顶部点击 EN / 中文 切换界面语言。

做出第一个界面
1. 点击顶部“模板”，填写工程名并选择已有保存父目录，再选择模板或创建空白工程。
   首次使用时，“跟着做第一个界面”也会先要求选择保存位置，确认后创建工程。
2. 在左侧控件库确认“将插入到”的目标，再插入文字、按钮或其他控件。
3. 选中控件，在右侧“基础”中调整文字、尺寸、颜色和排列。
4. 在“点击跳转”中选择目标页并点击“绑定”，再进入“实测”操作画布，完成后返回设计编辑。

保存与重新打开
- 新建时选择本地保存位置，Studio 会按工程名创建独立目录。
- 顶部显示“目录”时，后续修改自动写入该完整工程目录。
- 点击“目录”徽章可查看完整路径、最后保存日期和工程文件，也可打开文件夹或复制路径。
- 显示“临时备份”或“未关联本地目录”时，点击“选择保存位置”保存完整工程。
- 打开完整工程目录可继续编辑；导入完整工程 ZIP 后，可再选目录保存。
- ZIP 导入为独立副本，选择保存位置前不会自动写回之前的工程目录。
- Runtime / Figma JSON 作为只读来源打开，使用提示条中的另存入口创建可编辑完整工程。
- 出现磁盘冲突或恢复提示时，先选择保留浏览器备份或加载磁盘版本，再继续编辑。

Agent 协作
保留画布标签页，打开右上角 Agent 面板，复制当前 MCP 地址与配对配置。
MCP 地址是在页面地址后加 /mcp，配对请求头为 X-Studio-Pairing-Code。
这些启动脚本默认启用配对，每个画布标签页有自己的配对码。
握手时未提供有效配对码会返回 401，不会创建连接会话。
连接后，可先让 Agent 读取工程名称与当前页面，确认目标画布，再开始修改。

导出给团队或固件
- 完整工程目录 / 完整工程 ZIP 含 runtime/ 和 studio.meta.json，用于留档与继续编辑。
- Runtime ZIP 以 root.json 为入口，交给 esp-brookesia 固件或 jsonui_codegen 生成 LVGL C 和 CMake。
- 导出到本地目录时会附带 .brookesia-studio-files.json，用于下次更新和清理旧资源；Runtime ZIP 不含此文件。
- 文字单位格式用于 Studio 预览。固件可使用“拆成 数值+单位 行”，或推送带单位的文字绑定。
- 在导出窗口处理预检明细，并在目标板卡验证字库、业务绑定、触摸与运行效果。

退出与升级
关闭网页后，本地服务继续运行，重新打开同一地址可继续使用。
结束使用时，在启动窗口按 Ctrl+C 或关闭窗口。
升级时关闭旧启动窗口，从新解压包启动，再打开原工程目录。

需要指定端口或设置空闲退出时，可在终端传入参数。
Windows 示例
  start-studio.bat --port 5200 --no-open
  start-studio.bat --auto-exit-on-idle=30
macOS / Linux 示例
  ./start-studio.sh --port 5200 --no-open
  ./start-studio.sh --auto-exit-on-idle=30

开启空闲退出后，最后一个画布标签页断开且 Agent 空闲满指定秒数时，服务自动退出。
`;
}

// Minimal zero-dependency IEEE CRC-32 + PKZIP32 STORE builder
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const DETERMINISTIC_ZIP_DATE = new Date(Date.UTC(2020, 0, 1, 0, 0, 0));

function toDosTimeDate(date = DETERMINISTIC_ZIP_DATE) {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    dosTime: (hours << 11) | (minutes << 5) | seconds,
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
  };
}

function buildZip(entries) {
  if (entries.length > 0xffff) {
    throw new Error(`ZIP32 entry count limit exceeded (${entries.length} > 65535)`);
  }
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = toDosTimeDate();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { relPath, data, executable } of entries) {
    const nameBytes = encoder.encode(relPath.replace(/\\/g, '/'));
    const sum = crc32(data);
    const uncompressedSize = data.length;
    const deflated = zlib.deflateRawSync(data, { level: 6 });
    const useDeflate = deflated.length < uncompressedSize;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const compressedSize = payload.length;
    if (uncompressedSize > 0xffffffff || compressedSize > 0xffffffff || offset > 0xffffffff) {
      throw new Error(`ZIP32 size/offset limit exceeded at ${relPath}`);
    }

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, compressedSize, true);
    lv.setUint32(22, uncompressedSize, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local, payload);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, (3 << 8) | 20, true); // Unix attributes for +x preservation
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, compressedSize, true);
    cv.setUint32(24, uncompressedSize, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(38, executable ? 0o100755 << 16 : 0o100644 << 16, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length + compressedSize;
  }

  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;
  if (offset > 0xffffffff || centralSize > 0xffffffff) {
    throw new Error('ZIP32 archive exceeds 4 GiB limit');
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const output = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

function hasUnixShebang(bytes) {
  return bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21;
}

function collectFilesRecursive(dir, basePrefix) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = `${basePrefix}/${entry.name}`;
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) {
      throw new Error(
        `[package-offline] Refusing symlink or special file while archiving: ${full}`,
      );
    }
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      const data = fs.readFileSync(full);
      // On POSIX hosts, derive the normalized exec bit directly from source file mode.
      // On Windows (where NTFS has no POSIX +x bits), fall back to shebang / Unix launcher / runtime binary detection.
      const isUnixExe =
        process.platform !== 'win32'
          ? (stat.mode & 0o111) !== 0
          : entry.name.endsWith('.sh') ||
            entry.name.endsWith('.command') ||
            entry.name === 'node' ||
            hasUnixShebang(data);
      out.push({
        relPath: rel,
        data,
        executable: isUnixExe,
      });
    }
  }
  return out;
}

function requireRegularEntry(file, label = 'dist') {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() && !stat.isFile()) {
    throw new Error(`[package-offline] Refusing a symlink or special file in ${label}: ${file}`);
  }
  return true;
}

function assertRegularTree(rootDir, label) {
  if (!fs.lstatSync(rootDir, { throwIfNoEntry: false })) return;
  requireRegularEntry(rootDir, label);
  if (fs.lstatSync(rootDir).isDirectory()) {
    for (const entry of fs.readdirSync(rootDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() && !entry.isDirectory()) {
        requireRegularEntry(path.join(entry.parentPath, entry.name), label);
      }
    }
  }
}

function writeFileAtomic(filePath, data, checkOwnership) {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, data);
    checkOwnership();
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

const checksumWaitBuf = new Int32Array(new SharedArrayBuffer(4));

function isLockPidAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1 || pid > 2147483647) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function startLockHeartbeat(lockPath, { dev, ino }, ownerToken, staleMs) {
  // 0 = awaiting a pulse, 1 = confirmed, -1 = permanently lost or stopped.
  const status = new Int32Array(new SharedArrayBuffer(4));
  const intervalMs = 5000;
  const worker = new Worker(new URL('./package-lock-worker.mjs', import.meta.url), {
    execArgv: [], // Do not inherit --input-type or eval flags from the caller.
    workerData: { lockPath, dev, ino, ownerToken, intervalMs, staleMs, status },
  });
  const markLost = () => {
    Atomics.store(status, 0, -1);
    Atomics.notify(status, 0);
  };
  worker.on('error', markLost);
  worker.once('exit', markLost);

  return {
    refresh() {
      // The synchronous builder cannot dispatch 'error' or 'exit' until it
      // returns. Require a fresh acknowledgement at startup and each checkpoint.
      if (Atomics.compareExchange(status, 0, 1, 0) < 0) return false;
      worker.postMessage('refresh');
      const deadline = performance.now() + intervalMs;
      while (Atomics.load(status, 0) === 0) {
        if (Atomics.wait(status, 0, 0, deadline - performance.now()) === 'timed-out') return false;
      }
      return Atomics.load(status, 0) === 1;
    },
    stop() {
      markLost();
      void worker.terminate();
    },
  };
}

function sameFile(current, expected) {
  return current?.dev === expected.dev && current.ino === expected.ino;
}

function restoreMovedLock(movedPath, lockPath) {
  const moved = fs.lstatSync(movedPath, { bigint: true });
  if (!moved.isFile()) return;
  try {
    // link is exclusive: if another owner won the name, leave both files intact.
    fs.linkSync(movedPath, lockPath);
  } catch (err) {
    if (err?.code === 'EEXIST') return;
    throw err;
  }
  if (
    sameFile(fs.lstatSync(lockPath, { bigint: true }), moved) &&
    sameFile(fs.lstatSync(movedPath, { bigint: true }), moved)
  ) {
    fs.unlinkSync(movedPath);
  }
}

function removeMatchingLock(lockPath, stat, token, operation) {
  const matches = (file) => {
    const current = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    return (
      sameFile(current, stat) &&
      (operation !== 'reclaim' || current.mtimeNs === stat.mtimeNs) &&
      fs.readFileSync(file, 'utf8').trim() === token
    );
  };
  if (!matches(lockPath)) return false;
  const moved = `${lockPath}.${operation}.${process.pid}.${crypto.randomBytes(8).toString('hex')}`;
  fs.renameSync(lockPath, moved);
  let verified = false;
  try {
    // A replacement or a final in-flight renewal can race the first check.
    verified = matches(moved);
    if (verified) fs.unlinkSync(moved);
    return verified;
  } finally {
    if (!verified) restoreMovedLock(moved, lockPath);
  }
}

function acquireLockFile(lockPath, waitMs, staleMs) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      return fs.openSync(lockPath, 'wx', 0o600);
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }
    let reclaimed = false;
    try {
      const stat = fs.lstatSync(lockPath, { bigint: true });
      if (!stat.isFile()) throw new Error(`[package-offline] Not a regular lock file: ${lockPath}`);
      const token = fs.readFileSync(lockPath, 'utf8').trim();
      const ageMs = Date.now() - Number(stat.mtimeMs);
      const pid = Number(token.split(':')[0]);
      // An empty file may still be between exclusive creation and writing its token.
      const orphaned = token
        ? Number.isInteger(pid) && pid !== process.pid && !isLockPidAlive(pid)
        : ageMs > 500;
      if (orphaned || ageMs >= staleMs) {
        reclaimed = removeMatchingLock(lockPath, stat, token, 'reclaim');
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (Date.now() >= deadline) {
      throw new Error(`[package-offline] Timed out waiting for lock: ${lockPath}`);
    }
    if (!reclaimed) Atomics.wait(checksumWaitBuf, 0, 0, 25);
  }
}

function withExclusiveLockFile(lockPath, { waitMs = 20000, staleMs = 10000 } = {}, fn) {
  const ownerToken = `${process.pid}:${crypto.randomBytes(8).toString('hex')}`;
  const lockFd = acquireLockFile(lockPath, waitMs, staleMs);
  let lockStat;
  let written = false;
  let heartbeat;
  try {
    lockStat = fs.fstatSync(lockFd, { bigint: true });
    fs.writeFileSync(lockFd, `${ownerToken}\n`, 'utf8');
    written = true;
    if (staleMs >= 30_000) {
      heartbeat = startLockHeartbeat(lockPath, lockStat, ownerToken, staleMs);
    }
    const refresh = () => {
      if (heartbeat) {
        if (heartbeat.refresh()) return;
      } else {
        const current = fs.lstatSync(lockPath, { bigint: true, throwIfNoEntry: false });
        if (
          sameFile(current, lockStat) &&
          Date.now() - Number(current.mtimeMs) < staleMs &&
          fs.readFileSync(lockPath, 'utf8').trim() === ownerToken
        ) {
          const now = new Date();
          fs.futimesSync(lockFd, now, now);
          return;
        }
      }
      throw new Error(`[package-offline] Build lock ownership lost: ${lockPath}`);
    };
    refresh();
    const result = fn(refresh);
    refresh();
    return result;
  } finally {
    heartbeat?.stop();
    fs.closeSync(lockFd);
    try {
      if (lockStat) removeMatchingLock(lockPath, lockStat, written ? ownerToken : '', 'rel');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
}

function updateChecksumsAtomically(sumsPath, zipFileName, sha256, refreshBuildLock) {
  return withExclusiveLockFile(
    `${sumsPath}.lock`,
    { waitMs: 20000, staleMs: 10000 },
    (refreshSumsLock) => {
      const checksumLine = `${sha256}  ${zipFileName}`;
      const existingLines = fs.existsSync(sumsPath)
        ? fs
            .readFileSync(sumsPath, 'utf8')
            .split(/\r?\n/)
            .filter((l) => l.trim() && !l.endsWith(`  ${zipFileName}`))
        : [];
      existingLines.push(checksumLine);
      existingLines.sort();
      writeFileAtomic(sumsPath, existingLines.join('\n') + '\n', () => {
        refreshBuildLock();
        refreshSumsLock();
      });
    },
  );
}

function verifyRequiredZipAssets(bytes, bundleName, requiredAssets, opts = {}) {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // buildZip emits an uncommented ZIP32 end record.
  const end = zip.length - 22;
  if (zip.readUInt32LE(end) !== 0x06054b50) throw new Error('Invalid release ZIP end record.');
  let cursor = zip.readUInt32LE(end + 16);
  const centralStart = cursor;
  const count = zip.readUInt16LE(end + 10);
  const isWinTarget = Boolean(opts.platform && String(opts.platform).startsWith('win-'));
  const bundledRuntime = Boolean(opts.bundledRuntime);
  const requiredEntries = new Set([
    ...requiredAssets.map((rel) => `${bundleName}/dist/${rel}`),
    ...SERVER_BIN_FILES.map((file) => `${bundleName}/bin/${file}`),
    `${bundleName}/package.json`,
    `${bundleName}/README.txt`,
    `${bundleName}/start-studio.bat`,
    `${bundleName}/start-studio.sh`,
    `${bundleName}/start-studio.command`,
    ...(bundledRuntime
      ? [
          `${bundleName}/runtime/LICENSE`,
          `${bundleName}/runtime/${isWinTarget ? 'node.exe' : 'node'}`,
        ]
      : []),
  ]);
  const requiredExecutables = new Set([
    `${bundleName}/start-studio.sh`,
    `${bundleName}/start-studio.command`,
    `${bundleName}/bin/brookesia-ui-studio.mjs`,
    `${bundleName}/bin/brookesia-ui-studio-mcp.mjs`,
    ...(bundledRuntime && !isWinTarget ? [`${bundleName}/runtime/node`] : []),
  ]);
  const missing = new Set(requiredEntries);
  const badExecMode = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || zip.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid release ZIP central directory.');
    }
    const nameLength = zip.readUInt16LE(cursor + 28);
    const name = zip.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (missing.has(name) || requiredExecutables.has(name)) {
      const local = zip.readUInt32LE(cursor + 42);
      const compressed = zip.readUInt32LE(cursor + 20);
      const unixMode = (zip.readUInt32LE(cursor + 38) >>> 16) & 0o177777;
      if (
        (unixMode & 0o170000) !== 0o100000 ||
        local + 30 > centralStart ||
        zip.readUInt32LE(local) !== 0x04034b50 ||
        zip.readUInt16LE(local + 26) !== nameLength ||
        zip.toString('utf8', local + 30, local + 30 + nameLength) !== name ||
        local + 30 + nameLength + zip.readUInt16LE(local + 28) + compressed > centralStart
      ) {
        throw new Error('Invalid release ZIP entry: ' + name);
      }
      if (requiredExecutables.has(name) && (unixMode & 0o111) !== 0o111) {
        badExecMode.push(`${name} (mode ${unixMode.toString(8)})`);
      }
      missing.delete(name);
    }
    cursor += 46 + nameLength + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
  }
  if (missing.size) {
    throw new Error(
      '[package-offline] Release ZIP is missing required bundle entries: ' + [...missing],
    );
  }
  if (badExecMode.length) {
    throw new Error(
      '[package-offline] Release ZIP executable entries missing +x mode: ' + badExecMode.join(', '),
    );
  }
}

function writeNormalizedLauncher(src, dst, mode) {
  const raw = fs.readFileSync(src, 'utf8');
  const normalized = mode === 'crlf' ? raw.replace(/\r?\n/g, '\r\n') : raw.replace(/\r\n/g, '\n');
  fs.writeFileSync(dst, normalized, 'utf8');
  if (mode === 'lf') {
    try {
      fs.chmodSync(dst, 0o755);
    } catch {
      // Windows chmod is a no-op
    }
  }
}

export function buildOfflineReleaseBundle(opts = parsePackageOfflineArgs()) {
  const version = validateReleaseVersion(opts.version);
  const platform = validateReleasePlatform(opts.platform, opts.bundleNode);
  const distDir = path.resolve(opts.distDir ?? defaultDistDir);
  assertRegularTree(distDir, 'dist');
  const skillsDirResolved = path.resolve(opts.skillsDir ?? skillsDir);
  assertRegularTree(skillsDirResolved, 'skills');
  const index = path.join(distDir, 'index.html');
  const requiredAssets = [
    ...REQUIRED_DIST_ASSETS,
    ...(fs.lstatSync(index, { throwIfNoEntry: false })?.isFile()
      ? listLocalStudioAssets(fs.readFileSync(index, 'utf8'))
      : []),
  ];
  const missing = requiredAssets.filter(
    (rel) => !fs.lstatSync(path.join(distDir, rel), { throwIfNoEntry: false })?.isFile(),
  );
  if (missing.length > 0) {
    throw new Error(
      `[package-offline] Missing required dist assets: ${missing.join(', ')}. Run "pnpm run build" inside tools/ui_studio first.`,
    );
  }

  if ((opts.nodeLicense || opts.nodeSha256) && !opts.bundleNode) {
    throw new Error('[package-offline] --node-license and --node-sha256 require --bundle-node.');
  }
  const nodeSrc = opts.bundleNode ? path.resolve(opts.nodeBinary || process.execPath) : null;
  let nodeLicense;
  if (nodeSrc) {
    if (!fs.statSync(nodeSrc, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`[package-offline] Bundled Node binary not found: ${nodeSrc}`);
    }
    if (!checkRuntimePlatform(nodeSrc, platform)) {
      throw new Error(
        `[package-offline] Bundled Node binary does not match ${platform} or is smaller than the 16 MiB standalone minimum: ${nodeSrc}`,
      );
    }
    verifyNodeChecksum(nodeSrc, opts.nodeSha256);
    nodeLicense = readNodeLicense(nodeSrc, opts.nodeLicense);
  }

  const bundleName = `brookesia-ui-studio-v${version}-${platform}`;
  const requestedRoot = path.resolve(opts.outDir ?? releaseRoot);
  fs.mkdirSync(requestedRoot, { recursive: true });
  const root = fs.realpathSync(requestedRoot);
  const outDir = resolveReleaseOutput(root, bundleName);
  const outZip = resolveReleaseOutput(root, `${bundleName}.zip`);
  const sumsPath = resolveReleaseOutput(root, 'SHA256SUMS.txt');
  const buildLockPath = resolveReleaseOutput(root, `${bundleName}.build.lock`);

  return withExclusiveLockFile(
    buildLockPath,
    { waitMs: 180_000, staleMs: 120_000 },
    (refreshBuildLock) => {
      fs.rmSync(outDir, { recursive: true, force: true });
      fs.mkdirSync(outDir, { recursive: true });
      refreshBuildLock();

  // 1. Copy prebuilt frontend + LVGL 9.5 WASM
  fs.cpSync(distDir, path.join(outDir, 'dist'), {
    recursive: true,
    filter: (src) => requireRegularEntry(src, 'dist'),
  });
  refreshBuildLock();

  // 2. Copy zero-dependency Node Studio server, Agent Hub, MCP & Local Workspace FS
  const outBinDir = path.join(outDir, 'bin');
  fs.mkdirSync(outBinDir, { recursive: true });
  for (const file of SERVER_BIN_FILES) {
    const src = path.join(binDir, file);
    if (!fs.existsSync(src)) {
      throw new Error(`[package-offline] Missing required server module: ${src}`);
    }
    const dst = path.join(outBinDir, file);
    fs.copyFileSync(src, dst);
    const srcStat = fs.statSync(src);
    const isExe = (srcStat.mode & 0o111) !== 0 || hasUnixShebang(fs.readFileSync(src));
    try {
      fs.chmodSync(dst, isExe ? 0o755 : 0o644);
    } catch {
      // Windows chmod is a no-op
    }
  }

  // 3. Copy package.json (minimal version metadata) and AI Agent SKILL.md
  fs.writeFileSync(
    path.join(outDir, 'package.json'),
    JSON.stringify(
      {
        name: '@brookesia/ui-studio-portable',
        version,
        type: 'module',
        private: true,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  if (fs.existsSync(skillsDirResolved)) {
    fs.cpSync(skillsDirResolved, path.join(outDir, 'skills'), {
      recursive: true,
      filter: (src) => requireRegularEntry(src, 'skills'),
    });
  }

  // 4. Optional zero-Node bundled runtime (official platform release track)
  const bundledRuntime = nodeSrc !== null;
  if (nodeSrc) {
    const isWinTarget = platform.startsWith('win-');
    const runtimeDir = path.join(outDir, 'runtime');
    fs.mkdirSync(runtimeDir, { recursive: true });
    const nodeDst = path.join(runtimeDir, isWinTarget ? 'node.exe' : 'node');
    fs.copyFileSync(nodeSrc, nodeDst);
    if (!checkRuntimePlatform(nodeDst, platform)) {
      throw new Error(
        `[package-offline] Copied Node binary does not match ${platform}: ${nodeDst}`,
      );
    }
    verifyNodeChecksum(nodeDst, opts.nodeSha256);
    fs.writeFileSync(path.join(runtimeDir, 'LICENSE'), nodeLicense);
    if (!isWinTarget) fs.chmodSync(nodeDst, 0o755);
    if (platform === detectCurrentPlatformTag()) smokeTestBundledNode(nodeDst);
    refreshBuildLock();
  }

  // 5. Platform double-click & terminal launchers
  writeNormalizedLauncher(
    path.join(binDir, 'start-studio.bat'),
    path.join(outDir, 'start-studio.bat'),
    'crlf',
  );
  writeNormalizedLauncher(
    path.join(binDir, 'start-studio.sh'),
    path.join(outDir, 'start-studio.sh'),
    'lf',
  );
  writeNormalizedLauncher(
    path.join(binDir, 'start-studio.command'),
    path.join(outDir, 'start-studio.command'),
    'lf',
  );

  fs.writeFileSync(
    path.join(outDir, 'README.txt'),
    buildOfflineReadme({ version, platform, bundledRuntime }).replace(/\r\n/g, '\n'),
    'utf8',
  );

  // 6. Build versioned ZIP + SHA256 checksum manifest
  const entries = collectFilesRecursive(outDir, bundleName).sort((a, b) =>
    a.relPath.localeCompare(b.relPath),
  );
  const bundledIndex = entries.find(({ relPath }) => relPath === `${bundleName}/dist/index.html`);
  if (!bundledIndex) throw new Error('[package-offline] Missing bundled dist/index.html.');
  const zipBytes = buildZip(entries);
  refreshBuildLock();
  verifyRequiredZipAssets(
    zipBytes,
    bundleName,
    [
      ...REQUIRED_DIST_ASSETS,
      ...listLocalStudioAssets(bundledIndex.data.toString('utf8')),
    ],
    { platform, bundledRuntime },
  );
  writeFileAtomic(outZip, zipBytes, refreshBuildLock);
  refreshBuildLock();

  const sha256 = crypto.createHash('sha256').update(zipBytes).digest('hex');
  updateChecksumsAtomically(sumsPath, path.basename(outZip), sha256, refreshBuildLock);

    return {
      ok: true,
      version,
      platform,
      bundledRuntime,
      offlineDir: outDir,
      offlineZip: outZip,
      checksumFile: sumsPath,
      sha256,
      fileCount: entries.length,
      zipBytes: zipBytes.length,
    };
  });
}

const isDirectEntry = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectEntry) {
  try {
    const result = buildOfflineReleaseBundle();
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
