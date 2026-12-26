/**
 * The renderer is served from a dedicated, privileged `app://renderer/` scheme instead of
 * `file://`. This follows the Electron security checklist ("do not use file://") and lets the
 * packaged build disable the `grantFileProtocolExtraPrivileges` fuse: a page can then no
 * longer read arbitrary local files through file:// URLs, and the renderer has a real origin
 * of its own instead of sharing the file:// pseudo-origin with every local HTML file.
 *
 * This module holds the pure request resolution (unit-tested without Electron). The handler
 * is registered in ./hardening.ts.
 */
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { CONTENT_SECURITY_POLICY } from '../../shared/csp';

export const APP_SCHEME = 'app';
export const APP_HOST = 'renderer';
export const APP_ENTRY_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;

/** True for a URL on the application's own origin, app://renderer (no port, no credentials). */
export function isAppOriginUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  // `app:` is not a WHATWG "special" scheme, so URL#origin is "null": compare the parts.
  return (
    parsed.protocol === `${APP_SCHEME}:` &&
    parsed.host.toLowerCase() === APP_HOST &&
    parsed.username === '' &&
    parsed.password === ''
  );
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  // Character maps and fonts of the PDF viewer.
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
};

export type AppAssetResolution =
  | { ok: true; file: string; headers: Record<string, string> }
  | { ok: false; status: 400 | 403 | 404 | 405 };

/**
 * Maps an app:// request to a file inside the renderer build directory. Anything that is not
 * a plain GET for a file inside that directory is refused: other hosts, encoded path
 * separators, NUL bytes, backslashes and `..` traversal.
 */
export function resolveAppAsset(
  rendererDir: string,
  requestUrl: string,
  method: string,
): AppAssetResolution {
  if (method !== 'GET' && method !== 'HEAD') return { ok: false, status: 405 };
  if (!isAppOriginUrl(requestUrl)) return { ok: false, status: 403 };
  const { pathname } = new URL(requestUrl);
  // Encoded separators or NUL would be decoded into the file path below.
  if (/%(2f|5c|00)/i.test(pathname)) return { ok: false, status: 400 };
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { ok: false, status: 400 };
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return { ok: false, status: 400 };

  const relativePath = decoded.replace(/^\/+/, '') || 'index.html';
  const root = resolve(rendererDir);
  const file = resolve(join(root, relativePath));
  const inside = relative(root, file);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    return { ok: false, status: 403 };
  }

  const type = MIME_TYPES[extname(file).toLowerCase()];
  if (!type) return { ok: false, status: 404 };
  const headers: Record<string, string> = {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  };
  if (type.startsWith('text/html')) headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
  return { ok: true, file, headers };
}
