// Rob, Dec 5: an imported factory's resource detail, opened from the right sidebar or a Favorites
// card. Which lines (and extractors, generators) here make and use the item, its imports and
// exports, and whether the factory ends up with a surplus or a deficit. Same dialog styles as the
// manual factory's `ResourceBalanceModal`.
import { useEffect, useId, useRef } from 'react';
import { fmt } from '../data/gameData';
import { ItemSquare } from '../components/bits';
import type { ItemParty, SaveItemBalance } from './saveItemBalance';
import { byMedium, type Transfer } from './saveTransfers';

const KIND_LABEL: Record<ItemParty['kind'], string> = { line: 'line', extractor: 'extractors', generator: 'generators', recipe: 'machines' };

/** Scrolls the centre panel to a confirmed line's row and flashes it. False when it isn't on screen. */
export function jumpToLine(lineId: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-testid="save-line-row"][data-line-id="${CSS.escape(lineId)}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.animate?.([{ backgroundColor: '#F5882E33' }, { backgroundColor: 'transparent' }], { duration: 1600 });
  return true;
}

export function SaveResourceModal({
  balance: e,
  onClose,
  onOpenFactory,
}: {
  balance: SaveItemBalance;
  onClose: () => void;
  onOpenFactory: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const deficit = e.net < -0.001;
  const surplus = e.net > 0.001;
  const known = (list: Transfer[]) => (list.length && list.every((t) => t.rate !== null) ? list.reduce((a, t) => a + (t.rate ?? 0), 0) : null);
  const impRate = known(e.imports);
  const expRate = known(e.exports);
  const totals: [string, string][] = [
    ['Produced here (gross)', '+' + fmt(e.produced)],
    ['Used here', e.consumed > 0.001 ? '−' + fmt(e.consumed) : '0'],
    ['Net here', (surplus ? '+' : deficit ? '−' : '') + fmt(Math.abs(e.net))],
  ];
  if (e.imports.length) totals.push(['Imported', impRate !== null ? '+' + fmt(impRate) : `${e.imports.length} link${e.imports.length === 1 ? '' : 's'}, rate not in save`]);
  if (e.exports.length) totals.push(['Exported', expRate !== null ? '−' + fmt(expRate) : `${e.exports.length} link${e.exports.length === 1 ? '' : 's'}, rate not in save`]);

  const verdict = deficit
    ? e.imports.length
      ? `Short ${fmt(-e.net)}/min here, brought in by ${e.imports.length === 1 ? 'one link' : `${e.imports.length} links`}.`
      : `Short ${fmt(-e.net)}/min here, and the save shows no link bringing it in.`
    : surplus
      ? e.exports.length
        ? `${fmt(e.net)}/min spare here, sent out by ${e.exports.length === 1 ? 'one link' : `${e.exports.length} links`}.`
        : `${fmt(e.net)}/min spare here, and the save shows no link taking it out (it backs up, or goes to a sink).`
      : 'Balanced: this factory uses what it makes.';

  const party = (p: ItemParty) => (
    <li key={p.key}>
      <div>
        {p.kind === 'line' && !p.suggested && p.lineKey ? (
          <button
            type="button"
            className="save-detail-link"
            onClick={() => {
              const id = p.lineKey!;
              dialog.current?.close();
              requestAnimationFrame(() => jumpToLine(id));
            }}
          >
            {p.name}
          </button>
        ) : (
          <strong>{p.name}</strong>
        )}
        <span>
          {fmt(p.rate)}/min
          {p.machines > 0 ? ` · ${p.machines} ${p.kind === 'line' ? (p.machines === 1 ? 'machine' : 'machines') : KIND_LABEL[p.kind]}` : ''}
          {p.suggested ? ' · suggested line' : ''}
        </span>
      </div>
    </li>
  );
  const leg = (t: Transfer) => (
    <li key={t.key} data-testid="detail-transfer">
      <div>
        {t.partnerFactoryId ? (
          <button type="button" className="save-detail-link" onClick={() => onOpenFactory(t.partnerFactoryId!)}>
            {t.partnerName}
          </button>
        ) : (
          <strong>{t.partnerName}</strong>
        )}
        <span>
          {byMedium(t.medium)} · {t.rate !== null ? `${fmt(t.rate)}/min` : t.routeRate != null ? `route ≈${fmt(t.routeRate)}/min, all items` : 'rate not in save'}
          {t.status === 'suggested' ? ' · suggested' : ''}
        </span>
      </div>
    </li>
  );

  return (
    <dialog
      ref={dialog}
      data-testid="save-resource-detail"
      className="allocation-dialog resource-balance-dialog"
      aria-labelledby={title}
      onClose={onClose}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) ev.currentTarget.close();
      }}
    >
      <header className="allocation-modal-heading">
        <div className="resource-dialog-title">
          <ItemSquare item={e.item} size={32} radius={7} fontSize={10} />
          <div>
            <span className="line-connection-heading">Resource balance · from save</span>
            <h2 id={title}>{e.item}</h2>
          </div>
        </div>
        <button type="button" className="supply-button" aria-label="Close resource details" onClick={() => dialog.current?.close()}>
          ×
        </button>
      </header>
      <div className="allocation-modal-body">
        <section>
          <h3>
            Balance per minute
            <strong style={{ color: deficit ? '#E5604D' : surplus ? '#5BCB86' : undefined }}>{deficit ? 'Deficit' : surplus ? 'Surplus' : 'Balanced'}</strong>
          </h3>
          <dl className="resource-balance-totals">
            {totals.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <p className="supply-help" data-testid="save-detail-verdict">
            {verdict} Configured rates, not measured throughput.
          </p>
        </section>
        <section>
          <h3>Made by</h3>
          {e.makers.length ? <ul className="resource-detail-list">{e.makers.map(party)}</ul> : <p className="supply-help">Nothing here makes it.</p>}
        </section>
        <section>
          <h3>Used by</h3>
          {e.users.length ? <ul className="resource-detail-list">{e.users.map(party)}</ul> : <p className="supply-help">Nothing here uses it.</p>}
        </section>
        {e.imports.length > 0 && (
          <section>
            <h3>Imported from</h3>
            <ul className="resource-detail-list">{e.imports.map(leg)}</ul>
          </section>
        )}
        {e.exports.length > 0 && (
          <section>
            <h3>Exported to</h3>
            <ul className="resource-detail-list">{e.exports.map(leg)}</ul>
          </section>
        )}
      </div>
    </dialog>
  );
}
