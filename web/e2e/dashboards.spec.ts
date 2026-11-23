import type { Locator, Page } from '@playwright/test';
import { voiceChatStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import ar from '../src/i18n/ar/accueil.json' with { type: 'json' };
import fr from '../src/i18n/fr/accueil.json' with { type: 'json' };
import { test, expect } from './settled';
import { mockApi } from './mock-api';
import { ACCUEIL_NOW, accueilServer, OWNER } from '../src/apps/accueil/fixtures';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(ACCUEIL_NOW));
});

async function open(page:Page,ar=false) {
  await mockApi(page,{first:accueilServer(OWNER),permissions:OWNER});
  await page.goto('/a/accueil/accueil'+(ar?'?lang=ar':''));
  await page.getByRole('button',{name:ar?'تعديل':'Modifier',exact:true}).click();
}
async function mouseMove(page: Page, source: Locator, target: Locator) {
  const handle = source.locator('.board-handle');
  await handle.scrollIntoViewIfNeeded();
  const grip = (await handle.boundingBox())!;
  const from = (await source.boundingBox())!;
  const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
  const offsetX = x - (from.x + from.width / 2), offsetY = y - (from.y + from.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 7, y, { steps: 3 });
  await expect(source).toHaveAttribute('data-lifted', 'true');
  const to = (await target.boundingBox())!;
  await page.mouse.move(to.x + to.width / 2 + offsetX, to.y + to.height / 2 + offsetY, { steps: 15 });
  await expect(target).toHaveAttribute('data-placeholder', 'true');
  await page.mouse.up();
}
const cell=(page:Page,id:string)=>page.locator(`.board-edit-grid [data-sort-id="${id}"]`);
const tileOrder=(page:Page)=>page.locator('.board-edit-grid > li').evaluateAll(els=>els.map(el=>el.getAttribute('data-sort-id')));

async function captureEditor(page: Page, name: string) {
  // Drag auto-scroll depends on the duration of the gesture. Frame the same controls after every drop.
  await page.locator('.board-editor').evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.mouse.move(1, 1);
  await expect(page).toHaveScreenshot(name);
}

test('drag a tile and tab, save, reload and switch in one tap',async({page,isMobile})=>{
  test.skip(isMobile,'Mouse gesture on desktop');
  await open(page);
  await mouseMove(page,cell(page,'owed'),cell(page,'owe'));
  expect((await tileOrder(page)).slice(0,2)).toEqual(['owe','owed']);
  await page.getByRole('button',{name:'Nouveau tableau',exact:true}).click();
  await page.getByLabel('Nom du nouveau tableau').fill('Argent');
  await page.getByRole('button',{name:'Enregistrer',exact:true}).click();
  const tabs=page.locator('.board-edit-tabs > li');
  await expect(tabs).toHaveCount(2);
  await mouseMove(page,tabs.nth(1),tabs.nth(0));
  await expect(tabs.first()).toContainText('Argent');
  await page.getByRole('button',{name:'Terminer',exact:true}).click();
  await page.reload();
  await expect(page.getByRole('tab').first()).toHaveText('Argent');
  await page.getByRole('tab',{name:'Accueil'}).click();
  await expect(page.locator('.board-grid > li').first()).toHaveAttribute('data-tile','owe');
});
test('keyboard lift, cancel and drop follow RTL visual order', async({page,isMobile})=>{
  test.skip(isMobile,'Keyboard geometry on desktop');
  await open(page,true);
  await expect(page.locator('html')).toHaveAttribute('dir','rtl');
  const handle=cell(page,'owed').locator('.board-handle');
  await handle.focus(); await handle.press('Space'); await handle.press('ArrowLeft');
  await expect(page.locator('.board-editor [aria-live="polite"]').last()).toContainText('2');
  await handle.press('Escape'); expect((await tileOrder(page))[0]).toBe('owed');
  await handle.press('Space'); await handle.press('ArrowLeft'); await handle.press('Space');
  expect((await tileOrder(page)).slice(0,2)).toEqual(['owe','owed']);
  await expect(handle).toBeFocused();
  await captureEditor(page, 'dashboards-rtl-edit.png');
});
test('phone long-press reorders the board',async({page,isMobile})=>{
  test.skip(!isMobile,'Touchscreen project');
  await open(page);
  const source=cell(page,'owed'),target=cell(page,'owe');
  await source.scrollIntoViewIfNeeded();
  const h=(await source.locator('.board-handle').boundingBox())!, a=(await source.boundingBox())!, b=(await target.boundingBox())!;
  const x=h.x+h.width/2,y=h.y+h.height/2;
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await expect(source).toHaveAttribute('data-lifted','true');
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+b.x+b.width/2-a.x-a.width/2,y:y+b.y+b.height/2-a.y-a.height/2}]});
  await expect(target).toHaveAttribute('data-placeholder','true');
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  expect((await tileOrder(page)).slice(0,2)).toEqual(['owe','owed']);
  await captureEditor(page, 'dashboards-phone-edit.png');
});

