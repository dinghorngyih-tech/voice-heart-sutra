/**
 * 《語音手寫心經》主應用程式邏輯（純 ESM、零打包）
 *
 * 核心安全與功能落實：
 * - 嚴禁使用 innerHTML / outerHTML / document.write / eval / new Function
 * - localStorage 與 JSON 匯入/匯出皆維持 schemaVersion: 2、revision、updatedAt 與欄位白名單
 * - JSON 匯入大小上限 1 MB
 * - 修補 recognition.onresult 的 interim 重複推進 Bug（使用 getNewDeltaText 增量比對）
 * - 命中窗口縮小為往後 2 個字元（offset < 2）
 * - 環境音循環切換：靜音 → 遠寺雨聲 → 低頻頌缽 → 靜音
 * - 「重新開始本篇」二次 confirm() 確認
 */

import {
  SUTRA_LIST,
  SUTRA_MAP,
  buildSutraTokens,
  normalizeSpeechText,
  isCharMatch
} from './sutra-data.js';
import { AudioEngine } from './audio-engine.js';
import { exportInkImage } from './export-image.js';
import {
  initFirebase,
  isFirebaseConfigured,
  getCurrentUser,
  signInWithGoogle,
  signInWithEmail,
  signUpWithEmail,
  signOutUser,
  pushRecordToCloud,
  fetchCloudRecords,
  mergeRecords,
  sanitizeRecord
} from './firebase-sync.js';

const STORAGE_KEY = 'voice_heart_sutra_state_v2';
const SCHEMA_VERSION = 2;
const MAX_IMPORT_BYTES = 1024 * 1024; // 1 MB
const MATCH_WINDOW = 2; // 往後 2 個字元（offset < 2）
const PHRASE_RECOVERY_WINDOW = 4; // 連續兩字同時命中時允許微幅向前對齊（offset 2..3）
const VALID_FONTS = new Set(['chenyuluoyan', 'lxgw', 'kaiti', 'serif', 'xingkai', 'caoshu']);

const AMBIENT_CYCLE = ['off', 'rain', 'bowl'];
const AMBIENT_LABELS = {
  off: '靜音',
  rain: '遠寺雨聲',
  bowl: '低頻頌缽'
};

const PRESET_DEDICATION = '願以此功德，普及於一切，我等與眾生，皆共成佛道。';

const audioEngine = new AudioEngine();

let state = loadState();
let currentSutra = SUTRA_MAP[state.settings.sutraId] || SUTRA_LIST[0];
let sutraData = buildSutraTokens(currentSutra);
let charElements = [];

// 語音辨識狀態
let recognition = null;
let isListening = false;
let manualStop = false;
let autoRestartTimer = null;
let consecutiveNoSpeech = 0;
let lastSpeechErrorCode = '';
let lastInterimText = '';
let wakeLock = null;
let sessionStartedAt = null;
let lastCompletionDurationSec = 0;

// DOM 參照
const el = {
  appShell: document.querySelector('.app-shell'),
  sutraSelect: document.getElementById('sutraSelect'),
  fontSelect: document.getElementById('fontSelect'),
  btnToggleTheme: document.getElementById('btnToggleTheme'),
  btnToggleLayout: document.getElementById('btnToggleLayout'),
  btnToggleZhuyin: document.getElementById('btnToggleZhuyin'),
  btnToggleAmbient: document.getElementById('btnToggleAmbient'),
  btnResetProgress: document.getElementById('btnResetProgress'),
  btnOpenMerit: document.getElementById('btnOpenMerit'),
  btnOpenAuth: document.getElementById('btnOpenAuth'),
  statusSubtitle: document.getElementById('statusSubtitle'),
  sutraTitleLabel: document.getElementById('sutraTitleLabel'),
  sutraTranslatorLabel: document.getElementById('sutraTranslatorLabel'),
  progressCountLabel: document.getElementById('progressCountLabel'),
  progressTrack: document.getElementById('progressTrack'),
  progressFill: document.getElementById('progressFill'),
  sutraPaper: document.getElementById('sutraPaper'),
  transcriptStatus: document.getElementById('transcriptStatus'),
  transcriptText: document.getElementById('transcriptText'),
  btnStepBack: document.getElementById('btnStepBack'),
  btnStepForward: document.getElementById('btnStepForward'),
  btnRecord: document.getElementById('btnRecord'),
  recordBtnLabel: document.getElementById('recordBtnLabel'),
  completeDialog: document.getElementById('completeDialog'),
  completeSummary: document.getElementById('completeSummary'),
  dedicationInput: document.getElementById('dedicationInput'),
  noteInput: document.getElementById('noteInput'),
  btnPresetDedication: document.getElementById('btnPresetDedication'),
  btnExportImage: document.getElementById('btnExportImage'),
  btnSaveCompletion: document.getElementById('btnSaveCompletion'),
  meritDialog: document.getElementById('meritDialog'),
  meritTotalCount: document.getElementById('meritTotalCount'),
  meritSyncBadge: document.getElementById('meritSyncBadge'),
  stampWall: document.getElementById('stampWall'),
  recordList: document.getElementById('recordList'),
  btnExportJson: document.getElementById('btnExportJson'),
  inputImportJson: document.getElementById('inputImportJson'),
  btnModalResetProgress: document.getElementById('btnModalResetProgress'),
  meritFeedback: document.getElementById('meritFeedback'),
  authDialog: document.getElementById('authDialog'),
  authStateMessage: document.getElementById('authStateMessage'),
  authSignedOutPanel: document.getElementById('authSignedOutPanel'),
  authSignedInPanel: document.getElementById('authSignedInPanel'),
  authUserEmail: document.getElementById('authUserEmail'),
  authEmail: document.getElementById('authEmail'),
  authPassword: document.getElementById('authPassword'),
  btnGoogleSignIn: document.getElementById('btnGoogleSignIn'),
  btnEmailSignIn: document.getElementById('btnEmailSignIn'),
  btnEmailSignUp: document.getElementById('btnEmailSignUp'),
  btnSyncNow: document.getElementById('btnSyncNow'),
  btnSignOut: document.getElementById('btnSignOut'),
  authFeedback: document.getElementById('authFeedback'),
  toast: document.getElementById('toast')
};

