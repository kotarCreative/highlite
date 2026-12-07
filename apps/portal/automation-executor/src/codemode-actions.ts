/**
 * Reviewed action catalog.
 *
 * An action is a human-approved CodeMode script plus the logical tools it may
 * use. The script is source code in this repository, not model output and not
 * uploadable through the HTTP API. A run names an action id and version; the
 * executor resolves the source here, so a request can never inject or replace
 * runner code.
 *
 * `issue-triage` remains the original read-only action. `issue-create` is the
 * one reviewed write: a static script calls the logical `issues.create` tool
 * exactly once, while the host derives the destination/title/body from the
 * signed request and replaces any script-supplied arguments. The write has no
 * model turn, no network, no retry, and no arbitrary tool scripting.
 */

import { REVIEWED_ISSUE_ACTION } from '../../convex/lib/reviewedActionPlan';

export type ApprovedAction = {
  id: string;
  version: number;
  /** Human-readable purpose, shown in docs and tests, never sent to a model. */
  description: string;
  /** Whether this action may only read or may perform its one reviewed write. */
  mode: 'read' | 'write';
  /** Logical read-only tools the script may call. Aliases are supplied per run. */
  readOnlyTools: readonly string[];
  /** Logical write tools the script may call. Only the reviewed action uses this. */
  writeTools?: readonly string[];
  /** Maximum successful writes. The reviewed write action is strictly one. */
  maxWrites?: number;
  /** Maximum tool calls this script may make. */
  maxToolCalls: number;
  /** Reviewed CodeMode source. It has no imports, fetch, or host reference. */
  source: string;
};

/**
 * Issue triage v1.
 *
 * Input: `{ summary: string }` (bounded by the host protocol).
 * Tool: `issues.search`, a logical alias for a reviewed read-only search tool.
 * Output: a small JSON decision. The executor deliberately discards it; only
 * the terminal status and tool-call count return to Convex.
 */
export const ISSUE_TRIAGE_SOURCE = `const summary = typeof input.summary === "string" ? input.summary : "";
const query = summary.slice(0, 400);
const found = await tools.issues.search({ query: query, limit: 5 });
const payload = JSON.parse(found.text);
const items = payload.issues;
let count = 0;
if (items && typeof items.length === "number") count = items.length;
return { decision: count > 0 ? "review-existing" : "no-match", candidateCount: count };
`;

export const ISSUE_TRIAGE: ApprovedAction = {
  id: 'issue-triage',
  version: 1,
  description: 'Find a possible existing issue for a new report. Read-only.',
  mode: 'read',
  readOnlyTools: ['issues.search'],
  maxToolCalls: 2,
  source: ISSUE_TRIAGE_SOURCE,
};

/**
 * Issue creation v1.
 *
 * Input: a bounded recording-text string plus a signed destination. The script
 * passes an empty object; the host replaces it with the canonical issue args
 * immediately before the broker write. Output is discarded, so only the
 * terminal status and one-call count return to Convex.
 */
export const REVIEWED_ISSUE_CREATE_SOURCE = `const created = await tools.issues.create({});
return { created: typeof created.text === "string" && created.text.length > 0 };
`;

export const REVIEWED_ISSUE_CREATE: ApprovedAction = {
  id: REVIEWED_ISSUE_ACTION.id,
  version: REVIEWED_ISSUE_ACTION.version,
  description: 'Create one reviewed issue from bounded recording text. Write-once.',
  mode: 'write',
  readOnlyTools: [],
  writeTools: [REVIEWED_ISSUE_ACTION.tool],
  maxWrites: 1,
  maxToolCalls: 1,
  source: REVIEWED_ISSUE_CREATE_SOURCE,
};

export const APPROVED_ACTIONS: readonly ApprovedAction[] = [ISSUE_TRIAGE, REVIEWED_ISSUE_CREATE];

export function approvedAction(id: string, version: number): ApprovedAction | null {
  return APPROVED_ACTIONS.find((action) => action.id === id && action.version === version) ?? null;
}
