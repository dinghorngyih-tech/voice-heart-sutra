/**
 * Firebase JS SDK v10+ ESM CDN 同步模組
 *
 * 資安規範：
 * - 未經使用者明確指示，禁止修改權限與驗證邏輯。
 * - 禁止寫死真實 API Key 或私鑰，保留 YOUR_API_KEY 等佔位符。
 * - 部署至 GitHub Pages 前，請依 Firebase 專案設定填入公開的 Web App config。
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js';
import {
  getFirestore,
  collection,
  addDoc,
  getDocs,
  query,
  orderBy,
  limit,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyAtwP5r41MtHPjNGYxlLNVBnaMOadq56ZQ',
  authDomain: 'voice-heart-sutra.firebaseapp.com',
  projectId: 'voice-heart-sutra',
  storageBucket: 'voice-heart-sutra.firebasestorage.app',
  messagingSenderId: '788195963959',
  appId: '1:788195963959:web:087fdb97077d8b9081fbb2'
};

let app = null;
let auth = null;
let db = null;
let currentUser = null;

/** 檢查是否已替換 Firebase 設定佔位符 */
export function isFirebaseConfigured() {
  return (
    typeof firebaseConfig.apiKey === 'string' &&
    firebaseConfig.apiKey.length > 0 &&
    !firebaseConfig.apiKey.startsWith('YOUR_') &&
    typeof firebaseConfig.projectId === 'string' &&
    !firebaseConfig.projectId.startsWith('YOUR_')
  );
}

/** 取得目前登入使用者 */
export function getCurrentUser() {
  return currentUser;
}

/** 驗證並清理單筆雲端／本機紀錄（欄位白名單與長度限制） */
export function sanitizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const sutraId = typeof raw.sutraId === 'string' ? raw.sutraId.trim().slice(0, 32) : '';
  const completedAt =
    typeof raw.completedAt === 'string' && raw.completedAt.length >= 10 && raw.completedAt.length <= 40
      ? raw.completedAt
      : '';
  if (!sutraId || !completedAt) return null;

  const dedication = typeof raw.dedication === 'string' ? raw.dedication.trim().slice(0, 120) : '';
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 200) : '';
  const numericDuration = Number(raw.durationSec);
  const durationSec = Number.isFinite(numericDuration)
    ? Math.max(0, Math.min(86400, Math.floor(numericDuration)))
    : 0;

  return {
    sutraId,
    completedAt,
    dedication,
    note,
    durationSec
  };
}

/**
 * 初始化 Firebase 與登入狀態監聽
 */
export function initFirebase(onAuthChange) {
  if (!isFirebaseConfigured()) {
    if (typeof onAuthChange === 'function') {
      onAuthChange(null, { configured: false });
    }
    return false;
  }

  try {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);

    onAuthStateChanged(auth, (user) => {
      currentUser = user || null;
      if (typeof onAuthChange === 'function') {
        onAuthChange(currentUser, { configured: true });
      }
    });
    return true;
  } catch (err) {
    console.error('Firebase 初始化失敗：', err);
    if (typeof onAuthChange === 'function') {
      onAuthChange(null, { configured: false, error: 'Firebase 初始化失敗' });
    }
    return false;
  }
}

export async function signInWithGoogle() {
  if (!auth) throw new Error('尚未設定 Firebase 連線資訊');
  const provider = new GoogleAuthProvider();
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signInWithEmail(email, password) {
  if (!auth) throw new Error('尚未設定 Firebase 連線資訊');
  const result = await signInWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''));
  return result.user;
}

export async function signUpWithEmail(email, password) {
  if (!auth) throw new Error('尚未設定 Firebase 連線資訊');
  const result = await createUserWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''));
  return result.user;
}

export async function signOutUser() {
  if (!auth) return;
  await signOut(auth);
}

/**
 * 寫入單筆圓滿紀錄至 Firestore users/{uid}/records
 * 嚴格符合 firestore.rules 之 hasOnly 白名單欄位
 */
export async function pushRecordToCloud(record) {
  if (!db || !currentUser) return null;
  const clean = sanitizeRecord(record);
  if (!clean) throw new Error('紀錄格式不合法，已中止雲端同步');

  const colRef = collection(db, 'users', currentUser.uid, 'records');
  const docRef = await addDoc(colRef, {
    sutraId: clean.sutraId,
    completedAt: clean.completedAt,
    dedication: clean.dedication,
    note: clean.note,
    durationSec: clean.durationSec,
    syncedAt: serverTimestamp()
  });
  return docRef.id;
}

/**
 * 自 Firestore 讀取目前使用者的紀錄
 */
export async function fetchCloudRecords() {
  if (!db || !currentUser) return [];
  const colRef = collection(db, 'users', currentUser.uid, 'records');
  const q = query(colRef, orderBy('completedAt', 'desc'), limit(200));
  const snapshot = await getDocs(q);
  const results = [];
  snapshot.forEach((docSnap) => {
    const clean = sanitizeRecord(docSnap.data());
    if (clean) results.push(clean);
  });
  return results;
}

/**
 * 合併本機與雲端紀錄（依 sutraId + completedAt 去重並依時間新到舊排序）
 */
export function mergeRecords(localRecords = [], cloudRecords = []) {
  const seen = new Map();
  const ingest = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const clean = sanitizeRecord(item);
      if (!clean) continue;
      const key = `${clean.sutraId}__${clean.completedAt}`;
      if (!seen.has(key)) {
        seen.set(key, clean);
      }
    }
  };
  ingest(localRecords);
  ingest(cloudRecords);

  return Array.from(seen.values()).sort((a, b) =>
    b.completedAt.localeCompare(a.completedAt)
  );
}
