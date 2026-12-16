#!/usr/bin/env node
/**
 * Brookesia UI Studio — Stdio MCP Server (`JSON-RPC 2.0`)
 *
 * Bridges local stdio MCP clients (Cursor, Claude Desktop, ChatGPT Desktop, Codex CLI)
 * to a live Brookesia UI Studio canvas (local or remote via `BROOKESIA_STUDIO_URL`).
 *
 * Note: For zero-install / URL-based MCP clients, UI Studio's server also exposes
 * standard Streamable HTTP MCP directly at `http://127.0.0.1:5178/mcp` (or `https://<host>/mcp?code=XXXXXX`).
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  formatHttpUrl,
  openBrowserUrl,
  resolveStudioDistDir,
  startStudioStaticServer,
} from './brookesia-ui-studio.mjs';
import { detectAppProjectContext } from './studio-workspace-fs.mjs';
import {
  formatMcpToolResult,
  mapStudioToolToRpc,
  rpcCommitDetails,
  STUDIO_COMMIT_GRACE_MS,
  STUDIO_MCP_INSTRUCTIONS,
  STUDIO_MCP_RESOURCES,
  STUDIO_MCP_TOOLS,
  STUDIO_PKG_VERSION,
  tracksWorkspaceCommit,
} from './studio-mcp-schema.mjs';

export { STUDIO_MCP_RESOURCES, STUDIO_MCP_TOOLS };

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const SCHEME_WITHOUT_SLASHES_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\/\/)/;

function hasAmbiguousCredentialsInUrl(rawUrl, parsed) {
  if (!parsed.username && !parsed.password) return false;
  // Detect unencoded '?' or '#' inside a password that caused WHATWG URL parsing to split
  // the real `@host` into search/hash (e.g. `http://alice:p@ssw0rd?x=1@127.0.0.1/`),
  // while allowing legitimate URLs whose path/query/fragment contain '@'
  // (e.g. `/@me`, `/?@handle`, `/?email=a@b.com`, `/#section@1`, `#section@1`).
  const clean = String(rawUrl || '').trim();
  const schemeEnd = clean.indexOf('://');
  if (schemeEnd < 0) return true;
  const afterScheme = clean.slice(schemeEnd + 3);
  const slashIdx = afterScheme.indexOf('/');
  const qIdx = afterScheme.indexOf('?');
  const hIdx = afterScheme.indexOf('#');
  const firstTailIdx = Math.min(
    qIdx < 0 ? Infinity : qIdx,
    hIdx < 0 ? Infinity : hIdx,
  );
  // If a path '/' appears before '?' and '#', the authority boundary is unambiguous.
  if (slashIdx >= 0 && slashIdx < firstTailIdx) {
    return false;
  }
  const tail = `${parsed.search}${parsed.hash}`;
  if (!tail || !tail.includes('@')) return false;
  // No '/' before '?'/'#' AND '@' appears in search/hash: reject if it looks like a split host
  // (e.g. `@127.0.0.1/`, `@host:port`, bare single-token password promoted to hostname, or `@domain.tld`).
  if (/@[^/?#\s]+(?:\/|:\d{1,5}(?:$|[/?#]))/.test(tail)) return true;
  const host = parsed.hostname || '';
  if (!parsed.port && host !== 'localhost' && !host.includes('.') && !host.startsWith('[')) {
    return true;
  }
  return /^[?#][^=&]*@[^/?#\s]+\.[^/?#\s]+/.test(tail);
}

function hasEncodedOrRawCredentialPattern(text) {
  let candidate = String(text || '');
  if (/[^/]+:[^/]*@/.test(candidate)) return true;
  try {
    const decoded = decodeURIComponent(candidate);
    if (/[^/]+:[^/]*@/.test(decoded)) return true;
  } catch {
    // Also catch mixed/partial percent-encoding such as `alice%3Asecret%40host` or broken `%zz`.
    if (/(?:%3a|:)[^/?#]*(?:%40|@)/i.test(candidate)) return true;
  }
  return false;
}

function redactRedirectLocation(rawLocation, baseUrl) {
  const clean = String(rawLocation || '').trim();
  if (!clean || SCHEME_WITHOUT_SLASHES_RE.test(clean) || /@|%40/i.test(clean)) {
    return '<redacted-location>';
  }
  try {
    const parsed = baseUrl ? new URL(clean, baseUrl) : new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '<redacted-location>';
    }
    // Emit only scheme + host[:port] for safe redirect targets (zero userinfo/path/query/hash).
    return parsed.origin;
  } catch {
    return '<redacted-location>';
  }
}

function redactUrlCredentials(rawUrl, baseUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (SCHEME_WITHOUT_SLASHES_RE.test(clean)) {
    return '<redacted-url>';
  }
  try {
    const parsed = baseUrl ? new URL(clean, baseUrl) : new URL(clean);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      hasAmbiguousCredentialsInUrl(clean, parsed)
    ) {
      return '<redacted-url>';
    }
    parsed.username = '';
    parsed.password = '';
    // Strip query and fragment unconditionally in error/log URLs so no secret parameter
    // (jwt, bearer, apiKey, semicolon-embedded token, nested credential URL, or #token) can ever echo.
    parsed.search = '';
    parsed.hash = '';
    if (hasEncodedOrRawCredentialPattern(parsed.pathname)) {
      return `${parsed.origin}/<redacted-path>`;
    }
    return parsed.toString();
  } catch {
    return '<redacted-url>';
  }
}

async function fetchJsonWithTimeout(url, init = {}, timeoutMs = 2500, reportRefusal = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, redirect: 'manual', signal: controller.signal });
    if (res.status >= 300 && res.status < 400) {
      const safeUrl = redactUrlCredentials(url);
      const rawLocation = res.headers.get('location') || '';
      const safeLocation = rawLocation ? redactRedirectLocation(rawLocation, url) : '';
      return {
        ok: false,
        status: res.status,
        redirectError: `Refusing to follow HTTP ${res.status} redirect from ${safeUrl}${safeLocation ? ` to ${safeLocation}` : ''} to prevent leaking Studio pairing credentials. Configure the final Studio URL directly.`,
        data: null,
      };
    }
    const data = await res.json().catch(() => null);
    return {
      ok: res.ok,
      status: res.status,
      retryAfter: res.headers.get('retry-after') || '',
      data,
    };
  } catch (error) {
    if (reportRefusal && error?.cause?.code === 'ECONNREFUSED') throw error;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createStudioMcpRuntime(cfg = {}) {
  const host = cfg.host || process.env.BROOKESIA_STUDIO_HOST || '127.0.0.1';
  const defaultPort = Number(cfg.port || process.env.BROOKESIA_STUDIO_PORT || 5178);
  const strictPort = Boolean(cfg.strictPort);
  const autoOpen =
    cfg.autoOpen !== undefined
      ? Boolean(cfg.autoOpen)
      : process.env.BROOKESIA_STUDIO_NO_OPEN !== '1';
  const requirePairingCode =
    Boolean(cfg.requirePairingCode) ||
    process.env.BROOKESIA_STUDIO_REQUIRE_PAIRING_CODE === '1' ||
    process.env.BROOKESIA_STUDIO_REQUIRE_PAIRING_CODE === 'true';
  const explicitDir = cfg.dir || process.env.BROOKESIA_UI_STUDIO_DIST || '';
  const project = cfg.project || '';
  const requestedIdleMs =
    cfg.autoExitIdleMs ?? Math.round(Number(process.env.BROOKESIA_STUDIO_AUTO_EXIT_IDLE_MS));
  const autoExitIdleMs =
    Number.isSafeInteger(requestedIdleMs) && requestedIdleMs > 0 ? requestedIdleMs : 0;
  const rawExplicitUrl = (cfg.studioUrl || process.env.BROOKESIA_STUDIO_URL || '').trim();
  let explicitUrl = '';
  let explicitUrlError = null;
  let codeFromExplicitUrl = '';
  let explicitAuthHeader = '';
  if (rawExplicitUrl) {
    try {
      if (SCHEME_WITHOUT_SLASHES_RE.test(rawExplicitUrl)) {
        throw new Error('URL must use the http:// or https:// scheme');
      }
      const parsedExplicit = new URL(rawExplicitUrl);
      if (parsedExplicit.protocol !== 'http:' && parsedExplicit.protocol !== 'https:') {
        throw new Error('URL must use the http:// or https:// scheme');
      }
      if (hasAmbiguousCredentialsInUrl(rawExplicitUrl, parsedExplicit)) {
        throw new Error('Unencoded special characters in URL credentials');
      }
      codeFromExplicitUrl = (
        parsedExplicit.searchParams.get('code') ||
        parsedExplicit.searchParams.get('sessionCode') ||
        ''
      ).trim();
      if (parsedExplicit.username || parsedExplicit.password) {
        let user;
        let pass;
        try {
          user = decodeURIComponent(parsedExplicit.username);
          pass = decodeURIComponent(parsedExplicit.password);
        } catch {
          throw new Error('Malformed percent-encoding in URL credentials');
        }
        explicitAuthHeader = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
        parsedExplicit.username = '';
        parsedExplicit.password = '';
      }
      parsedExplicit.search = '';
      parsedExplicit.hash = '';
      // Strip trailing /mcp if user pasted the Streamable HTTP MCP URL into BROOKESIA_STUDIO_URL
      parsedExplicit.pathname = parsedExplicit.pathname.replace(/\/mcp\/?$/, '');
      explicitUrl = parsedExplicit.toString().replace(/\/+$/, '');
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      // Never echo rawExplicitUrl in validation errors so malformed credentials or nested secrets cannot leak.
      explicitUrlError = new Error(
        `Invalid BROOKESIA_STUDIO_URL: ${detail}. Provide a valid http(s):// URL (percent-encode special characters in credentials).`,
      );
    }
  }
  const authHeadersForBase = (baseUrl) =>
    explicitAuthHeader && explicitUrl && baseUrl === explicitUrl
      ? { Authorization: explicitAuthHeader }
      : {};
  const defaultSessionCode = (
    cfg.sessionCode ||
    process.env.BROOKESIA_STUDIO_CODE ||
    codeFromExplicitUrl ||
    ''
  ).trim();

  const stdioClientId = crypto.randomUUID();
  const stdioLeaseHeaders = { 'X-Studio-Stdio-Session': stdioClientId };
  const stdioLeaseTimers = new Map();

  function trackStdioLease(baseUrl) {
    if (stdioLeaseTimers.has(baseUrl)) return;
    const timer = setInterval(() => {
      void fetchJsonWithTimeout(
        `${baseUrl}/__studio_agent/stdio`,
        { method: 'POST', headers: { ...stdioLeaseHeaders, ...authHeadersForBase(baseUrl) } },
        1500,
      );
    }, 10000);
    timer.unref();
    stdioLeaseTimers.set(baseUrl, timer);
  }
  const inflightJsonRpcUrls = new Map();
  const cancelledJsonRpcIds = new Set();
  let ownedServer = null;
  const reportedExistingServers = new Set();
  let startServerPromise = null;
  const defaultBaseUrl = formatHttpUrl(host, defaultPort).replace(/\/$/, '');
  const ipv6BaseUrl =
    !explicitUrl && host === '127.0.0.1' ? formatHttpUrl('::1', defaultPort).slice(0, -1) : '';
  let activeBaseUrl = explicitUrl || defaultBaseUrl;
  let lastAutoOpenAt = 0;
  const session = { boundSessionId: '', boundBaseUrl: '', dispatchSeq: 0, boundSeq: 0 };

  function boundStudioUnreachable(baseUrl) {
    return new Error(
      `The bound Brookesia UI Studio instance at ${redactUrlCredentials(baseUrl)} is unreachable. Reconnect it or restart the MCP server with the intended Studio URL.`,
    );
  }

  function getRequestKey(id) {
    return typeof id === 'string' || typeof id === 'number' ? `${typeof id}:${id}` : '';
  }

  async function probeStatus(baseUrl, sessionCode = '', reportRefusal = false) {
    const headers = {
      ...authHeadersForBase(baseUrl),
      ...(sessionCode ? { 'X-Studio-Pairing-Code': sessionCode } : {}),
    };
    const resp = await fetchJsonWithTimeout(
      `${baseUrl}/__studio_agent/status`,
      { headers },
      1500,
      reportRefusal,
    );
    if (!resp) return null;
    if (resp.redirectError) {
      throw new Error(resp.redirectError);
    }
    if (resp.status === 429) {
      const safeBase = redactUrlCredentials(baseUrl);
      throw new Error(
        resp.data?.error ||
          `Too many invalid pairing code attempts at ${safeBase}. Retry after ${resp.retryAfter || '60'}s.`,
      );
    }
    const status = resp.data;
    if (resp.ok && status && status.ok === true && Array.isArray(status.sessions)) {
      return status;
    }
    return null;
  }

  let shuttingDown = false;

  async function closeOwnedServer() {
    const started = ownedServer;
    if (!started) return;
    ownedServer = null;
    const url = started.url.replace(/\/$/, '');
    clearInterval(stdioLeaseTimers.get(url));
    stdioLeaseTimers.delete(url);
    if (session.boundBaseUrl === url) {
      session.boundBaseUrl = '';
      session.boundSessionId = '';
    }
    activeBaseUrl = explicitUrl || defaultBaseUrl;
    started.agentHub?.closeAll?.();
    await new Promise((resolve) => {
      started.server.close(() => resolve());
      started.server.closeAllConnections?.();
    });
  }

  async function ensureLocalServerStarted() {
    if (shuttingDown) {
      throw new Error('UI Studio MCP server is shutting down');
    }
    if (ownedServer) return { started: ownedServer, openedBrowser: false };
    if (startServerPromise) {
      const started = await startServerPromise;
      return { started, openedBrowser: false };
    }

    let openedBrowser = false;
    startServerPromise = (async () => {
      if (shuttingDown) return null;
      const distDir = resolveStudioDistDir(explicitDir);
      if (!fs.existsSync(path.join(distDir, 'index.html'))) {
        if (explicitDir) {
          throw new Error(
            `Explicit UI Studio --dir '${distDir}' does not contain a built index.html.`,
          );
        }
        return null;
      }
      try {
        const projectContext = cfg.resolveProjectContext
          ? await cfg.resolveProjectContext(detectAppProjectContext)
          : detectAppProjectContext(process.cwd(), project);
        if (shuttingDown) return null;
        const started = await startStudioStaticServer({
          distDir,
          host,
          port: defaultPort,
          strictPort,
          requirePairingCode,
          trustedProxyPeers: cfg.trustedProxyPeers,
          accessToken: cfg.accessToken,
          projectContext,
          autoExitIdleMs,
          onIdleExit: () => {
            process.stderr.write('[brookesia-ui-studio-mcp] Stopping idle Studio HTTP server.\n');
            void closeOwnedServer();
          },
        });
        if (shuttingDown) {
          started.agentHub?.closeAll?.();
          await new Promise((resolve) => {
            started.server.close(() => resolve());
            started.server.closeAllConnections?.();
          });
          return null;
        }
        ownedServer = started;
        activeBaseUrl = started.url.replace(/\/$/, '');
        if (autoOpen && !shuttingDown) {
          const openTarget = started.remoteAccessToken
            ? `${started.url}?accessToken=${encodeURIComponent(started.remoteAccessToken)}`
            : started.url;
          openBrowserUrl(openTarget);
          openedBrowser = true;
          lastAutoOpenAt = Date.now();
        }
        return started;
      } catch (err) {
        process.stderr.write(
          `[brookesia-ui-studio-mcp] Auto-start server note: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        if (strictPort) {
          throw err;
        }
        return null;
      }
    })();

    try {
      const started = await startServerPromise;
      return { started, openedBrowser };
    } finally {
      startServerPromise = null;
    }
  }

  async function ensureConnectedStudioReady(sessionCode = '', waitMs = 12000, isCancelled = null) {
    if (explicitUrlError) {
      throw explicitUrlError;
    }
    if (shuttingDown || isCancelled?.()) {
      throw new Error('UI Studio MCP request was cancelled by client');
    }
    let baseUrl = session.boundBaseUrl || activeBaseUrl;
    const canTryIPv6 = Boolean(
      ipv6BaseUrl && !session.boundBaseUrl && !ownedServer && baseUrl === defaultBaseUrl,
    );
    let status = await probeStatus(baseUrl, sessionCode, canTryIPv6).catch(async (error) => {
      if (!canTryIPv6 || error?.cause?.code !== 'ECONNREFUSED') throw error;
      if (session.boundBaseUrl) throw boundStudioUnreachable(session.boundBaseUrl);
      if (shuttingDown || isCancelled?.()) return null;
      const alternateStatus = await probeStatus(ipv6BaseUrl, sessionCode);
      if (alternateStatus) baseUrl = activeBaseUrl = ipv6BaseUrl;
      return alternateStatus;
    });
    if (shuttingDown || isCancelled?.()) {
      throw new Error('UI Studio MCP request was cancelled by client');
    }
    let openedBrowserJustNow = false;

    // Only auto-start a local server when targeting local loopback (never when explicit remote URL is set)
    if (!status && !session.boundBaseUrl && !ownedServer && !explicitUrl) {
      const boot = await ensureLocalServerStarted();
      if (shuttingDown || isCancelled?.()) {
        throw new Error('UI Studio MCP request was cancelled by client');
      }
      openedBrowserJustNow = boot.openedBrowser;
      if (boot.started) {
        baseUrl = boot.started.url.replace(/\/$/, '');
        status = await probeStatus(baseUrl, sessionCode);
      }
    }
    if (shuttingDown || isCancelled?.()) {
      throw new Error('UI Studio MCP request was cancelled by client');
    }

    const safeBaseUrl = redactUrlCredentials(baseUrl);

    if (!status) {
      if (session.boundBaseUrl) throw boundStudioUnreachable(session.boundBaseUrl);
      throw new Error(
        `Brookesia UI Studio server is not reachable at ${safeBaseUrl}. Start it with the Studio launcher (e.g. "node tools/ui_studio/bin/brookesia-ui-studio.mjs") or set BROOKESIA_STUDIO_URL, and open ${safeBaseUrl}/ in your browser.`,
      );
    }

    if (!ownedServer && (project || autoExitIdleMs) && !reportedExistingServers.has(baseUrl)) {
      reportedExistingServers.add(baseUrl);
      const flags = [project && '--project', autoExitIdleMs && '--auto-exit-on-idle'].filter(
        Boolean,
      );
      process.stderr.write(
        `[brookesia-ui-studio-mcp] Connected to existing Studio at ${safeBaseUrl}. ${flags.join(' and ')} only apply when starting the Studio HTTP server. Restart it with those options to apply them.\n`,
      );
    }
    if (requirePairingCode && status.requirePairingCode !== true) {
      throw new Error(
        `Existing Brookesia UI Studio server at ${safeBaseUrl} does not enforce --require-pairing-code. Restart it with --require-pairing-code (or BROOKESIA_STUDIO_REQUIRE_PAIRING_CODE=1) before connecting.`,
      );
    }

    if (status.requirePairingCode && !sessionCode) {
      throw new Error(
        `Remote UI Studio at ${safeBaseUrl} requires a 6-character pairing code. Pass sessionCode (or set BROOKESIA_STUDIO_CODE) from UI Studio's Agent panel.`,
      );
    }

    // Fail fast on invalid/expired pairing code instead of polling every 250ms and exhausting rate limits
    if (status.requirePairingCode && sessionCode && status.matched === false) {
      if (status.expired) {
        throw new Error(
          `The provided pairing code has expired at ${safeBaseUrl}. Click Refresh in UI Studio's Agent panel and retry with the new 6-character code.`,
        );
      }
      throw new Error(
        `The provided pairing code did not match any active browser tab at ${safeBaseUrl}. Check the 6-character code in UI Studio's Agent panel and retry.`,
      );
    }

    if (
      !explicitUrl &&
      !session.boundBaseUrl &&
      !status.requirePairingCode &&
      status.sessions.length === 0 &&
      autoOpen &&
      !openedBrowserJustNow &&
      Date.now() - lastAutoOpenAt > 15000
    ) {
      openBrowserUrl(`${baseUrl}/`);
      lastAutoOpenAt = Date.now();
    }

    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (shuttingDown || isCancelled?.()) {
        throw new Error('UI Studio MCP request was cancelled by client');
      }
      const readySession = status.sessions.find((s) => s.kernelStatus === 'ready');
      if (readySession) {
        return { baseUrl, status };
      }
      await sleep(250);
      if (shuttingDown || isCancelled?.()) {
        throw new Error('UI Studio MCP request was cancelled by client');
      }
      const next = await probeStatus(baseUrl, sessionCode);
      if (shuttingDown || isCancelled?.()) {
        throw new Error('UI Studio MCP request was cancelled by client');
      }
      if (next) {
        status = next;
        if (status.requirePairingCode && sessionCode && status.matched === false) {
          throw new Error(
            `The provided pairing code is no longer active at ${safeBaseUrl}. Check UI Studio's Agent panel for the current code.`,
          );
        }
      }
    }

    if (shuttingDown || isCancelled?.()) {
      throw new Error('UI Studio MCP request was cancelled by client');
    }
    if (status.sessions.length > 0) {
      return { baseUrl, status };
    }

    throw new Error(
      `Brookesia UI Studio server is running at ${safeBaseUrl}/, but no browser tab is connected yet. Please open ${safeBaseUrl}/ in Chrome/Edge so the LVGL 9.5 WASM canvas is live.`,
    );
  }

  async function callBrowserRpc(method, params = {}, opts = {}) {
    const isCancelled = typeof opts.isCancelled === 'function' ? opts.isCancelled : null;
    if (shuttingDown || isCancelled?.()) {
      throw new Error('UI Studio MCP request was cancelled by client');
    }
    const sessionCode = opts.sessionCode || defaultSessionCode;
    const timeoutMs = opts.timeoutMs || 25000;
    const reqSeq = ++session.dispatchSeq;
    const { baseUrl } = await ensureConnectedStudioReady(
      sessionCode,
      15000,
      () => shuttingDown || Boolean(isCancelled?.()),
    );
    if (shuttingDown || isCancelled?.()) {
      throw new Error('UI Studio MCP request was cancelled by client');
    }
    if (session.boundBaseUrl && session.boundBaseUrl !== baseUrl) {
      throw new Error(
        'UI Studio discovery already bound another address. Retry on the bound Studio.',
      );
    }
    const hasExplicitTarget = Boolean(
      sessionCode || (typeof opts.sessionId === 'string' && opts.sessionId.trim()),
    );
    if (shuttingDown || isCancelled?.()) {
      throw new Error('UI Studio MCP request was cancelled by client');
    }
    if (opts.requestKey) inflightJsonRpcUrls.set(opts.requestKey, baseUrl);
    trackStdioLease(baseUrl);
    const tracksCommit = tracksWorkspaceCommit(method);
    const unconfirmed = (error) =>
      tracksCommit ? Object.assign(error, { commitStatus: 'unknown' }) : error;
    const resp = await fetchJsonWithTimeout(
      `${baseUrl}/__studio_agent/rpc`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeadersForBase(baseUrl) },
        body: JSON.stringify({
          method,
          params,
          sessionId: opts.sessionId,
          boundSessionId: hasExplicitTarget ? undefined : session.boundSessionId || undefined,
          requireExplicitMultiTabTarget: true,
          sessionCode: sessionCode || undefined,
          cancelKey: opts.cancelKey,
          stdioSessionId: stdioClientId,
          timeoutMs,
        }),
      },
      timeoutMs + (tracksCommit ? STUDIO_COMMIT_GRACE_MS : 0) + 2000,
    );
    const safeRpcBase = redactUrlCredentials(baseUrl);
    if (!resp) {
      if (session.boundBaseUrl === baseUrl) throw unconfirmed(boundStudioUnreachable(baseUrl));
      throw unconfirmed(
        new Error(`Failed to reach UI Studio RPC endpoint at ${safeRpcBase}/__studio_agent/rpc`),
      );
    }
    if (resp.redirectError) {
      throw new Error(resp.redirectError);
    }
    if (resp.status === 429) {
      throw new Error(
        resp.data?.error ||
          `Rate limited at ${safeRpcBase}/__studio_agent/rpc. Retry after ${resp.retryAfter || '60'}s.`,
      );
    }
    const res = resp.data;
    if (!res) {
      throw unconfirmed(
        new Error(
          `Invalid response (HTTP ${resp.status}) from UI Studio RPC endpoint at ${safeRpcBase}/__studio_agent/rpc`,
        ),
      );
    }
    if (res.ok === false) {
      throw Object.assign(new Error(res.error || 'UI Studio RPC returned an error'), rpcCommitDetails(res));
    }
    const innerFailed = res.result && typeof res.result === 'object' && res.result.ok === false;
    if (
      !innerFailed &&
      reqSeq >= session.boundSeq &&
      (!session.boundBaseUrl || session.boundBaseUrl === baseUrl) &&
      (hasExplicitTarget || !session.boundSessionId) &&
      typeof res.sessionId === 'string' &&
      res.sessionId
    ) {
      session.boundSessionId = res.sessionId;
      session.boundBaseUrl = baseUrl;
      session.boundSeq = reqSeq;
    }
    return res.result;
  }

  async function handleToolCall(name, args = {}, rpcMeta = {}) {
    const mapped = mapStudioToolToRpc(name, args);
    if (!mapped) {
      throw new Error(`Unknown tool: ${name}`);
    }
    const reqKey = getRequestKey(rpcMeta.jsonRpcRequestId);
    if (reqKey) inflightJsonRpcUrls.set(reqKey, '');
    try {
      const result = await callBrowserRpc(mapped.method, mapped.params, {
        sessionId: args.sessionId,
        sessionCode: args.sessionCode || args.pairingCode,
        timeoutMs: mapped.timeoutMs,
        requestKey: reqKey,
        cancelKey: reqKey ? `${stdioClientId}:${reqKey}` : undefined,
        isCancelled: () => shuttingDown || Boolean(reqKey && cancelledJsonRpcIds.has(reqKey)),
      });
      return formatMcpToolResult(result);
    } catch (error) {
      // Only an explicitly undispatched call is known to have made no changes.
      if (
        error instanceof Error &&
        tracksWorkspaceCommit(mapped.method) &&
        reqKey &&
        inflightJsonRpcUrls.get(reqKey) === ''
      ) {
        error.alreadyCommitted = false;
      }
      throw error;
    } finally {
      if (reqKey) {
        inflightJsonRpcUrls.delete(reqKey);
        cancelledJsonRpcIds.delete(reqKey);
      }
    }
  }

  async function handleSingleRpcMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32600,
          message: 'Invalid Request: expected a JSON-RPC request object.',
        },
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    if (typeof message.method !== 'string' || !message.method) {
      return {
        jsonrpc: '2.0',
        id: hasId ? message.id : null,
        error: {
          code: -32600,
          message: 'Invalid Request: missing string method.',
        },
      };
    }

    if (!hasId) {
      if (
        message.method === 'notifications/cancelled' &&
        message.params &&
        Object.prototype.hasOwnProperty.call(message.params, 'requestId')
      ) {
        const reqKey = getRequestKey(message.params.requestId);
        if (!reqKey) return null;
        if (!inflightJsonRpcUrls.has(reqKey)) return null;
        cancelledJsonRpcIds.add(reqKey);
        const baseUrl = inflightJsonRpcUrls.get(reqKey);
        if (!baseUrl) return null;
        const cancelKey = `${stdioClientId}:${reqKey}`;
        void fetchJsonWithTimeout(
          `${baseUrl}/__studio_agent/cancel`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeadersForBase(baseUrl) },
            body: JSON.stringify({ cancelKey }),
          },
          1500,
        );
      }
      return null;
    }

    try {
      if (message.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: 'brookesia-ui-studio',
              version: STUDIO_PKG_VERSION,
            },
            instructions: STUDIO_MCP_INSTRUCTIONS,
          },
        };
      }

      if (message.method === 'ping') {
        return { jsonrpc: '2.0', id: message.id, result: {} };
      }

      if (message.method === 'tools/list') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: { tools: STUDIO_MCP_TOOLS },
        };
      }

      if (message.method === 'resources/list') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resources: STUDIO_MCP_RESOURCES.map(({ uri, name, description, mimeType }) => ({
              uri,
              name,
              description,
              mimeType,
            })),
          },
        };
      }

      if (message.method === 'resources/read') {
        const uri = message.params?.uri;
        const found = STUDIO_MCP_RESOURCES.find((r) => r.uri === uri);
        if (!found) {
          return {
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32602, message: `Unknown resource URI: ${String(uri)}` },
          };
        }
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            contents: [
              {
                uri: found.uri,
                mimeType: found.mimeType,
                text: found.content,
              },
            ],
          },
        };
      }

      if (message.method === 'tools/call') {
        const name = message.params?.name;
        const args = message.params?.arguments ?? {};
        const toolOut = await handleToolCall(name, args, { jsonRpcRequestId: message.id });
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: toolOut,
        };
      }

      return {
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: `Method not found: ${String(message.method)}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: formatMcpToolResult({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          ...rpcCommitDetails(err),
        }),
      };
    }
  }

  async function handleRpcMessage(message) {
    if (Array.isArray(message)) {
      if (message.length === 0) {
        return {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32600,
            message: 'Invalid Request: empty JSON-RPC batch.',
          },
        };
      }
      const replies = (
        await Promise.all(message.map((item) => handleSingleRpcMessage(item)))
      ).filter((reply) => reply !== null && reply !== undefined);
      return replies.length > 0 ? replies : null;
    }
    return handleSingleRpcMessage(message);
  }

  async function shutdown() {
    shuttingDown = true;
    for (const reqKey of inflightJsonRpcUrls.keys()) {
      cancelledJsonRpcIds.add(reqKey);
    }
    if (startServerPromise) {
      try {
        await startServerPromise;
      } catch {
        // ignore startup failure during shutdown
      }
    }
    await Promise.all(
      [...stdioLeaseTimers].map(([baseUrl, timer]) => {
        clearInterval(timer);
        return fetchJsonWithTimeout(
          `${baseUrl}/__studio_agent/stdio`,
          { method: 'DELETE', headers: { ...stdioLeaseHeaders, ...authHeadersForBase(baseUrl) } },
          1500,
        );
      }),
    );
    stdioLeaseTimers.clear();
    await closeOwnedServer();
  }

  return {
    handleRpcMessage,
    handleToolCall,
    ensureConnectedStudioReady,
    shutdown,
  };
}

export async function runStudioMcpServer(cfg = {}) {
  const runtime = createStudioMcpRuntime(cfg);
  const write = (msg) => {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  };

  let stopped = false;
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (stopped) return;
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      write({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
      return;
    }
    void runtime.handleRpcMessage(parsed).then((reply) => {
      if (reply && !stopped) write(reply);
    });
  });

  await new Promise((resolve) => {
    const stop = () => {
      if (stopped) return;
      stopped = true;
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      rl.close();
      process.stdin.pause();
      void runtime.shutdown().finally(resolve);
    };
    rl.once('close', stop);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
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
  runStudioMcpServer().catch((err) => {
    process.stderr.write(
      `[brookesia-ui-studio-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
