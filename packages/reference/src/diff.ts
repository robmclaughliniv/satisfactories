import type { ReferenceDataset } from './schema';

/**
 * Compare two reference datasets class by class: what was added, removed or changed, and which
 * fields changed. Used to review a new source (the game's Docs file) before it replaces the current one.
 * Numbers within 1e-6 (relative) count as equal. Arrays are compared whole.
 */
export type DiffSectionName = 'items' | 'recipes' | 'buildings' | 'resources' | 'buildingAliases';

export interface FieldChange {
  /** Dotted path inside the entry, e.g. `extraction.perMin` or `products`. */
  path: string;
  from: unknown;
  to: unknown;
}

export interface DiffSection {
  added: string[];
  removed: string[];
  changed: Array<{ className: string; changes: FieldChange[] }>;
  unchanged: number;
}

export interface DatasetDiff {
  from: { datasetId: string; source: string; gameVersion: string; buildVersion: number | null };
  to: { datasetId: string; source: string; gameVersion: string; buildVersion: number | null };
  sections: Record<DiffSectionName, DiffSection>;
}

const SECTIONS: DiffSectionName[] = ['items', 'recipes', 'buildings', 'resources', 'buildingAliases'];

const sameNumber = (a: number, b: number) => a === b || Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

function equal(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return sameNumber(a, b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

function fieldChanges(a: unknown, b: unknown, prefix = ''): FieldChange[] {
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => fieldChanges(a[k], b[k], prefix ? `${prefix}.${k}` : k));
  }
  return equal(a, b) ? [] : [{ path: prefix || '(value)', from: a, to: b }];
}

export function diffDatasets(from: ReferenceDataset, to: ReferenceDataset): DatasetDiff {
  const meta = (d: ReferenceDataset) => ({ datasetId: d.datasetId, source: d.source, gameVersion: d.gameVersion, buildVersion: d.buildVersion });
  const sections = {} as Record<DiffSectionName, DiffSection>;
  for (const name of SECTIONS) {
    const a = (from[name] ?? {}) as Record<string, unknown>;
    const b = (to[name] ?? {}) as Record<string, unknown>;
    const section: DiffSection = { added: [], removed: [], changed: [], unchanged: 0 };
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (!(key in a)) section.added.push(key);
      else if (!(key in b)) section.removed.push(key);
      else {
        const changes = fieldChanges(a[key], b[key]);
        if (changes.length) section.changed.push({ className: key, changes });
        else section.unchanged++;
      }
    }
    sections[name] = section;
  }
  return { from: meta(from), to: meta(to), sections };
}

/** Restrict a diff to classes present in both datasets (drops added/removed). */
export function sharedOnly(diff: DatasetDiff): DatasetDiff {
  const sections = {} as Record<DiffSectionName, DiffSection>;
  for (const name of SECTIONS) sections[name] = { ...diff.sections[name], added: [], removed: [] };
  return { ...diff, sections };
}

const show = (v: unknown) => (v === undefined ? '(none)' : JSON.stringify(v));

/** A Markdown summary, with up to `limit` entries listed per list (default 200). */
export function formatDiffMarkdown(diff: DatasetDiff, opts: { limit?: number } = {}): string {
  const limit = opts.limit ?? 200;
  const name = (m: DatasetDiff['from']) => `${m.datasetId} (${m.source}, game ${m.gameVersion}, build ${m.buildVersion ?? 'unknown'})`;
  const out: string[] = [`# Reference data diff`, '', `From **${name(diff.from)}** to **${name(diff.to)}**.`, ''];
  out.push('| Section | Unchanged | Changed | Added | Removed |', '| --- | ---: | ---: | ---: | ---: |');
  for (const [k, s] of Object.entries(diff.sections)) out.push(`| ${k} | ${s.unchanged} | ${s.changed.length} | ${s.added.length} | ${s.removed.length} |`);
  const list = (title: string, keys: string[]) => {
    if (!keys.length) return;
    out.push('', `### ${title} (${keys.length})`, '');
    for (const k of keys.slice(0, limit)) out.push(`- \`${k}\``);
    if (keys.length > limit) out.push(`- … ${keys.length - limit} more`);
  };
  for (const [k, s] of Object.entries(diff.sections)) {
    if (!s.changed.length && !s.added.length && !s.removed.length) continue;
    out.push('', `## ${k}`);
    if (s.changed.length) {
      out.push('', `### Changed (${s.changed.length})`, '');
      for (const c of s.changed.slice(0, limit)) {
        out.push(`- \`${c.className}\``);
        for (const ch of c.changes) out.push(`  - ${ch.path}: ${show(ch.from)} → ${show(ch.to)}`);
      }
      if (s.changed.length > limit) out.push(`- … ${s.changed.length - limit} more`);
    }
    list('Added', s.added);
    list('Removed', s.removed);
  }
  return `${out.join('\n')}\n`;
}
