// 소리(TTS) 테스트 — 가짜 Azure·Google 서버로 앱 서버를 띄움 (진짜 키·인터넷 안 씀)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chunks, cleanText } from '../tts.mjs';
import { readId3 } from '../audio.mjs';
import { todayStr } from '../public/shared.js';
import { needsVoiceFile } from '../public/tts.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 다른 테스트 파일과 겹치지 않는 포트 (server 5300대·sync 5900대·safety 6000~6899·lang 6900대·ai 7100~7999·update 8100~8499)
const PORT = 9100 + Math.floor(Math.random() * 300);
const FPORT = PORT + 400;
const B = `http://127.0.0.1:${PORT}`;
const FAKE = `http://127.0.0.1:${FPORT}`;
const KEY = 'a'.repeat(28) + 'WXYZ';
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(300, 7)]);
let dir, proc, fake;
const dir0 = () => dir;

// ── 가짜 Azure (/{region}/cognitiveservices/…) · Google (/translate_tts)
const F = { azure: [], google: [] };
const body = async (req) => { let s = ''; for await (const c of req) s += c; return s; };
function fakeServer() {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, FAKE);
    const az = /^\/([a-z0-9]+)\/cognitiveservices\/(v1|voices\/list)$/.exec(u.pathname);
    if (az) {
      if (req.headers['ocp-apim-subscription-key'] !== KEY || az[1] !== 'koreacentral') { res.writeHead(401); return res.end(); }
      if (az[2] === 'voices/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify([
          { ShortName: 'hi-IN-SwaraNeural', LocalName: 'स्वरा', Gender: 'Female', Locale: 'hi-IN' },
          { ShortName: 'hi-IN-MadhurNeural', LocalName: 'मधुर', Gender: 'Male', Locale: 'hi-IN' },
          { ShortName: 'es-ES-ElviraNeural', LocalName: 'Elvira', Gender: 'Female', Locale: 'es-ES' },
          { ShortName: 'es-MX-DaliaNeural', LocalName: 'Dalia', Gender: 'Female', Locale: 'es-MX' },
          { ShortName: 'es-CU-BelkysNeural', LocalName: 'Belkys', Gender: 'Female', Locale: 'es-CU' },
        ]));
      }
      F.azure.push({ ssml: await body(req), format: req.headers['x-microsoft-outputformat'] });
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(MP3);
    }
    if (u.pathname === '/translate_tts') {
      F.google.push(Object.fromEntries(u.searchParams));
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(Buffer.concat([MP3, Buffer.from(u.searchParams.get('idx'))]));
    }
    res.writeHead(404); res.end();
  });
}