test('desktop move crosses grid rows and preserves order outside edit mode',async({page,isMobile})=>{
  test.skip(isMobile,'Desktop grid');
  await mockApi(page,{first:accueilServer(OWNER),permissions:OWNER});
  await page.goto('/a/accueil/accueil');
  await expect(page.getByRole('tab',{name:'Accueil'})).toBeVisible();
  await expect(page.locator('.design-metrics > li').first()).toBeVisible();
  const visibleTiles = page.locator('.o-accueil__grid [data-tile]');
  await expect(visibleTiles).toHaveCount(9);
  const visibleIds = await visibleTiles.evaluateAll(tiles => tiles.map(tile => tile.getAttribute('data-tile')));
  await expect(page.locator('.board-handle')).toHaveCount(0);
  await expect(page).toHaveScreenshot('dashboards-pristine-desktop.png');
  await page.getByRole('button',{name:'Modifier',exact:true}).click();
  await expect(cell(page,'owed')).toBeVisible();
  const before=await tileOrder(page);
  const nextRow=cell(page,'activities');
  // Keep both rows away from the scroll edges while moving the pointer between them.
  await nextRow.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await mouseMove(page,cell(page,'owed'),nextRow);
  const reordered = [...before.slice(1,5), 'owed', ...before.slice(5)];
  await expect.poll(() => tileOrder(page)).toEqual(reordered);
  await captureEditor(page, 'dashboards-edited-desktop.png');
  await page.getByRole('button', { name: 'Terminer', exact: true }).click();
  const savedTiles = page.locator('.board-grid [data-tile]');
  await expect.poll(() => savedTiles.evaluateAll(tiles => tiles.map(tile => tile.getAttribute('data-tile'))))
    .toEqual(reordered.filter(id => visibleIds.includes(id)));
});

test('phone scroll before pickup and edge auto-scroll while dragging',async({page,isMobile})=>{
  test.skip(!isMobile,'Touchscreen project');
  await open(page);
  const first=cell(page,'owed');
  await first.scrollIntoViewIfNeeded();
  const cdp=await page.context().newCDPSession(page);
  const emit=(type:'touchStart'|'touchMove'|'touchEnd',touchPoints:{x:number;y:number}[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
  const scroll=()=>first.evaluate(node=>{
    let top=0; for(let at:Element|null=node;at;at=at.parentElement) top+=at.scrollTop;
    return top;
  });
  const h=(await first.locator('.board-handle').boundingBox())!;
  const x=h.x+h.width/2, y=h.y+h.height/2;
  const before=await scroll();
  await emit('touchStart',[{x,y}]);
  for(let n=1;n<=6;n++) await emit('touchMove',[{x,y:y-12*n}]);
  await emit('touchEnd',[]);
  await expect.poll(scroll).toBeGreaterThan(before);
  await expect(first).not.toHaveAttribute('data-lifted','true');
  const next=cell(page,'activities');
  await next.scrollIntoViewIfNeeded();
  const handle=(await next.locator('.board-handle').boundingBox())!;
  const px=handle.x+handle.width/2, py=handle.y+handle.height/2;
  await emit('touchStart',[{x:px,y:py}]);
  await expect(next).toHaveAttribute('data-lifted','true');
  const start=await scroll();
  const edge=await next.evaluate(node=>{
    for (let at=node.parentElement;at;at=at.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight>at.clientHeight) {
        return Math.min(innerHeight,at.getBoundingClientRect().bottom)-5;
      }
    }
    return innerHeight-5;
  });
  await emit('touchMove',[{x:px,y:edge}]);
  await expect.poll(scroll).toBeGreaterThan(start);
  await emit('touchEnd',[]);
});

test.describe('Personal dashboards in French and Arabic', () => {
  test.use({ deviceScaleFactor: 1 });
  for (const width of [375, 1440]) {
    for (const lang of ['fr', 'ar'] as const) {
      test(`two boards at ${width}px in ${lang}`, async ({ page, isMobile }) => {
        test.skip(isMobile !== (width === 375), 'Each width runs on its matching device');
        const rtl = lang === 'ar';
        const copy = rtl ? ar : fr;
        const personal = rtl ? 'متابعة المالية' : 'Suivi financier';
        await page.setViewportSize({ width, height: isMobile ? 812 : 900 });
        await mockApi(page, { permissions: OWNER, first: [
          fixture(voiceChatStatus, { available: true, on: true, isOwner: true, monthSecondsLeft: 1200,
            daySecondsLeft: 300, busy: false, budgetBlocked: false }),
          ...accueilServer(OWNER),
        ] });
        await page.goto('/a/accueil/accueil?lang=' + lang);
        await expect(page.locator('html')).toHaveAttribute('dir', rtl ? 'rtl' : 'ltr');
        await page.getByRole('button', { name: copy.board.edit, exact: true }).click();
        await page.getByRole('button', { name: copy.board.new }).click();
        await page.getByLabel(copy.board.newName).fill(personal);
        await page.getByRole('button', { name: copy.board.apply, exact: true }).click();
        await expect(page.locator('.board-edit-tabs [aria-current="true"]')).toHaveText(personal);
        await page.getByRole('button', { name: copy.board.add }).click();
        await page.locator('.board-picker').getByRole('button', { name: copy.tile.cash }).click();
        await page.getByRole('button', { name: copy.board.done }).click();
        await expect(page.getByRole('tab', { name: personal })).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('.board-grid [data-tile="cash"]')).toBeVisible();
        await page.getByRole('tab', { name: copy.title, exact: true }).click();
        await expect(page.getByRole('tab', { name: copy.title, exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('.o-accueil__grid [data-tile]')).toHaveCount(9);
        await expect(page.locator('.design-said')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        await page.locator('.o-accueil').evaluate(el => { el.scrollTop = 0; });
        await page.mouse.move(1, 1);
        await expect(page).toHaveScreenshot(`accueil-${lang}-${width}.png`);
      });
    }
  }
});
