import type { ReadGatewayErrorCode } from '../../read-gateway/server/responses';

/**
 * Stable outcomes for every Sessions gateway response.
 *
 * Upstream relay status text, JSON bodies, and headers are never forwarded.
 * These codes are the whole contract the browser view sees.
 *
 * `not_configured` means this Worker carries no relay read configuration. It is
 * reported only to a caller whose live Better Auth membership has just been
 * validated; it is a deliberate deployment state, not a relay failure.
 */
export type SessionErrorCode = ReadGatewayErrorCode | 'not_configured';
