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
