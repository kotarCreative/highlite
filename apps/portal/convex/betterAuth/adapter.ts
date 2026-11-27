import { createApi } from '@convex-dev/better-auth';

import { createAuthOptions } from '../auth';
import schema from './schema';

/**
 * Adapter functions exposed by the locally installed Better Auth component.
 * They run inside Convex with the app's schema; no external auth network call
 * is involved.
 */
export const {
  create,
  findOne,
  findMany,
  updateOne,
  updateMany,
  deleteOne,
  deleteMany,
  consumeOne,
  incrementOne,
} = createApi(schema, createAuthOptions);
