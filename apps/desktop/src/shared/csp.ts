/**
 * Content-Security-Policy of the renderer. Used twice: as a <meta> tag injected into the
 * production index.html, and as an HTTP header on every app:// response. One definition keeps
 * the two identical.
 *
 * Not applied in development because the Vite dev server relies on inline scripts for hot
 * reloading.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join('; ');
