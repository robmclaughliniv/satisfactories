// Phase 3 track 1c: one-line text for a factory's change summary, and how much it changed (for
// ordering the import modal's "What changed" list, biggest first).
import type { FactoryChangeSummary } from '@satisfactories/model';
import { getItem } from '@satisfactories/reference';
import { machineDisplayName } from '../map/layers/machinesData';

export const itemName = (cls: string) => getItem(cls)?.displayName ?? cls;
export const fmtRate = (n: number) => (Math.round(n * 10) / 10).toString();

function classCounts(m: Record<string, number>, sign: '+' | '−'): string[] {
  return Object.entries(m)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([c, n]) => `${sign}${n} ${machineDisplayName(c)}${n > 1 ? 's' : ''}`);
}

/** "−4 Constructors, +4 Assemblers, Iron Rod 120 → 90/min". */
export function summaryText(s: FactoryChangeSummary): string {
  if (s.unchanged) return 'No changes';
  const parts = [...classCounts(s.removed, '−'), ...classCounts(s.added, '+')];
  const ch = s.changed;
  const moved = [ch.recipe && `${ch.recipe} recipe`, ch.clock && `${ch.clock} clock`, ch.boost && `${ch.boost} boost`, ch.transform && `${ch.transform} moved`].filter(Boolean);
  if (moved.length) parts.push(`changed: ${moved.join(', ')}`);
  for (const r of s.item_rates.slice(0, 3)) parts.push(`${itemName(r.item_short)} ${fmtRate(r.before)} → ${fmtRate(r.after)}/min`);
  return parts.join(', ');
}

/** How much a summary changed, for ordering (biggest first). */
export function summaryWeight(s: FactoryChangeSummary): number {
  if (s.unchanged) return 0;
  const sum = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);
  const c = s.changed;
  return sum(s.added) + sum(s.removed) + c.recipe + c.clock + c.boost + c.transform + s.item_rates.length;
}

