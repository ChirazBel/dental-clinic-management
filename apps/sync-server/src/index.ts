import { readFileSync } from 'node:fs';
import { buildApp } from './app';
import { loadConfig } from './config';

const config = loadConfig(process.env);

const app = buildApp({
  logger: { level: config.logLevel },
  ...(config.tls
    ? {
        https: {
          cert: readFileSync(config.tls.certFile),
          key: readFileSync(config.tls.keyFile),
          minVersion: 'TLSv1.2' as const,
        },
      }
    : {}),
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.host, port: config.port });
