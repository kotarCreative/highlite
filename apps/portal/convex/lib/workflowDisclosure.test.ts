import { describe, expect, it } from 'vitest';

import {
  parseWorkflowDisclosureHeader,
  WORKFLOW_DISCLOSURE_HEADER_VALUE,
  WORKFLOW_DISCLOSURE_VERSION,
} from './workflowDisclosure';

describe('parseWorkflowDisclosureHeader', () => {
  it('keeps the legacy version 1 marker parseable', () => {
    expect(parseWorkflowDisclosureHeader('1')).toBe(1);
  });

  it('accepts the current version 2 marker', () => {
    expect(parseWorkflowDisclosureHeader('2')).toBe(2);
    expect(WORKFLOW_DISCLOSURE_VERSION).toBe(2);
    expect(parseWorkflowDisclosureHeader(WORKFLOW_DISCLOSURE_HEADER_VALUE)).toBe(2);
  });

  it.each([null, '', ' 1', '1 ', ' 2', '2 ', '3', '0', 'v1', 'v2', '1, 1', '2, 2', 'true'])(
    'treats %s as absent rather than an opt-in',
    (value) => {
      expect(parseWorkflowDisclosureHeader(value)).toBeUndefined();
    },
  );
});
