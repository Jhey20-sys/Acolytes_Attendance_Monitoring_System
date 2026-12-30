/* Serverless (Vercel) mode: two separate copies of the app share one fake Supabase table.
 * Checks that nothing is lost when both save at the same time. The real database is never touched. */
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const ENTRY = path.join(__dirname, '..', 'api', 'index.js');
let row = null, down = false, conflicts = 0, fakeDb, copies = [];

const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));

function fakeSupabase(req, res) {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => setTimeout(() => {
    const q = new URL(req.url, 'http://x').searchParams;
    const send = (status, v) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (down) return send(500, { message: 'down' });
    if (req.method === 'GET') return send(200, row ? [row] : []);
    const b = JSON.parse(body);
    if (req.method === 'POST') { if (!row) row = b; return send(201, null); }
    if (!row || q.get('updated_at') !== `eq.${row.updated_at}`) { conflicts++; return send(200, []); }
    row = { ...row, ...b };
    send(200, [{ id: row.id }]);
  }, 15));
}

function startCopy(dbUrl) {
  const code = `const h=require(${JSON.stringify(ENTRY)});const s=require('http').createServer(h).listen(0,'127.0.0.1',()=>console.log('PORT='+s.address().port));`;
  const proc = spawn(process.execPath, ['-e', code], {
    env: { ...process.env, SUPABASE_URL: dbUrl, SUPABASE_SERVICE_ROLE_KEY: 'fake', SUPABASE_ROW_ID: 'test' },
  });
  return new Promise((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', d => { out += d; const m = /PORT=(\d+)/.exec(out); if (m) resolve({ proc, base: `http://127.0.0.1:${m[1]}` }); });
    proc.stderr.on('data', d => { out += d; });
    proc.once('exit', () => reject(new Error(`Copy stopped:\n${out}`)));
  });
}

let cookie = '';
async function call(copy, method, url, body) {
  const res = await fetch(copies[copy].base + url, {
    method, redirect: 'manual', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.getSetCookie();
  if (set.length) cookie = set[set.length - 1].split(';')[0];
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: res.status, json, headers: res.headers, cookies: set.length };
}

before(async () => {
  fakeDb = http.createServer(fakeSupabase);
  const url = `http://127.0.0.1:${await listen(fakeDb)}`;
  copies = await Promise.all([startCopy(url), startCopy(url)]);
});
after(() => { copies.forEach(c => c.proc.kill()); fakeDb.closeAllConnections(); fakeDb.close(); });

describe('Serverless mode (Vercel)', () => {
  it('creates the data once, in the Manila time zone', async () => {
    const [a, b] = await Promise.all([call(0, 'GET', '/api/auth/status'), call(1, 'GET', '/api/auth/status')]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal(row.data.settings.timezone, 'Asia/Manila');
    assert.equal(row.data.admins.length, 1);
  });
  it('saves a login before replying, so the other copy accepts it', async () => {
    const r = await call(0, 'POST', '/api/auth/login', { username: 'altarservers', password: 'altarservers123' });
    assert.equal(r.status, 200);
    assert.equal((await call(1, 'GET', '/api/state')).status, 200);
  });
  it('keeps every change when both copies save at the same time', async () => {
    const n = 6;
    const rs = await Promise.all(Array.from({ length: n }, (_, i) =>
      call(i % 2, 'POST', '/api/meetings', { date: `2026-02-0${i + 1}`, title: `Meeting ${i}` })));
    assert.deepEqual(rs.map(r => r.status), Array(n).fill(200));
    assert.equal(new Set(row.data.meetings.map(m => m.title)).size, n);
    assert.equal(row.data.meetings.length, n);
    assert.ok(conflicts > 0, 'the test should have caused at least one conflict');
  });
  it('sends one login cookie even when the login had to be retried', async () => {
    const before = cookie;
    const rs = await Promise.all([0, 1].map(c => call(c, 'POST', '/api/auth/login', { username: 'altarservers', password: 'altarservers123' })));
    assert.deepEqual(rs.map(r => r.cookies), [1, 1]);
    cookie = before;
  });
  it('rejects a save based on old data', async () => {
    const s = (await call(0, 'GET', '/api/state')).json;
    const body = { version: s.version, servers: [], settings: s.settings, schedules: {} };
    const rs = await Promise.all([call(0, 'PUT', '/api/state', body), call(1, 'PUT', '/api/state', body)]);
    assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
  });
  it('reports an error and saves nothing when the database is down', async () => {
    const old = JSON.stringify(row);
    down = true;
    const r = await call(0, 'POST', '/api/meetings', { date: '2026-03-01', title: 'Lost?' });
    down = false;
    assert.equal(r.status, 503);
    assert.equal(JSON.stringify(row), old);
    assert.equal((await call(0, 'GET', '/api/state')).status, 200);
  });
  it('handles QR card links and the scanner library', async () => {
    const r = await call(0, 'GET', '/s/ABCD2345');
    assert.equal(r.headers.get('location'), '/app?code=ABCD2345');
    assert.equal((await call(0, 'GET', '/vendor/jsQR.js')).status, 200);
  });
});
