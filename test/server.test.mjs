// 서버 API 테스트 — 임시 폴더의 빈 DB로 서버를 따로 띄움 (진짜 data/ 는 안 건드림)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { todayStr } from '../public/shared.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 5300 + Math.floor(Math.random() * 600);
const B = `http://127.0.0.1:${PORT}`;
const DATE = todayStr();
let dir, proc;

const call = async (method, url, body, headers = {}) => {
  const r = await fetch(B + url, {
    method, headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
};
const ok = async (...a) => {
  const r = await call(...a);
  assert.equal(r.status, 200, `${a[0]} ${a[1]} → ${r.status} ${r.text}`);
  return r.json;
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dailyhindi-test-'));
  proc = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: String(PORT), DAILYHINDI_DATA: dir }, stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    // 처음 켠 서버는 언어부터 골라야 함 (어느 언어도 기본이 아님) → 테스트는 힌디어로
    try { if ((await fetch(B + '/api/ping')).ok) { await fetch(B + '/api/lang', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: 'hi' }) }); return; } } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('test server did not start');
});
after(() => {
  proc?.kill();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

let sid;
test('문장 넣기 · 미래 날짜 막기', async () => {
  const d = await ok('POST', `/api/day/${DATE}/import`, { text: '한국어\tमुझे चाय बहुत पसंद है।' });
  sid = d.sentences[0].id;
  assert.equal(d.sentences[0].hi, 'मुझे चाय बहुत पसंद है।');
  const far = new Date(); far.setDate(far.getDate() + 3);
  assert.equal((await call('POST', `/api/day/${todayStr(far)}/import`, { text: 'a\tनमस्ते' })).status, 400);
});

test('단어 표시 · 다른 창에서 바뀐 단어는 덮어쓰지 않음', async () => {
  const empty = [null, '', '', []];
  const r = await ok('PUT', `/api/sentences/${sid}/words/1`, { gender: 'f', gloss: '차', tags: ['명사'], before: empty });
  assert.equal(r.words[0].gloss, '차');
  assert.equal((await call('PUT', `/api/sentences/${sid}/words/1`, { gloss: '덮어쓰기', before: empty })).status, 409);
  await ok('PUT', `/api/sentences/${sid}/words/1`, { gender: 'f', gloss: '차!', tags: ['명사'], before: ['f', '차', '', ['명사']] });
});

test('구 · 구 태그 · 구로 가는 점선 화살표', async () => {
  const { id } = await ok('POST', `/api/sentences/${sid}/phrases`, { a: 2, b: 4 });
  const p = await ok('PATCH', `/api/phrases/${id}`, { gloss: '매우 좋아하다', tags: '숙어, 동사구' });
  assert.equal(p.phrases[0].tags, '숙어,동사구');
  const l = await ok('POST', `/api/sentences/${sid}/links`, { a: [0], b: [2, 3, 4], bPh: true });
  const r = await ok('PATCH', `/api/links/${l.id}`, { style: 'dash', label: '주어' });
  assert.deepEqual(r.links[0], { id: l.id, a: [0], b: [2, 3, 4], dir: 'fwd', label: '주어', aPh: false, bPh: true, style: 'dash' });
  // 양 끝이 겹치면 안 됨
  assert.equal((await call('POST', `/api/sentences/${sid}/links`, { a: [2], b: [2, 3] })).status, 400);
});

test('문장을 고치면 표시가 같은 단어를 따라감', async () => {
  const r = await ok('PATCH', `/api/sentences/${sid}`, { hi: 'अब मुझे चाय बहुत पसंद है।' });
  assert.equal(r.words.find((w) => w.gloss === '차!').idx, 2);
  assert.deepEqual([r.phrases[0].a, r.phrases[0].b], [3, 5]);
  assert.deepEqual([r.links[0].a, r.links[0].b], [[1], [3, 4, 5]]);
});

test('표시 코드 적용 · 되돌리기', async () => {
  const d = await ok('GET', `/api/day/${DATE}`);
  const source = d.sentences.map((s) => [s.id, s.hi]);
  const code = 'sentence 1\nword अब gloss="지금"\nclause "चाय बहुत"\nlink अब -> "चाय बहुत पसंद" to=phrase';
  const r = await ok('POST', `/api/day/${DATE}/code`, { code, source });
  const s = r.sentences[0];
  assert.deepEqual(s.words.map((w) => w.gloss), ['지금']); // 코드에 없는 표시는 지워짐
  assert.equal(s.marks[0].kind, 'clause');
  assert.equal(s.links[0].bPh, true);
  const u = await ok('POST', `/api/day/${DATE}/code/undo`, { token: r.undoToken });
  assert.equal(u.sentences[0].words.find((w) => w.idx === 2).gloss, '차!');
});

test('단어장: 뜻 단 것만, vocab=no는 빼기, 구는 vocab=yes만', async () => {
  const d = await ok('GET', `/api/day/${DATE}`);
  const code = 'sentence 1\nword अब gloss="지금"\nword मुझे g=f tag="여격"\nword चाय gloss="차" vocab=no\nphrase "बहुत पसंद" tag="부사구"\nphrase "पसंद है" gloss="좋아하다" vocab=yes\nphrase "अब मुझे" gloss="이제 나에게"';
  const r = await ok('POST', `/api/day/${DATE}/code`, { code, source: d.sentences.map((s) => [s.id, s.hi]) });
  const v = await ok('GET', '/api/vocab');
  assert.deepEqual(v.items.map((i) => i.key).sort(), ['अब', 'पसंद है']);
  // 구 팝업의 단어장 토글 (PATCH vocab)
  const ph = r.sentences[0].phrases.find((p) => p.gloss === '이제 나에게');
  assert.equal(ph.vocab, false);
  assert.equal((await ok('PATCH', `/api/phrases/${ph.id}`, { vocab: true })).phrases.find((p) => p.id === ph.id).vocab, true);
  assert.ok((await ok('GET', '/api/vocab')).items.some((i) => i.key === 'अब मुझे'));
  await ok('PATCH', `/api/phrases/${ph.id}`, { vocab: false });
  assert.equal((await ok('GET', '/api/days')).stats.words, 1);
});

test('원형: 저장 · 단어장은 원형으로 묶음 · 표시 코드', async () => {
  const d = await ok('GET', `/api/day/${DATE}`);
  const w = d.sentences[0].words.find((x) => x.idx === 1) || {};
  const before = [w.gender || null, w.gloss || '', w.note || '', (w.tags || '').split(',').filter(Boolean), w.lemma || ''];
  await ok('PUT', `/api/sentences/${sid}/words/1`, { gender: w.gender, gloss: '나를', note: w.note, tags: before[3], lemma: 'मैं', before });
  // 원형을 안 보던 예전 화면(before 4칸)이어도 원형이 비어 있으면 통과, 원형이 다르면 막음
  assert.equal((await call('PUT', `/api/sentences/${sid}/words/1`, { gloss: 'x', before: [w.gender || null, '나를', w.note || '', before[3], ''] })).status, 409);
  const v = await ok('GET', '/api/vocab');
  const it = v.items.find((i) => i.key === 'मैं');
  assert.ok(it && it.forms.includes('मुझे'));
  const code = await ok('GET', `/api/day/${DATE}`);
  assert.equal(code.sentences[0].words.find((x) => x.idx === 1).lemma, 'मैं');
});

test('검색: 메모 칩 속 번호는 안 걸림', async () => {
  await ok('PATCH', `/api/sentences/${sid}`, { note: `칩 [[चाय|${sid}:2]] 설명` });
  assert.equal((await ok('GET', `/api/search?q=${encodeURIComponent(`${sid}:2`)}`)).items.length, 0);
  assert.equal((await ok('GET', `/api/search?q=${encodeURIComponent('설명')}`)).items.length, 1);
});

test('보안: 다른 사이트 요청 · 잘못된 Host · 이상한 요청', async () => {
  assert.equal((await call('GET', '/api/backup', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call('POST', `/api/sentences/${sid}/move`, { dir: 1 }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('PATCH', '/api/phrases/1', 'null')).status, 400);
  // 너무 큰 요청: 서버가 413을 보내고 연결을 끊음. 보내는 도중에 끊기면 연결 오류로 보일 수도 있음 (둘 다 거절된 것)
  const big = await call('POST', `/api/day/${DATE}/import`, { text: 'x'.repeat(3 * 1024 * 1024) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  assert.equal((await ok('GET', '/api/ping')).ok, true); // 큰 요청 뒤에도 정상
  assert.equal((await call('GET', '/../server.mjs')).status, 404);
});


test('단어장: 같은 단어 뜻은 뜻별로 묶음 (~·띄어쓰기 차이는 같은 뜻) · 그 날 단어의 기존 뜻', async () => {
  const D2 = '2024-03-01';
  const d = await ok('POST', `/api/day/${D2}/import`, { text: '나도\tमैं भी\n너도\tतुम भी\n그조차\tवह भी\n우리조차\tहम भी' });
  const ids = d.sentences.map((s) => s.id);
  await ok('PUT', `/api/sentences/${ids[0]}/words/1`, { gloss: '~도', note: '첨가' });
  await ok('PUT', `/api/sentences/${ids[1]}/words/1`, { gloss: '도' });
  await ok('PUT', `/api/sentences/${ids[2]}/words/1`, { gloss: '~조차', note: '강조' });
  await ok('PUT', `/api/sentences/${ids[3]}/words/1`, { gloss: '~도 ' });
  const it = (await ok('GET', '/api/vocab')).items.find((i) => i.key === 'भी');
  assert.deepEqual(it.senses.map((s) => [s.gloss, s.n, s.notes]), [['~도', 3, ['첨가']], ['~조차', 1, ['강조']]]);
  assert.deepEqual(it.glosses, ['~도', '~조차']);
  assert.deepEqual(it.senses[1].occ.map((k) => it.occ[k].sid), [ids[2]]);
  assert.equal(it.occ[0].gloss, undefined); // 예문에는 뜻을 다시 안 실음
  const known = (await ok('GET', `/api/day/${D2}`)).known;
  assert.deepEqual(known['भी'], ['~도', '~조차']);
});

test('화면 보안 규칙(CSP): 스크립트는 앱 파일만, 연결은 이 서버만 · 로그인 돌아옴 화면은 그 화면 스크립트만', async () => {
  const r = await fetch(B + '/');
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
  const cb = await fetch(B + '/auth/callback?state=nope&code=x');
  const nonce = /script-src 'nonce-([0-9a-f]+)'/.exec(cb.headers.get('content-security-policy'))?.[1];
  assert.ok(nonce);
  assert.match(await cb.text(), new RegExp(`<script nonce="${nonce}">`));
  // 앱 HTML에 인라인 스크립트가 없어야 CSP 아래에서 돔
  for (const f of ['index.html', 'print.html']) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'public', f), 'utf8'), /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.equal((await call('POST', '/api/csp-report', { 'csp-report': { 'violated-directive': 'script-src', 'blocked-uri': 'inline' } })).status, 200);
});

test('글이 아닌 값은 거부 — 붙여넣기 null · 발음 객체', async () => {
  const before = (await ok('GET', `/api/day/${DATE}`)).sentences.length;
  const r = await call('POST', `/api/day/${DATE}/import`, { text: null });
  assert.equal(r.status, 400);
  assert.equal((await call('POST', `/api/day/${DATE}/import`, { text: 123 })).status, 400);
  assert.equal((await ok('GET', `/api/day/${DATE}`)).sentences.length, before);
  assert.equal((await call('PUT', '/api/pron', { surface: ['a'], rom: {} })).status, 400);
});

test('형태소 나누기(parts): 저장 API · 날짜 응답 · 표시 코드 · 긴 값 자르기', async () => {
  const PD = todayStr(new Date(Date.now() - 40 * 864e5));
  const d = await ok('POST', `/api/day/${PD}/import`, { text: '나는 간다\tमैं जाता हूँ।' });
  const id = d.sentences[0].id, source = d.sentences.map((s) => [s.id, s.hi]);
  const r = await ok('PUT', `/api/sentences/${id}/words/1`, { parts: ' जा = 가다 | | ता=습관 | ', before: [null, '', '', []] });
  assert.equal(r.words[0].parts, 'जा=가다|ता=습관'); // 조각 앞뒤 공백·빈 조각 뺌
  assert.equal((await ok('GET', `/api/day/${PD}`)).sentences[0].words[0].parts, 'जा=가다|ता=습관');
  // 다른 창에서 형태소가 바뀌었으면 덮어쓰지 않음
  assert.equal((await call('PUT', `/api/sentences/${id}/words/1`, { gloss: '가다', parts: 'x', before: [null, '', '', [], '', ''] })).status, 409);
  // 형태소를 안 보내는 예전 창: 비교도 안 하고 그대로 둠
  assert.equal((await ok('PUT', `/api/sentences/${id}/words/1`, { gloss: '가다', before: [null, '', '', [], ''] })).words[0].parts, 'जा=가다|ता=습관');
  // 표시 코드로 저장
  const c = await ok('POST', `/api/day/${PD}/code`, { code: 'sentence 1\nword जाता gloss="가다" parts="जा=가다 | ता"', source });
  assert.equal(c.sentences[0].words[0].parts, 'जा=가다|ता');
  // 형태소만 있어도 단어 표시가 남음
  const only = await ok('POST', `/api/day/${PD}/code`, { code: 'sentence 1\nword जाता parts="जा | ता"', source });
  assert.deepEqual(only.sentences[0].words.map((w) => [w.idx, w.parts]), [[1, 'जा|ता']]);
  // 아주 긴 값: 12조각까지, 형태·뜻은 40자까지
  const long = Array.from({ length: 20 }, (_, k) => `${'क'.repeat(50)}${k}=${'뜻'.repeat(60)}`).join('|');
  const got = (await ok('PUT', `/api/sentences/${id}/words/1`, { parts: long })).words[0].parts.split('|');
  assert.equal(got.length, 12);
  assert.ok(got.every((p) => { const [f, g] = p.split('='); return f.length === 40 && g.length === 40; }));
  // parts="" 는 지우기
  const e = await ok('POST', `/api/day/${PD}/code`, { code: 'sentence 1\nword जाता gloss="가다" parts=""', source });
  assert.equal(e.sentences[0].words[0].parts, '');
});

test('형태소 칸이 없는 예전 기록 파일도 열림', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'dailyhindi-old-'));
  const db = new DatabaseSync(path.join(old, 'hindi.db'));
  db.exec(`
    CREATE TABLE sentences (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, pos INTEGER NOT NULL, ko TEXT NOT NULL DEFAULT '', hi TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), updated_at TEXT);
    CREATE TABLE words (id INTEGER PRIMARY KEY AUTOINCREMENT, sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE, idx INTEGER NOT NULL, surface TEXT NOT NULL, gender TEXT CHECK (gender IN ('m','f')), gloss TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), lemma TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', UNIQUE (sentence_id, idx));
    INSERT INTO sentences (date, pos, ko, hi) VALUES ('2026-10-01', 1, '나는 차를 좋아해', 'मुझे चाय पसंद है।');
    INSERT INTO words (sentence_id, idx, surface, gender, gloss, tags) VALUES (1, 1, 'चाय', 'f', '차', '명사');`);
  db.close();
  const port = 5300 + ((PORT - 5300 + 300) % 600), b = `http://127.0.0.1:${port}`;
  const p = spawn(process.execPath, ['--no-warnings', 'server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DAILYHINDI_DATA: old }, stdio: 'ignore' });
  try {
    let up = false;
    for (let i = 0; i < 300 && !up; i++) {
      try { up = (await fetch(b + '/api/ping')).ok; } catch {}
      if (!up) await new Promise((res) => setTimeout(res, 100));
    }
    assert.ok(up, '예전 파일로 서버가 안 뜸');
    const w = (await (await fetch(b + '/api/day/2026-10-01')).json()).sentences[0].words[0];
    assert.deepEqual([w.gloss, w.tags, w.parts], ['차', '명사', '']);
  } finally {
    p.kill();
    await new Promise((res) => setTimeout(res, 300));
    try { fs.rmSync(old, { recursive: true, force: true }); } catch {}
  }
});