const call = async (method, url, b) => {
  const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch {}
  return { status: r.status, json, text: buf.toString('utf8'), buf, headers: r.headers };
};
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} → ${r.status} ${r.text}`); return r; };
const speak = (text, extra = {}) => call('POST', '/api/tts/speak', { text, lang: 'hi', ...extra });

async function startServer() {
  proc = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), DAILYHINDI_DATA: dir, DAILYHINDI_TTS_AZURE: `${FAKE}/{region}`, DAILYHINDI_TTS_GOOGLE: FAKE, DAILYHINDI_TTS_PER_MIN: '12' },
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(B + '/api/ping')).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('test server did not start');
}
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dailyhindi-tts-'));
  fake = fakeServer();
  await new Promise((r) => fake.listen(FPORT, '127.0.0.1', r));
  await startServer();
});
after(() => {
  proc?.kill();
  fake?.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

test('글 나누기: 200자 이하 조각, 문장 끝 → 쉼표 → 공백 순으로', () => {
  assert.deepEqual(chunks('짧은 글'), ['짧은 글']);
  const s = 'मुझे चाय पसंद है। '.repeat(20).trim();
  const parts = chunks(s);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 200));
  assert.ok(parts.slice(0, -1).every((p) => p.endsWith('।')));
  assert.equal(parts.join(' '), s);
  assert.ok(chunks('x'.repeat(450)).every((p) => p.length <= 200)); // 끊을 곳이 없어도
  assert.equal(cleanText('  a \n b  '), 'a b');
});

test('기본은 브라우저 음성 · 서버는 브라우저 음성을 만들지 않음', async () => {
  const st = (await ok('GET', '/api/tts?lang=hi')).json;
  assert.equal(st.provider, 'browser');
  assert.deepEqual(st.lang, { id: 'hi', locale: 'hi-IN' });
  assert.equal(st.azure.voice, 'hi-IN-SwaraNeural');
  assert.equal((await speak('नमस्ते')).status, 400);
});

test('Azure 연결: 지역·키 형식 검사 (주소에 끼워 다른 서버로 새지 않게) → 음성 목록으로 확인된 것만 저장 · 화면에는 끝 4자리만', async () => {
  const conn = (b) => call('POST', '/api/tts/azure', { lang: 'hi', ...b });
  assert.equal((await conn({ region: 'evil.com/x', key: KEY })).status, 400);
  assert.equal((await conn({ region: 'a@b', key: KEY })).status, 400);
  assert.equal((await conn({ region: 'koreacentral', key: 'short' })).status, 400);
  const bad = await conn({ region: 'koreacentral', key: 'b'.repeat(32) });
  assert.equal(bad.status, 401);
  assert.match(bad.text, /키나 지역/);
  assert.equal((await ok('GET', '/api/tts')).json.azure.connected, false); // 틀린 키는 저장 안 함
  assert.ok(!fs.existsSync(path.join(dir, 'tts.json')) || !fs.readFileSync(path.join(dir, 'tts.json'), 'utf8').includes('b'.repeat(32)));
  assert.equal((await call('PUT', '/api/tts', { provider: 'nope' })).status, 400);
  assert.equal((await call('PUT', '/api/tts', { rate: 7 })).status, 400);
  const st = (await ok('POST', '/api/tts/azure', { lang: 'hi', region: 'KoreaCentral', key: KEY })).json;
  assert.deepEqual([st.provider, st.azure.connected, st.azure.region, st.azure.hasKey, st.azure.keyTail], ['azure', true, 'koreacentral', true, 'WXYZ']);
  assert.deepEqual(st.voices.map((v) => [v.id, v.name, v.gender]), [['hi-IN-SwaraNeural', 'Swara', 'Female'], ['hi-IN-MadhurNeural', 'Madhur', 'Male']]);
  assert.ok(!JSON.stringify(st).includes(KEY));
  assert.ok(!(await call('GET', '/api/tts')).text.includes(KEY));
  assert.equal((await ok('PUT', '/api/tts', { lang: 'hi', rate: -20 })).json.rate, -20);
  // 다른 언어 음성은 이 언어에 못 넣음 · 이상한 이름 거절
  assert.equal((await call('PUT', '/api/tts', { lang: 'hi', azure: { voice: 'es-ES-ElviraNeural' } })).status, 400);
  assert.equal((await call('PUT', '/api/tts', { lang: 'hi', azure: { voice: 'hi-IN-x"/><evil' } })).status, 400);
  assert.equal((await ok('PUT', '/api/tts', { lang: 'hi', azure: { voice: 'hi-IN-MadhurNeural' } })).json.azure.voice, 'hi-IN-MadhurNeural');
  // 키는 data/tts.json 에만. Windows에서는 금고로 암호화 (파일에 키 글자가 없음)
  const raw = fs.readFileSync(path.join(dir, 'tts.json'), 'utf8');
  if (process.platform === 'win32') {
    assert.ok(!raw.includes(KEY));
    assert.match(JSON.parse(raw).azure.key.$enc, /^v1\./);
    assert.equal(st.azure.encrypted, true);
  } else assert.equal(JSON.parse(raw).azure.key, KEY);
});

test('Azure 음성 목록: 이 언어 것만', async () => {
  const { voices } = (await ok('GET', '/api/tts/voices?lang=hi')).json;
  assert.deepEqual(voices.map((v) => v.id), ['hi-IN-SwaraNeural', 'hi-IN-MadhurNeural']);
  // 스페인어는 정해 둔 지역(variants)의 음성도 같이 (목록에 없는 지역 es-CU는 빼고), 지역 순서대로
  assert.deepEqual((await ok('GET', '/api/tts/voices?lang=es')).json.voices.map((v) => [v.name, v.locale]), [['Elvira', 'es-ES'], ['Dalia', 'es-MX']]);
});

test('스페인어 중남미 음성을 고르면 SSML 지역도 그 음성 것 (es-MX)', async () => {
  await ok('PUT', '/api/tts', { lang: 'es', azure: { voice: 'es-MX-DaliaNeural', slot: 'f', use: 'f' } });
  await ok('POST', '/api/tts/speak', { text: 'Hola, buenos días', lang: 'es' });
  assert.match(F.azure.at(-1).ssml, /xml:lang="es-MX"><voice name="es-MX-DaliaNeural">/);
  assert.equal((await call('PUT', '/api/tts', { lang: 'es', azure: { voice: 'es-CU-BelkysNeural', slot: 'f' } })).status, 400); // 정해 둔 지역 밖
  await ok('PUT', '/api/tts', { lang: 'es', azure: { voice: '', slot: 'f' } }); // 기본으로 되돌림
});

test('Azure 읽기: SSML(음성·빠르기, 글자는 이스케이프) → MP3, 같은 글은 보관한 것을 씀', async () => {
  const n = F.azure.length;
  const r = await ok('POST', '/api/tts/speak', { text: ' मुझे  <चाय> & "पसंद" ', lang: 'hi' });
  assert.equal(r.headers.get('content-type'), 'audio/mpeg');
  assert.equal(r.headers.get('x-tts-cached'), '0');
  assert.deepEqual(r.buf, MP3);
  const { ssml, format } = F.azure.at(-1);
  assert.match(ssml, /xml:lang="hi-IN"/);
  assert.match(ssml, /<voice name="hi-IN-MadhurNeural"><prosody rate="-20%">मुझे &lt;चाय&gt; &amp; &quot;पसंद&quot;<\/prosody>/);
  assert.match(format, /mp3/);
  const again = await ok('POST', '/api/tts/speak', { text: 'मुझे <चाय> & "पसंद"', lang: 'hi' }); // 공백만 달라도 같은 글
  assert.equal(again.headers.get('x-tts-cached'), '1');
  assert.equal(F.azure.length, n + 1);
  assert.ok((await ok('GET', '/api/tts')).json.cache.files >= 1);
});

test('Google 읽기: 긴 글은 나눠 받아 이어 붙임 · 키 없음', async () => {
  const long = 'मुझे सुबह की चाय बहुत पसंद है। '.repeat(12).trim();
  const r = await ok('POST', '/api/tts/speak', { text: long, lang: 'hi', provider: 'google' });
  const got = F.google.slice(-chunks(long).length);
  assert.ok(got.length > 1);
  assert.deepEqual(got.map((g) => g.tl), got.map(() => 'hi'));
  assert.deepEqual(got.map((g) => Number(g.idx)), got.map((_, i) => i));
  assert.equal(r.buf.length, got.reduce((s, g) => s + MP3.length + String(g.idx).length, 0));
});

test('읽을 글: 비었거나 너무 길면 거절 · 연결 끊으면 브라우저 음성으로', async () => {
  assert.equal((await speak('   ')).status, 400);
  assert.equal((await speak('x'.repeat(1001))).status, 400);
  const off = (await ok('DELETE', '/api/tts/azure')).json;
  assert.deepEqual([off.provider, off.azure.connected, off.azure.region], ['browser', false, 'koreacentral']);
  assert.ok(!('key' in JSON.parse(fs.readFileSync(path.join(dir, 'tts.json'), 'utf8')).azure));
  const no = await speak('नया वाक्य', { provider: 'azure' });
  assert.equal(no.status, 400);
  assert.match(no.text, /먼저 연결/);
  await ok('POST', '/api/tts/azure', { lang: 'hi', region: 'koreacentral', key: KEY });
});

test('남용 막기: 새로 만드는 요청은 1분에 정해진 수까지 (보관된 소리는 제한 없음)', async () => {
  const st = [];
  for (let i = 0; i < 15 && !st.includes(429); i++) st.push((await speak(`वाक्य ${i}`)).status);
  assert.ok(st.includes(429), JSON.stringify(st));
  assert.equal((await speak('मुझे <चाय> & "पसंद"')).status, 200); // 보관된 것
  assert.equal((await ok('DELETE', '/api/tts/cache')).json.ok, true);
  assert.equal((await ok('GET', '/api/tts')).json.cache.files, 0);
});

test('서버를 다시 켜도 저장된 키를 풀어 씀 (금고 열쇠는 이 Windows 계정으로 잠김)', async () => {
  proc.kill();
  await new Promise((r) => setTimeout(r, 300));
  await startServer();
  const st = (await ok('GET', '/api/tts?lang=hi')).json;
  assert.deepEqual([st.provider, st.azure.connected, st.azure.keyTail], ['azure', true, 'WXYZ']);
  const n = F.azure.length;
  await ok('POST', '/api/tts/speak', { text: 'फिर से', lang: 'hi' });
  assert.equal(F.azure.length, n + 1);
});

test('음성 두 자리(남·여): 자리마다 고르고, 읽을 때 그 음성으로 · 기본 음성(처음엔 남성) · 이번 달 사용 글자 수', async () => {
  assert.equal((await ok('GET', '/api/tts?lang=hi')).json.azure.use, 'm');
  const st = (await ok('PUT', '/api/tts', { lang: 'hi', azure: { voice: 'hi-IN-SwaraNeural', slot: 'm' } })).json;
  assert.deepEqual(st.azure.voices, { f: 'hi-IN-MadhurNeural', m: 'hi-IN-SwaraNeural' });
  assert.equal((await call('PUT', '/api/tts', { lang: 'hi', azure: { voice: 'hi-IN-SwaraNeural', slot: 'x' } })).status, 400);
  assert.equal((await ok('PUT', '/api/tts', { lang: 'hi', azure: { use: 'f' } })).json.azure.use, 'f');
  assert.equal((await call('PUT', '/api/tts', { lang: 'hi', azure: { use: 'x' } })).status, 400);
  await ok('PUT', '/api/tts', { lang: 'hi', azure: { use: 'm' } });
  const before = st.usage.chars;
  await ok('POST', '/api/tts/speak', { text: 'दूसरी आवाज़', lang: 'hi', voice: 'm' });
  assert.match(F.azure.at(-1).ssml, /name="hi-IN-SwaraNeural"/);
  assert.equal((await ok('GET', '/api/tts')).json.usage.chars, before + 'दूसरी आवाज़'.length);
});

test('문장 소리 파일: 이름·태그·재생·받기 · 순서 바뀌면 이름도 · 문장이 바뀌면 표시 · 지우기', async () => {
  const D = todayStr();
  await ok('POST', '/api/lang', { lang: 'hi' });
  const day = (await ok('POST', `/api/day/${D}/import`, { text: '나는 차를 좋아해\nमुझे चाय पसंद है।\n타밀어와 힌디어\nतमिल और हिंदी' })).json;
  const [a, b] = day.sentences;
  assert.deepEqual(a.audio, {});
  const dir = path.join(dir0(), 'audio', 'DailyHindi');
  const yymmdd = D.slice(2).replaceAll('-', '');

  assert.equal((await call('POST', `/api/audio/${a.id}`, { voice: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/audio/999999', { voice: 'f' })).status, 404);
  const n = F.azure.length;
  const made = (await ok('POST', `/api/audio/${a.id}`, { voice: 'f' })).json;
  assert.equal(F.azure.length, n + 1);
  assert.match(F.azure.at(-1).ssml, /name="hi-IN-MadhurNeural"/); // f 자리
  assert.equal(made.audio.f.file, `${yymmdd}-1_hi_f_mujhe-chaay-pasand-hai.mp3`);
  assert.ok(made.usage.chars > 0);
  const tags = readId3(fs.readFileSync(path.join(dir, made.audio.f.file)));
  assert.deepEqual([tags.TIT2, tags.COMM, tags.TALB, tags.TRCK, tags.TLAN], ['मुझे चाय पसंद है।', '나는 차를 좋아해', `DailyHindi ${D}`, '1', 'hin']);

  // 재생·받기 (화면의 <audio>·링크가 그대로 씀)
  const play = await call('GET', `/api/audio/${a.id}/f?lang=hi`);
  assert.equal(play.headers.get('content-type'), 'audio/mpeg');
  assert.equal(play.buf.toString('latin1', 0, 3), 'ID3');
  assert.match((await call('GET', `/api/audio/${a.id}/f?dl=1`)).headers.get('content-disposition'), new RegExp(made.audio.f.file.replace('.', '\\.')));
  assert.equal((await call('GET', `/api/audio/${a.id}/m`)).status, 404);

  // 남성 자리는 따로, 보관함(tts-cache)에는 안 남음
  const cacheBefore = (await ok('GET', '/api/tts')).json.cache.files;
  const m = (await ok('POST', `/api/audio/${b.id}`, { voice: 'm' })).json.audio;
  assert.equal(m.m.file, `${yymmdd}-2_hi_m_tamil-aur-hindi.mp3`);
  assert.equal((await ok('GET', '/api/tts')).json.cache.files, cacheBefore);

  // 순서를 바꾸면 파일 이름의 번호도 바뀜
  const moved = (await ok('POST', `/api/sentences/${a.id}/move`, { dir: 1 })).json;
  assert.equal(moved.sentences[1].audio.f.file, `${yymmdd}-2_hi_f_mujhe-chaay-pasand-hai.mp3`);
  assert.equal(moved.sentences[0].audio.m.file, `${yymmdd}-1_hi_m_tamil-aur-hindi.mp3`);
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${yymmdd}-1_hi_m_tamil-aur-hindi.mp3`, `${yymmdd}-2_hi_f_mujhe-chaay-pasand-hai.mp3`]);

  // 문장을 고치면 "문장 바뀜" (파일은 그대로)
  await ok('PATCH', `/api/sentences/${a.id}`, { hi: 'मुझे चाय बहुत पसंद है।' });
  const after = (await ok('GET', `/api/day/${D}`)).json.sentences.find((s) => s.id === a.id);
  assert.equal(after.audio.f.changed, true);

  // 관리 화면 목록
  const list = (await ok('GET', '/api/audio')).json;
  assert.equal(list.files, 2);
  assert.ok(list.connected && list.bytes > 0);
  assert.equal(list.use, 'm');

  // 지우기: 고른 것 · 문장을 지우면 그 소리도
  const gone = (await ok('DELETE', '/api/audio', { items: [{ id: a.id }] })).json;
  assert.equal(gone.n, 1);
  assert.ok(!fs.existsSync(path.join(dir, `${yymmdd}-2_hi_f_mujhe-chaay-pasand-hai.mp3`)));
  // 되돌리기: 휴지통에서 그대로 돌아옴 (한 번만)
  assert.equal((await ok('POST', '/api/audio/restore', { undo: gone.undo })).json.n, 1);
  assert.ok(fs.existsSync(path.join(dir, `${yymmdd}-2_hi_f_mujhe-chaay-pasand-hai.mp3`)));
  assert.equal((await ok('GET', `/api/day/${D}`)).json.sentences.find((s) => s.id === a.id).audio.f.changed, true);
  assert.equal((await call('POST', '/api/audio/restore', { undo: gone.undo })).status, 404);
  assert.equal((await call('POST', '/api/audio/restore', { undo: '../x' })).status, 400);
  await ok('DELETE', '/api/audio', { items: [{ id: a.id }] });
  await ok('DELETE', `/api/sentences/${b.id}`);
  assert.deepEqual(fs.readdirSync(dir), []);

  // 파일이 늦게 동기화되면 도착한 뒤 다시 재생
  const c = (await ok('POST', `/api/audio/${a.id}`, { voice: 'f' })).json.audio.f;
  const delayed = path.join(dir, c.file);
  const saved = fs.readFileSync(delayed);
  fs.rmSync(delayed);
  assert.deepEqual((await ok('GET', `/api/day/${D}`)).json.sentences[0].audio, {});
  fs.writeFileSync(delayed, saved);
  assert.equal((await ok('GET', `/api/audio/${a.id}/f`)).status, 200);

  // TTS 엔진: Azure(연결됨) → 기본 음성 자리, Google 번역 → g, 브라우저 → 파일 못 만듦
  assert.equal((await ok('GET', '/api/tts?lang=hi')).json.make, 'm');
  assert.equal((await ok('PUT', '/api/tts', { lang: 'hi', provider: 'google' })).json.make, 'g');
  const ng = F.google.length;
  const g = (await ok('POST', `/api/audio/${a.id}`, {})).json.audio.g;
  assert.ok(F.google.length > ng);
  assert.equal(g.file, `${yymmdd}-1_hi_g_mujhe-chaay-bahut-pasand-hai.mp3`);
  assert.equal(g.speaker, 'Google');
  assert.equal(readId3(fs.readFileSync(path.join(dir, g.file))).TPE1, 'Google 번역');
  assert.equal((await ok('GET', '/api/audio')).json.make, 'g');
  assert.equal((await ok('PUT', '/api/tts', { lang: 'hi', provider: 'browser' })).json.make, null);
  assert.equal((await call('POST', `/api/audio/${a.id}`, {})).status, 400);
  await ok('PUT', '/api/tts', { lang: 'hi', provider: 'azure' });
  await ok('DELETE', '/api/audio', { items: [{ id: a.id }] });
});