/* ---------------- 資料結構與安全驗證（schemaVersion: 2） ---------------- */

function createDefaultState() {
  const defaultLayout = window.innerWidth <= 720 ? 'horizontal' : 'vertical';
  const progress = {};
  for (const s of SUTRA_LIST) {
    progress[s.id] = 0;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 1,
    updatedAt: new Date().toISOString(),
    settings: {
      sutraId: 'heart',
      layoutMode: defaultLayout,
      showZhuyin: false,
      fontFamily: 'kaiti',
      themeMode: 'light'
    },
    progress,
    records: []
  };
}

function validateAndSanitizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.schemaVersion !== SCHEMA_VERSION) return null;

  const allowedTopKeys = new Set(['schemaVersion', 'revision', 'updatedAt', 'settings', 'progress', 'records']);
  for (const key of Object.keys(raw)) {
    if (!allowedTopKeys.has(key)) return null;
  }

  const revision = Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 1;
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt.length >= 10 && raw.updatedAt.length <= 40
      ? raw.updatedAt
      : new Date().toISOString();

  const rawSettings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const sutraId = SUTRA_MAP[rawSettings.sutraId] ? rawSettings.sutraId : 'heart';
  const layoutMode = rawSettings.layoutMode === 'horizontal' ? 'horizontal' : 'vertical';
  const showZhuyin = Boolean(rawSettings.showZhuyin);
  const fontFamily = VALID_FONTS.has(rawSettings.fontFamily) ? rawSettings.fontFamily : 'kaiti';
  const themeMode = rawSettings.themeMode === 'dark' ? 'dark' : 'light';

  const rawProgress = raw.progress && typeof raw.progress === 'object' ? raw.progress : {};
  const progress = {};
  for (const s of SUTRA_LIST) {
    const val = Number(rawProgress[s.id]);
    progress[s.id] = Number.isFinite(val) && val >= 0 ? Math.floor(val) : 0;
  }

  const records = [];
  if (Array.isArray(raw.records)) {
    for (const item of raw.records.slice(0, 500)) {
      const clean = sanitizeRecord(item);
      if (clean) records.push(clean);
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    revision,
    updatedAt,
    settings: { sutraId, layoutMode, showZhuyin, fontFamily, themeMode },
    progress,
    records
  };
}

function loadState() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return createDefaultState();
    const parsed = JSON.parse(stored);
    return validateAndSanitizeState(parsed) || createDefaultState();
  } catch {
    return createDefaultState();
  }
}

function saveState() {
  state.schemaVersion = SCHEMA_VERSION;
  state.revision = (Number.isInteger(state.revision) ? state.revision : 0) + 1;
  state.updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    showToast('本機儲存空間已滿，建議先匯出 JSON 備份');
  }
}

/* ---------------- UI 輔助函式（全面 textContent） ---------------- */

let toastTimer = null;
function showToast(message) {
  el.toast.textContent = String(message || '');
  el.toast.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.toast.hidden = true;
  }, 2800);
}

