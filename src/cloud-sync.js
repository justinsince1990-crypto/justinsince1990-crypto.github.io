import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  reauthenticateWithPopup,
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
  writeBatch,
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

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
// Strictly in-memory OAuth token for drive.file — NEVER written to localStorage/IndexedDB/Firestore
let driveAuthState = { token: '', expiresAt: 0, uid: '', email: '' };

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

function clearDriveToken() {
  driveAuthState = { token: '', expiresAt: 0, uid: '', email: '' };
}

function getDriveToken() {
  const u = auth.currentUser;
  if (!u || !driveAuthState.token) return '';
  if (driveAuthState.uid !== u.uid) {
    clearDriveToken();
    return '';
  }
  if (Date.now() >= driveAuthState.expiresAt - 60000) {
    clearDriveToken();
    return '';
  }
  return driveAuthState.token;
}

let driveAuthPromise = null;

// Incremental, strictly per-file (drive.file) authorization tied to the EXACT same Google account
async function requestDriveAccess(opts) {
  const forceConsent = !!(opts && opts.forceConsent);
  const user = await ensureSignedIn();
  if (!user) return null;
  if (!forceConsent) {
    const existing = getDriveToken();
    if (existing) {
      return { token: existing, email: driveAuthState.email || user.email || '', uid: user.uid };
    }
  }
  // Prevent overlapping authentication dialogs in standalone PWA / rapid taps
  if (driveAuthPromise) return driveAuthPromise;

  driveAuthPromise = (async () => {
    const provider = new GoogleAuthProvider();
    provider.addScope(DRIVE_FILE_SCOPE);
    const customParams = { include_granted_scopes: 'true' };
    if (forceConsent) customParams.prompt = 'consent';
    if (user.email) customParams.login_hint = user.email;
    provider.setCustomParameters(customParams);

    let timeoutId = null;
    try {
      const res = await Promise.race([
        reauthenticateWithPopup(user, provider),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => {
            const te = new Error('Google sign-in timed out. Close any blank sign-in window and tap Retry — your pending share and edits are safely kept.');
            te.code = 'DRIVE_AUTH_TIMEOUT';
            reject(te);
          }, 90000);
        }),
      ]);
      const cred = GoogleAuthProvider.credentialFromResult(res);
      const token = cred && cred.accessToken ? cred.accessToken : '';
      if (!token) {
        const ne = new Error('Google Drive per-file authorization did not return an access token. Tap Retry to grant Drive access.');
        ne.code = 'DRIVE_AUTH_NO_TOKEN';
        throw ne;
      }
      const signedEmail = (res.user && res.user.email) || user.email || '';
      if (user.email && signedEmail && user.email.toLowerCase() !== signedEmail.toLowerCase()) {
        clearDriveToken();
        const mismatch = new Error(`Google Drive must use the same account as your Sadhana Japa profile (${user.email}).`);
        mismatch.code = 'DRIVE_AUTH_MISMATCH';
        throw mismatch;
      }
      driveAuthState = {
        token,
        expiresAt: Date.now() + 55 * 60 * 1000,
        uid: user.uid,
        email: signedEmail,
      };
      return { token, email: signedEmail, uid: user.uid };
    } catch (err) {
      const code = err && err.code ? String(err.code) : '';
      if (code === 'auth/user-mismatch') {
        clearDriveToken();
        const mismatch = new Error(`Google Drive must use the same account as your Sadhana Japa profile (${user.email || 'signed-in account'}).`);
        mismatch.code = 'DRIVE_AUTH_MISMATCH';
        throw mismatch;
      }
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        const ce = new Error('Google Drive sign-in was closed before finishing. Your pending share is safely kept — tap Retry when ready.');
        ce.code = 'DRIVE_AUTH_CANCELED';
        throw ce;
      }
      if (code === 'auth/popup-blocked') {
        const be = new Error('The Google sign-in window was blocked by the browser. Allow popups or tap Retry — your pending share is safely kept.');
        be.code = 'DRIVE_AUTH_BLOCKED';
        be.needsStandaloneBrowser = isEmbedded();
        be.standaloneUrl = getStandaloneUrl();
        throw be;
      }
      const e = new Error(err && err.message ? err.message : 'Google Drive authorization failed');
      e.code = code || 'DRIVE_AUTH_FAILED';
      e.needsStandaloneBrowser = isEmbedded() || POPUP_FALLBACK_CODES.has(code);
      e.standaloneUrl = getStandaloneUrl();
      throw e;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      driveAuthPromise = null;
    }
  })();

  return driveAuthPromise;
}

