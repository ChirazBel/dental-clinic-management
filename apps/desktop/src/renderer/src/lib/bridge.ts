import type { IpcResult } from '../../../shared/ipc';

export class BridgeError extends Error {
  constructor(
    readonly code: string,
    readonly issues: readonly string[] = [],
  ) {
    super(`IPC call failed: ${code}`);
    this.name = 'BridgeError';
  }
}

/** Unwraps an IPC result, turning error envelopes into exceptions. */
export async function call<T>(promise: Promise<IpcResult<T>>): Promise<T> {
  const result = await promise;
  if (!result.ok) throw new BridgeError(result.error.code, result.error.issues ?? []);
  return result.value;
}

/** Error code of a failed call; `internal` for anything unexpected. */
export function errorCodeOf(error: unknown): string {
  return error instanceof BridgeError ? error.code : 'internal';
}
