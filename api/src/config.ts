// Server configuration, read from the environment once at start and validated.
// An error names the variable, never its value (values may be passwords or keys).
import { z } from '@erp/contract';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  // Behind Caddy (Block E) the proxy address is trusted; locally nothing is.
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
});

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  dbPoolMax: number;
  logLevel: (typeof LOG_LEVELS)[number];
  trustProxy: boolean;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const res = EnvSchema.safeParse(env);
  if (!res.success) {
    const names = [...new Set(res.error.issues.map((i) => String(i.path[0] ?? '?')))].sort();
    throw new Error(`config_invalid: ${names.join(', ')}`);
  }
  const e = res.data;
  return {
    databaseUrl: e.DATABASE_URL,
    host: e.HOST,
    port: e.PORT,
    dbPoolMax: e.DB_POOL_MAX,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY === 'true',
  };
}
