import type { Page } from '@playwright/test';
import { accountingDashboard, dashboardsList, dashboardsSelect, voiceChatStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { accueilServer, dashboardFor, OWNER } from '../src/apps/accueil/fixtures';
import type { Boards } from '../src/apps/accueil/layout';
import { mockApi } from './mock-api';
import { test, expect } from './settled';

async function open(page: Page, overdue: boolean, rtl: boolean) {
  const figures = dashboardFor(OWNER);
  if (!overdue) figures.sales!.overdue = {count:0, centimes:0};
  const dashboards: Boards['dashboards'] = Array.from({length: 6}, (_, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`,
    name: i === 0 ? 'Accueil' : (rtl ? 'متابعةطلباتالمشروع' : 'PrévisionsTrésorerie').repeat(2).slice(0,38)+i,
    icon:null, position:i, version:1, defaultPresentation:i===0,
    layout:i===5 ? [] : [{tile:'owed',size:'s'},{tile:'cash',size:'m'},{tile:'tenders',size:'w'}],
  }));
  const state: Boards = {dashboards,activeId:dashboards[0]!.id};
  const overrides = [
    fixture(voiceChatStatus,{available:true,on:true,isOwner:true,monthSecondsLeft:1200,daySecondsLeft:300,busy:false,budgetBlocked:false}),
    fixture(accountingDashboard,figures), fixture(dashboardsList,() => state),
    fixture(dashboardsSelect,input => { state.activeId=input.id; return state; }),
  ];
  await mockApi(page,{permissions:OWNER,first:[...overrides,...accueilServer(OWNER).filter(e=>!overrides.some(o=>o.op===e.op))]});
  await page.goto('/a/accueil/accueil'+(rtl?'?lang=ar':''));
  await expect(page.locator('.design-metrics')).toBeVisible();
}

async function bounds(page:Page,selector:string) {
  const box=await page.locator(selector).boundingBox();
  expect(box,selector).toBeTruthy();
  return box!;
}
async function contained(page:Page,outer:string,inner:string) {
  const [a,b]=await Promise.all([bounds(page,outer),bounds(page,inner)]);
  expect(b.x,inner).toBeGreaterThanOrEqual(a.x-1);
  expect(b.x+b.width,inner).toBeLessThanOrEqual(a.x+a.width+1);
}
async function above(page:Page,first:string,next:string) {
  const [a,b]=await Promise.all([bounds(page,first),bounds(page,next)]);
  expect(a.y+a.height,first).toBeLessThanOrEqual(b.y+1);
}

for (const width of [390,767,768,1024,1280]) {
  test(`board columns, keyboard switching and editor at ${width}px`,async({page,isMobile})=>{
    test.skip(isMobile !== (width===390),'Run each viewport once');
    const rtl = [390,768,1280].includes(width);
    const overdue = width!==767 && width!==1024;
    await page.setViewportSize({width,height:850});
    await open(page,overdue,rtl);
    await expect(page.locator('.design-strip')).toHaveCount(overdue?1:0);
    await expect(page.locator('.design-heading')).toHaveText(rtl?'الرئيسية':'Accueil');
    const main=width>=768?'.design-work-main':'.design-workspace';
    const mainWidth = (await bounds(page,main)).width;
    const columns = width < 768 ? (width <= 544 ? 1 : 2) : (mainWidth < 464 ? 1 : mainWidth < 672 ? 2 : 4);
    if(width>=768) {
      const [left,side]=await Promise.all([bounds(page,main),bounds(page,'.design-work-side')]);
      expect(Math.abs(left.y-side.y)).toBeLessThan(2);
      expect(rtl ? side.x+side.width<=left.x+1 : left.x+left.width<=side.x+1).toBe(true);
      await contained(page,'.design-work-side','.design-profile');
      await above(page,'.design-profile','.design-said');
      if(overdue) {
        const strip=await bounds(page,'.design-strip'), profile=await bounds(page,'.design-profile');
        expect(strip.height).toBeLessThan(profile.height);
        const gap = await page.locator(main).evaluate(el => parseFloat(getComputedStyle(el).rowGap));
        const metrics = await bounds(page, '.design-metrics');
        expect(metrics.y - strip.y - strip.height).toBeCloseTo(gap, 0);
      }
    } else {
      if(overdue) await above(page,'.design-strip','.design-said');
      await above(page,'.design-said','.board-tools');
    }
    await above(page,'.board-tools','.design-metrics');
    await contained(page,main,'.board-tools');
    const tabs=page.getByRole('tab');
    await tabs.first().focus();
    await tabs.first().press(rtl?'ArrowLeft':'ArrowRight');
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true');
    await expect(tabs.nth(1)).toBeFocused();
    await contained(page,main,'.board-grid');
    const tracks = (selector:string) => page.locator(selector).evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
    expect(await tracks('.board-grid')).toBe(columns);
    await tabs.nth(1).press('End');
    await expect(tabs.last()).toHaveAttribute('aria-selected','true');
    await expect(tabs.last()).toBeFocused();
    const emptyBoard = '.board-panel > .o-state--empty';
    await expect(page.locator(emptyBoard)).toBeVisible();
    await contained(page,main,emptyBoard);
    const strip = await bounds(page,'.board-tabs'), active=await tabs.last().boundingBox();
    expect(active!.x+active!.width).toBeGreaterThan(strip.x);
    expect(active!.x).toBeLessThan(strip.x+strip.width);
    expect(await page.locator('.board-tabs').evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
    await tabs.last().press('Home');
    await expect(tabs.first()).toHaveAttribute('aria-selected','true');
    const edit=page.locator('.board-tools > button');
    await edit.click();
    await expect(page.locator('.board-edit-grid')).toBeVisible();
    await contained(page,main,'.board-editor');
    await contained(page,main,'.board-edit-grid');
    expect(await tracks('.board-edit-grid')).toBe(columns);
    if (width>=768) {
      const offset = await page.locator('.design-profile').evaluate(el => el.getBoundingClientRect().top - el.closest('.design-workspace')!.getBoundingClientRect().top);
      expect(Math.abs(offset)).toBeLessThan(2);
    }
    expect(await page.locator('.design-workspace').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await page.locator('.board-editor header button').click();
    await expect(edit).toBeFocused();
  });
}
