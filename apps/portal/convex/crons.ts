import { cronJobs } from 'convex/server';

import { internal } from './_generated/api';

const crons = cronJobs();

/**
 * Remove expired temporary raw sources and their private storage files. Reads
 * also check expiry, so a delayed cleanup run cannot expose or serve stale
 * sources.
 */
crons.interval(
  'expire temporary capture uploads',
  { minutes: 60 },
  internal.captureUploads.cleanupExpired,
);

crons.interval(
  'expire session automation history',
  { minutes: 60 },
  internal.sessionAutomation.cleanupExpired,
);

export default crons;
