// The customer app's `vite preview` for the admin e2e (playwright.admin.config.ts): the app's own config, served on
// its own port, with /v1 AND /admin/v1 sent to the customer API of e2e/admin/server.ts. In production the app host
// (Caddy, snippet no_admin) never reaches the admin program; here /admin/v1 on the app host reaches the customer API,
// which registers no admin route, so the answer of scenario 6 comes from the real customer program.
import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from 'vite';
import appConfig from '../../vite.config';

const API = process.env.MOSAID_API_TARGET ?? 'http://127.0.0.1:8190';
const PORT = Number(process.env.MOSAID_ADMIN_E2E_APP_PORT ?? 4193);

export default defineConfig((env: ConfigEnv) => {
  const base = (typeof appConfig === 'function' ? appConfig(env) : appConfig) as UserConfig;
  // the app's proxy is replaced, not merged: both prefixes go to this run's customer API
  const preview = { ...base.preview, port: PORT, strictPort: true, proxy: { '/v1': { target: API, changeOrigin: false }, '/admin/v1': { target: API, changeOrigin: false } } };
  return mergeConfig({ ...base, preview: {} }, { preview });
});
