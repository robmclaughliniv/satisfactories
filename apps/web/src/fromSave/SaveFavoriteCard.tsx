// Rob, Dec 5: a starred item of an imported factory, as a card in the centre Favorites section
// (the manual factory's balance card, with the save's figures). Click it for the detail panel.
import { fmt } from '../data/gameData';
import { FavStar, ItemSquare, MONO } from '../components/bits';
import { coverage, type SaveItemBalance } from './saveItemBalance';

export function SaveFavoriteCard({ e, onOpen, onUnstar }: { e: SaveItemBalance; onOpen: () => void; onUnstar: () => void }) {
  const deficit = e.net < -0.001;
  const surplus = e.net > 0.001;
  const nc = deficit ? '#E5604D' : surplus ? '#5BCB86' : '#9097A1';
  const stats: { label: string; value: string; color: string }[] = [{ label: 'Used here', value: '−' + fmt(e.consumed), color: '#D98176' }];
  if (e.imports.length) stats.push({ label: 'Imports', value: `${e.imports.length} link${e.imports.length === 1 ? '' : 's'}`, color: '#F5A95B' });
  if (e.exports.length) stats.push({ label: 'Exports', value: `${e.exports.length} link${e.exports.length === 1 ? '' : 's'}`, color: '#9097A1' });
  stats.push({ label: deficit ? 'Deficit' : surplus ? 'Surplus' : 'Net', value: `${surplus ? '+' : deficit ? '−' : ''}${fmt(Math.abs(e.net))} /m`, color: nc });
  const cov = coverage(e);
  return (
    <div data-testid="save-favorite-card" data-item={e.item} style={{ background: '#0F1116', border: `1px solid ${deficit ? '#3A2020' : '#1C2027'}`, borderRadius: 10, padding: '11px 12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 9 }}>
        <button type="button" className="resource-detail-trigger" aria-label={`View ${e.item} balance details`} onClick={onOpen}>
          <ItemSquare item={e.item} size={26} radius={6} fontSize={9} />
          <span>{e.item}</span>
          <span aria-hidden="true">›</span>
        </button>
        <FavStar favorited onToggle={onUnstar} />
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '3px 8px', marginBottom: 9 }}>
        <span aria-label={`${fmt(e.produced)} produced per minute`}>
          <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 18, color: e.produced > 0 ? '#5BCB86' : '#9097A1' }}>{fmt(e.produced)}</span>
          <span style={{ fontSize: 10, color: '#9AA5B1' }}> /m made</span>
        </span>
        <span style={{ fontFamily: MONO, fontSize: 10, color: '#B4BFCC' }}>
          {e.makers.length} maker{e.makers.length === 1 ? '' : 's'} · {e.users.length} user{e.users.length === 1 ? '' : 's'}
        </span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, borderTop: '1px solid #1A1E25', paddingTop: 8 }}>
        {stats.map((stt) => (
          <div key={stt.label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 10, color: '#6B7280' }}>{stt.label}</span>
            <span style={{ fontFamily: MONO, fontSize: 10.5, color: stt.color }}>{stt.value}</span>
          </div>
        ))}
        {cov && <div style={{ fontSize: 9.5, color: '#6B7280', marginTop: 3 }}>{cov}</div>}
      </div>
    </div>
  );
}
