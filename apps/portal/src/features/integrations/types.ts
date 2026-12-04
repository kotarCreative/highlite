import type { Id } from '@/features/backend/api';

/**
 * Provider id for the workspace-added MCP server. Others with the `tools.mcp`
 * capability are deployment-operator catalog entries with a fixed endpoint.
 */
export const CUSTOM_MCP_PROVIDER_ID = 'mcp_custom';

export type IntegrationState = 'unverified' | 'connected' | 'error' | 'disabled';

export type IntegrationConnection = {
  _id: Id<'integrations'>;
  providerId: string;
  label: string;
  config: Record<string, string>;
  state: IntegrationState;
  hasSecret: boolean;
  lastCheckedAt: number | null;
  lastErrorCode: string | null;
  createdAt: number;
  updatedAt: number;
};

export type IntegrationFieldOption = {
  value: string;
  label: string;
};

export type IntegrationConfigField = {
  key: string;
  label: string;
  kind: 'text' | 'select';
  required: boolean;
  placeholder: string | null;
  help: string | null;
  defaultValue: string | null;
  options: IntegrationFieldOption[];
};

export type IntegrationSecretField = {
  key: string;
  label: string;
  kind: 'email' | 'password';
  placeholder: string | null;
  help: string | null;
};

export type IntegrationProvider = {
  id: string;
  name: string;
  category: string;
  description: string;
  docsUrl: string;
  authKind: string;
  allowCustomLabel: boolean;
  connectable: boolean;
  allowMultiple: boolean;
  capabilities: string[];
  secretFields: IntegrationSecretField[];
  configFields: IntegrationConfigField[];
};

export type IntegrationsOverview = {
  connections: IntegrationConnection[];
  providers: IntegrationProvider[];
  secretStorageConfigured: boolean;
};

export type IntegrationDraft = {
  providerId: string;
  label: string;
  config: Record<string, string>;
  secret: Record<string, string>;
};

export type IntegrationTestOutcome = {
  ok: boolean;
  message: string;
  code: string | null;
};

export function formatIntegrationDate(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}
