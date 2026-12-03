// Roadmap 4.2: a save-linked factory's balance from its machines' configured rates (the factory
// screen's right panel). Transport isn't modelled yet, so "Needs" is what has to come from
// elsewhere and "Spare" what is left over, not known imports and exports.
import type { SaveBalance } from '@satisfactories/snapshot-store';
import { fmt } from '../data/gameData';
import { ProducedRow, SectionLabel } from '../components/bits';
import { balanceNotes, factoryBalance } from './saveBalance';

export function SaveFactoryBalance({
  group,
  names,
  favorites,
  onToggleFav,
}: {
  group: SaveBalance['world'];
  names: Record<string, string>;
  favorites: readonly string[];
  onToggleFav: (item: string) => void;
}) {
  const { produced, needs, spare } = factoryBalance(group, names);
  const notes = balanceNotes(group);
  const empty = (text: string) => <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>{text}</div>;
  return (
    <div data-testid="factory-balance-from-save">
      <div style={{ fontSize: 11, color: '#6B7280', marginTop: -8, marginBottom: 14, lineHeight: 1.45 }}>
        From save: configured rates of {group.machines} machines, not measured throughput.
      </div>

      <SectionLabel color="#5BCB86" mb={8}>
        Produced here <span style={{ color: '#5E646E' }}>{produced.length}</span>
      </SectionLabel>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 18 }}>
        {produced.map((x) => (
          <ProducedRow
            key={x.cls}
            name={x.item}
            rate={'+' + fmt(x.produced) + '/m'}
            favorited={favorites.includes(x.item)}
            onToggleFav={() => onToggleFav(x.item)}
          />
        ))}
        {produced.length === 0 && empty('No machines here make anything.')}
      </div>

      <SectionLabel color="#E5604D" mb={8}>
        Needs from elsewhere <span style={{ color: '#5E646E' }}>{needs.length}</span>
      </SectionLabel>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 18 }}>
        {needs.map((x) => (
          <ProducedRow key={x.cls} name={x.item} tone="red" rate={'−' + fmt(-x.net) + '/m'} />
        ))}
        {needs.length === 0 && empty('Self-sufficient: every input is made here.')}
      </div>

      <SectionLabel color="#5BCB86" mb={8}>
        Spare <span style={{ color: '#5E646E' }}>{spare.length}</span>
      </SectionLabel>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: notes.length ? 12 : 18 }}>
        {spare.map((x) => (
          <ProducedRow key={x.cls} name={x.item} rate={'+' + fmt(x.net) + '/m'} />
        ))}
        {spare.length === 0 && empty('Nothing left over.')}
      </div>
      {notes.length > 0 && (
        <div style={{ fontSize: 10.5, color: '#6B7280', lineHeight: 1.5, marginBottom: 18 }}>Also: {notes.join('; ')}.</div>
      )}
    </div>
  );
}
