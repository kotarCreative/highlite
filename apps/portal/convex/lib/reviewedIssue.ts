/**
 * Reviewed issue-create policy for the portal's explicit Code Mode action.
 *
 * The action itself is reviewed source code in the automation executor
 * (`reviewedActionPlan.ts`), not model output. This module owns the Convex-side
 * decisions around it:
 *
 * - only an operator-reviewed catalog MCP server with an exact
 *   `issueAction: { destination, tool }` pin may be selected;
 * - the exact upstream tool must be a pinned `automatic` catalog tool;
 * - the admin's preview approval is a short-lived-equivalent, exact HMAC token
 *   bound to the workspace, draft revision, connection credential/scope pin,
 *   destination, action version, and upstream tool.
 *
 * The token is exposed only by the authenticated admin overview and is
 * revalidated on enable. It is not stored in Convex and grants no execution
 * authority by itself: the enabled activation remains the authority, and the
 * per-run grant/approval is signed separately for the executor.
 */

import { readIntegrationSecretKeyBytes } from './integrationSecrets';
import { REVIEWED_ISSUE_ACTION, reviewedIssueArgs } from './reviewedActionPlan';
import type { McpConnectionTarget } from './mcp';

export const REVIEWED_ISSUE_ACTION_ID = 'issue-create';
export const REVIEWED_ISSUE_ACTION_VERSION = 1;
/** Logical tool name the reviewed sandbox script calls. */
export const REVIEWED_ISSUE_TOOL_NAME = 'issues.create';
export const REVIEWED_ISSUE_GRANT_VERSION = 1;
export const MAX_REVIEWED_ISSUE_APPROVAL_TOKEN = 2_048;
export const MAX_REVIEWED_ISSUE_TITLE = 200;
export const MAX_REVIEWED_ISSUE_BODY = 8_000;

const APPROVAL_VERSION = 'r1';
const APPROVAL_DOMAIN = 'highlite.reviewed-issue.approval.v1';
const APPROVAL_SALT = 'highlite.reviewed-issue.approval.salt.v1';
const APPROVAL_TOKEN_PATTERN = /^r1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export type ReviewedIssueTarget = {
  destination: string;
  toolName: string;
  version: number;
};

export type ReviewedIssueApprovalInput = {
  orgId: string;
  workspaceId: string;
  revision: number;
  connectionId: string;
  scope: string;
  updatedAt: number;
  credentialIv: string;
  destination: string;
  toolName: string;
  actionVersion: number;
};

/**
 * The version/id pair is imported so a mismatch with the reviewed action
 * catalog fails closed rather than silently enabling a different action.
 */
export function reviewedIssueActionRef(): { id: string; version: number } | null {
  if (
    REVIEWED_ISSUE_ACTION.id !== REVIEWED_ISSUE_ACTION_ID ||
    REVIEWED_ISSUE_ACTION.version !== REVIEWED_ISSUE_ACTION_VERSION
  ) {
    return null;
  }
  return { id: REVIEWED_ISSUE_ACTION_ID, version: REVIEWED_ISSUE_ACTION_VERSION };
}

/**
 * Resolve the exact reviewed issue destination/tool from a catalog target.
 * Workspace-supplied and OAuth endpoints are rejected because they have no
 * operator-pinned `issueAction` binding.
 */
export function reviewedIssueTarget(
  target: McpConnectionTarget | null,
): ReviewedIssueTarget | null {
  if (target === null || target.tools === null || target.issueAction === undefined) return null;
  if (reviewedIssueActionRef() === null) return null;
  const { destination, tool } = target.issueAction;
  const pinned = target.tools.find((entry) => entry.name === tool);
  if (pinned === undefined || pinned.mode !== 'automatic') return null;
  // Reuse the action's canonical destination rules so a catalog typo cannot
  // produce a preview that the executor/action would reject at run time.
  if (reviewedIssueArgs(destination, 'preview') === null) return null;
  return {
    destination,
    toolName: tool,
    version: REVIEWED_ISSUE_ACTION_VERSION,
  };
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

/** Canonical, exact approval basis. Any changed field is a different approval. */
export function reviewedIssueApprovalBasis(input: ReviewedIssueApprovalInput): string {
  return JSON.stringify({
    version: 1,
    actionId: REVIEWED_ISSUE_ACTION_ID,
    actionVersion: input.actionVersion,
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    revision: input.revision,
    connectionId: input.connectionId,
    scope: input.scope,
    updatedAt: input.updatedAt,
    credentialIv: input.credentialIv,
    destination: input.destination,
    toolName: input.toolName,
  });
}

async function approvalSignature(basis: string): Promise<string | null> {
  const key = await approvalKey();
  if (key === null) return null;
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(basis));
  return bytesToBase64Url(new Uint8Array(signature));
}

/**
 * Mint the exact admin approval token shown with the draft preview. Returns
 * `null` when the deployment approval key is not configured.
 */
export async function mintReviewedIssueApproval(
  input: ReviewedIssueApprovalInput,
): Promise<string | null> {
  const basis = reviewedIssueApprovalBasis(input);
  const signature = await approvalSignature(basis);
  if (signature === null) return null;
  return `${APPROVAL_VERSION}.${bytesToBase64Url(new TextEncoder().encode(basis))}.${signature}`;
}

/**
 * Verify the token against the current exact draft/connection plan. Comparison
 * is constant-time over the recomputed signature, and the decoded basis must
 * equal the expected basis byte for byte.
 */
export async function verifyReviewedIssueApproval(
  token: string,
  input: ReviewedIssueApprovalInput,
): Promise<boolean> {
  if (token.length === 0 || token.length > MAX_REVIEWED_ISSUE_APPROVAL_TOKEN) return false;
  if (!APPROVAL_TOKEN_PATTERN.test(token)) return false;
  const [, encodedBasis, encodedSignature] = token.split('.');
  if (encodedBasis === undefined || encodedSignature === undefined) return false;

  const expectedBasis = reviewedIssueApprovalBasis(input);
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
