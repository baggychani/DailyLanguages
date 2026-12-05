// DailyHindi 로컬 서버 — 의존성 없음 (Node 22.13+ 내장 sqlite 사용)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { wordsOf, parsePaste, todayStr, lastOpenStr, remapNoteChips, tagList, partList, partsStr, noteToPlain, esc, VERSION, validDisplayName } from './public/shared.js';
import { parseCode } from './public/dhcode.js';
import { LANGS, LANG_IDS, langOf, foldKey, APP_NAME } from './public/lang.js';
import { createChatGPT, AiError, CALLBACK_PATH, browserCandidates } from './chatgpt.mjs';
import { createTTS, TtsError, cleanText, TTS_PREFS } from './tts.mjs';
import { createPrefs } from './prefs.mjs';
import { fileNameOf, withId3 } from './audio.mjs';
import { createVault } from './secret.mjs';
import { setStudyTime, studyNow } from './public/shared.js';
import { minute, validMinute, plan } from './public/lab-plan.js';
import { seed } from './lab-seed.mjs';
import { labStore } from './lab-store.mjs';
import { checkPlan } from './public/lab-checks.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');
// DAILYHINDI_DATA: 다른 데이터 폴더로 실행 (자동 테스트가 진짜 데이터를 건드리지 않게)
const LAB = process.argv.includes('--lab');
const STAGE = LAB && process.argv.includes('--stage') ? path.basename(ROOT) : null;
// 개발실 컴퓨터 B (--pc=b, 5181): 기기 연동 연습용 두 번째 컴퓨터. 기록은 sandbox/pc-b에 따로
const LAB_PC = LAB && !STAGE && process.argv.includes('--pc=b') ? 'b' : null;
const SANDBOX = path.join(ROOT, 'sandbox');
const LAB_ROOT = LAB_PC ? path.join(SANDBOX, 'pc-b') : SANDBOX;
// 연습 드라이브: 개발실 컴퓨터 A·B가 Google Drive 대신 같이 쓰는 폴더. 개발실은 여기에만 연동함
const LAB_DRIVE = path.join(SANDBOX, 'drive');
const PORT = Number(process.env.PORT || (STAGE ? 5180 : LAB_PC ? 5181 : LAB ? 5179 : 5178));
if ((STAGE && PORT !== 5180) || (!STAGE && PORT === 5180)) throw Error('배포 검수 전용 포트를 확인해 주세요.');
if ((LAB && PORT === 5178) || (!LAB && PORT === 5179)) throw Error('학습용과 개발실의 포트를 구분해 주세요.');
if ((!LAB_PC && PORT === 5181) || (LAB_PC && PORT === 5179)) throw Error('개발실 컴퓨터 A·B의 포트를 구분해 주세요.');
const DATA = LAB ? path.join(LAB_ROOT, 'data')
  : process.env.DAILYHINDI_DATA ? path.resolve(process.env.DAILYHINDI_DATA) : path.join(ROOT, 'data');
const PDF_DIR = LAB || process.env.DAILYHINDI_DATA ? path.join(DATA, 'pdf') : path.join(ROOT, 'pdf');
function checkLabPaths() {
  for (const dir of [SANDBOX, LAB_ROOT, DATA, PDF_DIR, path.join(LAB_ROOT, 'previous'), LAB_DRIVE]) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('개발실에는 연결된 폴더를 사용할 수 없어요.');
  }
}
if (LAB) checkLabPaths();
/** 개발실 연동은 연습 드라이브 안만 (연결된 폴더로 밖을 가리키는 것도 거부) */
function inLabDrive(p) {
  if (!LAB || typeof p !== 'string' || !path.isAbsolute(p)) return false;
  const rel = path.relative(LAB_DRIVE, path.resolve(p));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let cur = LAB_DRIVE;
  for (const part of ['', ...rel.split(path.sep).filter(Boolean)]) {
    if (part) cur = path.join(cur, part);
    if (fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  }
  return true;
}
// 서버 자동 종료: 앱 창을 닫고(화면이 "닫았어요"를 보냄) 45분 지나면.
// 창이 열려 있는데 조용한 것(노트북 잠자기·브라우저가 가려진 창을 재움)은 꺼지지 않음 — 돌아왔을 때 "연결 끊김"이 뜨지 않게.
// 브라우저가 갑자기 죽어 "닫았어요"가 못 온 경우를 위해 하루 넘게 아무 신호가 없으면 끔
const IDLE_MS = Number(process.env.DAILYHINDI_IDLE_MS) || 45 * 60 * 1000;
const QUIET_MAX_MS = Number(process.env.DAILYHINDI_QUIET_MS) || 24 * 60 * 60 * 1000;
const IDLE_TICK_MS = Number(process.env.DAILYHINDI_IDLE_TICK_MS) || 60 * 1000;

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(PDF_DIR, { recursive: true });

const LOG_FILE = path.join(DATA, 'server.log');
const LOG_MAX = 1024 * 1024; // 1MB 넘으면 server.log.1 로 넘기고 새로 (이전 것 하나만 보관)
const log = (...a) => {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}\n`;
  try {
    if ((fs.statSync(LOG_FILE, { throwIfNoEntry: false })?.size || 0) > LOG_MAX) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    fs.appendFileSync(LOG_FILE, line);
  } catch {}
  process.stdout.write(line);
};

// ───────────────────────── 설정 · 데이터 위치
// DATA(이 컴퓨터): 설정·로그·백업. 기록(hindi.db)은 기본은 DATA, 기기 연동을 켜면 동기화 폴더(구글 드라이브 등)
const CONFIG = path.join(DATA, 'config.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')) || {}; } catch { return {}; } };
/** 파일을 한 번에 바꿔치기 (쓰다 꺼져도 반쯤 쓴 파일이 남지 않게) */
const writeAtomic = (file, text) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };
// 설정이 깨지면 기기 연동 폴더·언어 설정을 잃으므로 꼭 한 번에
const writeCfg = (c) => writeAtomic(CONFIG, JSON.stringify(c, null, 2));
const CFG = readCfg();
// 개발실: 복사해 온 설정도 실제 연동 폴더를 열 수 없게 함 (연습 드라이브만 그대로)
if (LAB && CFG.dataDir && !inLabDrive(CFG.dataDir)) delete CFG.dataDir;
if (LAB) fs.mkdirSync(LAB_DRIVE, { recursive: true });
if (LAB) setStudyTime(validMinute(CFG.labTime) ? CFG.labTime : null);
if (!/^[a-f0-9-]{36}$/i.test(CFG.machineId)) { CFG.machineId = randomUUID(); writeCfg(CFG); }

// ── 기기 사이에 같이 쓰는 설정 (prefs.mjs): 기록 파일 옆 settings.json (연동 중이면 연동 폴더에도)
// 화면 설정(테마 등)은 /api/prefs로, 시작 언어·뺀 언어는 언어 라우트가, TTS 속도·음성은 tts.mjs가 씀
const plainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const langIdList = (v) => Array.isArray(v) && v.length <= LANG_IDS.length && v.every((id) => !!LANGS[id]) && new Set(v).size === v.length;
/** 화면이 쓰는 설정 (localStorage 사본과 오감) */
const SCREEN_PREFS = {
  theme: (v) => ['time', 'light', 'dark', 'system'].includes(v),
  themeSched: (v) => Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && n >= 0 && n <= 1440) && v[0] % 1440 !== v[1] % 1440,
  rom: (v) => typeof v === 'boolean',
  stress: (v) => typeof v === 'boolean', // 스페인어 강세 점
  pdf: (v) => plainObj(v) && Object.keys(v).length <= 30
    && Object.entries(v).every(([k, x]) => /^[a-z]{1,16}$/i.test(k) && typeof x === 'string' && /^[\w.-]{0,16}$/.test(x)),
};
const PREFS = createPrefs({
  rules: {
    ...SCREEN_PREFS, ...TTS_PREFS,
    startLang: (v) => v === 'last' || !!LANGS[v],
    hiddenLangs: langIdList,
  },
  dirs: () => [DATA, CFG.dataDir && path.resolve(CFG.dataDir) !== path.resolve(DATA) ? CFG.dataDir : null],
  onChange: () => applyPrefs(),
  log,
});
/** 예전 설정(config.json)에 있던 값을 처음 한 번 옮겨 옴 */
function seedPrefs() {
  PREFS.seed('startLang', CFG.startLang || 'last');
  if (Array.isArray(CFG.hiddenLangs)) PREFS.seed('hiddenLangs', CFG.hiddenLangs.filter((id) => LANGS[id]));
}
/** 같이 쓰는 설정 → 이 컴퓨터 설정(시작 언어·뺀 언어). 다른 컴퓨터에서 뺀 언어는 내 언어에서도 뺌.
 * 시작 언어·뺀 언어는 PREFS만 바꾸고 CFG는 여기서 따라감 (두 곳을 따로 고치면 서로 되돌림) */
function applyPrefs() {
  const start = PREFS.get('startLang'), hidden = PREFS.get('hiddenLangs');
  let changed = false;
  if (start !== undefined && (CFG.startLang || 'last') !== start) {
    if (start === 'last') delete CFG.startLang; else CFG.startLang = start;
    changed = true;
  }
  if (hidden && JSON.stringify(hidden) !== JSON.stringify(CFG.hiddenLangs)) {
    CFG.hiddenLangs = [...hidden];
    if (Array.isArray(CFG.langs)) CFG.langs = CFG.langs.filter((id) => !hidden.includes(id));
    changed = true;
  }
  if (changed) writeCfg(CFG);
}
/** 파일을 다시 읽음 (1초에 한 번까지). 바뀌었으면 applyPrefs */
const refreshPrefs = (force = false) => PREFS.refresh(force);
PREFS.reset();
seedPrefs();
applyPrefs();

// ───────────────────────── DB
// 언어마다 기록 파일이 따로 (hindi.db, spanish.db …). 지금 언어는 이 컴퓨터 설정에
// 시작 언어: 고정해 둔 언어(startLang) → 마지막으로 쓴 언어(lang) → 기록 파일이 하나뿐인 예전 설치 → 없으면 처음 화면에서 고름
const dbDir = () => CFG.dataDir || DATA; // 기록 파일이 있는 곳 (기기 연동 중이면 동기화 폴더)
const hasLangDb = (id) => fs.existsSync(path.join(dbDir(), LANGS[id].db));
const startId = (LANGS[CFG.startLang] && CFG.startLang) || (LANGS[CFG.lang] && CFG.lang)
  || (LANG_IDS.filter(hasLangDb).length === 1 ? LANG_IDS.find(hasLangDb) : null);
let NEED_PICK = !startId; // 아직 어느 언어도 안 고름 → 화면이 언어 고르기를 띄움
let L = LANGS[startId || LANG_IDS[0]]; // 고르기 전에는 자리만 (파일을 열지 않음)
if (startId && CFG.lang !== startId) { CFG.lang = startId; writeCfg(CFG); }

// 날짜별 문장 수 (연속 기록·언어 메뉴의 오늘 n/5). ontime = 그 날짜가 지나기 전에(그날 또는 미리) 넣은 문장 수
const DAYS_SQL = `SELECT date, COUNT(*) AS n, SUM(substr(created_at, 1, 10) <= date) AS ontime FROM sentences GROUP BY date ORDER BY date DESC`;
const daysCache = new Map(); // 파일 → { key: 수정 시각·크기, rows }
/** 닫혀 있는 기록 파일(다른 언어)의 날짜별 문장 수. 읽기 전용으로 열고, 파일이 그대로면 전에 읽은 것 */
function fileDays(file) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st?.size) return [];
  const key = `${st.mtimeMs}:${st.size}`;
  const c = daysCache.get(file);
  if (c?.key === key) return c.rows;
  let d;
  try {
    d = new DatabaseSync(file, { readOnly: true });
    const rows = d.prepare(DAYS_SQL).all().map((r) => ({ date: r.date, n: r.n, ontime: r.ontime || 0 }));
    daysCache.set(file, { key, rows });
    return rows;
  } catch { return c?.rows || []; } finally { try { d?.close(); } catch {} } // 못 읽으면(동기화 중 등) 전에 읽은 것
}

// 내 언어: 직접 추가한 언어와 연동 폴더에서 찾은 언어 (추가한 순서)
// 처음 한 번은 지금 언어 + 문장이 있는 기록 파일로 채움. 빼도 기록 파일은 그대로
if (!Array.isArray(CFG.langs)) {
  CFG.langs = LANG_IDS.filter((id) => id === startId || fileDays(path.join(dbDir(), LANGS[id].db)).length);
  writeCfg(CFG);
}
if (!Array.isArray(CFG.hiddenLangs)) CFG.hiddenLangs = [];
function addMine(id) {
  if (CFG.langs.includes(id)) return;
  CFG.langs.push(id);
  writeCfg(CFG);
  if (CFG.hiddenLangs.includes(id)) PREFS.set('hiddenLangs', CFG.hiddenLangs.filter(x => x !== id)); // 다른 컴퓨터에서도 다시 보이게
}
// Drive 파일은 연결 후에도 도착한다. 문장이 없어도 정상적인 기록 파일이면 추가한다.
function discoverSyncedLangs() {
  if (!CFG.dataDir) return;
  const added = LANG_IDS.filter(id => !CFG.langs.includes(id) && !CFG.hiddenLangs.includes(id)
    && hasLangDb(id) && fileOk(path.join(CFG.dataDir, LANGS[id].db), true));
  if (added.length) {
    CFG.langs.push(...added);
    writeCfg(CFG);
  }
}
/** 내 언어 id 목록 (지금 언어는 늘 들어 있음) */
function mine() {
  discoverSyncedLangs();
  const ids = CFG.langs.filter((id) => LANGS[id]);
  if (!NEED_PICK && !ids.includes(L.id)) ids.push(L.id);
  return ids;
}
let DB_PATH = path.join(CFG.dataDir || DATA, L.db);
let db = null, Q;
const BACKUP_DIR = path.join(DATA, 'backups');
const stamp = () => { const n = new Date(); return `${todayStr(n)}_${String(n.getHours()).padStart(2, '0')}${String(n.getMinutes()).padStart(2, '0')}${String(n.getSeconds()).padStart(2, '0')}`; };

// ── 비상 대비
// 1) 파일 검사: 열기 전에 SQLite 무결성 검사(quick_check). 깨졌으면 열지 않고(덮어쓰지 않고) 화면에 복구 안내
// 2) 코드가 바뀐 뒤 처음 열 때: 새 코드가 기록을 건드리기 전에 파일을 그대로 복사해 둠 (backups/updates, 최근 20개)
//    → 새 코드의 표 고치기(마이그레이션)나 로직에 실수가 있어도 바로 전 상태로 돌아갈 수 있음
let BROKEN = null; // { reason } 기록 파일을 열 수 없을 때
/** 파일이 SQLite로서 멀쩡한지. needData: 문장 표까지 있어야 함 (백업 후보 고를 때) */
function fileOk(file, needData = false) {
  let d;
  try {
    d = new DatabaseSync(file, { readOnly: true });
    if (Object.values(d.prepare('PRAGMA quick_check').get())[0] !== 'ok') return false;
    return !needData || !!d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sentences'`).get();
  } catch { return false; } finally { try { d?.close(); } catch {} }
}
const CODE_FP = createHash('sha1').update(['server.mjs', 'public/shared.js', 'public/dhcode.js']
  .map((f) => { try { return fs.readFileSync(path.join(ROOT, f)); } catch { return ''; } }).join('\0')).digest('hex').slice(0, 12);
const UPDATE_DIR = path.join(BACKUP_DIR, 'updates');
/** 기록 파일의 언어 (meta 표). 언어를 적기 전 파일이면 null (열 때 지금 언어로 적힘) */
function fileLang(file) {
  let d;
  try {
    d = new DatabaseSync(file, { readOnly: true });
    if (!d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).get()) return null;
    return d.prepare(`SELECT value FROM meta WHERE key = 'lang'`).get()?.value || null;
  } catch { return null; } finally { try { d?.close(); } catch {} }
}
/** 백업 파일의 언어: 적혀 있으면 그것, 없으면 문장이 있는 예전 파일만 힌디어로 봄 (빈 파일은 어느 언어인지 모름) */
function backupLang(file) {
  const fl = fileLang(file);
  if (fl) return fl;
  let d;
  try { d = new DatabaseSync(file, { readOnly: true }); return d.prepare(`SELECT COUNT(*) AS c FROM sentences`).get().c > 0 ? 'hi' : null; }
  catch { return null; } finally { try { d?.close(); } catch {} }
}
function guardOpen() {
  if (!fs.existsSync(DB_PATH) || !fs.statSync(DB_PATH).size) return; // 새 파일
  if (!fileOk(DB_PATH)) throw Object.assign(new Error('기록 파일이 손상됐어요'), { broken: true });
  // 다른 언어 기록이 이 자리에 들어와 있으면 열지 않음 (섞이지 않게)
  const fl = fileLang(DB_PATH);
  if (fl && fl !== L.id) throw Object.assign(new Error(`이 자리에 ${langOf(fl)?.name || fl} 기록 파일이 들어와 있어요`), { broken: true });
  const seen = CFG.codeSeen?.[DB_PATH];
  if (seen === CODE_FP) return;
  {
    fs.mkdirSync(UPDATE_DIR, { recursive: true });
    fs.copyFileSync(DB_PATH, path.join(UPDATE_DIR, `before-update_${L.app}_${stamp()}_${CODE_FP}.db`));
    for (const f of fs.readdirSync(UPDATE_DIR).filter((x) => x.endsWith('.db')).sort().slice(0, -20)) fs.rmSync(path.join(UPDATE_DIR, f), { force: true });
    log(`코드가 바뀌어 시작 전 백업: ${CODE_FP}`);
  }
  CFG.codeSeen = { ...CFG.codeSeen, [DB_PATH]: CODE_FP };
  writeCfg(CFG);
}

