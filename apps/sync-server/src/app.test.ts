import { SYNC_PROTOCOL_VERSION } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { loadConfig } from './config';

describe('sync server', () => {
  it('reports health and protocol version', async () => {
    const app = buildApp();
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', protocolVersion: SYNC_PROTOCOL_VERSION });
    expect(response.headers['cache-control']).toBe('no-store');
    await app.close();
  });

  it('rejects oversized bodies before parsing', async () => {
    const app = buildApp();
    app.post('/echo', async () => ({ ok: true }));
    const response = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ blob: 'x'.repeat(2 * 1024 * 1024) }),
    });
    expect(response.statusCode).toBe(413);
    await app.close();
  });
});

describe('server configuration', () => {
  it('requires TLS by default', () => {
    expect(() => loadConfig({})).toThrow(/TLS/);
  });

  it('accepts TLS configuration', () => {
    const config = loadConfig({
      DCM_SYNC_TLS_CERT_FILE: '/etc/dcm/cert.pem',
      DCM_SYNC_TLS_KEY_FILE: '/etc/dcm/key.pem',
    });
    expect(config.tls).toEqual({ certFile: '/etc/dcm/cert.pem', keyFile: '/etc/dcm/key.pem' });
    expect(config.port).toBe(8443);
  });

  it('allows plain HTTP only on loopback, for development', () => {
    expect(() => loadConfig({ DCM_SYNC_ALLOW_INSECURE_HTTP: '1' })).toThrow(/loopback/);
    expect(
      loadConfig({ DCM_SYNC_ALLOW_INSECURE_HTTP: '1', DCM_SYNC_HOST: '127.0.0.1' }).tls,
    ).toBeNull();
  });
});
