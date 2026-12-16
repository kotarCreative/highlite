import { z } from 'zod';
import {
  SESSION_CONTEXT_MAX_ACTIONS,
  SESSION_CONTEXT_MAX_FRAMES,
} from '../../../convex/captures/sessionContextContract';

const interactionsSchema = z.object({
  actions: z
    .array(
      z.object({
        seq: z.int().nonnegative(),
        atMs: z.int().nonnegative(),
        action: z.string(),
        frameIndexes: z
          .array(z.int().min(1).max(SESSION_CONTEXT_MAX_FRAMES))
          .max(SESSION_CONTEXT_MAX_FRAMES),
      }),
    )
    .max(SESSION_CONTEXT_MAX_ACTIONS),
});

export type RecordingInteractionEvidence = z.infer<typeof interactionsSchema>;

export function parseRecordingInteractions(value: unknown): RecordingInteractionEvidence | null {
  const result = interactionsSchema.safeParse(value);
  return result.success ? result.data : null;
}