/** DB 열기 + 표 만들기/고치기 + 자주 쓰는 쿼리 준비. 불러오기(복원) 뒤에도 다시 부름 */
function openDb() {
  guardOpen();
  db = new DatabaseSync(DB_PATH);
  initSchema(db, L);
  Q = prepareQueries(db);
}
function initSchema(db, L) {
  db.exec(`
    PRAGMA journal_mode = DELETE; -- 파일 하나(hindi.db)에 전부. 복사만으로 백업 가능
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS sentences (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      date       TEXT NOT NULL,
      pos        INTEGER NOT NULL,
      ko         TEXT NOT NULL DEFAULT '',
      hi         TEXT NOT NULL DEFAULT '',
      note       TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sent_date ON sentences(date, pos);
    CREATE TABLE IF NOT EXISTS words (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
      idx         INTEGER NOT NULL,
      surface     TEXT NOT NULL,
      gender      TEXT CHECK (gender IN ('m','f')),
      gloss       TEXT NOT NULL DEFAULT '',
      note        TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      UNIQUE (sentence_id, idx)
    );
    CREATE INDEX IF NOT EXISTS idx_words_surface ON words(surface);
  `);
  // 마이그레이션: 칸이 없으면 더함 (예전 파일도 같은 모양으로)
  const addCol = (table, col, def) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addCol('words', 'lemma', `TEXT NOT NULL DEFAULT ''`); // 원형
  addCol('sentences', 'breaks', `TEXT NOT NULL DEFAULT ''`); // 끊어 읽기 "3:1,7:1" = 3번·7번 단어 뒤 /
  addCol('sentences', 'saved_at', 'TEXT'); // 즐겨찾기
  addCol('words', 'tags', `TEXT NOT NULL DEFAULT ''`); // 태그 (쉼표로 이은 짧은 꼬리표. 예: 사격,복수)
  addCol('words', 'parts', `TEXT NOT NULL DEFAULT ''`); // 형태소 나누기 "போ=가다|கிற=현재|ஏன்" (뜻은 없어도 됨)
  // 원형 칸 다시 씀: 예전에 메모로 옮겨 두었던 "원형: …" 줄을 원형 칸으로 되돌림 (파일마다 한 번, user_version 1)
  if (db.prepare('PRAGMA user_version').get().user_version < 1) {
    const up = db.prepare(`UPDATE words SET lemma = ?, note = ? WHERE id = ?`);
    for (const w of db.prepare(`SELECT id, note FROM words WHERE lemma = '' AND note LIKE '%원형:%'`).all()) {
      const m = /^원형:[ \t]*(\S[^\n]*?)[ \t]*$/m.exec(w.note);
      if (m) up.run(m[1].slice(0, 120), w.note.replace(m[0], '').replace(/\n{2,}/g, '\n').trim(), w.id);
    }
    db.exec('PRAGMA user_version = 1');
  }
  // 이 파일이 어느 언어 기록인지 (불러오기·복구가 다른 언어 파일을 섞지 않게)
  db.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('lang', ?)`).run(L.id);

  // 발음(로마자) 수정값: 단어 표기형 하나당 하나, 모든 문장에 공통 적용
  db.exec(`CREATE TABLE IF NOT EXISTS pron (surface TEXT PRIMARY KEY, rom TEXT NOT NULL)`);

  // 연결 화살표: 같은 문장 안의 단어(들) → 단어(들). a·b는 단어 idx 목록 "3" 또는 "3,4"
  db.exec(`
    CREATE TABLE IF NOT EXISTS links (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
      a           TEXT NOT NULL,
      b           TEXT NOT NULL,
      dir         TEXT NOT NULL DEFAULT 'fwd' CHECK (dir IN ('fwd','back','both','none')),
      label       TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_links_sent ON links(sentence_id);
  `);

  // 펜 표시: 형광펜(hl, 색 y g p o) · 밑줄(ul) · 동그라미(circle) · 취소선(strike) · 절 괄호(clause). 단어 idx a..b 연속 구간
  db.exec(`
    CREATE TABLE IF NOT EXISTS marks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('hl','ul','circle','strike','clause')),
      color       TEXT NOT NULL DEFAULT '',
      a           INTEGER NOT NULL,
      b           INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_marks_sent ON marks(sentence_id);
  `);
  // 문장 TTS 파일: 문장마다 음성 자리(m·f Azure 남성·여성, g Google 번역) 하나씩. 파일은 기록 파일 옆 audio/<앱 이름>/ 에 (이 표는 이름·만든 글자만)
  // text = 만들 때의 문장 (지금 문장과 다르면 "문장이 바뀜"), speaker = Azure 음성 이름 또는 'Google'
  const AUDIO_COLS = `
      sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
      voice       TEXT NOT NULL CHECK (voice IN ('f','m','g')),
      file        TEXT NOT NULL,
      speaker     TEXT NOT NULL DEFAULT '',
      rate        INTEGER NOT NULL DEFAULT 0,
      text        TEXT NOT NULL DEFAULT '',
      bytes       INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY (sentence_id, voice)`;
  db.exec(`CREATE TABLE IF NOT EXISTS audio (${AUDIO_COLS});`);
  // 예전 DB: voice 목록에 g가 없으면 표를 새로 만들어 옮김 (CHECK는 고칠 수 없어서)
  if (!String(db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'audio'`).get()?.sql).includes("'g'")) {
    db.exec(`
      BEGIN;
      ALTER TABLE audio RENAME TO audio_old;
      CREATE TABLE audio (${AUDIO_COLS});
      INSERT INTO audio SELECT sentence_id, voice, file, speaker, rate, text, bytes, created_at FROM audio_old;
      DROP TABLE audio_old;
      COMMIT;
    `);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_audio_file ON audio(file)`);
  // 남이 만든 기록 파일(불러오기·연동)에 ../ · 드라이브 · 폴더가 낀 TTS 파일 이름이 있으면 그 줄만 지움 (다른 폴더 파일을 읽거나 지우지 못하게)
  db.prepare(`DELETE FROM audio WHERE file LIKE '%/%' OR file LIKE '%\\%' OR file LIKE '%:%' OR file LIKE '%..%' OR file LIKE '.%'`).run();
  // 예전 DB: kind 목록에 clause가 없으면 표를 새로 만들어 옮김 (CHECK는 고칠 수 없어서)
  if (!String(db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'marks'`).get()?.sql).includes("'clause'")) {
    db.exec(`
      BEGIN;
      ALTER TABLE marks RENAME TO marks_old;
      CREATE TABLE marks (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL CHECK (kind IN ('hl','ul','circle','strike','clause')),
        color       TEXT NOT NULL DEFAULT '',
        a           INTEGER NOT NULL,
        b           INTEGER NOT NULL
      );
      INSERT INTO marks (id, sentence_id, kind, color, a, b) SELECT id, sentence_id, kind, color, a, b FROM marks_old;
      DROP TABLE marks_old;
      CREATE INDEX IF NOT EXISTS idx_marks_sent ON marks(sentence_id);
      COMMIT;
    `);
  }

  // 구(여러 단어 묶음)의 뜻: 단어 idx a..b 연속 구간. 단어장에도 "구"로 모임
  db.exec(`
    CREATE TABLE IF NOT EXISTS phrases (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      sentence_id INTEGER NOT NULL REFERENCES sentences(id) ON DELETE CASCADE,
      a           INTEGER NOT NULL,
      b           INTEGER NOT NULL,
      surface     TEXT NOT NULL,
      gloss       TEXT NOT NULL DEFAULT '',
      note        TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      UNIQUE (sentence_id, a, b)
    );
    CREATE INDEX IF NOT EXISTS idx_phrases_sent ON phrases(sentence_id);
    CREATE INDEX IF NOT EXISTS idx_phrases_surface ON phrases(surface);
  `);
  // 마이그레이션: 구 태그 · 화살표 끝을 구(구 뜻 자리)로 · 화살표 선 모양(점선)
  addCol('phrases', 'tags', `TEXT NOT NULL DEFAULT ''`);
  // 단어장에서 빼기 (표시 코드 vocab=no). 구에서는 안 씀
  addCol('words', 'novocab', 'INTEGER NOT NULL DEFAULT 0');
  addCol('phrases', 'novocab', 'INTEGER NOT NULL DEFAULT 0');
  // 구는 기본으로 단어장에 안 넣고, 고른 것만 (vocab=1, 표시 코드 vocab=yes)
  addCol('phrases', 'vocab', 'INTEGER NOT NULL DEFAULT 0');
  addCol('links', 'a_ph', 'INTEGER NOT NULL DEFAULT 0');
  addCol('links', 'b_ph', 'INTEGER NOT NULL DEFAULT 0');
  addCol('links', 'style', `TEXT NOT NULL DEFAULT ''`);
  // 대소문자 무시 찾기(스페인어 등)·단어장 기존 뜻 찾기가 표 전체를 훑지 않게
  db.exec(`CREATE INDEX IF NOT EXISTS idx_words_lsurface ON words(lower(surface)); CREATE INDEX IF NOT EXISTS idx_words_llemma ON words(lower(lemma))`);
  // ChatGPT 대화: 날짜마다 여러 개. 기록 파일에 있으니 기기 연동·백업에 함께 들어감
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_chats (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      date       TEXT NOT NULL,
      title      TEXT NOT NULL DEFAULT '',
      msgs       TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_chats_date ON ai_chats(date, id);
  `);
  addCol('ai_chats', 'revision', `TEXT NOT NULL DEFAULT ''`);
  db.exec(`UPDATE ai_chats SET revision = lower(hex(randomblob(16))) WHERE revision = ''`);

}
function prepareQueries(db) {
  return {
    pronAll: db.prepare(`SELECT surface, rom FROM pron`),
    pronSet: db.prepare(`INSERT INTO pron (surface, rom) VALUES (?, ?) ON CONFLICT (surface) DO UPDATE SET rom = excluded.rom`),
    pronDel: db.prepare(`DELETE FROM pron WHERE surface = ?`),
    // ontime = 그 날짜가 지나기 전에(그날 또는 미리) 넣은 문장 수. 다음 날 이후에 채운 건 연속 기록에 안 들어감
    days: db.prepare(DAYS_SQL),
    sents: db.prepare(`SELECT id, date, pos, ko, hi, note, saved_at FROM sentences WHERE date = ? ORDER BY pos, id`),
    saved: db.prepare(`SELECT id, date, pos, ko, hi FROM sentences WHERE saved_at IS NOT NULL ORDER BY saved_at DESC, id DESC`),
    save: db.prepare(`UPDATE sentences SET saved_at = COALESCE(saved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ? RETURNING saved_at`),
    unsave: db.prepare(`UPDATE sentences SET saved_at = NULL WHERE id = ? RETURNING saved_at`),
    words: db.prepare(`SELECT idx, surface, lemma, gender, gloss, note, tags, parts, novocab FROM words WHERE sentence_id = ? ORDER BY idx`),
    before: db.prepare(`SELECT COUNT(*) AS c FROM sentences WHERE date < ?`),
    daysBefore: db.prepare(`SELECT COUNT(DISTINCT date) AS c FROM sentences WHERE date < ?`),
    maxPos: db.prepare(`SELECT COALESCE(MAX(pos), 0) AS m FROM sentences WHERE date = ?`),
    insert: db.prepare(`INSERT INTO sentences (date, pos, ko, hi, created_at) VALUES (?, ?, ?, ?, COALESCE(?,datetime('now','localtime')))`),
    get: db.prepare(`SELECT * FROM sentences WHERE id = ?`),
    del: db.prepare(`DELETE FROM sentences WHERE id = ?`),
    audioFor: db.prepare(`SELECT * FROM audio WHERE sentence_id IN (SELECT value FROM json_each(?))`),
    audioOne: db.prepare(`SELECT * FROM audio WHERE sentence_id = ? AND voice = ?`),
    audioNamed: db.prepare(`SELECT 1 FROM audio WHERE file = ? LIMIT 1`),
    audioPut: db.prepare(`INSERT INTO audio (sentence_id, voice, file, speaker, rate, text, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (sentence_id, voice) DO UPDATE SET file = excluded.file, speaker = excluded.speaker, rate = excluded.rate, text = excluded.text, bytes = excluded.bytes, created_at = datetime('now','localtime')`),
    audioName: db.prepare(`UPDATE audio SET file = ? WHERE sentence_id = ? AND voice = ?`),
    audioDel: db.prepare(`DELETE FROM audio WHERE sentence_id = ? AND voice = ?`),
    allSents: db.prepare(`SELECT id, date, pos, ko, hi FROM sentences ORDER BY date DESC, pos, id`),
    ids: db.prepare(`SELECT id FROM sentences WHERE date = ? ORDER BY pos, id`),
    setPos: db.prepare(`UPDATE sentences SET pos = ? WHERE id = ?`),
    wordGet: db.prepare(`SELECT id FROM words WHERE sentence_id = ? AND idx = ?`),
    wordDel: db.prepare(`DELETE FROM words WHERE sentence_id = ? AND idx = ?`),
    wordUpsert: db.prepare(`
      INSERT INTO words (sentence_id, idx, surface, lemma, gender, gloss, note, tags, parts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (sentence_id, idx) DO UPDATE SET
        surface = excluded.surface, lemma = excluded.lemma, gender = excluded.gender, gloss = excluded.gloss,
        note = excluded.note, tags = excluded.tags, parts = excluded.parts, updated_at = datetime('now','localtime')`),
    knownRows: db.prepare(`
      SELECT w.surface, w.lemma, w.gloss FROM words w JOIN sentences s ON s.id = w.sentence_id
      WHERE w.gloss <> '' AND w.novocab = 0
        AND (lower(w.surface) IN (SELECT value FROM json_each(?1)) OR lower(w.lemma) IN (SELECT value FROM json_each(?1)))
      ORDER BY s.date, s.pos, w.idx`),
    lookupFold: db.prepare(`
      SELECT w.gender, w.gloss, w.lemma, s.date FROM words w JOIN sentences s ON s.id = w.sentence_id
      WHERE lower(w.surface) = lower(?) AND NOT (w.sentence_id = ? AND w.idx = ?) AND (w.gender IS NOT NULL OR w.gloss <> '')
      ORDER BY s.date DESC, w.updated_at DESC LIMIT 6`),
    lookup: db.prepare(`
      SELECT w.gender, w.gloss, w.lemma, s.date FROM words w JOIN sentences s ON s.id = w.sentence_id
      WHERE w.surface = ? AND NOT (w.sentence_id = ? AND w.idx = ?) AND (w.gender IS NOT NULL OR w.gloss <> '')
      ORDER BY s.date DESC, w.updated_at DESC LIMIT 6`),
    links: db.prepare(`SELECT id, a, b, dir, label, a_ph, b_ph, style FROM links WHERE sentence_id = ? ORDER BY id`),
    linkGet: db.prepare(`SELECT * FROM links WHERE id = ?`),
    linkAdd: db.prepare(`INSERT INTO links (sentence_id, a, b) VALUES (?, ?, ?)`),
    linkDel: db.prepare(`DELETE FROM links WHERE id = ?`),
    marks: db.prepare(`SELECT id, kind, color, a, b FROM marks WHERE sentence_id = ? ORDER BY a, id`),
    marksKind: db.prepare(`SELECT id, color, a, b FROM marks WHERE sentence_id = ? AND kind = ? ORDER BY a`),
    marksDelKind: db.prepare(`DELETE FROM marks WHERE sentence_id = ? AND kind = ?`),
    marksDelAll: db.prepare(`DELETE FROM marks WHERE sentence_id = ?`),
    markAdd: db.prepare(`INSERT INTO marks (sentence_id, kind, color, a, b) VALUES (?, ?, ?, ?, ?)`),
    markDel: db.prepare(`DELETE FROM marks WHERE id = ?`),
    phrases: db.prepare(`SELECT id, a, b, surface, gloss, note, tags, vocab FROM phrases WHERE sentence_id = ? ORDER BY a, b`),
    phraseGet: db.prepare(`SELECT * FROM phrases WHERE id = ?`),
    phraseFind: db.prepare(`SELECT id FROM phrases WHERE sentence_id = ? AND a = ? AND b = ?`),
    phraseAdd: db.prepare(`INSERT INTO phrases (sentence_id, a, b, surface) VALUES (?, ?, ?, ?)`),
    phraseDel: db.prepare(`DELETE FROM phrases WHERE id = ?`),
    phraseLookup: db.prepare(`
      SELECT p.gloss, p.note, s.date FROM phrases p JOIN sentences s ON s.id = p.sentence_id
      WHERE p.surface = ? AND p.id <> ? AND (p.gloss <> '' OR p.note <> '')
      ORDER BY s.date DESC, p.updated_at DESC LIMIT 6`),
    total: db.prepare(`SELECT COUNT(*) AS c FROM sentences`),
    breaksGet: db.prepare(`SELECT breaks FROM sentences WHERE id = ?`),
    breaksSet: db.prepare(`UPDATE sentences SET breaks = ? WHERE id = ?`),
    totalWords: db.prepare(`SELECT COUNT(DISTINCT CASE WHEN lemma <> '' THEN lemma ELSE surface END) AS c FROM words WHERE gloss <> '' AND novocab = 0`),
  };
}
/** 열다가 실패: 파일을 건드리지 않고 '손상' 상태로 (화면이 복구 안내를 띄움) */
function openSafe() {
  try { openDb(); BROKEN = null; return true; } catch (e) {
    try { db?.close(); } catch {}
    db = null;
    BROKEN = { reason: e.message };
    log('기록 파일을 열 수 없음', DB_PATH, e.stack || e);
    return false;
  }
}
if (!CFG.dataDir && !NEED_PICK) openSafe(); // 기기 연동 중이면 처음 쓸 때 사용 중 표시를 확인하고 엶

// 글자 수 제한 (터무니없이 큰 값이 저장되지 않게)
const LIM = { gloss: 120, note: 20000, sent: 2000, memo: 50000, rom: 100, part: 40 };
const cut = (v, n) => String(v ?? '').slice(0, n);

const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

const pronMap = () => Object.fromEntries(Q.pronAll.all().map((r) => [r.surface, r.rom]));

function renumber(date) {
  Q.ids.all(date).forEach((r, i) => Q.setPos.run(i + 1, r.id));
}

/** 태그 → 저장 형식 "사격,복수" (앞뒤 공백·중복 제거, 최대 6개·각 20자) */
const cleanTags = (v) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(','))
  .map((t) => String(t).replace(/[,\s]+/g, ' ').trim().slice(0, 20)).filter(Boolean))].slice(0, 6).join(',');

/** 형태소 나누기 → 저장 형식 "போ=가다|கிற=현재|ஏன்" (조각 앞뒤 공백·빈 조각 뺌, 최대 12조각, 형태·뜻 각 40자) */
const cleanParts = (v) => partsStr(partList(v).map((p) => ({ form: cut(p.form, LIM.part).trim(), gloss: cut(p.gloss, LIM.part).trim() })));

/** 단어 표시 비교용: 저장할 때와 같은 방식으로 다듬은 [성별, 뜻, 메모, 태그, 원형, 형태소] */
const wordKey = (w, surface = '') => {
  const lemma = cut(String(w.lemma || '').trim(), LIM.gloss);
  return JSON.stringify([w.gender === 'm' || w.gender === 'f' ? w.gender : null,
    cut(String(w.gloss || '').trim(), LIM.gloss), cut(String(w.note || '').trim(), LIM.note), tagList(cleanTags(w.tags)), lemma === surface ? '' : lemma, cleanParts(w.parts)]);
};

const idxList = (s) => String(s).split(',').filter(Boolean).map(Number);
const marksOf = (sid) => Q.marks.all(sid).map((m) => ({ id: m.id, kind: m.kind, color: m.color, a: m.a, b: m.b }));
const linksOf = (sid) => Q.links.all(sid).map((l) => ({ id: l.id, a: idxList(l.a), b: idxList(l.b), dir: l.dir, label: l.label, aPh: !!l.a_ph, bPh: !!l.b_ph, style: l.style }));
/** 화살표 끝이 구(구 뜻 자리)인지: 이어진 단어 두 개 이상일 때만 */
const phEnd = (flag, idxs) => (flag && idxs.length > 1 && idxs.every((v, k) => !k || v === idxs[k - 1] + 1) ? 1 : 0);
const LK_STYLES = new Set(['', 'dash']);
const phrasesOf = (sid) => Q.phrases.all(sid).map((p) => ({ ...p, vocab: !!p.vocab }));
/** 끊어 읽기: 저장 "3:1,7:2" ↔ [{ after: 3, level: 1 }, …] (after = 그 단어 뒤). level은 지금 늘 1 (예전 2도 1로 읽음) */
const parseBreaks = (str) => String(str || '').split(',').filter(Boolean)
  .map((x) => { const a = Number(x.split(':')[0]); return { after: a, level: 1 }; })
  .filter((b) => Number.isInteger(b.after) && b.after >= 0);
const breaksOf = (sid) => parseBreaks(Q.breaksGet.get(sid)?.breaks);
/** 단어 수 n인 문장에 맞게 정리해서 저장 (마지막 단어 뒤는 의미 없어서 뺌) */
function saveBreaks(sid, list, n) {
  const m = new Map();
  for (const b of list || []) {
    const a = Number(b.after);
    if (Number.isInteger(a) && a >= 0 && a < n - 1) m.set(a, 1);
  }
  Q.breaksSet.run([...m].sort((x, y) => x[0] - y[0]).map(([a, l]) => `${a}:${l}`).join(','), sid);
}
/** 문장 하나에 딸린 것 전부 (단어 표시 · 화살표 · 펜 · 구 · 끊어 읽기) */
const extrasOf = (sid) => ({
  words: Q.words.all(sid).map((w) => ({ ...w })), links: linksOf(sid), marks: marksOf(sid), phrases: phrasesOf(sid), breaks: breaksOf(sid),
});
/** 구간 a..b의 글자 (공백으로 이음) */
const spanText = (hi, a, b) => wordsOf(hi).filter((t) => t.idx >= a && t.idx <= b).map((t) => t.text).join(' ');

function getDay(date, { forPrint = false } = {}) {
  const pron = pronMap();
  const rows = Q.sents.all(date);
  const sentences = rows.map((s) => ({ ...s, ...extrasOf(s.id) }));
  if (forPrint) return { date, pron, sentences };
  const au = audioOf(rows, pron);
  for (const s of sentences) s.audio = au[s.id] || {};
  return {
    date,
    pron,
    dayNo: Q.daysBefore.get(date).c + 1,
    offset: Q.before.get(date).c,
    sentences,
    known: knownGlosses(sentences),
  };
}

// ── 단어장 뜻 정리: 같은 단어의 뜻이 문장마다 조금씩 달라 끝없이 늘어나지 않게
/** 뜻 비교용: 앞의 ~, 끝 마침표, 띄어쓰기·대소문자 차이는 같은 뜻 */
const senseKey = (g) => String(g || '').trim().replace(/\s+/g, ' ').replace(/^[~～∼]\s*/, '').replace(/[.。]+$/, '').toLowerCase();

/** 뜻(sense)별로 묶기. rows: [{gloss, note, ...}] 순서대로 → [{gloss, n, notes, at:[rows 번호]}] 많이 쓴 순 */
function sensesOf(rows) {
  const m = new Map();
  rows.forEach((r, i) => {
    const k = senseKey(r.gloss);
    if (!k) return;
    let s = m.get(k);
    if (!s) m.set(k, (s = { forms: new Map(), notes: [], at: [], first: i }));
    s.forms.set(r.gloss.trim(), (s.forms.get(r.gloss.trim()) || 0) + 1);
    const note = String(r.note || '').trim();
    if (note && !s.notes.includes(note)) s.notes.push(note);
    s.at.push(i);
  });
  return [...m.values()]
    .map((s) => ({ gloss: [...s.forms].sort((a, b) => b[1] - a[1])[0][0], n: s.at.length, notes: s.notes, at: s.at, first: s.first }))
    .sort((a, b) => b.n - a.n || a.first - b.first);
}

/** 이 날 문장의 단어(표기형·원형)가 단어장에 이미 어떤 뜻으로 있는지 — ChatGPT가 같은 뜻을 같은 말로 쓰게 */
function knownGlosses(sentences) {
  const keys = new Set();
  for (const s of sentences) {
    for (const t of wordsOf(s.hi)) keys.add(foldKey(L, t.text));
    for (const w of s.words || []) if (w.lemma) keys.add(foldKey(L, w.lemma));
  }
  if (!keys.size) return {};
  const rows = Q.knownRows.all(JSON.stringify([...keys]));
  const by = new Map();
  for (const r of rows) {
    const k = r.lemma || r.surface;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const out = {};
  for (const [k, rs] of by) out[k] = sensesOf(rs).slice(0, 4).map((s) => s.gloss);
  return out;
}

// ── 문장 수정 시 표시 옮기기
// 고친 문장에서 옛 단어가 어디로 갔는지 한 번만 계산하고(wordMap), 단어 표시·화살표·펜·구·메모 칩이 모두 같은 결과를 씀

/**
 * 옛 단어 idx → 새 단어 idx.
 * 1) 두 문장의 단어 순서를 최대한 살리는 짝(최장 공통 부분열)을 먼저 맞추고
 * 2) 남은 단어(앞뒤로 옮겨진 단어)는 아직 안 쓴 같은 단어 중 가장 가까운 곳으로.
 * 없어진 단어는 map에 없음
 */
function wordMap(oldHi, newHi) {
  const A = wordsOf(oldHi).map((t) => t.text);
  const B = newHi == null ? [] : wordsOf(newHi).map((t) => t.text);
  const n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const map = new Map(), used = new Set();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (A[i] === B[j]) { map.set(i, j); used.add(j); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  for (let i = 0; i < n; i++) {
    if (map.has(i)) continue;
    let best = -1, bd = Infinity;
    for (let j = 0; j < m; j++) if (B[j] === A[i] && !used.has(j) && Math.abs(j - i) < bd) { bd = Math.abs(j - i); best = j; }
    if (best >= 0) { map.set(i, best); used.add(best); }
  }
  return map;
}

/** idx 목록을 새 위치로. 하나라도 없어졌으면 null */
const mapList = (map, list) => {
  const out = list.map((i) => map.get(i));
  return out.some((v) => v == null) ? null : [...new Set(out)].sort((x, y) => x - y);
};

/** 단어 표시(성별·뜻·메모): 단어가 없어지면 그 표시도 지움 */
function remapWords(sid, map) {
  const moves = [];
  for (const a of db.prepare(`SELECT id, idx FROM words WHERE sentence_id = ?`).all(sid)) {
    const to = map.get(a.idx);
    if (to == null) db.prepare(`DELETE FROM words WHERE id = ?`).run(a.id);
    else moves.push([a.id, to]);
  }
  const up = db.prepare(`UPDATE words SET idx = ? WHERE id = ?`);
  for (const [wid] of moves) up.run(-wid, wid); // UNIQUE 충돌 방지용 임시값
  for (const [wid, idx] of moves) up.run(idx, wid);
}

/** 화살표: 양 끝 단어가 하나라도 없어지거나 양 끝이 겹치게 되면 지움 */
function remapLinks(sid, map) {
  const up = db.prepare(`UPDATE links SET a = ?, b = ? WHERE id = ?`);
  for (const l of Q.links.all(sid)) {
    const a = mapList(map, idxList(l.a)), b = mapList(map, idxList(l.b));
    if (!a || !b || a.some((i) => b.includes(i))) Q.linkDel.run(l.id);
    else up.run(a.join(','), b.join(','), l.id);
  }
}

/** 이 문장을 가리키는 메모 칩(다른 문장 메모 포함): 새 위치로, 단어가 없어졌으면 일반 글자로 */
function fixChips(sid, map) {
  const up = db.prepare(`UPDATE sentences SET note = ? WHERE id = ?`);
  const notes = [];
  for (const r of db.prepare(`SELECT id, note FROM sentences WHERE note LIKE ?`).all(`%|${sid}:%`)) {
    const note = remapNoteChips(r.note, sid, map);
    if (note === r.note) continue;
    up.run(note, r.id);
    notes.push({ id: r.id, note });
  }
  return { sid, indices: [...map], notes };
}

const GOAL = 5; // 하루 완료 = 그 날짜에 문장 5개 이상, 그 날짜 안에(자정 전) 채워야 연속으로 인정
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00`) - Date.parse(`${a}T00:00:00`)) / 86400000);

/** 언어의 날짜별 문장 수. 지금 언어는 열려 있는 기록에서 바로, 다른 언어는 파일에서 */
const daysOf = (id) => (id === L.id && db ? Q.days.all() : fileDays(path.join(dbDir(), LANGS[id].db)));

// 연속 기록(불꽃)은 앱 전체에 하나: 그날 한 언어에서 제때 5문장이면 완료. 여러 언어를 합쳐 세지 않음
// (힌디어 3 + 스페인어 2는 둘 다 기록에 남지만 그날은 미완료). "오늘 n/5"는 지금 언어
function stats() {
  const rows = Q.days.all();
  const count = new Map(rows.map((r) => [r.date, r.n]));
  const all = new Map(); // 날짜 → { st: 'full'|'late'|'part', by: [{ id, n }] }
  for (const id of LANG_IDS) for (const r of (id === L.id ? rows : daysOf(id))) {
    if (!r.n) continue;
    let g = all.get(r.date);
    if (!g) all.set(r.date, (g = { st: 'part', by: [] }));
    g.by.push({ id, n: r.n });
    if (r.ontime >= GOAL) g.st = 'full';
    else if (r.n >= GOAL && g.st === 'part') g.st = 'late';
  }
  const full = (ds) => all.get(ds)?.st === 'full';
  const today = todayStr();

  // 연속: 오늘 완료했으면 오늘부터, 아직이면 어제부터 거꾸로 (오늘 안 했다고 바로 끊기진 않음)
  let streak = 0;
  const d = studyNow();
  if (!full(today)) d.setDate(d.getDate() - 1);
  while (full(todayStr(d))) { streak++; d.setDate(d.getDate() - 1); }

  // 최고 기록 (제때 채운 날만)
  let best = 0, run = 0, prev = null;
  for (const ds of [...all.keys()].filter(full).sort()) {
    run = prev && dayDiff(prev, ds) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = ds;
  }

  // 이번 주 (월~일). st·by는 모든 언어, n은 지금 언어
  const mon = studyNow();
  mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, i) => {
    const x = new Date(mon);
    x.setDate(mon.getDate() + i);
    const ds = todayStr(x);
    const g = all.get(ds);
    return { date: ds, n: count.get(ds) || 0, st: g?.st || 'none', by: g?.by || [] };
  });

  return {
    goal: GOAL, streak, best, today: count.get(today) || 0, done: full(today), week,
    sentences: Q.total.get().c, days: rows.length, words: Q.totalWords.get().c,
  };
}

