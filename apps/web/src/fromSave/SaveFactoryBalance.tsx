// Roadmap 4.2 and Rob's Dec 5 feedback: a save-linked factory's balance (the factory screen's right
// panel), in the old manual-factory layout. Every list collapses; each item opens the resource
// detail panel and can be starred into Favorites. Produced is gross output at configured rates;
// Deficit and Surplus are nets after this factory's own machines take what they use; Imports and
// Exports come from the train, truck, drone, belt and pipe links that cross the factory's edge.
import { useState, type ReactNode } from 'react';
import type { SaveBalance } from '@satisfactories/snapshot-store';
import { fmt } from '../data/gameData';
import { FavStar, ItemSquare, MONO, SG } from '../components/bits';
import { balanceNotes } from './saveBalance';
import { countWord, coverage, type SaveItemBalance } from './saveItemBalance';
import { byMedium, groupTransfers, type Transfer, type TransferGroup } from './saveTransfers';
import type { SaveFactoryInfo } from './useSaveFactoryItems';

type SectionId = 'produced' | 'deficit' | 'surplus' | 'imports' | 'exports';
const DEFAULT_OPEN: Record<SectionId, boolean> = { produced: false, deficit: true, surplus: false, imports: true, exports: true };
const STORAGE_KEY = 'satisfactories.saveBalance.open';

function readOpen(): Record<SectionId, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULT_OPEN, ...(JSON.parse(raw) as Partial<Record<SectionId, boolean>>) } : DEFAULT_OPEN;
  } catch {
    return DEFAULT_OPEN;
  }
}

const muted = (text: string) => <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>{text}</div>;
const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));

