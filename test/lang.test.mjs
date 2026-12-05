// 언어 전환 테스트: 힌디어 ↔ 스페인어, 기록 파일이 따로이고 서로 안 섞이는지
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { todayStr, tokenize, wordsOf, parsePaste, DEV } from '../public/shared.js';
import { LANGS, foldKey } from '../public/lang.js';
import { specFor, promptFor, parseCode, exampleCode } from '../public/dhcode.js';
import { fileNameOf } from '../audio.mjs';
import { translit } from '../public/translit.js';
import { romanizeWord, renderRoman } from '../public/roman.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 6900 + Math.floor(Math.random() * 90);
const B = `http://127.0.0.1:${PORT}`;
const DATE = todayStr();
let data, proc;
const call = async (method, url, body) => {
  const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
};

before(async () => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-lang-'));
  proc = spawn(process.execPath, ['--no-warnings', 'server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DAILYHINDI_DATA: data }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(B + '/api/ping')).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { proc?.kill(); try { fs.rmSync(data, { recursive: true, force: true }); } catch {} });

test('스페인어 글자 나누기 · 붙여넣기', () => {
  const w = tokenize('¿Te gusta el té? ¡Sí!').filter((t) => t.type === 'word').map((t) => t.text);
  assert.deepEqual(w, ['Te', 'gusta', 'el', 'té', 'Sí']);
  assert.deepEqual(parsePaste('차 좋아해?\n¿Te gusta el té?'), [{ ko: '차 좋아해?', hi: '¿Te gusta el té?' }]);
  assert.deepEqual(parsePaste('나는 차를 좋아해\nमुझे चाय पसंद है'), [{ ko: '나는 차를 좋아해', hi: 'मुझे चाय पसंद है' }]);
});

test('표시 코드 설명·AI 요청문은 그 언어 예문으로', () => {
  const es = specFor(LANGS.es);
  assert.ok(!DEV.test(es), '스페인어 설명에 데바나가리가 없어야 함');
  assert.ok(!es.includes('pron '), '로마자 없는 언어는 pron 설명 없음');
  assert.match(promptFor([{ id: 1, hi: 'Me gusta el té', ko: '' }], null, {}, LANGS.es), /내 스페인어 공부 앱\(DailySpanish\)/);
  // 문장 첫 글자 대문자: me → Me 로도 찾음
  const { errors } = parseCode('sentence 1\nphrase "me gusta" gloss="좋아하다"', [{ id: 1, hi: 'Me gusta el té', words: [] }]);
  assert.deepEqual(errors, []);
});

test('모든 언어: 예시 표시 코드가 그 언어 예문에 그대로 들어맞음 · 성별 없는 언어는 g= 안 씀', () => {
  for (const L of Object.values(LANGS)) {
    const E = L.ex;
    // 붙여넣기 칸 예문의 한국어는 모든 언어가 이 문장 그대로 (외국어 문장은 의역 가능)
    assert.equal(E.ko, '나는 아침 차를 아주 좋아한다', `${L.id} 예문 한국어`);
    const sents = [{ id: 1, hi: E.sent, words: [] }, { id: 2, hi: E.sent, words: [] }];
    const code = exampleCode(L).split('\n').filter((l) => !l.startsWith('(문장:')).join('\n');
    assert.deepEqual(parseCode(code, sents).errors, [], `${L.id} 예시`);
    for (const w of [E.word, E.tagWord, E.one, E.from, E.to, E.rangeA, E.rangeB]) assert.ok(tokenize(E.sent).some((t) => t.text === w), `${L.id}: ${w}`);
    for (const p of [E.phrase, E.span]) assert.ok(foldKey(L, E.sent).includes(foldKey(L, p)), `${L.id}: ${p}`);
    assert.equal(E.cut.replaceAll(' / ', ' '), E.sent, `${L.id} cut`);
    assert.ok(L.tts.sample && ['f', 'm'].every((v) => L.tts.voices[v].startsWith(L.tts.locale + '-')), `${L.id} tts`);
    assert.ok(L.native && L.name && L.flag, `${L.id} 언어 고르기 줄 (이름·그 언어로 쓴 이름·국기)`);
    if (!L.gender) {
      assert.ok(!/ g=/.test(exampleCode(L)) && !specFor(L).includes('성별(g=m/f)') && !promptFor([{ id: 1, hi: E.sent, ko: '' }], null, {}, L).includes('성별(g=m/f)'), `${L.id} 성별`);
    }
  }
});

test('소리 파일 이름: 모든 언어가 영문 소문자·숫자만 (날짜-번호_언어_음성_문장 앞부분)', () => {
  for (const L of Object.values(LANGS)) {
    const name = fileNameOf({ date: '2026-12-03', pos: 1, voice: 'f', text: L.ex.sent }, L);
    assert.match(name, new RegExp(`^261203-1_${L.id}_f_[a-z0-9]+(-[a-z0-9]+)*\\.mp3$`), name);
    assert.ok(name.length <= 70, name);
  }
  assert.equal(fileNameOf({ date: '2026-12-03', pos: 2, voice: 'm', text: 'तमिल और हिंदी।' }, LANGS.hi), '261203-2_hi_m_tamil-aur-hindi.mp3');
  assert.equal(fileNameOf({ date: '2026-12-03', pos: 1, voice: 'f', text: '¿Mañana?' }, LANGS.es), '261203-1_es_f_manana.mp3');
  assert.equal(translit('එක්කෝ', 'si'), 'ekkoo');
  assert.equal(translit('தமிழ்', 'ta'), 'thamizh');
});

test('스페인어 fold: 분리형 악센트·대소문자는 같은 단어, ñ와 n은 다른 단어', () => {
  const k = (x) => foldKey(LANGS.es, x);
  assert.equal(k('Té'), k('té'));
  assert.equal(k('Ñu'), k('ñu'));
  assert.notEqual(k('año'), k('ano'));
  assert.equal(foldKey(LANGS.hi, 'A'), 'A');
});

test('싱할라어·타밀어 글자 나누기: 모음 기호(결합 문자)가 단어에서 떨어지지 않음', () => {
  assert.deepEqual(wordsOf(LANGS.si.ex.sent).map((w) => w.text), ['මම', 'උදේට', 'තේ', 'බොන්න', 'හරිම', 'කැමතියි']);
  assert.deepEqual(wordsOf('வணக்கம், நண்பா.').map((w) => w.text), ['வணக்கம்', 'நண்பா']);
  assert.deepEqual(parsePaste('안녕\nආයුබෝවන්'),[{ ko: '안녕', hi: 'ආයුබෝවන්' }]);
});

test('타밀어 로마자: 자리에 따른 유성음화·겹침 · 힌디어 결과는 그대로 · 예문 발음이 단어와 맞음', () => {
  const T = { 'வணக்கம்': 'vanakkam', 'நன்றி': 'nandri', 'தமிழ்': 'tamizh', 'எனக்கு': 'enakku', 'பிடிக்கும்': 'pidikkum', 'காலையில்': 'kaalaiyil', 'மிகவும்': 'migavum', 'சாப்பாடு': 'saappaadu', 'பச்சை': 'pacchai', 'எங்கே': 'engee', 'வெற்றி': 'vetri', 'பஞ்சு': 'panju', 'குடிப்பது': 'kudippadu', 'தேநீர்': 'teeniir' };
  for (const [ta, rom] of Object.entries(T)) assert.equal(romanizeWord(ta), rom, ta);
  assert.equal(romanizeWord('வணக்கம்‌'), 'vanakkam'); // 사이·뒤에 낀 ZWNJ는 무시
  assert.equal(romanizeWord('ஃபோன்'), 'foon');
  // 힌디어는 그대로
  const H = { 'चाय': 'chaay', 'नमस्ते': 'namaste', 'मैंने': 'maine', 'संबंध': 'sambandh', 'लिए': 'liye', 'पसंद': 'pasand', 'भारती': 'bhaarti' };
  for (const [hi, rom] of Object.entries(H)) assert.equal(romanizeWord(hi), rom, hi);
  for (const id of ['hi', 'ta']) assert.equal(romanizeWord(LANGS[id].ex.word), LANGS[id].ex.rom, `${id} 예문 발음`);
  assert.equal(renderRoman('வணக்கம், நண்பா.'), '<span class="rw" data-i="0">vanakkam</span>, <span class="rw" data-i="1">nanbaa</span>.');
});

test('언어 바꾸기: 기록 파일이 따로, 서로 안 섞임', async () => {
  // 처음 켬: 어느 언어도 기본이 아님 → 언어부터 고르게 함 (기록 파일도 안 만듦)
  assert.match((await fetch(B + '/boot.js').then((r) => r.text())), /BOOT_PICK = true/);
  const pick = await call('GET', '/api/days');
  assert.equal(pick.status, 423);
  assert.equal(pick.json.sync.state, 'pick');
  assert.equal(fs.existsSync(path.join(data, 'hindi.db')), false);
  await call('POST', '/api/lang', { lang: 'hi' });
  assert.match((await fetch(B + '/boot.js').then((r) => r.text())), /BOOT_LANG = "hi"[\s\S]*BOOT_PICK = false/);
  await call('POST', `/api/day/${DATE}/import`, { text: '나는 차를 좋아해\tमुझे चाय पसंद है।' });
  assert.equal((await call('POST', '/api/lang', { lang: 'es' })).json.lang, 'es');
  assert.match((await fetch(B + '/boot.js').then((r) => r.text())), /"es"/);
  assert.equal((await call('GET', `/api/day/${DATE}`)).json.sentences.length, 0);
  const d = (await call('POST', `/api/day/${DATE}/import`, { text: '차 좋아해?\t¿Te gusta el té?\n나도\tA mí también me gusta.' })).json;
  assert.equal(d.sentences.length, 2);
  // 단어장: Te / te 같은 단어로 (라틴 문자는 대소문자 무시)
  const [s1, s2] = d.sentences;
  await call('PUT', `/api/sentences/${s1.id}/words/0`, { gloss: '너에게' });
  await call('PUT', `/api/sentences/${s2.id}/words/3`, { gloss: '나에게' });
  const v = (await call('GET', '/api/vocab')).json;
  const me = v.items.filter((i) => i.key.toLowerCase() === 'me');
  assert.equal(me.length, 1);
  assert.ok(fs.existsSync(path.join(data, 'spanish.db')) && fs.existsSync(path.join(data, 'hindi.db')));
  // 다시 힌디어: 원래 기록 그대로
  await call('POST', '/api/lang', { lang: 'hi' });
  assert.equal((await call('GET', `/api/day/${DATE}`)).json.sentences[0].hi, 'मुझे चाय पसंद है।');
  const langs = (await call('GET', '/api/lang')).json.langs;
  assert.deepEqual(langs.map((x) => [x.id, x.has]), [['hi', true], ['es', true], ['si', false], ['ta', false]]);
  assert.equal((await call('POST', '/api/lang', { lang: 'xx' })).status, 400);
});

test('언어를 바꾼 뒤 늦게 온 요청(옛 언어 화면)은 거절 → 다른 언어 기록에 안 씀', async () => {
  const d = (await call('GET', `/api/day/${DATE}`)).json; // 지금 힌디어
  const sid = d.sentences[0].id;
  const r = await fetch(`${B}/api/sentences/${sid}/words/0`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-dh-lang': 'es' }, body: JSON.stringify({ gloss: '스페인어 화면에서 온 것' }) });
  assert.equal(r.status, 409);
  assert.equal(r.headers.get('x-dh-lang-changed'), 'hi');
  const w = (await call('GET', `/api/day/${DATE}`)).json.sentences[0].words.find((x) => x.idx === 0);
  assert.notEqual(w?.gloss, '스페인어 화면에서 온 것');
  // 같은 언어면 통과
  const ok = await fetch(`${B}/api/days`, { headers: { 'x-dh-lang': 'hi' } });
  assert.equal(ok.status, 200);
});

test('불러오기: 다른 언어 백업은 거절 · 복구는 같은 언어 백업만', async () => {
  // 지금(힌디어)에서 스페인어 파일을 불러오려 하면 거절
  const es = fs.readFileSync(path.join(data, 'spanish.db'));
  const r = await fetch(`${B}/api/restore?apply=0`, { method: 'POST', body: es });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /스페인어 기록/);
  // 힌디어 자리에 스페인어 파일이 들어오면 열지 않음 (손상과 같이 복구 안내)
  const { DatabaseSync } = await import('node:sqlite');
  const meta = new DatabaseSync(path.join(data, 'spanish.db'), { readOnly: true });
  assert.equal(meta.prepare(`SELECT value FROM meta WHERE key = 'lang'`).get().value, 'es');
  meta.close();
});

test('시작 언어: 정해 두면 다음에 켤 때 그 언어로 (서버를 새로 켜서 확인)', async () => {
  assert.equal((await call('POST', '/api/lang/start', { start: 'es' })).json.start, 'es');
  assert.equal((await call('GET', '/api/lang')).json.start, 'es');
  const port2 = PORT + 100;
  const p2 = spawn(process.execPath, ['--no-warnings', 'server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port2), DAILYHINDI_DATA: data }, stdio: 'ignore' });
  try {
    let boot = '';
    for (let i = 0; i < 100 && !boot; i++) {
      try { boot = await fetch(`http://127.0.0.1:${port2}/boot.js`).then((r) => r.text()); } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    assert.match(boot, /BOOT_LANG = "es"/);
    assert.match(boot, /BOOT_START = "es"/);
  } finally { p2.kill(); }
  // 마지막으로 쓴 언어로 되돌림
  assert.equal((await call('POST', '/api/lang/start', { start: 'last' })).json.start, 'last');
  assert.equal((await call('POST', '/api/lang/start', { start: 'xx' })).status, 400);
});

test('내 언어: 고른 언어만 목록에 · 빼도 기록은 그대로 · 지금 언어는 못 뺌', async () => {
  const ids = async () => (await call('GET', '/api/lang')).json.mine.map((m) => m.id);
  assert.deepEqual(await ids(), ['hi', 'es']); // 싱할라어·타밀어는 안 고름 → 목록에 없음
  assert.equal((await call('POST', '/api/lang/start', { start: 'ta' })).status, 400); // 내 언어가 아니면 시작 언어로 못 정함
  assert.equal((await call('POST', '/api/lang/remove', { lang: 'hi' })).status, 400); // 지금 언어
  await call('POST', '/api/lang/start', { start: 'es' });
  const r = (await call('POST', '/api/lang/remove', { lang: 'es' })).json;
  assert.deepEqual(r.mine.map((m) => m.id), ['hi']);
  assert.equal(r.start, 'last'); // 뺀 언어가 시작 언어였으면 이어서 열기로
  assert.ok(fs.existsSync(path.join(data, 'spanish.db')));
  // 다시 추가(= 그 언어로 바꾸기)하면 기록 그대로 이어짐
  await call('POST', '/api/lang', { lang: 'es' });
  assert.deepEqual(await ids(), ['hi', 'es']);
  assert.equal((await call('GET', `/api/day/${DATE}`)).json.sentences.length, 2);
  await call('POST', '/api/lang', { lang: 'hi' });
});

test('내 언어 처음 채우기: 예전 설치는 지금 언어 + 문장이 있는 기록 파일 (빈 파일은 안 넣음)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-lang-old-'));
  fs.copyFileSync(path.join(data, 'hindi.db'), path.join(old, 'hindi.db'));
  fs.copyFileSync(path.join(data, 'spanish.db'), path.join(old, 'spanish.db'));
  const empty = new DatabaseSync(path.join(old, 'tamil.db'));
  empty.exec(`CREATE TABLE sentences (id INTEGER PRIMARY KEY, date TEXT, created_at TEXT)`);
  empty.close();
  fs.writeFileSync(path.join(old, 'config.json'), JSON.stringify({ lang: 'es' }));
  const port = PORT + 50;
  const p = spawn(process.execPath, ['--no-warnings', 'server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DAILYHINDI_DATA: old }, stdio: 'ignore' });
  try {
    let info = null;
    for (let i = 0; i < 100 && !info; i++) {
      try { info = await fetch(`http://127.0.0.1:${port}/api/lang`).then((r) => r.json()); } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    assert.deepEqual(info.mine.map((m) => m.id), ['hi', 'es']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(old, 'config.json'), 'utf8')).langs, ['hi', 'es']);
  } finally {
    p.kill();
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(old, { recursive: true, force: true }); } catch {}
  }
});

test('연속 기록: 앱 전체에 하나, 한 언어에서 5문장이어야 그날 완료 (언어를 합쳐 세지 않음)', async () => {
  // 지금: 힌디어 1 · 스페인어 2 → 힌디어 2개 더해 3 + 2 = 5여도 미완료
  await call('POST', `/api/day/${DATE}/import`, { text: '하나\tएक\n둘\tदो' });
  let s = (await call('GET', '/api/days')).json.stats;
  assert.equal(s.today, 3); // "오늘 n/5"는 지금 언어
  assert.equal(s.done, false);
  assert.equal(s.streak, 0);
  // 스페인어로 5문장을 채우면 힌디어 화면에서도 불꽃이 켜짐
  await call('POST', '/api/lang', { lang: 'es' });
  await call('POST', `/api/day/${DATE}/import`, { text: '하나\tUno\n둘\tDos\n셋\tTres' });
  await call('POST', '/api/lang', { lang: 'hi' });
  s = (await call('GET', '/api/days')).json.stats;
  assert.equal(s.today, 3);
  assert.equal(s.done, true);
  assert.equal(s.streak, 1);
  const w = s.week.find((x) => x.date === DATE);
  assert.equal(w.st, 'full');
  assert.deepEqual(w.by, [{ id: 'hi', n: 3 }, { id: 'es', n: 5 }]);
  // 언어 메뉴: 언어마다 오늘 문장 수
  const mine = (await call('GET', '/api/lang')).json.mine;
  assert.deepEqual(mine.map((m) => [m.id, m.today]), [['hi', 3], ['es', 5]]);
});

test('제목 옆 언어 메뉴(단어장): 언어마다 단어장 항목 수 = 그 언어 단어장과 같음 (다른 언어는 기록 파일을 읽기만)', async () => {
  await call('POST', '/api/lang', { lang: 'es' });
  const es = (await call('GET', '/api/vocab')).json.items.length;
  await call('POST', '/api/lang', { lang: 'hi' });
  const v = (await call('GET', '/api/vocab')).json;
  assert.ok(es > 0);
  assert.deepEqual(v.mine.map((m) => [m.id, m.n]), [['hi', v.items.length], ['es', es]]);
});
