import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DiagnosticEvent, DiagnosticFields, DiagnosticLog } from './diagnostics';
import { createIpcDispatcher, route, type AccessGuard } from './ipc-dispatch';
import { configureTrustedOrigins, type IpcSender } from './security/navigation';

function recordingLog(): DiagnosticLog & {
  events: [DiagnosticEvent, DiagnosticFields | undefined][];
} {
  const events: [DiagnosticEvent, DiagnosticFields | undefined][] = [];
  return { events, record: (event, fields) => void events.push([event, fields]) };
}

const app: IpcSender = {
  frameUrl: 'app://renderer/index.html',
  isMainFrame: true,
  isAppWindow: true,
  webContentsId: 1,
};

const PUBLIC = { kind: 'public' } as const;

/** No accounts, nobody logged in. */
const openGuard: AccessGuard = {
  setupState: () => Promise.resolve({ hasUsers: false, complete: false }),
  current: () => Promise.resolve(null),
  hasSession: () => false,
  denied: () => Promise.resolve(),
};

function setup() {
  configureTrustedOrigins({ devServerUrl: null });
  const read = vi.fn(() => Promise.resolve('secret clinical data'));
  const write = vi.fn((patch: { language?: string }) => Promise.resolve(patch));
  const log = recordingLog();
  const dispatch = createIpcDispatcher(
    {
      'data:read': route(PUBLIC, z.tuple([]), () => read()),
      'data:write': route(PUBLIC, z.tuple([z.object({ language: z.string() }).strict()]), (_c, p) =>
        write(p),
      ),
      'data:boom': route(PUBLIC, z.tuple([]), () =>
        Promise.reject(new Error('SELECT * FROM patient WHERE name = "Ben Salah"')),
      ),
    },
    log,
    openGuard,
  );
  return { dispatch, read, write, log };
}

describe('IPC authorisation of unauthorised renderers', () => {
  const unauthorised: [string, IpcSender][] = [
    ['a web page', { ...app, frameUrl: 'https://example.com/' }],
    ['a local HTML file', { ...app, frameUrl: 'file:///C:/Users/x/Downloads/evil.html' }],
    [
      'the packaged files over file://',
      { ...app, frameUrl: 'file:///opt/app/out/renderer/index.html' },
    ],
    ['an iframe inside the app', { ...app, isMainFrame: false }],
    ['web contents that are not an app window', { ...app, isAppWindow: false }],
    ['a destroyed frame', { ...app, frameUrl: null }],
    ['about:blank', { ...app, frameUrl: 'about:blank' }],
    ['a data: URL', { ...app, frameUrl: 'data:text/html,x' }],
    ['the dev server in a packaged build', { ...app, frameUrl: 'http://localhost:5173/' }],
  ];

  for (const [name, sender] of unauthorised) {
    it(`refuses ${name} without running the handler or revealing data`, async () => {
      const { dispatch, read, write, log } = setup();
      expect(await dispatch('data:read', sender, [])).toEqual({
        ok: false,
        error: { code: 'forbidden' },
      });
      expect(await dispatch('data:write', sender, [{ language: 'ar' }])).toEqual({
        ok: false,
        error: { code: 'forbidden' },
      });
      expect(read).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(log.events).toContainEqual([
        'ipc_rejected',
        { channel: 'data:read', code: 'forbidden' },
      ]);
      expect(log.events.map(([e]) => e)).not.toContain('renderer_ready');
    });
  }

  it('serves the trusted renderer and records the first successful call once', async () => {
    const { dispatch, log } = setup();
    expect(await dispatch('data:read', app, [])).toEqual({
      ok: true,
      value: 'secret clinical data',
    });
    await dispatch('data:read', app, []);
    expect(log.events.filter(([e]) => e === 'renderer_ready')).toHaveLength(1);
  });

  it('rejects unknown channels, including prototype keys', async () => {
    const { dispatch } = setup();
    for (const channel of ['data:delete', '__proto__', 'constructor', 'toString']) {
      expect(await dispatch(channel, app, [])).toEqual({
        ok: false,
        error: { code: 'unknown_channel' },
      });
    }
  });

  it('validates arguments strictly before running the handler', async () => {
    const { dispatch, write, read } = setup();
    const bad: unknown[][] = [
      [],
      [{ language: 1 }],
      [{ language: 'ar', extra: true }],
      [{ language: 'ar' }, 'extra argument'],
      [null],
    ];
    for (const args of bad) {
      expect(await dispatch('data:write', app, args)).toEqual({
        ok: false,
        error: { code: 'invalid_input' },
      });
    }
    expect(await dispatch('data:read', app, ['unexpected'])).toEqual({
      ok: false,
      error: { code: 'invalid_input' },
    });
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('turns handler failures into a code without the error message', async () => {
    const { dispatch, log } = setup();
    const result = await dispatch('data:boom', app, []);
    expect(result).toEqual({ ok: false, error: { code: 'internal' } });
    expect(JSON.stringify(result)).not.toContain('Ben Salah');
    expect(JSON.stringify(log.events)).not.toContain('Ben Salah');
    expect(log.events).toContainEqual(['ipc_failed', { channel: 'data:boom', code: 'Error' }]);
  });
});
