// Test-only OIDC issuer. No real accounts, no production bypass, no imported
// application code. The real browser and production API must verify its tokens.
import { createServer } from 'node:https';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { URL, URLSearchParams } from 'node:url';

export const browserOrigin = 'http://127.0.0.1:5173';
export const clientId = 'imbalance-browser-fixture';
export const audience = 'imbalance-browser-fixture-api';
const callback = `${browserOrigin}/auth/callback`;
const accounts = ['creator', 'friend', 'collaborator'];
const opaque = () => randomBytes(32).toString('base64url');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const now = () => Math.floor(Date.now()/1000);

export function createFixtureIssuer({ key, cert, port = 3443 }) {
  if (process.env.IMBALANCE_E2E_TEST !== '1') throw new Error('Test-only issuer disabled');
  const issuer = `https://127.0.0.1:${port}`;
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = opaque();
  const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const requests = new Map();
  const codes = new Map();
  function jwt(type, claims) {
    const text = `${encode({ alg: 'RS256', typ: type, kid })}.${encode(claims)}`;
    return `${text}.${sign('RSA-SHA256', Buffer.from(text), pair.privateKey).toString('base64url')}`;
  }
  const expire = map => { for (const [id, value] of map) if (value.expires <= now()) map.delete(id); };
  const store = (map, value) => { expire(map); if (map.size >= 256) throw new Error('Fixture capacity'); const id = opaque(); map.set(id, { ...value, expires: now()+120 }); return id; };
  const take = (map, id) => { expire(map); const value = map.get(id); map.delete(id); return value; };
  function json(res, status, body) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
  async function form(req) {
    if (!(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) throw new Error('Invalid content type');
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > 16384) throw new Error('Too large'); chunks.push(chunk); }
    return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  }
  const server = createServer({ key, cert, requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers.origin === browserOrigin) {
      res.setHeader('Access-Control-Allow-Origin', browserOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    }
    try {
      const url = new URL(req.url || '/', issuer);
      if (req.method === 'OPTIONS' && req.headers.origin === browserOrigin) { res.writeHead(204); return res.end(); }
      if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') return json(res, 200, {
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code'], subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'], token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'], scopes_supported: ['openid', 'profile']
      });
      if (req.method === 'GET' && url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
      if (req.method === 'GET' && url.pathname === '/authorize') {
        const p = url.searchParams;
        if (p.get('client_id') !== clientId || p.get('redirect_uri') !== callback || p.get('response_type') !== 'code' || p.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge') || '') || !p.get('state') || !(p.get('scope') || '').split(' ').includes('openid')) return json(res, 400, { error: 'invalid_request' });
        const id = store(requests, { state: p.get('state'), nonce: p.get('nonce'), challenge: p.get('code_challenge') });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'none'; form-action 'self' ${callback}; frame-ancestors 'none'` });
        return res.end(`<!doctype html><html lang="en"><title>Test identity provider</title><h1>Test identity provider</h1><form method="post" action="/authorize"><input type="hidden" name="request_id" value="${id}">${accounts.map(account => `<button name="account" value="${account}">Sign in as ${account}</button>`).join('')}</form></html>`);
      }
      if (req.method === 'POST' && url.pathname === '/authorize') {
        const p = await form(req); const account = p.get('account'); const request = take(requests, p.get('request_id'));
        if (!request || !accounts.includes(account)) return json(res, 400, { error: 'invalid_request' });
        const code = store(codes, { ...request, account });
        const target = new URL(callback); target.searchParams.set('code', code); target.searchParams.set('state', request.state);
        res.writeHead(303, { Location: target.toString() }); return res.end();
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        const p = await form(req); const code = take(codes, p.get('code')); const verifier = p.get('code_verifier') || '';
        if (p.get('grant_type') !== 'authorization_code' || p.get('client_id') !== clientId || p.get('redirect_uri') !== callback || !code || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || digest(verifier) !== code.challenge) return json(res, 400, { error: 'invalid_grant' });
        const iat = now(), exp = iat + 300; const sub = `fixture-${code.account}`;
        const accessToken = jwt('at+jwt', { iss: issuer, sub, aud: audience, iat, exp, scope: 'openid profile' });
        const idToken = jwt('JWT', { iss: issuer, sub, aud: clientId, iat, exp, name: `Fixture ${code.account}`, ...(code.nonce ? { nonce: code.nonce } : {}), at_hash: createHash('sha256').update(accessToken).digest().subarray(0,16).toString('base64url') });
        return json(res, 200, { access_token: accessToken, id_token: idToken, token_type: 'Bearer', expires_in: 300, scope: 'openid profile' });
      }
      return json(res, 404, { error: 'not_found' });
    } catch { if (!res.headersSent) json(res, 400, { error: 'invalid_request' }); else res.end(); }
  });
  return { server, issuer, async start() { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); }); }, async close() { await new Promise((resolve,reject) => server.close(error => error ? reject(error) : resolve())); } };
}
