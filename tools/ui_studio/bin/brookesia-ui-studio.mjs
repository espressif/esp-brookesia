#!/usr/bin/env node
/**
 * Local zero-dependency static server & launcher for Brookesia UI Studio.
 * Serves the pre-built `dist/` bundle (HTML + JS + WASM) on http://127.0.0.1:<port>
 * and opens the system default browser.
 */

import { spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStudioAgentHub } from './studio-agent-hub.mjs';
import { createStudioWorkspaceFsHandler, detectAppProjectContext } from './studio-workspace-fs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

export const REQUIRED_STUDIO_ASSETS = [
  'index.html',
  'wasm/brookesia_gui_wasm.mjs',
  'wasm/brookesia_gui_wasm.wasm',
  'wasm/brookesia_gui_wasm.data',
];

export const STUDIO_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
};

export function formatHttpUrl(host, port) {
  const cleanHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${cleanHost}:${port}/`;
}

export function parseStudioCliArgs(argv) {
  function pathValue(flag, value) {
    if (!value?.trim() || value.trimStart().startsWith('-')) {
      throw new Error(
        `Expected a directory path for ${flag}, got ${JSON.stringify(value) ?? '(missing)'}`,
      );
    }
    return value;
  }
  function optionValue(flag, value) {
    if (!value?.trim() || value.trimStart().startsWith('-')) {
      throw new Error(
        `Expected a value for ${flag}, got ${JSON.stringify(value) ?? '(missing)'}`,
      );
    }
    return value.trim();
  }
  const opts = {
    host: '127.0.0.1',
    port: 5178,
    strictPort: false,
    open: true,
    dir: '',
    project: '',
    mcp: false,
    requirePairingCode: false,
    autoExitIdleMs: 0,
    trustedProxyPeers: '',
    accessToken: '',
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--no-open') {
      opts.open = false;
    } else if (arg === '--strict-port') {
      opts.strictPort = true;
    } else if (arg === '--port' || arg === '-p') {
      const next = argv[++i];
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`Invalid port value: ${next ?? '(missing)'}`);
      }
      opts.port = parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`Invalid port value: ${arg}`);
      }
      opts.port = parsed;
    } else if (arg === '--host') {
      const next = argv[++i]?.trim();
      if (!next) throw new Error('Missing or empty value for --host');
      opts.host = next;
    } else if (arg.startsWith('--host=')) {
      const next = arg.slice('--host='.length).trim();
      if (!next) throw new Error('Missing or empty value for --host');
      opts.host = next;
    } else if (arg === '--dir' || arg === '-d') {
      opts.dir = pathValue('--dir', argv[++i]);
    } else if (arg.startsWith('--dir=')) {
      opts.dir = pathValue('--dir', arg.slice('--dir='.length));
    } else if (arg === '--project') {
      opts.project = pathValue('--project', argv[++i]);
    } else if (arg.startsWith('--project=')) {
      opts.project = pathValue('--project', arg.slice('--project='.length));
    } else if (arg === '--mcp') {
      opts.mcp = true;
    } else if (arg === '--require-pairing-code') {
      opts.requirePairingCode = true;
    } else if (arg === '--trusted-proxy-ips') {
      opts.trustedProxyPeers = optionValue('--trusted-proxy-ips', argv[++i]);
    } else if (arg.startsWith('--trusted-proxy-ips=')) {
      opts.trustedProxyPeers = optionValue(
        '--trusted-proxy-ips',
        arg.slice('--trusted-proxy-ips='.length),
      );
    } else if (arg === '--access-token') {
      opts.accessToken = optionValue('--access-token', argv[++i]);
    } else if (arg.startsWith('--access-token=')) {
      opts.accessToken = optionValue('--access-token', arg.slice('--access-token='.length));
    } else if (arg === '--auto-exit-on-idle') {
      opts.autoExitIdleMs = 30000;
    } else if (arg.startsWith('--auto-exit-on-idle=')) {
      const secs = Number(arg.slice('--auto-exit-on-idle='.length));
      const delay = Math.round(secs * 1000);
      if (!Number.isSafeInteger(delay) || delay <= 0) {
        throw new Error(`Invalid --auto-exit-on-idle seconds: ${arg}`);
      }
      opts.autoExitIdleMs = delay;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

export function resolveStudioDistDir(explicitDir) {
  // Never silently fall back when an explicit directory or env var is specified
  if (explicitDir) {
    return path.resolve(explicitDir);
  }
  if (process.env.BROOKESIA_UI_STUDIO_DIST) {
    return path.resolve(process.env.BROOKESIA_UI_STUDIO_DIST);
  }

  const candidates = [
    path.join(pkgRoot, 'dist'),
    path.resolve(process.cwd(), 'tools/ui_studio/dist'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[0];
}

export function resolveSafeStaticFile(rootDir, urlPathname) {
  let realRoot;
  try {
    realRoot = fs.realpathSync(rootDir);
  } catch {
    return null;
  }

  let relPath = decodeURIComponent(urlPathname || '/');
  if (relPath === '/' || relPath === '') {
    relPath = '/index.html';
  }
  const normalizedRel = relPath.replace(/^\/+/, '');
  const lexicalCandidate = path.resolve(realRoot, normalizedRel);
  const lexicalRel = path.relative(realRoot, lexicalCandidate);
  if (lexicalRel.startsWith('..') || path.isAbsolute(lexicalRel)) {
    return null;
  }

  // Enforce containment after resolving symlinks/junctions so links cannot escape distDir
  let realTarget;
  try {
    realTarget = fs.realpathSync(lexicalCandidate);
  } catch {
    return null;
  }
  const realRel = path.relative(realRoot, realTarget);
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return null;
  }
  try {
    if (!fs.statSync(realTarget).isFile()) {
      return null;
    }
  } catch {
    return null;
  }
  return realTarget;
}

export function openBrowserUrl(url) {
  try {
    if (process.platform === 'win32') {
      // Use absolute trusted System32 rundll32.exe (no cmd.exe shell parsing or CWD binary hijack)
      const systemRoot = process.env.SystemRoot || 'C:\\Windows';
      const rundll = path.join(systemRoot, 'System32', 'rundll32.exe');
      const child = spawn(rundll, ['url.dll,FileProtocolHandler', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => {});
      child.unref();
      return true;
    }
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function isLoopbackBindHost(host) {
  const normalized = String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

export function startStudioStaticServer({
  distDir,
  host = '127.0.0.1',
  port = 5178,
  strictPort = false,
  requirePairingCode = false,
  autoExitIdleMs = 0,
  onIdleExit,
  projectContext,
  trustedProxyPeers,
  accessToken,
}) {
  const cleanHost = String(host || '').trim();
  if (!cleanHost) {
    throw new Error('Bind host must not be empty');
  }
  const loopbackHost = isLoopbackBindHost(cleanHost);
  const effectiveRequirePairingCode = Boolean(requirePairingCode) || !loopbackHost;
  // In explicit non-loopback mode without a reverse proxy, require a pre-shared startup access token
  // (query `?accessToken=` -> HttpOnly SameSite=Strict cookie) before injecting a WS bootstrap token.
  const explicitAccessToken = String(
    accessToken || process.env.BROOKESIA_STUDIO_ACCESS_TOKEN || '',
  ).trim();
  const remoteAccessToken =
    explicitAccessToken ||
    (!loopbackHost ? crypto.randomBytes(16).toString('base64url') : '');
  const matchesRemoteAccessToken = (candidate) => {
    if (!remoteAccessToken || typeof candidate !== 'string' || !candidate) return false;
    const a = Buffer.from(remoteAccessToken, 'utf8');
    const b = Buffer.from(candidate.trim(), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const readCookieValue = (cookieHeader, name) => {
    if (typeof cookieHeader !== 'string' || !cookieHeader) return '';
    for (const part of cookieHeader.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() === name) {
        return part.slice(eq + 1).trim();
      }
    }
    return '';
  };
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port value: ${port}`);
  }

  const resolvedDist = path.resolve(distDir);
  if (!fs.existsSync(resolvedDist) || !fs.statSync(resolvedDist).isDirectory()) {
    throw new Error(
      `UI Studio dist directory not found: ${resolvedDist}\n` +
        `Run "pnpm run build" inside tools/ui_studio first, or pass --dir <path-to-dist>.`,
    );
  }
  const realDist = fs.realpathSync(resolvedDist);
  const missingAssets = REQUIRED_STUDIO_ASSETS.filter(
    (rel) => !fs.existsSync(path.join(realDist, rel)),
  );
  if (missingAssets.length > 0) {
    throw new Error(
      `UI Studio build at ${realDist} is incomplete (missing: ${missingAssets.join(', ')}).\n` +
        `Run "pnpm run build:wasm && pnpm run build" inside tools/ui_studio.`,
    );
  }

  const createServer = () => {
    const agentHub = createStudioAgentHub({
      requirePairingCode: effectiveRequirePairingCode,
      autoExitIdleMs,
      onIdleExit,
      ...(trustedProxyPeers ? { trustedProxyPeers } : {}),
    });
    const workspaceFs = createStudioWorkspaceFsHandler({
      allowLocalFs: loopbackHost,
      defaultRootDir: projectContext?.defaultRootDir,
      startupProjectDir: projectContext?.startupProjectDir,
      startupProjectKind: projectContext?.startupProjectKind,
      appProjectRoot: projectContext?.appProjectRoot,
    });
    const srv = http.createServer((req, res) => {
      if (workspaceFs.handleHttpRequest(req, res)) {
        return;
      }
      if (agentHub.handleHttpRequest(req, res)) {
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let target;
      try {
        // Parse against a host-independent base so IPv6/non-standard hosts never trigger URL errors
        const reqUrl = new URL(req.url || '/', 'http://localhost');
        target = resolveSafeStaticFile(realDist, reqUrl.pathname);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (!target) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(target).toLowerCase();
      const headers = {
        'Content-Type': STUDIO_MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
      };
      if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        res.end();
        return;
      }

      const isIndexHtml = target === path.join(realDist, 'index.html');
      if (isIndexHtml && (!loopbackHost || agentHub.hasTrustedProxyHeader(req))) {
        try {
          const rawHtml = fs.readFileSync(target, 'utf8');
          const reqUrl = new URL(req.url || '/', 'http://localhost');
          const queryAccess = reqUrl.searchParams.get('accessToken') || '';
          const cookieAccess = readCookieValue(req.headers.cookie, 'brookesia_studio_access');
          const viaTrustedProxy = agentHub.hasTrustedProxyHeader(req);
          // If an explicit access token is configured, require it even behind a proxy to prevent anonymous floods.
          const remoteAuthorized = explicitAccessToken
            ? matchesRemoteAccessToken(queryAccess) || matchesRemoteAccessToken(cookieAccess)
            : viaTrustedProxy ||
              matchesRemoteAccessToken(queryAccess) ||
              matchesRemoteAccessToken(cookieAccess);
          const wsToken = remoteAuthorized ? agentHub.issueWsBootstrapToken(req) : null;
          const respHeaders = { ...headers };
          if (matchesRemoteAccessToken(queryAccess)) {
            respHeaders['Set-Cookie'] =
              `brookesia_studio_access=${remoteAccessToken}; HttpOnly; SameSite=Strict; Path=/`;
          }
          const injectedHtml = wsToken
            ? (() => {
                const metaTag = `<meta name="studio-ws-bootstrap" content="${wsToken}" />`;
                return rawHtml.includes('</head>')
                  ? rawHtml.replace('</head>', `    ${metaTag}\n  </head>`)
                  : `${metaTag}\n${rawHtml}`;
              })()
            : rawHtml;
          res.writeHead(200, respHeaders);
          res.end(injectedHtml);
        } catch {
          if (!res.headersSent) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
          }
        }
        return;
      }

      const stream = fs.createReadStream(target);
      stream.once('open', () => {
        res.writeHead(200, headers);
        stream.pipe(res);
      });
      stream.once('error', () => {
        if (!res.headersSent) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
        } else {
          res.destroy();
        }
      });
    });
    agentHub.attachServer(srv, { rejectUnknownUpgrades: true });
    return { srv, agentHub };
  };

  const maxAttempts = strictPort || port === 0 ? 1 : 20;
  return new Promise((resolve, reject) => {
    let attempt = 0;

    const tryListen = (candidatePort) => {
      const { srv: server, agentHub } = createServer();
      server.once('error', (err) => {
        if (
          err &&
          err.code === 'EADDRINUSE' &&
          attempt + 1 < maxAttempts &&
          candidatePort + 1 <= 65535
        ) {
          attempt += 1;
          tryListen(candidatePort + 1);
          return;
        }
        reject(err);
      });
      server.listen(candidatePort, cleanHost, () => {
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : candidatePort;
        const url = formatHttpUrl(cleanHost, actualPort);
        resolve({
          server,
          host: cleanHost,
          port: actualPort,
          url,
          distDir: realDist,
          agentHub,
          ...(remoteAccessToken ? { remoteAccessToken } : {}),
        });
      });
    };

    tryListen(port);
  });
}

