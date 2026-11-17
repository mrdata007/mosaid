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
  // Mixed into every PIN hash; kept outside the database. Never logged, never in git.
  PIN_PEPPER: z.string().min(32),
  // Login routes: tries per minute per IP address, and per phone (device secret or session).
  AUTH_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(30),
  AUTH_DEVICE_MAX_PER_MIN: z.coerce.number().int().min(1).default(10),
  // Phone enrolment: after this many wrong codes in 10 minutes (all callers together), every
  // redeem is refused until the window moves on.
  ENROL_FAIL_MAX_PER_10MIN: z.coerce.number().int().min(1).default(20),
  // Other routes, per IP address and minute: operations, file uploads, health check.
  OP_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(600),
  FILES_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(120),
  HEALTH_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(60),
  // Photos and documents: <FILES_DIR>/<company_id>/<file_id> (a volume in Docker, Block E).
  FILES_DIR: z.string().min(1).default('./data/files'),
});

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  dbPoolMax: number;
  logLevel: (typeof LOG_LEVELS)[number];
  trustProxy: boolean;
  pinPepper: string;
  authIpMax: number;
  authDeviceMax: number;
  enrolFailMax: number;
  opIpMax: number;
  filesIpMax: number;
  healthIpMax: number;
  filesDir: string;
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
    pinPepper: e.PIN_PEPPER,
    authIpMax: e.AUTH_IP_MAX_PER_MIN,
    authDeviceMax: e.AUTH_DEVICE_MAX_PER_MIN,
    enrolFailMax: e.ENROL_FAIL_MAX_PER_10MIN,
    opIpMax: e.OP_IP_MAX_PER_MIN,
    filesIpMax: e.FILES_IP_MAX_PER_MIN,
    healthIpMax: e.HEALTH_IP_MAX_PER_MIN,
    filesDir: e.FILES_DIR,
  };
}
