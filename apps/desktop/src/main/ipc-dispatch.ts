/**
 * Electron-independent core of the IPC layer, unit-tested in ./ipc-dispatch.test.ts.
 *
 * Every call is checked in this order:
 *  1. the channel is one the application registered;
 *  2. the sender is the top-level frame of an application window on a trusted URL;
 *  3. the arguments match the channel's schema exactly (no extra arguments);
 * and only then is the handler run. Failures cross the bridge as stable codes, never as
 * messages or stack traces.
 */
import { ZodError, type z } from 'zod';
import type { IpcResult } from '../shared/ipc';
import type { DiagnosticLog } from './diagnostics';
import { errorCode } from './diagnostics';
import { isAuthorizedIpcSender, type IpcSender } from './security/navigation';

export interface IpcRoute<A extends unknown[], T> {
  args: z.ZodType<A>;
  run: (...args: A) => Promise<T>;
}

/** Declares a route; keeps the argument types of `run` tied to its schema. */
export function route<A extends unknown[], T>(
  args: z.ZodType<A>,
  run: (...args: A) => Promise<T>,
): IpcRoute<A, T> {
  return { args, run };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous route table
export type IpcRoutes = Readonly<Record<string, IpcRoute<any, unknown>>>;

export function createIpcDispatcher(routes: IpcRoutes, log: DiagnosticLog) {
  let rendererReady = false;
  return async function dispatch(
    channel: string,
    sender: IpcSender,
    args: unknown[],
  ): Promise<IpcResult<unknown>> {
    const target = Object.hasOwn(routes, channel) ? routes[channel] : undefined;
    if (!target) return { ok: false, error: { code: 'unknown_channel' } };
    if (!isAuthorizedIpcSender(sender)) {
      log.record('ipc_rejected', { channel, code: 'forbidden' });
      return { ok: false, error: { code: 'forbidden' } };
    }
    const parsed = target.args.safeParse(args);
    if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
    try {
      const value = await target.run(...parsed.data);
      if (!rendererReady) {
        rendererReady = true;
        log.record('renderer_ready');
      }
      return { ok: true, value };
    } catch (error) {
      if (error instanceof ZodError) return { ok: false, error: { code: 'invalid_input' } };
      log.record('ipc_failed', { channel, code: errorCode(error) });
      return { ok: false, error: { code: 'internal' } };
    }
  };
}
