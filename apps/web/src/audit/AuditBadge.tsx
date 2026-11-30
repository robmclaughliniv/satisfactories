// Phase 3 track 1c: the world's open review count beside the world picker. Shown once there is
// audit data for the world (a linked save that has been reconciled); a tap opens the overview.
import { useWorldAudit } from './useAudit';
import { openAuditOverview } from './uiState';

export function AuditBadge({ worldId, factories }: { worldId: string; factories: readonly { id: string; name: string }[] }) {
  const audit = useWorldAudit(worldId, factories);
  if (!audit.ready) return null;
  const n = audit.total;
  return (
    <button
      data-testid="audit-badge"
      data-count={n}
      onClick={() => openAuditOverview()}
      title={n ? `${n} item${n === 1 ? '' : 's'} to review` : 'Nothing to review'}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        background: n ? '#2A1E12' : '#15171D',
        border: `1px solid ${n ? '#6B4421' : '#262B34'}`,
        borderRadius: 999,
        padding: '4px 10px',
        cursor: 'pointer',
        color: n ? '#F5B27A' : '#7B828D',
        fontSize: 12,
        fontWeight: 600,
      }}
    >
      <span>Review</span>
      <span style={{ minWidth: 16, textAlign: 'center' }}>{n}</span>
    </button>
  );
}
