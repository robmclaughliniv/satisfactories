import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMAND_SCHEMA_VERSION,
  instantiateTemplate,
  migratePersisted,
  SCHEMA_VERSION,
  WorldTemplateSchema,
  type CommandEnvelope,
  type PersistedStateV2,
  type World,
} from '@satisfactories/model';
import { DecisionsDb } from '../db';
import type { ReadOnlyStorage, V10Loader } from '../migrate';

const here = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.resolve(here, '../../../../apps/web/src/data/templates/northern-stretch.json');

let dbCounter = 0;
/** A fresh fake-indexeddb database per test. */
export function freshDb(): DecisionsDb {
  dbCounter += 1;
  return new DecisionsDb(`test-decisions-${dbCounter}-${Math.random().toString(36).slice(2)}`);
}

export const stubRecipes = () => undefined;
export const loadV10: V10Loader = (raw) => migratePersisted(raw, stubRecipes);

export function northernStretchWorld(): World {
  const raw = JSON.parse(readFileSync(templatePath, 'utf8'));
  return instantiateTemplate(WorldTemplateSchema.parse(raw), stubRecipes);
}

export function v10Envelope(worlds: World[] = [northernStretchWorld()]): PersistedStateV2 {
  return {
    schemaVersion: SCHEMA_VERSION,
    worlds,
    worldId: worlds[0]?.id ?? null,
    favItems: ['Iron Ore'],
    favFactories: [worlds[0]?.factories[0]?.id ?? 'f1'],
  };
}

/** A localStorage stand-in that records every key; `writes` must stay 0. */
export function memoryStorage(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  const storage: ReadOnlyStorage & { writes: number; snapshot(): Record<string, string> } = {
    writes: 0,
    getItem: (k) => map.get(k) ?? null,
    snapshot: () => Object.fromEntries(map),
  };
  // Anything that tried to write would need these; make it loud.
  Object.assign(storage, {
    setItem: () => {
      storage.writes += 1;
      throw new Error('migration must not write localStorage');
    },
    removeItem: () => {
      storage.writes += 1;
      throw new Error('migration must not remove localStorage keys');
    },
  });
  return storage;
}

let idCounter = 0;
export function cmd(name: CommandEnvelope['name'], worldId: string, payload: unknown, at?: string): CommandEnvelope {
  idCounter += 1;
  return {
    id: `cmd-${idCounter}`,
    name,
    v: COMMAND_SCHEMA_VERSION,
    world_id: worldId,
    at: at ?? new Date(Date.UTC(2026, 10, 28, 12, 0, 0, idCounter)).toISOString(),
    payload,
  };
}