async function doSignOut() {
  clearDriveToken();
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

const LIB_ENTITY_TYPES = new Set(['message', 'attachment', 'resource']);
const LIB_CATEGORIES = new Set(['audio', 'video', 'pdf', 'image', 'link', 'scripture', 'guidance', 'note']);
const LIB_SOURCES = new Set(['whatsapp_anjana', 'whatsapp_raj', 'whatsapp_gita_group', 'drive', 'share_target', 'manual']);
const LIB_STORAGE = new Set(['archived_verified', 'upload_pending', 'archive_entry', 'offline_local', 'cloud_only', 'import_incomplete']);
const LIB_STATUSES = new Set(['inbox', 'saved', 'archived']);

function buildLibraryPayload(user, item) {
  const rawFp = String((item && item.fingerprint) || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const fp = rawFp.length >= 8 ? rawFp.slice(0, 80) : `res_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  const created = Number(item && item.createdAt) > 0 ? Math.round(Number(item.createdAt)) : now;
  const originTs = Number(item && item.originTimestamp) > 0 ? Math.round(Number(item.originTimestamp)) : 0;
  const originDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String((item && item.originDate) || '')) ? String(item.originDate) : '';
  const refs = Array.isArray(item && item.scriptureRefs)
    ? item.scriptureRefs.slice(0, 20).map((s) => String(s || '').trim().slice(0, 40)).filter(Boolean)
    : [];
  const tags = Array.isArray(item && item.tags)
    ? item.tags.slice(0, 20).map((s) => String(s || '').trim().slice(0, 40)).filter(Boolean)
    : [];
  const docId = `${user.uid}_${fp}`;
  const payload = {
    ownerId: user.uid,
    fingerprint: fp,
    entityType: LIB_ENTITY_TYPES.has(item && item.entityType) ? item.entityType : 'resource',
    title: String((item && item.title) || 'Untitled resource').trim().slice(0, 240) || 'Untitled resource',
    category: LIB_CATEGORIES.has(item && item.category) ? item.category : 'note',
    sourceType: LIB_SOURCES.has(item && item.sourceType) ? item.sourceType : 'manual',
    sourceLabel: String((item && item.sourceLabel) || '').trim().slice(0, 120),
    sender: String((item && item.sender) || '').trim().slice(0, 80),
    originDate,
    originTimestamp: originTs,
    excerpt: String((item && item.excerpt) || '').slice(0, 2500),
    url: String((item && item.url) || '').trim().slice(0, 1000),
    scriptureRefs: refs,
    tags,
    storageStatus: LIB_STORAGE.has(item && item.storageStatus) ? item.storageStatus : 'archived_verified',
    status: LIB_STATUSES.has(item && item.status) ? item.status : 'saved',
    favorite: !!(item && item.favorite),
    notes: String((item && item.notes) || '').slice(0, 1500),
    metaJson: String((item && item.metaJson) || '{}').slice(0, 8000),
    createdAt: created,
    updatedAt: now,
  };
  return { docId, payload };
}

function subscribeLibrary(user, handlers) {
  if (!user) return () => {};
  const uid = user.uid;
  return onSnapshot(
    query(collection(db, 'bhaktiLibrary'), where('ownerId', '==', uid)),
    (snap) => {
      const items = [];
      snap.forEach((d) => {
        items.push({ id: d.id, ...d.data() });
      });
      items.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
      if (handlers.onItems) handlers.onItems(items, snap.metadata);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'bhaktiLibrary');
      } catch (wrapped) {
        if (handlers.onError) handlers.onError(wrapped);
      }
    }
  );
}

async function saveLibraryItem(item, opts) {
  const user = (opts && opts.silent) ? auth.currentUser : await ensureSignedIn();
  if (!user) return null;
  const { docId, payload } = buildLibraryPayload(user, item);
  const path = `bhaktiLibrary/${docId}`;
  try {
    await setDoc(doc(db, 'bhaktiLibrary', docId), payload);
    return { id: docId, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function saveLibraryBatch(items, opts) {
  const user = (opts && opts.silent) ? auth.currentUser : await ensureSignedIn();
  if (!user || !Array.isArray(items) || !items.length) return [];
  const saved = [];
  const CHUNK = 350;
  for (let i = 0; i < items.length; i += CHUNK) {
    const slice = items.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    const built = [];
    for (const it of slice) {
      const { docId, payload } = buildLibraryPayload(user, it);
      batch.set(doc(db, 'bhaktiLibrary', docId), payload);
      built.push({ id: docId, ...payload });
    }
    try {
      await batch.commit();
      saved.push(...built);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'bhaktiLibrary');
    }
  }
  return saved;
}

async function deleteLibraryItem(docId) {
  const user = await ensureSignedIn();
  if (!user || !docId) return;
  const path = `bhaktiLibrary/${docId}`;
  try {
    await deleteDoc(doc(db, 'bhaktiLibrary', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

const SadhanaCloud = {
  OperationType,
  auth,
  db,
  firebaseApiKey: firebaseConfig.apiKey || '',
  firebaseProjectNumber: firebaseConfig.projectNumber || '',
  getStandaloneUrl,
  isEmbedded,
  ensureSignedIn,
  requestDriveAccess,
  getDriveToken,
  clearDriveToken,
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
  subscribeLibrary,
  saveLibraryItem,
  saveLibraryBatch,
  deleteLibraryItem,
  get currentUser() {
    return auth.currentUser;
  },
};

export default SadhanaCloud;
