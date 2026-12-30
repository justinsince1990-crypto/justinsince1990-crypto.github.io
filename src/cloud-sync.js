import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  signOut,
} from 'firebase/auth';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  collection,
  query,
  where,
  setDoc,
  deleteDoc,
  onSnapshot,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

let db;
try {
  db = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u ? u.uid : null,
      email: u ? u.email : null,
      emailVerified: u ? u.emailVerified : null,
      isAnonymous: u ? u.isAnonymous : null,
      tenantId: u ? u.tenantId : null,
      providerInfo: u && u.providerData
        ? u.providerData.map((p) => ({ providerId: p.providerId, email: p.email }))
        : [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function getStandaloneUrl() {
  const u = new URL(window.location.href);
  if (u.hostname === '127.0.0.1') {
    u.hostname = 'localhost';
  }
  return u.toString();
}

function normalizeLocalhost() {
  const u = new URL(window.location.href);
  if (u.hostname === '127.0.0.1') {
    u.hostname = 'localhost';
    window.location.replace(u.toString());
    return true;
  }
  return false;
}

function isEmbedded() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/unauthorized-domain',
]);

let signInPromise = null;

async function ensureSignedIn() {
  if (normalizeLocalhost()) return null;
  if (auth.currentUser) return auth.currentUser;
  if (signInPromise) return signInPromise;
  signInPromise = (async () => {
    try {
      const provider = new GoogleAuthProvider();
      const res = await signInWithPopup(auth, provider);
      return res.user;
    } catch (err) {
      const code = err && err.code ? String(err.code) : '';
      const e = new Error(err && err.message ? err.message : 'Sign-in failed');
      e.code = code;
      e.needsStandaloneBrowser = isEmbedded() || POPUP_FALLBACK_CODES.has(code);
      e.standaloneUrl = getStandaloneUrl();
      throw e;
    } finally {
      signInPromise = null;
    }
  })();
  return signInPromise;
}

async function doSignOut() {
  await signOut(auth);
}

function watchAuth(cb) {
  normalizeLocalhost();
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      getDocFromServer(doc(db, 'sadhanaProfiles', user.uid)).catch((err) => {
        const msg = err && err.message ? err.message : '';
        if (msg.includes('the client is offline')) {
          console.warn('Offline mode active: changes are cached locally and will sync when reconnected.');
        }
      });
    }
    cb(user);
  });
}

function subscribeSadhana(user, handlers) {
  if (!user) return () => {};
  const uid = user.uid;
  const unsubs = [];

  unsubs.push(
    onSnapshot(
      doc(db, 'sadhanaProfiles', uid),
      (snap) => {
        handlers.onProfile(snap.exists() ? snap.data() : null, snap.metadata);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.GET, `sadhanaProfiles/${uid}`);
        } catch (wrapped) {
          if (handlers.onError) handlers.onError(wrapped);
        }
      }
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'dailyLogs'), where('ownerId', '==', uid)),
      (snap) => {
        const logs = {};
        snap.forEach((d) => {
          const data = d.data();
          if (data && data.date) logs[data.date] = data;
        });
        handlers.onDailyLogs(logs, snap.metadata);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'dailyLogs');
        } catch (wrapped) {
          if (handlers.onError) handlers.onError(wrapped);
        }
      }
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'mentorQuestions'), where('ownerId', '==', uid)),
      (snap) => {
        const qs = [];
        snap.forEach((d) => {
          qs.push({ id: d.id, ...d.data() });
        });
        qs.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
        handlers.onQuestions(qs, snap.metadata);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'mentorQuestions');
        } catch (wrapped) {
          if (handlers.onError) handlers.onError(wrapped);
        }
      }
    )
  );

  return () => {
    unsubs.forEach((u) => {
      try { u(); } catch {}
    });
  };
}

