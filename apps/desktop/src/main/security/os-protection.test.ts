import { describe, expect, it } from 'vitest';
import {
  chromiumOs,
  macMockKeychainProvider,
  posixFallbackProvider,
  secretProvider,
} from '../test-fixtures/chromium-os';
import { fakeOs } from '../test-utils';
import { assessOsProtection, decryptsWithPublicKey, publicChromiumKeys } from './os-protection';

describe('OS key protection assessment (T2.33)', () => {
  it('derives exactly the fixed keys published in Chromium 156', () => {
    const hex = publicChromiumKeys().map((k) => k.toString('hex'));
    // posix_key_provider.cc kV10Key: PBKDF2-HMAC-SHA1(1 iteration, "peanuts", "saltysalt").
    expect(hex).toContain('fd621fe5a2b402539dfa147ca9272778');
    // encryptor.cc kEmptyKey: PBKDF2-HMAC-SHA1(1 iteration, "", "saltysalt").
    expect(hex).toContain('d0d0ec9c7d77d43ac54187fa4818d17f');
  });

  it('accepts a real secret store on every platform', async () => {
    expect(
      await assessOsProtection(
        chromiumOs({ providers: [secretProvider('v11')], backend: 'gnome_libsecret' }),
        'linux',
      ),
    ).toEqual({ usable: true });
    // macOS Keychain and Windows DPAPI also use the tag v10, with a secret key.
    expect(
      await assessOsProtection(chromiumOs({ providers: [secretProvider('v10')] }), 'darwin'),
    ).toEqual({ usable: true });
    expect(await assessOsProtection(fakeOs(), 'win32')).toEqual({ usable: true });
  });

  it('refuses a GNOME session whose keyring is not unlocked, although the backend says libsecret', async () => {
    // Observed with Electron 45.8.2: backend "gnome_libsecret", ciphertext v10 (Posix fallback).
    const os = chromiumOs({ providers: [posixFallbackProvider()], backend: 'gnome_libsecret' });
    expect(await assessOsProtection(os, 'linux')).toEqual({ usable: false, reason: 'public_key' });
  });

  it('refuses --password-store=kwallet* without KWallet (backend kwallet6, Posix fallback key)', async () => {
    const os = chromiumOs({ providers: [posixFallbackProvider()], backend: 'kwallet6' });
    expect(await assessOsProtection(os, 'linux')).toEqual({ usable: false, reason: 'public_key' });
  });

  it("refuses macOS's mock keychain (--use-mock-keychain)", async () => {
    const os = chromiumOs({ providers: [macMockKeychainProvider()] });
    expect(await assessOsProtection(os, 'darwin')).toEqual({ usable: false, reason: 'public_key' });
  });

  it('refuses the Linux fixed-key format even with an unknown key', async () => {
    const os = chromiumOs({ providers: [secretProvider('v10')], backend: 'gnome_libsecret' });
    expect(await assessOsProtection(os, 'linux')).toEqual({ usable: false, reason: 'weak_format' });
  });

  it('refuses basic_text, unavailable encryption and broken round trips', async () => {
    expect(await assessOsProtection(fakeOs({ backend: 'basic_text' }), 'linux')).toEqual({
      usable: false,
      reason: 'basic_text_backend',
    });
    expect(await assessOsProtection(fakeOs({ available: false }), 'win32')).toEqual({
      usable: false,
      reason: 'encryption_unavailable',
    });
    expect(await assessOsProtection(fakeOs({ failEncrypt: true }), 'win32')).toEqual({
      usable: false,
      reason: 'roundtrip_failed',
    });
    const lying = fakeOs();
    lying.decryptStringAsync = () => Promise.resolve({ shouldReEncrypt: false, result: 'other' });
    expect(await assessOsProtection(lying, 'darwin')).toEqual({
      usable: false,
      reason: 'roundtrip_failed',
    });
  });

  it('never matches a public key by accident on non-CBC or secret-key ciphertexts', async () => {
    const plain = 'ab'.repeat(32);
    const secret = chromiumOs({ providers: [secretProvider('v10')] });
    expect(decryptsWithPublicKey(await secret.encryptStringAsync(plain), plain)).toBe(false);
    // A DPAPI-style AES-256-GCM blob: nonce + ciphertext + tag, not a CBC length.
    expect(decryptsWithPublicKey(Buffer.alloc(3 + 12 + 64 + 16, 7), plain)).toBe(false);
    expect(decryptsWithPublicKey(Buffer.from('v10'), plain)).toBe(false);
  });
});
