/**
 * Versioned opt-in marker for the recording workflow disclosure.
 *
 * Version 1 was the legacy automatic Jira-graph marker. Version 2 is the
 * current private session-automation marker: the pre-recording disclosure says
 * bounded captions and narration text may be sent to the site's configured
 * model provider, and relevant recording details may be sent in tool calls to
 * the site's configured integrations. Screenshots, audio, and the raw ZIP are
 * not sent.
 *
 * This is a compatibility marker, not proof of disclosure or authorization. A
 * workspace administrator must also enable automation, and it only runs on
 * processed uploads initiated after that.
 *
 * Unknown or malformed versions are treated as absent, so a newer embed cannot
 * silently opt an older deployment into a flow it does not understand. The
 * existing upload is never rejected because of this header.
 */

export type WorkflowDisclosureVersion = 1 | 2;

export const WORKFLOW_DISCLOSURE_HEADER_NAME = 'X-Highlite-Workflow-Disclosure';
export const WORKFLOW_DISCLOSURE_HEADER_NAME_LOWER = 'x-highlite-workflow-disclosure';

/** The marker version the current embed sends. */
export const WORKFLOW_DISCLOSURE_VERSION: WorkflowDisclosureVersion = 2;
/** Exact header value the current embed sends. */
export const WORKFLOW_DISCLOSURE_HEADER_VALUE = '2';

/** Every marker version this deployment understands and persists. */
export const WORKFLOW_DISCLOSURE_VERSIONS: readonly WorkflowDisclosureVersion[] = [1, 2];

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
  return undefined;
}