// ───────────────────────── PDF (Chrome/Edge headless) — 브라우저 찾는 순서는 ChatGPT 로그인과 같음 (Chrome 먼저)
const findBrowser = () => browserCandidates().find((b) => fs.existsSync(b.exe))?.exe;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pdfJobs = new Map();
const pdfInputs = new Map();

function queuePdf(lang, day, opts) {
  const key = `${lang.id}:${day.date}`;
  const previous = pdfJobs.get(key);
  const job = (previous || Promise.resolve()).catch(() => {}).then(() => makePdf(lang, day, opts, !!previous));
  pdfJobs.set(key, job);
  return job.finally(() => { if (pdfJobs.get(key) === job) pdfJobs.delete(key); });
}

/** PDF와 개발실 검수에 각각 별도의 임시 브라우저 프로필을 사용한다. */
async function withRenderBrowser(render) {
  const browser = findBrowser();
  if (!browser) throw httpErr(500, 'Edge 또는 Chrome을 찾을 수 없어요.');
  const profile = fs.mkdtempSync(path.join(DATA, '.render-'));
  const portFile = path.join(profile, 'DevToolsActivePort');
  const closed = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(45000), closed.signal]);
  const bounded = (work) => new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });

  let proc, ws;
  try {
    proc = spawn(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });
    proc.on('error', (error) => closed.abort(error));
    proc.on('exit', () => closed.abort(new Error('인쇄 브라우저가 먼저 닫혔어요.')));

    let port;
    for (let i = 0; i < 150 && !port; i++) {
      signal.throwIfAborted();
      try { port = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim(); } catch {}
      if (!port) await sleep(100);
    }
    if (!port) throw new Error('브라우저 시작 시간 초과');
    const targets = await bounded(async () => (await fetch('http://127.0.0.1:' + port + '/json/list', { signal })).json());
    const page = targets.find((target) => target.type === 'page');
    if (!page?.webSocketDebuggerUrl) throw new Error('인쇄 페이지를 찾지 못했어요.');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    ws.addEventListener('error', () => closed.abort(new Error('인쇄 브라우저 연결에 실패했어요.')));
    ws.addEventListener('close', () => closed.abort(new Error('인쇄 브라우저 연결이 끊겼어요.')));
    await bounded(() => ws.readyState === WebSocket.OPEN ? undefined : new Promise((res) => ws.addEventListener('open', res, { once: true })));
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      const handle = pending.get(message.id);
      if (!handle) return;
      pending.delete(message.id);
      if (message.error) handle.reject(new Error(message.error.message));
      else handle.resolve(message.result);
    };
    function cdp(method, params = {}) {
      const id = ++seq;
      return bounded(() => new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      })).finally(() => pending.delete(id));
    }

    return await render(cdp);
  } finally {
    try { ws?.close(); } catch {}
    proc?.kill();
    fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 })
      .catch((error) => log('렌더링 브라우저 프로필 정리 실패', error.message));
  }
}

async function makePdf(lang, day, opts, keepSeparate) {
  const { date } = day;
  const id = randomUUID();
  const tmp = path.join(PDF_DIR, '.' + date + '-' + id + '.tmp');
  const fallback = path.join(PDF_DIR, `${lang.app}-${date}_${id.slice(0, 8)}.pdf`);
  let out = keepSeparate ? fallback : path.join(PDF_DIR, `${lang.app}-${date}.pdf`);
  const qs = new URLSearchParams({ ...opts, date, lang: lang.id, job: id, preview: '0' });
  const url = 'http://127.0.0.1:' + PORT + '/print.html?' + qs;

  pdfInputs.set(id, day);
  try {
    const { data } = await withRenderBrowser(async cdp => {
      await cdp('Emulation.setEmulatedMedia', { media: 'print' });
      const navigation = await cdp('Page.navigate', { url });
      if (navigation.errorText) throw new Error('인쇄 페이지를 열지 못했어요.');
      for (;;) {
        const result = await cdp('Runtime.evaluate', {
          expression: "({ready: document.body?.dataset.ready, error: document.body?.dataset.error})",
          returnByValue: true,
        });
        if (result.result?.value?.error) throw new Error(result.result.value.error);
        if (result.result?.value?.ready === '1') break;
        await sleep(100);
      }
      return await cdp('Page.printToPDF', {
        preferCSSPageSize: true, printBackground: true, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
      });
    });
    const pdf = Buffer.from(data, 'base64');
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('PDF 데이터를 받지 못했어요.');
    fs.writeFileSync(tmp, pdf, { flag: 'wx' });
    try { fs.renameSync(tmp, out); }
    catch (error) {
      if (out === fallback || !['EACCES', 'EPERM', 'EBUSY', 'EEXIST'].includes(error.code)) throw error;
      out = fallback;
      fs.renameSync(tmp, out);
    }
    return out;
  } catch (error) {
    const message = error.name === 'TimeoutError' ? '인쇄 준비 또는 생성 시간 초과' : error.message;
    throw httpErr(500, 'PDF 생성 실패: ' + message);
  } finally {
    pdfInputs.delete(id);
    try { fs.rmSync(tmp, { force: true }); } catch (error) { log('PDF 임시 파일 정리 실패', error.message); }
  }
}
const openPath = (p) => spawn('explorer.exe', [p], { detached: true, stdio: 'ignore' }).unref();

// ───────────────────────── HTTP
const httpErr = (status, message) => Object.assign(new Error(message), { status });
function isDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-')) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}
const routes = [];
const route = (method, pattern, handler, opts = {}) =>
  routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, ...opts });

// 앱 창을 닫음 (화면이 pagehide 때 보냄). 새로 고침이면 곧 다른 요청이 와서 다시 '열림'
route('POST', '/api/bye', () => ({ ok: true }), { free: true, anyLang: true });
// 화면 보안 규칙(CSP)에 걸린 것: 로그에만 남김 (켜질 때마다 처음 20개)
let cspReports = 0;
route('POST', '/api/csp-report', (_, body) => {
  const r = body['csp-report'] || body;
  if (++cspReports <= 20) log('CSP 막음', cut(r['violated-directive'] || r.effectiveDirective || '', 80), cut(r['blocked-uri'] || r.blockedURL || '', 200), cut(r['source-file'] || '', 120), r['line-number'] || '');
  return { ok: true };
}, { free: true, anyLang: true });
// fp: 앱 파일 버전 (화면이 자기 버전과 다르면 새로 고침) · pid: 테스트가 새로 켜진 서버를 확인·정리할 때
route('GET', '/api/ping', () => ({ ok: true, app: APP_NAME, lang: L.id, fp: APP_FP, pid: process.pid, lab: LAB, stage: STAGE, pc: LAB_PC }), { free: true, anyLang: true });
route('GET', '/api/days', () => ({ days: Q.days.all().map((r) => ({ ...r })), stats: stats(), guide: CFG.guide === true }));
route('POST', '/api/guide/done', () => {
  if (CFG.guide) { writeCfg({ ...CFG, guide: false }); CFG.guide = false; }
  return { ok: true };
});
route('GET', '/api/saved', () => ({ items: Q.saved.all() }));

route('PUT', '/api/sentences/:id/saved', ({ id }, body) => {
  if (typeof body?.saved !== 'boolean') throw httpErr(400, '저장 상태를 확인해 주세요.');
  const result = (body.saved ? Q.save : Q.unsave).get(id);
  if (!result) throw httpErr(404, '문장을 찾을 수 없어요.');
  return result;
});

route('GET', '/api/day/:date', ({ date }) => {
  if (!isDate(date)) throw httpErr(400, 'bad date');
  return getDay(date);
});

route('POST', '/api/day/:date/import', ({ date }, body) => {
  if (!isDate(date)) throw httpErr(400, 'bad date');
  if (date > lastOpenStr()) throw httpErr(400, '미래 날짜에는 문장을 넣을 수 없어요.');
  const rows = parsePaste(typeof body.text === 'string' ? body.text : '').filter((r) => r.ko || r.hi);
  if (!rows.length) throw httpErr(400, '붙여넣은 문장이 없어요.');
  tx(() => {
    let pos = Q.maxPos.get(date).m;
    const at = LAB && CFG.labTime ? CFG.labTime.replace('T', ' ') + ':00' : null;
    for (const r of rows) Q.insert.run(date, ++pos, cut(r.ko, LIM.sent), cut(r.hi, LIM.sent), at);
  });
  return getDay(date);
});

route('PATCH', '/api/sentences/:id', ({ id }, body) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  const previousAttempts = Array.isArray(body.previousAttempts) ? body.previousAttempts : [];
  if (typeof body.noteBefore === 'string' && s.note !== body.noteBefore && s.note !== body.note && !previousAttempts.includes(s.note)) {
    throw httpErr(409, '다른 곳에서 이 메모가 바뀌었어요. 지금 입력은 저장 대기 상태로 남아 있어요.');
  }
  let noteRemap;
  tx(() => {
    const next = { ko: s.ko, hi: s.hi, note: s.note };
    for (const k of ['ko', 'hi', 'note']) if (typeof body[k] === 'string') next[k] = cut(body[k], k === 'note' ? LIM.memo : LIM.sent);
    db.prepare(`UPDATE sentences SET ko = ?, hi = ?, note = ?, updated_at = datetime('now','localtime') WHERE id = ?`)
      .run(next.ko, next.hi, next.note, id);
    if (next.hi !== s.hi) {
      const sid = Number(id), map = wordMap(s.hi, next.hi);
      remapWords(sid, map); remapLinks(sid, map); remapMarks(sid, map); remapPhrases(sid, map); remapBreaks(sid, map, s.hi, next.hi);
      noteRemap = fixChips(sid, map);
    }
  });
  const fresh = Q.get.get(id);
  return { ...fresh, ...extrasOf(Number(id)), noteRemap };
});

// ── 구 뜻
/** 끊어 읽기: 양옆 두 단어가 다 남아 있고 순서가 그대로면 유지 (사이에 단어가 끼면 그 앞 단어 뒤에) */
function remapBreaks(sid, map, oldHi, newHi) {
  const out = [];
  for (const b of breaksOf(sid)) {
    const x = map.get(b.after), y = map.get(b.after + 1);
    if (x != null && y != null && y > x) out.push({ after: y - 1, level: b.level });
  }
  saveBreaks(sid, out, wordsOf(newHi).length);
}

/** 힌디어 문장이 수정되면 구도 같은 단어를 따라감. 구 안의 단어가 모두 그대로 이어질 때만 유지 */
function remapPhrases(sid, map) {
  const all = Q.phrases.all(sid);
  const up = db.prepare(`UPDATE phrases SET a = ?, b = ? WHERE id = ?`);
  const keep = [];
  for (const p of all) {
    const a = map.get(p.a);
    let ok = a != null;
    for (let i = p.a; ok && i <= p.b; i++) ok = map.get(i) === a + (i - p.a);
    if (ok) keep.push([p.id, a, a + (p.b - p.a)]);
    else Q.phraseDel.run(p.id);
  }
  for (const [pid] of keep) up.run(-pid, -pid, pid); // UNIQUE 충돌 방지용 임시값
  for (const [pid, a, b] of keep) up.run(a, b, pid);
}

// 같은 구간이 이미 있으면 그것을 돌려줌
route('POST', '/api/sentences/:id/phrases', ({ id }, body) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  const n = wordsOf(s.hi).length;
  const a = Number(body.a), b = Number(body.b);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b >= n || b <= a) throw httpErr(400, '이어진 단어를 두 개 이상 선택하세요.');
  const dup = Q.phraseFind.get(id, a, b);
  const pid = dup ? dup.id : Number(Q.phraseAdd.run(id, a, b, spanText(s.hi, a, b)).lastInsertRowid);
  return { id: pid, phrases: phrasesOf(Number(id)) };
});

