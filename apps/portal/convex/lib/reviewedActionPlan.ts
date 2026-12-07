/**
 * Shared, pure contract for the one reviewed write action.
 *
 * Convex owns the decision to create an issue: it derives the canonical issue
 * arguments, signs the action identity plus the per-run permit/input, and sends
 * the signed grant to the isolated executor. The executor verifies that same
 * basis and uses `reviewedIssueArgs` to replace whatever a script tried to pass
 * to the connector. Keep this module free of Convex context, environment reads,
 * network access, and logging so both sides can share it exactly.
 */

export const REVIEWED_ISSUE_ACTION = {
  id: 'issue-create',
  version: 1,
  tool: 'issues.create',
} as const;

/** A fixed, descriptive title. A script or request never chooses it. */
export const REVIEWED_ISSUE_TITLE = 'Highlite recording: review requested';

/** Body text is the bounded captions/narration from the processed recording. */
export const REVIEWED_ISSUE_TEXT_LIMIT = 8_000;

const REVIEWED_ISSUE_DESTINATION_LIMIT = 200;
const REVIEWED_ISSUE_DESTINATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;

/**
 * The only write tool shape exposed to the reviewed script. The script sees an
 * empty argument object; the host supplies destination/title/body immediately
 * before the broker write. A script cannot widen or reroute that call.
 */
export const REVIEWED_ISSUE_TOOL_TEMPLATE = {
  name: REVIEWED_ISSUE_ACTION.tool,
  description:
    'Create the reviewed issue. The host supplies the destination, title, and body; a run cannot choose or alter them.',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
} as const;

export type ReviewedIssueArgs = {
  destination: string;
  title: string;
  body: string;
};

function hasUnsupportedControlCharacters(value: string, allowLineBreaks: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (allowLineBreaks && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Derive the canonical connector arguments from the signed destination and
 * recording text. Returns `null` for a blank/invalid destination or blank text,
 * so a run with nothing to report never creates an empty issue.
 *
 * The body is trimmed and bounded to `REVIEWED_ISSUE_TEXT_LIMIT` characters.
 */
export function reviewedIssueArgs(
  destination: string,
  recordingText: string,
): ReviewedIssueArgs | null {
  if (typeof destination !== 'string' || typeof recordingText !== 'string') return null;

  const normalizedDestination = destination.trim();
  if (
    normalizedDestination.length === 0 ||
    normalizedDestination.length > REVIEWED_ISSUE_DESTINATION_LIMIT ||
    !REVIEWED_ISSUE_DESTINATION_PATTERN.test(normalizedDestination)
  ) {
    return null;
  }

  if (hasUnsupportedControlCharacters(recordingText, true)) return null;
  const body = recordingText.trim().slice(0, REVIEWED_ISSUE_TEXT_LIMIT).trim();
  if (body.length === 0) return null;

  return {
    destination: normalizedDestination,
    title: REVIEWED_ISSUE_TITLE,
    body,
  };
}

export type ReviewedIssueGrantTool = {
  name: string;
  alias: string;
  readOnly: boolean;
};

export type ReviewedIssueGrant = {
  version: number;
  tools: readonly ReviewedIssueGrantTool[];
};

/**
 * The exact signing input for the reviewed write. `runId`, `permit`, `input`,
 * and `destination` bind the grant to one run so a captured grant cannot be
 * replayed against another capture or destination.
 */
export type ReviewedIssueGrantInput = {
  runId: string;
  permit: string;
  input: string;
  destination: string;
  grant: ReviewedIssueGrant;
};

export type ReviewedIssueGrantSignature = {
  digest: string;
  signature: string;
};

/** Same domain as the read-only CodeMode grant protocol. */
const REVIEWED_ISSUE_GRANT_DOMAIN = 'highlite-codemode-grant-v1\n';

function canonicalTools(tools: readonly ReviewedIssueGrantTool[]): ReviewedIssueGrantTool[] {
  return tools
    .map(({ name, alias, readOnly }) => ({ name, alias, readOnly }))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/**
 * Canonical authority for the write grant. The fixed action id/version, the
 * signed destination, the per-run identity, the exact recording text, and the
 * sorted tool authority are all inside the digest and HMAC.
 */
export function reviewedIssueGrantBasis(input: ReviewedIssueGrantInput): string {
  return JSON.stringify({
    action: {
      id: REVIEWED_ISSUE_ACTION.id,
      version: REVIEWED_ISSUE_ACTION.version,
    },
    destination: input.destination,
    grant: {
      version: input.grant.version,
      tools: canonicalTools(input.grant.tools),
    },
    input: input.input,
    permit: input.permit,
    runId: input.runId,
  });
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256Hex(key: string, value: string): Promise<string> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    material,
    new TextEncoder().encode(`${REVIEWED_ISSUE_GRANT_DOMAIN}${value}`),
  );
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

function safeEqualHex(expected: string, actual: string): boolean {
  let difference = expected.length ^ actual.length;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ (actual.charCodeAt(index) || 0);
  }
  return difference === 0;
}

/** Digest and HMAC-SHA256 of the same canonical write authority. */
export async function signReviewedIssueGrant(
  key: string,
  input: ReviewedIssueGrantInput,
): Promise<ReviewedIssueGrantSignature> {
  const basis = reviewedIssueGrantBasis(input);
  const [digest, signature] = await Promise.all([sha256Hex(basis), hmacSha256Hex(key, basis)]);
  return { digest, signature };
}

/**
 * Verify a grant's digest and signature with the shared executor key. Both
 * tags must match; the comparison does not leak a useful prefix length.
 */
export async function reviewedIssueGrantMatches(
  key: string,
  input: ReviewedIssueGrantInput,
  digest: string,
  signature: string,
): Promise<boolean> {
  const expected = await signReviewedIssueGrant(key, input);
  return safeEqualHex(expected.digest, digest) && safeEqualHex(expected.signature, signature);
}