async function saveProfile(profile, opts) {
  const user = (opts && opts.silent) ? auth.currentUser : await ensureSignedIn();
  if (!user) return null;
  const path = `sadhanaProfiles/${user.uid}`;
  const payload = {
    ownerId: user.uid,
    baseTarget: Math.max(1, Math.min(64, Math.round(Number(profile.baseTarget) || 16))),
    theme: ['auto', 'day', 'dusk', 'oled'].includes(profile.theme) ? profile.theme : 'auto',
    showPhonetics: profile.showPhonetics !== false,
    tapGuard: !!profile.tapGuard,
    vibBead: !!profile.vibBead,
    vibRound: profile.vibRound !== false,
    wakeLock: profile.wakeLock !== false,
    chimeRound: !!profile.chimeRound,
    chimeBlocks: !!profile.chimeBlocks,
    notify: !!profile.notify,
    gitaTarget: ['vedabase', 'readera', 'custom'].includes(profile.gitaTarget) ? profile.gitaTarget : 'vedabase',
    gitaCustomUrl: String(profile.gitaCustomUrl || '').slice(0, 500),
    bookmark: String(profile.bookmark || '').slice(0, 40),
    altarItems: Array.isArray(profile.altarItems) ? profile.altarItems.slice(0, 30).map((s) => String(s).slice(0, 120)) : [],
    plansJson: String(profile.plansJson || '{}').slice(0, 20000),
    dayTypesJson: String(profile.dayTypesJson || '{}').slice(0, 10000),
    holyJson: String(profile.holyJson || '[]').slice(0, 30000),
    audioSpeedsJson: String(profile.audioSpeedsJson || '{}').slice(0, 2000),
    prefsJson: String(profile.prefsJson || '{}').slice(0, 100000),
    mentors: {
      anjanaPhone: String((profile.mentors && profile.mentors.anjanaPhone) || '').slice(0, 30),
      rajPhone: String((profile.mentors && profile.mentors.rajPhone) || '').slice(0, 30),
    },
    recentListening: Array.isArray(profile.recentListening) ? profile.recentListening.slice(0, 8).map((s) => String(s).slice(0, 120)) : [],
    lastExport: String(profile.lastExport || '').slice(0, 20),
    backupSnooze: String(profile.backupSnooze || '').slice(0, 20),
    updatedAt: Date.now(),
  };
  try {
    await setDoc(doc(db, 'sadhanaProfiles', user.uid), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function saveDailyLog(dateKey, dayData, opts) {
  const user = (opts && opts.silent) ? auth.currentUser : await ensureSignedIn();
  if (!user) return null;
  const docId = `${user.uid}_${dateKey}`;
  const path = `dailyLogs/${docId}`;
  const altarArr = Array.isArray(dayData.altar)
    ? dayData.altar.slice(0, 30).map((s) => String(s).slice(0, 120))
    : [];
  const listenArr = Array.isArray(dayData.listen)
    ? dayData.listen.slice(0, 40).map((x) => ({
        what: String((x && x.what) || 'Hearing').slice(0, 120),
        minutes: Math.max(0, Math.min(1440, Math.round(Number(x && x.minutes) || 0))),
      }))
    : [];
  const payload = {
    ownerId: user.uid,
    date: String(dateKey),
    morning: Math.max(0, Math.min(256, Math.round(Number(dayData.morning) || 0))),
    counter: Math.max(0, Math.min(30000, Math.round(Number(dayData.counter) || 0))),
    rounds: Math.max(0, Math.min(256, Math.round(Number(dayData.rounds) || 0))),
    carry: Math.max(0, Math.min(64, Math.round(Number(dayData.carry) || 0))),
    target: Math.max(1, Math.min(128, Math.round(Number(dayData.target) || 16))),
    override: !!dayData.override,
    sick: !!dayData.sick,
    fastBroken: !!dayData.fastBroken,
    gita: !!dayData.gita,
    bm: String(dayData.bm || '').slice(0, 40),
    note: String(dayData.note || '').slice(0, 1000),
    sankalpa: String(dayData.sankalpa || '').slice(0, 300),
    meals: {
      b: !!(dayData.meals && dayData.meals.b),
      l: !!(dayData.meals && dayData.meals.l),
      d: !!(dayData.meals && dayData.meals.d),
    },
    altar: altarArr,
    listen: listenArr,
    metaJson: String(dayData.metaJson || '{}').slice(0, 20000),
    updatedAt: Date.now(),
  };
  try {
    await setDoc(doc(db, 'dailyLogs', docId), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function deleteDailyLog(dateKey) {
  const user = await ensureSignedIn();
  if (!user) return;
  const docId = `${user.uid}_${dateKey}`;
  const path = `dailyLogs/${docId}`;
  try {
    await deleteDoc(doc(db, 'dailyLogs', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

async function saveQuestion(q, opts) {
  const user = (opts && opts.silent) ? auth.currentUser : await ensureSignedIn();
  if (!user) return null;
  const id = q.id || `${user.uid}_q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `mentorQuestions/${id}`;
  const payload = {
    ownerId: user.uid,
    text: String(q.text || '').trim().slice(0, 500),
    mentor: ['anjana', 'raj', 'both'].includes(q.mentor) ? q.mentor : 'both',
    done: !!q.done,
    added: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(q.added || '') ? q.added : new Date().toISOString().slice(0, 10),
    metaJson: String(q.metaJson || '{}').slice(0, 10000),
    updatedAt: Date.now(),
  };
  try {
    await setDoc(doc(db, 'mentorQuestions', id), payload);
    return { id, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function deleteQuestion(id) {
  const user = await ensureSignedIn();
  if (!user || !id) return;
  const path = `mentorQuestions/${id}`;
  try {
    await deleteDoc(doc(db, 'mentorQuestions', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

function subscribeDisciple(user, handlers) {
  if (!user) return () => {};
  const uid = user.uid;
  return onSnapshot(
    doc(db, 'discipleProgress', uid),
    (snap) => {
      handlers.onState(snap.exists() ? snap.data() : null, snap.metadata);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, `discipleProgress/${uid}`);
      } catch (wrapped) {
        if (handlers.onError) handlers.onError(wrapped);
      }
    }
  );
}

async function saveDisciple(theme, stateObj, opts) {
  const user = (opts && opts.silent) ? auth.currentUser : await ensureSignedIn();
  if (!user) return null;
  const path = `discipleProgress/${user.uid}`;
  const payload = {
    ownerId: user.uid,
    theme: ['auto', 'day', 'dusk', 'oled'].includes(theme) ? theme : 'auto',
    stateJson: JSON.stringify(stateObj).slice(0, 100000),
    updatedAt: Date.now(),
  };
  try {
    await setDoc(doc(db, 'discipleProgress', user.uid), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

const SadhanaCloud = {
  OperationType,
  auth,
  db,
  getStandaloneUrl,
  isEmbedded,
  ensureSignedIn,
  signOut: doSignOut,
  watchAuth,
  subscribeSadhana,
  saveProfile,
  saveDailyLog,
  deleteDailyLog,
  saveQuestion,
  deleteQuestion,
  subscribeDisciple,
  saveDisciple,
  get currentUser() {
    return auth.currentUser;
  },
};

export default SadhanaCloud;
