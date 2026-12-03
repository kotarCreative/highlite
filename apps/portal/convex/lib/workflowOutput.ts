/**
 * Framework-free Workflow Builder output policy.
 *
 * This module owns the pure rules that sit between a saved draft graph and a
 * provider call: the flat JSON Schema subset, the Jira field mapping used by
 * the local sample preview, and the static readiness check used before a
 * workflow may run. It reads no credential, calls no provider, and never sees
 * capture content; the runtime passes validated values here.
 *
 * It deliberately has no Convex, DOM, framework, or Node imports so the
 * browser preview and the server runner share one rule set. Every function
 * returns a typed result instead of throwing.
 */

import type { WorkflowAiNode, WorkflowGraph, WorkflowJiraNode } from './workflowPolicy';

type ScalarType = 'string' | 'boolean' | 'number' | 'integer';

export type WorkflowOutputSchema = {
  fields: Map<string, ScalarType>;
  required: string[];
  allowExtra: boolean;
};

export type WorkflowOutputResult<T> = { ok: true; value: T } | { ok: false; message: string };

/** Single owner of the mapped-output bounds enforced at preview and run time. */
export const JIRA_LIMITS = {
  /** Jira's summary field limit. */
  summary: 255,
  /** Plain description text sent as an ADF document. */
  description: 4_000,
  /** Jira issue key, for example `EXAMPLE-42`. */
  issueKey: 64,
  /** Jira transition identifiers are numeric. */
  transitionDigits: 20,
} as const;

const failure = (message: string) => ({ ok: false as const, message });
const success = <T>(value: T) => ({ ok: true as const, value });

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function scalar(value: unknown): value is ScalarType {
  return value === 'string' || value === 'boolean' || value === 'number' || value === 'integer';
}

