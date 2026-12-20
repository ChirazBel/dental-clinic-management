/**
 * The renderer is only ever loaded from the packaged files (file://) or, in development,
 * from the electron-vite dev server on localhost. Everything else is untrusted.
 */
let devServerOrigin: string | null = null;
let packagedRendererDir: string | null = null;

export function configureTrustedOrigins(options: {
  devServerUrl: string | null;
  rendererDir: string;
}): void {
  devServerOrigin = options.devServerUrl ? new URL(options.devServerUrl).origin : null;
  packagedRendererDir = options.rendererDir;
}

export function isTrustedRendererUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (devServerOrigin && parsed.origin === devServerOrigin) return true;
  if (parsed.protocol === 'file:' && packagedRendererDir) {
    const path = decodeURIComponent(parsed.pathname).replaceAll('\\', '/');
    const dir = packagedRendererDir.replaceAll('\\', '/');
    // Windows file URLs look like file:///C:/...; normalise the leading slash.
    const normalized = /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
    return normalized.toLowerCase().startsWith(dir.toLowerCase().replace(/\/?$/, '/'));
  }
  return false;
}

/**
 * Requests that web contents may make: the application's own files, inline data, and the
 * development server in development. Everything else (any http/https host) is cancelled.
 */
export function isAllowedRequestUrl(url: string): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('devtools:'))
    return true;
  if (url.startsWith('file:')) return isTrustedRendererUrl(url);
  try {
    const parsed = new URL(url);
    // Vite's dev server also uses websockets on the same origin for hot reload.
    const httpOrigin = parsed.protocol === 'ws:' ? `http://${parsed.host}` : parsed.origin;
    return devServerOrigin !== null && httpOrigin === devServerOrigin;
  } catch {
    return false;
  }
}
