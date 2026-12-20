import { describe, expect, it } from 'vitest';
import { configureTrustedOrigins, isTrustedRendererUrl } from './navigation';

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
});
