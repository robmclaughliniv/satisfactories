// Step 6 §6: one import at a time, shared by the Worlds screen (which starts it) and the import
// modal (which shows it). Plain module state with a subscribe function for useSyncExternalStore.
import { useSyncExternalStore } from 'react';
import { recordSaveSource, saveLinks, listSaveSources, type SaveSource } from '@satisfactories/decisions-store';
import type { ImportResult, ImportStage } from '@satisfactories/model';
import { getDecisions } from '../decisions/runtime';
import { getImportClient } from './client';
import type { PickedSave } from './fileAccess';

export type ImportHint = {
  /** The world the user refreshed, if any. */
  worldId: string;
  saveIdentifier: string;
};

export type ImportRun = {
  id: number;
  fileName: string;
  fileSize: number;
  simulated: boolean;
  hint: ImportHint | null;
  /** The latest stage reported, and the parse fraction. */
  stage: ImportStage | null;
  parseFraction: number | null;
  result: ImportResult | null;
  /** The client threw instead of resolving `failed` (a bug, or the file couldn't be read). */
  crash: string | null;
  startedAt: string;
};

type State = { run: ImportRun | null; open: boolean };

let state: State = { run: null, open: false };
let runCounter = 0;
const listeners = new Set<() => void>();

function set(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

function patchRun(id: number, patch: Partial<ImportRun>): void {
  if (state.run?.id !== id) return; // a newer import replaced this one
  set({ run: { ...state.run, ...patch } });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useImportState(): State {
  return useSyncExternalStore(subscribe, () => state);
}

export function isImportRunning(): boolean {
  return !!state.run && !state.run.result && !state.run.crash;
}

export function closeImport(): void {
  if (isImportRunning()) return;
  set({ open: false, run: null });
}

/** Run one import. Ignored while another one runs. */
export async function startImport(picked: PickedSave, hint: ImportHint | null): Promise<void> {
  if (isImportRunning()) return;
  const client = getImportClient();
  const id = ++runCounter;
  const startedAt = new Date().toISOString();
  set({
    open: true,
    run: {
      id,
      fileName: picked.file.name,
      fileSize: picked.file.size,
      simulated: client.simulated,
      hint,
      stage: null,
      parseFraction: null,
      result: null,
      crash: null,
      startedAt,
    },
  });
  try {
    const buffer = await picked.file.arrayBuffer();
    const mtime = new Date(picked.file.lastModified);
    const result = await client.importSave(hint?.saveIdentifier ?? null, buffer, {
      ...(Number.isFinite(mtime.getTime()) ? { fileMtime: mtime.toISOString() } : {}),
      onProgress: (p) => patchRun(id, { stage: p.stage, ...(p.stage === 'parse' ? { parseFraction: p.fraction } : {}) }),
    });
    if (result.status !== 'failed') {
      await rememberSource(picked, result, startedAt).catch((err) => console.warn('[import] could not remember the save file', err));
    }
    patchRun(id, { result });
  } catch (err) {
    console.error('[import] import threw', err);
    patchRun(id, { crash: err instanceof Error ? err.message : String(err) });
  }
}

async function rememberSource(
  picked: PickedSave,
  result: Extract<ImportResult, { status: 'imported' | 'unchanged' }>,
  at: string,
): Promise<void> {
  await recordSaveSource(getDecisions().db, {
    saveIdentifier: result.saveIdentifier,
    saveName: result.header.saveName,
    sessionName: result.header.sessionName,
    fileName: picked.file.name,
    handle: picked.handle,
    lastCheckedAt: at,
    ...(result.status === 'imported' ? { lastImportAt: at } : {}),
  });
  notifyLinksChanged();
}

// ---------------------------------------------------------------------------
// Which worlds are linked to which saves, and the remembered save files.

export type SaveLinkState = {
  /** World id → save identifier. */
  links: Record<string, string>;
  /** Save identifier → remembered file and last import. */
  sources: Record<string, SaveSource>;
};

let links: SaveLinkState = { links: {}, sources: {} };
let linksVersion = 0;
const linkListeners = new Set<() => void>();

/** Re-read links (from the repository's memory) and sources (from Dexie). */
export async function refreshLinks(): Promise<void> {
  const v = ++linksVersion;
  const { repo, db } = getDecisions();
  const nextLinks = repo.loaded ? saveLinks(repo.current()) : {};
  const sources = await listSaveSources(db).catch(() => ({}));
  if (v !== linksVersion) return;
  links = { links: nextLinks, sources };
  for (const l of linkListeners) l();
}

export function notifyLinksChanged(): void {
  void refreshLinks();
}

function subscribeLinks(fn: () => void): () => void {
  linkListeners.add(fn);
  return () => linkListeners.delete(fn);
}

export function useSaveLinkState(): SaveLinkState {
  return useSyncExternalStore(subscribeLinks, () => links);
}
