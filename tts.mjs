// 소리(TTS): 단어·문장을 읽어 주는 소리를 만들고 이 컴퓨터에 보관
//
// 공급자
// - browser: 브라우저에 든 음성(speechSynthesis). 서버를 안 거치고 화면(public/tts.js)이 바로 읽음. 무료, 음성 품질은 컴퓨터마다 다름
// - google: Google 번역의 읽기 소리. 키 없음. 비공식 주소라 언제든 막히거나 바뀔 수 있음. 한 번에 200자까지라 나눠 받아 이어 붙임
// - azure: 사용자 본인의 Azure Speech 키(BYOK). 품질이 가장 좋고 음성을 고를 수 있음. 글자 수만큼 사용자 Azure 요금
//
// 보안
// - 키는 이 컴퓨터 data/tts.json 에만, 금고(secret.mjs)로 암호화해서 (ChatGPT 토큰처럼). 화면에는 "있음"과 끝 4자리만 보냄. 기기 연동·백업에 안 들어감
// - 연결(connectAzure)할 때 음성 목록을 받아 보며 키·지역이 맞는지 확인하고, 맞을 때만 저장
// - 지역(region)은 영문 소문자·숫자만: 주소(https://{지역}.tts…)에 들어가므로 다른 서버로 새지 않게
// - 음성 이름도 형식 검사, 읽을 글자는 SSML 이스케이프 (글자로 SSML 명령을 끼워 넣지 못하게)
// - 새로 만드는 요청은 1분에 PER_MIN번, 동시에 2개까지 (화면 버그가 Azure 요금을 쓰지 않게). 보관된 소리는 제한 없음
//
// 보관: data/tts-cache/<열쇠>.mp3, 열쇠 = sha1(공급자·음성·속도·언어·글자) → 같은 글자는 한 번만 만들고 다시 씀.
// CACHE_MAX를 넘으면 오래 안 쓴 것부터 지움 (쓸 때마다 파일 시각을 새로 해서 최근에 쓴 것이 남음)
//
// 테스트는 DAILYHINDI_TTS_AZURE ({region} 자리 포함) / DAILYHINDI_TTS_GOOGLE 로 가짜 서버를 씀
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const AZURE = process.env.DAILYHINDI_TTS_AZURE || 'https://{region}.tts.speech.microsoft.com';
const GOOGLE = (process.env.DAILYHINDI_TTS_GOOGLE || 'https://translate.google.com').replace(/\/$/, '');
const PER_MIN = Number(process.env.DAILYHINDI_TTS_PER_MIN) || 60;
const PARALLEL = 2;
const CACHE_MAX = 300 * 1024 * 1024;
export const TEXT_MAX = 1000;     // 한 번에 읽을 글자 수 (문장 하나는 넉넉히)
const GOOGLE_CHUNK = 200;         // Google 한 번에 받는 글자 수
export const PROVIDERS = ['browser', 'google', 'azure'];
export const RATES = [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50]; // 말 빠르기 (%) → 0.5× ~ 1.5× (Google은 느리게만 됨)