// 뜻·태그·메모가 다 비면 구도 지움
route('PATCH', '/api/phrases/:id', ({ id }, body) => {
  const p = Q.phraseGet.get(id);
  if (!p) throw httpErr(404, 'not found');
  const gloss = typeof body.gloss === 'string' ? body.gloss.replace(/\s+/g, ' ').trim().slice(0, 80) : p.gloss;
  const note = typeof body.note === 'string' ? cut(body.note.trim(), LIM.note) : p.note;
  const tags = 'tags' in body ? cleanTags(body.tags) : p.tags;
  const vocab = typeof body.vocab === 'boolean' ? (body.vocab ? 1 : 0) : p.vocab;
  if (!gloss && !note && !tags && body.keep !== true) Q.phraseDel.run(id);
  else db.prepare(`UPDATE phrases SET gloss = ?, note = ?, tags = ?, vocab = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(gloss, note, tags, vocab, id);
  return { sid: p.sentence_id, phrases: phrasesOf(p.sentence_id) };
});

route('DELETE', '/api/phrases/:id', ({ id }) => {
  const p = Q.phraseGet.get(id);
  if (!p) throw httpErr(404, 'not found');
  Q.phraseDel.run(id);
  return { sid: p.sentence_id, phrases: phrasesOf(p.sentence_id) };
});

// ── 표시 코드 적용 (문법은 public/dhcode.js)
const codeTables = ['words', 'phrases', 'marks', 'links'];
const codeUndos = new Map();

function codeSnapshot(ids, surfaces) {
  const sentences = ids.map((id) => {
    const s = Q.get.get(id);
    if (!s) return null;
    return {
      id, date: s.date, hi: s.hi, note: s.note, breaks: s.breaks,
      rows: codeTables.map((table) => db.prepare(`SELECT * FROM ${table} WHERE sentence_id = ? ORDER BY id`).all(id)),
    };
  });
  const pron = db.prepare('SELECT rom FROM pron WHERE surface = ?');
  return { sentences, pron: surfaces.map((surface) => [surface, pron.get(surface)?.rom ?? null]) };
}

function restoreCodeSnapshot(snapshot) {
  const update = db.prepare(`UPDATE sentences SET note = ?, breaks = ?, updated_at = datetime('now','localtime') WHERE id = ?`);
  for (const s of snapshot.sentences) {
    update.run(s.note, s.breaks, s.id);
    for (const [i, table] of codeTables.entries()) {
      db.prepare(`DELETE FROM ${table} WHERE sentence_id = ?`).run(s.id);
      const rows = s.rows[i];
      if (!rows.length) continue;
      const cols = Object.keys(rows[0]);
      const insert = db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
      for (const row of rows) insert.run(...cols.map((col) => row[col]));
    }
  }
  for (const [surface, rom] of snapshot.pron) rom == null ? Q.pronDel.run(surface) : Q.pronSet.run(surface, rom);
}

// 코드에 나온 문장의 표시(단어·구·펜·화살표·메모)를 코드 내용 그대로로 바꿈.
// 코드에 없는 표시는 지워지고, memo 줄이 없으면 메모도 비움. 발음(pron)은 적은 것만 고침
function applyBlock(b) {
  const sid = b.sid, s = Q.get.get(sid);
  for (const t of codeTables) db.prepare(`DELETE FROM ${t} WHERE sentence_id = ?`).run(sid);
  const toks = wordsOf(s.hi);
  for (const w of b.words) {
    const gender = w.gender || null, gloss = cut(w.gloss, LIM.gloss), note = cut(w.note, LIM.note), tags = cleanTags(w.tags), parts = cleanParts(w.parts);
    if (!(gender || gloss || note || tags || w.lemma || parts)) continue;
    const lemma = cut(String(w.lemma || '').trim(), LIM.gloss);
    Q.wordUpsert.run(sid, w.idx, toks[w.idx].text, lemma === toks[w.idx].text ? '' : lemma, gender, gloss, note, tags, parts);
    db.prepare(`UPDATE words SET novocab = ? WHERE sentence_id = ? AND idx = ?`).run(w.novocab ? 1 : 0, sid, w.idx);
  }
  for (const p of b.phrases) {
    const tags = cleanTags(p.tags);
    if (!p.gloss && !p.note && !tags) continue;
    const id = Number(Q.phraseAdd.run(sid, p.a, p.b, spanText(s.hi, p.a, p.b)).lastInsertRowid);
    db.prepare(`UPDATE phrases SET gloss = ?, note = ?, tags = ?, vocab = ? WHERE id = ?`).run(cut(p.gloss, LIM.gloss), cut(p.note, LIM.note), tags, p.vocab ? 1 : 0, id);
  }
  for (const m of b.marks) {
    if (m.kind === 'circle') setCircles(sid, m.idxs, true);
    else if (m.kind === 'clause') setClauses(sid, m.idxs, true);
    else setWordMarks(sid, m.kind, m.idxs, m.kind === 'hl' ? m.color : '');
  }
  for (const l of b.links) {
    const a = l.a.join(','), bb = l.b.join(','), aPh = phEnd(l.aPh, l.a), bPh = phEnd(l.bPh, l.b);
    const dup = Q.links.all(sid).find((x) => x.a === a && x.b === bb && x.a_ph === aPh && x.b_ph === bPh);
    const id = dup ? dup.id : Number(Q.linkAdd.run(sid, a, bb).lastInsertRowid);
    db.prepare(`UPDATE links SET dir = ?, label = ?, a_ph = ?, b_ph = ?, style = ? WHERE id = ?`).run(l.dir, l.label, aPh, bPh, LK_STYLES.has(l.style) ? l.style : '', id);
  }
  saveBreaks(sid, b.breaks, toks.length);
  const note = cut(b.memo ?? '', LIM.memo);
  if (note !== s.note) db.prepare(`UPDATE sentences SET note = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(note, sid);
  for (const p of b.pron) p.rom ? Q.pronSet.run(p.surface, p.rom) : Q.pronDel.run(p.surface);
}

// body: { code, sid?(sentence 줄이 없을 때의 문장) }
route('POST', '/api/day/:date/code', ({ date }, body) => {
  if (!isDate(date)) throw httpErr(400, 'bad date');
  const sents = Q.sents.all(date);
  const sid = body.sid != null ? Number(body.sid) : null;
  if (body.source && JSON.stringify(body.source) !== JSON.stringify(sents.map((s) => [s.id, s.hi]))) {
    throw httpErr(409, '문장 내용이나 순서가 바뀌었어요. 표시 코드 창을 다시 열어 주세요.');
  }
  const { blocks, errors } = parseCode(String(body.code ?? ''), sents, { sid });
  if (errors.length) throw httpErr(400, `코드에 고칠 곳이 있어요 — ${errors[0].line}번째 줄: ${errors[0].msg}`);
  if (!blocks.length) throw httpErr(400, '적용할 내용이 없어요.');
  const ids = blocks.map((b) => b.sid);
  const surfaces = [...new Set(blocks.flatMap((b) => b.pron.map((p) => p.surface)))];
  const undo = tx(() => {
    const before = codeSnapshot(ids, surfaces);
    for (const b of blocks) applyBlock(b);
    return { date, ids, surfaces, before, after: codeSnapshot(ids, surfaces) };
  });
  const undoToken = randomUUID();
  codeUndos.set(undoToken, undo);
  if (codeUndos.size > 16) codeUndos.delete(codeUndos.keys().next().value);
  log(`code applied ${date}: ${blocks.map((b) => b.no).join(',')}`);
  return { ...getDay(date), undoToken };
});

route('POST', '/api/day/:date/code/undo', ({ date }, body) => {
  if (!isDate(date)) throw httpErr(400, 'bad date');
  const undo = codeUndos.get(body.token);
  if (!undo || undo.date !== date) throw httpErr(409, '이 표시 변경은 더 이상 되돌릴 수 없어요.');
  tx(() => {
    const current = codeSnapshot(undo.ids, undo.surfaces);
    if (JSON.stringify(current) !== JSON.stringify(undo.after)) {
      throw httpErr(409, '적용 후에 표시나 발음이 바뀌었어요. 이후 변경을 그대로 두었어요.');
    }
    restoreCodeSnapshot(undo.before);
  });
  codeUndos.delete(body.token);
  return getDay(date);
});

route('PUT', '/api/sentences/:id/breaks', ({ id }, body) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  saveBreaks(Number(id), Array.isArray(body.breaks) ? body.breaks : [], wordsOf(s.hi).length);
  return { breaks: breaksOf(Number(id)) };
});

route('GET', '/api/phrase-lookup', (_, __, url) => ({
  items: Q.phraseLookup.all(url.searchParams.get('s') || '', Number(url.searchParams.get('id') || 0)).map((r) => ({ ...r })),
}));

// ── 펜 표시
const HL_COLORS = new Set(['y', 'g', 'p', 'o']);
/** 단어 idx 목록 → 연속 구간 [[a,b], …] */
const runsOf = (idxs) => {
  const out = [];
  for (const i of [...new Set(idxs)].sort((x, y) => x - y)) {
    const r = out[out.length - 1];
    if (r && i === r[1] + 1) r[1] = i; else out.push([i, i]);
  }
  return out;
};
/** 형광펜·밑줄·취소선: 단어별로 칠하거나(color) 지우고(null) 같은 색 연속 구간으로 다시 묶어 저장 */
function setWordMarks(sid, kind, idxs, color) {
  const cur = new Map();
  for (const m of Q.marksKind.all(sid, kind)) for (let i = m.a; i <= m.b; i++) cur.set(i, m.color);
  for (const i of idxs) color == null ? cur.delete(i) : cur.set(i, color);
  Q.marksDelKind.run(sid, kind);
  saveRuns(sid, kind, cur);
}
function saveRuns(sid, kind, cur) {
  let run = null;
  const flush = () => { if (run) Q.markAdd.run(sid, kind, run.c, run.a, run.b); };
  for (const i of [...cur.keys()].sort((x, y) => x - y)) {
    const c = cur.get(i);
    if (run && i === run.b + 1 && c === run.c) run.b = i;
    else { flush(); run = { a: i, b: i, c }; }
  }
  flush();
}
/** 동그라미: 구간마다 하나. 겹치는 동그라미는 지우고 새로 (on=false면 지우기만) */
function setCircles(sid, idxs, on) {
  for (const [a, b] of runsOf(idxs)) {
    for (const m of Q.marksKind.all(sid, 'circle')) if (m.a <= b && a <= m.b) Q.markDel.run(m.id);
    if (on) Q.markAdd.run(sid, 'circle', '', a, b);
  }
}
/** 절 괄호: 구간마다 하나. 같은 구간이 있으면 지우고(on=false) 없으면 넣음. 다른 절 안에 겹쳐 넣을 수 있음 */
function setClauses(sid, idxs, on) {
  for (const [a, b] of runsOf(idxs)) {
    for (const m of Q.marksKind.all(sid, 'clause')) if (m.a === a && m.b === b) Q.markDel.run(m.id);
    if (on) Q.markAdd.run(sid, 'clause', '', a, b);
  }
}
/** 힌디어 문장이 수정되면 펜 표시도 같은 단어를 따라감 (동그라미·절 괄호는 구간이 그대로 이어질 때만 유지) */
function remapMarks(sid, map) {
  const all = Q.marks.all(sid);
  Q.marksDelAll.run(sid);
  for (const kind of ['hl', 'ul', 'strike']) {
    const cur = new Map();
    for (const m of all) if (m.kind === kind) for (let i = m.a; i <= m.b; i++) if (map.has(i)) cur.set(map.get(i), m.color);
    saveRuns(sid, kind, cur);
  }
  for (const m of all) if ((m.kind === 'circle' || m.kind === 'clause') && map.has(m.a) && map.has(m.b) && map.get(m.b) - map.get(m.a) === m.b - m.a)
    Q.markAdd.run(sid, m.kind, '', map.get(m.a), map.get(m.b));
}

// body: { kind: hl|ul|circle|strike|clause|clear, color, idxs, on }
route('POST', '/api/sentences/:id/marks', ({ id }, body) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  const sid = Number(id), n = wordsOf(s.hi).length;
  const idxs = [...new Set((Array.isArray(body.idxs) ? body.idxs : []).map(Number))].filter((i) => Number.isInteger(i) && i >= 0 && i < n);
  if (!idxs.length) throw httpErr(400, '단어를 먼저 선택하세요.');
  const on = body.on !== false;
  tx(() => {
    if (body.kind === 'clear') {
      for (const k of ['hl', 'ul', 'strike']) setWordMarks(sid, k, idxs, null);
      setCircles(sid, idxs, false);
      const sel = new Set(idxs); // 선택한 단어가 하나라도 걸친 절 괄호도 지움
      for (const m of Q.marksKind.all(sid, 'clause')) for (let i = m.a; i <= m.b; i++) if (sel.has(i)) { Q.markDel.run(m.id); break; }
    }
    else if (body.kind === 'circle') setCircles(sid, idxs, on);
    else if (body.kind === 'clause') setClauses(sid, idxs, on);
    else if (body.kind === 'hl') setWordMarks(sid, 'hl', idxs, on ? (HL_COLORS.has(body.color) ? body.color : 'y') : null);
    else if (body.kind === 'ul' || body.kind === 'strike') setWordMarks(sid, body.kind, idxs, on ? '' : null);
    else throw httpErr(400, 'bad kind');
  });
  return { marks: marksOf(sid) };
});

// ── 연결 화살표
const DIRS = new Set(['fwd', 'back', 'both', 'none']);

route('POST', '/api/sentences/:id/links', ({ id }, body) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  const n = wordsOf(s.hi).length;
  const clean = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number))].filter((i) => Number.isInteger(i) && i >= 0 && i < n).sort((x, y) => x - y);
  const a = clean(body.a), b = clean(body.b);
  if (!a.length || !b.length || a.some((i) => b.includes(i))) throw httpErr(400, '연결할 단어가 맞지 않아요.');
  const aPh = phEnd(body.aPh, a), bPh = phEnd(body.bPh, b);
  const dup = Q.links.all(id).find((l) => l.a === a.join(',') && l.b === b.join(',') && l.a_ph === aPh && l.b_ph === bPh);
  const lid = dup ? dup.id : Number(Q.linkAdd.run(id, a.join(','), b.join(',')).lastInsertRowid);
  if (!dup) db.prepare(`UPDATE links SET a_ph = ?, b_ph = ? WHERE id = ?`).run(aPh, bPh, lid);
  return { id: lid, links: linksOf(Number(id)) };
});

route('PATCH', '/api/links/:id', ({ id }, body) => {
  const l = Q.linkGet.get(id);
  if (!l) throw httpErr(404, 'not found');
  const dir = DIRS.has(body.dir) ? body.dir : l.dir;
  const label = typeof body.label === 'string' ? body.label.replace(/\s+/g, ' ').trim().slice(0, 40) : l.label;
  const style = LK_STYLES.has(body.style) ? body.style : l.style;
  db.prepare(`UPDATE links SET dir = ?, label = ?, style = ? WHERE id = ?`).run(dir, label, style, id);
  return { sid: l.sentence_id, links: linksOf(l.sentence_id) };
});

route('DELETE', '/api/links/:id', ({ id }) => {
  const l = Q.linkGet.get(id);
  if (!l) throw httpErr(404, 'not found');
  Q.linkDel.run(id);
  return { sid: l.sentence_id, links: linksOf(l.sentence_id) };
});

route('DELETE', '/api/sentences/:id', ({ id }) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  const noteRemap = tx(() => {
    dropAudio(Number(id));
    Q.del.run(id);
    const remap = fixChips(Number(id), new Map());
    renumber(s.date);
    return remap;
  });
  return { ...getDay(s.date), noteRemap };
});

route('POST', '/api/sentences/:id/move', ({ id }, body) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  tx(() => {
    const ids = Q.ids.all(s.date).map((r) => r.id);
    const i = ids.indexOf(s.id), j = i + (body.dir < 0 ? -1 : 1);
    if (j >= 0 && j < ids.length) [ids[i], ids[j]] = [ids[j], ids[i]];
    ids.forEach((sid, k) => Q.setPos.run(k + 1, sid));
  });
  return getDay(s.date);
});

route('PUT', '/api/sentences/:id/words/:idx', ({ id, idx }, body) => {
  const s = Q.get.get(id);
  if (!s) throw httpErr(404, 'not found');
  const tok = wordsOf(s.hi).find((t) => t.idx === Number(idx));
  if (!tok) throw httpErr(400, '단어 위치가 맞지 않아요.');
  // 창 두 개에서 같은 단어를 고칠 때: 이 창이 마지막으로 본 값(before)과 지금 저장된 값이 다르면 덮어쓰지 않음
  const cur = db.prepare(`SELECT gender, gloss, note, tags, lemma, parts FROM words WHERE sentence_id = ? AND idx = ?`).get(id, Number(idx)) || {};
  if (body.before) {
    // 형태소(6번째)는 나중에 생긴 칸: 예전 창이 안 보내면 비교하지 않음
    const [gender, gloss, note, tags, lemma, parts = cur.parts] = body.before;
    if (wordKey(cur, tok.text) !== wordKey({ gender, gloss, note, tags, lemma, parts }, tok.text)) {
      throw httpErr(409, '다른 창에서 이 단어가 바뀌었어요. 새로고침 후 다시 고쳐 주세요.');
    }
  }
  const gender = body.gender === 'm' || body.gender === 'f' ? body.gender : null;
  const gloss = cut(String(body.gloss || '').trim(), LIM.gloss);
  const note = cut(String(body.note || '').trim(), LIM.note);
  const lemma = cut(String(body.lemma || '').trim(), LIM.gloss);
  const tags = cleanTags(body.tags);
  const parts = 'parts' in body ? cleanParts(body.parts) : cleanParts(cur.parts); // 안 보내면 그대로 둠
  if (!gender && !gloss && !note && !lemma && !tags && !parts) Q.wordDel.run(id, idx);
  else Q.wordUpsert.run(id, idx, tok.text, lemma === tok.text ? '' : lemma, gender, gloss, note, tags, parts);
  return { words: Q.words.all(id).map((w) => ({ ...w })) };
});

// ── ChatGPT 대화 (날짜마다 여러 개, 메시지는 JSON 한 칸)
const CHAT_MAX = { msgs: 1000, text: 60000, sel: 2000, title: 80, bytes: 1500000 };
const intList = (v) => (Array.isArray(v) ? [...new Set(v.filter((n) => Number.isInteger(n) && n >= 0 && n < 1000))].slice(0, 100) : undefined);
function cleanChat(body) {
  if (!Array.isArray(body.msgs) || body.msgs.length > CHAT_MAX.msgs) throw httpErr(400, '대화를 확인해 주세요.');
  const msgs = body.msgs.map((m) => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.text !== 'string') throw httpErr(400, '대화를 확인해 주세요.');
    const o = { role: m.role, text: cut(m.text, CHAT_MAX.text) };
    if (typeof m.sel === 'string' && m.sel) o.sel = cut(m.sel, CHAT_MAX.sel);
    if (m.stopped === true) o.stopped = true;
    for (const k of ['added', 'fixed']) { const l = intList(m[k]); if (l?.length) o[k] = l; }
    return o;
  });
  const json = JSON.stringify(msgs);
  if (Buffer.byteLength(json) > CHAT_MAX.bytes) throw httpErr(413, '대화가 너무 길어요. 새 대화로 이어 주세요.');
  return { json, title: cut(String(body.title ?? '').replace(/\s+/g, ' ').trim(), CHAT_MAX.title) };
}
const chatOut = (r) => r && { id: r.id, date: r.date, title: r.title, msgs: JSON.parse(r.msgs), revision: r.revision, created_at: r.created_at, updated_at: r.updated_at };
route('GET', '/api/day/:date/chats', ({ date }) => {
  if (!isDate(date)) throw httpErr(400, 'bad date');
  return { chats: db.prepare(`SELECT * FROM ai_chats WHERE date = ? ORDER BY id DESC`).all(date).map(chatOut) };
});
route('POST', '/api/day/:date/chats', ({ date }, body) => {
  if (!isDate(date)) throw httpErr(400, 'bad date');
  const { json, title } = cleanChat(body);
  return chatOut(db.prepare(`INSERT INTO ai_chats (date, title, msgs, revision) VALUES (?, ?, ?, ?) RETURNING *`).get(date, title, json, randomUUID()));
});
route('PUT', '/api/chats/:id', ({ id }, body) => {
  const { json, title } = cleanChat(body);
  const revision = typeof body.revision === 'string' ? body.revision : null;
  const r = db.prepare(`UPDATE ai_chats SET msgs = ?, title = ?, revision = ?, updated_at = datetime('now','localtime')
    WHERE id = ? AND revision = ? RETURNING *`).get(json, title, randomUUID(), id, revision);
  if (r) return chatOut(r);
  if (!db.prepare(`SELECT 1 FROM ai_chats WHERE id = ?`).get(id)) throw httpErr(404, '대화를 찾을 수 없어요.');
  throw httpErr(409, '다른 창에서 이 대화가 바뀌었어요.');
});
route('DELETE', '/api/chats/:id', ({ id }) => {
  db.prepare(`DELETE FROM ai_chats WHERE id = ?`).run(id);
  return { ok: true };
});

/** 단어장: 표시한 단어를 원형(없으면 표기형) 기준으로 묶는다 */
route('GET', '/api/vocab', () => {
  const rows = db.prepare(`
    SELECT w.sentence_id AS sid, w.idx, w.surface, w.lemma, w.gender, w.gloss, w.note, w.tags, w.updated_at, s.date
    FROM words w JOIN sentences s ON s.id = w.sentence_id
    WHERE w.gloss <> '' AND w.novocab = 0 -- 뜻 없이 성별·태그·메모만 단 단어는 단어장에 안 넣음
    ORDER BY s.date, s.pos, w.idx`).all();
  const groups = new Map();
  const sids = new Set();
  for (const r of rows) {
    const key = r.lemma || r.surface, fk = foldKey(L, key);
    let g = groups.get(fk);
    if (!g) groups.set(fk, (g = { key, forms: [], genders: [], glosses: [], notes: [], tags: [], occ: [], first: r.date, last: r.date, updated: r.updated_at }));
    const add = (arr, v) => { if (v && !arr.includes(v)) arr.push(v); };
    add(g.forms, r.surface); add(g.genders, r.gender); add(g.glosses, r.gloss); add(g.notes, r.note);
    for (const t of r.tags ? r.tags.split(',') : []) add(g.tags, t);
    g.last = r.date;
    if (r.updated_at > g.updated) g.updated = r.updated_at;
    g.occ.push({ sid: r.sid, idx: r.idx, gloss: r.gloss, note: r.note });
    sids.add(r.sid);
  }
  // 구: 같은 글자끼리 묶음. 등장 = 그 단어들이 그대로 이어 나온 문장 수
  const pgroups = new Map();
  for (const r of db.prepare(`
    SELECT p.sentence_id AS sid, p.a, p.b, p.surface, p.gloss, p.note, p.tags, p.updated_at, s.date
    FROM phrases p JOIN sentences s ON s.id = p.sentence_id
    WHERE p.gloss <> '' AND p.vocab = 1 -- 구는 단어장에 넣기로 고른 것만 (뜻 없는 구는 안 넣음)
    ORDER BY s.date, s.pos, p.a`).all()) {
    let g = pgroups.get(foldKey(L, r.surface));
    if (!g) pgroups.set(foldKey(L, r.surface), (g = { key: r.surface, phrase: true, forms: [r.surface], genders: [], glosses: [], notes: [], tags: [], occ: [], first: r.date, last: r.date, updated: r.updated_at }));
    if (r.gloss && !g.glosses.includes(r.gloss)) g.glosses.push(r.gloss);
    if (r.note && !g.notes.includes(r.note)) g.notes.push(r.note);
    for (const t of tagList(r.tags)) if (!g.tags.includes(t)) g.tags.push(t);
    g.last = r.date;
    if (r.updated_at > g.updated) g.updated = r.updated_at;
    g.occ.push({ sid: r.sid, idx: r.a, b: r.b, gloss: r.gloss, note: r.note });
    sids.add(r.sid);
  }
  const byForm = new Map();
  for (const g of groups.values()) {
    g.seen = 0;
    for (const form of new Set(g.forms.map((f) => foldKey(L, f)))) {
      if (!byForm.has(form)) byForm.set(form, []);
      byForm.get(form).push(g);
    }
  }
  const phraseRoot = { next: new Map() };
  for (const g of pgroups.values()) {
    g.seen = 0;
    let node = phraseRoot;
    for (const word of foldKey(L, g.key).split(' ')) {
      if (!node.next.has(word)) node.next.set(word, { next: new Map() });
      node = node.next.get(word);
    }
    node.group = g;
  }
  // 전체 기록을 한 번만 훑고, 같은 문장의 여러 등장과 표기형은 한 번으로 셈.
  if (byForm.size || phraseRoot.next.size) {
    for (const { hi } of db.prepare(`SELECT hi FROM sentences`).all()) {
      const words = wordsOf(hi).map((t) => foldKey(L, t.text));
      const seen = new Set();
      for (let i = 0; i < words.length; i++) {
        for (const g of byForm.get(words[i]) || []) seen.add(g);
        let node = phraseRoot;
        for (let j = i; j < words.length; j++) {
          node = node.next.get(words[j]);
          if (!node) break;
          if (node.group) seen.add(node.group);
        }
      }
      for (const g of seen) g.seen++;
    }
  }

  // 뜻별로 묶어서 보냄: 줄에는 많이 쓴 뜻 몇 개만, 펼치면 뜻마다 그 메모와 예문
  for (const g of [...groups.values(), ...pgroups.values()]) {
    g.senses = sensesOf(g.occ).map(({ gloss, n, notes, at }) => ({ gloss, n, notes, occ: at }));
    g.glosses = g.senses.map((s) => s.gloss);
    for (const o of g.occ) { delete o.gloss; delete o.note; }
  }

  const sentences = {};
  for (const sid of sids) {
    const s = Q.get.get(sid);
    sentences[sid] = { id: s.id, date: s.date, pos: s.pos, hi: s.hi, ko: s.ko, words: Q.words.all(sid).map((w) => ({ ...w })) };
  }
  const n = groups.size + pgroups.size;
  return { items: [...groups.values(), ...pgroups.values()], sentences, mine: mine().map((id) => ({ id, n: id === L.id ? n : vocabCountOf(id) })) };
});

route('PUT', '/api/pron', (_, body) => {
  if (typeof body.surface !== 'string' || (body.rom != null && typeof body.rom !== 'string')) throw httpErr(400, '발음 값을 확인해 주세요.');
  const surface = cut(String(body.surface || '').trim(), LIM.gloss);
  const rom = cut(String(body.rom || '').trim(), LIM.rom);
  if (!surface) throw httpErr(400, 'surface 없음');
  rom ? Q.pronSet.run(surface, rom) : Q.pronDel.run(surface); // 빈 값 = 자동 변환으로 되돌림
  return { pron: pronMap() };
});

