import { describe, expect, it } from 'vitest';

import { RUNTIME_TOOL_SCHEMA_BYTES, runtimeToolInputSchema } from './toolInputSchema';

const ANNOTATION = 'Detailed Linear field guidance. '.repeat(80);

function largeAnnotatedSchema() {
  return {
    $comment: ANNOTATION,
    title: ANNOTATION,
    description: ANNOTATION,
    examples: [
      { team: 'Engineering', description: 'example data stays removed with the annotation' },
    ],
    default: { description: 'default data stays removed with the annotation' },
    deprecated: true,
    readOnly: false,
    writeOnly: false,
    type: 'object',
    $defs: {
      Priority: {
        type: 'integer',
        enum: [0, 1, 2, 3],
        description: ANNOTATION,
      },
    },
    properties: {
      description: {
        type: 'string',
        description: ANNOTATION,
        title: ANNOTATION,
      },
      examples: {
        type: 'string',
        examples: [ANNOTATION],
      },
      team: { type: 'string', description: ANNOTATION },
      priority: { $ref: '#/$defs/Priority', description: ANNOTATION },
      labels: {
        type: 'array',
        description: ANNOTATION,
        items: { type: 'string', description: ANNOTATION },
        prefixItems: [{ type: 'string', description: ANNOTATION }],
      },
      nested: {
        type: 'object',
        description: ANNOTATION,
        properties: {
          description: { type: 'string', description: ANNOTATION },
        },
        additionalProperties: { type: 'number', description: ANNOTATION },
      },
      enumData: {
        type: 'object',
        description: ANNOTATION,
        enum: [{ description: 'keep enum data', $comment: 'keep enum comment' }],
      },
    },
    required: ['team', 'description'],
    additionalProperties: false,
    allOf: [
      {
        if: {
          properties: { team: { const: 'Engineering', description: ANNOTATION } },
          required: ['team'],
        },
        then: { required: ['priority'], description: ANNOTATION },
      },
    ],
    dependentSchemas: {
      team: { required: ['title'], description: ANNOTATION },
    },
    dependencies: {
      team: {
        properties: { title: { type: 'string', description: ANNOTATION } },
      },
    },
  };
}

describe('runtime tool input schema', () => {
  it('keeps exact schemas that already fit the runtime protocol bound', () => {
    const schema = {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'Keep exact schema.' },
      },
      required: ['description'],
    };
    const runtime = runtimeToolInputSchema(schema);
    expect(runtime).not.toBeNull();
    expect(runtime?.compacted).toBe(false);
    expect(runtime?.schema).toBe(schema);
  });

  it('strips annotation keywords only at schema nodes and keeps validation semantics', () => {
    const schema = largeAnnotatedSchema();
    expect(new TextEncoder().encode(JSON.stringify(schema)).byteLength).toBeGreaterThan(
      RUNTIME_TOOL_SCHEMA_BYTES,
    );

    const runtime = runtimeToolInputSchema(schema);
    expect(runtime).not.toBeNull();
    expect(runtime?.compacted).toBe(true);
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    expect(new TextEncoder().encode(JSON.stringify(runtime.schema)).byteLength).toBeLessThanOrEqual(
      RUNTIME_TOOL_SCHEMA_BYTES,
    );

    const compact = runtime.schema as {
      type: string;
      required: string[];
      additionalProperties: boolean;
      properties: Record<string, Record<string, unknown>>;
      $defs: Record<string, Record<string, unknown>>;
      allOf: unknown[];
      dependentSchemas: Record<string, Record<string, unknown>>;
      dependencies: Record<string, Record<string, Record<string, unknown>>>;
    };
    expect(compact.type).toBe('object');
    expect(compact.required).toEqual(['team', 'description']);
    expect(compact.additionalProperties).toBe(false);
    expect(Object.keys(compact.properties)).toEqual(
      expect.arrayContaining([
        'description',
        'examples',
        'team',
        'priority',
        'labels',
        'nested',
        'enumData',
      ]),
    );
    expect(compact.properties.description).toEqual({ type: 'string' });
    expect(compact.properties.examples).toEqual({ type: 'string' });
    expect(compact.properties.priority).toEqual({ $ref: '#/$defs/Priority' });
    expect(compact.properties.labels).toEqual({
      type: 'array',
      items: { type: 'string' },
      prefixItems: [{ type: 'string' }],
    });
    expect(compact.properties.nested).toEqual({
      type: 'object',
      properties: { description: { type: 'string' } },
      additionalProperties: { type: 'number' },
    });
    expect(compact.properties.enumData).toEqual({
      type: 'object',
      enum: [{ description: 'keep enum data', $comment: 'keep enum comment' }],
    });
    expect(compact.$defs.Priority).toEqual({ type: 'integer', enum: [0, 1, 2, 3] });
    expect(compact.allOf).toEqual([
      {
        if: {
          properties: { team: { const: 'Engineering' } },
          required: ['team'],
        },
        then: { required: ['priority'] },
      },
    ]);
    expect(compact.dependentSchemas.team).toEqual({ required: ['title'] });
    expect(compact.dependencies.team.properties.title).toEqual({ type: 'string' });
    expect(JSON.stringify(runtime.schema)).not.toContain(ANNOTATION);
  });

  it('fails closed when a schema still exceeds the runtime bound after compaction', () => {
    const structural = {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 400 }, (_, index) => [
          `field_${index}`,
          { type: 'string', pattern: '^[a-z]+$' },
        ]),
      ),
      required: Array.from({ length: 400 }, (_, index) => `field_${index}`),
      additionalProperties: false,
    };
    expect(new TextEncoder().encode(JSON.stringify(structural)).byteLength).toBeGreaterThan(
      RUNTIME_TOOL_SCHEMA_BYTES,
    );
    expect(runtimeToolInputSchema(structural)).toBeNull();
  });
});