function clearElement(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function getCursor() {
  const raw = state.progress[currentSutra.id] || 0;
  return Math.max(0, Math.min(raw, sutraData.playableChars.length));
}

function setCursor(nextCursor) {
  const clamped = Math.max(0, Math.min(nextCursor, sutraData.playableChars.length));
  state.progress[currentSutra.id] = clamped;
  saveState();
  updateCursorVisuals();
}

function applyThemeMode() {
  const isDark = state.settings.themeMode === 'dark';
  if (isDark) {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  if (el.btnToggleTheme) {
    el.btnToggleTheme.textContent = isDark ? '淺色模式' : '深色模式';
    el.btnToggleTheme.setAttribute('aria-pressed', String(isDark));
  }
}

function toggleThemeMode() {
  state.settings.themeMode = state.settings.themeMode === 'dark' ? 'light' : 'dark';
  saveState();
  applyThemeMode();
}

function renderSutraPaper() {
  clearElement(el.sutraPaper);
  charElements = [];

  const activeFont = VALID_FONTS.has(state.settings.fontFamily)
    ? state.settings.fontFamily
    : 'kaiti';
  el.sutraPaper.dataset.font = activeFont;
  if (el.fontSelect) el.fontSelect.value = activeFont;
  applyThemeMode();
  el.sutraPaper.classList.toggle('mode-vertical', state.settings.layoutMode === 'vertical');
  el.sutraPaper.classList.toggle('mode-horizontal', state.settings.layoutMode === 'horizontal');
  el.sutraTitleLabel.textContent = currentSutra.title;
  el.sutraTranslatorLabel.textContent = currentSutra.translator;
  el.sutraSelect.value = currentSutra.id;

  el.btnToggleLayout.textContent = state.settings.layoutMode === 'vertical' ? '烏絲欄直書' : '大字橫排';
  el.btnToggleLayout.setAttribute('aria-pressed', String(state.settings.layoutMode === 'vertical'));
  el.btnToggleZhuyin.setAttribute('aria-pressed', String(state.settings.showZhuyin));

  const frag = document.createDocumentFragment();
  for (const token of sutraData.tokens) {
    const span = document.createElement('span');
    span.className = 'char-node';

    if (token.isPunct) {
      span.classList.add('char-punct');
      span.textContent = token.char;
    } else {
      span.dataset.charIndex = String(token.charIndex);
      const glyph = document.createElement('span');
      glyph.textContent = token.char;
      span.appendChild(glyph);

      if (state.settings.showZhuyin && token.zhuyin) {
        const zh = document.createElement('span');
        zh.className = 'char-zhuyin';
        zh.textContent = token.zhuyin;
        span.appendChild(zh);
      }

      span.addEventListener('click', () => {
        if (!sessionStartedAt) sessionStartedAt = Date.now();
        audioEngine.playMuyu();
        setCursor(token.charIndex + 1);
        checkCompletion();
      });

      charElements.push(span);
    }

    frag.appendChild(span);
  }

  el.sutraPaper.appendChild(frag);
  updateCursorVisuals();
}

function updateCursorVisuals() {
  const cursor = getCursor();
  const total = sutraData.playableChars.length;

  charElements.forEach((node, idx) => {
    node.classList.remove('char-done', 'char-current', 'char-pending');
    if (idx < cursor) {
      node.classList.add('char-done');
    } else if (idx === cursor) {
      node.classList.add('char-current');
      node.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    } else {
      node.classList.add('char-pending');
    }
  });

  const pct = total > 0 ? Math.round((cursor / total) * 100) : 0;
  el.progressCountLabel.textContent = `${cursor} / ${total} 字`;
  el.progressFill.style.width = `${pct}%`;
  el.progressTrack.setAttribute('aria-valuenow', String(pct));
}

function checkCompletion() {
  const total = sutraData.playableChars.length;
  if (total === 0 || getCursor() < total) return;

  audioEngine.playQing();
  stopRecognition();

  const elapsedSec = sessionStartedAt
    ? Math.max(1, Math.min(86400, Math.floor((Date.now() - sessionStartedAt) / 1000)))
    : 0;
  lastCompletionDurationSec = elapsedSec;

  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  el.completeSummary.textContent = `恭喜完成《${currentSutra.title}》共 ${total} 字，耗時 ${mins} 分 ${secs} 秒。`;
  if (!el.dedicationInput.value.trim()) {
    el.dedicationInput.value = PRESET_DEDICATION;
  }
  if (typeof el.completeDialog.showModal === 'function') {
    el.completeDialog.showModal();
  }
}

/* ---------------- 核心修補 1：interim 增量比對與模糊推進 ---------------- */

/**
 * 計算相對於上一次暫定結果的新增文字片段（delta），
 * 避免同一句話在 interim 更新期間反覆推動游標。
 */
function getNewDeltaText(currentText, isFinal) {
  const normalized = normalizeSpeechText(currentText);
  if (!normalized) {
    if (isFinal) lastInterimText = '';
    return '';
  }

  let delta = '';
  if (normalized.startsWith(lastInterimText)) {
    delta = normalized.slice(lastInterimText.length);
  } else {
    // 若辨識結果修正了先前暫定字，尋找最長共同前綴再截取後方新增字元
    const maxLen = Math.min(lastInterimText.length, normalized.length);
    let prefixLen = 0;
    while (prefixLen < maxLen && lastInterimText[prefixLen] === normalized[prefixLen]) {
      prefixLen++;
    }
    delta = normalized.slice(prefixLen);
  }

  lastInterimText = isFinal ? '' : normalized;
  return delta;
}

/**
 * 將新增語音字元逐字推進游標：
 * - 一般單字比對：往後窗口 2 個字元（offset < 2），避免重複字誤跳
 * - 漏字／誤辨識救援：若單字未命中但接下來連續 2 字皆命中（offset 2..3），允許對齊推進，
 *   解決「亦無老死盡」等難辨識句段重複口說仍卡住的問題
 */
function processSpokenChunk(delta) {
  const cleanChunk = normalizeSpeechText(delta);
  if (!cleanChunk) return 0;

  const chars = Array.from(cleanChunk);
  let cursor = getCursor();
  const total = sutraData.playableChars.length;
  let advancedCount = 0;

  for (let i = 0; i < chars.length; i++) {
    if (cursor >= total) break;
    const spokenChar = chars[i];

    let matchedOffset = -1;
    for (let offset = 0; offset < MATCH_WINDOW; offset++) {
      const targetIndex = cursor + offset;
      if (targetIndex >= total) break;
      if (isCharMatch(spokenChar, sutraData.playableChars[targetIndex].char)) {
        matchedOffset = offset;
        break;
      }
    }

    // 雙字連續命中救援（僅在單字窗口未命中且尚有下一字時啟用，防止單字誤跳）
    if (matchedOffset === -1 && i + 1 < chars.length) {
      const nextSpoken = chars[i + 1];
      for (let offset = MATCH_WINDOW; offset < PHRASE_RECOVERY_WINDOW; offset++) {
        const targetIndex = cursor + offset;
        if (targetIndex + 1 >= total) break;
        if (
          isCharMatch(spokenChar, sutraData.playableChars[targetIndex].char) &&
          isCharMatch(nextSpoken, sutraData.playableChars[targetIndex + 1].char)
        ) {
          cursor = targetIndex + 2;
          i++; // 已消耗 nextSpoken
          advancedCount += 2;
          matchedOffset = -2;
          break;
        }
      }
    }

    if (matchedOffset >= 0) {
      cursor += matchedOffset + 1;
      advancedCount++;
    }
  }

  if (advancedCount > 0) {
    if (!sessionStartedAt) sessionStartedAt = Date.now();
    audioEngine.playMuyu();
    setCursor(cursor);
    checkCompletion();
  }

  return advancedCount;
}

function setFocusMode(enabled) {
  if (el.appShell) {
    el.appShell.classList.toggle('is-focus-mode', Boolean(enabled));
  }
}

function setRecordButtonState(mode, labelText) {
  el.btnRecord.dataset.state = mode;
  el.recordBtnLabel.textContent = labelText;
}

async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    // 不支援或被省電模式拒絕時忽略
  }
}