test('같은 앞부분의 문장 두 개를 맞바꿔도 각 TTS 파일을 보존', async () => {
  await ok('POST', '/api/lang', { lang: 'es' });
  const D = todayStr();
  const prefix = 'Camino de la universidad cada manana con';
  const [a, b] = (await ok('POST', `/api/day/${D}/import`, { text: `첫째\t${prefix} Ana\n둘째\t${prefix} Pablo` })).json.sentences;
  for (const s of [a, b]) await ok('POST', `/api/audio/${s.id}`, { voice: 'g' });
  const moved = (await ok('POST', `/api/sentences/${a.id}/move`, { dir: 1 })).json;
  assert.deepEqual(moved.sentences.map((s) => s.id), [b.id, a.id]);
  for (const s of moved.sentences) {
    const mp3 = (await ok('GET', `/api/audio/${s.id}/g`)).buf;
    assert.equal(readId3(mp3).TIT2, s.hi);
    assert.match(s.audio.g.file, new RegExp(`-${s.pos}_es_g_camino-de-la-universidad-cada-manana-con\\.mp3$`));
  }
  await ok('POST', '/api/lang', { lang: 'hi' });
});

test('기기 연동 전후로 TTS를 재생하고, 기존 폴더의 이름이 같은 파일을 보존', async () => {
  const D = todayStr();
  const [a] = (await ok('POST', `/api/day/${D}/import`, { text: '물 주세요\tपानी दीजिए' })).json.sentences.filter((s) => s.hi === 'पानी दीजिए');
  const { file } = (await ok('POST', `/api/audio/${a.id}`, { voice: 'g' })).json.audio.g;
  const homeAudio = path.join(dir, 'audio', 'DailyHindi');
  const cloud = path.join(dir, 'cloud', 'DailyLanguages');
  const cloudAudio = path.join(cloud, 'audio', 'DailyHindi');
  fs.mkdirSync(cloudAudio, { recursive: true });
  fs.writeFileSync(path.join(cloudAudio, file), '이전 파일');
  await ok('POST', '/api/sync/connect', { path: cloud, use: 'here' });
  const original = (await ok('GET', `/api/audio/${a.id}/g`)).buf;
  assert.equal(readId3(original).TIT2, a.hi);
  assert.equal(fs.readFileSync(path.join(cloudAudio, file), 'utf8'), '이전 파일');
  await ok('POST', `/api/audio/${a.id}`, { voice: 'm' });
  await ok('POST', '/api/sync/disconnect');
  assert.deepEqual((await ok('GET', `/api/audio/${a.id}/g`)).buf, original);
  const day = (await ok('GET', `/api/day/${D}`)).json;
  const sentence = day.sentences.find((s) => s.id === a.id);
  assert.equal(readId3(fs.readFileSync(path.join(homeAudio, sentence.audio.m.file))).TIT2, a.hi);
});

