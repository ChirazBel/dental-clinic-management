import { readFile } from 'node:fs/promises';
import { app, Menu, protocol, session, type MenuItemConstructorOptions } from 'electron';
import { APP_SCHEME, resolveAppAsset } from './app-protocol';
import { isTrustedRendererUrl, isAllowedRequestUrl } from './navigation';

/**
 * Must run before the app is ready. `standard` + `secure` give app://renderer a real origin
 * (so 'self' in the CSP and ES modules work) and a secure context. No other privilege is
 * granted: no CORS, no fetch from other schemes, no service workers, no CSP bypass.
 */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** Serves the renderer build directory on app://renderer/. Call once the app is ready. */
export function serveRendererFiles(rendererDir: string): void {
  session.defaultSession.protocol.handle(APP_SCHEME, async (request) => {
    const resolved = resolveAppAsset(rendererDir, request.url, request.method);
    if (!resolved.ok) return new Response(null, { status: resolved.status });
    try {
      const body = request.method === 'HEAD' ? null : await readFile(resolved.file);
      return new Response(body, { status: 200, headers: resolved.headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

/**
 * Process-wide Electron hardening, following the Electron security checklist:
 * no navigation away from the app, no new windows, no external links, no permission
 * grants, no webviews and no outgoing network requests from web contents.
 */
export function applyAppHardening(): void {
  // Web contents only load app:// resources, so Chromium never needs a proxy. Without this,
  // Chromium on Windows runs proxy auto-discovery (WPAD): it resolves the host "wpad" on the
  // local network and fetches a proxy configuration from it, which a machine on the clinic
  // network could answer. Synchronisation (Phase 6) runs in the main process and has its own
  // network configuration.
  app.commandLine.appendSwitch('no-proxy-server');
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedRendererUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedRendererUrl(url)) event.preventDefault();
    });
    // The application has no external links. Denying everything (instead of handing
    // https URLs to the system browser) means a compromised renderer cannot open websites.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  app
    .whenReady()
    .then(() => {
      const ses = session.defaultSession;
      // The app needs no camera, microphone, geolocation, notifications permission, etc.
      ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      ses.setPermissionCheckHandler(() => false);
      // Defence in depth behind the CSP: web contents may only load local application
      // resources. Synchronisation runs in the main process and is not affected.
      ses.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !isAllowedRequestUrl(details.url) });
      });
      // Spell checking uses the operating system's checker on Windows and macOS (nothing is
      // downloaded). Elsewhere Chromium's built-in Hunspell checker would download dictionaries
      // from Google (redirector.gvt1.com/edgedl/chrome/dict/...) at startup: the app makes no
      // network requests except synchronisation, so it is switched off there.
      if (!usesOsSpellChecker()) {
        ses.setSpellCheckerEnabled(false);
        ses.setSpellCheckerLanguages([]);
      }
      if (app.isPackaged) Menu.setApplicationMenu(productionMenu());
    })
    .catch(() => undefined);
}

/** Windows and macOS spell check through the operating system; text fields use it there. */
export function usesOsSpellChecker(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'darwin';
}

/**
 * Installed builds have no View menu, so no developer tools or reload shortcuts. macOS keeps
 * the standard application and Edit menus, without which copy/paste shortcuts do not work.
 */
function productionMenu(): Menu | null {
  if (process.platform !== 'darwin') return null;
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ];
  return Menu.buildFromTemplate(template);
}
