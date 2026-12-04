import { Component, type ReactNode } from 'react';
import { SG } from '../components/bits';
import { mapErrorKind, type MapErrorKind } from './mapError';

// Catches an error from the map (MapLibre's Map constructor throws when the browser has no WebGL2)
// so only the map area shows a message. Without it React unmounts the whole app: a blank page.

const COPY: Record<MapErrorKind, { title: string; body: string }> = {
  webgl: {
    title: 'The map needs WebGL2',
    body:
      "This browser couldn't start WebGL2, which the map uses to draw. Turn on hardware acceleration (also called graphics acceleration) in your browser settings and reload, or open Satisfactories in a current Chrome, Edge, Firefox or Safari. Everything outside the map still works.",
  },
  load: {
    title: "The map couldn't load",
    body: "Part of the map didn't download, maybe because you're offline. Reload when you're back online. Everything outside the map still works.",
  },
  other: {
    title: 'The map hit an error',
    body: 'Something went wrong drawing the map. Try again, or reload the page. Everything outside the map still works.',
  },
};

export function MapUnavailable({ kind, onRetry }: { kind: MapErrorKind; onRetry: () => void }) {
  const { title, body } = COPY[kind];
  return (
    <div
      role="alert"
      data-testid="map-unavailable"
      data-reason={kind}
      style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24, textAlign: 'center' }}
    >
      <div style={{ fontFamily: SG, fontWeight: 600, fontSize: 18, color: '#E7E9ED' }}>{title}</div>
      <div style={{ color: '#9AA1AC', maxWidth: 420, lineHeight: 1.5 }}>{body}</div>
      <button
        data-testid="map-retry"
        onClick={kind === 'load' ? () => window.location.reload() : onRetry}
        style={{ background: 'transparent', color: '#C2C8D2', border: '1px solid #2A2F39', borderRadius: 9, padding: '9px 16px', fontWeight: 500, cursor: 'pointer' }}
      >
        {kind === 'load' ? 'Reload' : 'Try again'}
      </button>
    </div>
  );
}

interface Props {
  children: ReactNode;
  /** Told when the map fails (kind) and when a retry clears it (null), so the screen can hide map-only tools. */
  onFailure?: (kind: MapErrorKind | null) => void;
}

export class MapErrorBoundary extends Component<Props, { kind: MapErrorKind | null }> {
  state: { kind: MapErrorKind | null } = { kind: null };

  static getDerivedStateFromError(err: unknown) {
    return { kind: mapErrorKind(err) };
  }

  componentDidCatch(err: unknown) {
    console.error(err);
    this.props.onFailure?.(mapErrorKind(err));
  }

  private retry = () => {
    this.setState({ kind: null });
    this.props.onFailure?.(null);
  };

  render() {
    if (this.state.kind) return <MapUnavailable kind={this.state.kind} onRetry={this.retry} />;
    return this.props.children;
  }
}
