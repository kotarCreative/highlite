import { v } from 'convex/values';

import type { Doc } from '../_generated/dataModel';

/** Shared Convex validators and DTO mapping for integration connections. */

export type ConnectionDto = {
  _id: Doc<'integrations'>['_id'];
  providerId: string;
  label: string;
  config: Record<string, string>;
  state: 'unverified' | 'connected' | 'error' | 'disabled';
  hasSecret: boolean;
  lastCheckedAt: number | null;
  lastErrorCode: string | null;
  createdAt: number;
  updatedAt: number;
};

export type ConnectionTestDto = {
  ok: boolean;
  message: string;
  code: string | null;
};

export const configValidator = v.record(v.string(), v.string());

export const stateValidator = v.union(
  v.literal('unverified'),
  v.literal('connected'),
  v.literal('error'),
  v.literal('disabled'),
);

export const connectionValidator = v.object({
  _id: v.id('integrations'),
  providerId: v.string(),
  label: v.string(),
  config: configValidator,
  state: stateValidator,
  hasSecret: v.boolean(),
  lastCheckedAt: v.union(v.number(), v.null()),
  lastErrorCode: v.union(v.string(), v.null()),
  createdAt: v.number(),
  updatedAt: v.number(),
});

export const fieldOptionValidator = v.object({
  value: v.string(),
  label: v.string(),
});

export const catalogConfigFieldValidator = v.object({
  key: v.string(),
  label: v.string(),
  kind: v.union(v.literal('text'), v.literal('select')),
  required: v.boolean(),
  placeholder: v.union(v.string(), v.null()),
  help: v.union(v.string(), v.null()),
  defaultValue: v.union(v.string(), v.null()),
  options: v.array(fieldOptionValidator),
});

export const catalogSecretFieldValidator = v.object({
  key: v.string(),
  label: v.string(),
  kind: v.union(v.literal('email'), v.literal('password')),
  placeholder: v.union(v.string(), v.null()),
  help: v.union(v.string(), v.null()),
});

export const providerValidator = v.object({
  id: v.string(),
  name: v.string(),
  category: v.string(),
  description: v.string(),
  docsUrl: v.string(),
  authKind: v.string(),
  allowCustomLabel: v.boolean(),
  connectable: v.boolean(),
  allowMultiple: v.boolean(),
  capabilities: v.array(v.string()),
  secretFields: v.array(catalogSecretFieldValidator),
  configFields: v.array(catalogConfigFieldValidator),
});

export const encryptedSecretValidator = v.object({
  keyVersion: v.string(),
  iv: v.string(),
  ciphertext: v.string(),
});

export const testResultValidator = v.object({
  ok: v.boolean(),
  message: v.string(),
  code: v.union(v.string(), v.null()),
});

export function connectionDto(integration: Doc<'integrations'>): ConnectionDto {
  return {
    _id: integration._id,
    providerId: integration.providerId,
    label: integration.label,
    config: integration.config,
    state: integration.state,
    hasSecret: true,
    lastCheckedAt: integration.lastCheckedAt ?? null,
    lastErrorCode: integration.lastErrorCode ?? null,
    createdAt: integration.createdAt,
    updatedAt: integration.updatedAt,
  };
}