async function releaseWakeLock() {
  if (!wakeLock) return;
  try {
    await wakeLock.release();
  } catch {
    // 忽略
  }
  wakeLock = null;
}

const SPEECH_ERROR_MESSAGES = {
  'not-allowed': {
    btn: '未取得麥克風權限',
    detail: '請允許網站使用麥克風權限（或至瀏覽器網址列鎖頭／設定中開啟）後再試。'
  },
  'service-not-allowed': {
    btn: '語音服務被停用',
    detail: '目前環境未允許語音辨識服務，建議改用獨立開啟的 Chrome／Safari 瀏覽器。'
  },
  'audio-capture': {
    btn: '找不到麥克風',
    detail: '找不到可用的麥克風裝置，請確認裝置連線或系統隱私權設定。'
  },
  network: {
    btn: '語音服務連線失敗',
    detail: '無法連線至語音辨識服務。內建預覽器可能不支援 Web Speech API，建議改用 Chrome／Edge／Safari 開啟。'
  },
  'language-not-supported': {
    btn: '不支援繁中語音辨識',
    detail: '目前瀏覽器不支援 zh-TW 語音辨識，請改用 Chrome／Edge／Safari，或點擊「下一字」手動推進。'
  },
  aborted: {
    btn: '語音連線中斷，點擊重試',
    detail: '語音辨識已中斷，點擊按鈕即可重新啟動。'
  }
};

