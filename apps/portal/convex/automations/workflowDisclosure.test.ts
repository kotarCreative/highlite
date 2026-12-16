import { describe, expect, it } from 'vitest';

import {
  MODEL_AUTOMATION_DISCLOSURE_VERSION,
  REVIEWED_ISSUE_DISCLOSURE_VERSION,
  SESSION_CONTEXT_DISCLOSURE_VERSION,
  parseWorkflowDisclosureHeader,
  WORKFLOW_DISCLOSURE_HEADER_VALUE,
  WORKFLOW_DISCLOSURE_VERSION,
  workflowDisclosureAllows,
} from './workflowDisclosure';

describe('parseWorkflowDisclosureHeader', () => {
  it('keeps the legacy version 1 marker parseable', () => {
    expect(parseWorkflowDisclosureHeader('1')).toBe(1);
  });

  it('accepts the current version 4 marker', () => {
    expect(parseWorkflowDisclosureHeader('2')).toBe(2);
    expect(parseWorkflowDisclosureHeader('3')).toBe(3);
    expect(parseWorkflowDisclosureHeader('4')).toBe(4);
    expect(WORKFLOW_DISCLOSURE_VERSION).toBe(4);
    expect(parseWorkflowDisclosureHeader(WORKFLOW_DISCLOSURE_HEADER_VALUE)).toBe(4);
  });

  it('requires cumulative disclosure levels for model automation, reviewed writes, and session context', () => {
    expect(workflowDisclosureAllows(2, MODEL_AUTOMATION_DISCLOSURE_VERSION)).toBe(true);
    expect(workflowDisclosureAllows(3, MODEL_AUTOMATION_DISCLOSURE_VERSION)).toBe(true);
    expect(workflowDisclosureAllows(2, REVIEWED_ISSUE_DISCLOSURE_VERSION)).toBe(false);
    expect(workflowDisclosureAllows(3, REVIEWED_ISSUE_DISCLOSURE_VERSION)).toBe(true);
    expect(workflowDisclosureAllows(3, SESSION_CONTEXT_DISCLOSURE_VERSION)).toBe(false);
    expect(workflowDisclosureAllows(4, SESSION_CONTEXT_DISCLOSURE_VERSION)).toBe(true);
    expect(workflowDisclosureAllows(undefined, MODEL_AUTOMATION_DISCLOSURE_VERSION)).toBe(false);
    expect(workflowDisclosureAllows(1, MODEL_AUTOMATION_DISCLOSURE_VERSION)).toBe(false);
  });

  it.each([
    null,
    '',
    ' 1',
    '1 ',
    ' 2',
    '2 ',
    ' 3',
    '3 ',
    ' 4',
    '4 ',
    '5',
    '0',
    'v1',
    'v2',
    'v3',
    'v4',
    '1, 1',
    '2, 2',
    'true',
  ])('treats %s as absent rather than an opt-in', (value) => {
    expect(parseWorkflowDisclosureHeader(value)).toBeUndefined();
  });
});