export function SaveFactoryBalance({
  group,
  info,
  favorites,
  onToggleFav,
  onOpenItem,
  onOpenFactory,
}: {
  group: SaveBalance['world'];
  /** Null while the save is still being read. */
  info: SaveFactoryInfo | null;
  favorites: readonly string[];
  onToggleFav: (item: string) => void;
  onOpenItem: (cls: string) => void;
  onOpenFactory: (id: string) => void;
}) {
  const [open, setOpen] = useState(readOpen);
  const toggle = (id: SectionId) =>
    setOpen((s) => {
      const next = { ...s, [id]: !s[id] };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* private mode: the choice lasts for this page */
      }
      return next;
    });
  const notes = balanceNotes(group);
  if (!info) return muted('Reading the save…');
  const imports = groupTransfers(info.imports);
  const exports = groupTransfers(info.exports);
  const unsourced = info.deficit.filter((e) => e.imports.length === 0);
  const unsent = info.surplus.filter((e) => e.exports.length === 0);
  const row = (e: SaveItemBalance, rate: ReactNode, tone: Tone, sub: ReactNode) => (
    <ItemRow
      key={e.cls}
      item={e.item}
      rate={rate}
      tone={tone}
      sub={sub}
      favorited={favorites.includes(e.item)}
      onToggleFav={() => onToggleFav(e.item)}
      onOpen={() => onOpenItem(e.cls)}
    />
  );

  return (
    <div data-testid="factory-balance-from-save">
      <div style={{ fontSize: 11, color: '#6B7280', marginTop: -8, marginBottom: 14, lineHeight: 1.45 }}>
        From save: configured rates of {group.machines} machines, not measured throughput. Click an item for its detail.
      </div>

      <Section id="produced" title="Produced here" hint="gross" color="#5BCB86" count={info.produced.length} open={open.produced} onToggle={toggle}>
        {info.produced.map((e) =>
          row(e, '+' + fmt(e.produced) + '/m', 'green', <>net <span style={{ color: e.net < -0.001 ? '#E5604D' : '#5BCB86' }}>{signed(e.net)}/m</span> after use here</>),
        )}
        {info.produced.length === 0 && muted('No machines here make anything.')}
      </Section>

      <Section id="deficit" title="Deficit" hint="net, needs from elsewhere" color="#E5604D" count={info.deficit.length} open={open.deficit} onToggle={toggle}>
        {info.deficit.map((e) => row(e, '−' + fmt(-e.net) + '/m', 'red', coverage(e)))}
        {info.deficit.length === 0 && muted('Self-sufficient: every input is made here.')}
      </Section>

      <Section id="surplus" title="Surplus" hint="net, left after use here" color="#5BCB86" count={info.surplus.length} open={open.surplus} onToggle={toggle}>
        {info.surplus.map((e) => row(e, '+' + fmt(e.net) + '/m', 'green', coverage(e)))}
        {info.surplus.length === 0 && muted('Nothing left over.')}
      </Section>

      <Section id="imports" title="Imports" hint="↓ in" color="#F5A95B" count={imports.length} open={open.imports} onToggle={toggle}>
        <TransferList groups={imports} info={info} favorites={favorites} onToggleFav={onToggleFav} onOpenItem={onOpenItem} onOpenFactory={onOpenFactory} />
        {imports.length === 0 && muted('No train, truck, drone, belt or pipe links into this factory yet.')}
        {unsourced.length > 0 && (
          <Unaccounted
            testId="imports-unaccounted"
            label={`${countWord(unsourced.length, 'deficit')} with no known source`}
            items={unsourced}
            onOpenItem={onOpenItem}
          />
        )}
      </Section>

      <Section id="exports" title="Exports" hint="↑ out" color="#5BCB86" count={exports.length} open={open.exports} onToggle={toggle}>
        <TransferList groups={exports} info={info} favorites={favorites} onToggleFav={onToggleFav} onOpenItem={onOpenItem} onOpenFactory={onOpenFactory} />
        {exports.length === 0 && muted('No train, truck, drone, belt or pipe links out of this factory yet.')}
        {unsent.length > 0 && (
          <Unaccounted testId="exports-unaccounted" label={`${countWord(unsent.length, 'surplus', 'surpluses')} not sent anywhere`} items={unsent} onOpenItem={onOpenItem} />
        )}
      </Section>

      {(info.imports.some((t) => t.status === 'suggested') || info.exports.some((t) => t.status === 'suggested')) && (
        <div style={{ fontSize: 10.5, color: '#6B7280', lineHeight: 1.5, marginBottom: 12 }}>
          Suggested links come from your save and wait in Review. Confirm them there to make them solid.
        </div>
      )}
      {notes.length > 0 && <div style={{ fontSize: 10.5, color: '#6B7280', lineHeight: 1.5, marginBottom: 18 }}>Also: {notes.join('; ')}.</div>}
    </div>
  );
}

function Section({
  id,
  title,
  hint,
  color,
  count,
  open,
  onToggle,
  children,
}: {
  id: SectionId;
  title: string;
  hint: string;
  color: string;
  count: number;
  open: boolean;
  onToggle: (id: SectionId) => void;
  children: ReactNode;
}) {
  return (
    <div data-testid={`balance-section-${id}`} data-open={open ? 'true' : 'false'} style={{ marginBottom: open ? 16 : 8 }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(id)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          width: '100%',
          padding: '5px 0',
          marginBottom: open ? 7 : 0,
          background: 'none',
          border: 0,
          borderBottom: open ? 'none' : '1px solid #1A1E25',
          cursor: 'pointer',
          color,
          fontSize: 10,
          letterSpacing: '.06em',
          textTransform: 'uppercase',
          textAlign: 'left',
        }}
      >
        <span style={{ width: 10, color: '#5E646E', fontSize: 9 }}>{open ? '▾' : '▸'}</span>
        <span>{title}</span>
        <span style={{ color: '#5E646E' }}>{count}</span>
        <span style={{ marginLeft: 'auto', textTransform: 'none', letterSpacing: 0, color: '#5E646E', fontSize: 10 }}>{hint}</span>
      </button>
      {open && <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>{children}</div>}
    </div>
  );
}

