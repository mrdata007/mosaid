import { writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Phone } from './phone';

const APPIUM = 'http://127.0.0.1:4723';
const SAFARI = 'com.apple.mobilesafari';

/** The iPhone simulator named by IPHONE_UDID, driven through its own Safari by Appium (started by the workflow). It has
 *  no airplane mode: only the server's door is shut. */
export async function iphone(out: string): Promise<Phone> {
  const call = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    // not fetch: it gives up after 5 minutes, and the first session can take longer
    const [status, text] = await new Promise<[number, string]>((done, fail) => {
      const q = request(APPIUM + path, { method, headers: { 'content-type': 'application/json' } }, (r) => {
        let all = '';
        r.setEncoding('utf8').on('data', (d: string) => (all += d));
        r.on('end', () => done([r.statusCode ?? 0, all]));
      });
      q.on('error', fail);
      q.end(body === undefined ? undefined : JSON.stringify(body));
    });
    const j = JSON.parse(text) as { value: T & { error?: string; message?: string } };
    if (status !== 200) throw new Error(`${j.value.error}: ${j.value.message}`);
    return j.value;
  };
  const begin = () => call<{ sessionId: string; capabilities: Record<string, unknown> }>('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        platformName: 'iOS',
        browserName: 'Safari',
        'appium:automationName': 'XCUITest',
        'appium:udid': process.env.IPHONE_UDID,
        'appium:platformVersion': process.env.IPHONE_IOS,
        'appium:usePreinstalledWDA': true,
        'appium:noReset': true,
        'appium:newCommandTimeout': 600,
        'appium:wdaLaunchTimeout': 600_000,
        'appium:webviewConnectTimeout': 60_000,
        'appium:safariInitialUrl': 'about:blank',
      },
    },
  });
  // a borrowed computer can be too slow for the first try
  const session = await begin().catch(async (e: unknown) => (console.log(`again: ${String(e)}`), await sleep(20_000), begin())).catch(async () => (await sleep(20_000), begin()));
  const at = `/session/${session.sessionId}`;
  const run = <T,>(script: string): Promise<T> =>
    call<{ ok?: T; no?: string }>('POST', `${at}/execute/async`, {
      script: `const done = arguments[arguments.length - 1]; (async () => { ${script} })().then((ok) => done({ ok }), (e) => done({ no: String(e) }));`,
      args: [],
    }).then((r) => {
      if (r.no !== undefined) throw new Error(r.no);
      return r.ok as T;
    });
  const patiently = async (what: string, act: () => Promise<boolean>) => {
    const end = Date.now() + 30_000;
    while (!(await act())) {
      if (Date.now() > end) throw new Error(`Not on the screen: ${what}`);
      await sleep(400);
    }
  };
  await call('POST', `${at}/timeouts`, { script: 30_000, pageLoad: 60_000 });
  const caps = session.capabilities;
  return {
    name: `${String(caps['appium:deviceName'] ?? caps.deviceName)}, iOS ${String(caps['appium:platformVersion'] ?? caps.platformVersion)}, Safari (simulator)`,
    goto: async (url) => void (await call('POST', `${at}/url`, { url })),
    run,
    tap: (name, where) =>
      patiently(name, () =>
        run<boolean>(`
          const root = ${where === 'card' ? `[...document.querySelectorAll('.o-cw-card')].find((c) => c.innerText.includes('Planche bois'))` : where === 'dialog' ? `document.querySelector('[role=dialog]')` : 'document.body'};
          const name = new RegExp(${JSON.stringify(`^(${name})$`)});
          const b = [...(root?.querySelectorAll('button') ?? [])].find((x) => !x.disabled && (name.test(x.innerText.trim()) || name.test(x.getAttribute('aria-label') ?? '')));
          b?.click();
          return b !== undefined;`),
      ),
    type: (value, selector, nth = 0) =>
      patiently(selector, () =>
        run<boolean>(`
          const box = document.querySelectorAll(${JSON.stringify(selector)})[${nth}];
          if (!box) return false;
          box.focus();
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set.call(box, ${JSON.stringify(value)});
          box.dispatchEvent(new Event('input', { bubbles: true }));
          box.dispatchEvent(new Event('change', { bubbles: true }));
          return true;`),
      ),
    shot: async (name) => writeFileSync(`${out}/${name}.png`, Buffer.from(await call<string>('GET', `${at}/screenshot`), 'base64')),
    cut: async () => undefined,
    back: async () => undefined,
    killApp: async () => {
      await call('POST', `${at}/execute/sync`, { script: 'mobile: terminateApp', args: [{ bundleId: SAFARI }] });
      await sleep(2000);
      await call('POST', `${at}/execute/sync`, { script: 'mobile: activateApp', args: [{ bundleId: SAFARI }] });
      await sleep(4000);
      const views = await call<string[]>('GET', `${at}/contexts`);
      await call('POST', `${at}/context`, { name: views.filter((v) => v.startsWith('WEBVIEW')).at(-1) });
    },
    close: async () => void (await call('DELETE', at)),
  };
}