test('일괄 생성: 다른 음성의 파일은 선택한 음성의 생성 여부에 영향 없음', () => {
  const s = { hi: 'नमस्ते', audio: { g: { changed: false }, f: { changed: true } } };
  assert.equal(needsVoiceFile(s, 'm'), true);
  assert.equal(needsVoiceFile(s, 'f'), true);
  assert.equal(needsVoiceFile(s, 'g'), false);
  assert.equal(needsVoiceFile(s, null), false);
});

test('소리: 다른 사이트에서 시키는 요청은 거절 (키로 요금이 나가지 않게)', async () => {
  const r = await fetch(B + '/api/tts/speak', {
    method: 'POST', body: JSON.stringify({ text: 'x' }),
    headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(r.status, 403);
});

test('Google 번역은 빠르게가 안 됨: 화면에 보일 속도(rateNow)는 실제로 쓰는 값', async () => {
  await ok('PUT', '/api/tts', { lang: 'hi', rate: 30 });
  let st = (await ok('PUT', '/api/tts', { lang: 'hi', provider: 'google' })).json;
  assert.deepEqual([st.rate, st.rateNow], [30, 0]); // 고른 값은 남겨 두고(Azure로 돌아가면 그대로), Google은 1.0×
  st = (await ok('PUT', '/api/tts', { lang: 'hi', rate: -20 })).json;
  assert.equal(st.rateNow, -20);
  await ok('POST', '/api/tts/speak', { text: 'धीरे बोलिए', lang: 'hi' });
  assert.equal(F.google.at(-1).ttsspeed, '0.8');
  st = (await ok('PUT', '/api/tts', { lang: 'hi', provider: 'azure', rate: 30 })).json;
  assert.equal(st.rateNow, 30);
  await ok('PUT', '/api/tts', { lang: 'hi', rate: -20 });
});

test('TTS 파일을 휴지통으로 못 옮기면 아무것도 지우지 않음 (파일·기록 그대로)', async () => {
  const D = todayStr();
  const s = (await ok('GET', `/api/day/${D}`)).json.sentences.find((x) => x.audio?.g);
  assert.ok(s);
  const file = path.join(dir, 'audio', 'DailyHindi', s.audio.g.file);
  const trash = path.join(dir, 'audio', '.trash', 'DailyHindi'), aside = `${trash}-aside`;
  if (fs.existsSync(trash)) fs.renameSync(trash, aside);
  fs.mkdirSync(path.dirname(trash), { recursive: true });
  fs.writeFileSync(trash, '폴더가 아님'); // 휴지통 자리에 파일 → 옮기기 실패
  try {
    const r = await call('DELETE', '/api/audio', { items: [{ id: s.id, voice: 'g' }] });
    assert.equal(r.status, 409, r.text);
    assert.match(r.text, /아무것도 지우지 않았어요/);
    assert.ok(fs.existsSync(file));
    assert.equal((await ok('GET', `/api/day/${D}`)).json.sentences.find((x) => x.id === s.id).audio.g.file, s.audio.g.file);
  } finally {
    fs.rmSync(trash, { force: true });
    if (fs.existsSync(aside)) fs.renameSync(aside, trash);
  }
  const gone = (await ok('DELETE', '/api/audio', { items: [{ id: s.id, voice: 'g' }] })).json;
  assert.equal(gone.n, 1);
  assert.ok(!fs.existsSync(file));
  assert.equal((await ok('POST', '/api/audio/restore', { undo: gone.undo })).json.n, 1);
});

test('TTS 파일 화면: 내 언어마다 파일 수 (다른 언어는 그 기록 파일을 읽기만)', async () => {
  const r = (await ok('GET', '/api/audio?lang=hi')).json;
  const by = Object.fromEntries(r.mine.map((m) => [m.id, m.n]));
  assert.deepEqual(Object.keys(by), ['hi', 'es']);
  assert.equal(by.hi, r.files);
  assert.equal(by.es, 2); // 위에서 스페인어 문장 둘에 Google TTS를 만듦
});
