// Shared test helpers for the API.
import type { Config } from '../src/config.js';

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    databaseUrl: 'postgres://unused/in-tests',
    host: '127.0.0.1',
    port: 0,
    dbPoolMax: 4,
    logLevel: 'silent',
    trustProxy: false,
    ...over,
  };
}