function usesKeywords(record: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

/**
 * Read the first-slice JSON Schema subset. Reject unsupported validation
 * keywords instead of silently accepting a sample under weaker rules. No
 * references, code generation, or external I/O.
 */
export function readSchema(text: string): WorkflowOutputResult<WorkflowOutputSchema> {
  const value = parse(text);
  if (!object(value) || value.type !== 'object' || !object(value.properties)) {
    return failure('Enter a JSON Schema with type "object" and a properties object.');
  }
  if (
    !usesKeywords(value, [
      'type',
      'properties',
      'required',
      'additionalProperties',
      'title',
      'description',
    ]) ||
    (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') ||
    (value.title !== undefined && typeof value.title !== 'string') ||
    (value.description !== undefined && typeof value.description !== 'string')
  ) {
    return failure(
      'Use a flat schema. Only type, properties, required, additionalProperties, title, and description are supported at the top level.',
    );
  }
  const fields = new Map<string, ScalarType>();
  for (const [name, field] of Object.entries(value.properties)) {
    if (
      !object(field) ||
      !scalar(field.type) ||
      !usesKeywords(field, ['type', 'description']) ||
      (field.description !== undefined && typeof field.description !== 'string')
    ) {
      return failure(
        'Each property must use type string, boolean, number, or integer, with an optional description.',
      );
    }
    fields.set(name, field.type);
  }
  const required: unknown = value.required === undefined ? [] : value.required;
  if (
    !Array.isArray(required) ||
    !required.every((key): key is string => typeof key === 'string' && fields.has(key)) ||
    new Set(required).size !== required.length
  ) {
    return failure('The required list must contain unique names from properties.');
  }
  return success({ fields, required, allowExtra: value.additionalProperties !== false });
}

/** Jira issue keys that an AI output may map to. Bounded and format-checked. */
export function isJiraIssueKey(value: string): boolean {
  return value.length <= JIRA_LIMITS.issueKey && /^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(value);
}

/** Jira transition identifiers are short numeric strings. */
export function isJiraTransitionId(value: string): boolean {
  return new RegExp(`^\\d{1,${JIRA_LIMITS.transitionDigits}}$`).test(value);
}

/** Jira project keys accepted by the builder and the write adapter. */
export function isJiraProjectKey(value: string): boolean {
  return /^[A-Z][A-Z0-9_]+$/.test(value);
}

export type JiraPreview =
  | {
      action: 'Create a new ticket';
      projectKey: string;
      issueType: string;
      summary: string;
      description?: string;
    }
  | { action: 'Change status'; issueKey: string; transitionId: string };

type Pipeline = { ai: WorkflowAiNode; jira: WorkflowJiraNode };

/** The one complete, connected Session → AI → Jira shape. */
function findPipeline(graph: WorkflowGraph): Pipeline | null {
  const ai = graph.nodes.find((node): node is WorkflowAiNode => node.id === 'ai');
  const jira = graph.nodes.find((node): node is WorkflowJiraNode => node.id === 'jira');
  if (
    !ai ||
    !jira ||
    !graph.nodes.some(({ id }) => id === 'session') ||
    !graph.edges.some(({ source, target }) => source === 'session' && target === 'ai') ||
    !graph.edges.some(({ source, target }) => source === 'ai' && target === 'jira')
  ) {
    return null;
  }
  return { ai, jira };
}

/**
 * Map one sample AI output to the configured Jira action.
 *
 * This is the same mapping the runtime applies to a real model response, so a
 * successful preview is a statement about the schema and field mapping only:
 * no credential, prompt run, or Jira request is involved.
 */
export function previewJira(
  graph: WorkflowGraph,
  sample: string,
): WorkflowOutputResult<JiraPreview> {
  const pipeline = findPipeline(graph);
  if (!pipeline) {
    return failure('Connect Session received → AI prompt → Jira action before previewing.');
  }
  const { ai, jira } = pipeline;
  if (!ai.prompt.trim()) return failure('Enter a custom prompt in the AI step.');
  const schema = readSchema(ai.outputSchema);
  if (!schema.ok) return schema;
  const output = parse(sample);
  if (!object(output)) return failure('Enter a sample AI output as a JSON object.');
  const { fields, required, allowExtra } = schema.value;
  if (required.some((key) => !Object.hasOwn(output, key))) {
    return failure('The AI sample is missing one or more required properties.');
  }
  for (const [key, value] of Object.entries(output)) {
    const type = fields.get(key);
    if (!type) {
      if (!allowExtra)
        return failure('The AI sample contains properties the schema does not allow.');
    } else if (
      type === 'integer'
        ? !Number.isInteger(value)
        : typeof value !== type || (type === 'number' && !Number.isFinite(value))
    ) {
      return failure('One or more AI sample values do not match their property types.');
    }
  }
  const mapped = (field: string) => {
    if (!field || fields.get(field) !== 'string' || !Object.hasOwn(output, field)) return '';
    const value = output[field];
    return typeof value === 'string' ? value.trim() : '';
  };
  if (jira.action === 'change_status') {
    const issueKey = mapped(jira.issueKeyField);
    if (!isJiraIssueKey(issueKey)) {
      return failure(
        'Map Issue key to a text property and supply a key like EXAMPLE-42 in the AI sample.',
      );
    }
    const transitionId = jira.transitionId.trim();
    if (!isJiraTransitionId(transitionId)) {
      return failure(
        `Enter a numeric Jira transition ID of up to ${JIRA_LIMITS.transitionDigits} digits.`,
      );
    }
    return success({ action: 'Change status', issueKey, transitionId });
  }
  const projectKey = jira.projectKey.trim();
  const issueType = jira.issueType.trim();
  if (!isJiraProjectKey(projectKey) || !issueType) {
    return failure('Enter a Jira project key (such as EXAMPLE) and an issue type.');
  }
  const summary = mapped(jira.summaryField);
  if (!summary || summary.length > JIRA_LIMITS.summary) {
    return failure(
      `Map Summary to a text property with 1–${JIRA_LIMITS.summary} characters in the AI sample.`,
    );
  }
  const description = mapped(jira.descriptionField);
  if (jira.descriptionField && !description) {
    return failure('Supply a text value for the mapped Description, or remove the mapping.');
  }
  if (description.length > JIRA_LIMITS.description) {
    return failure(
      `Map Description to text of at most ${JIRA_LIMITS.description} characters in the AI sample.`,
    );
  }
  return success({
    action: 'Create a new ticket',
    projectKey,
    issueType,
    summary,
    ...(description ? { description } : {}),
  });
}

export type RunnableWorkflow = {
  ai: WorkflowAiNode;
  jira: WorkflowJiraNode;
  schema: WorkflowOutputSchema;
};

/**
 * Static readiness check for an automatic run.
 *
 * A graph is runnable only when all three steps are present, both links are
 * connected, each step names a non-null connection, the AI prompt is set, the
 * output schema is the supported flat subset, and every Jira mapping used by
 * the action names a `string` property in that schema. Connection ownership,
 * provider kind, credentials, and model availability are dynamic and are
 * checked by the caller; this function never resolves an `Id`.
 */
export function validateRunnableWorkflow(
  graph: WorkflowGraph,
): WorkflowOutputResult<RunnableWorkflow> {
  const pipeline = findPipeline(graph);
  if (!pipeline) {
    return failure('Connect Session received → AI prompt → Jira action before activating.');
  }
  const { ai, jira } = pipeline;
  if (ai.connectionId === null) {
    return failure('Choose an AI connection for the AI step.');
  }
  if (jira.connectionId === null) {
    return failure('Choose a Jira connection for the Jira step.');
  }
  if (!ai.prompt.trim()) return failure('Enter a custom prompt in the AI step.');
  const schema = readSchema(ai.outputSchema);
  if (!schema.ok) return schema;
  const { fields } = schema.value;
  const textMapping = (field: string) => field.length > 0 && fields.get(field) === 'string';

  if (jira.action === 'change_status') {
    if (!textMapping(jira.issueKeyField)) {
      return failure('Map Issue key to a text property in the output schema.');
    }
    if (!isJiraTransitionId(jira.transitionId.trim())) {
      return failure(
        `Enter a numeric Jira transition ID of up to ${JIRA_LIMITS.transitionDigits} digits.`,
      );
    }
  } else {
    if (!isJiraProjectKey(jira.projectKey.trim()) || !jira.issueType.trim()) {
      return failure('Enter a Jira project key and issue type.');
    }
    if (!textMapping(jira.summaryField)) {
      return failure('Map Summary to a text property in the output schema.');
    }
    if (jira.descriptionField && !textMapping(jira.descriptionField)) {
      return failure('Map Description to a text property in the output schema.');
    }
  }

  return success({ ai, jira, schema: schema.value });
}