route('GET', '/api/lookup', (_, __, url) => ({
  items: (L.fold ? Q.lookupFold : Q.lookup).all(url.searchParams.get('w') || '', Number(url.searchParams.get('sid') || 0), Number(url.searchParams.get('idx') ?? -1)).map((r) => ({ ...r })),
}));

route('GET', '/api/search', (_, __, url) => {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return { items: [] };
  const like = '%' + q.replace(/[!%_]/g, '!$&') + '%';
  const rows = db.prepare(`
    SELECT id, date, pos, ko, hi, note FROM sentences
    WHERE hi LIKE ? ESCAPE '!' OR ko LIKE ? ESCAPE '!' OR note LIKE ? ESCAPE '!'
       OR id IN (SELECT sentence_id FROM words WHERE gloss LIKE ? ESCAPE '!' OR note LIKE ? ESCAPE '!' OR lemma LIKE ? ESCAPE '!' OR tags LIKE ? ESCAPE '!')
       OR id IN (SELECT sentence_id FROM phrases WHERE gloss LIKE ? ESCAPE '!' OR note LIKE ? ESCAPE '!' OR tags LIKE ? ESCAPE '!')
    ORDER BY date DESC, pos LIMIT 300`).all(like, like, like, like, like, like, like, like, like, like);
  const needle = q.toLowerCase();
  function annotations(s) {
    const words = Q.words.all(s.id);
    const phrases = Q.phrases.all(s.id);
    const matches = [];
    const add = (label, text) => {
      if (matches.length < 2 && text?.toLowerCase().includes(needle) && !matches.some((m) => m.label === label && m.text === text)) {
        matches.push({ label, text });
      }
    };
    for (const w of words) {
      const tags = tagList(w.tags);
      const found = tags.filter((tag) => tag.toLowerCase().includes(needle));
      for (const tag of found.length ? found : [w.tags]) add('태그', tag);
    }
    for (const p of phrases) {
      for (const tag of tagList(p.tags).filter((t) => t.toLowerCase().includes(needle))) add('태그', tag);
      add('구 뜻', p.gloss);
      add('구 메모', p.note);
    }
    for (const w of words) {
      add('단어 뜻', w.gloss);
      add('단어 메모', w.note);
      add('원형', w.lemma);
    }
    return { ...s, words, matches };
  }
  // 메모는 저장 형식([[글자|문장:단어]])이 아니라 보이는 글자로 다시 확인 → "12" 검색에 칩 속 번호가 걸리지 않게
  const hit = (t) => String(t || '').toLowerCase().includes(needle);
  return { items: rows.map(annotations).filter((s) => s.matches.length || hit(s.hi) || hit(s.ko) || hit(noteToPlain(s.note))) };
});

// 생성 요청 시점의 문장을 인쇄 창에 전달. 도중에 앱 언어·기록을 바꿔도 같은 내용으로 출력.
route('GET', '/api/pdf/input/:id', ({ id }) => {
  const day = pdfInputs.get(id);
  if (!day) throw httpErr(404, '인쇄할 문장을 찾을 수 없어요.');
  return day;
}, { free: true, anyLang: true });
route('POST', '/api/pdf/:date', async ({ date }, body) => {
  if (!isDate(date)) throw httpErr(400, 'bad date');
  const out = await queuePdf(L, getDay(date, { forPrint: true }), body.opts || {});
  if (body.open !== false) openPath(out);
  return { file: path.relative(ROOT, out) };
});

route('POST', '/api/open-folder', () => { openPath(PDF_DIR); return { ok: true }; });

route('GET', '/api/export', () => exportAll());

// ───────────────────────── 백업 · 불러오기
// 백업: 지금 DB를 파일 하나(.db)로 내려받음. 불러오기: 그 파일로 통째로 교체 (교체 전 지금 데이터는 data/backups에 보관)
const MAX_BODY = 200 * 1024 * 1024; // 불러오기 파일
const MAX_JSON = 2 * 1024 * 1024;    // 그 밖의 요청 (표시 코드 전체도 넉넉히 들어감)
const sqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** DB 내용 요약 (불러오기 확인 창에 보여줄 것) */
function summarize(d) {
  const has = (n) => !!d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(n);
  if (!has('sentences')) return null;
  const s = d.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT date) AS days, MIN(date) AS first, MAX(date) AS last FROM sentences`).get();
  return {
    sentences: s.n, days: s.days, first: s.first, last: s.last,
    words: has('words') ? d.prepare(`SELECT COUNT(*) AS c FROM words`).get().c : 0,
    links: has('links') ? d.prepare(`SELECT COUNT(*) AS c FROM links`).get().c : 0,
  };
}

/** 지금 DB를 file로 복사 (쓰는 중이어도 일관된 사본) */
const snapshot = (file) => { fs.rmSync(file, { force: true }); db.exec(`VACUUM INTO ${sqlStr(file)}`); };

route('GET', '/api/backup', () => {
  const tmp = path.join(DATA, `.backup-${process.pid}.db`);
  try {
    snapshot(tmp);
    return { $download: { buf: fs.readFileSync(tmp), name: `${L.app}-${todayStr()}.db`, type: 'application/vnd.sqlite3' } };
  } finally { fs.rmSync(tmp, { force: true }); }
});

// ?apply=0 → 파일 검사하고 요약만 / ?apply=1 → 실제로 교체
route('POST', '/api/restore', (_, buf, url) => {
  const bad = () => httpErr(400, `${APP_NAME} 백업 파일이 아니거나 손상된 파일이에요.`);
  if (!Buffer.isBuffer(buf) || buf.length < 512 || buf.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0') throw bad();
  const tmp = path.join(DATA, `.restore-${process.pid}.db`);
  fs.writeFileSync(tmp, buf);
  try {
    let incoming;
    const t = new DatabaseSync(tmp);
    try {
      const qc = t.prepare('PRAGMA quick_check').get();
      incoming = Object.values(qc)[0] === 'ok' ? summarize(t) : null;
    } catch { incoming = null; } finally { t.close(); }
    for (const ext of ['-wal', '-shm', '-journal']) fs.rmSync(tmp + ext, { force: true });
    if (!incoming) throw bad();
    const il = backupLang(tmp) || L.id; // 언어가 안 적힌 예전 백업: 문장이 있으면 힌디어, 비었으면 상관없음
    if (il !== L.id) throw httpErr(400, `이 파일은 ${langOf(il)?.name || il} 기록이에요. 왼쪽 위에서 ${langOf(il)?.name || il}로 바꾼 뒤 불러오세요.`);
    if (url.searchParams.get('apply') !== '1') return { incoming, current: summarize(db) };

    // 지금 데이터 보관 → 닫고 → 파일 교체 → 다시 열기 (실패하면 보관본으로 되돌림)
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const kept = path.join(BACKUP_DIR, `before-restore_${stamp()}.db`);
    snapshot(kept);
    db.close();
    const put = (src) => {
      for (const ext of ['-wal', '-shm', '-journal']) fs.rmSync(DB_PATH + ext, { force: true });
      fs.copyFileSync(src, DB_PATH);
      openDb();
    };
    try { put(tmp); }
    catch (e) { log('restore failed, rolling back', e.stack || e); try { db?.close(); } catch {} put(kept); throw httpErr(500, '불러오지 못했어요. 원래 데이터는 그대로예요.'); }
    codeUndos.clear();
    log(`restored backup (${incoming.sentences} sentences), previous data kept at ${path.relative(ROOT, kept)}`);
    return { ok: true, kept: path.relative(ROOT, kept), now: summarize(db) };
  } finally { fs.rmSync(tmp, { force: true }); }
}, { raw: true });

// ───────────────────────── 기기 연동 (구글 드라이브 같은 동기화 폴더)
// 기록 파일(hindi.db)을 동기화 폴더에 두고, 두 컴퓨터가 동시에 고치지 않도록 같은 폴더에 사용 중 표시(DailyHindi.lock)를 둠.
// - 쓰는 동안 30초마다 표시를 새로 씀. 다른 컴퓨터의 표시가 2.5분 안에 새로 쓰였으면 "사용 중"
// - 10분 동안 아무것도 안 하거나 앱을 닫으면 표시를 내려놓고 파일을 닫음 (그때의 파일 지문 hash를 남김)
// - 다른 컴퓨터가 남긴 지문과 내 파일이 다르면 아직 동기화가 안 끝난 것 → "받는 중"으로 기다림
// - 다시 열었을 때 파일이 내가 놓았을 때와 다르면 화면을 새로 불러오게 함 (낡은 화면으로 덮어쓰지 않게)
const LOCK_BEAT = 30 * 1000, LOCK_STALE = 150 * 1000, SYNC_IDLE = 10 * 60 * 1000;
// 개발실 A·B는 같은 컴퓨터라 이름이 같아지므로 기본 이름을 따로 둠
const ME = { id: CFG.machineId, get name() { return CFG.deviceName || (LAB ? '연습 컴퓨터 ' + (LAB_PC ? 'B' : 'A') : os.hostname()); } };
const SYNC = { on: !!CFG.dataDir, dir: CFG.dataDir || null, held: false, myHash: null, fresh: false, lastActive: 0, epoch: 0, other: null, state: 'idle' };
const fileHash = (f) => { try { return createHash('sha1').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } };
/** DB 사본과 그 사본이 가리키는 TTS 파일을 함께 옮김. 먼저 복사를 끝낸 뒤 DB를 교체. */
function copySyncedDb(file, sourceDir, lang, copyDb) {
  const targetDir = path.dirname(file);
  const tmp = path.join(targetDir, `.${lang.db}.${randomUUID()}.tmp`);
  try {
    copyDb(tmp);
    if (sourceDir !== targetDir) copySyncedAudio(tmp, sourceDir, targetDir, lang);
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function copySyncedAudio(file, sourceDir, targetDir, lang) {
  const copy = new DatabaseSync(file);
  try {
    if (!copy.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'audio'`).get()) return;
    const from = audioDir(lang, sourceDir), to = audioDir(lang, targetDir);
    const rename = copy.prepare(`UPDATE audio SET file = ? WHERE file = ?`);
    for (const { file: name } of copy.prepare(`SELECT DISTINCT file FROM audio`).all()) {
      if (!/^[a-z0-9_-]+\.mp3$/.test(name)) continue;
      const source = path.join(from, name);
      if (!fs.statSync(source, { throwIfNoEntry: false })) continue; // 아직 내려오지 않은 파일은 다음 연동 때 다시 확인
      fs.mkdirSync(to, { recursive: true });
      try { fs.copyFileSync(source, path.join(to, name), fs.constants.COPYFILE_EXCL); }
      catch (e) {
        if (e.code === 'ENOENT') continue;
        if (e.code !== 'EEXIST') throw e;
        const buf = fs.readFileSync(source);
        if (buf.equals(fs.readFileSync(path.join(to, name)))) continue;
        // 같은 이름의 다른 파일도 보존. 다음 사본에서도 같은 이름을 재사용.
        const alt = spareAudioName(name, createHash('sha256').update(buf).digest('hex').slice(0, 16));
        const dest = path.join(to, alt);
        if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf, { flag: 'wx' });
        else if (!buf.equals(fs.readFileSync(dest))) throw new Error('같은 이름의 TTS 파일이 있어요.');
        rename.run(alt, name);
      }
    }
  } finally { copy.close(); }
}
const lockPath = () => path.join(SYNC.dir, `${L.app}.lock`); // 언어마다 따로 (한쪽은 힌디어, 다른 쪽은 스페인어를 동시에 써도 됨)
const readLock = () => { try { return JSON.parse(fs.readFileSync(lockPath(), 'utf8')); } catch { return null; } };
const writeLock = (o) => fs.writeFileSync(lockPath(), JSON.stringify({ id: ME.id, name: ME.name, at: Date.now(), ...o }));
/** 동기화 프로그램이 만든 충돌 사본 (예: hindi (1).db, hindi_conflict.db) */
const conflictsOf = (dir) => {
  const base = L.db.replace(/\.db$/, '');
  try { return fs.readdirSync(dir).filter((f) => f.toLowerCase().startsWith(base) && f.endsWith('.db') && f !== L.db); } catch { return []; }
};

function syncInfo() {
  return {
    lang: L.id,
    broken: BROKEN?.reason || null,
    on: SYNC.on, dir: SYNC.dir, local: DATA, state: SYNC.on ? SYNC.state : 'local', me: ME.name, epoch: SYNC.epoch,
    other: SYNC.other && { name: SYNC.other.name, at: SYNC.other.at },
    conflicts: SYNC.on ? conflictsOf(SYNC.dir) : [],
  };
}

/** 기록 파일을 잡아서 엶. 성공하면 null, 못 열면 화면에 보여줄 상태 */
function acquire(force = false) {
  if (!SYNC.on) return null;
  if (!fs.existsSync(SYNC.dir)) { SYNC.state = 'missing'; return syncInfo(); }
  const lk = readLock();
  const other = lk && lk.id !== ME.id ? lk : null;
  SYNC.other = other;
  if (!force && other?.held && Date.now() - other.at < LOCK_STALE) { SYNC.state = 'busy'; return syncInfo(); }
  // 이 언어 파일이 동기화 폴더에 아직 없고 이 컴퓨터에 있으면 옮겨 둠 (연동한 뒤 처음 이 언어를 열 때)
  const local = path.join(DATA, L.db);
  if (!fs.existsSync(DB_PATH) && fs.existsSync(local)) {
    copySyncedDb(DB_PATH, DATA, L, (tmp) => fs.copyFileSync(local, tmp));
    log(`sync: ${L.db}를 동기화 폴더로 옮김`);
  }
  const cur = fileHash(DB_PATH);
  if (!force && other && !other.held && other.hash && cur !== other.hash) { SYNC.state = 'waiting'; return syncInfo(); }
  if (!db && !openSafe()) return { ...syncInfo(), state: 'broken' };
  writeLock({ held: true });
  SYNC.held = true;
  SYNC.state = 'ok';
  SYNC.lastActive = Date.now();
  if (SYNC.myHash && cur !== SYNC.myHash) { SYNC.fresh = true; SYNC.epoch++; codeUndos.clear(); } // 그 사이 다른 컴퓨터가 고침
  return null;
}

/** 내려놓기: 파일을 닫고 지문을 남김 (다른 컴퓨터가 동기화 완료를 확인할 수 있게) */
function release() {
  if (!SYNC.on || !SYNC.held) return;
  mirrorLocal();
  try { db?.close(); } catch {}
  db = null;
  SYNC.held = false;
  SYNC.state = 'idle';
  SYNC.myHash = fileHash(DB_PATH);
  try { if (readLock()?.id === ME.id) writeLock({ held: false, hash: SYNC.myHash }); } catch (e) { log('lock release failed', e.message); }
}

/** 연동 중에도 이 컴퓨터(data/)에 최신 사본을 둠: 동기화 폴더가 사라지거나 망가져도 여기 남게.
 * 검사를 통과한 사본만 바꿔 넣음 (망가진 파일로 덮어쓰지 않게) */
let mirroredAt = 0;
function mirrorLocal() {
  if (!SYNC.on || !db) return;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    copySyncedDb(path.join(DATA, L.db), path.dirname(DB_PATH), L, (tmp) => {
      snapshot(tmp);
      if (!fileOk(tmp, true)) throw new Error('검사 실패');
    });
    mirroredAt = Date.now();
  } catch (e) { log('sync: 이 컴퓨터 사본 실패', e.message); }
}

/** /api 요청 전: 기록 파일을 쓸 수 있는지. 못 쓰면 423과 함께 보낼 상태 */
function syncGate() {
  if (NEED_PICK) return { ...syncInfo(), state: 'pick' }; // 처음: 언어부터 고르기
  if (!SYNC.on) {
    if (!db && !openSafe()) return { ...syncInfo(), state: 'broken' };
    return null;
  }
  if (!SYNC.held) { const st = acquire(false); if (st) return st; }
  SYNC.lastActive = Date.now();
  if (SYNC.fresh) { SYNC.fresh = false; return { ...syncInfo(), state: 'reload' }; }
  return null;
}

// 30초마다: 쓰는 중이면 표시 새로 쓰기, 10분 쉬었으면 내려놓기, 다른 컴퓨터가 가져갔으면 손 떼기
setInterval(() => {
  if (!SYNC.on || !SYNC.held) return;
  const lk = readLock();
  if (lk && lk.id !== ME.id && lk.held) { // 다른 컴퓨터에서 "여기서 쓰기"를 누름
    try { db?.close(); } catch {}
    db = null; SYNC.held = false; SYNC.state = 'busy'; SYNC.other = lk; SYNC.myHash = null;
    log(`sync: taken over by ${lk.name}`);
    return;
  }
  if (Date.now() - SYNC.lastActive > SYNC_IDLE) { release(); log('sync: idle, released'); return; }
  if (Date.now() - mirroredAt > SYNC_IDLE) mirrorLocal(); // 쓰는 중에도 10분마다 이 컴퓨터 사본
  try { writeLock({ held: true }); } catch (e) { log('lock write failed', e.message); }
}, LOCK_BEAT).unref?.();

/** 고른 폴더 → 실제로 쓸 폴더 (이미 기록 파일이 있거나 이름이 DailyLanguages면 그대로, 아니면 그 안에 DailyLanguages) */
const syncTarget = (p) => (Object.values(LANGS).some((x) => fs.existsSync(path.join(p, x.db))) || [APP_NAME, 'DailyHindi'].includes(path.basename(p)) ? p : path.join(p, APP_NAME));
function summarizeFile(file) {
  if (!fs.existsSync(file)) return null;
  let d;
  try { d = new DatabaseSync(file, { readOnly: true }); return summarize(d); } catch { return null; } finally { try { d?.close(); } catch {} }
}
/** 구글 드라이브 · OneDrive · Dropbox 폴더 찾기 */
function syncCandidates() {
  const out = [];
  const add = (kind, label, p) => { if (p && fs.existsSync(p) && !out.some((c) => c.path === p)) out.push({ kind, label, path: p }); };
  for (const drive of 'DEFGHIJKLMNOPQRSTUVWXYZ') for (const n of ['My Drive', '내 드라이브']) add('gdrive', 'Google Drive', `${drive}:\\${n}`);
  const home = process.env.USERPROFILE || '';
  for (const n of ['My Drive', '내 드라이브']) add('gdrive', 'Google Drive', path.join(home, 'Google Drive', n));
  add('gdrive', 'Google Drive', path.join(home, 'Google Drive'));
  add('onedrive', 'OneDrive', process.env.OneDrive);
  add('dropbox', 'Dropbox', path.join(home, 'Dropbox'));
  return out;
}

