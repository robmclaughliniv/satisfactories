import { lazy, Suspense, useEffect, useState } from 'react';
import { initials } from '../../data/gameData';
import { SAMPLE_WORLD } from '../../data/templates';
import { useActions, useStore } from '../../state/store';
import type { World } from '../../types';
import { SG } from '../bits';
import { useLinkActions, useSaveLinks } from '../../saveImport/useSaveLinks';
import {
  ImportSaveButton,
  RefreshFromSaveButton,
  SaveDropZone,
  useSaveChooser,
  useSaveDrop,
  WorldSaveLine,
} from '../saveImport/SaveImportPanel';
import { useDrafts } from '../../drafts/useDrafts';

const DraftsPanel = lazy(() => import('../../drafts/DraftsPanel').then((m) => ({ default: m.DraftsPanel })));

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

/** "today", "1 day ago", "N days ago". */
export function daysAgo(iso: string, now = Date.now()): string {
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const d = Math.max(0, Math.floor(ms / 86_400_000));
  if (d === 0) return 'today';
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

const ghostBtn = {
  background: 'transparent',
  border: '1px solid #262B34',
  borderRadius: 7,
  padding: '5px 10px',
  cursor: 'pointer',
  color: '#9AA0AA',
  fontSize: 11.5,
} as const;

/** Phase 3 track 1d: opens the world's Drafts list; shows how many it has. */
function DraftsButton({ worldId, open, onToggle }: { worldId: string; open: boolean; onToggle: () => void }) {
  const { drafts } = useDrafts(worldId);
  return (
    <button
      onClick={onToggle}
      data-testid="drafts-button"
      data-count={drafts.length}
      aria-expanded={open}
      title="Save, restore or delete drafts of this world's factories, lines and notes"
      style={{ ...ghostBtn, ...(open ? { color: '#E7E9ED', borderColor: '#2E343F' } : null) }}
    >
      Drafts{drafts.length ? ` ${drafts.length}` : ''}
    </button>
  );
}

export function WorldsScreen() {
  const { st, up, persistence, exportInfo, refreshExportInfo } = useStore();
  const { createWorld, loadSampleWorld, renameWorld, deleteWorld, exportData, importData } = useActions();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmUnlinkId, setConfirmUnlinkId] = useState<string | null>(null);
  const [draftsId, setDraftsId] = useState<string | null>(null);
  const { links } = useSaveLinks();
  const { unlinkSave } = useLinkActions();
  const [, setTick] = useState(0);
  const readOnly = persistence === 'read-only';
  const chooser = useSaveChooser();
  const drop = useSaveDrop(chooser);

  useEffect(() => {
    refreshExportInfo();
    const id = window.setInterval(() => setTick((t) => t + 1), 60000);
    return () => window.clearInterval(id);
  }, [refreshExportInfo]);

  const handleExport = async () => {
    try {
      await exportData();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      alert(err instanceof Error ? err.message : 'Could not export.');
    }
  };

  const handleImport = async () => {
    try {
      await importData();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      alert(err instanceof Error ? err.message : 'Could not import.');
    }
  };

  const startRename = (w: World) => {
    setEditingId(w.id);
    setEditName(w.name);
    setConfirmDeleteId(null);
    setConfirmUnlinkId(null);
  };

  const confirmUnlink = async (worldId: string) => {
    setConfirmUnlinkId(null);
    const outcome = await unlinkSave(worldId);
    if (!outcome.ok) alert(outcome.message);
  };

  const commitRename = () => {
    if (editingId) renameWorld(editingId, editName);
    setEditingId(null);
  };

  const empty = st.worlds.length === 0;

  return (
    <div
      data-m-screen=""
      data-testid="worlds-screen"
      style={{ position: 'absolute', inset: 0, overflowY: 'auto', padding: 26 }}
      {...drop.handlers}
    >
      {chooser.input}
      <div style={{ maxWidth: 760, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 20 }}>
          <div style={{ flex: 1 }}>
            <h1 style={{ fontFamily: SG, fontWeight: 700, fontSize: 22, margin: 0 }}>Worlds</h1>
            <div style={{ fontSize: 12.5, color: '#7B828D', marginTop: 3 }}>
              Each world is a Satisfactory save.
              {readOnly ? null : exportInfo.lastExportAt ? (
                <span data-testid="last-export"> · Last export: {daysAgo(exportInfo.lastExportAt)}</span>
              ) : (
                <span data-testid="last-export"> · No export saved yet</span>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '0 0 auto' }}>
            {!readOnly && <ImportSaveButton chooser={chooser} />}
            <button
              onClick={handleExport}
              style={ghostBtn}
              data-testid="export-button"
              title={readOnly ? 'Save a JSON backup of the data in this browser' : 'Save every world to a .satisfactories.json.gz file'}
            >
              Export
            </button>
            <button
              onClick={handleImport}
              style={ghostBtn}
              data-testid="import-button"
              title="Load a .satisfactories.json.gz export or an older JSON backup"
            >
              Import
            </button>
            {!empty && !readOnly && (
              <button
                onClick={createWorld}
                style={{ background: '#F5882E', color: '#120A03', border: 'none', borderRadius: 9, padding: '10px 16px', fontWeight: 600, cursor: 'pointer' }}
              >
                ＋ New world
              </button>
            )}
          </div>
        </div>

        {!readOnly && exportInfo.reminderDue && (
          <div
            role="status"
            data-testid="export-reminder"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              background: '#16130C',
              border: '1px solid #3A2E17',
              borderRadius: 10,
              padding: '10px 14px',
              marginBottom: 16,
              fontSize: 12.5,
              color: '#D9C7A6',
            }}
          >
            <span style={{ flex: 1 }}>
              {exportInfo.lastExportAt
                ? `It's been ${exportInfo.daysSince} days since your last export, and you've made changes since.`
                : `You haven't exported in ${exportInfo.daysSince} days, and you've made changes since.`}{' '}
              A fresh export keeps a copy of your worlds outside this browser.
            </span>
            <button onClick={handleExport} style={{ ...ghostBtn, color: '#F5882E', borderColor: '#3A2E17' }}>
              Export now
            </button>
          </div>
        )}

        {!readOnly && <SaveDropZone chooser={chooser} over={drop.over} />}

        {empty && (
          <div
            style={{
              background: '#0F1116',
              border: '1px solid #1C2027',
              borderRadius: 14,
              padding: '44px 32px',
              textAlign: 'center',
              marginBottom: 22,
            }}
          >
            <img
              src="/logo-master.png"
              alt="Satisfactories"
              width={56}
              height={56}
              style={{
                width: 56,
                height: 56,
                borderRadius: 14,
                margin: '0 auto 16px',
                display: 'block',
                objectFit: 'cover',
                boxShadow: '0 2px 14px rgba(245,136,46,.35)',
              }}
            />
            <div style={{ fontFamily: SG, fontWeight: 700, fontSize: 19, marginBottom: 6 }}>No worlds yet</div>
            <div style={{ fontSize: 12.5, color: '#7B828D', maxWidth: 380, margin: '0 auto 22px' }}>
              Create a fresh world to start planning from scratch, or load the sample world to explore with data already in place.
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button
                onClick={createWorld}
                disabled={readOnly}
                style={{ background: '#F5882E', color: '#120A03', border: 'none', borderRadius: 9, padding: '11px 18px', fontWeight: 600, cursor: 'pointer' }}
              >
                ＋ New world
              </button>
              <button
                onClick={loadSampleWorld}
                style={{ background: '#15171D', color: '#E7E9ED', border: '1px solid #262B34', borderRadius: 9, padding: '11px 18px', fontWeight: 600, cursor: 'pointer' }}
              >
                Load sample world
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          {st.worlds.map((w) => {
            const isActive = w.id === st.worldId;
            const isEditing = editingId === w.id;
            const isConfirming = confirmDeleteId === w.id;
            const isConfirmingUnlink = confirmUnlinkId === w.id;
            const draftsOpen = draftsId === w.id;
            return (
              <div key={w.id} data-testid="world-row" data-world-id={w.id}>
              <div
                onClick={() => {
                  if (isEditing || isConfirming || isConfirmingUnlink) return;
                  up({ worldId: w.id, screen: 'map', selFactory: null, mapLock: null });
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  background: '#0F1116',
                  border: `1px solid ${isActive ? '#2E343F' : '#1C2027'}`,
                  borderRadius: 12,
                  padding: '15px 17px',
                  cursor: isEditing || isConfirming ? 'default' : 'pointer',
                }}
              >
                <div
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 11,
                    background: 'linear-gradient(150deg,#1A1D24,#0F1116)',
                    border: '1px solid #262B34',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: SG,
                    fontWeight: 700,
                    fontSize: 18,
                    color: '#F5882E',
                    flex: '0 0 auto',
                  }}
                >
                  {initials(w.name)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  {isEditing ? (
                    <input
                      autoFocus
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename();
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      style={{
                        background: '#15171D',
                        border: '1px solid #2E343F',
                        borderRadius: 7,
                        padding: '5px 9px',
                        color: '#E7E9ED',
                        fontFamily: SG,
                        fontWeight: 600,
                        fontSize: 15,
                        width: '100%',
                        maxWidth: 300,
                      }}
                    />
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <span style={{ fontFamily: SG, fontWeight: 600, fontSize: 16 }}>{w.name}</span>
                      {isActive && (
                        <span style={{ fontSize: 10, fontWeight: 600, color: '#5BCB86', border: '1px solid #1B3A28', background: '#0E1A12', borderRadius: 5, padding: '1px 7px' }}>
                          ACTIVE
                        </span>
                      )}
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: '#7B828D', marginTop: 3 }}>
                    {w.factories.length ? `${w.factories.length} factories · ${w.routes.length} routes` : 'Empty — no factories yet'}
                    {w.updatedAt && timeAgo(w.updatedAt) ? ` · updated ${timeAgo(w.updatedAt)}` : ''}
                  </div>
                  <WorldSaveLine worldId={w.id} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flex: '0 0 auto' }} onClick={(e) => e.stopPropagation()}>
                  {isEditing ? (
                    <>
                      <button onClick={commitRename} style={{ ...ghostBtn, color: '#5BCB86', borderColor: '#1B3A28' }}>
                        Save
                      </button>
                      <button onClick={() => setEditingId(null)} style={ghostBtn}>
                        Cancel
                      </button>
                    </>
                  ) : isConfirming ? (
                    <>
                      <span style={{ fontSize: 11.5, color: '#E5604D' }}>Delete this world?</span>
                      <button
                        onClick={() => {
                          deleteWorld(w.id);
                          setConfirmDeleteId(null);
                        }}
                        style={{ ...ghostBtn, color: '#E5604D', borderColor: '#4A2020' }}
                      >
                        Delete
                      </button>
                      <button onClick={() => setConfirmDeleteId(null)} style={ghostBtn}>
                        Cancel
                      </button>
                    </>
                  ) : isConfirmingUnlink ? (
                    <>
                      <span style={{ fontSize: 11.5, color: '#C2C8D2' }} title="Factories and plans stay. Import the save again to link it.">
                        Unlink from its save?
                      </span>
                      <button
                        onClick={() => void confirmUnlink(w.id)}
                        style={{ ...ghostBtn, color: '#F5A95B', borderColor: '#3A2E17' }}
                        data-testid="confirm-unlink-save"
                      >
                        Unlink
                      </button>
                      <button onClick={() => setConfirmUnlinkId(null)} style={ghostBtn}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      {!readOnly && <RefreshFromSaveButton worldId={w.id} chooser={chooser} />}
                      {persistence !== 'loading' && <DraftsButton worldId={w.id} open={draftsOpen} onToggle={() => setDraftsId(draftsOpen ? null : w.id)} />}
                      {!readOnly && links[w.id] && (
                        <button
                          onClick={() => {
                            setConfirmUnlinkId(w.id);
                            setConfirmDeleteId(null);
                            setEditingId(null);
                          }}
                          style={ghostBtn}
                          data-testid="unlink-save"
                          title="Stop linking this world to its save. Factories and plans stay."
                        >
                          Unlink
                        </button>
                      )}
                      <button onClick={() => startRename(w)} style={ghostBtn}>
                        Rename
                      </button>
                      <button
                        onClick={() => {
                          setConfirmDeleteId(w.id);
                          setConfirmUnlinkId(null);
                          setEditingId(null);
                        }}
                        style={{ ...ghostBtn, color: '#C46A5C' }}
                      >
                        Delete
                      </button>
                      <span style={{ color: '#4B515B', fontSize: 18, marginLeft: 3 }}>›</span>
                    </>
                  )}
                </div>
              </div>
              {draftsOpen && (
                <Suspense fallback={null}>
                  <DraftsPanel worldId={w.id} />
                </Suspense>
              )}
              </div>
            );
          })}

          {!empty && (
            <div
              onClick={loadSampleWorld}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 14,
                background: 'transparent',
                border: '1px dashed #262B34',
                borderRadius: 12,
                padding: '15px 17px',
                cursor: 'pointer',
              }}
            >
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 11,
                  border: '1px dashed #2E343F',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: SG,
                  fontWeight: 700,
                  fontSize: 18,
                  color: '#7B828D',
                  flex: '0 0 auto',
                }}
              >
                {initials(SAMPLE_WORLD.name)}
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontFamily: SG, fontWeight: 600, fontSize: 15, color: '#C2C8D2' }}>
                  Load sample world · {SAMPLE_WORLD.name}
                </div>
                <div style={{ fontSize: 12, color: '#7B828D', marginTop: 3 }}>
                  {SAMPLE_WORLD.factories.length} factories · {SAMPLE_WORLD.routes.length} routes — a ready-made playground copy
                </div>
              </div>
              <span style={{ color: '#4B515B', fontSize: 18 }}>＋</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
