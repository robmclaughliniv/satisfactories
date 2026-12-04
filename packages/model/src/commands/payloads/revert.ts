import { z } from 'zod';
import { WorldDecisionsBodySchema } from '../../decisions/tables';

/**
 * 6.1 undo/redo: put a world's decisions back to a state this tab recorded earlier.
 * `decisions` is the whole state to restore. `apply` keeps the world's current drafts,
 * metric history, favorites, command log and save link, so those fields may be sent empty.
 */
export const RevertWorldPayloadSchema = z.object({
  direction: z.enum(['undo', 'redo']),
  /** What is being undone or redone, for the log ("Accept 12 lines"). */
  label: z.string(),
  decisions: WorldDecisionsBodySchema,
});
export type RevertWorldPayload = z.infer<typeof RevertWorldPayloadSchema>;
