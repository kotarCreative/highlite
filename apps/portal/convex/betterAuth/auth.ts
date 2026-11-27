/**
 * Static Better Auth instance for schema generation only.
 *
 * Run from this directory: `npx auth@1.7 generate`. Do not import this module
 * at runtime; the app uses `createAuth` from `../auth` instead.
 */
import { createAuth } from '../auth';

export const auth = createAuth({} as any);
