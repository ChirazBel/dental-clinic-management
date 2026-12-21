/**
 * Which URLs the application trusts.
 *
 * The renderer is only ever loaded from the application's own origin, app://renderer (see
 * ./app-protocol.ts), or, in unpackaged development builds, from the electron-vite dev server
 * on localhost. Everything else is untrusted, including every file:// URL.
 */
import { isAppOriginUrl } from './app-protocol';

let devServerOrigin: string | null = null;

export function configureTrustedOrigins(options: { devServerUrl: string | null }): void {
  devServerOrigin = null;
  if (!options.devServerUrl) return;
  const parsed = new URL(options.devServerUrl);
  // The dev server is only ever trusted on the loopback interface.
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    devServerOrigin = parsed.origin;
  }
}

export function isTrustedRendererUrl(url: string): boolean {
  if (isAppOriginUrl(url)) return true;
  if (devServerOrigin === null) return false;
  try {
    const parsed = new URL(url);
    return parsed.origin === devServerOrigin && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

/** What the main process knows about the sender of an IPC message. */
export interface IpcSender {
  /** URL of the frame that sent the message; null when the frame is gone. */
  frameUrl: string | null;
  /** The sending frame is the top-level frame of its page (not an iframe). */
  isMainFrame: boolean;
  /** The sending web contents belong to one of the application's own windows. */
  isAppWindow: boolean;
  /** Id of the sending web contents: login sessions are bound to it. */
  webContentsId: number;
}

/**
 * Only the top-level frame of an application window, showing a trusted URL, may call the
 * main process. Iframes, other web contents and any other origin are refused. This is
 * origin-level authorisation; per-user authorisation is applied afterwards by the dispatcher.
 */
export function isAuthorizedIpcSender(sender: IpcSender): boolean {
  return (
    sender.isAppWindow &&
    sender.isMainFrame &&
    sender.frameUrl !== null &&
    isTrustedRendererUrl(sender.frameUrl)
  );
}

/**
 * Requests that web contents may make: the application's own origin, inline data and, in
 * development, the dev server. Everything else is cancelled: any http/https/ws host and every
 * file:// URL (the renderer never reads local files directly).
 */
export function isAllowedRequestUrl(url: string): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('devtools:'))
    return true;
  if (isAppOriginUrl(url)) return true;
  if (devServerOrigin === null) return false;
  try {
    const parsed = new URL(url);
    // Vite's dev server also uses websockets on the same origin for hot reload.
    const httpOrigin = parsed.protocol === 'ws:' ? `http://${parsed.host}` : parsed.origin;
    return httpOrigin === devServerOrigin;
  } catch {
    return false;
  }
}
