import {test,expect} from '@playwright/test';

test('registered workspace shell fails closed on offline reload without storing private data',async({page,context})=>{
 await page.goto('/');
 // Installation asset and actual browser registration, not a mocked PWA.
 const manifest=await page.request.get('/manifest.webmanifest');
 expect(manifest.ok()).toBe(true);
 expect(await manifest.json()).toMatchObject({id:'/',start_url:'/',scope:'/',display:'standalone'});
 await expect.poll(()=>page.evaluate(async()=>Boolean((await navigator.serviceWorker.getRegistration('/'))?.active))).toBe(true);
 await page.reload();
 await expect.poll(()=>page.evaluate(()=>navigator.serviceWorker.controller?.scriptURL??'')).toMatch(/\/service-worker\.js$/);
 expect(await page.evaluate(()=>caches.keys())).toEqual([]);

 const privateRoute='/org/00000000-0000-4000-8000-000000000001/employee/00000000-0000-4000-8000-000000000002';
 await context.setOffline(true);
 try{
  // Existing open tab cannot get a fake successful API response while offline.
  expect(await page.evaluate(async()=>{
   try{await fetch('/api/v1/me',{cache:'no-store',credentials:'omit'});return false}
   catch{return true}
  })).toBe(true);
  const result=await page.goto(privateRoute);
  expect(result?.status()).toBe(503);
  expect(result?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('heading',{name:"You're offline."})).toBeVisible();
  await expect(page.getByText('A request is not confirmed until the server acknowledges it.',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Sign out'})).toHaveCount(0);
  const body=await page.locator('body').innerText();
  expect(body).not.toContain('00000000-0000-4000-8000-000000000001');
  expect(body).not.toContain('00000000-0000-4000-8000-000000000002');
  expect(await page.evaluate(()=>caches.keys())).toEqual([]);
  const orgResult=await page.goto('/org/00000000-0000-4000-8000-000000000001/organisation');
  expect(orgResult?.status()).toBe(503);
  expect(orgResult?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('heading',{name:"You're offline."})).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('00000000-0000-4000-8000-000000000001');
  expect(await page.evaluate(()=>caches.keys())).toEqual([]);
  const manageResult=await page.goto('/org/00000000-0000-4000-8000-000000000001/manage');
  expect(manageResult?.status()).toBe(503);
  expect(manageResult?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('heading',{name:"You're offline."})).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('00000000-0000-4000-8000-000000000001');
  expect(await page.evaluate(()=>caches.keys())).toEqual([]);
  const secretaryResult=await page.goto('/org/00000000-0000-4000-8000-000000000001/secretary');
  expect(secretaryResult?.status()).toBe(503);
  expect(secretaryResult?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('heading',{name:"You're offline."})).toBeVisible();
  expect(await page.evaluate(()=>caches.keys())).toEqual([]);
 }finally{
  await context.setOffline(false);
 }
 await page.goto('/');
 await expect(page.getByRole('heading',{name:'Hire intelligence.'})).toBeVisible();
});
