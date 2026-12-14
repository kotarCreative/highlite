import { ConvexError } from 'convex/values';
import { describe, expect, it, vi } from 'vitest';

import { checkReadAccess } from './access';

const ORG = 'org_alpha';
const SESSION = 'reviewed-abc';

type GuardKind = 'membership' | 'processed';

function membership(check: (expectedOrgId: string) => Promise<unknown>) {
  return { kind: 'membership' as const, check };
}

function processed(check: (expectedOrgId: string, sessionId: string) => Promise<unknown>) {
  return { kind: 'processed' as const, sessionId: SESSION, check };
}

function rejecting(kind: GuardKind, error: unknown) {
  if (kind === 'membership') {
    return membership(async () => {
      throw error;
    });
  }
  return processed(async () => {
    throw error;
  });
}

describe('workspace assertion before any access I/O', () => {
  it.each(['org_beta', 'ORG_ALPHA', 'org_alpha '])(
    'rejects a membership check for %s without calling it',
    async (workspace) => {
      const check = vi.fn(async () => true);
      await expect(checkReadAccess(workspace, ORG, membership(check))).resolves.toEqual({
        ok: false,
        error: 'forbidden',
      });
      expect(check).not.toHaveBeenCalled();
    },
  );

  it('rejects a processed-row mismatch before calling the guard', async () => {
    const check = vi.fn(async () => true);
    await expect(checkReadAccess('org_beta', ORG, processed(check))).resolves.toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(check).not.toHaveBeenCalled();
  });
});

describe('membership guard', () => {
  it('grants access only for literal true and passes the pinned organization', async () => {
    const check = vi.fn(async (_expectedOrgId: string) => true);
    await expect(checkReadAccess(ORG, ORG, membership(check))).resolves.toEqual({ ok: true });
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(ORG);
  });

  it.each([false, null, undefined, 'true', 1, {}])(
    'treats a non-true membership result as forbidden: %o',
    async (allowed) => {
      const check = vi.fn(async () => allowed);
      await expect(checkReadAccess(ORG, ORG, membership(check))).resolves.toEqual({
        ok: false,
        error: 'forbidden',
      });
      expect(check).toHaveBeenCalledWith(ORG);
    },
  );
});

describe('processed guard', () => {
  it('grants access for literal true and passes the organization plus session', async () => {
    const check = vi.fn(async (_expectedOrgId: string, _sessionId: string) => true);
    await expect(checkReadAccess(ORG, ORG, processed(check))).resolves.toEqual({ ok: true });
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(ORG, SESSION);
  });

  it('maps an explicit false row to the shared opaque not_found', async () => {
    await expect(
      checkReadAccess(
        ORG,
        ORG,
        processed(async () => false),
      ),
    ).resolves.toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it.each([null, undefined, 'true', 1, {}])(
    'fails closed when the processed row is neither true nor false: %o',
    async (allowed) => {
      await expect(
        checkReadAccess(
          ORG,
          ORG,
          processed(async () => allowed),
        ),
      ).resolves.toEqual({
        ok: false,
        error: 'unavailable',
      });
    },
  );
});

describe('ConvexError mapping', () => {
  it.each([
    ['unauthenticated', 'unauthenticated'],
    ['no_organization', 'forbidden'],
    ['forbidden', 'forbidden'],
    ['workspace_changed', 'forbidden'],
  ])('maps %s to %s for both guards', async (code, expected) => {
    const error = new ConvexError({ code, message: 'internal detail that must not leak' });
    for (const kind of ['membership', 'processed'] as const) {
      await expect(checkReadAccess(ORG, ORG, rejecting(kind, error))).resolves.toEqual({
        ok: false,
        error: expected,
      });
    }
  });
});

describe('opaque failures', () => {
  it.each([
    ['unknown ConvexError code', new ConvexError({ code: 'account_locked', message: 'secret' })],
    ['non-object ConvexError data', new ConvexError('secret')],
    ['ordinary thrown error', new Error('relay token secret')],
    ['non-error rejection', { code: 'unauthenticated' }],
  ])('maps %s to unavailable without leaking it', async (_label, error) => {
    for (const kind of ['membership', 'processed'] as const) {
      const result = await checkReadAccess(ORG, ORG, rejecting(kind, error));
      expect(result).toEqual({ ok: false, error: 'unavailable' });
      expect(JSON.stringify(result)).not.toContain('secret');
    }
  });
});
