/** BroadcastChannel name every tab of the app shares. */
export const DECISIONS_CHANNEL = 'satisfactories-decisions';

export type ChangeMessage = { type: 'committed'; tabId: string; at: string };

export type ChangeNotifier = {
  tabId: string;
  /** Tell other tabs this tab committed a write. */
  notify(): void;
  close(): void;
};

/**
 * Multi-tab: last writer wins. Each commit posts a message; other tabs show an
 * "Updated in another tab — Reload" banner. No merge logic. A no-op where
 * BroadcastChannel isn't available.
 */
export function createChangeNotifier(onRemoteChange: (msg: ChangeMessage) => void, tabId?: string): ChangeNotifier {
  const id = tabId ?? Math.random().toString(36).slice(2, 10);
  const Channel = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
  const channel = Channel ? new Channel(DECISIONS_CHANNEL) : null;
  if (channel) {
    channel.onmessage = (e: MessageEvent) => {
      const msg = e.data as ChangeMessage | undefined;
      if (msg?.type === 'committed' && msg.tabId !== id) onRemoteChange(msg);
    };
  }
  return {
    tabId: id,
    notify() {
      channel?.postMessage({ type: 'committed', tabId: id, at: new Date().toISOString() } satisfies ChangeMessage);
    },
    close() {
      channel?.close();
    },
  };
}
