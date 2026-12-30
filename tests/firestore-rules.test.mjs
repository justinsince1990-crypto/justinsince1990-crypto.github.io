import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PROJECT_ID = 'modern-team-n3x0l';
const DB_PATH = '/databases/sadhana-japa-db/documents';

const rulesSource = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');

function getGcloudAccessTokenInMemory() {
  return execFileSync('gcloud', ['auth', 'print-access-token'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const OWNER_UID = 'owner_justin_uid_001';
const OTHER_UID = 'attacker_other_uid_999';
const FP_VALID = 'msg_1a2b3c4d5e6f7890';
const LIB_DOC_ID = `${OWNER_UID}_${FP_VALID}`;
const LIB_PATH = `${DB_PATH}/bhaktiLibrary/${LIB_DOC_ID}`;
const LOG_PATH = `${DB_PATH}/dailyLogs/${OWNER_UID}_2026-12-30`;
const PROF_PATH = `${DB_PATH}/sadhanaProfiles/${OWNER_UID}`;
const Q_PATH = `${DB_PATH}/mentorQuestions/${OWNER_UID}_q_1`;
const DC_PATH = `${DB_PATH}/discipleProgress/${OWNER_UID}`;

function validLibDoc(overrides = {}) {
  return {
    ownerId: OWNER_UID,
    fingerprint: FP_VALID,
    entityType: 'message',
    title: 'BG 18.66 reflection from Anjana',
    category: 'guidance',
    sourceType: 'whatsapp_anjana',
    sourceLabel: 'Anjana',
    sender: 'Anjana',
    originDate: '2026-12-20',
    originTimestamp: 1797724800000,
    excerpt: 'Focus on attentive hearing during japa.',
    url: 'https://vedabase.io/en/library/bg/18/66/',
    scriptureRefs: ['BG 18.66'],
    tags: ['guidance', 'japa'],
    storageStatus: 'archived_verified',
    status: 'saved',
    favorite: false,
    notes: '',
    metaJson: '{}',
    createdAt: 1798000000000,
    updatedAt: 1798000001000,
    ...overrides,
  };
}

function validLogDoc(overrides = {}) {
  return {
    ownerId: OWNER_UID,
    date: '2026-12-30',
    morning: 16,
    counter: 0,
    rounds: 16,
    carry: 0,
    target: 16,
    override: false,
    sick: false,
    fastBroken: false,
    gita: true,
    bm: '4:30 AM',
    note: '',
    sankalpa: 'Chant gently',
    meals: { b: true, l: true, d: false },
    altar: ['Clean the altar'],
    listen: [],
    metaJson: '{}',
    updatedAt: 1798000001000,
    ...overrides,
  };
}

function validProfileDoc(overrides = {}) {
  return {
    ownerId: OWNER_UID,
    baseTarget: 16,
    theme: 'auto',
    showPhonetics: true,
    tapGuard: true,
    vibBead: false,
    vibRound: true,
    wakeLock: true,
    chimeRound: false,
    chimeBlocks: false,
    notify: false,
    gitaTarget: 'vedabase',
    gitaCustomUrl: '',
    bookmark: 'BG 2.47',
    altarItems: ['Clean the altar'],
    plansJson: '{}',
    dayTypesJson: '{}',
    holyJson: '[]',
    audioSpeedsJson: '{}',
    prefsJson: '{}',
    mentors: { anjanaPhone: '', rajPhone: '' },
    recentListening: [],
    lastExport: '',
    backupSnooze: '',
    updatedAt: 1798000001000,
    ...overrides,
  };
}

function validQuestionDoc(overrides = {}) {
  return {
    ownerId: OWNER_UID,
    text: 'How should I balance Ekadashi rounds?',
    mentor: 'anjana',
    done: false,
    added: '2026-12-30',
    metaJson: '{}',
    updatedAt: 1798000001000,
    ...overrides,
  };
}

function validDiscipleDoc(overrides = {}) {
  return {
    ownerId: OWNER_UID,
    theme: 'auto',
    stateJson: '{"version":2}',
    updatedAt: 1798000001000,
    ...overrides,
  };
}

function reqObj({ method, docPath, authUid = null, resourceData = null }) {
  const req = {
    path: docPath,
    method,
    auth: authUid ? { uid: authUid, token: { sub: authUid, email_verified: true } } : null,
  };
  if (resourceData !== null) {
    req.resource = { data: resourceData };
  }
  return req;
}

function makeCase({ name, expectation, method, docPath, authUid = null, existingData = null, newData = null }) {
  const expression = `service cloud.firestore`;
  const testCase = {
    expectation,
    request: reqObj({ method, docPath, authUid, resourceData: newData }),
    resource: existingData ? { __name__: docPath, data: existingData } : null,
  };
  return { name, testCase };
}

const CASES = [
  // ---- bhaktiLibrary: Unauthenticated DENIED ----
  makeCase({ name: 'bhaktiLibrary: unauthenticated get DENIED', expectation: 'DENY', method: 'get', docPath: LIB_PATH, existingData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: unauthenticated list DENIED', expectation: 'DENY', method: 'list', docPath: LIB_PATH, existingData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: unauthenticated create DENIED', expectation: 'DENY', method: 'create', docPath: LIB_PATH, newData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: unauthenticated update DENIED', expectation: 'DENY', method: 'update', docPath: LIB_PATH, existingData: validLibDoc(), newData: validLibDoc({ favorite: true }) }),
  makeCase({ name: 'bhaktiLibrary: unauthenticated delete DENIED', expectation: 'DENY', method: 'delete', docPath: LIB_PATH, existingData: validLibDoc() }),

  // ---- bhaktiLibrary: Cross-user unauthorized access DENIED ----
  makeCase({ name: 'bhaktiLibrary: other user get DENIED', expectation: 'DENY', method: 'get', docPath: LIB_PATH, authUid: OTHER_UID, existingData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: other user get non-existent owner docId DENIED', expectation: 'DENY', method: 'get', docPath: LIB_PATH, authUid: OTHER_UID }),
  makeCase({ name: 'bhaktiLibrary: other user list DENIED', expectation: 'DENY', method: 'list', docPath: LIB_PATH, authUid: OTHER_UID, existingData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: other user create under owner docId DENIED', expectation: 'DENY', method: 'create', docPath: LIB_PATH, authUid: OTHER_UID, newData: validLibDoc({ ownerId: OTHER_UID }) }),
  makeCase({ name: 'bhaktiLibrary: other user update DENIED', expectation: 'DENY', method: 'update', docPath: LIB_PATH, authUid: OTHER_UID, existingData: validLibDoc(), newData: validLibDoc({ notes: 'tampered' }) }),
  makeCase({ name: 'bhaktiLibrary: other user delete DENIED', expectation: 'DENY', method: 'delete', docPath: LIB_PATH, authUid: OTHER_UID, existingData: validLibDoc() }),

  // ---- bhaktiLibrary: Schema & immutability enforcement DENIED ----
  makeCase({ name: 'bhaktiLibrary: owner create with mismatched docId DENIED', expectation: 'DENY', method: 'create', docPath: `${DB_PATH}/bhaktiLibrary/${OWNER_UID}_wrongfp1234`, authUid: OWNER_UID, newData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: owner create spoofing ownerId DENIED', expectation: 'DENY', method: 'create', docPath: LIB_PATH, authUid: OWNER_UID, newData: validLibDoc({ ownerId: OTHER_UID }) }),
  makeCase({ name: 'bhaktiLibrary: owner create invalid storageStatus DENIED', expectation: 'DENY', method: 'create', docPath: LIB_PATH, authUid: OWNER_UID, newData: validLibDoc({ storageStatus: 'public_shared' }) }),
  makeCase({ name: 'bhaktiLibrary: owner create invalid category DENIED', expectation: 'DENY', method: 'create', docPath: LIB_PATH, authUid: OWNER_UID, newData: validLibDoc({ category: 'executable' }) }),
  makeCase({ name: 'bhaktiLibrary: owner create extra unexpected field DENIED', expectation: 'DENY', method: 'create', docPath: LIB_PATH, authUid: OWNER_UID, newData: validLibDoc({ isAdmin: true }) }),
  makeCase({ name: 'bhaktiLibrary: owner update immutable ownerId DENIED', expectation: 'DENY', method: 'update', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc(), newData: validLibDoc({ ownerId: OTHER_UID }) }),
  makeCase({ name: 'bhaktiLibrary: owner update immutable fingerprint DENIED', expectation: 'DENY', method: 'update', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc(), newData: validLibDoc({ fingerprint: 'msg_ffffffffffff' }) }),
  makeCase({ name: 'bhaktiLibrary: owner update immutable entityType DENIED', expectation: 'DENY', method: 'update', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc(), newData: validLibDoc({ entityType: 'attachment' }) }),
  makeCase({ name: 'bhaktiLibrary: owner update immutable createdAt DENIED', expectation: 'DENY', method: 'update', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc(), newData: validLibDoc({ createdAt: 1798000099999 }) }),

  // ---- bhaktiLibrary: Legitimate owner operations ALLOWED ----
  makeCase({ name: 'bhaktiLibrary: owner valid create ALLOWED', expectation: 'ALLOW', method: 'create', docPath: LIB_PATH, authUid: OWNER_UID, newData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: owner valid get ALLOWED', expectation: 'ALLOW', method: 'get', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: owner valid get non-existent own docId ALLOWED', expectation: 'ALLOW', method: 'get', docPath: LIB_PATH, authUid: OWNER_UID }),
  makeCase({ name: 'bhaktiLibrary: owner valid list ALLOWED', expectation: 'ALLOW', method: 'list', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc() }),
  makeCase({ name: 'bhaktiLibrary: owner valid update ALLOWED', expectation: 'ALLOW', method: 'update', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc(), newData: validLibDoc({ favorite: true, storageStatus: 'archive_entry', notes: 'Reflect on BG 18.66', updatedAt: 1798000005000 }) }),
  makeCase({ name: 'bhaktiLibrary: owner valid delete ALLOWED', expectation: 'ALLOW', method: 'delete', docPath: LIB_PATH, authUid: OWNER_UID, existingData: validLibDoc() }),

  // ---- Existing Collections Regression (Owner-Only & Enumeration Protection) ----
  makeCase({ name: 'sadhanaProfiles: unauthenticated get DENIED', expectation: 'DENY', method: 'get', docPath: PROF_PATH, existingData: validProfileDoc() }),
  makeCase({ name: 'sadhanaProfiles: other user get DENIED', expectation: 'DENY', method: 'get', docPath: PROF_PATH, authUid: OTHER_UID, existingData: validProfileDoc() }),
  makeCase({ name: 'sadhanaProfiles: owner list enumeration DENIED', expectation: 'DENY', method: 'list', docPath: PROF_PATH, authUid: OWNER_UID, existingData: validProfileDoc() }),
  makeCase({ name: 'sadhanaProfiles: owner valid get ALLOWED', expectation: 'ALLOW', method: 'get', docPath: PROF_PATH, authUid: OWNER_UID, existingData: validProfileDoc() }),
  makeCase({ name: 'sadhanaProfiles: owner valid update ALLOWED', expectation: 'ALLOW', method: 'update', docPath: PROF_PATH, authUid: OWNER_UID, existingData: validProfileDoc(), newData: validProfileDoc({ baseTarget: 16, updatedAt: 1798000002000 }) }),

  makeCase({ name: 'dailyLogs: unauthenticated get DENIED', expectation: 'DENY', method: 'get', docPath: LOG_PATH, existingData: validLogDoc() }),
  makeCase({ name: 'dailyLogs: other user update DENIED', expectation: 'DENY', method: 'update', docPath: LOG_PATH, authUid: OTHER_UID, existingData: validLogDoc(), newData: validLogDoc({ rounds: 0 }) }),
  makeCase({ name: 'dailyLogs: owner update immutable date DENIED', expectation: 'DENY', method: 'update', docPath: LOG_PATH, authUid: OWNER_UID, existingData: validLogDoc(), newData: validLogDoc({ date: '2026-12-31' }) }),
  makeCase({ name: 'dailyLogs: owner valid create ALLOWED', expectation: 'ALLOW', method: 'create', docPath: LOG_PATH, authUid: OWNER_UID, newData: validLogDoc() }),

  makeCase({ name: 'mentorQuestions: other user get DENIED', expectation: 'DENY', method: 'get', docPath: Q_PATH, authUid: OTHER_UID, existingData: validQuestionDoc() }),
  makeCase({ name: 'mentorQuestions: owner update immutable added DENIED', expectation: 'DENY', method: 'update', docPath: Q_PATH, authUid: OWNER_UID, existingData: validQuestionDoc(), newData: validQuestionDoc({ added: '2026-12-31' }) }),
  makeCase({ name: 'mentorQuestions: owner valid create ALLOWED', expectation: 'ALLOW', method: 'create', docPath: Q_PATH, authUid: OWNER_UID, newData: validQuestionDoc() }),

  makeCase({ name: 'discipleProgress: other user get DENIED', expectation: 'DENY', method: 'get', docPath: DC_PATH, authUid: OTHER_UID, existingData: validDiscipleDoc() }),
  makeCase({ name: 'discipleProgress: owner list enumeration DENIED', expectation: 'DENY', method: 'list', docPath: DC_PATH, authUid: OWNER_UID, existingData: validDiscipleDoc() }),
  makeCase({ name: 'discipleProgress: owner valid create ALLOWED', expectation: 'ALLOW', method: 'create', docPath: DC_PATH, authUid: OWNER_UID, newData: validDiscipleDoc() }),
];

test('Firestore Security Rules: all owner-only, unauthorized-access, schema & immutability tests pass on Firebase Rules Engine', async () => {
  const token = getGcloudAccessTokenInMemory();
  assert.ok(token.length > 10, 'gcloud access token required for Firebase Rules Engine test');

  const resp = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PROJECT_ID}:test`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-goog-user-project': PROJECT_ID,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      source: {
        files: [{ name: 'firestore.rules', content: rulesSource }],
      },
      testSuite: {
        testCases: CASES.map((c) => c.testCase),
      },
    }),
  });

  const data = await resp.json();
  assert.equal(resp.status, 200, `Firebase Rules test API failed (${resp.status}): ${JSON.stringify(data).slice(0, 600)}`);
  assert.equal((data.issues || []).length, 0, `Firestore rules syntax/compile issues: ${JSON.stringify(data.issues)}`);
  assert.equal((data.testResults || []).length, CASES.length, 'Expected one result per test case');

  const failures = [];
  for (let i = 0; i < CASES.length; i++) {
    const res = data.testResults[i];
    if (res.state !== 'SUCCESS') {
      failures.push(`FAIL [${i}] ${CASES[i].name} (expected ${CASES[i].testCase.expectation}): ${JSON.stringify(res)}`);
    }
  }
  assert.equal(failures.length, 0, `Firestore security rules test failures:\n${failures.join('\n')}`);
});