export class TtsError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const REGION_RE = /^[a-z0-9]{2,30}$/;
const VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}(-[A-Za-z]+)?-[A-Za-z0-9]+(Neural|Multilingual(Neural)?)$/;
const VSLOTS = ['m', 'f'];
/** { 언어 id: 값 } 모양 검사 */
const perLang = (ok) => (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= 50
  && Object.entries(v).every(([k, x]) => /^[a-z]{2,8}$/.test(k) && ok(x));
/** 기기 사이에 같이 쓰는 TTS 설정 (server의 prefs가 검사에 씀): 속도 · 언어마다 고른 음성 · 기본 음성 자리.
 * 엔진·Azure 키·지역·사용량은 기기마다 (키는 연동에 넣지 않음) */
export const TTS_PREFS = {
  ttsRate: (v) => RATES.includes(v),
  ttsVoices: perLang((x) => !!x && typeof x === 'object' && !Array.isArray(x)
    && Object.entries(x).every(([s, n]) => VSLOTS.includes(s) && typeof n === 'string' && VOICE_RE.test(n))),
  ttsUse: perLang((x) => VSLOTS.includes(x)),
};
const xml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
/** 읽을 글자 다듬기: 앞뒤 공백·여러 칸 공백 정리 */
export const cleanText = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

/** 긴 글을 max자 이하 조각으로: 문장 끝(। . ! ? 등) → 쉼표 → 공백 순으로 자름 */
export function chunks(text, max = GOOGLE_CHUNK) {
  const out = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const cutAt = (re) => { let k = -1; for (const m of head.matchAll(re)) k = m.index + m[0].length; return k; };
    let k = cutAt(/[।॥.!?…]+\s*/g);
    if (k < max * 0.4) k = Math.max(k, cutAt(/[,;:،、]\s*/g));
    if (k < max * 0.4) k = Math.max(k, cutAt(/\s+/g));
    if (k <= 0 || k > max) k = max;
    out.push(rest.slice(0, k).trim());
    rest = rest.slice(k).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** shared: 기기 사이에 같이 쓰는 설정 { get, set, seed } (server의 prefs). 없으면 tts.json 안에 */
export function createTTS({ dir, vault, log = () => {}, lab = false, shared = null }) {
  const FILE = path.join(dir, 'tts.json');
  const CACHE = path.join(dir, 'tts-cache');
  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { return {}; } };
  const S = lab ? {} : read();
  S.azure ||= {};
  S.azure.voices ||= {}; // 언어마다 고른 음성 두 자리 { hi: { f: 'hi-IN-SwaraNeural', m: 'hi-IN-MadhurNeural' } } (예전: 문자열 하나 = f)
  for (const [k, v] of Object.entries(S.azure.voices)) if (typeof v === 'string') S.azure.voices[k] = { f: v };
  S.azure.use ||= {}; // 언어마다 기본 음성 자리 { hi: 'm' } — 스피커·소리 만들기가 이 음성으로
  const save = () => {
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(S, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  };

  // 키: 파일에는 금고로 암호화한 모양(S.azure.key), 화면에는 끝 4자리(S.azure.tail)만. 처음 쓸 때 한 번 풂
  if (typeof S.azure.key === 'string') S.azure.tail = S.azure.key.slice(-4);
  let keyP = null;
  const getKey = () => (keyP ||= (async () => {
    const stored = S.azure.key, k = await vault.open(stored);
    if (S.azure.key !== stored) return getKey(); // 푸는 사이에 새로 연결·끊음 → 그 값
    if (S.azure.key && !k) { log('Azure 키를 풀지 못해 지움 (다시 연결 필요)'); delete S.azure.key; delete S.azure.tail; save(); }
    else if (k && !vault.isSealed(S.azure.key)) { S.azure.key = await vault.seal(k); save(); } // 예전 평문 → 암호화
    return k || '';
  })().catch((e) => { keyP = null; throw new TtsError(e.busy ? e.message : 'Azure 키를 읽지 못했어요. 잠시 뒤 다시 해 주세요.', 503); })); // 금고가 잠깐 못 풂 → 키는 그대로 두고 다음에 다시
  if (S.azure.key) getKey().catch((e) => log('Azure 키 읽기 실패', e.message));

  // 속도·고른 음성·기본 음성 자리는 기기 사이에 같이 씀. 예전 tts.json 값은 처음 한 번 옮겨 옴 (다른 컴퓨터에서 이미 바꿨으면 그쪽)
  const P = shared || { get: (k) => S.shared?.[k], set: (k, v) => { (S.shared ||= {})[k] = v; save(); }, seed: () => false };
  if (S.rate !== undefined) P.seed('ttsRate', S.rate);
  if (Object.keys(S.azure.voices).length) P.seed('ttsVoices', S.azure.voices);
  if (Object.keys(S.azure.use).length) P.seed('ttsUse', S.azure.use);
  const picked = () => P.get('ttsVoices') || {}; // 언어마다 고른 음성
  const uses = () => P.get('ttsUse') || {};

  const provider = () => (PROVIDERS.includes(S.provider) ? S.provider : 'browser');
  const rate = () => (RATES.includes(P.get('ttsRate')) ? P.get('ttsRate') : 0);
  /** 그 엔진에서 실제로 쓰는 속도: Google 번역은 느리게만 돼서 빠르게는 1.0× */
  const rateFor = (p) => (p === 'google' ? Math.min(rate(), 0) : rate());
  /** 음성 자리: m(남성)·f(여성). 고른 게 없으면 lang.js 기본. 기본 자리는 남성 */
  const voiceOf = (L, vs = 'f') => picked()[L.id]?.[vs] || L.tts.voices[vs];
  const useOf = (L) => (VSLOTS.includes(uses()[L.id]) ? uses()[L.id] : 'm');
  /** 문장 TTS 파일을 만들 음성 자리: Azure(연결됨) → 기본 음성 m·f, Google 번역 → g, 브라우저 → null(파일 못 만듦) */
  const makeVoice = (L) => (provider() === 'azure' ? (S.azure.key && S.azure.region ? useOf(L) : null) : provider() === 'google' ? 'g' : null);

  // ── 이번 달 Azure 사용 글자 수 (요금 = 글자 수. 무료 등급은 한 달 50만 자)
  const month = () => new Date().toISOString().slice(0, 7);
  const usage = () => (S.usage?.month === month() ? S.usage.chars : 0);
  const countUsage = (n) => { S.usage = { month: month(), chars: usage() + n }; save(); };

  /** 화면에 보낼 상태 (키는 끝 4자리만) */
  function status(L) {
    const hasKey = !!S.azure.key;
    return {
      provider: provider(), providers: PROVIDERS, rate: rate(), rates: RATES, rateNow: rateFor(provider()),
      lang: { id: L.id, locale: L.tts.locale },
      azure: { connected: hasKey && !!S.azure.region, region: S.azure.region || '', hasKey, encrypted: vault.isSealed(S.azure.key), keyTail: hasKey ? S.azure.tail || '' : '', voice: voiceOf(L), voices: { f: voiceOf(L, 'f'), m: voiceOf(L, 'm') }, use: useOf(L) },
      usage: { month: month(), chars: usage() },
      make: makeVoice(L),
    };
  }

  /** 설정 바꾸기: { provider, rate, azure: { voice, slot: 'm'|'f', use: 'm'|'f' } } — 키·지역은 connectAzure로만 (확인한 뒤 저장) */
  function setSettings(body, L) {
    if (body.provider !== undefined && !PROVIDERS.includes(body.provider)) throw new TtsError('소리 공급자를 확인해 주세요.');
    if (body.rate !== undefined && !RATES.includes(body.rate)) throw new TtsError('말 빠르기를 확인해 주세요.');
    const a = body.azure && typeof body.azure === 'object' ? body.azure : {};
    const v = a.voice !== undefined ? String(a.voice).trim() : null, vs = a.slot ?? 'f';
    if (v && (!VOICE_RE.test(v) || !Object.keys(L.tts.variants || { [L.tts.locale]: 1 }).some((loc) => v.startsWith(loc + '-')))) throw new TtsError('음성 이름을 확인해 주세요.'); // 이 언어의 정해 둔 지역 음성만
    if (v !== null && !VSLOTS.includes(vs)) throw new TtsError('음성 자리를 확인해 주세요.');
    if (a.use !== undefined && !VSLOTS.includes(a.use)) throw new TtsError('음성 자리를 확인해 주세요.');
    // 모두 확인한 뒤에 바꿈 (일부만 바뀌지 않게)
    if (body.provider !== undefined) S.provider = body.provider;
    if (body.rate !== undefined) P.set('ttsRate', body.rate);
    if (v !== null) {
      const all = structuredClone(picked()), cur = (all[L.id] ||= {});
      if (v) cur[vs] = v; else delete cur[vs];
      if (!Object.keys(cur).length) delete all[L.id];
      P.set('ttsVoices', all);
    }
    if (a.use !== undefined) P.set('ttsUse', { ...uses(), [L.id]: a.use });
    save();
    return status(L);
  }

  // ── 남용 막기: 새로 만드는 요청만 셈
  const recent = [];
  let running = 0;
  const waiters = [];
  function admit() {
    const now = Date.now();
    while (recent.length && now - recent[0] > 60000) recent.shift();
    if (recent.length >= PER_MIN) { log('소리 요청이 너무 잦아 막음'); throw new TtsError('소리 요청이 너무 잦아요. 1분 뒤 다시 해 주세요.', 429); }
    recent.push(now);
  }
  async function slot(fn) {
    if (running >= PARALLEL) await new Promise((r) => waiters.push(r));
    running++;
    try { return await fn(); } finally { running--; waiters.shift()?.(); }
  }

  // ── 공급자
  const current = async () => ({ region: S.azure.region, key: await getKey() });
  /** Azure 부르기. who: { region, key } (연결 확인할 때는 아직 저장 안 한 값) */
  async function azureFetch(pathname, init = {}, who) {
    const { region, key } = who || await current();
    if (!key || !region) throw new TtsError('Azure를 먼저 연결해 주세요.', 400);
    let r;
    try {
      r = await fetch(AZURE.replace('{region}', region).replace(/\/$/, '') + pathname, {
        ...init, signal: AbortSignal.timeout(20000),
        headers: { 'Ocp-Apim-Subscription-Key': key, 'User-Agent': 'DailyLanguages', ...init.headers },
      });
    } catch (e) {
      if (e instanceof TtsError) throw e;
      throw new TtsError('Azure에 연결하지 못했어요. 인터넷 연결과 지역 이름을 확인해 주세요.', 503);
    }
    if (r.ok) return r;
    await r.body?.cancel().catch(() => {});
    if (r.status === 401 || r.status === 403) throw new TtsError('Azure 키나 지역이 맞지 않아요.', 401);
    if (r.status === 429) throw new TtsError('Azure 사용 한도에 걸렸어요. 잠시 뒤 다시 해 주세요.', 429);
    if (r.status === 400) throw new TtsError('Azure가 이 글을 읽지 못했어요. 음성 이름을 확인해 주세요.', 400);
    throw new TtsError(`Azure 소리를 받지 못했어요 (${r.status}).`, 502);
  }
  async function azureSpeak(text, L, vs) {
    const voice = voiceOf(L, vs);
    const loc = /^[a-z]{2,3}-[A-Z]{2}/.exec(voice)?.[0] || L.tts.locale; // 고른 음성의 지역 (예: es-MX)
    const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xml(loc)}">`
      + `<voice name="${xml(voice)}"><prosody rate="${rate() >= 0 ? '+' : ''}${rate()}%">${xml(text)}</prosody></voice></speak>`;
    const r = await azureFetch('/cognitiveservices/v1', {
      method: 'POST', body: ssml,
      headers: { 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3' },
    });
    const buf = Buffer.from(await r.arrayBuffer());
    countUsage(text.length);
    return buf;
  }
  /** 이 언어로 읽는 Azure 음성 목록 (키 확인도 겸함). 지역마다 한 번 받아 둠. name: 'Swara', gender: 'Female'|'Male'|'' */
  const voiceLists = new Map();
  async function allVoices(who) {
    const region = who?.region || S.azure.region;
    if (!who && voiceLists.has(region)) return voiceLists.get(region);
    const r = await azureFetch('/cognitiveservices/voices/list', {}, who);
    const list = await r.json().catch(() => []);
    const out = (Array.isArray(list) ? list : []).filter((v) => VOICE_RE.test(v.ShortName || ''));
    voiceLists.set(region, out);
    return out;
  }
  async function voices(L, who) {
    const locs = Object.keys(L.tts.variants || { [L.tts.locale]: 1 }); // 같이 보여 줄 지역 (순서대로)
    return (await allVoices(who)).filter((v) => locs.includes(v.Locale))
      .sort((a, b) => locs.indexOf(a.Locale) - locs.indexOf(b.Locale))
      .map((v) => ({
        id: v.ShortName,
        name: v.ShortName.slice(v.Locale.length + 1).replace(/Neural$/, '').replace(/(?<=[a-z])(?=Multilingual)/, ' '),
        gender: v.Gender || '',
        locale: v.Locale,
      }));
  }

  /** 연결: 지역·키로 음성 목록을 받아 보고, 되면 저장하고 Azure로 읽게 함 */
  async function connectAzure(body, L) {
    const region = String(body?.region ?? '').trim().toLowerCase();
    const key = String(body?.key ?? '').trim();
    if (!REGION_RE.test(region)) throw new TtsError('지역 이름을 확인해 주세요 (예: koreacentral).');
    if (!/^[A-Za-z0-9]{20,100}$/.test(key)) throw new TtsError('키 형식이 맞지 않아요.');
    const list = await voices(L, { region, key });
    let sealed;
    try { sealed = await vault.seal(key); } catch (e) { throw new TtsError(e.message, 503); } // 금고가 잠깐 못 씀 → 아무것도 안 바꿈
    S.azure.region = region;
    S.azure.key = sealed;
    S.azure.tail = key.slice(-4);
    keyP = Promise.resolve(key);
    S.provider = 'azure';
    save();
    log('Azure 소리 연결', region);
    return { ...status(L), voices: list };
  }
  /** 연결 끊기: 키를 지우고 브라우저 음성으로 (지역·고른 음성은 다시 연결할 때 쓰게 남김) */
  function disconnectAzure(L) {
    delete S.azure.key;
    delete S.azure.tail;
    keyP = Promise.resolve('');
    if (S.provider === 'azure') S.provider = 'browser';
    save();
    log('Azure 소리 연결 끊음');
    return status(L);
  }
  async function googleSpeak(text, L) {
    const parts = chunks(text);
    const bufs = [];
    for (const [i, q] of parts.entries()) {
      const qs = new URLSearchParams({ ie: 'UTF-8', client: 'tw-ob', tl: L.tts.google, q, total: parts.length, idx: i, textlen: q.length });
      if (rateFor('google') < 0) qs.set('ttsspeed', String(Math.max(0.3, 1 + rateFor('google') / 100)));
      let r;
      try {
        r = await fetch(`${GOOGLE}/translate_tts?${qs}`, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://translate.google.com/' }, signal: AbortSignal.timeout(15000) });
      } catch { throw new TtsError('Google 소리에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.', 503); }
      const type = r.headers.get('content-type') || '';
      if (!r.ok || !type.startsWith('audio/')) {
        await r.body?.cancel().catch(() => {});
        throw new TtsError(r.status === 429 ? 'Google이 잠시 소리를 막았어요. 잠시 뒤 다시 해 주세요.' : 'Google 소리를 받지 못했어요. 다른 공급자를 써 보세요.', r.status === 429 ? 429 : 502);
      }
      bufs.push(Buffer.from(await r.arrayBuffer()));
    }
    return Buffer.concat(bufs); // MP3는 이어 붙여도 그대로 재생됨
  }

  // ── 보관
  const keyOf = (p, voice, text, L) => createHash('sha1').update([p, voice, rateFor(p), L.tts.locale, text].join('\0')).digest('hex');
  let writes = 0;
  function prune() {
    try {
      const files = fs.readdirSync(CACHE).filter((f) => f.endsWith('.mp3')).map((f) => {
        const st = fs.statSync(path.join(CACHE, f));
        return { f, size: st.size, at: st.mtimeMs };
      }).sort((a, b) => a.at - b.at);
      let total = files.reduce((s, x) => s + x.size, 0);
      for (const x of files) {
        if (total <= CACHE_MAX * 0.8) break;
        fs.rmSync(path.join(CACHE, x.f), { force: true });
        total -= x.size;
      }
    } catch (e) { log('소리 보관함 정리 실패', e.message); }
  }
  const inflight = new Map();

  /**
   * 글자 → MP3. { buf, cached, voice, rate }. browser 공급자는 화면이 직접 읽으므로 여기 오지 않음
   * voice: 음성 자리 f·m (Azure). keep: false면 보관함(tts-cache)을 안 씀 — 문장 소리 파일처럼 따로 저장하는 경우
   */
  async function speak(rawText, L, { provider: want, voice: vs = 'f', keep = true } = {}) {
    if (!VSLOTS.includes(vs) && vs !== 'g') throw new TtsError('음성 자리를 확인해 주세요.');
    const text = cleanText(rawText);
    if (!text) throw new TtsError('읽을 글자가 없어요.');
    if (text.length > TEXT_MAX) throw new TtsError(`한 번에 ${TEXT_MAX}자까지 읽어요.`);
    const p = want && PROVIDERS.includes(want) ? want : provider();
    if (p === 'browser') throw new TtsError('브라우저 음성은 화면에서 바로 읽어요.');
    const voice = p === 'azure' ? voiceOf(L, vs) : L.tts.google;
    const k = keyOf(p, voice, text, L);
    const file = path.join(CACHE, `${k}.mp3`);
    const meta = { voice, rate: rateFor(p) };
    if (keep) try {
      const buf = fs.readFileSync(file);
      const now = new Date();
      fs.utimesSync(file, now, now);
      return { buf, cached: true, ...meta };
    } catch {}
    if (inflight.has(k)) return { buf: await inflight.get(k), cached: false, ...meta };
    admit();
    const job = slot(() => (p === 'azure' ? azureSpeak(text, L, vs) : googleSpeak(text, L))).then((buf) => {
      if (buf.length < 100) throw new TtsError('받은 소리가 비어 있어요.', 502);
      if (!keep) return buf;
      fs.mkdirSync(CACHE, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file);
      if (++writes % 25 === 0) prune();
      return buf;
    }).finally(() => inflight.delete(k));
    inflight.set(k, job);
    return { buf: await job, cached: false, ...meta };
  }

  /** 보관된 소리 모두 지우기 (음성을 바꾼 뒤 예전 소리를 정리할 때) */
  function clearCache() {
    fs.rmSync(CACHE, { recursive: true, force: true });
    return { ok: true };
  }
  function cacheInfo() {
    try {
      const files = fs.readdirSync(CACHE).filter((f) => f.endsWith('.mp3'));
      return { files: files.length, bytes: files.reduce((s, f) => s + fs.statSync(path.join(CACHE, f)).size, 0) };
    } catch { return { files: 0, bytes: 0 }; }
  }

  return { status, setSettings, voices, connectAzure, disconnectAzure, speak, clearCache, cacheInfo };
}
