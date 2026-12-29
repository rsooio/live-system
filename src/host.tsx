// 唯一的 React root：在后台页隐藏 DOM 中挂载，所有可见窗口都是 portal 目标。
// 组件定义来自运行时 globalThis，窗口页面不再加载 react-dom 或调用 require。
import * as React from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';

interface PortalEntry {
  id: number;
  name: string;
  container: Element;
  render: () => React.ReactNode;
}

const entries = new Map<number, PortalEntry>();
const listeners = new Set<() => void>();
let version = 0;
let nextPortalId = 1;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): number {
  return version;
}

function emit(): void {
  version++;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* ignore subscriber errors */
    }
  }
}

export const liveHost = {
  addPortal(name: string, container: Element, render: () => React.ReactNode): number {
    const id = nextPortalId++;
    entries.set(id, { id, name: String(name || ''), container, render });
    emit();
    return id;
  },
  removePortal(id: number): void {
    if (entries.delete(id)) emit();
  },
  inspect(): Array<{ id: number; name: string; container: string }> {
    return [...entries.values()].map((entry) => ({
      id: entry.id,
      name: entry.name,
      container: String((entry.container as any)?.id || entry.container?.tagName || ''),
    }));
  },
};

class PortalErrorBoundary extends React.Component<
  { name: string; children?: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error): void {
    console.error(`[live] 窗口渲染失败 (${this.props.name}):`, error);
  }

  render(): React.ReactNode {
    if (this.state.error) {
      const message = this.state.error?.message || String(this.state.error);
      return (
        <div
          style={{
            boxSizing: 'border-box',
            padding: '24px',
            fontFamily: 'ui-sans-serif, system-ui, sans-serif',
            color: '#b91c1c',
            background: '#fef2f2',
            minHeight: '100vh',
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: '8px' }}>窗口渲染失败</div>
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: '13px' }}>{message}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

function Host(): React.ReactNode {
  React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return (
    <>
      {[...entries.values()].map((entry) =>
        createPortal(
          <PortalErrorBoundary name={entry.name}>{entry.render()}</PortalErrorBoundary>,
          entry.container,
          String(entry.id),
        ),
      )}
    </>
  );
}

let mountedRoot: ReturnType<typeof createRoot> | null = null;

export function mountHost(): ReturnType<typeof createRoot> {
  if (mountedRoot) return mountedRoot;
  const hostDocument: Document = (globalThis as any).document;
  const parent = hostDocument.body || hostDocument.documentElement;
  const container = hostDocument.createElement('div');
  container.id = 'live-portal-host';
  container.style.display = 'none';
  parent.appendChild(container);
  mountedRoot = createRoot(container);
  mountedRoot.render(<Host />);
  (globalThis as any).__liveHost = liveHost;
  return mountedRoot;
}
