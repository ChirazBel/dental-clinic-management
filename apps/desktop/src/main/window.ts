import { join } from 'node:path';
import { app, BrowserWindow, nativeTheme } from 'electron';

export function createMainWindow(options: {
  preloadPath: string;
  rendererUrl: string | null;
  rendererFile: string;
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
      spellcheck: process.platform === 'win32' || process.platform === 'darwin',
    },
  });

  window.once('ready-to-show', () => window.show());

  if (options.rendererUrl) {
    void window.loadURL(options.rendererUrl);
  } else {
    void window.loadFile(options.rendererFile);
  }
  return window;
}

export function rendererPaths(outMainDir: string) {
  return {
    preloadPath: join(outMainDir, '../preload/index.cjs'),
    rendererFile: join(outMainDir, '../renderer/index.html'),
    rendererDir: join(outMainDir, '../renderer'),
  };
}