function printHelp() {
  console.log(`Usage: brookesia-ui-studio [options]

Launch Brookesia UI Studio locally in your browser (offline, no cloud required).

Options:
  -p, --port <number>          Local HTTP port (default: 5178; auto-increments if busy)
      --strict-port            Fail instead of picking the next port if --port is busy
      --host <host>            Bind host (default: 127.0.0.1)
  -d, --dir <path>             Path to built UI Studio dist/ directory
      --project <path>         Open a Studio workspace, Runtime directory, or Brookesia app
      --no-open                Start server without automatically opening a browser
      --require-pairing-code     Always require 6-character pairing code for MCP/RPC access
      --access-token <token>     Pre-shared access token for non-loopback --host browser sessions
      --trusted-proxy-ips <list> Comma-separated proxy IPs/IPv4 CIDRs allowed with TRUST_PROXY
      --auto-exit-on-idle[=sec]  Auto-stop after the last browser tab disconnects AND no MCP Agent
                                 is active for <sec> seconds (default: off; 30s when flag set)
      --mcp                      Run as a stdio MCP server bridged to UI Studio
  -h, --help                     Show this help message
`);
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const opts = parseStudioCliArgs(rawArgs);
  if (opts.help) {
    printHelp();
    return;
  }

  const explicitContext = opts.project && detectAppProjectContext(process.cwd(), opts.project);
  if (opts.mcp) {
    const { runStudioMcpServer } = await import('./brookesia-ui-studio-mcp.mjs');
    const hasExplicitHost = rawArgs.some((a) => a === '--host' || a.startsWith('--host='));
    const hasExplicitPort = rawArgs.some(
      (a) => a === '-p' || a === '--port' || a.startsWith('--port='),
    );
    const hasNoOpen = rawArgs.includes('--no-open');
    await runStudioMcpServer({
      ...(hasExplicitHost ? { host: opts.host } : {}),
      ...(hasExplicitPort ? { port: opts.port } : {}),
      ...(hasNoOpen ? { autoOpen: false } : {}),
      strictPort: opts.strictPort,
      dir: opts.dir,
      requirePairingCode: opts.requirePairingCode,
      project: opts.project,
      trustedProxyPeers: opts.trustedProxyPeers || undefined,
      accessToken: opts.accessToken || undefined,
      autoExitIdleMs: opts.autoExitIdleMs || undefined,
    });
    return;
  }

  const envAutoExitMs = Math.round(Number(process.env.BROOKESIA_STUDIO_AUTO_EXIT_IDLE_MS));
  const effectiveAutoExitIdleMs =
    opts.autoExitIdleMs > 0
      ? opts.autoExitIdleMs
      : Number.isSafeInteger(envAutoExitMs) && envAutoExitMs > 0
        ? envAutoExitMs
        : 0;

  let shutdown = () => {};
  const distDir = resolveStudioDistDir(opts.dir);
  const projectContext = explicitContext || detectAppProjectContext();
  const { server, url, agentHub, remoteAccessToken } = await startStudioStaticServer({
    distDir,
    host: opts.host,
    port: opts.port,
    strictPort: opts.strictPort,
    requirePairingCode: opts.requirePairingCode,
    autoExitIdleMs: effectiveAutoExitIdleMs,
    trustedProxyPeers: opts.trustedProxyPeers || undefined,
    accessToken: opts.accessToken || undefined,
    projectContext,
    onIdleExit: () => {
      console.log(
        '\n  [brookesia-ui-studio] All browser tabs closed and no MCP Agent active. Stopping.',
      );
      shutdown();
    },
  });

  const launchUrl = remoteAccessToken
    ? `${url}?accessToken=${encodeURIComponent(remoteAccessToken)}`
    : url;

  console.log('');
  console.log('  Brookesia UI Studio (Local)');
  console.log(`  URL:   ${launchUrl}`);
  console.log(`  MCP:   ${url}mcp`);
  if (remoteAccessToken) {
    console.log(
      '  Note:  Non-loopback bind requires the accessToken URL above for browser WS bootstrap.',
    );
  }
  if (
    opts.requirePairingCode ||
    !isLoopbackBindHost(opts.host) ||
    process.env.BROOKESIA_STUDIO_REQUIRE_PAIRING_CODE === '1' ||
    process.env.BROOKESIA_STUDIO_REQUIRE_PAIRING_CODE === 'true'
  ) {
    console.log(
      '  Auth:  6-character pairing code enabled (copy from top-right Agent panel in Studio)',
    );
  }
  console.log(`  Files: ${distDir}`);
  if (effectiveAutoExitIdleMs > 0) {
    console.log(
      `  Exit:  Close this window / Ctrl+C, or auto-stops ${Math.round(effectiveAutoExitIdleMs / 1000)}s after last tab & Agent disconnect.`,
    );
  } else {
    console.log(
      '  Exit:  Close this window or press Ctrl+C to stop. Closing the browser tab does NOT stop Studio.',
    );
  }
  console.log('');

  if (opts.open) {
    openBrowserUrl(launchUrl);
  }

  let shuttingDown = false;
  shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    agentHub.closeAll();
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Resolve symlinks on both paths so POSIX npm bin symlinks execute main() reliably
const isDirectEntry = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectEntry) {
  main().catch((err) => {
    console.error(`[brookesia-ui-studio] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
