/**
 * Exact admin approval for one generic workflow plan revision.
 *
 * The token binds the saved draft revision and plan digest to every connection
 * pin the activation would use (model and MCP). Any prompt/tool/argument edit,
 * connection replacement, credential rotation, or newer draft makes the token
 * stale. The token is never stored in Convex; it is revalidated on enable.
 */

import { readIntegrationSecretKeyBytes } from '../integrations/integrationSecrets';

export const MAX_WORKFLOW_PLAN_APPROVAL_TOKEN = 16_384;

const APPROVAL_VERSION = 'p3';
const APPROVAL_DOMAIN = 'highlite.workflow-plan.approval.v3';
const APPROVAL_SALT = 'highlite.workflow-plan.approval.salt.v3';
const APPROVAL_TOKEN_PATTERN = /^p3\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export type WorkflowPlanApprovalConnection = {
  id: string;
  role: 'model' | 'tool';
  scope: string;
  updatedAt: number;
  credentialIv: string;
  /** Exact selected model for a model connection pin. */
  model?: string;
};

export type WorkflowPlanApprovalInput = {
  orgId: string;
  workspaceId: string;
  automationId: string;
  revision: number;
  planDigest: string;
  /** Registered site target for the approved revision; null means all sites. */
  embedId: string | null;
  connections: readonly WorkflowPlanApprovalConnection[];
};

function canonicalConnections(
  connections: readonly WorkflowPlanApprovalConnection[],
): WorkflowPlanApprovalConnection[] {
  return [...connections]
    .map(({ id, role, scope, updatedAt, credentialIv, model }) => ({
      id,
      role,
      scope,
      updatedAt,
      credentialIv,
      ...(model !== undefined ? { model } : {}),
    }))
    .sort((left, right) => {
      if (left.id !== right.id) return left.id < right.id ? -1 : 1;
      return left.role < right.role ? -1 : left.role > right.role ? 1 : 0;
    });
}

export function workflowPlanApprovalBasis(input: WorkflowPlanApprovalInput): string {
  return JSON.stringify({
    version: 3,
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    automationId: input.automationId,
    revision: input.revision,
    planDigest: input.planDigest,
    embedId: input.embedId,
    connections: canonicalConnections(input.connections),
  });
}

function bytesToBase64Url(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToText(value: string): string | null {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return atob(padded);
  } catch {
    return null;
  }
}

async function approvalKey(): Promise<CryptoKey | null> {
  const bytes = readIntegrationSecretKeyBytes();
  if (bytes === null) return null;
  try {
    const base = await crypto.subtle.importKey('raw', bytes, { name: 'HKDF' }, false, [
      'deriveKey',
    ]);
    return await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new TextEncoder().encode(APPROVAL_SALT),
        info: new TextEncoder().encode(APPROVAL_DOMAIN),
      },
      base,
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign'],
    );
  } catch {
    return null;
  }
}

async function approvalSignature(basis: string): Promise<string | null> {
  const key = await approvalKey();
  if (key === null) return null;
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(basis));
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function mintWorkflowPlanApproval(
  input: WorkflowPlanApprovalInput,
): Promise<string | null> {
  const basis = workflowPlanApprovalBasis(input);
  const signature = await approvalSignature(basis);
  if (signature === null) return null;
  return `${APPROVAL_VERSION}.${bytesToBase64Url(new TextEncoder().encode(basis))}.${signature}`;
}

export async function verifyWorkflowPlanApproval(
  token: string,
  input: WorkflowPlanApprovalInput,
): Promise<boolean> {
  if (token.length === 0 || token.length > MAX_WORKFLOW_PLAN_APPROVAL_TOKEN) return false;
  if (!APPROVAL_TOKEN_PATTERN.test(token)) return false;
  const [, encodedBasis, encodedSignature] = token.split('.');
  if (encodedBasis === undefined || encodedSignature === undefined) return false;

  const expectedBasis = workflowPlanApprovalBasis(input);
  const actualBasis = base64UrlToText(encodedBasis);
  if (actualBasis === null || actualBasis !== expectedBasis) return false;

  const expectedSignature = await approvalSignature(expectedBasis);
  if (expectedSignature === null) return false;
  let difference = expectedSignature.length ^ encodedSignature.length;
  for (let index = 0; index < expectedSignature.length; index += 1) {
    difference |= expectedSignature.charCodeAt(index) ^ encodedSignature.charCodeAt(index);
  }
  return difference === 0;
}
