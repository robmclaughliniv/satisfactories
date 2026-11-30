import { lazy, Suspense, useRef } from 'react';
import type { MapCamera } from './map/camera';
import { DecisionsBanner } from './components/DecisionsBanner';
import { Header } from './components/Header';
import { NavRail } from './components/NavRail';
import { AddExportResourceModal } from './components/modals/AddExportResourceModal';
import { AddReceivingStationModal } from './components/modals/AddReceivingStationModal';
import { FactoryModal } from './components/modals/FactoryModal';
import { LocalInputModal } from './components/modals/LocalInputModal';
import { RouteModal } from './components/modals/RouteModal';
import { StationEditModal } from './components/modals/StationEditModal';
import { FactoriesScreen } from './components/screens/FactoriesScreen';
import { FactoryScreen } from './components/screens/FactoryScreen';
import { MapScreen } from './components/screens/MapScreen';
import { ReferenceScreen } from './components/screens/ReferenceScreen';
import { DrillDrawer, RollupScreen } from './components/screens/RollupScreen';
import { WorldsScreen } from './components/screens/WorldsScreen';
import { StoreProvider, useStore } from './state/store';
import { ImportSaveModal } from './components/saveImport/ImportSaveModal';
import { useAuditUi } from './audit/uiState';
import { useAuditRunner } from './audit/useAuditRunner';

const SnapshotScreen = lazy(() => import('./components/screens/SnapshotScreen'));
const AuditOverview = lazy(() => import('./audit/AuditPanels').then((m) => ({ default: m.AuditOverview })));

function Shell() {
  // Effective screen from the store: world-bound screens (map, factory,
  // factories, rollup) fall back to 'worlds' when no world is active.
  const { screen, st, persistence, world } = useStore();
  const auditUi = useAuditUi();
  useAuditRunner();
  const mapCameras = useRef(new Map<string, MapCamera>());
  return (
    <div
      style={{
        display: 'flex',
        height: '100vh',
        width: '100%',
        background: '#0B0C0F',
        color: '#E7E9ED',
        fontFamily: "'IBM Plex Sans',system-ui,sans-serif",
        fontSize: 13,
        overflow: 'hidden',
      }}
    >
      <NavRail />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Header />
        <main style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
          {persistence === 'loading' && (
            <div
              data-testid="decisions-loading"
              style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#7B828D' }}
            >
              Loading your worlds…
            </div>
          )}
          {persistence !== 'loading' && screen === 'map' && <MapScreen key={st.worldId} cameras={mapCameras.current} />}
          {persistence !== 'loading' && screen === 'factory' && <FactoryScreen />}
          {persistence !== 'loading' && screen === 'factories' && <FactoriesScreen />}
          {persistence !== 'loading' && screen === 'rollup' && <RollupScreen />}
          {persistence !== 'loading' && screen === 'reference' && <ReferenceScreen />}
          {persistence !== 'loading' && screen === 'worlds' && <WorldsScreen />}
          {persistence !== 'loading' && screen === 'snapshot' && (
            <Suspense fallback={null}>
              <SnapshotScreen />
            </Suspense>
          )}
        </main>
      </div>
      <FactoryModal />
      <RouteModal />
      <LocalInputModal />
      <AddExportResourceModal />
      <AddReceivingStationModal />
      <StationEditModal />
      <DrillDrawer />
      <DecisionsBanner />
      <ImportSaveModal />
      {auditUi.overviewOpen && world && (
        <Suspense fallback={null}>
          <AuditOverview worldId={world.id} factories={world.factories} />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