// 프로필은 언어 공통. 기기별 파일을 따로 두어 다른 PC의 이름과 사용 시각을 덮어쓰지 않는다.
const profileFile = (dir) => path.join(dir, 'profile.json');
const deviceDir = () => path.join(dbDir(), 'devices');
const deviceFile = () => path.join(deviceDir(), ME.id + '.json');
const deviceTypes = ['desktop', 'laptop', 'other'];
const nicknameOk = s => s === '' || validDisplayName(s, 30);
const photoOk = s => s === '' || (typeof s === 'string' && s.length <= 150000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(s));
function readSmall(file, max) {
  try {
    if (fs.statSync(file).size <= max) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* 아직 내려오지 않은 파일은 다음 조회 때 다시 읽는다 */ }
  return null;
}
function readProfile(dir) {
  const p = readSmall(profileFile(dir), 160000);
  if (p && nicknameOk(p.nickname) && photoOk(p.photo)) return { nickname: p.nickname.trim(), photo: p.photo };
}
function currentProfile() {
  const local = readProfile(DATA);
  const shared = SYNC.on && readProfile(SYNC.dir);
  if (shared && (local?.nickname !== shared.nickname || local?.photo !== shared.photo)) {
    writeAtomic(profileFile(DATA), JSON.stringify(shared));
  }
  return shared || local || { nickname: '', photo: '' };
}
const thisDevice = () => ({ name: ME.name, type: deviceTypes.includes(CFG.deviceType) ? CFG.deviceType : 'desktop', at: Date.now() });
let lastDeviceWrite = 0;
function publishDevice(force = false) {
  if (!SYNC.on || (!force && Date.now() - lastDeviceWrite < 300000)) return;
  try {
    if (!fs.statSync(SYNC.dir, { throwIfNoEntry: false })?.isDirectory()) return;
    if (!fs.existsSync(deviceDir())) fs.mkdirSync(deviceDir());
    writeAtomic(deviceFile(), JSON.stringify(thisDevice()));
    lastDeviceWrite = Date.now();
  } catch (e) { log('device update failed', e.message); }
}
function deviceInfo() {
  const others = [];
  if (SYNC.on && fs.existsSync(deviceDir())) {
    for (const file of fs.readdirSync(deviceDir())) {
      if (!/^[a-f0-9-]{36}\.json$/i.test(file) || file === ME.id + '.json') continue;
      const d = readSmall(path.join(deviceDir(), file), 2048);
      if (d && validDisplayName(d.name, 60) && deviceTypes.includes(d.type) && Number.isSafeInteger(d.at) && d.at > 0 && d.at <= 8640000000000000)
        others.push({ name: d.name, type: d.type, at: d.at });
    }
  }
  return { current: thisDevice(), others: others.sort((a, b) => b.at - a.at), synced: SYNC.on };
}
const common = { free: true, anyLang: true };
let capture = null;
if (LAB) {
  // 조건(언어·화면·크기·확대·모드)마다 마지막 미리보기 하나 → "전체 비교" 뒤에 하나씩 또는 한 번에 기준으로 저장
  const shots = new Map();
  route('POST', '/api/lab/check', async (_, body) => {
    if (NEED_PICK) throw httpErr(400, '먼저 학습 언어를 골라 주세요.');
    if (capture) throw httpErr(409, '다른 화면을 준비하고 있어요. 잠시 후 다시 눌러 주세요.');
    let plan;
    try { plan = checkPlan(body, L.id); } catch (e) { throw httpErr(400, e.message); }
    const dir = path.join(LAB_ROOT, 'baselines');
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw httpErr(400, '기준 폴더를 확인하세요.');
    const file = path.join(dir, plan.key + '.png');
    const image = buf => ({ $binary: { buf, type: 'image/png' } });
    if (body.action === 'before') {
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw httpErr(404, '이 조건으로 저장한 기준이 없어요.');
      return image(fs.readFileSync(file));
    }
    if (body.action === 'save') {
      const shot = shots.get(plan.key);
      if (!shot || shot.id !== body.id || shot.session !== CFG.machineId)
        throw httpErr(409, '미리보기를 다시 만든 뒤 저장하세요.');
      fs.mkdirSync(dir, { recursive: true });
      writeAtomic(file, shot.buf);
      return { ok: true };
    }
    if (body.action !== 'preview') throw httpErr(400, '검수 작업을 선택하세요.');
    const lang = L.id, time = CFG.labTime;
    capture = { path: '/check-' + randomUUID(), theme: plan.theme };
    try {
      const buf = await withRenderBrowser(async cdp => {
        await cdp('Emulation.setDeviceMetricsOverride', {
          width: plan.width, height: plan.height, deviceScaleFactor: plan.scale, mobile: false,
        });
        const url = 'http://127.0.0.1:' + PORT + capture.path + '#' + plan.hash;
        if ((await cdp('Page.navigate', { url })).errorText) throw Error();
        for (;;) {
          const result = await cdp('Runtime.evaluate', { expression: 'document.body?.dataset.checkReady', returnByValue: true });
          if (result.result?.value === 'error') throw Error();
          if (result.result?.value === 'yes') break;
          await sleep(100);
        }
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        return Buffer.from(data, 'base64');
      });
      if (L.id !== lang || time !== CFG.labTime) throw Error();
      const shot = { id: randomUUID(), buf, session: CFG.machineId };
      shots.delete(plan.key);
      shots.set(plan.key, shot);
      while (shots.size > 40) shots.delete(shots.keys().next().value); // 오래된 것부터 (메모리)
      return { $binary: { buf, type: 'image/png', headers: { 'x-lab-shot': shot.id } } };
    } catch { throw httpErr(500, '화면을 만들지 못했어요. Chrome 또는 Edge 설치와 학습 화면을 확인하고 다시 시도하세요.'); }
    finally { capture = null; }
  }, common);
  const store = labStore(LAB_ROOT, DATA, writeAtomic);
  const total = () => langInfo().mine.reduce((sum, row) => sum + row.total, 0);
  function ready() {
    if (capture || pdfJobs.size || inflight > 1) throw httpErr(409, '다른 작업이 끝나면 다시 눌러 주세요.');
    checkLabPaths();
  }
  route('GET', '/api/lab/snapshots', () => ({ items: store.list() }), common);
  route('POST', '/api/lab/save', (_, body) => {
    ready();
    if (SYNC.on) throw httpErr(409, '기기 연동을 끊은 뒤 저장하세요.'); // 연동 중 기록은 연습 드라이브에 있어서 저장 지점에 안 담김
    return store.save(body, total());
  }, common);
  route('POST', '/api/lab/remove', (_, body) => {
    if (body.confirm !== 'remove') throw httpErr(400, '목록에서 지울지 확인해 주세요.');
    checkLabPaths();
    return store.remove(body.id);
  }, common);
  route('GET', '/api/lab', () => {
    const { lang, mine } = langInfo();
    return {
      session: CFG.machineId, nickname: currentProfile().nickname, lang,
      time: minute(studyNow()), fixed: !!CFG.labTime,
      language: lang ? L.name : null, languages: mine.length,
      sentences: mine.reduce((sum, row) => sum + row.total, 0),
      days: db ? Q.days.all().length : 0, synced: SYNC.on, pc: LAB_PC,
    };
  }, common);
  route('POST', '/api/lab/time', (_, { time }) => {
    if (time !== null && !validMinute(time)) throw httpErr(400, '1900~2099년 사이의 올바른 날짜와 시각을 입력해 주세요.');
    writeCfg({ ...CFG, labTime: time });
    CFG.labTime = time;
    setStudyTime(time);
    return { ok: true };
  }, common);
  route('POST', '/api/lab/reset', (_, body) => {
    if (body.confirm !== 'new') throw httpErr(400, '새로 시작할지 확인해 주세요.');
    const now = studyNow();
    let spec;
    if (body.scenario !== undefined) {
      try { spec = plan(body.scenario, now); }
      catch (e) { throw httpErr(400, e.message); }
    }
    ready();
    const previous = path.join(LAB_ROOT, 'previous');
    fs.mkdirSync(previous, { recursive: true });
    const next = fs.mkdtempSync(path.join(LAB_ROOT, 'new-'));
    let config = { machineId: randomUUID(), langs: [], hiddenLangs: [] };
    let settings;
    if (body.restore !== undefined) {
      try {
        ({ config, settings } = store.restore(body.restore, next));
        for (const id of LANG_IDS) {
          const file = path.join(next, LANGS[id].db);
          if (!fs.existsSync(file) && config.lang !== id) continue;
          if (!fileOk(file, true) || fileLang(file) !== id) throw Error('invalid database');
          const check = new DatabaseSync(file);
          try { initSchema(check, LANGS[id]); prepareQueries(check); }
          finally { check.close(); }
        }
      } catch (e) {
        // 새로 만든 임시 복사본만 정리한다. 원본 저장 지점과 현재 기록은 건드리지 않는다.
        fs.rmSync(next, { recursive: true, force: true });
        if (e.status) throw e;
        throw httpErr(400, '저장된 학습 파일을 열 수 없어요. 현재 기록은 그대로예요.');
      }
    } else if (spec) {
      config.labTime = CFG.labTime || null;
      config.guide = body.scenario.preset === 'profile';
      config.langs = spec.langs;
      config.lang = spec.langs[0];
      if (spec.nickname) writeAtomic(profileFile(next), JSON.stringify({ nickname: spec.nickname, photo: '' }));
      try { for (const id of spec.langs) seed(path.join(next, LANGS[id].db), LANGS[id], spec, now, initSchema); }
      catch (e) { // 만들다 실패하면 임시 폴더만 지우고 현재 기록은 그대로
        fs.rmSync(next, { recursive: true, force: true });
        log('개발실 가상 사용자 만들기 실패', e.message);
        throw httpErr(500, '가상 사용자를 만들지 못했어요. 현재 기록은 그대로예요.');
      }
    }
    const archive = path.join(previous, stamp() + '-' + randomUUID());
    try {
      fs.mkdirSync(path.join(next, 'pdf'), { recursive: true });
      writeAtomic(path.join(next, 'config.json'), JSON.stringify(config));
      store.describe(DATA, settings ? '불러오기 전' : spec ? '사용자 교체 전' : '초기화 전', body.settings, total());
    } catch (e) { fs.rmSync(next, { recursive: true, force: true }); throw e; } // 임시 폴더를 남기지 않음
    if (SYNC.on) { // 연동 중이면 내려놓고 끊음 (새 테스트 기록은 이 컴퓨터에만)
      release();
      try { fs.rmSync(deviceFile(), { force: true }); } catch {}
    }
    db?.close();
    db = Q = null;
    try {
      fs.renameSync(DATA, archive);
      try { fs.renameSync(next, DATA); }
      catch (e) { fs.renameSync(archive, DATA); throw e; }
    } catch {
      fs.rmSync(next, { recursive: true, force: true }); // 못 바꾼 새 기록 임시 폴더는 지움 (현재 기록은 제자리)
      if (!NEED_PICK) openSafe();
      throw httpErr(409, '열어 둔 테스트 파일을 닫고 다시 시도해 주세요.');
    }
    for (const key of Object.keys(CFG)) delete CFG[key];
    Object.assign(CFG, config);
    PREFS.reset();
    seedPrefs();
    applyPrefs();
    ME.id = CFG.machineId;
    setStudyTime(CFG.labTime);
    L = LANGS[CFG.lang || LANG_IDS[0]];
    DB_PATH = path.join(DATA, L.db);
    NEED_PICK = !CFG.lang;
    BROKEN = null;
    daysCache.clear();
    codeUndos.clear();
    pdfInputs.clear();
    Object.assign(SYNC, { on: false, dir: null, held: false, myHash: null, fresh: false, other: null, state: 'idle' });
    if (!NEED_PICK) openSafe();
    return { ok: true, settings };
  }, common);
  // 연습 드라이브 비우기: 지우지 않고 sandbox/removed로 옮김
  route('POST', '/api/lab/drive/clear', (_, body) => {
    if (body.confirm !== 'clear') throw httpErr(400, '비울지 확인해 주세요.');
    if (SYNC.on) throw httpErr(409, '이 컴퓨터의 기기 연동을 먼저 끊어 주세요.');
    checkLabPaths();
    // 다른 개발실 컴퓨터가 연결돼 있으면(기기 파일이 남아 있으면) 그대로 둠 — 쉬는 중이라 파일이 닫혀 있어도
    const linked = dir => { try { return fs.readdirSync(path.join(dir, 'devices')).some(f => f.endsWith('.json')); } catch { return false; } };
    if ([LAB_DRIVE, ...fs.readdirSync(LAB_DRIVE).map(f => path.join(LAB_DRIVE, f))].some(linked)) {
      throw httpErr(409, '다른 개발실 컴퓨터가 연결돼 있어요. 그쪽 연동을 끊고 다시 시도하세요.');
    }
    if (fs.readdirSync(LAB_DRIVE).length) {
      const removed = path.join(SANDBOX, 'removed');
      fs.mkdirSync(removed, { recursive: true });
      try { fs.renameSync(LAB_DRIVE, path.join(removed, 'drive-' + stamp())); }
      catch { throw httpErr(409, '다른 개발실 컴퓨터가 쓰는 중이에요. 그쪽 연동을 끊고 다시 시도하세요.'); }
      fs.mkdirSync(LAB_DRIVE, { recursive: true });
    }
    return { ok: true };
  }, common);
  // 컴퓨터 B 창 열기: launch.ps1이 서버(5181)를 켜고 앱 창을 엶 (이미 켜져 있으면 창만)
  if (!LAB_PC && !STAGE) route('POST', '/api/lab/pc-b', () => {
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(ROOT, 'launch.ps1'), '-PcB'],
      { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return { ok: true };
  }, common);
}
route('GET', '/api/profile', () => { publishDevice(); return currentProfile(); }, common);
route('POST', '/api/profile', (_, { nickname, photo }) => {
  if (!nicknameOk(nickname)) throw httpErr(400, '닉네임은 30자 이내로 입력하거나 비워 주세요.');
  if (!photoOk(photo)) throw httpErr(400, '프로필 사진을 확인해 주세요.');
  const profile = { nickname: nickname.trim(), photo };
  if (SYNC.on && !fs.existsSync(SYNC.dir)) throw httpErr(409, '연동 폴더를 찾을 수 없어요. 연결을 확인해 주세요.');
  writeAtomic(profileFile(dbDir()), JSON.stringify(profile));
  if (SYNC.on) writeAtomic(profileFile(DATA), JSON.stringify(profile));
  return profile;
}, common);
route('GET', '/api/devices', deviceInfo, common);
route('POST', '/api/devices', (_, { name, type }) => {
  if (!validDisplayName(name, 60) || !deviceTypes.includes(type)) throw httpErr(400, '기기 이름과 종류를 확인해 주세요.');
  CFG.deviceName = name.trim();
  CFG.deviceType = type;
  writeCfg(CFG);
  publishDevice(true);
  if (SYNC.held && readLock()?.id === ME.id) writeLock({ held: true });
  return deviceInfo();
}, common);
// 개발실은 연습 드라이브 하나만 보여 줌 (실제 Google Drive 등은 찾지도 않음)
const labCandidates = () => [{ kind: 'lab', label: '연습 드라이브', path: LAB_DRIVE }];
route('GET', '/api/sync', () => ({ ...syncInfo(), candidates: SYNC.on ? [] : LAB ? labCandidates() : syncCandidates() }), { free: true });
/** 개발실에서 연습 드라이브 밖으로 연결하려 하면 거절 */
function labSyncOnly(...dirs) {
  if (LAB && !dirs.every(inLabDrive)) throw httpErr(403, '개발실은 연습 드라이브에만 연결해요.');
}

// 폴더 고르기 창 (Windows)
route('POST', '/api/sync/pick', () => new Promise((resolve) => {
  const ps = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    `$d.Description = '${APP_NAME} 기록을 둘 동기화 폴더'`,
    '$d.ShowNewFolderButton = $true',
    "if ($d.ShowDialog($f) -eq 'OK') { $d.SelectedPath }",
  ].join('; ');
  let out = '';
  const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true });
  p.stdout.on('data', (c) => (out += c));
  p.on('close', () => resolve({ path: out.trim() || null }));
  p.on('error', () => resolve({ path: null }));
}), { free: true });

// 고른 폴더 미리보기: 그 폴더의 기록과 지금 기록 비교
route('POST', '/api/sync/preview', (_, body) => {
  const p = String(body.path || '');
  labSyncOnly(p);
  if (!p || !path.isAbsolute(p) || !fs.existsSync(p)) throw httpErr(400, '폴더를 찾을 수 없어요.');
  const target = syncTarget(p);
  labSyncOnly(target);
  return { target, there: summarizeFile(path.join(target, L.db)), here: db ? summarize(db) : summarizeFile(DB_PATH) };
}, { free: true });

// 연결: use='there' 폴더의 기록을 씀 / 'here' 지금 기록을 폴더로 옮김. 바뀌는 쪽은 data/backups에 보관
route('POST', '/api/sync/connect', (_, body) => {
  const p = String(body.path || '');
  labSyncOnly(p);
  if (!p || !path.isAbsolute(p) || !fs.existsSync(p)) throw httpErr(400, '폴더를 찾을 수 없어요.');
  const target = syncTarget(p), file = path.join(target, L.db);
  labSyncOnly(target);
  const useThere = body.use === 'there' && fs.existsSync(file);
  if (useThere && !summarizeFile(file)) throw httpErr(400, '폴더에 있는 기록 파일이 손상됐어요.');
  if (!db) openDb();
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  snapshot(path.join(BACKUP_DIR, `before-sync_${stamp()}.db`)); // 지금 기록 보관
  fs.mkdirSync(target, { recursive: true });
  if (!useThere) {
    if (fs.existsSync(file)) fs.copyFileSync(file, path.join(BACKUP_DIR, `sync-folder-before_${L.app}_${stamp()}.db`));
    copySyncedDb(file, path.dirname(DB_PATH), L, snapshot);
  }
  // 다른 언어: 폴더에 없으면 이 컴퓨터 것을 옮기고, 둘 다 있으면 폴더 것을 쓰되 이 컴퓨터 것은 보관
  for (const x of Object.values(LANGS)) {
    if (x.id === L.id) continue;
    const lf = path.join(DATA, x.db), tf = path.join(target, x.db);
    if (!fs.existsSync(lf)) continue;
    if (!fs.existsSync(tf)) copySyncedDb(tf, DATA, x, (tmp) => fs.copyFileSync(lf, tmp));
    else fs.copyFileSync(lf, path.join(BACKUP_DIR, `before-sync_${x.app}_${stamp()}.db`));
  }
  release();
  try { db?.close(); } catch {}
  db = null;
  Object.assign(SYNC, { on: true, dir: target, held: false, myHash: null, fresh: false, other: null, state: 'idle' });
  DB_PATH = file;
  CFG.dataDir = target; writeCfg(CFG);
  PREFS.connect(); // 이 컴퓨터 설정과 폴더 설정을 이름마다 나중에 바꾼 쪽으로 합쳐 양쪽에
  const localProfile = readProfile(DATA);
  if (localProfile && !fs.existsSync(profileFile(target))) writeAtomic(profileFile(target), JSON.stringify(localProfile));
  currentProfile();
  publishDevice(true);
  discoverSyncedLangs();
  codeUndos.clear();
  acquire(true);
  log(`sync: connected ${target} (${useThere ? 'folder data' : 'this computer data'})`);
  return syncInfo();
}, { free: true });

// 연결 끊기: 지금 기록을 이 컴퓨터(data/hindi.db)로 가져와서 씀 (폴더를 못 찾으면 이 컴퓨터의 예전 기록)
route('POST', '/api/sync/disconnect', () => {
  if (!SYNC.on) return syncInfo();
  const local = path.join(DATA, L.db);
  if (fs.existsSync(SYNC.dir) && fs.existsSync(DB_PATH)) {
    if (!db) acquire(true);
    if (fs.existsSync(local)) { fs.mkdirSync(BACKUP_DIR, { recursive: true }); fs.copyFileSync(local, path.join(BACKUP_DIR, `before-unsync_${L.app}_${stamp()}.db`)); }
    copySyncedDb(local, path.dirname(DB_PATH), L, snapshot);
  }
  // 다른 언어도 동기화 폴더의 마지막 기록을 이 컴퓨터로 (원래 것은 보관)
  if (fs.existsSync(SYNC.dir)) for (const x of Object.values(LANGS)) {
    if (x.id === L.id) continue;
    const sf = path.join(SYNC.dir, x.db), lf = path.join(DATA, x.db);
    if (!fs.existsSync(sf) || !fileOk(sf)) continue;
    if (fs.existsSync(lf)) { fs.mkdirSync(BACKUP_DIR, { recursive: true }); fs.copyFileSync(lf, path.join(BACKUP_DIR, `before-unsync_${x.app}_${stamp()}.db`)); }
    copySyncedDb(lf, SYNC.dir, x, (tmp) => fs.copyFileSync(sf, tmp));
  }
  release();
  try { db?.close(); } catch {}
  db = null;
  currentProfile();
  try { fs.rmSync(deviceFile(), { force: true }); } catch (e) { log('device removal failed', e.message); }
  Object.assign(SYNC, { on: false, dir: null, held: false, myHash: null, other: null, state: 'idle' });
  DB_PATH = local;
  refreshPrefs(true); // 폴더의 마지막 설정을 이 컴퓨터 사본(data/settings.json)에
  delete CFG.dataDir; writeCfg(CFG);
  codeUndos.clear();
  openDb();
  log('sync: disconnected');
  return syncInfo();
}, { free: true });

// 다른 컴퓨터가 쓰는 중이어도 여기서 쓰기 / 기다리지 않고 열기
route('POST', '/api/sync/takeover', () => { acquire(true); return syncInfo(); }, { free: true });
// 앱 창을 닫을 때 (sendBeacon)
// 잠깐 뒤에 놓음: 창을 닫으며 보낸 마지막 저장이 먼저 끝나게 (now=true면 바로)
route('POST', '/api/sync/release', (_, body) => { if (body.now) release(); else setTimeout(release, 1500); return { ok: true }; }, { free: true });
route('POST', '/api/sync/open-folder', () => { if (SYNC.on && fs.existsSync(SYNC.dir)) openPath(SYNC.dir); return { ok: true }; }, { free: true });

// ───────────────────────── 언어
// 지금 언어 · 내 언어(오늘 문장 수·전체 문장 수) · 지원하는 언어 전체(기록 파일이 있는지)
function langInfo() {
  refreshPrefs();
  const today = todayStr();
  return {
    lang: NEED_PICK ? null : L.id,
    start: CFG.startLang || 'last',
    goal: GOAL,
    mine: mine().map((id) => {
      const rows = daysOf(id);
      return { id, today: rows.find((r) => r.date === today)?.n || 0, total: rows.reduce((a, r) => a + r.n, 0) };
    }),
    langs: LANG_IDS.map((id) => ({ id, app: LANGS[id].app, name: LANGS[id].name, glyph: LANGS[id].glyph, has: hasLangDb(id) })),
  };
}
route('GET', '/api/lang', () => langInfo(), { free: true, anyLang: true });
// 화면 설정(테마·예약 시각·로마자 줄·PDF): 화면은 localStorage 사본으로 바로 그리고, 여기서 원본을 맞춤
const screenPrefs = () => Object.fromEntries(Object.entries(PREFS.all()).filter(([k]) => Object.hasOwn(SCREEN_PREFS, k)));
route('GET', '/api/prefs', () => { refreshPrefs(); return { prefs: screenPrefs() }; }, { free: true, anyLang: true });
// set: 바꾼 값 · seed: 이 브라우저에만 있던 예전 값 (아직 없을 때만)
route('POST', '/api/prefs', (_, body) => {
  const set = plainObj(body.set) ? body.set : {}, seed = plainObj(body.seed) ? body.seed : {};
  const keys = [...Object.keys(set), ...Object.keys(seed)];
  if (keys.length > 10 || !keys.every((k) => Object.hasOwn(SCREEN_PREFS, k))) throw httpErr(400, '모르는 설정이에요.');
  if (!Object.entries(set).every(([k, v]) => SCREEN_PREFS[k](v))) throw httpErr(400, '설정 값을 확인해 주세요.');
  for (const [k, v] of Object.entries(set)) PREFS.set(k, v);
  if (Object.entries(seed).map(([k, v]) => PREFS.seed(k, v)).some(Boolean)) PREFS.save(); // 틀린 예전 값은 건너뜀
  return { prefs: screenPrefs() };
}, { free: true, anyLang: true });
// 언어 바꾸기: 지금 기록 파일을 닫고(기기 연동 중이면 사용 중 표시도 내려놓고) 그 언어 파일을 엶
route('POST', '/api/lang', (_, body) => {
  const id = String(body.lang || '');
  if (!LANGS[id]) throw httpErr(400, '모르는 언어예요.');
  if (body.first === true) {
    if (!NEED_PICK) throw httpErr(409, '다른 창에서 언어를 선택했어요. 새로고침해 주세요.');
    const nickname = typeof body.nickname === 'string' ? body.nickname.trim() : '';
    if (!nicknameOk(nickname)) throw httpErr(400, '별명은 30자까지 입력할 수 있어요.');
    if (nickname && !SYNC.on && !readProfile(DATA)?.nickname)
      writeAtomic(profileFile(DATA), JSON.stringify({ nickname, photo: readProfile(DATA)?.photo || '' }));
    CFG.guide = true;
  }
  addMine(id); // 처음 고르기·언어 추가도 이 길
  if (id === L.id && !NEED_PICK) return { lang: L.id };
  NEED_PICK = false;
  release();
  try { db?.close(); } catch {}
  db = null;
  L = LANGS[id];
  CFG.lang = id; writeCfg(CFG);
  DB_PATH = path.join(SYNC.on ? SYNC.dir : DATA, L.db);
  Object.assign(SYNC, { held: false, myHash: null, fresh: false, other: null, state: 'idle' });
  BROKEN = null;
  codeUndos.clear();
  if (!SYNC.on) openSafe();
  log(`language: ${L.app}`);
  return { lang: L.id };
}, { free: true, anyLang: true });
// 내 언어에서 빼기: 메뉴·설정에서만 안 보임 (기록 파일은 그대로, 다시 추가하면 이어서). 지금 언어는 못 뺌
route('POST', '/api/lang/remove', (_, body) => {
  const id = String(body.lang || '');
  if (!LANGS[id]) throw httpErr(400, '모르는 언어예요.');
  if (id === L.id && !NEED_PICK) throw httpErr(400, '지금 언어는 뺄 수 없어요.');
  CFG.langs = CFG.langs.filter((x) => x !== id);
  writeCfg(CFG);
  PREFS.update({ // → applyPrefs가 CFG에
    hiddenLangs: CFG.hiddenLangs.includes(id) ? CFG.hiddenLangs : [...CFG.hiddenLangs, id],
    ...(CFG.startLang === id ? { startLang: 'last' } : {}),
  });
  log(`language removed from list: ${LANGS[id].app}`);
  return langInfo();
}, { free: true, anyLang: true });
// 시작 언어: 'last'(마지막으로 쓴 언어) 또는 내 언어 id
route('POST', '/api/lang/start', (_, body) => {
  const v = String(body.start || 'last');
  if (v !== 'last' && !mine().includes(v)) throw httpErr(400, '모르는 언어예요.');
  PREFS.set('startLang', v); // → applyPrefs가 CFG에
  return { start: CFG.startLang || 'last' };
}, { free: true, anyLang: true });

