import { describe, expect, it } from 'vitest';
import { configureTrustedOrigins, isAllowedRequestUrl, isTrustedRendererUrl } from './navigation';

describe('trusted renderer URLs', () => {
  it('trusts only the packaged renderer directory', () => {
    configureTrustedOrigins({ devServerUrl: null, rendererDir: '/opt/app/out/renderer' });
    expect(isTrustedRendererUrl('file:///opt/app/out/renderer/index.html')).toBe(true);
    expect(isTrustedRendererUrl('file:///opt/app/out/renderer-evil/index.html')).toBe(false);
    expect(isTrustedRendererUrl('file:///etc/passwd')).toBe(false);
    expect(isTrustedRendererUrl('https://example.com/')).toBe(false);
    expect(isTrustedRendererUrl('http://localhost:5173/')).toBe(false);
    expect(isTrustedRendererUrl('not a url')).toBe(false);
  });

  it('handles Windows paths', () => {
    configureTrustedOrigins({
      devServerUrl: null,
      rendererDir: 'C:\\Program Files\\App\\out\\renderer',
    });
    expect(isTrustedRendererUrl('file:///C:/Program%20Files/App/out/renderer/index.html')).toBe(
      true,
    );
    expect(isTrustedRendererUrl('file:///D:/other/index.html')).toBe(false);
  });

  it('trusts the dev server origin only when configured', () => {
    configureTrustedOrigins({ devServerUrl: 'http://localhost:5173', rendererDir: '/x' });
    expect(isTrustedRendererUrl('http://localhost:5173/#/settings')).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/')).toBe(false);
  });

  it('blocks every outgoing web request except local application resources', () => {
    configureTrustedOrigins({ devServerUrl: null, rendererDir: '/opt/app/out/renderer' });
    expect(isAllowedRequestUrl('file:///opt/app/out/renderer/assets/index.js')).toBe(true);
    expect(isAllowedRequestUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedRequestUrl('file:///home/user/secret.txt')).toBe(false);
    expect(isAllowedRequestUrl('https://fonts.googleapis.com/css')).toBe(false);
    expect(isAllowedRequestUrl('http://192.168.1.10:8443/v1/events')).toBe(false);
    expect(isAllowedRequestUrl('ws://localhost:5173/')).toBe(false);
  });

  it('allows the development server and its hot-reload socket in development', () => {
    configureTrustedOrigins({ devServerUrl: 'http://localhost:5173', rendererDir: '/x' });
    expect(isAllowedRequestUrl('http://localhost:5173/src/main.tsx')).toBe(true);
    expect(isAllowedRequestUrl('ws://localhost:5173/')).toBe(true);
    expect(isAllowedRequestUrl('http://localhost:5174/')).toBe(false);
  });
});