function clearAutoRestartTimer() {
  if (autoRestartTimer) {
    window.clearTimeout(autoRestartTimer);
    autoRestartTimer = null;
  }
}

function describeSpeechError(code) {
  return SPEECH_ERROR_MESSAGES[code] || {
    btn: `收音異常（${code}），點擊重試`,
    detail: `語音辨識發生異常（錯誤碼：${code}），請點擊重試或改用「下一字」手動推進。`
  };
}

function setupRecognition() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) return null;

  const rec = new SpeechRec();
  rec.lang = 'zh-TW';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onstart = () => {
    isListening = true;
    lastSpeechErrorCode = '';
    lastInterimText = '';
    setFocusMode(true);
    setRecordButtonState('listening', '正在聆聽誦經…（點擊停止）');
    el.transcriptStatus.textContent = '收音中（zh-TW，已啟用增量防重複比對）';
    el.statusSubtitle.textContent = '語音引導進行中';
    if (!sessionStartedAt) sessionStartedAt = Date.now();
    acquireWakeLock();
  };

  rec.onresult = (event) => {
    consecutiveNoSpeech = 0;
    setRecordButtonState('processing', '辨識對齊中…');
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const currentText = result[0] ? result[0].transcript : '';
      const isFinal = Boolean(result.isFinal);

      el.transcriptText.textContent = currentText;
      const delta = getNewDeltaText(currentText, isFinal);
      if (delta) {
        processSpokenChunk(delta);
      }
    }
    if (isListening) {
      setRecordButtonState('listening', '正在聆聽誦經…（點擊停止）');
    }
  };

  rec.onerror = (event) => {
    const code = event && event.error ? event.error : 'unknown';

    // 靜音逾時（no-speech）不屬於嚴重錯誤，避免打斷抄經節奏
    if (code === 'no-speech' && !manualStop) {
      lastSpeechErrorCode = 'no-speech';
      consecutiveNoSpeech++;
      el.transcriptStatus.textContent = '暫未偵測到聲音，靜候誦唸中…';
      el.statusSubtitle.textContent = '靜候誦唸中…';
      return;
    }

    // 使用者主動停止引發的 aborted 不顯示錯誤紅框
    if (code === 'aborted' && manualStop) {
      lastSpeechErrorCode = '';
      return;
    }

    const info = describeSpeechError(code);
    lastSpeechErrorCode = code;
    isListening = false;
    lastInterimText = '';
    clearAutoRestartTimer();
    setRecordButtonState('error', info.btn);
    setFocusMode(false);
    el.transcriptStatus.textContent = `語音辨識狀態：${code} — ${info.detail}`;
    el.statusSubtitle.textContent = info.btn;
    showToast(info.detail);
    releaseWakeLock();
  };

  rec.onend = () => {
    isListening = false;
    lastInterimText = '';

    // 靜音逾時且使用者未主動停止時，柔和地自動續聽（最多連續 5 次避免無限重試）
    if (!manualStop && lastSpeechErrorCode === 'no-speech' && consecutiveNoSpeech <= 5) {
      clearAutoRestartTimer();
      autoRestartTimer = window.setTimeout(() => {
        if (!manualStop) {
          startRecognitionInstance();
        }
      }, 300);
      return;
    }

    if (el.btnRecord.dataset.state !== 'error') {
      setFocusMode(false);
      setRecordButtonState('idle', '開始語音引導');
      el.transcriptStatus.textContent = '已停止收音';
      el.statusSubtitle.textContent = '靜心啟念，字字相隨';
    }
    releaseWakeLock();
  };

  return rec;
}

function startRecognitionInstance() {
  clearAutoRestartTimer();
  const rec = setupRecognition();
  if (!rec) {
    setRecordButtonState('error', '此瀏覽器不支援語音辨識');
    el.transcriptStatus.textContent = '此瀏覽器不支援 Web Speech API，請改用 Chrome／Edge／Safari。';
    showToast('請改用 Chrome／Edge／Safari，或點擊「下一字」手動推進');
    return;
  }

  recognition = rec;
  try {
    rec.start();
  } catch (err) {
    const msg = err && err.name ? err.name : 'unknown';
    isListening = false;
    recognition = null;
    setRecordButtonState('error', '無法啟動麥克風，點擊重試');
    el.transcriptStatus.textContent = `麥克風啟動失敗：${msg}。請確認網址列麥克風權限，或改用 Chrome／Safari。`;
    el.statusSubtitle.textContent = '無法啟動麥克風';
    showToast('無法啟動麥克風，請確認權限或改用 Chrome／Safari 開啟');
  }
}