// ───────────────────────── ChatGPT 연결 (chatgpt.mjs)
// 언어·기록 파일과 상관없음 (free, anyLang). 토큰은 화면으로 안 보냄
// 금고: ChatGPT 토큰·Azure 키를 파일에 암호화해서 씀 (secret.mjs)
const VAULT = LAB ? null : createVault({ dir: DATA, log });
const GPT = LAB ? null : createChatGPT({ dir: DATA, appName: APP_NAME, vault: VAULT, log });
const aiRoute = (method, pattern, handler) => route(method, pattern, async (...a) => {
  try { return await handler(...a); } catch (e) { if (e instanceof AiError) throw httpErr(e.status, e.message); throw e; }
}, { free: true, anyLang: true });
aiRoute('GET', '/api/ai', () => LAB ? { connected: false } : GPT.status());
aiRoute('POST', '/api/ai/login', (_, body) => GPT.loginStart(PORT, { open: body.open === true }));
aiRoute('POST', '/api/ai/logout', () => GPT.logout());
aiRoute('POST', '/api/ai/welcomed', () => GPT.welcomed());
aiRoute('GET', '/api/ai/models', async () => ({ models: await GPT.models(), model: await GPT.pickModel(), effort: GPT.status().effort }));
aiRoute('PUT', '/api/ai/model', (_, body) => GPT.setModel(body.model));
aiRoute('PUT', '/api/ai/effort', (_, body) => GPT.setEffort(body.effort));
// 질문 남용 막기: 화면 버그로 요청이 끝없이 반복되거나 화면에 남의 코드가 끼어들어도 요금제 사용량을 다 쓰지 못하게
// 동시에 답 받는 건 AI_LIMIT.streams개, 1분에 AI_LIMIT.perMin번까지 (사람이 쓰는 속도로는 닿지 않음)
const AI_LIMIT = { streams: 3, perMin: 20 };
const aiUse = { active: 0, recent: [] };
function aiAdmit() {
  const now = Date.now();
  aiUse.recent = aiUse.recent.filter((t) => now - t < 60000);
  if (aiUse.active >= AI_LIMIT.streams) throw httpErr(429, '이미 답을 받는 중이에요. 끝난 뒤 다시 보내 주세요.');
  if (aiUse.recent.length >= AI_LIMIT.perMin) { log('ChatGPT 요청이 너무 잦아 막음'); throw httpErr(429, '요청이 너무 잦아요. 1분 뒤 다시 해 주세요.'); }
  aiUse.recent.push(now);
}
// 질문: 화면이 만든 문맥(instructions)과 대화(input). 답은 한 줄에 하나씩 JSON 조각으로 ({ d } … { done } 또는 { error, code })
aiRoute('POST', '/api/ai/chat', (_, body) => {
  const { instructions, input } = body;
  const okMsg = (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.length <= 60000;
  if (typeof instructions !== 'string' || instructions.length > 200000) throw httpErr(400, '문맥이 너무 길어요.');
  if (!Array.isArray(input) || !input.length || input.length > 120 || !input.every(okMsg) || input.at(-1).role !== 'user' || !input.at(-1).text.trim())
    throw httpErr(400, '질문을 확인해 주세요.');
  aiAdmit();
  aiUse.active++;
  return {
    $stream: async (send, signal) => {
      try { const r = await GPT.chat({ instructions, input }, (d) => send({ d }), signal); send({ done: true, model: r.model }); }
      finally { aiUse.active--; }
    },
  };
});
// ───────────────────────── 소리 (tts.mjs)
// 기록 파일과 상관없음 (free). 언어는 지금 언어 또는 보낸 lang. 키는 화면으로 안 보냄
const TTS = createTTS({ dir: DATA, vault: VAULT, log, lab: LAB, shared: PREFS });
PREFS.save(); // 예전 설정에서 옮겨 온 값을 settings.json에 (이미 같으면 안 씀)
const ttsLang = (v) => LANGS[v] || L;
const ttsRoute = (method, pattern, handler) => route(method, pattern, async (...a) => {
  try { return await handler(...a); } catch (e) { if (e instanceof TtsError) throw httpErr(e.status, e.message); throw e; }
}, { free: true, anyLang: true });
ttsRoute('GET', '/api/tts', (_, __, url) => (refreshPrefs(), { ...TTS.status(ttsLang(url.searchParams.get('lang'))), cache: TTS.cacheInfo(), lab: LAB }));
ttsRoute('PUT', '/api/tts', (_, body) => TTS.setSettings(body, ttsLang(body.lang)));
ttsRoute('GET', '/api/tts/voices', async (_, __, url) => ({ voices: await TTS.voices(ttsLang(url.searchParams.get('lang'))) }));
ttsRoute('DELETE', '/api/tts/cache', () => TTS.clearCache());
// Azure 연결: { region, key, lang } → 확인되면 저장 + 그 언어 음성 목록 / 끊기
ttsRoute('POST', '/api/tts/azure', (_, body) => TTS.connectAzure(body, ttsLang(body.lang)));
ttsRoute('DELETE', '/api/tts/azure', (_, __, url) => TTS.disconnectAzure(ttsLang(url.searchParams.get('lang'))));
// 읽기: { text, lang?, provider? } → MP3 (화면이 받아서 재생하고 이 창에서 다시 씀)
ttsRoute('POST', '/api/tts/speak', async (_, body) => {
  const { buf, cached } = await TTS.speak(body.text, ttsLang(body.lang), { provider: body.provider, voice: body.voice || 'f' });
  return { $binary: { buf, type: 'audio/mpeg', headers: { 'x-tts-cached': cached ? '1' : '0' } } };
});

// ───────────────────────── 문장 소리 파일 (audio.mjs: 이름·태그)
// 파일: 기록 파일 옆 audio/<앱 이름>/261203-1_hi_f_mujhe-subah-ki-chaay.mp3 (기기 연동이면 연동 폴더 안 → 다른 컴퓨터도 그대로 씀)
// 캐시(tts-cache)와 달리 지우기 전까지 남음. 백업(.db)에는 안 들어감 (기록에는 이름만, 없어졌으면 다시 만들면 됨)
const VOICES = ['m', 'f', 'g']; // m·f: Azure 남성·여성, g: Google 번역
const audioDir = (lang = L, dir = path.dirname(DB_PATH)) => path.join(dir, 'audio', lang.app);
const spareAudioName = (name, suffix = randomUUID()) => `${name.slice(0, -4)}-${suffix}.mp3`;
const speakerName = (v) => String(v).replace(/^[a-z]{2,3}-[A-Z]{2}-/, '').replace(/Neural$/, '').replace(/(?<=[a-z])(?=Multilingual)/, ' ');

/** 임시 이름(.이름.part)에 다 쓴 뒤 제 이름으로 바꿈 → 쓰다 꺼져도 깨진 MP3가 정상 이름으로 남지 않음. 같은 이름이 있으면 EEXIST */
function placeAudio(dir, name, write) {
  const dest = path.join(dir, name), tmp = path.join(dir, `.${name}.${process.pid}.part`);
  try {
    write(tmp);
    if (fs.existsSync(dest)) throw Object.assign(new Error(`이미 있는 파일: ${name}`), { code: 'EEXIST' });
    fs.renameSync(tmp, dest);
  } finally { fs.rmSync(tmp, { force: true }); }
}
/** 꺼지면서 남은 임시 파일(.part) 정리 (한 시간 넘은 것만 — 지금 쓰는 중인 것은 건드리지 않게) */
function cleanPartials(dir) {
  let list = [];
  try { list = fs.readdirSync(dir).filter((f) => f.startsWith('.') && f.endsWith('.part')); } catch { return; }
  for (const f of list) try { if (Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 3600e3) fs.rmSync(path.join(dir, f), { force: true }); } catch {}
}

function cleanAudioFile(dir, file) {
  try {
    if (!Q.audioNamed.get(file)) fs.rmSync(path.join(dir, file), { force: true });
  } catch (e) { log('남은 소리 파일 정리 실패', file, e.message); }
}

function moveAudioFile(dir, row, name) {
  if (row.file === name || Q.audioNamed.get(name)) return;
  const source = row.file;
  try {
    placeAudio(dir, name, (tmp) => fs.copyFileSync(path.join(dir, source), tmp));
    try { Q.audioName.run(name, row.sentence_id, row.voice); }
    catch (e) { cleanAudioFile(dir, name); throw e; }
    row.file = name;
    cleanAudioFile(dir, source);
  } catch (e) {
    if (e.code !== 'EEXIST') log('소리 파일 이름 바꾸기 실패', source, e.message);
  }
}

/** 파일이 아직 동기화되지 않았으면 목록에서만 가림. 순서가 바뀌면 파일 이름도 맞춤. */
function audioOf(sents, pron = pronMap()) {
  if (!sents.length) return {};
  const byId = new Map(sents.map((s) => [s.id, s]));
  const dir = audioDir();
  const rows = Q.audioFor.all(JSON.stringify([...byId.keys()])).filter((a) => fs.existsSync(path.join(dir, a.file)));
  const moves = rows.map((a) => {
    const s = byId.get(a.sentence_id);
    return { a, want: fileNameOf({ date: s.date, pos: s.pos, voice: a.voice, text: a.text }, L, pron) };
  }).filter(({ a, want }) => a.file !== want);
  const moving = new Set(moves.map(({ a }) => a.file));
  // 두 이름을 맞바꾸는 경우 먼저 빈 이름에 보관한 뒤 최종 이름으로 옮김.
  for (const { a, want } of moves) if (moving.has(want)) moveAudioFile(dir, a, spareAudioName(a.file));
  for (const { a, want } of moves) moveAudioFile(dir, a, want);

  const out = {};
  for (const a of rows) {
    const s = byId.get(a.sentence_id);
    (out[a.sentence_id] ||= {})[a.voice] = { file: a.file, bytes: a.bytes, speaker: speakerName(a.speaker), changed: cleanText(s.hi) !== a.text, at: a.created_at };
  }
  return out;
}

/** 다른 언어 기록 파일을 읽기 전용으로 잠깐 열어 fn(d, lang) (제목 옆 언어 메뉴의 개수). 파일이 없으면 0, 못 읽으면 null */
function peekLang(id, fn) {
  const lang = LANGS[id], file = path.join(path.dirname(DB_PATH), lang.db);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.size) return 0;
  let d;
  try {
    d = new DatabaseSync(file, { readOnly: true });
    return fn(d, lang);
  } catch { return null; } finally { try { d?.close(); } catch {} }
}
/** 다른 언어의 TTS 파일 수: 기록에 있고 파일도 있는 것 (/api/audio의 files와 같은 셈) */
const audioCountOf = (id) => peekLang(id, (d, lang) => {
  const dir = audioDir(lang);
  return d.prepare('SELECT a.file FROM audio a JOIN sentences s ON s.id = a.sentence_id').all().filter((a) => fs.existsSync(path.join(dir, a.file))).length;
});
/** 다른 언어의 단어장 항목 수: /api/vocab과 같은 묶음 (단어는 원형, 구는 글자, 대소문자는 언어대로) */
const vocabCountOf = (id) => peekLang(id, (d, lang) => {
  const keys = new Set();
  for (const r of d.prepare(`SELECT w.surface, w.lemma FROM words w JOIN sentences s ON s.id = w.sentence_id WHERE w.gloss <> '' AND w.novocab = 0`).all()) keys.add('w' + foldKey(lang, r.lemma || r.surface));
  for (const r of d.prepare(`SELECT p.surface FROM phrases p JOIN sentences s ON s.id = p.sentence_id WHERE p.gloss <> '' AND p.vocab = 1`).all()) keys.add('p' + foldKey(lang, r.surface));
  return keys.size;
});

/** 문장 하나의 소리 파일 지우기 (voice 없으면 둘 다) */
function dropAudio(sid, voice) {
  for (const v of voice ? [voice] : VOICES) {
    const a = Q.audioOne.get(sid, v);
    if (!a) continue;
    fs.rmSync(path.join(audioDir(), a.file), { force: true });
    Q.audioDel.run(sid, v);
  }
}

// 관리 화면에서 지운 TTS 파일은 바로 없애지 않고 휴지통(audio/.trash/<앱 이름>/<묶음>/)으로 → 되돌리기. 7일 지나면 비움
// (요금을 내고 만든 파일이라 실수로 지워도 살릴 수 있게)
const trashRoot = () => path.join(path.dirname(DB_PATH), 'audio', '.trash', L.app);
function emptyOldTrash() {
  let list = [];
  try { list = fs.readdirSync(trashRoot()); } catch { return; }
  for (const d of list) {
    const p = path.join(trashRoot(), d);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 7 * 864e5) fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
}
/**
 * 휴지통으로: 파일을 먼저 다 옮기고, 다 옮긴 뒤에만 기록에서 지움 (되돌리기 목록 rows.json도 그때).
 * 중간에 못 옮기면(동기화 프로그램이 파일을 잠금 등) 이미 옮긴 것을 제자리로 돌려놓고 아무것도 안 지움.
 * 제자리로도 못 돌린 파일만 휴지통에 남기고 되돌리기 목록을 만들어 둠 (7일 뒤 사라지기 전에 살릴 수 있게)
 */
function trashAudio(items) {
  const id = `${Date.now().toString(36)}${randomUUID().slice(0, 6)}`.replace(/[^a-z0-9]/g, '');
  const dir = path.join(trashRoot(), id), src = audioDir();
  const rows = [], gone = []; // gone: 기록만 있고 파일이 이미 없는 것
  for (const it of items) {
    for (const v of VOICES.includes(it?.voice) ? [it.voice] : VOICES) {
      const a = Q.audioOne.get(Number(it?.id), v);
      if (a) (fs.existsSync(path.join(src, a.file)) ? rows : gone).push(a);
    }
  }
  const moved = [];
  let fail = null;
  for (const a of rows) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.renameSync(path.join(src, a.file), path.join(dir, a.file));
      moved.push(a);
    } catch (e) { fail = e; break; }
  }
  const forget = (list) => tx(() => { for (const a of list) Q.audioDel.run(a.sentence_id, a.voice); });
  const keepUndo = (list) => { if (list.length) fs.writeFileSync(path.join(dir, 'rows.json'), JSON.stringify(list)); };
  if (fail) {
    log('TTS 파일을 휴지통으로 못 옮김', fail.message);
    const stuck = moved.filter((a) => {
      try { fs.renameSync(path.join(dir, a.file), path.join(src, a.file)); return false; } catch { return true; }
    });
    keepUndo(stuck);
    forget(stuck);
    if (!stuck.length) try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    const msg = 'TTS 파일을 옮기지 못했어요. 다른 프로그램(동기화 등)이 쓰는 중일 수 있어요.';
    if (!stuck.length) throw httpErr(409, `${msg} 아무것도 지우지 않았어요.`);
    return { n: stuck.length, undo: id, error: msg };
  }
  keepUndo(moved);
  forget([...moved, ...gone]);
  emptyOldTrash();
  return moved.length ? { n: moved.length, undo: id } : { n: 0 };
}
function restoreAudio(id) {
  if (!/^[a-z0-9]{6,40}$/.test(String(id))) throw httpErr(400, '되돌릴 묶음을 확인해 주세요.');
  const dir = path.join(trashRoot(), id);
  let rows;
  try { rows = JSON.parse(fs.readFileSync(path.join(dir, 'rows.json'), 'utf8')); } catch { throw httpErr(404, '되돌릴 파일이 없어요.'); }
  let n = 0;
  const target = audioDir(), pron = pronMap();
  for (const a of rows) {
    const src = path.join(dir, a.file), s = Q.get.get(a.sentence_id);
    // 문장이 지워졌거나 그사이 새로 만들었으면 건너뜀
    if (!s || Q.audioOne.get(a.sentence_id, a.voice) || !fs.existsSync(src)) continue;
    fs.mkdirSync(target, { recursive: true });
    const want = fileNameOf({ date: s.date, pos: s.pos, voice: a.voice, text: a.text }, L, pron);
    const name = availableAudioName(target, want);
    placeAudio(target, name, (tmp) => fs.copyFileSync(src, tmp));
    try { Q.audioPut.run(a.sentence_id, a.voice, name, a.speaker, a.rate, a.text, a.bytes); }
    catch (e) { cleanAudioFile(target, name); throw e; }
    n++;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { n };
}

const availableAudioName = (dir, want) => Q.audioNamed.get(want) || fs.existsSync(path.join(dir, want)) ? spareAudioName(want) : want;

/** 문장 소리 만들기 (보관함은 안 씀) → 파일 + 기록 */
async function makeAudio(sid, voice) {
  if (!voice) throw httpErr(400, '설정에서 TTS 엔진을 Azure나 Google 번역으로 골라 주세요.');
  if (!VOICES.includes(voice)) throw httpErr(400, '음성을 확인해 주세요.');
  const s = Q.get.get(sid);
  if (!s) throw httpErr(404, '문장을 찾을 수 없어요.');
  const text = cleanText(s.hi);
  if (!text) throw httpErr(400, '문장이 비어 있어요.');
  const google = voice === 'g';
  if (!google && !TTS.status(L).azure.connected) throw httpErr(400, '설정에서 Azure TTS를 먼저 연결해 주세요.');
  const record = db;
  let r;
  try { r = await TTS.speak(text, L, { provider: google ? 'google' : 'azure', voice, keep: false }); }
  catch (e) { if (e instanceof TtsError) throw httpErr(e.status, e.message); throw e; }
  // 언어 전환·연동·복원 중에 다른 기록에 같은 문장 번호로 쓰지 않음.
  if (db !== record) throw httpErr(409, '기록이 바뀌어 저장하지 않았어요.');
  const now = Q.get.get(sid);
  if (!now) throw httpErr(404, '문장이 지워졌어요.');
  const dir = audioDir();
  fs.mkdirSync(dir, { recursive: true });
  const want = fileNameOf({ date: now.date, pos: now.pos, voice, text }, L, pronMap());
  const name = availableAudioName(dir, want);
  const buf = withId3(r.buf, {
    title: text, artist: google ? 'Google 번역' : `${speakerName(r.voice)} (Azure)`, album: `${L.app} ${now.date}`,
    track: now.pos, year: now.date.slice(0, 4), comment: now.ko, lang: L.id,
  });
  const old = Q.audioOne.get(sid, voice);
  placeAudio(dir, name, (tmp) => fs.writeFileSync(tmp, buf));
  try { Q.audioPut.run(sid, voice, name, google ? 'Google' : r.voice, r.rate, text, buf.length); }
  catch (e) { cleanAudioFile(dir, name); throw e; }
  if (old) cleanAudioFile(dir, old.file);
  return audioOf([now])[sid] || {};
}

route('POST', '/api/audio/restore', (_, body) => restoreAudio(body?.undo)); // :id 보다 먼저
route('POST', '/api/audio/open', () => { fs.mkdirSync(audioDir(), { recursive: true }); openPath(audioDir()); return { ok: true }; }); // :id 보다 먼저
// 만들기: 화면이 문장마다 하나씩 부름 (진행 막대·멈춤). 1분 제한·동시 2개는 tts.mjs가 지킴
route('POST', '/api/audio/:id', async ({ id }, body) => ({ audio: await makeAudio(Number(id), body.voice || TTS.status(L).make), usage: TTS.status(L).usage }));
// 재생(그대로)·받기(?dl=1, 파일 이름으로). 화면의 <audio>가 바로 씀
route('GET', '/api/audio/:id/:voice', ({ id, voice }, _, url) => {
  const a = VOICES.includes(voice) && Q.audioOne.get(Number(id), voice);
  const f = a && path.join(audioDir(), a.file);
  if (!f || !fs.existsSync(f)) throw httpErr(404, '소리 파일이 없어요.');
  const buf = fs.readFileSync(f);
  return url.searchParams.get('dl') ? { $download: { buf, name: a.file, type: 'audio/mpeg' } } : { $binary: { buf, type: 'audio/mpeg' } };
});
// 지우기: { items: [{ id, voice? }] }
route('DELETE', '/api/audio', (_, body) => {
  const items = Array.isArray(body?.items) ? body.items.slice(0, 5000) : [];
  return { ok: true, ...trashAudio(items) };
});
// 관리 화면: 모든 문장 + 소리, 폴더·합계·이번 달 사용량
route('GET', '/api/audio', () => {
  cleanPartials(audioDir());
  const sents = Q.allSents.all();
  const au = audioOf(sents);
  let files = 0, bytes = 0;
  for (const v of Object.values(au)) for (const a of Object.values(v)) { files++; bytes += a.bytes; }
  const st = TTS.status(L);
  const langs = mine().map((id) => ({ id, n: id === L.id ? files : audioCountOf(id) }));
  return { dir: audioDir(), files, bytes, mine: langs, usage: st.usage, connected: st.azure.connected, voices: st.azure.voices, use: st.azure.use, provider: st.provider, make: st.make, sentences: sents.map((s) => ({ ...s, audio: au[s.id] || {} })) };
});

const callbackPage = ({ ok, message }, nonce) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${APP_NAME} · ChatGPT</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:"Pretendard Variable",-apple-system,"Segoe UI","Malgun Gothic",sans-serif;background:Canvas;color:CanvasText}
main{text-align:center;padding:24px}h1{font-size:20px;margin:0 0 8px}p{margin:0;color:GrayText;font-size:14px}</style></head>
<body><main><h1>${esc(message)}</h1><p id="p">${ok ? '이 창은 닫아도 돼요.' : '이 창을 닫고 앱에서 다시 시작해 주세요.'}</p><p><a href="/" id="back" hidden>앱으로 돌아가기</a></p></main>
<script nonce="${nonce}">
// 로그인 창이 따로 열렸으면 닫고, 팝업이 막혀 앱 창에서 바로 넘어왔으면(ai.js가 표시해 둠) 앱으로 돌아감
let inplace=false;try{inplace=sessionStorage.getItem('dh-ai-inplace')==='1';sessionStorage.removeItem('dh-ai-inplace')}catch{}
try{new BroadcastChannel('dh-ai').postMessage('changed')}catch{}
if(inplace){document.getElementById('back').hidden=false;document.getElementById('p').textContent=${ok ? "'앱으로 돌아가는 중…'" : "'앱으로 돌아가서 다시 시작해 주세요.'"};${ok ? "setTimeout(()=>location.replace('/'),700)" : ''}}
${ok ? "else{document.getElementById('p').textContent='이 탭은 닫고 앱으로 돌아가세요.';setTimeout(()=>window.close(),900)}" : ''}
</script></body></html>`;

// ───────────────────────── 복구
/** 백업 폴더 전체에서 가장 최근의 멀쩡한 백업 (자동·업데이트 전·불러오기 전 등) */
function latestGoodBackup() {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.db') && !e.name.startsWith('broken_')) files.push(p); } };
  try { walk(BACKUP_DIR); } catch {}
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files.find((f) => fileOk(f, true) && backupLang(f) === L.id) || null;
}
route('GET', '/api/recover', () => {
  const f = BROKEN ? latestGoodBackup() : null;
  return { broken: BROKEN?.reason || null, backup: f && { name: path.basename(f), at: fs.statSync(f).mtime.toISOString(), summary: summarizeFile(f) } };
}, { free: true });
// 손상된 파일은 backups/broken_시각.db 로 옮겨 두고 가장 최근 정상 백업으로 바꿈
route('POST', '/api/recover', () => {
  if (!BROKEN) return { ok: true };
  const f = latestGoodBackup();
  if (!f) throw httpErr(409, '되돌릴 백업이 없어요.');
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  if (fs.existsSync(DB_PATH)) fs.copyFileSync(DB_PATH, path.join(BACKUP_DIR, `broken_${stamp()}.db`));
  for (const ext of ['-wal', '-shm', '-journal']) fs.rmSync(DB_PATH + ext, { force: true });
  fs.copyFileSync(f, DB_PATH);
  if (!openSafe()) throw httpErr(500, '복구하지 못했어요. 손상된 파일과 백업은 data/backups에 그대로 있어요.');
  codeUndos.clear();
  log(`recovered from ${f}`);
  return { ok: true, from: path.basename(f) };
}, { free: true });

// ───────────────────────── static
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8' };

function serveStatic(pathname, res) {
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
  catch { res.writeHead(400); res.end('bad path'); return; }
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  // 글꼴은 바뀌지 않으니 오래 보관 (2MB를 매번 다시 받지 않게)
  const cache = path.extname(file) === '.woff2' ? 'max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': cache });
  fs.createReadStream(file).pipe(res);
}

let lastSeen = Date.now();
let windowClosed = false; // 마지막으로 들은 게 "창을 닫았어요"(/api/bye)인지

// 보안: 이 컴퓨터의 이 앱 화면에서 온 요청만 받음
// - Host 검사: 외부 사이트가 DNS 리바인딩으로 이 서버에 붙는 것 차단
// - Origin / Sec-Fetch-Site 검사: 다른 웹사이트가 몰래 문장을 넣거나 지우는 요청(CSRF) 차단
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map((h) => `http://${h}`));
function allowed(req) {
  if (!HOSTS.has(req.headers.host)) return false;
  const origin = req.headers.origin, site = req.headers['sec-fetch-site'];
  // 데이터(/api)는 읽기도 다른 사이트에서 시키는 요청이면 거절 (예: 몰래 백업 내려받기). 화면 파일은 링크로 열 수 있게 둠
  if (req.url.startsWith('/api/') && site && site !== 'same-origin' && site !== 'none') return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  if (origin && !ORIGINS.has(origin)) return false;
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
}

