// 后台页唯一 React root：所有可见窗口都是 portal 目标。
import * as React from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from 'react-error-boundary';

interface PortalEntry {
  id: number;
  name: string;
  container: Element;
  render: () => React.ReactNode;
}

const entries = new Map<number, PortalEntry>();
const listeners = new Set<() => void>();
let version = 0;
let nextId = 1;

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
      /* ignore */
    }
  }
}

const liveHost = {
  addPortal(name: string, container: Element, render: () => React.ReactNode): number {
    const id = nextId++;
    entries.set(id, { id, name: String(name || ''), container, render });
    emit();
    return id;
  },
  removePortal(id: number): void {
    if (entries.delete(id)) emit();
  },
};

function Host() {
  React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return (
    <>
      {[...entries.values()].map((entry) =>
        createPortal(
          <ErrorBoundary
            onError={(error) => console.error(`[live] 窗口渲染失败 (${entry.name}):`, error)}
            fallbackRender={({ error }) => (
              <div style={{ padding: 24, color: '#b91c1c', background: '#fef2f2', minHeight: '100vh' }}>
                <div style={{ fontWeight: 600 }}>窗口渲染失败</div>
                <pre style={{ whiteSpace: 'pre-wrap' }}>{(error as Error).message}</pre>
              </div>
            )}
          >
            {entry.render()}
          </ErrorBoundary>,
          entry.container,
          String(entry.id),
        ),
      )}
    </>
  );
}

export function mountHost(): void {
  const doc = (globalThis as any).document as Document;
  const container = doc.createElement('div');
  container.id = 'live-portal-host';
  container.style.display = 'none';
  (doc.body || doc.documentElement).appendChild(container);
  createRoot(container).render(<Host />);
  (globalThis as any).__liveHost = liveHost;
}