type Tone = 'green' | 'red' | 'amber';
const TONE: Record<Tone, { bg: string; border: string; text: string }> = {
  green: { bg: '#101510', border: '#1B2A1E', text: '#5BCB86' },
  red: { bg: '#150F0F', border: '#2A1B1B', text: '#E5604D' },
  amber: { bg: '#15120D', border: '#2C2418', text: '#F5A95B' },
};

function ItemRow({
  item,
  rate,
  tone,
  sub,
  favorited,
  onToggleFav,
  onOpen,
  children,
}: {
  item: string;
  rate: ReactNode;
  tone: Tone;
  sub?: ReactNode;
  favorited: boolean;
  onToggleFav: () => void;
  onOpen: () => void;
  children?: ReactNode;
}) {
  const t = TONE[tone];
  return (
    <div data-testid="balance-item" data-item={item} style={{ background: t.bg, border: `1px solid ${t.border}`, borderRadius: 7, padding: '6px 8px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <button type="button" className="save-item-trigger" aria-label={`View ${item} detail`} onClick={onOpen}>
          <ItemSquare item={item} />
          <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span style={{ fontSize: 12, fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item}</span>
            {sub && <span style={{ fontSize: 9.5, color: '#6B7280', fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</span>}
          </span>
        </button>
        <span style={{ fontFamily: MONO, fontSize: 11.5, color: t.text, flex: '0 0 auto' }}>{rate}</span>
        <FavStar favorited={favorited} onToggle={onToggleFav} />
      </div>
      {children}
    </div>
  );
}

const MEDIUM_BADGE: Record<Transfer['medium'], { label: string; color: string }> = {
  belt: { label: 'BELT', color: '#5BCB86' },
  pipe: { label: 'PIPE', color: '#5BA8F5' },
  train: { label: 'TRAIN', color: '#E0B341' },
  truck: { label: 'TRUCK', color: '#C58BE0' },
  drone: { label: 'DRONE', color: '#5BC9C9' },
};

function TransferList({
  groups,
  info,
  favorites,
  onToggleFav,
  onOpenItem,
  onOpenFactory,
}: {
  groups: TransferGroup[];
  info: SaveFactoryInfo;
  favorites: readonly string[];
  onToggleFav: (item: string) => void;
  onOpenItem: (cls: string) => void;
  onOpenFactory: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return (
    <>
      {groups.map((g) => {
        const e = info.byCls[g.item_short];
        const item = e?.item ?? g.item_short;
        const imp = g.dir === 'import';
        // The row's figure: the known rate when every leg has one, else what the balance says this
        // factory needs (imports) or has spare (exports); "?" when neither tells.
        const need = e ? (imp ? Math.max(0, -e.net) : Math.max(0, e.net)) : 0;
        const rate = g.allKnown && g.knownRate !== null ? g.knownRate : need > 0.001 ? need : null;
        const partners = [...new Set(g.legs.map((t) => t.partnerName))];
        const suggestedOnly = g.legs.every((t) => t.status === 'suggested');
        const key = g.dir + g.item_short;
        const isOpen = !!expanded[key];
        return (
          <ItemRow
            key={key}
            item={item}
            tone={imp ? 'amber' : 'green'}
            rate={rate === null ? '?/m' : (imp ? '↓ ' : '↑ ') + fmt(rate) + '/m'}
            sub={
              <>
                {imp ? 'from ' : 'to '}
                {partners.length === 1 ? partners[0] : `${partners.length} places`}
                {suggestedOnly && <span style={{ color: '#F5D25B' }}> · suggested</span>}
              </>
            }
            favorited={favorites.includes(item)}
            onToggleFav={() => onToggleFav(item)}
            onOpen={() => onOpenItem(g.item_short)}
          >
            <button
              type="button"
              data-testid="transfer-legs-toggle"
              onClick={() => setExpanded((s) => ({ ...s, [key]: !s[key] }))}
              style={{ background: 'none', border: 0, padding: '3px 0 0 29px', color: '#6B7280', fontSize: 9.5, cursor: 'pointer' }}
            >
              {isOpen ? '▾' : '▸'} {countWord(g.legs.length, 'link')}
              {rate !== null && !g.allKnown && <span title="The save doesn't say how much each link carries"> · rate from balance</span>}
            </button>
            {isOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0 2px 29px' }}>
                {g.legs.map((t) => (
                  <LegRow key={t.key} t={t} onOpenFactory={onOpenFactory} />
                ))}
              </div>
            )}
          </ItemRow>
        );
      })}
    </>
  );
}

function LegRow({ t, onOpenFactory }: { t: Transfer; onOpenFactory: (id: string) => void }) {
  const b = MEDIUM_BADGE[t.medium];
  const partner = t.partnerFactoryId ? (
    <button
      type="button"
      onClick={() => onOpenFactory(t.partnerFactoryId!)}
      title={`Open ${t.partnerName}`}
      style={{ background: 'none', border: 0, padding: 0, color: '#AEB4BE', cursor: 'pointer', fontSize: 11, textDecoration: 'underline dotted', textUnderlineOffset: 2 }}
    >
      {t.partnerName}
    </button>
  ) : (
    <span style={{ color: '#AEB4BE', fontSize: 11 }}>{t.partnerName}</span>
  );
  const rate = t.rate !== null ? `${fmt(t.rate)}/m` : t.routeRate != null ? `route ≈${fmt(t.routeRate)}/m, all items` : 'rate not in save';
  return (
    <div data-testid="transfer-leg" data-status={t.status} data-medium={t.medium} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, minWidth: 0 }}>
      <span title={byMedium(t.medium)} style={{ fontFamily: SG, fontSize: 8, fontWeight: 600, color: b.color, border: `1px solid ${b.color}55`, borderRadius: 3, padding: '0 4px', marginTop: 2 }}>
        {b.label}
      </span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span title={t.partnerName} style={{ overflowWrap: 'anywhere', lineHeight: 1.3 }}>{partner}</span>
        <span style={{ fontFamily: MONO, fontSize: 9.5, color: '#9097A1' }}>
          {rate}
          {t.status === 'suggested' && <span style={{ fontFamily: SG, color: '#F5D25B' }}> · suggested</span>}
        </span>
      </span>
    </div>
  );
}

function Unaccounted({ label, items, onOpenItem, testId }: { label: string; items: SaveItemBalance[]; onOpenItem: (cls: string) => void; testId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid={testId} style={{ border: '1px dashed #2A2F39', borderRadius: 7, padding: '6px 8px', fontSize: 10.5, color: '#8A909A' }}>
      <button type="button" onClick={() => setOpen((o) => !o)} style={{ background: 'none', border: 0, padding: 0, color: '#8A909A', cursor: 'pointer', fontSize: 10.5, textAlign: 'left' }}>
        {open ? '▾' : '▸'} {label}
      </button>
      {open && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', marginTop: 6 }}>
          {items.map((e) => (
            <button
              key={e.cls}
              type="button"
              onClick={() => onOpenItem(e.cls)}
              style={{ background: 'none', border: 0, padding: 0, color: '#AEB4BE', cursor: 'pointer', fontSize: 10.5 }}
            >
              {e.item} <span style={{ fontFamily: MONO, color: e.net < 0 ? '#E5604D' : '#5BCB86' }}>{signed(e.net)}</span>
            </button>
          ))}
        </div>
      )}
      <div style={{ marginTop: 5, color: '#5E646E', lineHeight: 1.4 }}>
        The save shows no train, truck, drone or belt link for these. They may come by hand, a link not confirmed as a line, or a sink.
      </div>
    </div>
  );
}
