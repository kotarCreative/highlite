/**
 * Versioned opt-in marker for the recording workflow disclosure.
 *
 * Version 1 was the legacy automatic Jira-graph marker. Version 2 is the
 * model-driven private session-automation marker: the pre-recording disclosure
 * says bounded captions and narration text may be sent to the site's configured
 * model provider, and relevant recording details may be sent in tool calls to
 * the site's configured integrations. Version 3 adds the explicit reviewed
 * issue-create disclosure: an approved automation can create an issue
 * containing that captions/narration-derived text in an external issue tracker,
 * where it may be retained. Version 4 adds on-demand judge access to recorded
 * browser interaction details and selected screenshots sent to the configured
 * model provider, and permits created issues to contain that recorded context.
 *
 * A marker is a compatibility marker, not proof of disclosure or authorization.
 * A workspace administrator must also enable the matching automation, and it
 * only runs on processed uploads initiated after that. Version 3 includes the
 * version 2 disclosure, so it also authorizes model-driven automation. Version
 * 2 must never authorize the reviewed issue write, because its copy did not
 * explicitly disclose automated issue creation.
 *
 * Unknown or malformed versions are treated as absent, so a newer embed cannot
 * silently opt an older deployment into a flow it does not understand. The
 * existing upload is never rejected because of this header.
 */

export type WorkflowDisclosureVersion = 1 | 2 | 3 | 4;

export const WORKFLOW_DISCLOSURE_HEADER_NAME = 'X-Highlite-Workflow-Disclosure';
export const WORKFLOW_DISCLOSURE_HEADER_NAME_LOWER = 'x-highlite-workflow-disclosure';

/** The minimum marker for model-driven session automation without context tools. */
export const MODEL_AUTOMATION_DISCLOSURE_VERSION: WorkflowDisclosureVersion = 2;
/** The minimum marker for the reviewed issue-create write. */
export const REVIEWED_ISSUE_DISCLOSURE_VERSION: WorkflowDisclosureVersion = 3;
/** The minimum marker for judge access to recorded interactions and screenshots. */
export const SESSION_CONTEXT_DISCLOSURE_VERSION: WorkflowDisclosureVersion = 4;

/** The marker version the current embed sends. */
export const WORKFLOW_DISCLOSURE_VERSION: WorkflowDisclosureVersion = 4;
/** Exact header value the current embed sends. */
export const WORKFLOW_DISCLOSURE_HEADER_VALUE = '4';

/** Every marker version this deployment understands and persists. */
export const WORKFLOW_DISCLOSURE_VERSIONS: readonly WorkflowDisclosureVersion[] = [1, 2, 3, 4];

/**
 * Parse the marker without repairing it. Only an exact understood version
 * literal is an opt-in; `absent`, an empty value, a newer version, or any other
 * text is not.
 */
export function parseWorkflowDisclosureHeader(
  value: string | null,
): WorkflowDisclosureVersion | undefined {
  if (value === '1') return 1;
  if (value === '2') return 2;
  if (value === '3') return 3;
  if (value === '4') return 4;
  return undefined;
}

/**
 * Whether a persisted marker discloses enough for a required flow.
 *
 * Versions are cumulative disclosures, so a newer marker satisfies an older
 * requirement. The reverse must never be assumed: version 2 cannot authorize
 * the reviewed issue write.
 */
export function workflowDisclosureAllows(
  marker: WorkflowDisclosureVersion | undefined,
  required: WorkflowDisclosureVersion,
): boolean {
  return marker !== undefined && marker >= required;
}
