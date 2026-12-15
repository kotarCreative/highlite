/**
 * Runtime tool input-schema bounds and conservative annotation compaction.
 *
 * Authoring and exact validation keep the discovered MCP schemas (bounded by
 * the MCP transport at 32 KiB). The deployed executor protocol accepts a
 * serialized tool schema of at most 8 KiB, so an oversized grant is compacted
 * by removing only JSON Schema annotation keywords at actual schema nodes.
 * Validation and structural keywords are preserved. If the compacted schema
 * still exceeds the runtime bound, callers fail closed.
 */

export const RUNTIME_TOOL_SCHEMA_BYTES = 8_192;

const ANNOTATION_KEYWORDS = new Set([
  '$comment',
  'default',
  'deprecated',
  'description',
  'examples',
  'readOnly',
  'title',
  'writeOnly',
]);

const SCHEMA_MAP_KEYWORDS = new Set([
  '$defs',
  'definitions',
  'dependentSchemas',
  'patternProperties',
  'properties',
]);

const SCHEMA_ARRAY_KEYWORDS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);

const SCHEMA_VALUE_KEYWORDS = new Set([
  'additionalItems',
  'additionalProperties',
  'contains',
  'contentSchema',
  'else',
  'if',
  'not',
  'propertyNames',
  'then',
  'unevaluatedItems',
  'unevaluatedProperties',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function serializedBytes(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') return null;
    return new TextEncoder().encode(serialized).byteLength;
  } catch {
    return null;
  }
}

function compactSchemaNode(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const entries: Array<[string, unknown]> = [];
  for (const [key, child] of Object.entries(value)) {
    if (ANNOTATION_KEYWORDS.has(key)) continue;
    if (SCHEMA_MAP_KEYWORDS.has(key)) {
      if (isRecord(child)) {
        entries.push([
          key,
          Object.fromEntries(
            Object.entries(child).map(([name, schema]) => [name, compactSchemaNode(schema)]),
          ),
        ]);
      } else {
        entries.push([key, child]);
      }
      continue;
    }
    if (SCHEMA_ARRAY_KEYWORDS.has(key)) {
      entries.push([key, Array.isArray(child) ? child.map(compactSchemaNode) : child]);
      continue;
    }
    if (key === 'items') {
      entries.push([
        key,
        Array.isArray(child) ? child.map(compactSchemaNode) : compactSchemaNode(child),
      ]);
      continue;
    }
    if (key === 'dependencies') {
      if (isRecord(child)) {
        entries.push([
          key,
          Object.fromEntries(
            Object.entries(child).map(([name, dependency]) => [
              name,
              Array.isArray(dependency) ? dependency : compactSchemaNode(dependency),
            ]),
          ),
        ]);
      } else {
        entries.push([key, child]);
      }
      continue;
    }
    if (SCHEMA_VALUE_KEYWORDS.has(key)) {
      entries.push([key, compactSchemaNode(child)]);
      continue;
    }
    entries.push([key, child]);
  }
  return Object.fromEntries(entries);
}

export type RuntimeToolInputSchema = {
  schema: Record<string, unknown>;
  compacted: boolean;
};

/**
 * Return a schema accepted by the runtime dispatch/executor protocol. Small
 * schemas stay exact; oversized schemas lose only annotation keywords at
 * schema nodes. Returns null if the exact schema is not serializable or the
 * compacted equivalent still exceeds the runtime bound.
 */
export function runtimeToolInputSchema(
  schema: Record<string, unknown>,
): RuntimeToolInputSchema | null {
  const exactBytes = serializedBytes(schema);
  if (exactBytes === null || exactBytes === 0) return null;
  if (exactBytes <= RUNTIME_TOOL_SCHEMA_BYTES) return { schema, compacted: false };

  const compacted = compactSchemaNode(schema);
  if (!isRecord(compacted)) return null;
  const compactedBytes = serializedBytes(compacted);
  if (
    compactedBytes === null ||
    compactedBytes === 0 ||
    compactedBytes > RUNTIME_TOOL_SCHEMA_BYTES
  ) {
    return null;
  }
  return { schema: compacted, compacted: true };
}
