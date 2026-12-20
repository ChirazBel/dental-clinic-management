import { app, session, shell } from 'electron';
import { isTrustedRendererUrl } from './navigation';

/**
 * Process-wide Electron hardening, following the Electron security checklist:
 * no navigation away from the app, no new windows, no permission grants, no webviews.
 */
export function applyAppHardening(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedRendererUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedRendererUrl(url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      // Only plain https links (e.g. documentation) open, and only in the system browser.
      if (url.startsWith('https://')) void shell.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  app
    .whenReady()
    .then(() => {
      // The app needs no camera, microphone, geolocation, notifications permission, etc.
      session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
        callback(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
    })
    .catch(() => undefined);
}
