import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { PwaUpdateToast } from './components/PwaUpdateToast';
import { SnapshotBanner } from './components/SnapshotBanner';
import './styles/fonts.css';
import './styles/global.css';

// Hidden snapshot-store debug panel: `?debug=snapshot`. Lazy, so the worker,
// sqlite-wasm and Comlink are not part of the startup bundle.
const showSnapshotDebug = new URLSearchParams(window.location.search).get('debug') === 'snapshot';
const SnapshotDebugPanel = showSnapshotDebug
  ? lazy(() => import('./components/debug/SnapshotDebugPanel'))
  : null;

// Hidden decisions-store debug panel: `?debug=decisions`.
const showDecisionsDebug = new URLSearchParams(window.location.search).get('debug') === 'decisions';
const DecisionsDebugPanel = showDecisionsDebug
  ? lazy(() => import('./components/debug/DecisionsDebugPanel'))
  : null;

// Hidden map calibration tool: `?debug=calibration` (Phase 2.1 Track 1a).
const showCalibrationDebug = new URLSearchParams(window.location.search).get('debug') === 'calibration';
const CalibrationDebugPanel = showCalibrationDebug
  ? lazy(() => import('./components/debug/calibration/CalibrationDebugPanel'))
  : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <SnapshotBanner />
    <PwaUpdateToast />
    {SnapshotDebugPanel && (
      <Suspense fallback={null}>
        <SnapshotDebugPanel />
      </Suspense>
    )}
    {DecisionsDebugPanel && (
      <Suspense fallback={null}>
        <DecisionsDebugPanel />
      </Suspense>
    )}
    {CalibrationDebugPanel && (
      <Suspense fallback={null}>
        <CalibrationDebugPanel />
      </Suspense>
    )}
  </StrictMode>,
);
