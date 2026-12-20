import { app, Menu, session, type MenuItemConstructorOptions } from 'electron';
import { isTrustedRendererUrl, isAllowedRequestUrl } from './navigation';

/**
 * Process-wide Electron hardening, following the Electron security checklist:
 * no navigation away from the app, no new windows, no external links, no permission
 * grants, no webviews and no outgoing network requests from web contents.
 */
export function applyAppHardening(): void {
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
      if (app.isPackaged) Menu.setApplicationMenu(productionMenu());
    })
    .catch(() => undefined);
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
