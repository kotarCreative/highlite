import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import type { SessionAutomationRunStatus } from './types';

/** The only AI connections this fixed trigger can use. */
export const AI_PROVIDER_IDS = ['openai', 'anthropic'] as const;

/**
 * UX-only mirrors of the save mutation bounds. The mutation remains the
 * authority; these keep the form from submitting a known-invalid value.
 */
export const MAX_ALLOWED_MCP_CONNECTIONS = 5;
export const MAX_AUTOMATION_PROMPT = 4_000;

export type RunStatusTone = 'neutral' | 'active' | 'success' | 'danger' | 'warning';

export type RunStatusPresentation = {
  label: string;
  tone: RunStatusTone;
};

export const RUN_STATUS: Record<SessionAutomationRunStatus, RunStatusPresentation> = {
  queued: { label: 'Queued', tone: 'neutral' },
  running: { label: 'Running', tone: 'active' },
  completed: { label: 'Completed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  uncertain: { label: 'Needs review', tone: 'warning' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};

export function isAiProviderId(providerId: string): boolean {
  return (AI_PROVIDER_IDS as readonly string[]).includes(providerId);
}

export function isMcpProviderId(providerId: string): boolean {
  return providerId.startsWith('mcp_');
}

/** A connection can be used by the automation only after its test succeeds. */
export function isConnected(connection: IntegrationConnection): boolean {
  return connection.state === 'connected';
}

export function connectedAiConnections(
  connections: readonly IntegrationConnection[],
): IntegrationConnection[] {
  return connections.filter(
    (connection) => isAiProviderId(connection.providerId) && isConnected(connection),
  );
}

/**
 * MCP connections are optional. Keep disconnected rows visible so an admin can
 * see why a saved tool selection is no longer runnable.
 */
export function mcpConnections(
  connections: readonly IntegrationConnection[],
): IntegrationConnection[] {
  return connections.filter((connection) => isMcpProviderId(connection.providerId));
}

export function selectedAiConnection(
  connections: readonly IntegrationConnection[],
  modelId: string | null,
): IntegrationConnection | null {
  if (modelId === null) return null;
  const connection = connections.find((candidate) => candidate._id === modelId);
  return connection && isAiProviderId(connection.providerId) && isConnected(connection)
    ? connection
    : null;
}

export function providerName(
  providers: readonly IntegrationProvider[],
  providerId: string,
): string {
  return providers.find((provider) => provider.id === providerId)?.name ?? providerId;
}

export type ConnectionChoice = {
  connection: IntegrationConnection;
  /** The admin-supplied label, preserved exactly as stored. */
  label: string;
  /** Provider/model context, shown only when another visible label collides. */
  detail: string | null;
};

function connectionDetail(
  connection: IntegrationConnection,
  providers: readonly IntegrationProvider[],
): string | null {
  const provider = providerName(providers, connection.providerId);
  const model = connection.config.defaultModel?.trim();
  if (model && model !== connection.label && model !== provider) {
    return `${provider} · ${model}`;
  }
  return provider !== connection.label ? provider : null;
}

/** Keep labels verbatim, adding provider/model detail only for collisions. */
export function connectionChoices(
  connections: readonly IntegrationConnection[],
  providers: readonly IntegrationProvider[],
): ConnectionChoice[] {
  const labelCounts = new Map<string, number>();
  for (const connection of connections) {
    labelCounts.set(connection.label, (labelCounts.get(connection.label) ?? 0) + 1);
  }
  return connections.map((connection) => ({
    connection,
    label: connection.label,
    detail:
      (labelCounts.get(connection.label) ?? 0) > 1 ? connectionDetail(connection, providers) : null,
  }));
}

export function connectionChoiceText(choice: ConnectionChoice): string {
  return choice.detail ? `${choice.label} (${choice.detail})` : choice.label;
}

/** Connected model connections offered as the authoring or runtime choice. */
export function aiConnectionChoices(
  connections: readonly IntegrationConnection[],
  providers: readonly IntegrationProvider[],
): ConnectionChoice[] {
  return connectionChoices(connectedAiConnections(connections), providers);
}

/** All MCP rows stay visible so a stale saved selection is explainable. */
export function mcpConnectionChoices(
  connections: readonly IntegrationConnection[],
  providers: readonly IntegrationProvider[],
): ConnectionChoice[] {
  return connectionChoices(mcpConnections(connections), providers);
}

/**
 * The enable mutation is authoritative. This only prevents the common
 * incomplete states from looking enableable in the form.
 */
export function automationDraftReady(
  prompt: string,
  modelId: string | null,
  toolIds: readonly string[],
  connections: readonly IntegrationConnection[],
): boolean {
  if (prompt.trim().length === 0) return false;
  if (selectedAiConnection(connections, modelId) === null) return false;
  if (toolIds.length > MAX_ALLOWED_MCP_CONNECTIONS || new Set(toolIds).size !== toolIds.length) {
    return false;
  }
  return toolIds.every((id) => {
    const connection = connections.find((candidate) => candidate._id === id);
    return Boolean(connection && isMcpProviderId(connection.providerId) && isConnected(connection));
  });
}

/** Compare selections regardless of checkbox order. */
export function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const values = new Set(left);
  return right.every((id) => values.has(id));
}

export function toolSelectionLabel(count: number): string {
  if (count === 0) return 'No MCP connections allowed';
  return `${count} MCP connection${count === 1 ? '' : 's'} allowed`;
}
