import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import { toPortalError } from '@/features/backend/errors';

describe('toPortalError', () => {
  it('maps known Convex error codes without echoing backend details', () => {
    const error = new ConvexError({
      code: 'invalid_origin',
      message: 'internal detail that should not reach the page',
    });

    expect(toPortalError(error)).toEqual({
      code: 'invalid_origin',
      message:
        'Use a canonical website origin such as https://example.com, or an HTTPS direct subdomain wildcard such as https://*.example.com. Plain HTTP is only supported for localhost.',
    });
  });

  it('maps a stale workspace write to truthful copy', () => {
    const error = new ConvexError({
      code: 'workspace_changed',
      message: 'backend detail',
    });

    expect(toPortalError(error)).toEqual({
      code: 'workspace_changed',
      message:
        'The active workspace changed before the request finished. Nothing was written to the old workspace.',
    });
  });

  it('explains how to recover when no runnable plan was generated', () => {
    const error = new ConvexError({
      code: 'workflow_no_runnable_plan',
      message: 'backend detail',
    });

    expect(toPortalError(error)).toEqual({
      code: 'workflow_no_runnable_plan',
      message:
        'No runnable plan was generated. Choose a Runtime model to analyze recordings or include screenshots, or check the selected MCP connections, then try again.',
    });
  });

  it('collapses unknown codes and unexpected errors', () => {
    const unknownCode = new ConvexError({ code: 'not_a_real_code' });
    const unexpected = new Error('secret-ish implementation detail');

    expect(toPortalError(unknownCode)).toEqual({
      message: 'Something went wrong. Try again.',
    });
    expect(toPortalError(unexpected)).toEqual({
      message: 'Something went wrong. Try again.',
    });
  });
});
