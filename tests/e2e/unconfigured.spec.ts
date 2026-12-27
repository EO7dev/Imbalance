import {test,expect} from '@playwright/test';
test('unconfigured identity refuses access without fake sessions',async({page})=>{await page.goto('/');await expect(page.getByRole('alert')).toContainText('Identity provider is not configured');await expect(page.getByRole('button',{name:'Sign in securely'})).toHaveCount(0);await page.goto('/studio');await expect(page.getByRole('alert')).toContainText('Identity provider is not configured');await expect(page.getByRole('heading',{name:'Studio'})).toHaveCount(0);});

test('UI01 sign-in refuses access visibly with a local font, clear scale and reduced motion',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 const fontRequests:string[]=[];
 page.on('request',r=>{if(r.resourceType()==='font')fontRequests.push(r.url());});
 await page.goto('/');
 await expect(page.getByRole('alert')).toContainText('Identity provider is not configured');
 const state=await page.evaluate(async()=>{
  await document.fonts.ready;
  const h=document.querySelector('h1');if(!h)throw new Error('Missing sign-in heading');
  const alert=document.querySelector('[role=alert]');if(!alert)throw new Error('Missing sign-in denial');
  return {family:getComputedStyle(h).fontFamily,loaded:[...document.fonts].some(f=>f.family.includes('Atkinson Hyperlegible Next')&&f.status==='loaded'),heading:parseFloat(getComputedStyle(h).fontSize),alert:parseFloat(getComputedStyle(alert).fontSize),scheme:getComputedStyle(document.documentElement).colorScheme,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,motion:getComputedStyle(alert).animationName};
 });
 expect(state.family).toContain('Atkinson Hyperlegible Next');expect(state.loaded).toBe(true);
 expect(state.heading/state.alert).toBeGreaterThanOrEqual(2.5);expect(state.scheme).toBe('light');expect(state.overflow).toBe(0);expect(state.motion).toBe('none');
 expect(fontRequests).toHaveLength(1);expect(new URL(fontRequests[0]!).origin).toBe(new URL(page.url()).origin);
});

test('UI01 font failure preserves a legible denial and no phantom authentication',async({page})=>{
 let blockedFont=0;await page.route('**/atkinson-hyperlegible-next.ttf*',route=>{blockedFont++;return route.abort();});
 await page.goto('/');await expect(page.getByRole('alert')).toContainText('Identity provider is not configured');
 await page.evaluate(()=>document.fonts.ready);expect(blockedFont).toBe(1);
 expect(await page.evaluate(()=>[...document.fonts].some(font=>font.family.includes('Atkinson Hyperlegible Next')&&font.status==='error'))).toBe(true);
 await expect(page.getByRole('button',{name:'Sign in securely'})).toHaveCount(0);
 await page.evaluate(()=>document.documentElement.style.fontSize='200%');
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0);
});
