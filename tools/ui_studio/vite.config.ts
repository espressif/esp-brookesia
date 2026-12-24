import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createStudioAgentHub } from './bin/studio-agent-hub.mjs';
import { createStudioWorkspaceFsHandler } from './bin/studio-workspace-fs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function computeDeterministicBuildId(): string {
  const wasmDir = path.join(__dirname, 'public', 'wasm');
  const hash = crypto.createHash('sha256');
  let hashedAny = false;
  for (const name of [
    'brookesia_gui_wasm.mjs',
    'brookesia_gui_wasm.wasm',
    'brookesia_gui_wasm.data',
  ]) {
    const filePath = path.join(wasmDir, name);
    if (fs.existsSync(filePath)) {
      hash.update(name);
      hash.update('\0');
      hash.update(fs.readFileSync(filePath));
      hashedAny = true;
    }
  }
  return hashedAny ? hash.digest('hex').slice(0, 12) : 'dev-wasm';
}

function isLoopbackHost(host: unknown): boolean {
  if (host === undefined || host === false) return true;
  if (host === true) return false;
  const clean = String(host)
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return clean === '' || clean === '127.0.0.1' || clean === 'localhost' || clean === '::1';
}

function studioAgentBridgePlugin(): Plugin {
  return {
    name: 'brookesia-studio-agent-bridge',
    configureServer(server) {
      const hub = createStudioAgentHub({
        requirePairingCode: false,
        basePath: server.config.base,
      });
      const workspaceFs = createStudioWorkspaceFsHandler({
        allowLocalFs: isLoopbackHost(server.config.server.host),
      });
      server.middlewares.use((req, res, next) => {
        if (workspaceFs.handleHttpRequest(req, res)) return;
        if (!hub.handleHttpRequest(req, res)) next();
      });
      if (server.httpServer) {
        hub.attachServer(server.httpServer);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), studioAgentBridgePlugin()],
  define: {
    __STUDIO_BUILD_ID__: JSON.stringify(computeDeterministicBuildId()),
  },
  server: {
    host: '127.0.0.1',
    port: 5178,
    fs: {
      allow: ['..'],
    },
  },
  assetsInclude: ['**/*.wasm', '**/*.data'],
});
