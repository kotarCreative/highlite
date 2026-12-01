import { describe, expect, it } from 'vitest';

import { installHostVars } from './host-vars';

function scope() {
  return {} as Record<string, unknown>;
}

describe('window.highlite host labels', () => {
  it('installs addVar, removeVar, and clearVars synchronously', () => {
    const target = scope();
    const installed = installHostVars(target);
    expect(installed.status).toBe('installed');
    if (installed.status === 'conflict') throw new Error('expected install');

    expect(target.highlite).toBe(installed.api);
    expect(installed.api.addVar('env', 'prod')).toBe(true);
    expect(installed.api.addVar('user', 'Zoë ✅')).toBe(true);
    expect(installed.snapshot()).toEqual({ env: 'prod', user: 'Zoë ✅' });

    expect(installed.api.removeVar('env')).toBe(true);
    expect(installed.api.removeVar('env')).toBe(false);
    expect(installed.snapshot()).toEqual({ user: 'Zoë ✅' });

    installed.api.clearVars();
    expect(installed.snapshot()).toEqual({});
  });

  it('rejects invalid and out-of-bounds values without echoing them', () => {
    const installed = installHostVars(scope());
    if (installed.status === 'conflict') throw new Error('expected install');

    expect(installed.api.addVar('__proto__', 'x')).toBe(false);
    expect(installed.api.addVar('bad key', 'x')).toBe(false);
    expect(installed.api.addVar('env', 'bad\u0007value')).toBe(false);
    expect(installed.api.addVar('env', 'x'.repeat(129))).toBe(false);
    expect(installed.api.addVar('env', 42 as unknown as string)).toBe(false);
    expect(installed.snapshot()).toEqual({});
  });

  it('reuses the first API and store when the embed bundle runs twice', () => {
    const target = scope();
    const first = installHostVars(target);
    if (first.status === 'conflict') throw new Error('expected install');
    first.api.addVar('env', 'prod');

    const second = installHostVars(target);
    expect(second.status).toBe('existing');
    if (second.status === 'conflict') throw new Error('expected existing');
    expect(second.api).toBe(first.api);
    expect(second.snapshot()).toEqual({ env: 'prod' });
  });

  it('never overwrites or breaks a host-owned window.highlite value', () => {
    const hostValue = { custom: true };
    const target = scope();
    target.highlite = hostValue;

    const installed = installHostVars(target);
    expect(installed).toEqual({ status: 'conflict' });
    expect(target.highlite).toBe(hostValue);
    expect(hostValue).toEqual({ custom: true });
  });

  it('announces highlite:ready only for the first install', () => {
    const events: string[] = [];
    class FakeCustomEvent extends Event {
      constructor(type: string) {
        super(type);
      }
    }
    const target = {
      dispatchEvent(event: Event) {
        events.push(event.type);
        return true;
      },
      CustomEvent: FakeCustomEvent,
    } as unknown as Record<string, unknown>;

    installHostVars(target);
    installHostVars(target);
    expect(events).toEqual(['highlite:ready']);
  });
});