function toggleRecognition() {
  audioEngine.ensureContext();
  if (isListening || autoRestartTimer) {
    manualStop = true;
    stopRecognition();
    return;
  }

  manualStop = false;
  consecutiveNoSpeech = 0;
  lastSpeechErrorCode = '';
  startRecognitionInstance();
}

function stopRecognition() {
  manualStop = true;
  clearAutoRestartTimer();
  if (recognition) {
    try {
      recognition.stop();
    } catch {
      // 忽略已停止的實例
    }
    recognition = null;
  }
  isListening = false;
  lastInterimText = '';
  setFocusMode(false);
  releaseWakeLock();
}

/* ---------------- 核心修補 2：環境音循環切換 ---------------- */

function cycleAmbientAudio() {
  const currentMode = audioEngine.getAmbientMode();
  const nextIndex = (AMBIENT_CYCLE.indexOf(currentMode) + 1) % AMBIENT_CYCLE.length;
  const nextMode = AMBIENT_CYCLE[nextIndex];
  const applied = audioEngine.setAmbient(nextMode);

  el.btnToggleAmbient.textContent = AMBIENT_LABELS[applied] || AMBIENT_LABELS.off;
  el.btnToggleAmbient.setAttribute('aria-pressed', String(applied !== 'off'));
  showToast(AMBIENT_LABELS[applied] || AMBIENT_LABELS.off);
}

/* ---------------- 核心修補 3：重設進度二次確認 ---------------- */

function resetCurrentSutraProgress() {
  const confirmed = window.confirm(`確定要清除《${currentSutra.title}》目前的抄寫進度並重新開始嗎？`);
  if (!confirmed) return;

  stopRecognition();
  sessionStartedAt = null;
  lastCompletionDurationSec = 0;
  setCursor(0);
  el.transcriptText.textContent = '';
  showToast(`已重設《${currentSutra.title}》進度`);
}

/* ---------------- 功課本印章牆與 JSON 備份/還原 ---------------- */

function renderMeritBook() {
  const records = state.records || [];
  el.meritTotalCount.textContent = `累計圓滿：${records.length} 遍`;
  el.meritSyncBadge.textContent = getCurrentUser()
    ? '已連結 Firebase 雲端'
    : isFirebaseConfigured()
      ? '尚未登入（本機儲存）'
      : '僅本機儲存';

  clearElement(el.stampWall);
  if (records.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'modal-desc';
    empty.textContent = '尚未有圓滿印章，完成一篇抄經後將在此蓋下朱印。';
    el.stampWall.appendChild(empty);
  } else {
    records.slice(0, 40).forEach((rec) => {
      const stamp = document.createElement('div');
      stamp.className = 'seal-stamp';
      const sutra = SUTRA_MAP[rec.sutraId];
      const char = document.createElement('span');
      char.textContent = sutra ? sutra.shortTitle.slice(0, 1) : '圓';
      const dateSpan = document.createElement('span');
      dateSpan.className = 'seal-stamp-date';
      dateSpan.textContent = rec.completedAt.slice(5, 10);
      stamp.appendChild(char);
      stamp.appendChild(dateSpan);
      el.stampWall.appendChild(stamp);
    });
  }

  clearElement(el.recordList);
  if (records.length === 0) {
    const li = document.createElement('li');
    li.className = 'record-item';
    li.textContent = '目前尚無紀錄。';
    el.recordList.appendChild(li);
    return;
  }

  records.slice(0, 30).forEach((rec) => {
    const li = document.createElement('li');
    li.className = 'record-item';

    const head = document.createElement('div');
    head.className = 'record-item-head';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = SUTRA_MAP[rec.sutraId] ? SUTRA_MAP[rec.sutraId].title : rec.sutraId;
    const dateSpan = document.createElement('span');
    dateSpan.textContent = rec.completedAt.slice(0, 16).replace('T', ' ');
    head.appendChild(titleSpan);
    head.appendChild(dateSpan);
    li.appendChild(head);

    if (rec.dedication) {
      const ded = document.createElement('div');
      ded.className = 'record-item-meta';
      ded.textContent = `迴向：${rec.dedication}`;
      li.appendChild(ded);
    }
    if (rec.note) {
      const note = document.createElement('div');
      note.className = 'record-item-meta';
      note.textContent = `隨筆：${rec.note}`;
      li.appendChild(note);
    }

    el.recordList.appendChild(li);
  });
}

