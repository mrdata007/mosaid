import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { _android, type AndroidDevice, type BrowserContext, type Page } from '@playwright/test';
import type { Phone } from './phone';

const adb = (...args: string[]) => execFileSync('adb', args, { timeout: 180_000, maxBuffer: 64e6 });
const shell = (cmd: string) => adb('shell', cmd).toString().trim();

/** The Android phone already running and connected to adb, driven through its own Chrome with real taps. */
export async function androidPhone(out: string): Promise<Phone> {
  let device: AndroidDevice;
  let ctx: BrowserContext;
  let page: Page;
  const openChrome = async () => {
    [device] = (await _android.devices()) as [AndroidDevice];
    adb('reverse', 'tcp:4292', 'tcp:4292');
    ctx = await device.launchBrowser({ hasTouch: true });
    page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
  };
  const airplane = (on: boolean) => shell(`cmd connectivity airplane-mode ${on ? 'enable' : 'disable'}`);
  shell('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS'); // no question over the app's own screens
  await openChrome();
  const chrome = /versionName=(\S+)/.exec(shell('dumpsys package com.android.chrome'))?.[1];
  return {
    name: `Android ${shell('getprop ro.build.version.release')}, ${shell('getprop ro.product.model')}, Chrome ${chrome}`,
    goto: async (url) => void (await page.goto(url, { timeout: 60_000 })),
    run: <T,>(script: string) => page.evaluate(`(async () => { ${script} })()`) as Promise<T>,
    tap: async (name, where) => {
      const root = where === 'card' ? page.locator('.o-cw-card', { hasText: 'Planche bois' }) : where === 'dialog' ? page.getByRole('dialog') : page.locator('body');
      await root.getByRole('button', { name: new RegExp(`^(${name})$`) }).first().tap();
    },
    type: async (value, selector, nth = 0) => {
      const box = page.locator(selector).nth(nth);
      await box.tap();
      await box.fill(value);
      // put the keyboard away, as a thumb would: it moves the page under the next tap
      await sleep(700);
      if (shell('dumpsys input_method').includes('mInputShown=true')) shell('input keyevent 4');
      await sleep(700);
    },
    shot: async (name) => writeFileSync(`${out}/${name}.png`, adb('exec-out', 'screencap', '-p')),
    cut: async () => {
      airplane(true);
      adb('reverse', '--remove-all');
    },
    back: async () => {
      adb('reverse', 'tcp:4292', 'tcp:4292');
      airplane(false);
    },
    killApp: async () => {
      await sleep(500);
      shell('am force-stop com.android.chrome');
      await openChrome();
      adb('reverse', '--remove-all');
    },
    restart: async () => {
      await device.close().catch(() => undefined);
      adb('reboot');
      await sleep(5000);
      adb('wait-for-device');
      while (true) {
        await sleep(2000);
        try {
          if (shell('getprop sys.boot_completed') === '1') break;
        } catch {
          // still starting
        }
      }
      await sleep(15_000);
      shell('input keyevent 82');
      if (shell('cmd connectivity airplane-mode') !== 'enabled') throw new Error('Airplane mode was lost by the restart');
      await openChrome();
      adb('reverse', '--remove-all');
    },
    close: async () => void (await device.close()),
  };
}
