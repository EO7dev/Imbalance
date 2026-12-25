import {test,expect} from '@playwright/test';
import type {Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';

const appOrigin='http://127.0.0.1:5173';
const fixtureOrigin='https://127.0.0.1:3443';
const callbackPath='/auth/callback';

async function startLogin(page:Page){
 await page.getByRole('button',{name:'Sign in securely'}).click();
 await expect(page.getByRole('heading',{name:'Test identity provider'})).toBeVisible();
 const target=new URL(page.url());
 expect(target.origin).toBe(fixtureOrigin);
 expect(target.pathname).toBe('/authorize');
 expect(target.searchParams.get('redirect_uri')).toBe(appOrigin+callbackPath);
 expect(target.searchParams.get('response_type')).toBe('code');
 expect(target.searchParams.get('code_challenge_method')).toBe('S256');
 expect(target.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
 expect(target.searchParams.get('state')).toBeTruthy();
}

async function finishLogin(page:Page){
 await page.getByRole('button',{name:'Sign in as creator'}).click();
 await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toBeVisible();
}

async function deniedCallback(page:Page){
 await expect(page.getByRole('alert')).toContainText('Sign-in failed');
 await expect(page.getByRole('heading',{name:'Organizations',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Sign in securely'})).toBeVisible();
 // The real application's failure path strips callback parameters.
 await expect.poll(()=>new URL(page.url()).search).toBe('');
}

test('callback without a pending state cannot authenticate',async({page})=>{
 let protectedRequests=0;
 page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/v1/'))protectedRequests++;});
 await page.goto('/auth/callback?code=unissued-code&state=unrecognized-state');
 await deniedCallback(page);
 expect(protectedRequests).toBe(0);
});

test('a real authorization code with substituted OAuth state cannot authenticate',async({page})=>{
 let protectedRequests=0,tampered=0;
 page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/v1/'))protectedRequests++;});
 await page.goto('/');
 await startLogin(page);
 // Browser routing sees the original navigation, not necessarily redirected
 // requests. Execute the real provider POST without following its redirect,
 // then change only the state in its genuine returned callback Location.
 const originalState=new URL(page.url()).searchParams.get('state');
 if(!originalState)throw new Error('Missing pending authorization state');
 await page.route(url=>url.origin===fixtureOrigin&&url.pathname==='/authorize',async route=>{
  if(route.request().method()!=='POST'){await route.continue();return;}
  const response=await route.fetch({maxRedirects:0});
  expect(response.status()).toBe(303);
  const location=response.headers()['location'];
  if(!location)throw new Error('Missing real authorization callback');
  const target=new URL(location);
  expect(target.origin).toBe(appOrigin);
  expect(target.pathname).toBe(callbackPath);
  expect(target.searchParams.has('code')).toBe(true);
  expect(target.searchParams.get('state')).toBe(originalState);
  target.searchParams.set('state','substituted-state');
  tampered++;
  await route.fulfill({response,headers:{...response.headers(),location:target.toString()}});
 });
 await page.getByRole('button',{name:'Sign in as creator'}).click();
 await deniedCallback(page);
 expect(tampered).toBe(1);
 expect(protectedRequests).toBe(0);
});

test('a previously consumed OAuth callback cannot recreate a session',async({page})=>{
 await page.goto('/');
 await startLogin(page);
 const callback=page.waitForRequest(request=>{
  const url=new URL(request.url());
  return url.origin===appOrigin&&url.pathname===callbackPath&&url.searchParams.has('code')&&url.searchParams.has('state');
 });
 await finishLogin(page);
 const original=(await callback).url();
 // Full navigation clears the app's in-memory credentials; replaying the
 // same code and consumed state must not restore that authorized session.
 await page.goto(original);
 await deniedCallback(page);
});

test('browser session expiry and reload hide private data; reauthentication reads the same durable organization',async({page})=>{
 // Virtualize only browser time; the signed token, issuer, API, database and
 // organization creation are real. Backend signed-token expiry is tested
 // separately by backend/tests/auth.test.ts using real cryptographic checks.
 await page.clock.install({time:new Date()});
 await page.goto('/');
 await startLogin(page);
 await finishLogin(page);
 const name='Auth persistence '+randomUUID().slice(0,8);
 await page.getByLabel('Organization name').fill(name);
 await page.getByRole('button',{name:'Create',exact:true}).click();
 const organization=page.getByRole('link',{name:`${name} owner`});
 await expect(organization).toBeVisible();
 const id=await organization.getAttribute('href');
 expect(id).toMatch(/^\/org\/[a-f0-9-]{36}$/i);
 if(!id)throw new Error('Missing organization route');
 // Five-minute signed fixture access tokens must not survive the UI's
 // actual expiry timer. Read only a boolean, never credential contents.
 expect(await page.evaluate(()=>{
  const containsCredential=(storage:Storage)=>Object.keys(storage).some(key=>/"(?:access_token|id_token|refresh_token)"\s*:/.test(storage.getItem(key)??''));
  return containsCredential(localStorage)||containsCredential(sessionStorage);
 })).toBe(false);
 await page.clock.fastForward(310000);
 await expect(page.getByRole('button',{name:'Sign in securely'})).toBeVisible();
 await expect(organization).toHaveCount(0);
 // The browser clock is now ahead of the fixture. Reset the virtual wall
 // clock, then reauthenticate against the real issuer using the same page.
 await page.clock.setSystemTime(new Date());
 await startLogin(page);
 await finishLogin(page);
 await expect(organization).toHaveAttribute('href',id);
 await page.reload();
 await expect(page.getByRole('button',{name:'Sign in securely'})).toBeVisible();
 await expect(organization).toHaveCount(0);
 await startLogin(page);
 await finishLogin(page);
 await expect(organization).toHaveAttribute('href',id);
});
