// The map's filter bar (Dec 2026 play feedback): the chips moved into dropdowns, plus show/hide
// switches for the factory icons and the factory outlines. Pure helpers, so the labels and the
// session memory can be unit tested without React or MapLibre.

import type { NetworkKind } from '@satisfactories/snapshot-store';

/** What the map draws besides the machine dots. Both on when the map opens. */
export interface MapLayerVisibility {
  /** Factory pins (the TE/T2 markers). */
  icons: boolean;
  /** Factory outlines (the drawn shapes). */
  boundaries: boolean;
}

export const DEFAULT_LAYER_VISIBILITY: MapLayerVisibility = { icons: true, boundaries: true };

/** Remembered for the session, like the camera and the machine categories. */
let rememberedLayers: MapLayerVisibility = DEFAULT_LAYER_VISIBILITY;
export const getRememberedLayers = (): MapLayerVisibility => rememberedLayers;
export function rememberLayers(v: MapLayerVisibility): void {
  rememberedLayers = v;
}

/** The Factories dropdown's button text: the status and tag that are picked, or "All". */
export function factoryFilterLabel(status: { key: string; label: string }, tag: string): string {
  const parts: string[] = [];
  if (status.key !== 'all') parts.push(status.label);
  if (tag !== 'all') parts.push(tag);
  return parts.length ? parts.join(' · ') : 'All';
}

/** The Buildings dropdown's button text: how many categories are on. */
export function buildingFilterLabel(on: number, total: number): string {
  if (on <= 0) return 'None';
  if (on >= total) return 'All';
  return `${on} of ${total}`;
}

/** Whether any factory filter is narrowed (the button shows as active). */
export function factoryFilterActive(status: string, tag: string): boolean {
  return status !== 'all' || tag !== 'all';
}

// ---- Networks dropdown (transport-map-layers-plan.md) ------------------------------------------

/** The Networks switches that are on. All off when the map first opens; remembered for the session. */
let rememberedNetworks: readonly NetworkKind[] = [];
export const getRememberedNetworks = (): readonly NetworkKind[] => rememberedNetworks;
export function rememberNetworks(on: readonly NetworkKind[]): void {
  rememberedNetworks = [...on];
}

/** The Networks dropdown's button text: "Off", the one network that is on, or how many are. */
export function networkFilterLabel(on: readonly NetworkKind[], labels: Record<NetworkKind, string>): string {
  if (on.length === 0) return 'Off';
  if (on.length === 1) return labels[on[0]];
  return `${on.length} on`;
}
