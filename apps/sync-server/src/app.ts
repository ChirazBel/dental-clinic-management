import { SYNC_PROTOCOL_VERSION } from '@dcm/shared';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';

/**
 * Builds the HTTP application. Transport (TLS) is decided by the caller so that tests can
 * use Fastify's in-memory injection.
 *
 * Status: Phase 1 provides the service skeleton and health endpoint only. Device
 * registration, event push/pull and PostgreSQL storage are implemented in Phase 6
 * (see docs/SYNCHRONIZATION.md); no endpoint accepts clinical data yet.
 */
export function buildApp(options: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify({
    // Sync batches are bounded; anything larger is rejected before parsing.
    bodyLimit: 1024 * 1024,
    ...options,
    logger:
      options.logger === undefined || options.logger === false
        ? false
        : {
            ...(typeof options.logger === 'object' ? options.logger : {}),
            // Never log request bodies or credentials: they may contain patient data or secrets.
            redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body', 'res.body'],
          },
  });

  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
  });

  app.get('/health', async () => ({
    status: 'ok',
    protocolVersion: SYNC_PROTOCOL_VERSION,
  }));

  return app;
}
