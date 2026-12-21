import { z } from 'zod';

/**
 * Server configuration from environment variables.
 *
 * TLS is mandatory: the server carries patient data across the clinic network. Plain HTTP
 * is only accepted for local development when explicitly requested and bound to loopback.
 */
const EnvSchema = z
  .object({
    DCM_SYNC_HOST: z.string().default('0.0.0.0'),
    DCM_SYNC_PORT: z.coerce.number().int().min(1).max(65535).default(8443),
    DCM_SYNC_TLS_CERT_FILE: z.string().min(1).optional(),
    DCM_SYNC_TLS_KEY_FILE: z.string().min(1).optional(),
    DCM_SYNC_ALLOW_INSECURE_HTTP: z.enum(['0', '1']).default('0'),
    DCM_SYNC_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug']).default('info'),
  })
  .superRefine((env, ctx) => {
    const insecure = env.DCM_SYNC_ALLOW_INSECURE_HTTP === '1';
    const hasTls = Boolean(env.DCM_SYNC_TLS_CERT_FILE && env.DCM_SYNC_TLS_KEY_FILE);
    if (!insecure && !hasTls) {
      ctx.addIssue({
        code: 'custom',
        message: 'DCM_SYNC_TLS_CERT_FILE and DCM_SYNC_TLS_KEY_FILE are required',
        path: ['DCM_SYNC_TLS_CERT_FILE'],
      });
    }
    if (insecure && !['127.0.0.1', '::1', 'localhost'].includes(env.DCM_SYNC_HOST)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Insecure HTTP is only allowed on a loopback address',
        path: ['DCM_SYNC_HOST'],
      });
    }
  });

export interface ServerConfig {
  host: string;
  port: number;
  tls: { certFile: string; keyFile: string } | null;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug';
}

export function loadConfig(env: Record<string, string | undefined>): ServerConfig {
  const parsed = EnvSchema.parse(env);
  return {
    host: parsed.DCM_SYNC_HOST,
    port: parsed.DCM_SYNC_PORT,
    tls:
      parsed.DCM_SYNC_TLS_CERT_FILE && parsed.DCM_SYNC_TLS_KEY_FILE
        ? { certFile: parsed.DCM_SYNC_TLS_CERT_FILE, keyFile: parsed.DCM_SYNC_TLS_KEY_FILE }
        : null,
    logLevel: parsed.DCM_SYNC_LOG_LEVEL,
  };
}
