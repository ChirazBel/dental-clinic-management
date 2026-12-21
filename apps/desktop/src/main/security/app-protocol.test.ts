import { isAbsolute, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ENTRY_URL, isAppOriginUrl, resolveAppAsset } from './app-protocol';

const root = resolve('/opt/app/out/renderer');

describe('app:// renderer protocol', () => {
  it('serves files inside the renderer directory with safe headers', () => {
    const page = resolveAppAsset(root, APP_ENTRY_URL, 'GET');
    expect(page).toMatchObject({ ok: true, file: join(root, 'index.html') });
    if (!page.ok) throw new Error('unreachable');
    expect(page.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(page.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(page.headers['Content-Security-Policy']).toContain("script-src 'self'");
    expect(page.headers['Content-Security-Policy']).toContain("frame-src 'none'");

    const script = resolveAppAsset(root, 'app://renderer/assets/index-abc.js', 'GET');
    expect(script).toMatchObject({ ok: true, file: join(root, 'assets', 'index-abc.js') });
    const font = resolveAppAsset(root, 'app://renderer/assets/inter.woff2?v=1#x', 'HEAD');
    expect(font).toMatchObject({ ok: true, headers: { 'Content-Type': 'font/woff2' } });
    expect(resolveAppAsset(root, 'app://renderer/', 'GET')).toMatchObject({
      ok: true,
      file: join(root, 'index.html'),
    });
  });

  it('cannot be used to read files outside the renderer directory', () => {
    const attempts = [
      'app://renderer/../../../etc/passwd.html',
      'app://renderer/%2e%2e/%2e%2e/secret.json',
      'app://renderer/assets/..%2f..%2f..%2fsecret.json',
      'app://renderer/assets/..%5c..%5csecret.json',
      'app://renderer/assets\\..\\..\\secret.json',
      'app://renderer/index.html%00.png',
      'app://renderer/%E0%A4%A.js',
    ];
    for (const url of attempts) {
      const result = resolveAppAsset(root, url, 'GET');
      if (result.ok) {
        // URL normalisation may resolve `..` lexically; whatever it resolves to stays inside.
        const inside = relative(root, result.file);
        expect(inside.startsWith('..') || isAbsolute(inside)).toBe(false);
      } else {
        expect([400, 403, 404]).toContain(result.status);
      }
    }
  });

  it('refuses other hosts, credentials, methods and unknown file types', () => {
    expect(resolveAppAsset(root, 'app://other/index.html', 'GET')).toEqual({
      ok: false,
      status: 403,
    });
    expect(resolveAppAsset(root, 'app://u:p@renderer/index.html', 'GET')).toEqual({
      ok: false,
      status: 403,
    });
    expect(resolveAppAsset(root, 'file:///opt/app/out/renderer/index.html', 'GET')).toEqual({
      ok: false,
      status: 403,
    });
    expect(resolveAppAsset(root, APP_ENTRY_URL, 'POST')).toEqual({ ok: false, status: 405 });
    expect(resolveAppAsset(root, 'app://renderer/keystore', 'GET')).toEqual({
      ok: false,
      status: 404,
    });
    expect(resolveAppAsset(root, 'app://renderer/clinic.db', 'GET')).toEqual({
      ok: false,
      status: 404,
    });
  });

  it('recognises only the exact application origin', () => {
    expect(isAppOriginUrl('app://renderer/x')).toBe(true);
    expect(isAppOriginUrl('app://RENDERER/x')).toBe(true); // hosts are case-insensitive
    expect(isAppOriginUrl('app://renderer:8080/x')).toBe(false);
    expect(isAppOriginUrl('app://renderer@evil/x')).toBe(false);
    expect(isAppOriginUrl('app:renderer/x')).toBe(false);
  });
});