function exportJsonBackup() {
  const payload = JSON.stringify(state, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  if (blob.size > MAX_IMPORT_BYTES) {
    el.meritFeedback.textContent = '備份檔案超過 1 MB 上限，無法匯出。';
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `語音手寫心經-備份-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
  el.meritFeedback.textContent = '已匯出 JSON 備份（schemaVersion: 2）。';
}

async function importJsonBackup(file) {
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) {
    el.meritFeedback.textContent = '匯入失敗：檔案大小超過 1 MB 上限。';
    return;
  }
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const validated = validateAndSanitizeState(parsed);
    if (!validated) {
      el.meritFeedback.textContent = '匯入失敗：格式不符合 schemaVersion: 2 或包含不允許欄位。';
      return;
    }

    state = validated;
    currentSutra = SUTRA_MAP[state.settings.sutraId] || SUTRA_LIST[0];
    sutraData = buildSutraTokens(currentSutra);
    saveState();
    renderSutraPaper();
    renderMeritBook();
    el.meritFeedback.textContent = `已成功還原 ${state.records.length} 筆紀錄。`;
  } catch {
    el.meritFeedback.textContent = '匯入失敗：JSON 解析錯誤。';
  } finally {
    el.inputImportJson.value = '';
  }
}

/* ---------------- Firebase 登入與同步 ---------------- */

function updateAuthUI(user, info = {}) {
  const configured = info.configured !== false && isFirebaseConfigured();
  if (!configured) {
    el.btnOpenAuth.textContent = '雲端未設定';
    el.authStateMessage.textContent =
      '目前 firebase-sync.js 仍使用佔位符設定（YOUR_API_KEY），本機功能與 JSON 備份可正常使用。';
    el.authSignedOutPanel.hidden = true;
    el.authSignedInPanel.hidden = true;
    return;
  }

  if (user) {
    el.btnOpenAuth.textContent = '雲端已連線';
    el.authStateMessage.textContent = '已登入，圓滿紀錄將同步至專屬雲端空間。';
    el.authUserEmail.textContent = user.email || user.displayName || user.uid;
    el.authSignedOutPanel.hidden = true;
    el.authSignedInPanel.hidden = false;
  } else {
    el.btnOpenAuth.textContent = '雲端登入';
    el.authStateMessage.textContent = '登入後可將抄經圓滿紀錄安全同步至 Firebase 雲端。';
    el.authSignedOutPanel.hidden = false;
    el.authSignedInPanel.hidden = true;
  }
}

function formatAuthError(err) {
  const code = err && err.code ? err.code : '';
  const map = {
    'auth/popup-blocked': '登入視窗被瀏覽器封鎖，請允許彈出視窗後重試。',
    'auth/popup-closed-by-user': '已取消 Google 登入視窗。',
    'auth/unauthorized-domain': '此網域尚未加入 Firebase Authentication 授權網域。',
    'auth/network-request-failed': '網路連線失敗，請確認連線後再試。',
    'auth/invalid-credential': 'Email 或密碼不正確。',
    'auth/email-already-in-use': '此 Email 已註冊，請改用「Email 登入」。',
    'auth/weak-password': '密碼強度不足，請輸入至少 6 碼。',
    'auth/operation-not-allowed': '尚未在 Firebase Console 啟用此登入方式。'
  };
  return map[code] || (err && err.message ? err.message : '請稍後再試');
}

async function syncWithCloud() {
  if (!getCurrentUser()) return;
  try {
    const cloudRecords = await fetchCloudRecords();
    state.records = mergeRecords(state.records, cloudRecords);
    saveState();
    renderMeritBook();
    el.authFeedback.textContent = `同步完成，目前共 ${state.records.length} 筆紀錄。`;
  } catch (err) {
    el.authFeedback.textContent = `雲端同步失敗：${err.message || '請稍後再試'}`;
  }
}

/* ---------------- 事件綁定與初始化 ---------------- */

function bindEvents() {
  el.sutraSelect.addEventListener('change', () => {
    const nextId = el.sutraSelect.value;
    if (!SUTRA_MAP[nextId]) return;
    stopRecognition();
    state.settings.sutraId = nextId;
    currentSutra = SUTRA_MAP[nextId];
    sutraData = buildSutraTokens(currentSutra);
    sessionStartedAt = null;
    saveState();
    renderSutraPaper();
  });

  if (el.fontSelect) {
    el.fontSelect.addEventListener('change', () => {
      const nextFont = el.fontSelect.value;
      if (!VALID_FONTS.has(nextFont)) return;
      state.settings.fontFamily = nextFont;
      el.sutraPaper.dataset.font = nextFont;
      saveState();
      showToast(`已切換字體：${el.fontSelect.options[el.fontSelect.selectedIndex].textContent}`);
    });
  }

  if (el.btnToggleTheme) {
    el.btnToggleTheme.addEventListener('click', toggleThemeMode);
  }

  el.btnToggleLayout.addEventListener('click', () => {
    state.settings.layoutMode = state.settings.layoutMode === 'vertical' ? 'horizontal' : 'vertical';
    saveState();
    renderSutraPaper();
  });

  el.btnToggleZhuyin.addEventListener('click', () => {
    state.settings.showZhuyin = !state.settings.showZhuyin;
    saveState();
    renderSutraPaper();
  });

  el.btnToggleAmbient.addEventListener('click', cycleAmbientAudio);
  el.btnResetProgress.addEventListener('click', resetCurrentSutraProgress);
  el.btnModalResetProgress.addEventListener('click', resetCurrentSutraProgress);

  el.btnRecord.addEventListener('click', toggleRecognition);
  el.btnStepForward.addEventListener('click', () => {
    if (!sessionStartedAt) sessionStartedAt = Date.now();
    audioEngine.playMuyu();
    setCursor(getCursor() + 1);
    checkCompletion();
  });
  el.btnStepBack.addEventListener('click', () => {
    setCursor(getCursor() - 1);
  });

  el.btnPresetDedication.addEventListener('click', () => {
    el.dedicationInput.value = PRESET_DEDICATION;
  });

  el.btnSaveCompletion.addEventListener('click', async () => {
    const record = sanitizeRecord({
      sutraId: currentSutra.id,
      completedAt: new Date().toISOString(),
      dedication: el.dedicationInput.value,
      note: el.noteInput.value,
      durationSec: lastCompletionDurationSec
    });
    if (!record) return;

    state.records = mergeRecords([record], state.records);
    saveState();

    if (getCurrentUser()) {
      try {
        await pushRecordToCloud(record);
        showToast('紀錄已儲存並同步至雲端');
      } catch {
        showToast('紀錄已儲存至本機（雲端同步失敗）');
      }
    } else {
      showToast('功課紀錄已儲存至本機');
    }

    el.completeDialog.close();
  });

  el.btnExportImage.addEventListener('click', async () => {
    try {
      await exportInkImage({
        sutraId: currentSutra.id,
        sutraTitle: currentSutra.title,
        paragraphs: currentSutra.paragraphs,
        completedAt: new Date().toISOString(),
        durationSec: lastCompletionDurationSec,
        dedication: el.dedicationInput.value || PRESET_DEDICATION,
        note: el.noteInput.value,
        fontFamily: state.settings.fontFamily
      });
      showToast('已匯出「今日墨跡」紀念長圖');
    } catch (err) {
      showToast(`匯出失敗：${err.message || '未知錯誤'}`);
    }
  });

  el.btnOpenMerit.addEventListener('click', () => {
    el.meritFeedback.textContent = '';
    renderMeritBook();
    el.meritDialog.showModal();
  });

  el.btnExportJson.addEventListener('click', exportJsonBackup);
  el.inputImportJson.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    importJsonBackup(file);
  });

  el.btnOpenAuth.addEventListener('click', () => {
    el.authFeedback.textContent = '';
    el.authDialog.showModal();
  });

  el.btnGoogleSignIn.addEventListener('click', async () => {
    try {
      await signInWithGoogle();
      el.authFeedback.textContent = 'Google 登入成功，正在同步…';
      await syncWithCloud();
    } catch (err) {
      el.authFeedback.textContent = `登入失敗：${formatAuthError(err)}`;
    }
  });

  el.btnEmailSignIn.addEventListener('click', async () => {
    try {
      await signInWithEmail(el.authEmail.value, el.authPassword.value);
      el.authFeedback.textContent = '登入成功，正在同步…';
      await syncWithCloud();
    } catch (err) {
      el.authFeedback.textContent = `登入失敗：${formatAuthError(err)}`;
    }
  });

  el.btnEmailSignUp.addEventListener('click', async () => {
    try {
      await signUpWithEmail(el.authEmail.value, el.authPassword.value);
      el.authFeedback.textContent = '註冊成功，已自動登入。';
      await syncWithCloud();
    } catch (err) {
      el.authFeedback.textContent = `註冊失敗：${formatAuthError(err)}`;
    }
  });

  el.btnSyncNow.addEventListener('click', syncWithCloud);
  el.btnSignOut.addEventListener('click', async () => {
    await signOutUser();
    el.authFeedback.textContent = '已安全登出。';
  });

  // 通用彈窗關閉按鈕
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-close');
      const dlg = targetId ? document.getElementById(targetId) : null;
      if (dlg && typeof dlg.close === 'function') dlg.close();
    });
  });

  // 切換回分頁時若仍在收音則重新申請 Wake Lock
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isListening) {
      acquireWakeLock();
    }
  });
}

function init() {
  renderSutraPaper();
  bindEvents();
  initFirebase((user, info) => {
    updateAuthUI(user, info);
    if (user) {
      syncWithCloud();
    }
  });
}

init();
