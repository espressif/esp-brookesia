import { Bot, Check, Copy, Link2, RefreshCw, RotateCcw, Sparkles, Terminal, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '../browser-clipboard.ts';
import type {
  AgentActivityLogItem,
  AgentBridgeConnectionStatus,
} from '../agent/useStudioAgentBridge.ts';

export interface AgentBridgePopoverProps {
  top: number;
  left: number;
  connectionStatus: AgentBridgeConnectionStatus;
  sessionId: string;
  pairingCode: string;
  mcpUrl: string;
  mcpUrlWithCode: string;
  requirePairingCode: boolean;
  autoExitIdleMs?: number;
  onRotatePairingCode: () => void;
  agentBusyLabel: string;
  activeScreenId: string;
  selectedPaths: string[];
  activityLog: AgentActivityLogItem[];
  canUndo: boolean;
  onUndo: () => void;
  onClose: () => void;
}

const NPX_PLUGIN_CMD = 'npx @brookesia/app-dev-plugin';

export function AgentBridgePopover({
  top,
  left,
  connectionStatus,
  sessionId,
  pairingCode,
  mcpUrl,
  mcpUrlWithCode,
  requirePairingCode,
  autoExitIdleMs = 0,
  onRotatePairingCode,
  agentBusyLabel,
  activeScreenId,
  selectedPaths,
  activityLog,
  canUndo,
  onUndo,
  onClose,
}: AgentBridgePopoverProps) {
  const [connectTab, setConnectTab] = useState<'url' | 'plugin'>('url');
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [copyFallback, setCopyFallback] = useState<{ label: string; text: string } | null>(null);
  const copyScope = useRef({ active: true, sequence: 0 });
  const copiedResetTimer = useRef<number | undefined>(undefined);
  const invalidateCopies = useCallback(() => {
    copyScope.current.sequence += 1;
    window.clearTimeout(copiedResetTimer.current);
    setCopiedKey('');
    setCopyFallback(null);
  }, []);
  useEffect(() => {
    copyScope.current.active = true;
    invalidateCopies();
    return () => {
      copyScope.current.active = false;
      copyScope.current.sequence += 1;
      window.clearTimeout(copiedResetTimer.current);
    };
  }, [sessionId, pairingCode, mcpUrl, mcpUrlWithCode, requirePairingCode, invalidateCopies]);

  const copyText = async (key: string, text: string, label?: string) => {
    const sequence = ++copyScope.current.sequence;
    const isCurrent = () => copyScope.current.active && copyScope.current.sequence === sequence;
    const markCopied = () => {
      setCopyFallback(null);
      setCopiedKey(key);
      window.clearTimeout(copiedResetTimer.current);
      copiedResetTimer.current = window.setTimeout(
        () => setCopiedKey((cur) => (cur === key ? '' : cur)),
        1800,
      );
    };

    const copied = await copyTextToClipboard(text, isCurrent);
    if (!isCurrent()) return;
    if (copied) {
      markCopied();
      return;
    }

    setCopyFallback({
      label: label || key,
      text,
    });
  };

  const endpointUrl = mcpUrl || 'http://127.0.0.1:5178/mcp';
  const displayUrl = mcpUrlWithCode || endpointUrl;
  const urlMcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'brookesia-ui-studio': {
          url: requirePairingCode ? endpointUrl : displayUrl,
          ...(requirePairingCode && pairingCode
            ? { headers: { 'X-Studio-Pairing-Code': pairingCode } }
            : {}),
        },
      },
    },
    null,
    2,
  );

  const statusBadge = (() => {
    if (agentBusyLabel) {
      return { color: '#38bdf8', text: `执行中：${agentBusyLabel}` };
    }
    switch (connectionStatus) {
      case 'ready':
        return {
          color: '#34d399',
          text: requirePairingCode
            ? '在线实时桥已连接（凭配对码独占当前画布）'
            : '本地实时桥已连接（MCP 可直接读写此画布）',
        };
      case 'connecting':
      case 'probing':
        return { color: '#fbbf24', text: '正在探测实时桥…' };
      case 'disconnected':
        return { color: '#f87171', text: '连接已断开，正在重连…' };
      case 'unavailable':
      default:
        return {
          color: '#94a3b8',
          text: '当前为纯静态页面（本地运行 brookesia studio 即可开启实时桥）',
        };
    }
  })();

  return (
    <div
      data-testid='agent-bridge-popover'
      className='studio-floating-popover'
      style={{
        position: 'fixed',
        top,
        left,
        width: 416,
        zIndex: 1200,
        padding: '12px 14px',
        borderRadius: 12,
        background: 'var(--bg-elevated, #111827)',
        border: '1px solid rgba(56, 189, 248, 0.28)',
        boxShadow: '0 18px 40px rgba(0, 0, 0, 0.48)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 10,
        }}
      >
        <div
          style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: 13 }}
        >
          <Bot size={15} color='#38bdf8' />
          <span>Agent 实时协作 (MCP)</span>
        </div>
        <button
          type='button'
          className='studio-btn ghost icon-only'
          onClick={onClose}
          title='关闭面板'
        >
          <X size={13} />
        </button>
      </div>

      {/* Status + Pairing Code Banner */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '7px 10px',
          borderRadius: 8,
          background: 'rgba(15, 23, 42, 0.72)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          fontSize: 12,
          marginBottom: 9,
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: statusBadge.color,
            flexShrink: 0,
          }}
        />
        <span style={{ color: '#e2e8f0', flex: 1 }}>{statusBadge.text}</span>
        {sessionId && (
          <code style={{ fontSize: 10.5, color: '#64748b' }}>#{sessionId.slice(0, 6)}</code>
        )}
      </div>

      {pairingCode && (
        <div
          data-testid='agent-pairing-code-bar'
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '7px 10px',
            borderRadius: 8,
            background: 'rgba(52, 211, 153, 0.08)',
            border: '1px solid rgba(52, 211, 153, 0.24)',
            marginBottom: 10,
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ color: '#94a3b8', fontSize: 11.5 }}>画布配对码</span>
            <code
              data-testid='agent-pairing-code-value'
              style={{
                fontSize: 13.5,
                fontWeight: 700,
                letterSpacing: '0.14em',
                color: '#6ee7b7',
                background: 'rgba(15, 23, 42, 0.8)',
                padding: '2px 8px',
                borderRadius: 6,
              }}
            >
              {pairingCode}
            </code>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type='button'
              className='studio-btn ghost'
              style={{ fontSize: 11, padding: '2px 7px', height: 22 }}
              onClick={() => void copyText('code', pairingCode)}
              title='复制 6 位配对码'
            >
              {copiedKey === 'code' ? <Check size={11} color='#34d399' /> : <Copy size={11} />}
              {copiedKey === 'code' ? '已复制' : '复制'}
            </button>
            <button
              type='button'
              className='studio-btn ghost icon-only'
              style={{ height: 22, width: 22 }}
              onClick={() => {
                invalidateCopies();
                onRotatePairingCode();
              }}
              title='刷新配对码（旧链接立即失效）'
            >
              <RefreshCw size={11} />
            </button>
          </div>
        </div>
      )}

      {/* Live Shared Selection Context */}
      <div
        style={{
          padding: '8px 10px',
          borderRadius: 8,
          background: 'rgba(56, 189, 248, 0.07)',
          border: '1px solid rgba(56, 189, 248, 0.18)',
          marginBottom: 10,
          fontSize: 12,
        }}
      >
        <div style={{ color: '#7dd3fc', fontWeight: 600, marginBottom: 3 }}>
          <Sparkles size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />
          当前共享给 Agent 的焦点
        </div>
        <div style={{ color: '#cbd5e1', wordBreak: 'break-all', fontSize: 11.5 }}>
          页面：<code>{activeScreenId}</code> · 选中：
          <code>{selectedPaths.length > 0 ? selectedPaths.join(', ') : `/${activeScreenId}`}</code>
        </div>
      </div>

      {/* Recent AI Activity Feed */}
      <div style={{ marginBottom: 10 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 11.5,
            fontWeight: 600,
            color: '#94a3b8',
            marginBottom: 6,
          }}
        >
          <span>最近 AI 协作记录 ({activityLog.length})</span>
          {activityLog.length > 0 && canUndo && (
            <button
              type='button'
              className='studio-btn ghost'
              style={{ fontSize: 11, padding: '2px 7px', height: 22 }}
              onClick={onUndo}
            >
              <RotateCcw size={11} /> 撤回上一步
            </button>
          )}
        </div>
        {activityLog.length === 0 ? (
          <div
            style={{
              padding: '9px',
              borderRadius: 8,
              background: 'rgba(15, 23, 42, 0.5)',
              border: '1px dashed rgba(255, 255, 255, 0.09)',
              color: '#64748b',
              fontSize: 11.5,
              textAlign: 'center',
            }}
          >
            暂无 AI 修改记录。用下方 URL 或一键命令接入后即可对话画图。
          </div>
        ) : (
          <div
            style={{
              maxHeight: 128,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {activityLog.map((item) => (
              <div
                key={item.id}
                style={{
                  padding: '6px 8px',
                  borderRadius: 7,
                  background:
                    item.status === 'rolled_back'
                      ? 'rgba(239, 68, 68, 0.09)'
                      : 'rgba(15, 23, 42, 0.72)',
                  border:
                    item.status === 'rolled_back'
                      ? '1px solid rgba(239, 68, 68, 0.28)'
                      : '1px solid rgba(255, 255, 255, 0.07)',
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontWeight: 600, color: '#e2e8f0' }}>{item.summary}</span>
                  <span style={{ color: '#64748b', fontSize: 10.5, flexShrink: 0 }}>
                    {new Date(item.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                {item.error ? (
                  <div style={{ color: '#fca5a5', fontSize: 11, marginTop: 2 }}>
                    自动回滚：{item.error}
                  </div>
                ) : (
                  item.notes.length > 0 && (
                    <div style={{ color: '#94a3b8', fontSize: 11, marginTop: 2 }}>
                      {item.notes.slice(0, 2).join(' · ')}
                    </div>
                  )
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Zero-Local-Path Developer Connection Tabs */}
      <div>
        <div
          style={{
            display: 'flex',
            gap: 6,
            marginBottom: 7,
          }}
        >
          <button
            type='button'
            data-testid='tab-mcp-url'
            className={`studio-btn ghost ${connectTab === 'url' ? 'active' : ''}`}
            style={{ flex: 1, fontSize: 11.5, height: 26 }}
            onClick={() => setConnectTab('url')}
          >
            <Link2 size={11} /> 网址直连 (推荐 · 零安装)
          </button>
          <button
            type='button'
            data-testid='tab-mcp-plugin'
            className={`studio-btn ghost ${connectTab === 'plugin' ? 'active' : ''}`}
            style={{ flex: 1, fontSize: 11.5, height: 26 }}
            onClick={() => setConnectTab('plugin')}
          >
            <Terminal size={11} /> 一键插件 (npx)
          </button>
        </div>

        {connectTab === 'url' ? (
          <div>
            {requirePairingCode && (
              <p style={{ margin: '0 0 5px', fontSize: 11, color: '#94a3b8' }}>
                仅支持单行 URL 的客户端可使用下方兼容链接。链接查询串含配对码，请勿写入公开日志。
              </p>
            )}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                marginBottom: 6,
              }}
            >
              <code
                data-testid='agent-mcp-url-value'
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: 7,
                  background: '#090d16',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  color: '#7dd3fc',
                  fontSize: 11,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={displayUrl}
              >
                {displayUrl}
              </code>
              <button
                type='button'
                data-testid='btn-copy-mcp-url'
                className='studio-btn ghost'
                style={{ fontSize: 11, padding: '2px 8px', height: 26, flexShrink: 0 }}
                onClick={() => void copyText('url', displayUrl)}
              >
                {copiedKey === 'url' ? <Check size={11} color='#34d399' /> : <Copy size={11} />}
                {copiedKey === 'url' ? '已复制' : requirePairingCode ? '复制兼容链接' : '复制 URL'}
              </button>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 11,
                color: '#94a3b8',
                marginBottom: 4,
              }}
            >
              <span>
                {requirePairingCode
                  ? '推荐复制 JSON，通过 HTTP 请求头配对'
                  : '填入上方 URL，或复制下方 JSON 配置'}
              </span>
              <button
                type='button'
                data-testid='btn-copy-mcp-config'
                className='studio-btn ghost'
                style={{ fontSize: 11, padding: '1px 7px', height: 20 }}
                onClick={() => void copyText('json', urlMcpSnippet)}
              >
                {copiedKey === 'json' ? <Check size={10} color='#34d399' /> : <Copy size={10} />}
                {copiedKey === 'json' ? '已复制' : 'JSON'}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                padding: '7px 9px',
                borderRadius: 8,
                background: '#090d16',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                color: '#cbd5e1',
                fontSize: 10.8,
                lineHeight: 1.4,
                overflowX: 'auto',
              }}
            >
              {urlMcpSnippet}
            </pre>
          </div>
        ) : (
          <div>
            <div
              style={{
                fontSize: 11.5,
                color: '#cbd5e1',
                marginBottom: 6,
                lineHeight: 1.5,
              }}
            >
              使用 <code>@brookesia/app-dev-plugin</code> 一条命令自动写入 Cursor / Claude Code /
              Codex / Windsurf 的 MCP 配置（内置 UI Studio 画布协作 + 构建仿真全套工具）：
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <code
                style={{
                  flex: 1,
                  padding: '6px 9px',
                  borderRadius: 7,
                  background: '#090d16',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  color: '#6ee7b7',
                  fontSize: 11.5,
                }}
              >
                {NPX_PLUGIN_CMD}
              </code>
              <button
                type='button'
                data-testid='btn-copy-npx-cmd'
                className='studio-btn ghost'
                style={{ fontSize: 11, padding: '2px 8px', height: 28, flexShrink: 0 }}
                onClick={() => void copyText('npx', NPX_PLUGIN_CMD)}
              >
                {copiedKey === 'npx' ? <Check size={11} color='#34d399' /> : <Copy size={11} />}
                {copiedKey === 'npx' ? '已复制' : '复制命令'}
              </button>
            </div>
          </div>
        )}

        {copyFallback && (
          <div
            data-testid='agent-copy-fallback'
            style={{
              marginTop: 8,
              padding: '8px 9px',
              borderRadius: 8,
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 11,
                color: '#fcd34d',
                marginBottom: 6,
              }}
            >
              <span>浏览器暂时无法自动复制，请选中下方内容手动复制。</span>
              <button
                type='button'
                className='studio-btn ghost'
                style={{ fontSize: 10.5, padding: '1px 6px', height: 20 }}
                onClick={() => setCopyFallback(null)}
              >
                关闭
              </button>
            </div>
            <textarea
              readOnly
              rows={Math.min(5, Math.max(2, copyFallback.text.split('\n').length))}
              value={copyFallback.text}
              onFocus={(e) => e.currentTarget.select()}
              style={{
                width: '100%',
                resize: 'vertical',
                borderRadius: 6,
                padding: '6px 8px',
                background: '#090d16',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                color: '#e2e8f0',
                fontFamily: 'monospace',
                fontSize: 11,
                boxSizing: 'border-box',
              }}
            />
          </div>
        )}

        <div
          style={{
            marginTop: 10,
            paddingTop: 8,
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            fontSize: 11,
            color: '#64748b',
            lineHeight: 1.45,
          }}
        >
          {autoExitIdleMs > 0
            ? `退出说明：当前已启用空闲自动退出——当最后一个浏览器标签页断开且无活跃 MCP Agent 超过 ${Math.max(1, Math.round(autoExitIdleMs / 1000))} 秒后自动停止；也可直接关闭启动终端/窗口退出。`
            : '退出说明：关闭浏览器标签页不会停止本地服务（重开页面即可续连）；关闭启动终端或轻量包窗口才算退出。'}
        </div>
      </div>
    </div>
  );
}
