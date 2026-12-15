/**
 * Zero-dependency Local & Remote Realtime Agent Bridge Hub + Streamable HTTP MCP Server
 * for Brookesia UI Studio.
 *
 * Exposes on any Node `http.Server` (`brookesia studio`, `brookesia-ui-studio`, `vite dev`,
 * or hosted/tunneled deployments):
 *   - `POST /mcp` (and `DELETE /mcp`, `OPTIONS /mcp`): Standard MCP Streamable HTTP endpoint
 *     so ChatGPT / Claude / Cursor / Codex connect via a pure URL with ZERO local file paths!
 *   - `GET /__studio_agent/config` & `/__studio_agent/status` & `POST /__studio_agent/rpc`
 *   - `WS  /__studio_agent/ws`: RFC 6455 WebSocket channel to live UI Studio browser tabs
 *
 * Multi-user / Remote Security Model:
 *   - Every browser tab receives a 6-character unambiguous `pairingCode` (e.g. `K7M3P9`).
 *   - On pure loopback (`127.0.0.1`/`localhost`/`::1` without reverse-proxy headers), single-tab
 *     requests work seamlessly without needing to enter a code.
 *   - On non-loopback / proxied / hosted domains, a valid `pairingCode` (via `?code=XXXXXX`,
 *     `Authorization: Bearer XXXXXX`, `X-Studio-Pairing-Code`, or tool arg `sessionCode`) is
 *     strictly required so concurrent users on a shared hosted UI Studio stay completely isolated.
 */

import * as crypto from 'node:crypto';
import {
  formatMcpToolResult,
  mapStudioToolToRpc,
  STUDIO_MCP_INSTRUCTIONS,
  STUDIO_MCP_RESOURCES,
  STUDIO_MCP_TOOLS,
  STUDIO_PKG_VERSION,
} from './studio-mcp-schema.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_MESSAGE_BYTES = 24 * 1024 * 1024;
const MAX_HTTP_BODY_BYTES = 16 * 1024 * 1024;
const PAIRING_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generatePairingCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  }
  return out;
}

export function normalizePairingCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function isLoopbackHostname(hostname) {
  const h = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export function isLoopbackRequest(req, configuredProxyHeader = '') {
  if (
    (configuredProxyHeader && Object.hasOwn(req.headers, configuredProxyHeader)) ||
    req.headers.forwarded ||
    req.headers['x-forwarded-for'] ||
    req.headers['x-forwarded-host'] ||
    req.headers['x-forwarded-proto'] ||
    req.headers['cf-connecting-ip'] ||
    req.headers['cf-ray'] ||
    req.headers['cdn-loop'] ||
    req.headers['via'] ||
    req.headers['fly-client-ip'] ||
    req.headers['x-amzn-trace-id'] ||
    req.headers['x-real-ip'] ||
    req.headers['true-client-ip']
  ) {
    return false;
  }
  const hostHeader = String(req.headers.host || '');
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(1, hostHeader.indexOf(']'))
    : hostHeader.split(':')[0];
  if (hostname && !isLoopbackHostname(hostname)) {
    return false;
  }
  const remote = String(req.socket?.remoteAddress || '');
  if (remote && remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
    return false;
  }
  return true;
}

export function isTrustedOrigin(originHeader, hostHeader, allowedOrigins = []) {
  if (!originHeader) return true; // Non-browser CLI / MCP / server clients omit Origin
  try {
    const parsed = new URL(originHeader);
    if (hostHeader && parsed.host.toLowerCase() === String(hostHeader).toLowerCase()) {
      return true;
    }
    const normalizedOrigin = parsed.origin.toLowerCase();
    for (const allowed of allowedOrigins) {
      if (String(allowed).trim().toLowerCase() === normalizedOrigin) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

// Keep legacy export name for backwards compatibility
export const isTrustedLoopbackOrigin = isTrustedOrigin;

export function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

export function encodeWsText(text) {
  return encodeWsFrame(0x01, Buffer.from(text, 'utf8'));
}

function attachWsFrameReader(socket, { onTextMessage, onActivity, onClose }) {
  /** @type {Buffer[]} */
  const chunks = [];
  let totalBytes = 0;
  let chunkIndex = 0;
  let chunkOffset = 0;
  let fragOpcode = 0;
  let fragChunks = [];
  let fragTotalBytes = 0;
  let fragCount = 0;
  const MAX_WS_FRAGMENT_COUNT = 256;
  let closed = false;

  const triggerClose = () => {
    if (closed) return;
    closed = true;
    chunks.length = 0;
    fragChunks = [];
    try {
      socket.destroy();
    } catch {
      // ignore
    }
    onClose();
  };

  function deliverText(payload) {
    try {
      onTextMessage(payload.toString('utf8'));
    } catch {
      // Unexpected handler errors are isolated to this connection.
      triggerClose();
    }
  }

  // The frame header is at most ten bytes before the mask. Peek across chunk boundaries
  // without copying any part of a frame while its payload is still arriving.
  function peekByte(offset) {
    let index = chunkIndex;
    offset += chunkOffset;
    while (offset >= chunks[index].length) {
      offset -= chunks[index].length;
      index++;
    }
    return chunks[index][offset];
  }

  function takeFrame(length) {
    const parts = [];
    let remaining = length;
    while (remaining > 0) {
      const chunk = chunks[chunkIndex];
      const size = Math.min(remaining, chunk.length - chunkOffset);
      parts.push(chunk.subarray(chunkOffset, chunkOffset + size));
      chunkOffset += size;
      if (chunkOffset === chunk.length) {
        chunkIndex++;
        chunkOffset = 0;
      }
      remaining -= size;
    }
    totalBytes -= length;
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
  }

  socket.on('data', (chunk) => {
    if (closed || chunk.length === 0) return;
    chunks.push(chunk);
    totalBytes += chunk.length;

    while (!closed && totalBytes >= 2) {
      const firstByte = peekByte(0);
      const secondByte = peekByte(1);
      const fin = (firstByte & 0x80) !== 0;
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      const validClientHeader = masked && (firstByte & 0x70) === 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen >= 126) {
        offset = payloadLen === 126 ? 4 : 10;
        if (totalBytes < offset) break;
        payloadLen = 0;
        for (let i = 2; i < offset; i++) {
          payloadLen = payloadLen * 256 + peekByte(i);
        }
      }

      if (payloadLen > MAX_WS_MESSAGE_BYTES) {
        triggerClose();
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const frameTotal = offset + maskBytes + payloadLen;
      if (totalBytes < frameTotal) break;

      const frame = takeFrame(frameTotal);
      const payload = frame.subarray(offset + maskBytes);
      if (masked) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= frame[offset + (i & 3)];
        }
      }

      if (opcode === 0x08) {
        try {
          socket.end(encodeWsFrame(0x08, Buffer.alloc(0)));
        } catch {
          socket.destroy();
        }
        triggerClose();
        return;
      }
      if (opcode === 0x09) {
        if (validClientHeader && fin && payloadLen <= 125) onActivity();
        try {
          socket.write(encodeWsFrame(0x0a, payload));
        } catch {
          // ignore
        }
        continue;
      }
      if (opcode === 0x0a) {
        if (validClientHeader && fin && payloadLen <= 125) onActivity();
        continue;
      }

      if (opcode === 0x01 || opcode === 0x02) {
        if (validClientHeader && fragOpcode === 0) onActivity();
        if (fin) {
          if (opcode === 0x01) deliverText(payload);
        } else {
          fragOpcode = opcode;
          fragChunks = payload.length > 0 ? [payload] : [];
          fragTotalBytes = payload.length;
          fragCount = 1;
        }
      } else if (opcode === 0x00 && fragOpcode !== 0) {
        fragCount += 1;
        fragTotalBytes += payload.length;
        if (fragCount > MAX_WS_FRAGMENT_COUNT || fragTotalBytes > MAX_WS_MESSAGE_BYTES) {
          socket.destroy();
          triggerClose();
          return;
        }
        if (validClientHeader) onActivity();
        if (payload.length > 0) {
          fragChunks.push(payload);
        }
        if (fin) {
          const full = fragChunks.length > 0 ? Buffer.concat(fragChunks) : Buffer.alloc(0);
          const doneOp = fragOpcode;
          fragOpcode = 0;
          fragChunks = [];
          fragTotalBytes = 0;
          fragCount = 0;
          if (doneOp === 0x01) deliverText(full);
        }
      }
    }
    if (chunkIndex > 0) {
      chunks.splice(0, chunkIndex);
      chunkIndex = 0;
    }
  });

  socket.on('close', triggerClose);
  socket.on('end', triggerClose);
  socket.on('error', triggerClose);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        reject(new Error('Request body exceeds limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err instanceof Error ? err.message : String(err)}`));
      }
    });
    req.on('error', reject);
  });
}

function extractRequestPairingCode(req, urlObj) {
  const qCode = urlObj.searchParams.get('code') || urlObj.searchParams.get('sessionCode');
  if (qCode) return normalizePairingCode(qCode);

  const headerCode = req.headers['x-studio-pairing-code'];
  if (typeof headerCode === 'string' && headerCode.trim()) {
    return normalizePairingCode(headerCode);
  }

  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return normalizePairingCode(auth.slice(7));
  }
  return '';
}

