import { join } from 'node:path';
import { app, BrowserWindow, nativeTheme } from 'electron';
import { APP_ENTRY_URL } from './security/app-protocol';
import { usesOsSpellChecker } from './security/hardening';

export function createMainWindow(options: {
  preloadPath: string;
  /** Development server URL; null to load the built renderer from app://renderer/. */
  rendererUrl: string | null;
}): BrowserWindow {
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b1220' : '#f7f9fc',
    autoHideMenuBar: true,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // Developer tools are available only in development builds.
      devTools: !app.isPackaged,
      // Windows and macOS use the operating system's local spell checker. Elsewhere Chromium
      // would download dictionaries from Google servers, which an offline medical app must not do.
      spellcheck: usesOsSpellChecker(),
    },
  });

  window.once('ready-to-show', () => window.show());

  void window.loadURL(options.rendererUrl ?? APP_ENTRY_URL);
  return window;
}

export function rendererPaths(outMainDir: string) {
  return {
    preloadPath: join(outMainDir, '../preload/index.cjs'),
    rendererDir: join(outMainDir, '../renderer'),
  };
}
