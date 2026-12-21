import { describe, expect, it } from 'vitest';
import {
  configureTrustedOrigins,
  isAllowedRequestUrl,
  isAuthorizedIpcSender,
  isTrustedRendererUrl,
  type IpcSender,
} from './navigation';

describe('trusted renderer URLs (packaged)', () => {
  it('trusts only the application origin app://renderer', () => {
    configureTrustedOrigins({ devServerUrl: null });
    expect(isTrustedRendererUrl('app://renderer/index.html')).toBe(true);
    expect(isTrustedRendererUrl('app://renderer/index.html#/settings')).toBe(true);
    expect(isTrustedRendererUrl('app://other/index.html')).toBe(false);
    expect(isTrustedRendererUrl('app://renderer.evil/index.html')).toBe(false);
    expect(isTrustedRendererUrl('app://user:pw@renderer/index.html')).toBe(false);
    expect(isTrustedRendererUrl('apps://renderer/index.html')).toBe(false);
  });

  it('trusts no file:// URL at all, wherever it points', () => {
    configureTrustedOrigins({ devServerUrl: null });
    expect(isTrustedRendererUrl('file:///opt/app/out/renderer/index.html')).toBe(false);
    expect(isTrustedRendererUrl('file:///C:/Program%20Files/App/out/renderer/index.html')).toBe(
      false,
    );
    // UNC path on Windows: file://server/share/...
    expect(isTrustedRendererUrl('file://evil-host/C:/App/out/renderer/index.html')).toBe(false);
    expect(isTrustedRendererUrl('file:///etc/passwd')).toBe(false);
  });

  it('rejects web origins and garbage', () => {
    configureTrustedOrigins({ devServerUrl: null });
    expect(isTrustedRendererUrl('https://example.com/')).toBe(false);
    expect(isTrustedRendererUrl('http://localhost:5173/')).toBe(false);
    expect(isTrustedRendererUrl('about:blank')).toBe(false);
    expect(isTrustedRendererUrl('data:text/html,<script>1</script>')).toBe(false);
    expect(isTrustedRendererUrl('javascript:alert(1)')).toBe(false);
    expect(isTrustedRendererUrl('')).toBe(false);
    expect(isTrustedRendererUrl('not a url')).toBe(false);
  });
});

describe('trusted renderer URLs (development)', () => {
  it('trusts the loopback dev server origin only when configured', () => {
    configureTrustedOrigins({ devServerUrl: 'http://localhost:5173' });
    expect(isTrustedRendererUrl('http://localhost:5173/#/settings')).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/')).toBe(false);
    expect(isTrustedRendererUrl('https://localhost:5173/')).toBe(false);
    expect(isTrustedRendererUrl('http://user@localhost:5173/')).toBe(false);
  });

  it('never trusts a dev server URL that is not on the loopback interface', () => {
    configureTrustedOrigins({ devServerUrl: 'http://192.168.1.20:5173' });
    expect(isTrustedRendererUrl('http://192.168.1.20:5173/')).toBe(false);
    configureTrustedOrigins({ devServerUrl: 'https://example.com' });
    expect(isTrustedRendererUrl('https://example.com/')).toBe(false);
  });

  it('forgets the dev server when reconfigured without one', () => {
    configureTrustedOrigins({ devServerUrl: 'http://localhost:5173' });
    configureTrustedOrigins({ devServerUrl: null });
    expect(isTrustedRendererUrl('http://localhost:5173/')).toBe(false);
  });
});

describe('IPC sender authorisation', () => {
  const trusted: IpcSender = {
    frameUrl: 'app://renderer/index.html#/',
    isMainFrame: true,
    isAppWindow: true,
    webContentsId: 1,
  };

  it('accepts the top-level frame of an application window on the app origin', () => {
    configureTrustedOrigins({ devServerUrl: null });
    expect(isAuthorizedIpcSender(trusted)).toBe(true);
  });

  it('rejects iframes, foreign web contents, destroyed frames and untrusted URLs', () => {
    configureTrustedOrigins({ devServerUrl: null });
    expect(isAuthorizedIpcSender({ ...trusted, isMainFrame: false })).toBe(false);
    expect(isAuthorizedIpcSender({ ...trusted, isAppWindow: false })).toBe(false);
    expect(isAuthorizedIpcSender({ ...trusted, frameUrl: null })).toBe(false);
    expect(isAuthorizedIpcSender({ ...trusted, frameUrl: 'https://example.com/' })).toBe(false);
    expect(isAuthorizedIpcSender({ ...trusted, frameUrl: 'file:///tmp/evil.html' })).toBe(false);
    expect(isAuthorizedIpcSender({ ...trusted, frameUrl: 'about:blank' })).toBe(false);
  });
});

describe('outgoing request filter', () => {
  it('blocks every request except the application origin and inline data', () => {
    configureTrustedOrigins({ devServerUrl: null });
    expect(isAllowedRequestUrl('app://renderer/assets/index.js')).toBe(true);
    expect(isAllowedRequestUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedRequestUrl('app://other/x.js')).toBe(false);
    expect(isAllowedRequestUrl('file:///opt/app/out/renderer/assets/index.js')).toBe(false);
    expect(isAllowedRequestUrl('file:///home/user/secret.txt')).toBe(false);
    expect(isAllowedRequestUrl('https://fonts.googleapis.com/css')).toBe(false);
    expect(isAllowedRequestUrl('http://192.168.1.10:8443/v1/events')).toBe(false);
    expect(isAllowedRequestUrl('ws://localhost:5173/')).toBe(false);
  });

  it('allows the development server and its hot-reload socket in development', () => {
    configureTrustedOrigins({ devServerUrl: 'http://localhost:5173' });
    expect(isAllowedRequestUrl('http://localhost:5173/src/main.tsx')).toBe(true);
    expect(isAllowedRequestUrl('ws://localhost:5173/')).toBe(true);
    expect(isAllowedRequestUrl('http://localhost:5174/')).toBe(false);
    expect(isAllowedRequestUrl('file:///etc/passwd')).toBe(false);
  });
});
