// 비상 대비 테스트: 예전 형식 파일 · 코드 바뀐 뒤 시작 전 백업 · 손상된 파일 복구 · 매일 백업 보관
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { todayStr } from '../public/shared.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const procs = [], dirs = [];
after(() => { procs.forEach((p) => p.kill()); dirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }); });

// fetch가 아예 막는 포트 (X11·IRC 등, WHATWG fetch "bad port"). 여기 걸리면 서버는 떴는데 테스트가 못 붙음
const BAD_PORTS = new Set([6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
async function start(data) {
  let port;
  do port = 6000 + Math.floor(Math.random() * 900); while (BAD_PORTS.has(port));
  const p = spawn(process.execPath, ['--no-warnings', 'server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DAILYHINDI_DATA: data }, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '', exited = null;
  p.stderr.on('data', (c) => { err += c; });
  p.on('exit', (code) => { exited = code; });
  procs.push(p);
  const B = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  let up = false;
  while (!up && exited === null && Date.now() - t0 < 30000) {
    try { up = (await fetch(B + '/api/ping')).ok; } catch {}
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  // 안 뜨면 이유를 남김 (서버 오류·종료 코드·로그 끝)
  if (!up) {
    const logf = path.join(data, 'server.log');
    throw new Error(`서버가 ${Date.now() - t0}ms 안에 안 떴어요 (포트 ${port}, 종료 코드 ${exited})\n${err}\n${fs.existsSync(logf) ? fs.readFileSync(logf, 'utf8').slice(-1500) : '(server.log 없음)'}`);
  }
  const call = async (method, url) => { const r = await fetch(B + url, { method }); return { status: r.status, json: await r.json().catch(() => null) }; };
  return { call, stop: () => p.kill() };
}
const tmp = (n) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dh-${n}-`)); dirs.push(d); return d; };

/** 아주 예전 형식의 기록 파일 (태그·원형·끊어 읽기·절 괄호·구 태그·화살표 구 끝 등이 생기기 전) */
function oldDb(file) {
  const d = new DatabaseSync(file);
  d.exec(`
    CREATE TABLE sentences (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, pos INTEGER NOT NULL, ko TEXT NOT NULL DEFAULT '', hi TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), updated_at TEXT);
    CREATE TABLE words (id INTEGER PRIMARY KEY AUTOINCREMENT, sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE, idx INTEGER NOT NULL, surface TEXT NOT NULL, gender TEXT CHECK (gender IN ('m','f')), gloss TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), UNIQUE (sentence_id, idx));
    CREATE TABLE links (id INTEGER PRIMARY KEY AUTOINCREMENT, sentence_id INTEGER NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, dir TEXT NOT NULL DEFAULT 'fwd' CHECK (dir IN ('fwd','back','both','none')), label TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
    CREATE TABLE marks (id INTEGER PRIMARY KEY AUTOINCREMENT, sentence_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('hl','ul','circle','strike')), color TEXT NOT NULL DEFAULT '', a INTEGER NOT NULL, b INTEGER NOT NULL);
    CREATE TABLE phrases (id INTEGER PRIMARY KEY AUTOINCREMENT, sentence_id INTEGER NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL, surface TEXT NOT NULL, gloss TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), UNIQUE (sentence_id, a, b));
    INSERT INTO sentences (date, pos, ko, hi, note) VALUES ('2026-10-01', 1, '나는 차를 좋아해', 'मुझे चाय पसंद है।', '예전 메모');
    INSERT INTO words (sentence_id, idx, surface, gender, gloss) VALUES (1, 1, 'चाय', 'f', '차');
    INSERT INTO words (sentence_id, idx, surface, gloss, note) VALUES (1, 2, 'पसंद', '좋아함', '원형: पसंद करना
केवल 메모');
    INSERT INTO links (sentence_id, a, b, label) VALUES (1, '0', '2', '주어');
    INSERT INTO marks (sentence_id, kind, color, a, b) VALUES (1, 'hl', 'g', 1, 1);
    INSERT INTO phrases (sentence_id, a, b, surface, gloss) VALUES (1, 2, 3, 'पसंद है', '좋아하다');`);
  d.close();
}

test('예전 형식 파일: 새 코드가 고치기 전에 그대로 복사해 두고, 기록은 하나도 안 잃음', async () => {
  const data = tmp('old');
  oldDb(path.join(data, 'hindi.db'));
  // 예전 코드로 열었던 적이 있는 파일 → 코드가 바뀌었으니 시작 전 백업이 생겨야 함
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ codeSeen: { [path.join(data, 'hindi.db')]: 'old-code' } }));
  const s = await start(data);
  const day = (await s.call('GET', '/api/day/2026-10-01')).json;
  const x = day.sentences[0];
  assert.equal(x.note, '예전 메모');
  assert.equal(x.words[0].gloss, '차');
  assert.equal(x.words[0].tags, '');
  // 예전에 메모로 옮겨 두었던 원형은 원형 칸으로 돌아옴
  assert.deepEqual([x.words[1].lemma, x.words[1].note], ['पसंद करना', 'केवल 메모']);
  assert.deepEqual([x.links[0].label, x.links[0].bPh, x.links[0].style], ['주어', false, '']);
  assert.deepEqual([x.marks[0].kind, x.marks[0].color], ['hl', 'g']);
  assert.equal(x.phrases[0].gloss, '좋아하다');
  const ups = fs.readdirSync(path.join(data, 'backups', 'updates'));
  assert.equal(ups.length, 1);
  // 시작 전 백업은 예전 형식 그대로 (tags 칸 없음)
  const b = new DatabaseSync(path.join(data, 'backups', 'updates', ups[0]), { readOnly: true });
  assert.ok(!b.prepare('PRAGMA table_info(words)').all().some((c) => c.name === 'tags'));
  b.close();
  // 매일 백업: .db와 글자 사본(.json)
  const auto = path.join(data, 'backups', 'auto');
  const json = JSON.parse(fs.readFileSync(path.join(auto, `DailyHindi-${todayStr()}.json`), 'utf8'));
  assert.equal(json.sentences[0].words[0].gloss, '차');
  s.stop();
});

test('손상된 파일: 열지 않고 알림 → 가장 최근 정상 백업으로 되돌리기, 손상 파일은 보관', async () => {
  const data = tmp('broken');
  const good = path.join(data, 'backups', 'auto');
  fs.mkdirSync(good, { recursive: true });
  oldDb(path.join(good, 'DailyHindi-2026-10-02.db'));
  fs.writeFileSync(path.join(data, 'hindi.db'), Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4000, 7)]));
  const s = await start(data);
  const r = await s.call('GET', '/api/days');
  assert.equal(r.status, 423);
  assert.equal(r.json.sync.state, 'broken');
  const rec = (await s.call('GET', '/api/recover')).json;
  assert.equal(rec.backup.name, 'DailyHindi-2026-10-02.db');
  assert.equal(rec.backup.summary.sentences, 1);
  assert.equal((await s.call('POST', '/api/recover')).status, 200);
  assert.equal((await s.call('GET', '/api/day/2026-10-01')).json.sentences[0].ko, '나는 차를 좋아해');
  assert.ok(fs.readdirSync(path.join(data, 'backups')).some((f) => f.startsWith('broken_')));
  s.stop();
});

test('매일 백업 보관: 최근 30일 + 달마다 첫 백업은 계속', async () => {
  const data = tmp('keep');
  oldDb(path.join(data, 'hindi.db'));
  const auto = path.join(data, 'backups', 'auto');
  fs.mkdirSync(auto, { recursive: true });
  const d0 = new Date(2026, 6, 1); // 7월 1일부터 60일치
  for (let i = 0; i < 60; i++) { const d = new Date(d0); d.setDate(d0.getDate() + i); fs.writeFileSync(path.join(auto, `DailyHindi-${todayStr(d)}.db`), 'x'); }
  const s = await start(data);
  await s.call('GET', '/api/days');
  const left = fs.readdirSync(auto).filter((f) => f.endsWith('.db'));
  assert.ok(left.includes('DailyHindi-2026-07-01.db'));  // 7월 첫 백업
  assert.ok(left.includes('DailyHindi-2026-08-01.db'));  // 8월 첫 백업
  assert.ok(!left.includes('DailyHindi-2026-07-02.db')); // 오래된 날은 정리
  assert.ok(left.includes(`DailyHindi-${todayStr()}.db`));
  assert.equal(left.length, 30 + 1); // 최근 30일(8/1~8/29 + 오늘) + 7월 첫 백업
  s.stop();
});

test('다른 언어 파일이 이 자리에 들어오면 열지 않음 → 같은 언어 백업으로만 복구', async () => {
  const data = tmp('wronglang');
  oldDb(path.join(data, 'hindi.db'));
  const d = new DatabaseSync(path.join(data, 'hindi.db'));
  d.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('lang', 'es');`);
  d.close();
  const auto = path.join(data, 'backups', 'auto');
  fs.mkdirSync(auto, { recursive: true });
  oldDb(path.join(auto, 'DailyHindi-2026-10-03.db')); // 예전 힌디어 백업 (meta 없음 = 힌디어)
  const s = await start(data);
  const r = await s.call('GET', '/api/days');
  assert.equal(r.status, 423);
  assert.equal(r.json.sync.state, 'broken');
  assert.match(r.json.sync.broken, /스페인어 기록 파일/);
  assert.equal((await s.call('GET', '/api/recover')).json.backup.name, 'DailyHindi-2026-10-03.db');
  s.stop();
});

test('남이 만든 기록 파일의 TTS 파일 이름이 ../ 면 열 때 지움 (다른 폴더 파일을 읽거나 지우지 못하게)', async () => {
  const data = tmp('audiopath');
  const file = path.join(data, 'hindi.db');
  oldDb(file);
  const d = new DatabaseSync(file);
  d.exec(`CREATE TABLE audio (sentence_id INTEGER NOT NULL, voice TEXT NOT NULL CHECK (voice IN ('m','f','g')), file TEXT NOT NULL, speaker TEXT NOT NULL DEFAULT '', rate TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', bytes INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')), PRIMARY KEY (sentence_id, voice));
    INSERT INTO audio (sentence_id, voice, file) VALUES (1, 'f', '../../secret.mp3'), (1, 'm', '261203-1_hi_m_ok.mp3');`);
  d.close();
  const s = await start(data);
  s.stop();
  await new Promise((r) => setTimeout(r, 500));
  const c = new DatabaseSync(file);
  assert.deepEqual(c.prepare('SELECT file FROM audio').all().map((r) => r.file), ['261203-1_hi_m_ok.mp3']);
  c.close();
});