export function createStudioAgentHub(hubOpts = {}) {
  const basePath = (hubOpts.basePath ?? '').replace(/\/+$/, '');
  function getRequestUrl(req) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (basePath) {
      if (!url.pathname.startsWith(`${basePath}/`)) return null;
      url.pathname = url.pathname.slice(basePath.length);
    }
    return url;
  }

  const envRequireRaw = String(process.env.BROOKESIA_STUDIO_REQUIRE_PAIRING_CODE || '')
    .trim()
    .toLowerCase();
  const envRequireCode = envRequireRaw === '1' || envRequireRaw === 'true';
  const envAllowLocalNoCode = envRequireRaw === '0' || envRequireRaw === 'false';
  // Fail-closed by default so hosted / reverse-proxied deployments always enforce pairing codes
  // even when an upstream proxy rewrites Host to loopback and strips X-Forwarded-* headers.
  // Local loopback servers explicitly opt in with `{ requirePairingCode: false }`.
  const forceRequirePairingCode =
    envRequireCode ||
    (hubOpts.requirePairingCode !== undefined
      ? Boolean(hubOpts.requirePairingCode)
      : !envAllowLocalNoCode);

  const rawTrustProxy =
    hubOpts.trustProxy !== undefined
      ? hubOpts.trustProxy
      : process.env.BROOKESIA_STUDIO_TRUST_PROXY;
  const rawTrustProxyStr =
    typeof rawTrustProxy === 'string' ? rawTrustProxy.trim().toLowerCase() : '';
  const explicitTrustProxyHeader =
    typeof hubOpts.trustProxyHeader === 'string' ? hubOpts.trustProxyHeader.trim().toLowerCase() : '';
  const trustProxy =
    Boolean(explicitTrustProxyHeader) ||
    rawTrustProxy === true ||
    (rawTrustProxyStr.length > 0 && rawTrustProxyStr !== '0' && rawTrustProxyStr !== 'false');
  const trustProxyHeader = explicitTrustProxyHeader
    ? explicitTrustProxyHeader
    : rawTrustProxyStr &&
        rawTrustProxyStr !== '1' &&
        rawTrustProxyStr !== 'true' &&
        rawTrustProxyStr !== '0' &&
        rawTrustProxyStr !== 'false'
      ? rawTrustProxyStr
      : trustProxy
        ? 'x-forwarded-for'
        : '';
  const rawTrustedProxyPeers =
    hubOpts.trustedProxyPeers ?? process.env.BROOKESIA_STUDIO_TRUSTED_PROXY_IPS ?? '';
  const trustedProxyPeers = (
    Array.isArray(rawTrustedProxyPeers)
      ? rawTrustedProxyPeers
      : String(rawTrustedProxyPeers)
          .split(',')
          .map((s) => s.trim())
  ).filter(Boolean);

  const envAllowedOrigins = String(process.env.BROOKESIA_STUDIO_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedOrigins = Array.isArray(hubOpts.allowedOrigins)
    ? [...hubOpts.allowedOrigins, ...envAllowedOrigins]
    : envAllowedOrigins;

  const envTtl = Number(process.env.BROOKESIA_STUDIO_PAIRING_CODE_TTL_MS);
  const pairingCodeTtlMs =
    hubOpts.pairingCodeTtlMs !== undefined
      ? Math.max(0, Number(hubOpts.pairingCodeTtlMs) || 0)
      : Number.isFinite(envTtl) && envTtl >= 0
        ? envTtl
        : 8 * 60 * 60 * 1000;
  const maxPairingFailures = Math.max(1, Number(hubOpts.maxPairingFailures) || 10);
  const pairingRateWindowMs = Math.max(1000, Number(hubOpts.pairingRateWindowMs) || 60000);
  const wsHeartbeatIntervalMs =
    hubOpts.wsHeartbeatIntervalMs !== undefined
      ? Math.max(0, Number(hubOpts.wsHeartbeatIntervalMs) || 0)
      : 25000;

  const MUTATING_RPC_METHODS = new Set(['apply_ops', 'undo_redo', 'simulate_bindings', 'interact']);
  const isSideEffectingRpcCall = (method, params) => {
    if (MUTATING_RPC_METHODS.has(method)) return true;
    if (
      method === 'get_screenshot' &&
      typeof params?.screenId === 'string' &&
      params.screenId.trim().length > 0
    ) {
      return true;
    }
    if (method === 'inspect_screen' && params?.switchScreen === true) {
      return true;
    }
    return method === 'export_project' && params?.triggerBrowserDownload === true;
  };

  /** @type {Map<string, { sessionId: string, pairingCode: string, pairingCodeExpiresAt: number, socket: import('node:net').Socket, projectName: string, activeScreenId: string, selectedPaths: string[], kernelStatus: string, connectedAt: number, lastFocusedAt: number }>} */
  const sessions = new Map();
  /** @type {Map<string, { sessionId: string, resolve: (v: any) => void, reject: (e: Error) => void, timer: ReturnType<typeof setTimeout>, mcpCancelKey?: string }>} */
  const pendingRpcs = new Map();
  /** @type {Map<string, Set<string>>} */
  const mcpCancelKeyToRpcIds = new Map();
  /** @type {Map<string, { mcpSessionId: string, boundSessionId: string, dispatchSeq: number, boundSeq: number, authenticated: boolean, createdAt: number, lastUsedAt: number, inflight: number, unmatchedCancellations: Map<string, number> }>} */
  const mcpHttpSessions = new Map();
  /** @type {Map<string, number[]>} */
  const pairingFailuresByClient = new Map();

  const MAX_TIMER_DELAY_MS = 2_147_483_647;
  const requestedIdleMs = Number(hubOpts.autoExitIdleMs);
  const autoExitIdleMs =
    Number.isSafeInteger(requestedIdleMs) && requestedIdleMs > 0 ? requestedIdleMs : 0;
  const onIdleExit = typeof hubOpts.onIdleExit === 'function' ? hubOpts.onIdleExit : null;
  const stdioLeaseMs = 45000;
  const stdioSessions = new Map();
  let hasEverConnectedTab = false;
  let lastMcpActivityAt = 0;
  let idleExitTimer = null;
  let idleSince = null;

  function clearIdleExitTimer() {
    if (idleExitTimer) {
      clearTimeout(idleExitTimer);
      idleExitTimer = null;
    }
  }

  function pruneStdioSessions(now) {
    for (const [id, expiresAt] of stdioSessions) {
      if (expiresAt <= now) stdioSessions.delete(id);
    }
  }

  function pruneIdleMcpSessions(now) {
    if (!autoExitIdleMs) return;
    for (const [id, session] of mcpHttpSessions) {
      if (!session.inflight && session.lastUsedAt + autoExitIdleMs <= now) {
        mcpHttpSessions.delete(id);
      }
    }
  }

  function hasActiveMcpAgent() {
    return (
      pendingRpcs.size > 0 ||
      stdioSessions.size > 0 ||
      [...mcpHttpSessions.values()].some((session) => session.authenticated)
    );
  }

  function getIdleState() {
    const now = Date.now();
    pruneStdioSessions(now);
    pruneIdleMcpSessions(now);
    const activeMcp = hasActiveMcpAgent();
    return {
      hasEverConnectedTab,
      connectedTabs: sessions.size,
      inflightRpcs: pendingRpcs.size,
      mcpHttpSessionCount: mcpHttpSessions.size,
      lastMcpActivityAt,
      activeMcpAgent: activeMcp,
      autoExitIdleMs,
      isIdle: hasEverConnectedTab && sessions.size === 0 && !activeMcp,
    };
  }

  function evaluateIdleExit() {
    if (!autoExitIdleMs) return;
    clearIdleExitTimer();
    const now = Date.now();
    pruneStdioSessions(now);
    pruneIdleMcpSessions(now);
    let expiry = Math.min(...stdioSessions.values());
    for (const session of mcpHttpSessions.values()) {
      if (!session.inflight) expiry = Math.min(expiry, session.lastUsedAt + autoExitIdleMs);
    }
    if (!onIdleExit || !hasEverConnectedTab || sessions.size > 0 || hasActiveMcpAgent()) {
      idleSince = null;
    } else {
      idleSince ??= now;
      const exitAt = idleSince + autoExitIdleMs;
      if (exitAt <= now) {
        idleSince = null;
        onIdleExit(getIdleState());
        return;
      }
      expiry = Math.min(expiry, exitAt);
    }
    if (Number.isFinite(expiry)) {
      idleExitTimer = setTimeout(evaluateIdleExit, Math.min(expiry - now, MAX_TIMER_DELAY_MS));
      idleExitTimer.unref?.();
    }
  }

  function touchMcpActivity() {
    lastMcpActivityAt = Date.now();
    idleSince = null;
    evaluateIdleExit();
  }

  function trimMcpSessionPool(authenticated, retainedSessionId) {
    const limit = authenticated ? 200 : 50;
    const pool = Array.from(mcpHttpSessions.values()).filter(
      (session) => session.authenticated === authenticated,
    );
    const excess = pool.length - limit;
    if (excess <= 0) return;
    const victims = pool
      .filter(({ mcpSessionId }) => mcpSessionId !== retainedSessionId)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    for (const { mcpSessionId } of victims.slice(0, excess)) {
      mcpHttpSessions.delete(mcpSessionId);
    }
  }

  function parseLastForwardedForHeader(rawForwarded) {
    if (typeof rawForwarded !== 'string' || !rawForwarded) return '';
    const regex = /(?:^|[;,\s])for=(?:"([^"]+)"|([^;,\s]+))/gi;
    let last = '';
    let match;
    while ((match = regex.exec(rawForwarded)) !== null) {
      const candidate = (match[1] || match[2] || '').trim();
      if (candidate) last = candidate;
    }
    return last;
  }

  function getClientRateLimitKey(req) {
    const remote = String(req?.socket?.remoteAddress || 'unknown');
    if (!trustProxy) return remote;
    const raw = req?.headers?.[trustProxyHeader];
    if (trustProxyHeader === 'x-forwarded-for') {
      // The directly trusted proxy appends the peer address after any incoming entries.
      const forwarded = String(raw || '');
      return forwarded.slice(forwarded.lastIndexOf(',') + 1).trim() || remote;
    }
    if (trustProxyHeader === 'forwarded') return parseLastForwardedForHeader(raw) || remote;
    return String(raw || '').trim() || remote;
  }

  function checkPairingRateLimit(clientKey) {
    if (!clientKey) return { limited: false, retryAfterSec: 0 };
    const now = Date.now();
    const cutoff = now - pairingRateWindowMs;
    const prev = pairingFailuresByClient.get(clientKey);
    if (!prev || prev.length === 0) return { limited: false, retryAfterSec: 0 };
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      pairingFailuresByClient.delete(clientKey);
      return { limited: false, retryAfterSec: 0 };
    }
    pairingFailuresByClient.set(clientKey, recent);
    if (recent.length >= maxPairingFailures) {
      const oldestInWindow = recent[0];
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldestInWindow + pairingRateWindowMs - now) / 1000),
      );
      return { limited: true, retryAfterSec };
    }
    return { limited: false, retryAfterSec: 0 };
  }

  function recordPairingFailure(clientKey) {
    if (!clientKey) return;
    const now = Date.now();
    const cutoff = now - pairingRateWindowMs;
    const prev = pairingFailuresByClient.get(clientKey) || [];
    const recent = prev.filter((ts) => ts > cutoff);
    recent.push(now);
    pairingFailuresByClient.set(clientKey, recent);
    if (pairingFailuresByClient.size > 2000) {
      const firstKey = pairingFailuresByClient.keys().next().value;
      if (firstKey) pairingFailuresByClient.delete(firstKey);
    }
  }

  function registerCancelKey(cancelKey, requestId) {
    if (!cancelKey) return;
    let set = mcpCancelKeyToRpcIds.get(cancelKey);
    if (!set) {
      set = new Set();
      mcpCancelKeyToRpcIds.set(cancelKey, set);
    }
    set.add(requestId);
  }

  function unregisterCancelKey(cancelKey, requestId) {
    if (!cancelKey) return;
    const set = mcpCancelKeyToRpcIds.get(cancelKey);
    if (!set) return;
    set.delete(requestId);
    if (set.size === 0) mcpCancelKeyToRpcIds.delete(cancelKey);
  }

  function cancelPendingRpc(requestId, reason = 'cancelled', errorMessage) {
    const pending = pendingRpcs.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    if (pending.graceTimer) clearTimeout(pending.graceTimer);
    pendingRpcs.delete(requestId);
    if (pending.mcpCancelKey) unregisterCancelKey(pending.mcpCancelKey, requestId);
    const targetSession = sessions.get(pending.sessionId);
    if (targetSession) {
      try {
        targetSession.socket.write(
          encodeWsText(
            JSON.stringify({
              type: 'rpc_cancel',
              requestId,
              reason,
            }),
          ),
        );
      } catch {
        // ignore socket write error on cancel
      }
    }
    pending.reject(new Error(errorMessage || `UI Studio browser RPC was ${reason}`));
    return true;
  }

  function getMcpCancelKey(scope, id) {
    return scope && (typeof id === 'string' || typeof id === 'number')
      ? `${scope}:${typeof id}:${id}`
      : '';
  }

  function cancelByMcpRequest(cancelKey, reason) {
    const rpcIds = mcpCancelKeyToRpcIds.get(cancelKey);
    if (!rpcIds || rpcIds.size === 0) return 0;
    let count = 0;
    for (const rpcId of Array.from(rpcIds)) {
      if (cancelPendingRpc(rpcId, reason)) count++;
    }
    return count;
  }

  const unmatchedRpcCancellations = new Map();

  function getStudioRpcCancelKey(clientKey, cancelKey) {
    return typeof cancelKey === 'string' && cancelKey
      ? `rpc:${JSON.stringify([clientKey, cancelKey])}`
      : '';
  }

  function consumeUnmatchedCancellation(cancellations, cancelKey) {
    const expiresAt = cancellations?.get(cancelKey);
    if (expiresAt === undefined) return false;
    cancellations.delete(cancelKey);
    return expiresAt > Date.now();
  }

  function recordUnmatchedCancellation(cancellations, cancelKey) {
    const now = Date.now();
    for (const [key, expiresAt] of cancellations) {
      if (expiresAt <= now) cancellations.delete(key);
    }
    cancellations.delete(cancelKey);
    cancellations.set(cancelKey, now + 30000);
    if (cancellations.size > 256) {
      cancellations.delete(cancellations.keys().next().value);
    }
  }

  const pairingResumeGraceMs =
    hubOpts.pairingResumeGraceMs !== undefined
      ? Math.max(0, Number(hubOpts.pairingResumeGraceMs) || 0)
      : 24 * 60 * 60 * 1000;
  const MAX_RESUMABLE_PAIRING_CODES = 500;
  const RECENT_REFRESH_GRACE_MS =
    hubOpts.pairingRefreshGraceMs !== undefined
      ? Math.max(0, Number(hubOpts.pairingRefreshGraceMs) || 0)
      : 4000;
  const REFRESH_WAIT_TIMEOUT_MS =
    hubOpts.pairingRefreshWaitMs !== undefined
      ? Math.max(0, Number(hubOpts.pairingRefreshWaitMs) || 0)
      : 2000;
  const ROTATED_CODE_GRACE_MS = 5 * 60 * 1000;
  const MAX_ROTATED_PAIRING_CODES = 500;
  /** @type {Map<string, { resumeToken: string, expiresAt: number, disconnectedAt: number }>} */
  const resumablePairingCodes = new Map();
  /** @type {Map<string, number>} */
  const recentlyRotatedCodes = new Map();
  /** @type {Map<string, Set<() => void>>} */
  const resumeWaiters = new Map();

  function pruneResumablePairingCodes(now = Date.now()) {
    for (const [code, entry] of resumablePairingCodes.entries()) {
      if (entry.expiresAt <= now) resumablePairingCodes.delete(code);
    }
    while (resumablePairingCodes.size > MAX_RESUMABLE_PAIRING_CODES) {
      const oldest = resumablePairingCodes.keys().next().value;
      if (!oldest) break;
      resumablePairingCodes.delete(oldest);
    }
  }

  function pruneRecentlyRotatedCodes(now = Date.now()) {
    for (const [code, rotatedAt] of recentlyRotatedCodes.entries()) {
      if (now - rotatedAt > ROTATED_CODE_GRACE_MS) recentlyRotatedCodes.delete(code);
    }
    while (recentlyRotatedCodes.size > MAX_ROTATED_PAIRING_CODES) {
      const oldest = recentlyRotatedCodes.keys().next().value;
      if (!oldest) break;
      recentlyRotatedCodes.delete(oldest);
    }
  }

  function isRecentlyRotatedCode(code) {
    const clean = normalizePairingCode(code);
    if (!clean) return false;
    pruneRecentlyRotatedCodes();
    return recentlyRotatedCodes.has(clean);
  }

  function notifyResumeWaiters(code) {
    const clean = normalizePairingCode(code);
    if (!clean) return;
    const set = resumeWaiters.get(clean);
    if (!set) return;
    resumeWaiters.delete(clean);
    for (const wake of set) {
      try {
        wake();
      } catch {
        // ignore
      }
    }
  }

  async function waitForRecentResumedSession(code, opts = {}) {
    const clean = normalizePairingCode(code);
    if (!clean) return { session: null, expired: false };
    const immediate = findSessionByPairingCode(clean, opts);
    if (immediate.session || immediate.expired) return immediate;
    if (RECENT_REFRESH_GRACE_MS <= 0 || REFRESH_WAIT_TIMEOUT_MS <= 0) return immediate;
    pruneResumablePairingCodes();
    const reserved = resumablePairingCodes.get(clean);
    if (!reserved) return immediate;
    const elapsedSinceDisconnect = Date.now() - reserved.disconnectedAt;
    if (elapsedSinceDisconnect > RECENT_REFRESH_GRACE_MS) return immediate;
    const waitMs = Math.min(
      REFRESH_WAIT_TIMEOUT_MS,
      Math.max(50, RECENT_REFRESH_GRACE_MS - elapsedSinceDisconnect),
    );
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = resumeWaiters.get(clean);
        if (set) {
          set.delete(done);
          if (set.size === 0) resumeWaiters.delete(clean);
        }
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      timer.unref?.();
      let set = resumeWaiters.get(clean);
      if (!set) {
        set = new Set();
        resumeWaiters.set(clean, set);
      }
      set.add(done);
    });
    return findSessionByPairingCode(clean, opts);
  }

  function generateResumeToken() {
    return crypto.randomBytes(16).toString('hex');
  }

  function allocateUniquePairingCode() {
    pruneResumablePairingCodes();
    pruneRecentlyRotatedCodes();
    const used = new Set([
      ...Array.from(sessions.values()).map((s) => s.pairingCode),
      ...resumablePairingCodes.keys(),
      ...recentlyRotatedCodes.keys(),
    ]);
    for (let attempt = 0; attempt < 20; attempt++) {
      const code = generatePairingCode(6);
      if (!used.has(code)) return code;
    }
    return generatePairingCode(8);
  }

  function tokensMatch(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  const wsBootstrapTokens = new Map(); // token -> { expiresAt: number, clientKey: string, host: string }
  const wsBootstrapIssuanceByClient = new Map(); // clientKey -> number[] timestamps
  const WS_BOOTSTRAP_TOKEN_TTL_MS = 5 * 60 * 1000;
  const MAX_WS_BOOTSTRAP_TOKENS = 512;
  const MAX_WS_BOOTSTRAP_TOKENS_PER_CLIENT = 8;
  const MAX_WS_BOOTSTRAP_CLIENTS = 2048;
  const WS_BOOTSTRAP_ISSUE_WINDOW_MS = 60 * 1000;
  const WS_BOOTSTRAP_ISSUE_MAX_PER_WINDOW = 20;

  function parseIpv4ToUint32(ip) {
    const clean = String(ip || '')
      .trim()
      .replace(/^::ffff:/i, '');
    const parts = clean.split('.');
    if (parts.length !== 4) return null;
    let out = 0;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const num = Number(part);
      if (num < 0 || num > 255) return null;
      out = ((out << 8) | num) >>> 0;
    }
    return out;
  }

  function ipMatchesRule(remoteIp, rule) {
    const cleanRemote = String(remoteIp || '')
      .trim()
      .toLowerCase();
    const cleanRule = String(rule || '')
      .trim()
      .toLowerCase();
    if (!cleanRemote || !cleanRule) return false;
    if (cleanRemote === cleanRule || cleanRemote.replace(/^::ffff:/, '') === cleanRule) {
      return true;
    }
    const slashIdx = cleanRule.indexOf('/');
    if (slashIdx > 0) {
      const baseIp = parseIpv4ToUint32(cleanRule.slice(0, slashIdx));
      const remoteV4 = parseIpv4ToUint32(cleanRemote);
      const prefixBits = Number(cleanRule.slice(slashIdx + 1));
      if (
        baseIp !== null &&
        remoteV4 !== null &&
        Number.isInteger(prefixBits) &&
        prefixBits >= 0 &&
        prefixBits <= 32
      ) {
        const mask = prefixBits === 0 ? 0 : (~0 << (32 - prefixBits)) >>> 0;
        return (remoteV4 & mask) === (baseIp & mask);
      }
    }
    return false;
  }

  function isTrustedProxyPeer(remoteAddress) {
    const remote = String(remoteAddress || '').trim();
    if (remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1') {
      return true;
    }
    return trustedProxyPeers.some((rule) => ipMatchesRule(remote, rule));
  }

  function normalizeHostName(rawHost) {
    const h = String(rawHost || '').trim().toLowerCase();
    if (!h) return '';
    return h.startsWith('[') ? h.slice(1, h.indexOf(']')) : h.split(':')[0];
  }

  function pruneWsBootstrapTokens(now = Date.now()) {
    for (const [tok, info] of wsBootstrapTokens.entries()) {
      if (now >= info.expiresAt) wsBootstrapTokens.delete(tok);
    }
  }

  function issueWsBootstrapToken(req) {
    const now = Date.now();
    pruneWsBootstrapTokens(now);
    const clientKey = req ? getClientRateLimitKey(req) : '';
    const host = req ? String(req.headers?.host || '').trim().toLowerCase() : '';
    const hostHostname = normalizeHostName(host);
    const viaProxy = req ? hasTrustedProxyHeader(req) : Boolean(trustProxyHeader);

    // If allowedOrigins is configured and a request Host is supplied, compare normalized hostnames
    // (stripping default/forwarded ports) so valid origins with explicit/default ports are never rejected.
    if (hostHostname && allowedOrigins.length > 0) {
      const matchesAllowed =
        isLoopbackHostname(hostHostname) ||
        allowedOrigins.some((origin) => {
          try {
            return new URL(origin).hostname.toLowerCase() === hostHostname;
          } catch {
            return false;
          }
        });
      if (!matchesAllowed) {
        logger.warn(`[studio-agent-hub] Refusing WS bootstrap token for unlisted Host '${host}'.`);
        return null;
      }
    }

    // Prune expired issuance windows; never evict active rate-limited clients to prevent window reset.
    for (const [key, timestamps] of wsBootstrapIssuanceByClient.entries()) {
      const fresh = timestamps.filter((ts) => now - ts < WS_BOOTSTRAP_ISSUE_WINDOW_MS);
      if (fresh.length === 0) wsBootstrapIssuanceByClient.delete(key);
      else wsBootstrapIssuanceByClient.set(key, fresh);
    }
    if (
      clientKey &&
      !wsBootstrapIssuanceByClient.has(clientKey) &&
      wsBootstrapIssuanceByClient.size >= MAX_WS_BOOTSTRAP_CLIENTS
    ) {
      return null;
    }

    if (clientKey) {
      const recent = (wsBootstrapIssuanceByClient.get(clientKey) || []).filter(
        (ts) => now - ts < WS_BOOTSTRAP_ISSUE_WINDOW_MS,
      );
      if (recent.length >= WS_BOOTSTRAP_ISSUE_MAX_PER_WINDOW) {
        wsBootstrapIssuanceByClient.set(clientKey, recent);
        return null;
      }
      recent.push(now);
      wsBootstrapIssuanceByClient.set(clientKey, recent);

      // Cap active tokens per clientKey (oldest own token rotated first).
      const ownTokens = [];
      for (const [tok, info] of wsBootstrapTokens.entries()) {
        if (info.clientKey === clientKey) ownTokens.push(tok);
      }
      while (ownTokens.length >= MAX_WS_BOOTSTRAP_TOKENS_PER_CLIENT) {
        const oldestOwn = ownTokens.shift();
        if (oldestOwn) wsBootstrapTokens.delete(oldestOwn);
      }
    }

    // Never evict unexpired valid tokens belonging to other clients under distributed IP floods.
    if (wsBootstrapTokens.size >= MAX_WS_BOOTSTRAP_TOKENS) {
      return null;
    }

    const token = crypto.randomBytes(24).toString('base64url');
    wsBootstrapTokens.set(token, {
      expiresAt: now + WS_BOOTSTRAP_TOKEN_TTL_MS,
      clientKey,
      hostname: hostHostname,
      viaProxy,
    });
    return token;
  }

  function consumeWsBootstrapToken(rawToken, req) {
    if (typeof rawToken !== 'string') return false;
    const clean = rawToken.trim();
    if (!clean) return false;
    const now = Date.now();
    pruneWsBootstrapTokens(now);
    const entry = wsBootstrapTokens.get(clean);
    if (!entry) return false;
    if (now >= entry.expiresAt) {
      wsBootstrapTokens.delete(clean);
      return false;
    }
    if (req && entry.viaProxy && !hasTrustedProxyHeader(req)) {
      return false;
    }
    if (req && entry.clientKey && getClientRateLimitKey(req) !== entry.clientKey) {
      return false;
    }
    if (req && entry.hostname) {
      const reqHostname = normalizeHostName(req.headers?.host);
      if (reqHostname && reqHostname !== entry.hostname) return false;
    }
    wsBootstrapTokens.delete(clean);
    return true;
  }

  function hasTrustedProxyHeader(req) {
    if (!trustProxyHeader) return false;
    if (!isTrustedProxyPeer(req?.socket?.remoteAddress)) {
      return false;
    }
    const val = req?.headers?.[trustProxyHeader];
    return typeof val === 'string'
      ? val.trim().length > 0
      : Array.isArray(val) && val.some((v) => String(v).trim().length > 0);
  }

  function matchesResumablePairing(code, resumeToken) {
    const cleanCode = normalizePairingCode(code || '');
    const cleanToken = typeof resumeToken === 'string' ? resumeToken.trim() : '';
    if (!cleanCode || !cleanToken) return false;
    pruneResumablePairingCodes();
    const reserved = resumablePairingCodes.get(cleanCode);
    if (!reserved) return false;
    return tokensMatch(reserved.resumeToken, cleanToken);
  }

  function findSessionByPairingCode(code, opts = {}) {
    const clean = normalizePairingCode(code);
    if (!clean) return { session: null, expired: false };
    const now = Date.now();
    for (const s of sessions.values()) {
      if (s.pairingCode === clean) {
        if (opts.checkExpiry && s.pairingCodeExpiresAt > 0 && now > s.pairingCodeExpiresAt) {
          return { session: null, expired: true };
        }
        return { session: s, expired: false };
      }
    }
    return { session: null, expired: false };
  }

  function pickTargetSession(opts = {}) {
    const cleanCode = normalizePairingCode(opts.sessionCode || opts.pairingCode || '');
    const cleanSessionId = typeof opts.sessionId === 'string' ? opts.sessionId.trim() : '';
    const boundSessionId =
      typeof opts.boundSessionId === 'string' ? opts.boundSessionId.trim() : '';

    if (cleanCode) {
      const { session, expired } = findSessionByPairingCode(cleanCode, {
        checkExpiry: Boolean(opts.requirePairingCode),
      });
      if (expired || !session) return null;
      if (cleanSessionId && session.sessionId !== cleanSessionId) {
        return null;
      }
      return session;
    }

    if (opts.requirePairingCode) {
      return null;
    }

    // Never silently fall back to another browser tab when an explicit sessionId was requested
    if (cleanSessionId) {
      return sessions.get(cleanSessionId) ?? null;
    }

    // Keep sticky session binding when a client has already targeted a tab
    if (boundSessionId) {
      return sessions.get(boundSessionId) ?? null;
    }

    const all = Array.from(sessions.values());
    if (all.length === 0) return null;
    all.sort((a, b) => {
      const leftReady = a.kernelStatus === 'ready' ? 1 : 0;
      const rightReady = b.kernelStatus === 'ready' ? 1 : 0;
      if (leftReady !== rightReady) return rightReady - leftReady;
      if (b.lastFocusedAt !== a.lastFocusedAt) return b.lastFocusedAt - a.lastFocusedAt;
      return b.connectedAt - a.connectedAt;
    });
    return all[0];
  }

  function listPublicSessions(includePairingCode = false) {
    return Array.from(sessions.values()).map((s) => ({
      sessionId: s.sessionId,
      ...(includePairingCode ? { pairingCode: s.pairingCode } : {}),
      projectName: s.projectName,
      activeScreenId: s.activeScreenId,
      selectedPaths: s.selectedPaths,
      kernelStatus: s.kernelStatus,
      connectedAt: s.connectedAt,
      lastFocusedAt: s.lastFocusedAt,
    }));
  }

  async function invokeSessionRpc(method, params = {}, opts = {}) {
    const cleanCode = normalizePairingCode(opts.sessionCode || opts.pairingCode || '');
    const cleanSessionId = typeof opts.sessionId === 'string' ? opts.sessionId.trim() : '';
    const boundSessionId =
      typeof opts.boundSessionId === 'string' ? opts.boundSessionId.trim() : '';
    const needCode = Boolean(opts.requirePairingCode || forceRequirePairingCode);
    const clientKey = opts.clientKey || '';

    if (needCode && clientKey) {
      const rate = checkPairingRateLimit(clientKey);
      if (rate.limited) {
        throw Object.assign(
          new Error(`Too many invalid pairing code attempts. Retry after ${rate.retryAfterSec}s.`),
          { httpStatus: 429, retryAfterSec: rate.retryAfterSec },
        );
      }
    }

    if (needCode && !cleanCode) {
      if (clientKey) recordPairingFailure(clientKey);
      throw Object.assign(
        new Error(
          'Pairing code required for remote UI Studio MCP access. Ask the user for the 6-character code shown in UI Studio top-right "Agent" panel, or connect using the full URL with ?code=XXXXXX.',
        ),
        { httpStatus: 401 },
      );
    }

    // Unbound MCP clients must choose a tab before reading its context or editing it.
    if (
      !cleanCode &&
      !cleanSessionId &&
      !boundSessionId &&
      (opts.requireExplicitMultiTabTarget || isSideEffectingRpcCall(method, params)) &&
      sessions.size > 1
    ) {
      const tabSummary = Array.from(sessions.values())
        .map((s) => `${s.projectName} (sessionId=${s.sessionId})`)
        .join('; ');
      throw Object.assign(
        new Error(
          `Multiple UI Studio browser tabs are connected (${sessions.size}). Refusing ambiguous '${method}' without an explicit sessionCode/sessionId or prior studio_get_context binding. Connected tabs: ${tabSummary}.`,
        ),
        { httpStatus: 409 },
      );
    }

    let expiredCode = false;
    if (cleanCode) {
      const syncLookup = findSessionByPairingCode(cleanCode, { checkExpiry: needCode });
      if (syncLookup.expired) {
        if (clientKey) recordPairingFailure(clientKey);
        throw Object.assign(
          new Error(
            'The supplied pairing code has expired. Click Refresh in UI Studio’s Agent panel to generate a new 6-character code.',
          ),
          { httpStatus: 401 },
        );
      }
      if (!syncLookup.session) {
        if (isRecentlyRotatedCode(cleanCode)) {
          throw Object.assign(
            new Error(
              'The supplied pairing code was rotated. Copy the new 6-character code from UI Studio’s Agent panel.',
            ),
            { httpStatus: needCode ? 401 : 404 },
          );
        }
        pruneResumablePairingCodes();
        const canWaitResume = RECENT_REFRESH_GRACE_MS > 0 && resumablePairingCodes.has(cleanCode);
        if (!canWaitResume) {
          if (clientKey) recordPairingFailure(clientKey);
          throw Object.assign(
            new Error(
              cleanSessionId
                ? `No active UI Studio browser tab matches the supplied pairing code and sessionId '${cleanSessionId}'.`
                : 'No active UI Studio browser tab matches the supplied pairing code. Please verify the 6-character code in UI Studio’s Agent panel (or keep that browser tab open).',
            ),
            { httpStatus: needCode ? 401 : 404 },
          );
        }
        const lookup = await waitForRecentResumedSession(cleanCode, { checkExpiry: needCode });
        expiredCode = lookup.expired;
      }
    }

    const target = pickTargetSession({
      sessionId: cleanSessionId,
      boundSessionId,
      sessionCode: cleanCode,
      requirePairingCode: needCode,
    });

    if (!target) {
      if (expiredCode) {
        if (clientKey) recordPairingFailure(clientKey);
        throw Object.assign(
          new Error(
            'The supplied pairing code has expired. Click Refresh in UI Studio’s Agent panel to generate a new 6-character code.',
          ),
          { httpStatus: 401 },
        );
      }
      if (cleanCode) {
        if (isRecentlyRotatedCode(cleanCode)) {
          throw Object.assign(
            new Error(
              'The supplied pairing code was rotated. Copy the new 6-character code from UI Studio’s Agent panel.',
            ),
            { httpStatus: needCode ? 401 : 404 },
          );
        }
        if (clientKey) recordPairingFailure(clientKey);
        throw Object.assign(
          new Error(
            cleanSessionId
              ? `No active UI Studio browser tab matches the supplied pairing code and sessionId '${cleanSessionId}'.`
              : 'No active UI Studio browser tab matches the supplied pairing code. Please verify the 6-character code in UI Studio’s Agent panel (or keep that browser tab open).',
          ),
          { httpStatus: needCode ? 401 : 404 },
        );
      }
      if (cleanSessionId) {
        return Promise.reject(
          Object.assign(
            new Error(
              `No active UI Studio browser tab matches sessionId '${cleanSessionId}'. The tab may have reloaded or closed; re-read context from the intended tab before retrying.`,
            ),
            { httpStatus: 404 },
          ),
        );
      }
      if (boundSessionId) {
        return Promise.reject(
          Object.assign(
            new Error(
              `The UI Studio browser tab previously bound to this MCP session ('${boundSessionId}') has disconnected or reloaded. Refusing to fall back to another open tab; pass an explicit sessionCode/sessionId or re-initialize the MCP session.`,
            ),
            { httpStatus: 409 },
          ),
        );
      }
      return Promise.reject(
        new Error(
          'No active Brookesia UI Studio browser tab is connected. Open UI Studio in your browser first.',
        ),
      );
    }

    touchMcpActivity();
    if (typeof opts.onTargetSelected === 'function') {
      opts.onTargetSelected(target.sessionId);
    }

    const timeoutMs = Math.max(1000, Math.min(60000, Number(opts.timeoutMs) || 20000));
    const requestId = crypto.randomUUID();
    const mcpCancelKey = typeof opts.mcpCancelKey === 'string' ? opts.mcpCancelKey : '';
    const configuredGraceMs =
      typeof hubOpts.lateCommitGraceMs === 'number' && hubOpts.lateCommitGraceMs >= 0
        ? hubOpts.lateCommitGraceMs
        : 5000;
    const lateCommitGraceMs =
      method === 'apply_ops' || method === 'undo_redo' ? configuredGraceMs : 0;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = pendingRpcs.get(requestId);
        if (!pending) return;
        if (lateCommitGraceMs > 0 && !pending.timedOut) {
          pending.timedOut = true;
          const targetSession = sessions.get(pending.sessionId);
          if (targetSession) {
            try {
              targetSession.socket.write(
                encodeWsText(JSON.stringify({ type: 'rpc_cancel', requestId, reason: 'timeout' })),
              );
            } catch {
              // ignore socket write error on cancel
            }
          }
          // Hold pending so a late alreadyCommitted result resolves cleanly instead of prompting duplicate retries.
          pending.graceTimer = setTimeout(() => {
            const stale = pendingRpcs.get(requestId);
            if (!stale) return;
            pendingRpcs.delete(requestId);
            if (stale.mcpCancelKey) unregisterCancelKey(stale.mcpCancelKey, requestId);
            stale.reject(
              Object.assign(
                new Error(
                  `UI Studio browser RPC timed out after ${timeoutMs}ms (commit status unknown; inspect current workspace state before retrying).`,
                ),
                { commitStatus: 'unknown' },
              ),
            );
          }, lateCommitGraceMs);
          return;
        }
        cancelPendingRpc(
          requestId,
          'timeout',
          `UI Studio browser RPC timed out after ${timeoutMs}ms`,
        );
      }, timeoutMs);

      pendingRpcs.set(requestId, {
        sessionId: target.sessionId,
        method,
        resolve,
        reject,
        timer,
        graceTimer: null,
        timedOut: false,
        ...(mcpCancelKey ? { mcpCancelKey } : {}),
      });
      if (mcpCancelKey) registerCancelKey(mcpCancelKey, requestId);

      try {
        const msg = JSON.stringify({
          type: 'rpc_request',
          requestId,
          method,
          params,
          timeoutMs,
        });
        target.socket.write(encodeWsText(msg));
      } catch (err) {
        clearTimeout(timer);
        pendingRpcs.delete(requestId);
        if (mcpCancelKey) unregisterCancelKey(mcpCancelKey, requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async function handleMcpJsonRpcMessage(message, ctx) {
    // JSON-RPC notifications carry no `id` and expect HTTP 202 Accepted with empty body
    if (
      !message ||
      typeof message !== 'object' ||
      !Object.prototype.hasOwnProperty.call(message, 'id')
    ) {
      if (
        message &&
        typeof message === 'object' &&
        message.method === 'notifications/cancelled' &&
        message.params &&
        Object.prototype.hasOwnProperty.call(message.params, 'requestId')
      ) {
        const cancelScope = ctx.mcpSessionId
          ? `sess:${ctx.mcpSessionId}`
          : ctx.requestPairingCode
            ? `code:${normalizePairingCode(ctx.requestPairingCode)}`
            : '';
        const cancelKey = getMcpCancelKey(cancelScope, message.params.requestId);
        if (cancelKey && !cancelByMcpRequest(cancelKey, 'cancelled by MCP client')) {
          // A separate notification may arrive while the tool request body is still buffered.
          const session = mcpHttpSessions.get(ctx.mcpSessionId);
          if (session) recordUnmatchedCancellation(session.unmatchedCancellations, cancelKey);
        }
      }
      return { statusCode: 202, body: null };
    }

    try {
      if (message.method === 'initialize') {
        const normalizedInitCode = normalizePairingCode(ctx.requestPairingCode || '');
        if (ctx.requirePairingCode) {
          const rate = checkPairingRateLimit(ctx.clientKey);
          if (rate.limited) {
            return {
              statusCode: 429,
              extraHeaders: { 'Retry-After': String(rate.retryAfterSec) },
              body: {
                jsonrpc: '2.0',
                id: message.id,
                error: {
                  code: -32000,
                  message: `Too many invalid pairing code attempts. Retry after ${rate.retryAfterSec}s.`,
                },
              },
            };
          }
        }
        const syncInitLookup = normalizedInitCode
          ? findSessionByPairingCode(normalizedInitCode, { checkExpiry: true })
          : { session: null, expired: false };
        pruneResumablePairingCodes();
        const shouldWaitInitResume = Boolean(
          normalizedInitCode &&
            !syncInitLookup.session &&
            !syncInitLookup.expired &&
            RECENT_REFRESH_GRACE_MS > 0 &&
            resumablePairingCodes.has(normalizedInitCode),
        );
        const lookup = shouldWaitInitResume
          ? await waitForRecentResumedSession(normalizedInitCode, { checkExpiry: true })
          : syncInitLookup;
        const pairedSession = lookup.session;
        if (!pairedSession && (ctx.requirePairingCode || normalizedInitCode)) {
          recordPairingFailure(ctx.clientKey);
          return {
            statusCode: 401,
            body: {
              jsonrpc: '2.0',
              id: message.id,
              error: {
                code: -32001,
                message: !normalizedInitCode
                  ? 'Pairing code required. Copy the connection settings from the Studio Agent panel.'
                  : lookup.expired
                    ? 'Pairing code expired. Refresh the code in the Studio Agent panel.'
                    : 'Pairing code does not match an active canvas. Check the code and keep the canvas tab open.',
              },
            },
          };
        }
        const mcpSessionId = crypto.randomUUID();
        const now = Date.now();
        const authenticated = Boolean(pairedSession) || !ctx.requirePairingCode;
        mcpHttpSessions.set(mcpSessionId, {
          mcpSessionId,
          boundSessionId: pairedSession?.sessionId ?? '',
          dispatchSeq: 0,
          boundSeq: 0,
          authenticated,
          createdAt: now,
          lastUsedAt: now,
          inflight: 0,
          unmatchedCancellations: new Map(),
        });
        trimMcpSessionPool(authenticated, mcpSessionId);
        if (authenticated) touchMcpActivity();
        else evaluateIdleExit();
        return {
          statusCode: 200,
          extraHeaders: { 'Mcp-Session-Id': mcpSessionId },
          body: {
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: message.params?.protocolVersion ?? '2025-03-26',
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
          },
        };
      }

      if (message.method === 'ping') {
        return { statusCode: 200, body: { jsonrpc: '2.0', id: message.id, result: {} } };
      }

      if (message.method === 'tools/list') {
        return {
          statusCode: 200,
          body: {
            jsonrpc: '2.0',
            id: message.id,
            result: { tools: STUDIO_MCP_TOOLS },
          },
        };
      }

      if (message.method === 'resources/list') {
        return {
          statusCode: 200,
          body: {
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
          },
        };
      }

      if (message.method === 'resources/read') {
        const uri = message.params?.uri;
        const found = STUDIO_MCP_RESOURCES.find((r) => r.uri === uri);
        if (!found) {
          return {
            statusCode: 200,
            body: {
              jsonrpc: '2.0',
              id: message.id,
              error: { code: -32602, message: `Unknown resource URI: ${String(uri)}` },
            },
          };
        }
        return {
          statusCode: 200,
          body: {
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
          },
        };
      }

      if (message.method === 'tools/call') {
        const name = message.params?.name;
        const args = message.params?.arguments ?? {};
        const mcpSess = ctx.mcpSessionId ? mcpHttpSessions.get(ctx.mcpSessionId) : undefined;
        const effectiveCode =
          normalizePairingCode(args.sessionCode || args.pairingCode || '') ||
          ctx.requestPairingCode;
        const hasExplicitTarget = Boolean(
          effectiveCode || (typeof args.sessionId === 'string' && args.sessionId.trim()),
        );
        const cancelScope = ctx.mcpSessionId
          ? `sess:${ctx.mcpSessionId}`
          : effectiveCode
            ? `code:${normalizePairingCode(effectiveCode)}`
            : '';
        const mcpCancelKey = getMcpCancelKey(cancelScope, message.id);
        if (consumeUnmatchedCancellation(mcpSess?.unmatchedCancellations, mcpCancelKey)) {
          throw new Error('UI Studio browser RPC was cancelled by MCP client');
        }

        const mapped = mapStudioToolToRpc(name, args);
        if (!mapped) {
          throw new Error(`Unknown tool: ${String(name)}`);
        }

        const reqSeq = mcpSess ? ++mcpSess.dispatchSeq : 0;
        let selectedSessionIdForCall = '';
        const rpcResult = await invokeSessionRpc(mapped.method, mapped.params, {
          sessionId: args.sessionId,
          boundSessionId: !hasExplicitTarget && mcpSess ? mcpSess.boundSessionId : '',
          sessionCode: effectiveCode,
          requireExplicitMultiTabTarget: true,
          requirePairingCode: ctx.requirePairingCode,
          clientKey: ctx.clientKey,
          mcpCancelKey,
          timeoutMs: mapped.timeoutMs,
          onTargetSelected: (selectedSessionId) => {
            selectedSessionIdForCall = selectedSessionId || '';
          },
        });

        const toolSucceeded = !(
          rpcResult &&
          typeof rpcResult === 'object' &&
          rpcResult.ok === false
        );
        if (
          mcpSess &&
          mcpHttpSessions.get(mcpSess.mcpSessionId) === mcpSess &&
          selectedSessionIdForCall &&
          toolSucceeded
        ) {
          if (reqSeq >= mcpSess.boundSeq && (hasExplicitTarget || !mcpSess.boundSessionId)) {
            mcpSess.boundSessionId = selectedSessionIdForCall;
            mcpSess.boundSeq = reqSeq;
          }
          mcpSess.lastUsedAt = Date.now();
          if (!mcpSess.authenticated) {
            mcpSess.authenticated = true;
            trimMcpSessionPool(true, mcpSess.mcpSessionId);
          }
          touchMcpActivity();
        }

        return {
          statusCode: 200,
          body: {
            jsonrpc: '2.0',
            id: message.id,
            result: formatMcpToolResult(rpcResult),
          },
        };
      }

      return {
        statusCode: 200,
        body: {
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: `Method not found: ${String(message.method)}` },
        },
      };
    } catch (err) {
      const rawStatus =
        err && typeof err === 'object' && typeof err.httpStatus === 'number' ? err.httpStatus : 200;
      const errStatus = rawStatus === 401 || rawStatus === 429 ? rawStatus : 200;
      const extraHeaders =
        errStatus === 429 && err && typeof err === 'object' && err.retryAfterSec
          ? { 'Retry-After': String(err.retryAfterSec) }
          : undefined;
      return {
        statusCode: errStatus,
        ...(extraHeaders ? { extraHeaders } : {}),
        body: {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                    ...(err && typeof err === 'object' && typeof err.alreadyCommitted === 'boolean'
                      ? {
                          alreadyCommitted: err.alreadyCommitted,
                          commitStatus: err.alreadyCommitted ? 'committed' : 'not_committed',
                        }
                      : err && typeof err === 'object' && typeof err.commitStatus === 'string'
                        ? { commitStatus: err.commitStatus }
                        : {}),
                    ...(err && typeof err === 'object' && err.partialResult !== undefined
                      ? { partialResult: err.partialResult }
                      : {}),
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        },
      };
    }
  }

  function handleHttpRequest(req, res) {
    let urlObj;
    try {
      urlObj = getRequestUrl(req);
    } catch {
      return false;
    }

    if (!urlObj) return false;
    const isMcpPath = urlObj.pathname === '/mcp' || urlObj.pathname === '/mcp/';
    const isAgentPath = urlObj.pathname.startsWith('/__studio_agent');
    if (!isMcpPath && !isAgentPath) {
      return false;
    }

    const loopback = isLoopbackRequest(req, trustProxyHeader);
    const requireCode = forceRequirePairingCode || !loopback;
    const clientKey = getClientRateLimitKey(req);

    // 1. Standard Streamable HTTP MCP endpoint (`/mcp`)
    if (isMcpPath) {
      const origin = req.headers.origin;
      const originTrusted = isTrustedOrigin(origin, req.headers.host, allowedOrigins);
      const corsHeaders = {
        ...(origin && originTrusted ? { 'Access-Control-Allow-Origin': origin } : {}),
        'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers':
          'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization, X-Studio-Pairing-Code',
        'Access-Control-Expose-Headers': 'Mcp-Session-Id',
      };

      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return true;
      }

      if (origin && !originTrusted) {
        sendJson(res, 403, { ok: false, error: 'Forbidden cross-origin MCP request' });
        return true;
      }

      const mcpSessionId = String(req.headers['mcp-session-id'] || '');
      pruneIdleMcpSessions(Date.now());
      if (req.method === 'DELETE' || req.method === 'GET') {
        if (mcpSessionId && !mcpHttpSessions.has(mcpSessionId)) {
          sendJson(res, 404, { ok: false, error: 'MCP session not found or expired' }, corsHeaders);
          return true;
        }
      }
      if (req.method === 'DELETE') {
        if (mcpSessionId) {
          mcpHttpSessions.delete(mcpSessionId);
          evaluateIdleExit();
        }
        res.writeHead(204, corsHeaders);
        res.end();
        return true;
      }

      if (req.method === 'GET') {
        // Inform Streamable HTTP clients that SSE streaming is not needed for this request/response server
        res.writeHead(405, {
          ...corsHeaders,
          Allow: 'POST, DELETE, OPTIONS',
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(
          JSON.stringify({
            ok: true,
            server: 'brookesia-ui-studio',
            transport: 'streamable-http',
            hint: 'Send MCP JSON-RPC 2.0 requests via POST /mcp (append ?code=XXXXXX when connecting to a hosted/remote UI Studio).',
          }),
        );
        return true;
      }

      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' }, corsHeaders);
        return true;
      }

      const requestPairingCode = extractRequestPairingCode(req, urlObj);
      let leasedSession;

      readJsonBody(req)
        .then(async (payload) => {
          pruneIdleMcpSessions(Date.now());
          leasedSession = mcpHttpSessions.get(mcpSessionId);
          if (mcpSessionId && !leasedSession) {
            sendJson(
              res,
              404,
              {
                jsonrpc: '2.0',
                id:
                  !Array.isArray(payload) &&
                  payload &&
                  typeof payload === 'object' &&
                  'id' in payload
                    ? payload.id
                    : null,
                error: {
                  code: -32001,
                  message: 'MCP session not found or expired. Re-initialize via POST /mcp.',
                },
              },
              corsHeaders,
            );
            return;
          }
          if (leasedSession) {
            leasedSession.inflight += 1;
            leasedSession.lastUsedAt = Date.now();
            if (leasedSession.authenticated) touchMcpActivity();
          }

          const ctx = {
            requestPairingCode,
            mcpSessionId,
            requirePairingCode: requireCode,
            clientKey,
          };

          if (Array.isArray(payload)) {
            const responses = [];
            let extraHeaders = {};
            let batchStatus = 200;
            for (const item of payload) {
              const out = await handleMcpJsonRpcMessage(item, ctx);
              if (out.extraHeaders) extraHeaders = { ...extraHeaders, ...out.extraHeaders };
              if (out.statusCode === 429 || (out.statusCode === 401 && batchStatus !== 429)) {
                batchStatus = out.statusCode;
              }
              if (out.body !== null) responses.push(out.body);
            }
            if (responses.length === 0) {
              res.writeHead(202, corsHeaders);
              res.end();
              return;
            }
            sendJson(res, batchStatus, responses, { ...corsHeaders, ...extraHeaders });
            return;
          }

          const out = await handleMcpJsonRpcMessage(payload, ctx);
          if (out.body === null) {
            res.writeHead(out.statusCode, { ...corsHeaders, ...out.extraHeaders });
            res.end();
            return;
          }
          sendJson(res, out.statusCode, out.body, { ...corsHeaders, ...out.extraHeaders });
        })
        .catch((err) => {
          sendJson(
            res,
            400,
            {
              jsonrpc: '2.0',
              id: null,
              error: {
                code: -32700,
                message: err instanceof Error ? err.message : String(err),
              },
            },
            corsHeaders,
          );
        })
        .finally(() => {
          if (!leasedSession) return;
          leasedSession.inflight -= 1;
          if (mcpHttpSessions.get(mcpSessionId) === leasedSession) {
            leasedSession.lastUsedAt = Date.now();
            if (leasedSession.authenticated) touchMcpActivity();
            else evaluateIdleExit();
          }
        });
      return true;
    }

    // 2. Internal browser & local stdio bridge endpoints (`/__studio_agent/*`)
    if (!isTrustedOrigin(req.headers.origin, req.headers.host, allowedOrigins)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden cross-origin request' });
      return true;
    }

    if (urlObj.pathname === '/__studio_agent/config' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        protocolVersion: 2,
        wsPath: '/__studio_agent/ws',
        mcpPath: '/mcp',
        isRemote: !loopback,
        requirePairingCode: requireCode,
        autoExitIdleMs,
      });
      return true;
    }

    if (urlObj.pathname === '/__studio_agent/status' && req.method === 'GET') {
      if (requireCode) {
        const rate = checkPairingRateLimit(clientKey);
        if (rate.limited) {
          sendJson(
            res,
            429,
            {
              ok: false,
              error: `Too many invalid pairing code attempts. Retry after ${rate.retryAfterSec}s.`,
            },
            { 'Retry-After': String(rate.retryAfterSec) },
          );
          return true;
        }
        // On hosted/remote deployments, never leak other users' session lists or pairing codes
        const reqCode = extractRequestPairingCode(req, urlObj);
        const rotated = Boolean(reqCode && isRecentlyRotatedCode(reqCode));
        const syncStatusLookup =
          reqCode && !rotated
            ? findSessionByPairingCode(reqCode, { checkExpiry: true })
            : { session: null, expired: false };
        pruneResumablePairingCodes();
        const shouldWaitStatusResume = Boolean(
          reqCode &&
            !rotated &&
            !syncStatusLookup.session &&
            !syncStatusLookup.expired &&
            RECENT_REFRESH_GRACE_MS > 0 &&
            resumablePairingCodes.has(reqCode),
        );
        if (reqCode && !rotated && !syncStatusLookup.session && !shouldWaitStatusResume) {
          recordPairingFailure(clientKey);
          sendJson(res, 200, {
            ok: true,
            requirePairingCode: true,
            matched: false,
            ...(syncStatusLookup.expired ? { expired: true } : {}),
            activeSessionId: null,
            sessions: [],
          });
          return true;
        }
        void (async () => {
          const lookup = shouldWaitStatusResume
            ? await waitForRecentResumedSession(reqCode, { checkExpiry: true })
            : syncStatusLookup;
          if (res.writableEnded || res.destroyed) return;
          if (reqCode && !lookup.session && !rotated && shouldWaitStatusResume) {
            recordPairingFailure(clientKey);
          }
          const matched = lookup.session;
          sendJson(res, 200, {
            ok: true,
            requirePairingCode: true,
            matched: Boolean(matched),
            ...(lookup.expired ? { expired: true } : {}),
            ...(rotated ? { rotated: true } : {}),
            activeSessionId: matched?.sessionId ?? null,
            sessions: matched
              ? [
                  {
                    sessionId: matched.sessionId,
                    projectName: matched.projectName,
                    activeScreenId: matched.activeScreenId,
                    selectedPaths: matched.selectedPaths,
                    kernelStatus: matched.kernelStatus,
                  },
                ]
              : [],
          });
        })();
        return true;
      }

      const active = pickTargetSession({});
      sendJson(res, 200, {
        ok: true,
        requirePairingCode: false,
        activeSessionId: active?.sessionId ?? null,
        sessions: listPublicSessions(false),
      });
      return true;
    }

    if (urlObj.pathname === '/__studio_agent/stdio' && ['POST', 'DELETE'].includes(req.method)) {
      const lease = String(req.headers['x-studio-stdio-session'] || '');
      pruneStdioSessions(Date.now());
      if (!stdioSessions.has(lease)) {
        sendJson(res, 404, { ok: false, error: 'Studio stdio session not found' });
        return true;
      }
      if (req.method === 'DELETE') {
        stdioSessions.delete(lease);
        evaluateIdleExit();
      } else {
        stdioSessions.set(lease, Date.now() + stdioLeaseMs);
        touchMcpActivity();
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (urlObj.pathname === '/__studio_agent/rpc' && req.method === 'POST') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json' });
        return true;
      }

      const requestPairingCode = extractRequestPairingCode(req, urlObj);

      readJsonBody(req)
        .then(async (body) => {
          const method = typeof body?.method === 'string' ? body.method : '';
          if (!method) {
            sendJson(res, 400, { ok: false, error: 'Missing RPC method' });
            return;
          }
          try {
            const mcpCancelKey = getStudioRpcCancelKey(clientKey, body.cancelKey);
            if (consumeUnmatchedCancellation(unmatchedRpcCancellations, mcpCancelKey)) {
              throw new Error('UI Studio browser RPC was cancelled by MCP client');
            }
            let selectedSessionId = '';
            const result = await invokeSessionRpc(method, body.params ?? {}, {
              sessionId: body.sessionId,
              boundSessionId: body.boundSessionId,
              sessionCode: body.sessionCode || body.pairingCode || requestPairingCode,
              requireExplicitMultiTabTarget: body.requireExplicitMultiTabTarget === true,
              requirePairingCode: requireCode,
              clientKey,
              mcpCancelKey,
              timeoutMs: body.timeoutMs,
              onTargetSelected: (sid) => {
                selectedSessionId = sid;
                const lease = body.stdioSessionId;
                if (typeof lease === 'string' && /^[a-f0-9-]{36}$/.test(lease)) {
                  if (!stdioSessions.has(lease) && stdioSessions.size >= 200) {
                    stdioSessions.delete(stdioSessions.keys().next().value);
                  }
                  stdioSessions.set(lease, Date.now() + stdioLeaseMs);
                  touchMcpActivity();
                }
              },
            });
            sendJson(res, 200, { ok: true, sessionId: selectedSessionId, result });
          } catch (rpcErr) {
            const errStatus =
              rpcErr &&
              typeof rpcErr === 'object' &&
              (rpcErr.httpStatus === 401 || rpcErr.httpStatus === 409 || rpcErr.httpStatus === 429)
                ? rpcErr.httpStatus
                : 200;
            const retryHeaders =
              errStatus === 429 && rpcErr && typeof rpcErr === 'object' && rpcErr.retryAfterSec
                ? { 'Retry-After': String(rpcErr.retryAfterSec) }
                : undefined;
            sendJson(
              res,
              errStatus,
              {
                ok: false,
                error: rpcErr instanceof Error ? rpcErr.message : String(rpcErr),
                ...(rpcErr &&
                typeof rpcErr === 'object' &&
                typeof rpcErr.alreadyCommitted === 'boolean'
                  ? {
                      alreadyCommitted: rpcErr.alreadyCommitted,
                      commitStatus: rpcErr.alreadyCommitted ? 'committed' : 'not_committed',
                    }
                  : rpcErr && typeof rpcErr === 'object' && typeof rpcErr.commitStatus === 'string'
                    ? { commitStatus: rpcErr.commitStatus }
                    : {}),
                ...(rpcErr && typeof rpcErr === 'object' && rpcErr.partialResult !== undefined
                  ? { partialResult: rpcErr.partialResult }
                  : {}),
                ...(requireCode ? {} : { sessions: listPublicSessions(false) }),
              },
              retryHeaders,
            );
          }
        })
        .catch((err) => {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return true;
    }

    if (urlObj.pathname === '/__studio_agent/cancel' && req.method === 'POST') {
      readJsonBody(req)
        .then((body) => {
          const cancelKey = getStudioRpcCancelKey(clientKey, body?.cancelKey);
          let cancelled = 0;
          if (cancelKey) {
            cancelled = cancelByMcpRequest(cancelKey, 'cancelled by MCP client');
            if (cancelled === 0) {
              recordUnmatchedCancellation(unmatchedRpcCancellations, cancelKey);
            }
          }
          sendJson(res, 200, { ok: true, cancelled });
        })
        .catch((err) => {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return true;
    }

    sendJson(res, 404, { ok: false, error: 'Unknown /__studio_agent endpoint' });
    return true;
  }

  function attachServer(httpServer, attachOpts = {}) {
    const rejectUnknownUpgrades = Boolean(attachOpts.rejectUnknownUpgrades);
    httpServer.on('upgrade', (req, socket, head) => {
      let urlObj;
      try {
        urlObj = getRequestUrl(req);
      } catch {
        if (rejectUnknownUpgrades) {
          socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
        return;
      }
      if (urlObj?.pathname !== '/__studio_agent/ws') {
        if (rejectUnknownUpgrades) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      if (!isTrustedOrigin(req.headers.origin, req.headers.host, allowedOrigins)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      // Validate Sec-WebSocket-Key BEFORE consuming any single-use wsToken so malformed handshakes cannot burn it.
      const wsKey = req.headers['sec-websocket-key'];
      if (!wsKey || typeof wsKey !== 'string') {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      const rawProtocols = String(req.headers['sec-websocket-protocol'] || '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const selectedSubprotocol = rawProtocols.includes('brookesia-studio')
        ? 'brookesia-studio'
        : '';
      const protocolTokenEntry = rawProtocols.find((p) => p.startsWith('ws-token.'));
      const protocolBootstrapToken = protocolTokenEntry
        ? protocolTokenEntry.slice('ws-token.'.length)
        : '';

      const wsLoopback = isLoopbackRequest(req, trustProxyHeader);
      if (!wsLoopback) {
        // Guard against DNS rebinding, spoofed Origin headers, and unauthenticated remote WS tab injection:
        // non-loopback upgrades must present either:
        //   (a) a single-use server-issued wsToken (via Sec-WebSocket-Protocol `ws-token.<tok>` or query fallback),
        //   (b) a valid resumable (code, resumeToken) pair for a recently disconnected tab, or
        //   (c) an active non-expired pairing code.
        const wsClientKey = getClientRateLimitKey(req);
        const wsRate = checkPairingRateLimit(wsClientKey);
        if (wsRate.limited) {
          socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const wsBootstrapToken = protocolBootstrapToken || urlObj.searchParams.get('wsToken') || '';
        const wsResumeToken =
          urlObj.searchParams.get('resumeToken') ||
          String(req.headers['x-studio-resume-token'] || '');
        const wsCode = extractRequestPairingCode(req, urlObj);
        const bootstrapAllowed =
          Boolean(wsBootstrapToken) &&
          consumeWsBootstrapToken(wsBootstrapToken, req);
        const resumeAllowed = !bootstrapAllowed && matchesResumablePairing(wsCode, wsResumeToken);
        const matched =
          !bootstrapAllowed && !resumeAllowed && wsCode
            ? findSessionByPairingCode(wsCode, { checkExpiry: true })
            : null;
        const activePairingAllowed = Boolean(matched && matched.session && !matched.expired);
        if (!bootstrapAllowed && !resumeAllowed && !activePairingAllowed) {
          recordPairingFailure(wsClientKey);
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      }

      const accept = crypto
        .createHash('sha1')
        .update(wsKey + WS_GUID)
        .digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          ...(selectedSubprotocol ? [`Sec-WebSocket-Protocol: ${selectedSubprotocol}`] : []),
          '\r\n',
        ].join('\r\n'),
      );
      socket.setNoDelay(true);

      const sessionId = crypto.randomUUID();
      const pairingCode = allocateUniquePairingCode();
      const resumeToken = generateResumeToken();
      const now = Date.now();
      const pairingCodeExpiresAt = pairingCodeTtlMs > 0 ? now + pairingCodeTtlMs : 0;
      let unansweredHeartbeatIntervals = 0;
      const heartbeatTimer =
        wsHeartbeatIntervalMs > 0
          ? setInterval(() => {
              if (socket.destroyed) return;
              // Allow two intervals for a Pong or any other valid client frame.
              if (!socket.writable || unansweredHeartbeatIntervals >= 2) {
                socket.destroy();
                return;
              }
              if (unansweredHeartbeatIntervals++ !== 0) return;
              try {
                socket.write(encodeWsFrame(0x09, Buffer.alloc(0)));
              } catch {
                socket.destroy();
              }
            }, wsHeartbeatIntervalMs)
          : null;
      heartbeatTimer?.unref?.();

      const session = {
        sessionId,
        pairingCode,
        resumeToken,
        pairingCodeExpiresAt,
        clientKey: getClientRateLimitKey(req),
        socket,
        heartbeatTimer,
        projectName: 'Brookesia UI',
        activeScreenId: '',
        selectedPaths: [],
        kernelStatus: 'booting',
        connectedAt: now,
        lastFocusedAt: 0,
      };
      sessions.set(sessionId, session);
      hasEverConnectedTab = true;
      idleSince = null;
      evaluateIdleExit();

      try {
        socket.write(
          encodeWsText(
            JSON.stringify({
              type: 'welcome',
              sessionId,
              pairingCode,
              resumeToken,
              pairingCodeExpiresAt,
            }),
          ),
        );
      } catch {
        // ignore
      }

      attachWsFrameReader(socket, {
        onActivity: () => {
          unansweredHeartbeatIntervals = 0;
        },
        onTextMessage: (rawText) => {
          let msg;
          try {
            msg = JSON.parse(rawText);
          } catch {
            return;
          }
          if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;

          if (msg.type === 'rotate_pairing_code') {
            const oldCode = session.pairingCode;
            resumablePairingCodes.delete(oldCode);
            notifyResumeWaiters(oldCode);
            if (oldCode) {
              recentlyRotatedCodes.set(oldCode, Date.now());
              pruneRecentlyRotatedCodes();
            }
            session.pairingCode = allocateUniquePairingCode();
            session.resumeToken = generateResumeToken();
            session.pairingCodeExpiresAt = pairingCodeTtlMs > 0 ? Date.now() + pairingCodeTtlMs : 0;
            try {
              socket.write(
                encodeWsText(
                  JSON.stringify({
                    type: 'pairing_code_updated',
                    sessionId,
                    pairingCode: session.pairingCode,
                    resumeToken: session.resumeToken,
                    pairingCodeExpiresAt: session.pairingCodeExpiresAt,
                  }),
                ),
              );
            } catch {
              // ignore
            }
            return;
          }

          if (msg.type === 'hello' || msg.type === 'state_sync') {
            if (msg.type === 'hello' && pairingResumeGraceMs > 0) {
              const requestedCode = normalizePairingCode(msg.resumePairingCode || '');
              const requestedToken =
                typeof msg.resumeToken === 'string' ? msg.resumeToken.trim() : '';
              if (requestedCode && requestedToken && requestedCode !== session.pairingCode) {
                pruneResumablePairingCodes();
                const reserved = resumablePairingCodes.get(requestedCode);
                const alreadyLive = findSessionByPairingCode(requestedCode).session;
                if (reserved && !alreadyLive && tokensMatch(reserved.resumeToken, requestedToken)) {
                  resumablePairingCodes.delete(requestedCode);
                  session.pairingCode = requestedCode;
                  session.resumeToken = generateResumeToken();
                  session.pairingCodeExpiresAt =
                    pairingCodeTtlMs > 0 ? Date.now() + pairingCodeTtlMs : 0;
                  notifyResumeWaiters(requestedCode);
                  try {
                    socket.write(
                      encodeWsText(
                        JSON.stringify({
                          type: 'pairing_code_updated',
                          sessionId,
                          pairingCode: session.pairingCode,
                          resumeToken: session.resumeToken,
                          pairingCodeExpiresAt: session.pairingCodeExpiresAt,
                          resumed: true,
                        }),
                      ),
                    );
                  } catch {
                    // ignore
                  }
                }
              }
            }
            if (typeof msg.projectName === 'string') session.projectName = msg.projectName;
            if (typeof msg.activeScreenId === 'string') session.activeScreenId = msg.activeScreenId;
            if (Array.isArray(msg.selectedPaths)) session.selectedPaths = msg.selectedPaths;
            if (typeof msg.kernelStatus === 'string') session.kernelStatus = msg.kernelStatus;
            if (msg.focused === true) {
              session.lastFocusedAt = Date.now();
            }
            return;
          }

          if (msg.type === 'rpc_result' && typeof msg.requestId === 'string') {
            const pending = pendingRpcs.get(msg.requestId);
            if (!pending || pending.sessionId !== sessionId) return;
            clearTimeout(pending.timer);
            if (pending.graceTimer) clearTimeout(pending.graceTimer);
            pendingRpcs.delete(msg.requestId);
            if (pending.mcpCancelKey) unregisterCancelKey(pending.mcpCancelKey, msg.requestId);
            if (msg.ok === true) {
              pending.resolve(msg.result);
              return;
            }
            const resultError = Object.assign(
              new Error(
                msg.ok === false && typeof msg.error === 'string' && msg.error.trim()
                  ? msg.error
                  : 'Studio browser execution failed',
              ),
              {
                ...(typeof msg.alreadyCommitted === 'boolean'
                  ? {
                      alreadyCommitted: msg.alreadyCommitted,
                      commitStatus: msg.alreadyCommitted ? 'committed' : 'not_committed',
                    }
                  : {}),
                ...(msg.result !== undefined ? { partialResult: msg.result } : {}),
              },
            );
            pending.reject(resultError);
          }
        },
        onClose: () => {
          if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
          sessions.delete(sessionId);
          if (pairingResumeGraceMs > 0 && session.pairingCode && session.resumeToken) {
            const now = Date.now();
            const notExpired =
              session.pairingCodeExpiresAt <= 0 || session.pairingCodeExpiresAt > now;
            if (notExpired) {
              resumablePairingCodes.set(session.pairingCode, {
                resumeToken: session.resumeToken,
                expiresAt: now + pairingResumeGraceMs,
                disconnectedAt: now,
              });
              pruneResumablePairingCodes(now);
            }
          }
          for (const [reqId, pending] of pendingRpcs.entries()) {
            if (pending.sessionId === sessionId) {
              clearTimeout(pending.timer);
              if (pending.graceTimer) clearTimeout(pending.graceTimer);
              pendingRpcs.delete(reqId);
              if (pending.mcpCancelKey) unregisterCancelKey(pending.mcpCancelKey, reqId);
              pending.reject(new Error('UI Studio browser tab disconnected during RPC'));
            }
          }
          evaluateIdleExit();
        },
      });

      if (head && head.length > 0) {
        socket.emit('data', head);
      }
    });

    httpServer.on('close', () => {
      closeAll();
    });
  }

  function closeAll() {
    clearIdleExitTimer();
    for (const [reqId, pending] of pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      if (pending.graceTimer) clearTimeout(pending.graceTimer);
      if (pending.mcpCancelKey) unregisterCancelKey(pending.mcpCancelKey, reqId);
      pending.reject(new Error('Studio Agent Hub closed'));
    }
    pendingRpcs.clear();
    mcpCancelKeyToRpcIds.clear();
    unmatchedRpcCancellations.clear();
    for (const s of sessions.values()) {
      if (s.heartbeatTimer) clearInterval(s.heartbeatTimer);
      try {
        s.socket.destroy();
      } catch {
        // ignore
      }
    }
    sessions.clear();
    resumablePairingCodes.clear();
    recentlyRotatedCodes.clear();
    for (const code of Array.from(resumeWaiters.keys())) {
      notifyResumeWaiters(code);
    }
    resumeWaiters.clear();
    mcpHttpSessions.clear();
    stdioSessions.clear();
  }

  return {
    handleHttpRequest,
    attachServer,
    invokeSessionRpc,
    listPublicSessions,
    pickTargetSession,
    getIdleState,
    issueWsBootstrapToken,
    hasTrustedProxyHeader,
    closeAll,
  };
}
