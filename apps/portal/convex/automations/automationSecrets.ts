import type { Infer } from 'convex/values';

import {
  decryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
  parseStoredSecret,
} from '../integrations/integrationSecrets';
import type { automationConnection } from './sessionAutomationValidators';

/** Decrypt one connection's credential map for a server action. */
export async function automationSecrets(
  connection: Infer<typeof automationConnection>,
  orgId: string,
) {
  try {
    const key = await loadIntegrationSecretKey();
    if (!key) return null;
    return parseStoredSecret(
      await decryptIntegrationSecret(
        key,
        connection.secret,
        integrationSecretAad(connection.providerId, orgId),
      ),
    );
  } catch {
    return null;
  }
}