// 화면에 남의 코드가 끼어들 틈을 막음(CSP): 스크립트는 이 앱 파일만(인라인·eval 금지), 연결은 이 서버로만
// → 혹시 ChatGPT 답이나 메모에 이상한 글이 섞여도 실행되지 않고, 기록을 밖으로 보낼 수도 없음
// 인라인 style 속성은 화면이 많이 써서 허용. 어긋난 것은 /api/csp-report 로 로그에 남김
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self'", "connect-src 'self'", "media-src 'self' blob:", "frame-src 'self'", "frame-ancestors 'self'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", 'report-uri /api/csp-report',
].join('; ');

let inflight = 0; // 처리 중인 요청 수 (코드가 바뀌어 새로 켤 때 하던 일이 없을 때만)
const server = http.createServer(async (req, res) => {
  inflight++;
  res.on('close', () => { inflight--; });
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'SAMEORIGIN'); // PDF 미리보기 iframe은 같은 출처라 허용
  res.setHeader('content-security-policy', CSP);
  res.setHeader('cross-origin-resource-policy', 'same-origin'); // 다른 사이트가 이 서버 파일을 끌어다 쓰지 못하게
  if (!allowed(req)) { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('forbidden'); return; }
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (LAB && capture && url.pathname === capture.path) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace('<html ', `<html data-lab-check="${capture.theme}" `));
    return;
  }
  // 화면이 처음부터 지금 언어를 알도록 (언어를 바꾸면 화면을 새로 불러옴)
  if (url.pathname === '/boot.js') {
    if (STAGE) res.setHeader('x-dl-stage', STAGE);
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    refreshPrefs();
    res.end(`export const BOOT_LANG = ${JSON.stringify(L.id)};\nexport const BOOT_START = ${JSON.stringify(CFG.startLang || 'last')};\nexport const BOOT_PICK = ${NEED_PICK};\nexport const BOOT_FP = ${JSON.stringify(APP_FP)};\n`
      + (LAB ? `export const LAB_HEADERS = ${JSON.stringify({ 'x-dl-lab': CFG.machineId, 'x-dl-time': CFG.labTime || 'real' })};\nexport const LAB_TIME = ${JSON.stringify(CFG.labTime || null)};\nexport const STAGE = ${JSON.stringify(STAGE)};\nexport const LAB_PC = ${JSON.stringify(LAB_PC)};\n` : ''));
    return;
  }
  // ChatGPT 로그인에서 돌아옴: OpenAI 화면에서 넘어오는 이동이라 다른 사이트 출발도 받음
  // (앱이 만든 일회용 state가 맞아야만 처리하므로 다른 사이트가 시킬 수 없음)
  if (!LAB && url.pathname === CALLBACK_PATH && req.method === 'GET') {
    lastSeen = Date.now();
    const r = await GPT.callback(url.searchParams).catch((e) => ({ ok: false, message: e.message || '로그인하지 못했어요.' }));
    const nonce = randomUUID().replace(/-/g, '');
    res.writeHead(r.ok ? 200 : 400, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });
    res.end(callbackPage(r, nonce));
    return;
  }
  if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res);
  lastSeen = Date.now();
  windowClosed = url.pathname === '/api/bye'; // 다른 요청이 오면 열린 창이 있다는 뜻
  const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
  try {
    if (!r) throw httpErr(404, 'no route');
    // 개발실: AI·TTS 서비스와 폴더 고르기 창은 막음 (연동은 연습 드라이브만 — labSyncOnly)
    if (LAB && (/^\/api\/(ai|tts)\/|^\/api\/sync\/pick$/.test(url.pathname)
      || (req.method !== 'GET' && /^\/api\/(tts|audio)(\/|$)/.test(url.pathname)))) {
      throw httpErr(403, '개발실에서는 AI·TTS 서비스와 실제 폴더 연동을 사용하지 않아요.');
    }
    // 언어를 바꾼 뒤 늦게 도착한 저장, 다른 창에서 언어를 바꾼 경우: 다른 언어 기록에 쓰지 않게
    const cl = req.headers['x-dh-lang'] || url.searchParams.get('lang');
    if (cl && cl !== L.id && !r.anyLang) {
      res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8', 'x-dh-lang-changed': L.id, connection: 'close' });
      res.end(`언어가 ${L.app}로 바뀌었어요. 화면을 새로 불러와요.`);
      return;
    }
    // 기기 연동: 다른 컴퓨터가 쓰는 중 등으로 기록 파일을 못 쓰면 423 + 상태 (화면이 안내를 띄움)
    const gate = r.free ? null : syncGate();
    if (gate) {
      res.writeHead(423, { 'content-type': 'application/json; charset=utf-8', connection: 'close' });
      res.end(JSON.stringify({ sync: gate }));
      return;
    }
    let body = {};
    if (req.method !== 'GET') {
      const chunks = [];
      let size = 0;
      const max = r.raw ? MAX_BODY : MAX_JSON; // 파일 업로드(불러오기)만 크게
      for await (const c of req) {
        size += c.length;
        if (size > max) throw httpErr(413, r.raw ? '파일이 너무 커요.' : '보낸 내용이 너무 커요.');
        chunks.push(c);
      }
      const buf = Buffer.concat(chunks);
      if (r.raw) body = buf;
      else {
        const raw = buf.toString('utf8');
        try { body = raw ? JSON.parse(raw) : {}; } catch { throw httpErr(400, 'bad json'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpErr(400, 'bad json');
      }
    }
    const params = url.pathname.match(r.re).groups || {};
    // 초기화 전에 열어 둔 창이나 늦게 도착한 저장 요청은 새 기록을 바꾸지 못함.
    if (LAB && req.method !== 'GET' && !['/api/bye', '/api/csp-report', '/api/sync/release'].includes(url.pathname)
      && (req.headers['x-dl-lab'] !== CFG.machineId || req.headers['x-dl-time'] !== (CFG.labTime || 'real')))
      throw httpErr(409, '개발실의 시간이나 사용자가 바뀌었어요. 화면을 새로 고쳐 주세요.');
    const result = await r.handler(params, body, url);
    if (result?.$stream) { // 조각조각 보내기 (ChatGPT 답). 화면이 멈추면(연결 끊김) 위쪽 요청도 멈춤
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });
      const send = (o) => { if (!ac.signal.aborted) res.write(JSON.stringify(o) + '\n'); };
      try { await result.$stream(send, ac.signal); }
      catch (e) {
        if (!ac.signal.aborted) {
          if (!(e instanceof AiError)) log('ERROR', req.method, url.pathname, e.stack || e);
          send({ error: e instanceof AiError ? e.message : '답을 받지 못했어요.', code: e.code || 'other' });
        }
      }
      res.end();
      return;
    }
    if (result?.$binary) { // 소리 같은 파일 내용 (화면이 받아서 씀)
      const { buf, type, headers = {} } = result.$binary;
      res.writeHead(200, { 'content-type': type, 'content-length': buf.length, 'cache-control': 'no-store', ...headers });
      res.end(buf);
      return;
    }
    if (result?.$download) { // 파일 내려받기(백업)
      const { buf, name, type } = result.$download;
      res.writeHead(200, { 'content-type': type, 'content-length': buf.length, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' });
      res.end(buf);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
  } catch (e) {
    if (!e.status) log('ERROR', req.method, url.pathname, e.stack || e);
    // 너무 커서 다 안 읽은 요청: 연결을 닫아야 남은 내용이 다음 요청에 섞이지 않음
    if (e.status === 413) res.setHeader('connection', 'close');
    res.writeHead(e.status || 500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(e.message || 'error');
  }
});

let listenTries = 0;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    // 코드가 바뀌어 새로 켜진 서버: 예전 서버가 포트를 놓을 때까지 잠깐 기다림
    if (process.env.DAILYHINDI_RESTARTED && ++listenTries < 40) { setTimeout(() => server.listen(PORT, '127.0.0.1'), 250); return; }
    log(`port ${PORT} already in use — 이미 실행 중`); process.exit(0);
  }
  throw e;
});

// ───────────────────────── 코드가 바뀌면 새로 켜기
// 서버는 창을 닫아도 45분 동안 켜져 있어서, 그 사이 앱 파일이 바뀌면(새 버전으로 덮어씀·코드 수정) 예전 코드가 계속 돔
// - 서버 파일이 바뀜: 내용이 잠잠해지고(다음 확인에도 같음) 하던 요청이 없을 때, 새 코드 문법을 검사하고
//   기록 파일·연동 표시를 내려놓은 뒤 새 서버를 띄우고 이 서버는 끝냄. 문법 오류면 예전 서버를 계속 씀
// - 화면 파일만 바뀜: 버전(APP_FP)만 바꿈 → 화면이 알아채고 새로 고침
// 서버가 import 하는 파일을 늘리면 SERVER_FILES에도 넣어야 함 (테스트가 확인)
const SERVER_FILES = ['server.mjs', 'prefs.mjs', 'lab-seed.mjs', 'lab-store.mjs', 'public/lab-plan.js', 'public/lab-checks.js', 'chatgpt.mjs', 'tts.mjs', 'secret.mjs', 'audio.mjs', 'public/roman.js', 'public/translit.js', 'public/shared.js', 'public/dhcode.js', 'public/lang.js'];
const WATCH_MS = Number(process.env.DAILYHINDI_WATCH_MS) || 5000;
const clientFiles = () => { try { return fs.readdirSync(PUB).filter((f) => /\.(js|css|html)$/.test(f)).sort().map((f) => `public/${f}`); } catch { return []; } };
function hashFiles(files) {
  const h = createHash('sha1');
  for (const f of files) {
    h.update(f + '\0');
    try { h.update(fs.readFileSync(path.join(ROOT, f))); } catch { h.update('(없음)'); }
  }
  return h.digest('hex').slice(0, 12);
}
const SERVER_FP = hashFiles(SERVER_FILES);
let APP_FP = hashFiles([...SERVER_FILES, ...clientFiles()]);
let seenServer = null, seenApp = null, badServer = null, restarting = false;
setInterval(() => {
  if (restarting) return;
  const sfp = hashFiles(SERVER_FILES);
  if (sfp === SERVER_FP || sfp === badServer) {
    seenServer = null;
    const afp = hashFiles([...SERVER_FILES, ...clientFiles()]);
    if (afp === APP_FP) seenApp = null;
    else if (afp === seenApp) { APP_FP = afp; seenApp = null; log(`화면 파일이 바뀜 → 버전 ${afp}`); }
    else seenApp = afp;
    return;
  }
  if (sfp !== seenServer) { seenServer = sfp; return; } // 아직 쓰는 중일 수 있음: 다음에 한 번 더
  if (inflight > 0) return; // 하던 요청이 끝나면
  const bad = SERVER_FILES.find((f) => spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { stdio: 'ignore', windowsHide: true }).status !== 0);
  if (bad) { badServer = sfp; log(`새 코드에 문법 오류가 있어 예전 서버를 계속 씀: ${bad}`); return; }
  restartForUpdate();
}, WATCH_MS).unref?.();

function restartForUpdate() {
  restarting = true;
  log('코드가 바뀌어 서버를 새로 켬');
  server.close(); // 새 연결 안 받음 → 포트를 놓음
  release(); // 기기 연동 중이면 이 컴퓨터 사본을 남기고 사용 중 표시를 내려놓음
  try { db?.close(); } catch {}
  db = null;
  let err = 'ignore';
  try { err = fs.openSync(path.join(LAB ? LAB_ROOT : DATA, 'launch-error.log'), 'a'); } catch {}
  spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
    cwd: process.cwd(), env: { ...process.env, DAILYHINDI_RESTARTED: '1' },
    detached: true, windowsHide: true, stdio: ['ignore', 'ignore', err],
  }).unref();
  process.exit(0);
}

// 자동 백업: 하루 한 번 data/backups/auto/DailyHindi-날짜.db, 최근 14개만 보관
const AUTO_DIR = path.join(BACKUP_DIR, 'auto');
const AUTO_KEEP = 30;
/** 날짜 백업 정리: 최근 30일 + 달마다 가장 이른 백업은 계속 보관 (.db와 .json 같이) */
function pruneDaily(dir) {
  const re = new RegExp(`^${L.app}-(\\d{4}-\\d{2}-\\d{2})\\.(db|json)$`);
  const days = [...new Set(fs.readdirSync(dir).map((f) => re.exec(f)?.[1]).filter(Boolean))].sort();
  const firstOfMonth = new Set();
  const months = new Set();
  for (const d of days) if (!months.has(d.slice(0, 7))) { months.add(d.slice(0, 7)); firstOfMonth.add(d); }
  for (const d of days.slice(0, -AUTO_KEEP)) if (!firstOfMonth.has(d)) for (const ext of ['db', 'json']) fs.rmSync(path.join(dir, `${L.app}-${d}.${ext}`), { force: true });
}
/** 앱 없이도 읽을 수 있는 글자 사본: 문장·표시·메모 전부 (JSON) */
const exportAll = () => ({
  app: L.app, lang: L.id, version: VERSION, exported_at: new Date().toISOString(), pron: pronMap(),
  sentences: db.prepare(`SELECT * FROM sentences ORDER BY date, pos`).all().map((s) => ({ ...s, ...extrasOf(s.id) })),
});
function autoBackup() {
  try {
    const day = todayStr(new Date());
    const file = path.join(AUTO_DIR, `${L.app}-${day}.db`);
    if (!db || fs.existsSync(file) || !Q.total.get().c) return; // 기기 연동 중 파일을 놓은 동안은 건너뜀
    fs.mkdirSync(AUTO_DIR, { recursive: true });
    snapshot(file);
    if (!fileOk(file, true)) { fs.rmSync(file, { force: true }); log('자동 백업 검사 실패 — 다음에 다시'); return; }
    fs.writeFileSync(path.join(AUTO_DIR, `${L.app}-${day}.json`), JSON.stringify(exportAll(), null, 1));
    pruneDaily(AUTO_DIR);
    // 기기 연동 중이면 동기화 폴더에도 (이 컴퓨터 디스크가 고장 나도 남게)
    if (SYNC.on && fs.existsSync(SYNC.dir)) {
      const cloud = path.join(SYNC.dir, 'backups');
      fs.mkdirSync(cloud, { recursive: true });
      for (const ext of ['db', 'json']) {
        const to = path.join(cloud, `${L.app}-${day}.${ext}`);
        if (!fs.existsSync(to)) fs.copyFileSync(path.join(AUTO_DIR, `${L.app}-${day}.${ext}`), to);
      }
      pruneDaily(cloud);
    }
  } catch (e) { log('자동 백업 실패', e.message); }
}

server.listen(PORT, '127.0.0.1', () => { log(`${APP_NAME} → http://localhost:${PORT}`); autoBackup(); });

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  // 컴퓨터가 잠들었다 깸 (확인 간격이 크게 벌어짐): 깨자마자 끄지 않고 화면이 다시 신호를 보낼 시간을 줌
  if (now - lastTick > IDLE_TICK_MS * 3) { lastSeen = now; log('잠자기에서 깨어남'); }
  lastTick = now;
  const quiet = now - lastSeen;
  if (windowClosed && quiet > IDLE_MS) { log('앱 창을 닫고 쉬는 중 — 종료'); process.exit(0); }
  if (quiet > QUIET_MAX_MS) { log('오래 아무 신호가 없음 — 종료'); process.exit(0); }
  autoBackup(); // 밤새 켜 두어도 날짜가 바뀌면 그날 백업
}, IDLE_TICK_MS).unref?.();

process.on('exit', () => { release(); try { db?.close(); } catch {} });
// 예상 못 한 오류도 로그에 남김 (요청 처리 중 오류는 위에서 따로 잡음)
process.on('unhandledRejection', (e) => log('UNHANDLED', e?.stack || e));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
