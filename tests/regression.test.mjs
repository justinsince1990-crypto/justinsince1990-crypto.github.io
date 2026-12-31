import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function loadSadhanaLogic() {
  const html = fs.readFileSync(path.join(ROOT, 'sadhana-japa/index.html'), 'utf8');
  const start = html.indexOf('var SL = (function () {');
  assert.ok(start > 0, 'SL module start not found in sadhana-japa/index.html');
  const endMarker = '})();';
  const end = html.indexOf(endMarker, start);
  assert.ok(end > start, 'SL module end not found in sadhana-japa/index.html');
  const code = html.slice(start, end + endMarker.length) + '\nSL;';
  const ctx = vm.createContext({ Intl });
  return { html, SL: vm.runInContext(code, ctx) };
}

function loadDiscipleLogic() {
  const logicCode = fs.readFileSync(path.join(ROOT, 'disciple-course/logic.js'), 'utf8');
  const dataCode = fs.readFileSync(path.join(ROOT, 'disciple-course/data.js'), 'utf8');
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(dataCode, ctx);
  vm.runInContext(logicCode, ctx);
  return { DC: ctx.DC || ctx.window.DC, COURSE: ctx.COURSE || ctx.window.COURSE };
}

const { html: sadhanaHtml, SL } = loadSadhanaLogic();
const { DC, COURSE } = loadDiscipleLogic();

test('Sadhana Japa: zero hidden chanting timers or pace analytics', () => {
  for (const forbidden of ['paceStats', 'paceMs', 'curStart', 'curElapsed', 'slowDown', 'eta', 'paceLog']) {
    assert.equal(SL[forbidden], undefined, `SL must not expose ${forbidden}`);
  }
  const withoutDeletes = sadhanaHtml.replace(/delete\s+[a-zA-Z0-9_.]+\s*;/g, '');
  assert.equal(/\b(paceStats|paceMs|curElapsed|slowDown|paceLog|curStart)\b/.test(withoutDeletes), false);
});

test('Sadhana Japa: idempotent bead counting, stable round IDs, undo, and round correction', () => {
  const day = SL.newDay('2026-12-30', 16, 0);
  day.morning = 4;
  assert.equal(SL.totalRounds(day), 4);
  assert.equal(SL.beadsInRound(0), 0);

  let roundId = null;
  for (let i = 0; i < 108; i++) {
    const res = SL.tapBead(day);
    if (res && res.completed) roundId = res.roundId;
  }
  assert.ok(roundId && roundId.startsWith('r_2026-12-30_1_'));
  assert.equal(day.counter, 108);
  assert.equal(day.roundIds.length, 1);
  assert.equal(SL.totalRounds(day), 5);

  const u = SL.undoBead(day);
  assert.equal(u.undoneRound, true);
  assert.equal(day.counter, 107);
  assert.equal(day.roundIds.length, 0);

  // Re-complete round and test safe full-round correction
  SL.tapBead(day);
  assert.equal(SL.totalRounds(day), 5);
  assert.equal(SL.undoCompletedRound(day), true);
  assert.equal(day.counter, 0);
  assert.equal(SL.totalRounds(day), 4);
});

test('Sadhana Japa: conflict-safe multi-device merge preserves offline rounds and notes', () => {
  const localDay = Object.assign(SL.newDay('2026-12-30', 16, 0), {
    morning: 4,
    counter: 108 + 25,
    roundIds: ['r_phone_1'],
    altar: { 'Clean the altar': true },
    listen: [{ what: 'SB class', minutes: 30 }],
    note: 'Chanted calmly',
    _dirtyAt: 2000,
  });
  const remoteDay = Object.assign(SL.newDay('2026-12-30', 16, 0), {
    morning: 4,
    counter: 108,
    roundIds: ['r_laptop_1'],
    altar: { 'Offer water to Tulasi': true },
    listen: [{ what: 'SB class', minutes: 30 }, { what: 'Kirtan', minutes: 15 }],
    sankalpa: 'Remember Krishna before meals',
    updatedAt: 1500,
  });
  const merged = SL.mergeDailyLog(localDay, remoteDay);
  assert.equal(merged.roundIds.length, 2);
  assert.equal(SL.roundsFromCounter(merged.counter), 2);
  assert.equal(SL.beadsInRound(merged.counter), 25);
  assert.equal(merged.altar['Clean the altar'], true);
  assert.equal(merged.altar['Offer water to Tulasi'], true);
  assert.equal(merged.listen.length, 2);
  assert.equal(merged.note, 'Chanted calmly');
  assert.equal(merged.sankalpa, 'Remember Krishna before meals');
});

test('Sadhana Japa: multi-day gentle round recovery planner, sick days, and overrides', () => {
  const s = SL.blankState('2026-12-29');
  s.settings.recoveryMode = 'spread';
  s.settings.recoveryMaxPerDay = 2;
  s.today.morning = 8; // 8 short of 16
  assert.equal(SL.rollover(s, '2026-12-30'), true);
  // Base commitment stays untouched until user explicitly accepts
  assert.equal(s.today.target, 16);

  const sug = SL.computeRecoverySuggestion(s, '2026-12-30');
  assert.equal(sug.kind, 'suggested');
  assert.equal(sug.shortfall, 8);
  assert.equal(sug.maxPerDay, 2);
  assert.equal(sug.daysLeft, 4);

  // Accept spreads +2/day
  assert.equal(SL.acceptRecovery(s, '2026-12-30'), true);
  assert.equal(s.today.target, 18);
  assert.equal(s.today.recoveryRounds, 2);

  // Pause returns to base 16 without discarding remaining
  SL.pauseRecovery(s, true);
  assert.equal(s.today.target, 16);
  SL.pauseRecovery(s, false);
  assert.equal(s.today.target, 18);

  // Completing 18 rounds credits 2 recovery rounds on rollover (8 -> 6 remaining)
  s.today.morning = 18;
  SL.rollover(s, '2026-12-31');
  assert.equal(s.settings.recoveryPlan.remaining, 6);
  assert.equal(s.today.target, 18);

  // Sick day prevents any new recovery suggestion
  SL.dismissRecovery(s, '2026-12-31');
  s.today.sick = true;
  s.today.dayType = 'sick';
  s.today.morning = 2;
  SL.rollover(s, '2027-01-01');
  assert.equal(SL.carryInfo(s, '2027-01-01').carry, 0);
  assert.equal(SL.computeRecoverySuggestion(s, '2027-01-01'), null);

  // Next-day mode compatibility
  s.settings.recoveryMode = 'next-day';
  s.today.sick = false;
  s.today.dayType = null;
  s.today.morning = 12;
  SL.rollover(s, '2027-01-02');
  assert.equal(s.today.target, 20);
});

test('Sadhana Japa: adaptive daily planning redistributes remaining rounds while protecting fixed blocks', () => {
  const plans = SL.defaultPlans();
  // Late morning (8:30 AM = 510 min), morning window (4:50-6:10) already passed, 2/16 done (14 left)
  const ad = SL.buildAdaptivePlan(plans.weekday, {
    nowMin: 8 * 60 + 30,
    completedRounds: 2,
    targetRounds: 16,
    dayType: 'weekday',
    locked: false,
  });
  assert.equal(ad.changed, true);
  // Fixed blocks (Wake, Bed) remain fixed and untouched
  const wake = ad.blocks.find((b) => b.kind === 'wake');
  const bed = ad.blocks.find((b) => b.kind === 'bed');
  assert.equal(wake.fixed, true);
  assert.equal(wake.start, '04:25');
  assert.equal(bed.fixed, true);
  assert.equal(bed.start, '22:00');
  // Evening window is gently capped (<= 8 rounds) to protect bedtime; overflow noted calmly
  const eve = ad.blocks.find((b) => b.start === '20:30');
  assert.ok(eve.rounds <= 8, `Expected evening rounds <= 8, got ${eve.rounds}`);

  // Locked plan or sick day makes zero unsolicited adjustments
  const lockedAd = SL.buildAdaptivePlan(plans.weekday, { nowMin: 510, completedRounds: 2, targetRounds: 16, dayType: 'weekday', locked: true });
  assert.equal(lockedAd.changed, false);
  const sickAd = SL.buildAdaptivePlan(plans.weekday, { nowMin: 510, completedRounds: 0, targetRounds: 16, dayType: 'sick', locked: false });
  assert.equal(sickAd.changed, false);
});

test('Sadhana Japa: morning recognition (separate from wake time), 4-state activities, context & tomorrow preview', () => {
  const day = SL.newDay('2026-12-30', 16, 0);
  SL.noteFirstActivity(day, 'japa', '05:10');
  assert.equal(day.firstActivityAt, '05:10');
  assert.equal(day.firstJapaAt, '05:10');
  // Must NOT assume first bead tap is wake-up time
  assert.equal(day.bm, '');
  assert.equal(day.wakeConfirmed, false);

  // 4-state activity tracking
  assert.equal(SL.getActivityState(day, 'gita'), 'not_recorded');
  SL.setActivityState(day, 'gita', 'not_applicable');
  assert.equal(SL.getActivityState(day, 'gita'), 'not_applicable');
  assert.equal(day.gita, false);
  SL.setActivityState(day, 'gita', 'completed');
  assert.equal(day.gita, true);

  // Dashboard context by hour + manual override
  assert.equal(SL.dashboardContext(6, 'auto'), 'morning');
  assert.equal(SL.dashboardContext(14, 'auto'), 'daytime');
  assert.equal(SL.dashboardContext(19, 'auto'), 'evening');
  assert.equal(SL.dashboardContext(22, 'auto'), 'night');
  assert.equal(SL.dashboardContext(6, 'evening'), 'evening');

  // Tomorrow preview detects upcoming Ekadashi & configured extra rounds
  const st = SL.blankState('2027-01-01');
  st.settings.ekadashiExtraRounds = 4;
  const holy = [{ type: 'ekadashi', name: 'Saphala Ekadasi', date: '2027-01-02', breakDate: '2027-01-03', bfStart: '11:12' }];
  const prev = SL.buildTomorrowPreview(st, '2027-01-01', holy);
  assert.equal(prev.date, '2027-01-02');
  assert.equal(prev.dayType, 'festival');
  assert.equal(prev.holyExtra, 4);
  assert.equal(prev.plannedTotal, 20);
});

test('Sadhana Japa: calendar expiration detection & timezone-safe dates', () => {
  const holy = [{ type: 'ekadashi', name: 'Saphala Ekadasi', date: '2027-12-23', breakDate: '2027-12-24' }];
  assert.equal(SL.calendarStatus(holy, '2026-12-30').expiringSoon, false);
  assert.equal(SL.calendarStatus(holy, '2027-11-15').expiringSoon, true);
  assert.equal(SL.calendarStatus(holy, '2028-01-01').expired, true);
  const dk = SL.dateKey(new Date('2026-12-30T15:00:00Z'), 'America/Chicago');
  assert.equal(dk, '2026-12-30');
});

test('Sadhana Japa: streak, theme, WhatsApp encoding, and Kartik preservation', () => {
  const history = {
    '2026-12-27': { rounds: 16, target: 16 },
    '2026-12-28': { rounds: 16, target: 16 },
    '2026-12-29': { rounds: 4, target: 16, sick: true },
  };
  const today = SL.newDay('2026-12-30', 16, 0);
  today.morning = 16;
  assert.equal(SL.streak(history, today), 3);

  assert.equal(SL.themeFor('auto', 5), 'oled');
  assert.equal(SL.themeFor('auto', 10), 'day');
  assert.equal(SL.themeFor('auto', 18), 'dusk');
  assert.equal(SL.themeFor('auto', 22), 'oled');

  assert.equal(SL.cleanPhone('+1 (806) 555-0199'), '18065550199');
  assert.equal(SL.waUrl('+1 (806) 555-0199', 'Hare Krishna'), 'https://wa.me/18065550199?text=Hare%20Krishna');
  assert.equal(SL.seedHistory()['2026-11-17'].rounds, 14);
});

test('Disciple Course: v2 state migration, dated progress, quiz review toggle, backup', () => {
  const st = DC.blankState();
  assert.equal(st.version, 2);
  DC.setProgress(st, 'l2', true, '2026-12-30');
  const pStats = DC.progressStats(st, COURSE.lessons.map((l) => l.id));
  assert.equal(pStats.done, 1);
  assert.equal(st.progressDates.l2, '2026-12-30');
  assert.equal(st.lastLessonId, 'l2');
  DC.markReview(st, 'q1');
  assert.deepEqual(Array.from(st.quiz.marked), ['q1']);
  DC.unmarkReview(st, 'q1');
  assert.deepEqual(Array.from(st.quiz.marked), []);
  assert.equal(DC.importBackup(DC.exportBackup(st)).progress.l2, true);
});

function loadCompanionLogic() {
  const code = fs.readFileSync(path.join(ROOT, 'sadhana-japa/companion-logic.js'), 'utf8');
  const ctx = vm.createContext({ module: { exports: {} }, exports: {}, Date, Math, JSON, Object, Array, String });
  vm.runInContext(code, ctx);
  return ctx.module.exports;
}

const SC = loadCompanionLogic();

test('Phase 2: Mentor Hub check-in status, 5-state guidance lifecycle & privacy-safe WhatsApp drafts', () => {
  const profiles = SC.defaultMentorProfiles();
  assert.equal(profiles.anjana.reportPrefs.reflections, false);
  assert.equal(profiles.raj.reportPrefs.reflections, false);

  // Sunday check-in for Anjana (day: 0); 2026-12-27 is Sunday, 2026-12-26 is Saturday
  assert.equal(SC.mentorCheckInStatus(profiles.anjana, '2026-12-27').dueToday, true);
  assert.equal(SC.mentorCheckInStatus(profiles.anjana, '2026-12-26').approaching, true);
  profiles.anjana.lastConfirmedAt = '2026-12-27T18:05';
  assert.equal(SC.mentorCheckInStatus(profiles.anjana, '2026-12-27').sentToday, true);

  // 5-state question/guidance normalization & filtering
  const q1 = {
    id: 'q1', text: 'How to chant more attentively?', mentor: 'anjana', done: false, added: '2026-12-28',
    metaJson: SC.serializeQuestionMeta({ status: 'applying', guidance: 'Hear each syllable clearly', application: 'Sit upright for first 4 rounds', revisitDate: '2026-12-30' }),
  };
  const q2 = { id: 'q2', text: 'Question for Raj', mentor: 'raj', done: false, added: '2026-12-29' };
  const norm1 = SC.normalizeQuestion(q1);
  assert.equal(norm1.status, 'applying');
  assert.equal(norm1.guidance, 'Hear each syllable clearly');
  assert.equal(SC.upcomingRevisits([q1, q2], '2026-12-30').length, 1);
  assert.equal(SC.filterQuestions([q1, q2], 'anjana', 'applying', 'syllable').length, 1);

  // Privacy-safe report: reflections EXCLUDED by default, included only when explicitly toggled
  const st = SL.blankState('2026-12-30');
  st.today.morning = 16;
  st.today.note = 'SECRET_PERSONAL_REFLECTION';
  st.today.sankalpa = 'SECRET_SANKALPA';
  st.anjana = [q1, q2];
  const draftDefault = SC.buildMentorReport('anjana', st, { progress: { l2: true }, progressDates: { l2: '2026-12-30' } }, { scope: 'daily' }, SL);
  assert.ok(draftDefault.includes('Hare Krishna Anjana'));
  assert.ok(draftDefault.includes('16/16 rounds'));
  assert.ok(draftDefault.includes('Disciple Course: 1 lesson'));
  assert.ok(!draftDefault.includes('SECRET_PERSONAL_REFLECTION'), 'Reflections must be excluded by default');
  assert.ok(!draftDefault.includes('SECRET_SANKALPA'), 'Sankalpa must be excluded by default');

  const draftWithRefl = SC.buildMentorReport('anjana', st, null, { scope: 'daily', prefsOverride: { reflections: true } }, SL);
  assert.ok(draftWithRefl.includes('SECRET_PERSONAL_REFLECTION'));
});

test('Phase 3: Unified Scripture (never auto-marks read on link open), Reference Search, Backup Preview & Obsidian Exports', () => {
  const books = SC.defaultScriptures();
  const bg = books[0];
  bg.loc = '2.47';
  assert.equal(SC.scriptureUrl(bg), 'https://vedabase.io/en/library/bg/2/47/');
  SC.recordScriptureOpened(bg);
  assert.equal(bg.lastOpenedLoc, '2.47');
  assert.equal(bg.lastConfirmedDate, '', 'Opening external link must NEVER mark study confirmed');
  SC.confirmScriptureStudy(bg, '2026-12-30', '2.48', 'Steadiness in devotion');
  assert.equal(bg.lastConfirmedDate, '2026-12-30');
  assert.equal(bg.loc, '2.48');

  const hits = SC.searchReferenceLibrary(
    [{ id: 'guru', title: 'Sri Guru pranama' }],
    [{ id: 'r1', category: 'Prabhupāda teaching', title: 'Chanting sincerely', body: 'Always remember Krishna' }],
    [],
    'krishna'
  );
  assert.equal(hits.length, 1);

  const cur = SL.blankState('2026-12-30');
  cur.history['2026-12-28'] = { rounds: 16, target: 16 };
  const inc = SL.blankState('2026-12-30');
  inc.history['2026-12-28'] = { rounds: 16, target: 16 };
  inc.history['2026-12-29'] = { rounds: 16, target: 16 };
  const backup = SC.buildVersionedBackup(inc);
  assert.equal(backup.schemaVersion, 3);
  assert.equal(backup.includesLocalAudio, false);
  const preview = SC.parseAndPreviewBackup(JSON.stringify(backup), cur);
  assert.equal(preview.ok, true);
  assert.equal(preview.newDays, 1);
  assert.equal(preview.overlapDays, 1);

  const mdGuide = SC.buildObsidianExport('guidance', cur, null, SL);
  assert.ok(mdGuide.startsWith('---\ntype: mentor-guidance'));
  const mdScr = SC.buildObsidianExport('scripture', cur, null, SL);
  assert.ok(mdScr.includes('[[Bhagavad-gītā As It Is]]'));
});

test('Phase 4 & 5: Local Intelligence (>=7d evidence guard), Quiet Hours, Remembrance Suppression & Quiet Diagnostics', () => {
  const st = SL.blankState('2026-12-30');
  // Insufficient history (<7 non-sick days) produces zero pattern insights
  assert.equal(SC.generateLocalInsights(st.history, st.today, st.settings, SL).length, 0);

  // Yesterday sick day produces gentle return observation
  st.history['2026-12-29'] = { rounds: 4, target: 16, sick: true };
  const ins = SC.generateLocalInsights(st.history, st.today, st.settings, SL);
  assert.equal(ins.length, 1);
  assert.ok(ins[0].title.includes('Gentle return'));

  // Quiet hours & active chanting strictly suppress remembrance prompts
  const np = { important: true, helpful: true, optional: true, quietStart: '21:30', quietEnd: '04:15' };
  assert.equal(SC.isInQuietHours(22 * 60, np), true);
  assert.equal(SC.isInQuietHours(3 * 60, np), true);
  assert.equal(SC.isInQuietHours(10 * 60, np), false);
  assert.equal(SC.pickRemembrancePrompt('2026-12-30', 10, np, [], true, ''), null, 'Suppressed while chanting');
  assert.equal(SC.pickRemembrancePrompt('2026-12-30', 22, np, [], false, ''), null, 'Suppressed in quiet hours');
  assert.ok(SC.pickRemembrancePrompt('2026-12-30', 10, np, [], false, '') !== null);

  // Quiet diagnostics stays silent when everything is healthy
  assert.equal(SC.runQuietDiagnostics({ syncState: 'ok', signedIn: true, notifEnabled: false, calStatus: { expired: false, expiringSoon: false }, backupDue: false, swUpdatePending: false }).length, 0);
  // Surfaces actionable issue when notifications are denied while enabled
  assert.equal(SC.runQuietDiagnostics({ syncState: 'ok', signedIn: true, notifEnabled: true, notifPermission: 'denied', calStatus: { expired: false, expiringSoon: false } }).length, 1);
});

test('Static syntax, SW cache isolation, Share Target & privacy invariants across both apps', () => {
  for (const rel of ['sadhana-japa/index.html', 'disciple-course/index.html']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const scripts = [...src.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
      .map((m) => m[1])
      .filter((code) => code.trim().length > 0);
    assert.ok(scripts.length >= 1, `Expected inline scripts in ${rel}`);
    for (const code of scripts) {
      assert.doesNotThrow(() => new Function(code), `Syntax error in inline script of ${rel}`);
    }
  }
  for (const jsRel of [
    'sadhana-japa/companion-logic.js',
    'sadhana-japa/companion-ui.js',
    'sadhana-japa/library-logic.js',
    'sadhana-japa/zip-reader.js',
    'sadhana-japa/drive-client.js',
    'sadhana-japa/library-ui.js',
    'disciple-course/logic.js',
  ]) {
    const code = fs.readFileSync(path.join(ROOT, jsRel), 'utf8');
    assert.doesNotThrow(() => new Function(code), `Syntax error in ${jsRel}`);
  }
  // Companion UI & BhaktiLibraryUI must never crash if called before init(api)
  const uiCtx = vm.createContext({ window: {}, document: { getElementById: () => null }, SC });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'sadhana-japa/companion-ui.js'), 'utf8'), uiCtx);
  assert.doesNotThrow(() => uiCtx.SadhanaCompanion.ensureSettingsDefaults());

  const libUiCtx = vm.createContext({ window: {}, document: { getElementById: () => null } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'sadhana-japa/library-ui.js'), 'utf8'), libUiCtx);
  assert.doesNotThrow(() => libUiCtx.BhaktiLibraryUI.render());

  // Service workers must isolate their cache prefixes and precache all Bhakti Library assets + Share Target
  const sjSw = fs.readFileSync(path.join(ROOT, 'sadhana-japa/sw.js'), 'utf8');
  const dcSw = fs.readFileSync(path.join(ROOT, 'disciple-course/sw.js'), 'utf8');
  assert.ok(sjSw.includes("var PREFIX = 'sadhana-japa-'"));
  assert.ok(sjSw.includes('./companion-logic.js'));
  assert.ok(sjSw.includes('./companion-ui.js'));
  assert.ok(sjSw.includes('./library-logic.js'));
  assert.ok(sjSw.includes('./zip-reader.js'));
  assert.ok(sjSw.includes('./drive-client.js'));
  assert.ok(sjSw.includes('./library-ui.js'));
  assert.ok(sjSw.includes('./icon-192.png'));
  assert.ok(sjSw.includes('./icon-512.png'));
  assert.ok(sjSw.includes('./icon-maskable-192.png'));
  assert.ok(sjSw.includes('./icon-maskable-512.png'));
  assert.ok(sjSw.includes('/share-target'));
  assert.ok(sjSw.includes(".endsWith('.webmanifest')"), 'Sadhana Japa SW must serve manifest network-first');
  assert.ok(dcSw.includes("var PREFIX = 'disciple-course-'"));
  assert.ok(dcSw.includes(".endsWith('.webmanifest')"), 'Disciple Course SW must serve manifest network-first');

  // Manifests MUST have distinct resolved manifest IDs on the same origin (W3C id resolves against origin, not subpath!)
  const ORIGIN = 'https://justinsince1990-crypto.github.io';
  const sjManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'sadhana-japa/manifest.webmanifest'), 'utf8'));
  const dcManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'disciple-course/manifest.webmanifest'), 'utf8'));
  const sjResolvedId = new URL(sjManifest.id, ORIGIN).href;
  const dcResolvedId = new URL(dcManifest.id, ORIGIN).href;
  assert.equal(sjResolvedId, `${ORIGIN}/sadhana-japa/`);
  assert.equal(dcResolvedId, `${ORIGIN}/disciple-course/`);
  assert.notEqual(sjResolvedId, dcResolvedId, 'Sadhana Japa and Disciple Course MUST NEVER share the same resolved manifest ID');

  // WebAPK icon validity: PNG-only 192/512 with separate any & maskable entries (zero SVG sizes:any -> Chromium #40925759)
  for (const [dir, m] of [['sadhana-japa', sjManifest], ['disciple-course', dcManifest]]) {
    assert.equal(m.icons.some((ic) => ic.type === 'image/svg+xml' || ic.sizes === 'any'), false, `${dir} manifest must not include SVG/sizes:any icons`);
    assert.equal(m.icons.some((ic) => String(ic.purpose || '').includes(' ')), false, `${dir} manifest must keep any and maskable purposes separate`);
    for (const [sz, purp] of [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable']]) {
      const hit = m.icons.find((ic) => ic.sizes === sz && ic.purpose === purp && ic.type === 'image/png');
      assert.ok(hit, `${dir} manifest missing ${sz} ${purp} PNG icon`);
      const diskPath = path.join(ROOT, hit.src.replace(/^\//, ''));
      assert.ok(fs.existsSync(diskPath), `Missing PNG file on disk: ${hit.src}`);
    }
  }

  // Share Target validity: action inside scope, POST multipart/form-data, no */* wildcard
  assert.equal(sjManifest.share_target.action, '/sadhana-japa/share-target');
  assert.ok(sjManifest.share_target.action.startsWith(sjManifest.scope));
  assert.equal(sjManifest.share_target.method, 'POST');
  assert.equal(sjManifest.share_target.enctype, 'multipart/form-data');
  const acceptList = sjManifest.share_target.params.files[0].accept;
  assert.equal(acceptList.includes('*/*'), false, 'Share target accept must not use */*');
  assert.ok(acceptList.includes('audio/*') && acceptList.includes('video/*') && acceptList.includes('image/*') && acceptList.includes('application/pdf') && acceptList.includes('application/zip'));

  // Strictly drive.file scope only — NEVER broad drive or drive.readonly scopes anywhere in source!
  const cloudSrc = fs.readFileSync(path.join(ROOT, 'src/cloud-sync.js'), 'utf8');
  assert.ok(cloudSrc.includes('https://www.googleapis.com/auth/drive.file'));
  assert.equal(/googleapis\.com\/auth\/drive(?!\.file)\b/.test(cloudSrc), false, 'Must NEVER request broad Drive scope');
  assert.equal(/drive\.readonly/.test(cloudSrc), false, 'Must NEVER request drive.readonly scope');

  // Google Picker on Starter Tier must NEVER pass Firebase's restricted API key to setDeveloperKey
  const driveSrc = fs.readFileSync(path.join(ROOT, 'sadhana-japa/drive-client.js'), 'utf8');
  assert.equal(driveSrc.includes('setDeveloperKey(Cloud.firebaseApiKey)'), false, 'Must NEVER pass Firebase API key to Picker');
  assert.ok(driveSrc.includes('.setAppId(Cloud.firebaseProjectNumber)'));
  assert.ok(driveSrc.includes('.setOAuthToken(verified.token)'));
  assert.ok(driveSrc.includes('.setOrigin(pickerOrigin)'));
  assert.ok(driveSrc.includes('DocsViewMode.LIST'));

  // No real hardcoded 10-digit phone numbers (ignoring standard 555 placeholder examples)
  for (const rel of [
    'sadhana-japa/index.html',
    'sadhana-japa/companion-logic.js',
    'sadhana-japa/companion-ui.js',
    'sadhana-japa/library-logic.js',
    'sadhana-japa/zip-reader.js',
    'sadhana-japa/drive-client.js',
    'sadhana-japa/library-ui.js',
    'disciple-course/index.html',
    'src/cloud-sync.js',
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const matches = [...src.matchAll(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/g)]
      .map((m) => m[0])
      .filter((m) => !/\b555\b/.test(m));
    assert.deepEqual(matches, [], `Unexpected phone-like pattern in ${rel}`);
  }
});

/* ---------- Stage 1–5 Bhakti Library & Bounded-Memory ZIP/ZIP64 Tests ---------- */
const blCtx = vm.createContext({ globalThis: {}, URL });
blCtx.globalThis = blCtx;
vm.runInContext(fs.readFileSync(path.join(ROOT, 'sadhana-japa/library-logic.js'), 'utf8'), blCtx);
const BL = blCtx.BL;

const zrCtx = vm.createContext({
  DecompressionStream,
  TextDecoder,
  TextEncoder,
  AbortController,
  Response,
  Headers,
  Uint8Array,
  DataView,
  Number,
  Math,
  Error,
  Promise,
  setTimeout,
  clearTimeout,
});
zrCtx.globalThis = zrCtx;
vm.runInContext(fs.readFileSync(path.join(ROOT, 'sadhana-japa/zip-reader.js'), 'utf8'), zrCtx);
const ZipReader = zrCtx.ZipReader;

test('Bhakti Library: untrusted input sanitization, separate fingerprints & scripture extraction', () => {
  assert.equal(BL.safeHref('javascript:alert(1)'), '');
  assert.equal(BL.safeHref('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(BL.safeHref('https://vedabase.io/en/library/bg/2/47/'), 'https://vedabase.io/en/library/bg/2/47/');
  assert.equal(BL.sanitizePath('../../etc/passwd'), 'etc/passwd');
  assert.equal(BL.sanitizeText('Hello\u0000\u0007World'), 'HelloWorld');

  // Separate entity identities must NEVER collide
  const msgFp = BL.fingerprintMessage('whatsapp_anjana', 'Anjana', '2026-12-20', 'AUD-20261220.mp3', '10:00');
  const attFp = BL.fingerprintAttachment('whatsapp_anjana', 'AUD-20261220.mp3', 102400, '');
  const resFp = BL.fingerprintResource('manual', 'AUD-20261220.mp3', '');
  assert.ok(msgFp.startsWith('msg_'));
  assert.ok(attFp.startsWith('att_'));
  assert.ok(resFp.startsWith('res_'));
  assert.notEqual(msgFp, attFp);
  assert.notEqual(attFp, resFp);

  const refs = BL.extractScriptureRefs('Please read BG 2.47, Srimad-Bhagavatam 1.2.6 and CC Adi 1.1 today');
  assert.ok(refs.includes('BG 2.47'));
  assert.ok(refs.includes('SB 1.2.6'));
  assert.ok(refs.includes('CC Adi 1.1'));
  assert.equal(BL.vedabaseLinkForRef('BG 2.47'), 'https://vedabase.io/en/library/bg/2/47/');
});

test('Bhakti Library: Android & iOS WhatsApp chat parsing, attachment pairing & filename-only match guardrail', () => {
  const androidChat = [
    '12/10/2026, 7:15 AM - Messages and calls are end-to-end encrypted. No one outside of this chat can read or listen to them.',
    '12/10/2026, 7:16 AM - Anjana: Hare Krishna! Please listen to this class on BG 18.66',
    'It explains surrender very gently.',
    '12/10/2026, 7:17 AM - Anjana: AUD-20261210-WA0001.opus (file attached)',
    '12/10/2026, 7:18 AM - Justin: ok',
    '12/10/2026, 7:19 AM - Anjana: https://vedabase.io/en/library/bg/18/66/ — meditate on this verse',
  ].join('\n');

  const archiveEntries = [
    { path: 'media/AUD-20261210-WA0001.opus', uncompressedSize: 524288, compressedSize: 510000, crc32: 0x12345678, compressionMethod: 0, localHeaderOffset: 100 },
  ];
  const parsed = BL.parseWhatsAppChat(androidChat, {
    sourceType: 'whatsapp_anjana',
    sourceLabel: 'Anjana Chat',
    archiveFileId: 'drv_zip_123',
    archiveFileName: 'Anjana_Export.zip',
    archiveEntries,
  });

  // System msg skipped; multi-line guidance + audio attachment + Vedabase link kept; "ok" filtered as low-value
  assert.equal(parsed.stats.skippedSystem, 1);
  assert.equal(parsed.stats.lowValueChatter, 1);
  assert.equal(parsed.stats.attachmentItems, 1);
  assert.ok(parsed.items.length >= 3);

  const att = parsed.items.find((x) => x.entityType === 'attachment');
  assert.ok(att);
  assert.equal(att.category, 'audio');
  assert.equal(att.storageStatus, 'archive_entry');
  const attMeta = BL.parseItemMeta(att);
  assert.equal(attMeta.archive.fileId, 'drv_zip_123');
  assert.equal(attMeta.archive.entryPath, 'media/AUD-20261210-WA0001.opus');

  // iOS format also parses cleanly
  const iosChat = '[12/11/26, 8:05:10 AM] Raj: Always chant patiently and read SB 1.2.6 every morning.\n[12/11/26, 8:06:00 AM] Raj: <attached: 00000012-NOTES.pdf>';
  const iosParsed = BL.parseWhatsAppChat(iosChat, { sourceType: 'whatsapp_raj', sourceLabel: 'Raj' });
  assert.equal(iosParsed.stats.attachmentItems, 1);
  assert.ok(iosParsed.items.some((x) => x.category === 'pdf' && x.entityType === 'attachment'));

  // Drive matching: filename-only AND filename+size MUST be 'suggested' (confirm); only cryptographic checksum is 'verified'
  const filenameOnly = BL.matchDriveFileToLibrary({ id: 'f1', name: 'AUD-20261210-WA0001.opus', size: 999999 }, [att]);
  assert.equal(filenameOnly.kind, 'suggested');
  assert.equal(filenameOnly.reason, 'filename-only');
  const sizeMatchOnly = BL.matchDriveFileToLibrary({ id: 'f2', name: 'AUD-20261210-WA0001.opus', size: 524288 }, [att]);
  assert.equal(sizeMatchOnly.kind, 'suggested');
  assert.equal(sizeMatchOnly.reason, 'filename+size');
  const attWithHash = Object.assign({}, att, { meta: Object.assign({}, att.meta, { contentHash: 'abc123deadbeef' }) });
  const hashMatch = BL.matchDriveFileToLibrary({ id: 'f3', name: 'AUD-20261210-WA0001.opus', size: 524288, md5Checksum: 'abc123deadbeef' }, [attWithHash]);
  assert.equal(hashMatch.kind, 'verified');
  assert.equal(hashMatch.reason, 'checksum');

  // Study relevance & Obsidian export
  const bgRel = BL.relatedToBook(parsed.items, { id: 'bg', title: 'Bhagavad-gita As It Is', short: 'BG' });
  assert.ok(bgRel.length >= 1);
  const md = BL.buildLibraryObsidianMarkdown(parsed.items, '2026-12-30');
  assert.ok(md.includes('type: bhakti-library'));
  assert.ok(md.includes('[[BG 18.66]]'));
});

function buildSyntheticZip(files, opts = {}) {
  const forceZip64 = !!opts.zip64;
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = Buffer.from(f.name, 'utf8');
    const raw = Buffer.from(f.data);
    const crc = ZipReader.crc32(raw) >>> 0;
    const method = f.method != null ? f.method : (f.deflate ? 8 : 0);
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const flag = f.encrypted ? 0x0001 : 0x0800;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(forceZip64 ? 45 : 20, 4);
    lfh.writeUInt16LE(flag, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);
    lfh.writeUInt16LE(0, 28);
    localChunks.push(lfh, nameBytes, comp);

    let extra = Buffer.alloc(0);
    if (forceZip64) {
      extra = Buffer.alloc(28);
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(raw.length), 4);
      extra.writeBigUInt64LE(BigInt(comp.length), 12);
      extra.writeBigUInt64LE(BigInt(offset), 20);
    }

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(forceZip64 ? 45 : 20, 4);
    cdh.writeUInt16LE(forceZip64 ? 45 : 20, 6);
    cdh.writeUInt16LE(flag, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(forceZip64 ? 0xffffffff : comp.length, 20);
    cdh.writeUInt32LE(forceZip64 ? 0xffffffff : raw.length, 24);
    cdh.writeUInt16LE(nameBytes.length, 28);
    cdh.writeUInt16LE(extra.length, 30);
    cdh.writeUInt32LE(forceZip64 ? 0xffffffff : offset, 42);
    cdChunks.push(cdh, nameBytes, extra);

    offset += lfh.length + nameBytes.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const cdOffset = offset;
  const tail = [];

  if (forceZip64) {
    const z64EocdOffset = cdOffset + cdBuf.length;
    const z64Eocd = Buffer.alloc(56);
    z64Eocd.writeUInt32LE(0x06064b50, 0);
    z64Eocd.writeBigUInt64LE(44n, 4);
    z64Eocd.writeUInt16LE(45, 12);
    z64Eocd.writeUInt16LE(45, 14);
    z64Eocd.writeBigUInt64LE(BigInt(files.length), 24);
    z64Eocd.writeBigUInt64LE(BigInt(files.length), 32);
    z64Eocd.writeBigUInt64LE(BigInt(cdBuf.length), 40);
    z64Eocd.writeBigUInt64LE(BigInt(cdOffset), 48);

    const z64Loc = Buffer.alloc(20);
    z64Loc.writeUInt32LE(0x07064b50, 0);
    z64Loc.writeUInt32LE(0, 4);
    z64Loc.writeBigUInt64LE(BigInt(z64EocdOffset), 8);
    z64Loc.writeUInt32LE(1, 16);
    tail.push(z64Eocd, z64Loc);
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(forceZip64 ? 0xffff : files.length, 8);
  eocd.writeUInt16LE(forceZip64 ? 0xffff : files.length, 10);
  eocd.writeUInt32LE(forceZip64 ? 0xffffffff : cdBuf.length, 12);
  eocd.writeUInt32LE(forceZip64 ? 0xffffffff : cdOffset, 16);
  tail.push(eocd);

  return Buffer.concat([...localChunks, cdBuf, ...tail]);
}

function makeBufReader(buf) {
  return {
    size: buf.length,
    async readRange(start, end) {
      return new Uint8Array(buf.subarray(start, end + 1));
    },
  };
}

test('ZipReader: parses standard ZIP & ZIP64 Central Directories and extracts Stored + Deflate with CRC-32', async () => {
  const sampleFiles = [
    { name: '_chat.txt', data: '12/10/2026, 7:16 AM - Anjana: Hare Krishna! BG 2.47', deflate: true },
    { name: 'media/kirtan.txt', data: 'Sri Krishna Caitanya Prabhu Nityananda', deflate: false },
  ];

  // Standard ZIP
  const stdBuf = buildSyntheticZip(sampleFiles, { zip64: false });
  const stdReader = makeBufReader(stdBuf);
  const stdIdx = await ZipReader.readIndex(stdReader);
  assert.equal(stdIdx.isZip64, false);
  assert.equal(stdIdx.entries.length, 2);
  const chatTxt = await ZipReader.extractTextEntry(stdReader, stdIdx.entries[0]);
  assert.ok(chatTxt.includes('BG 2.47'));
  const kirtanTxt = await ZipReader.extractTextEntry(stdReader, stdIdx.entries[1]);
  assert.ok(kirtanTxt.includes('Sri Krishna Caitanya'));

  // ZIP64 (using 0xFFFFFFFF sentinels + ZIP64 EOCD + ZIP64 extra field 0x0001)
  const z64Buf = buildSyntheticZip(sampleFiles, { zip64: true });
  const z64Reader = makeBufReader(z64Buf);
  const z64Idx = await ZipReader.readIndex(z64Reader);
  assert.equal(z64Idx.isZip64, true);
  assert.equal(z64Idx.entries.length, 2);
  const chatTxt64 = await ZipReader.extractTextEntry(z64Reader, z64Idx.entries[0]);
  assert.equal(chatTxt64, chatTxt);
});

test('ZipReader: rejects malformed, encrypted, unsupported method, and aborts Drive HTTP 200 on large ZIP', async () => {
  // Malformed archive
  await assert.rejects(() => ZipReader.readIndex(makeBufReader(Buffer.from('not a zip file at all'))), /valid ZIP/i);

  // Encrypted entry rejected
  const encBuf = buildSyntheticZip([{ name: 'secret.txt', data: 'hidden', encrypted: true }]);
  const encReader = makeBufReader(encBuf);
  const encIdx = await ZipReader.readIndex(encReader);
  await assert.rejects(() => ZipReader.extractEntry(encReader, encIdx.entries[0]), /Encrypted/i);

  // Unsupported compression method rejected
  const badMethBuf = buildSyntheticZip([{ name: 'lzma.bin', data: 'hello', method: 14 }]);
  const badReader = makeBufReader(badMethBuf);
  const badIdx = await ZipReader.readIndex(badReader);
  await assert.rejects(() => ZipReader.extractEntry(badReader, badIdx.entries[0]), /Unsupported.*compression/i);

  // Remote HTTP 200 on >20 MB archive MUST abort immediately instead of downloading entire file!
  let aborted = false;
  const fakeFetch = async (url, init) => {
    init.signal.addEventListener('abort', () => { aborted = true; });
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(800 * 1024 * 1024) }),
      async arrayBuffer() { throw new Error('Should NEVER download full 800 MB body on HTTP 200!'); },
    };
  };
  const remoteReader = ZipReader.fromDriveRange({
    fileId: 'drv_big_zip',
    size: 800 * 1024 * 1024,
    getToken: () => 'fake-mem-token',
    fetchImpl: fakeFetch,
  });
  await assert.rejects(() => remoteReader.readRange(0, 65535), /Range requests/i);
  assert.equal(aborted, true, 'AbortController must cancel full-file download immediately');
});

test('Bhakti Library Classifier: never misclassifies system notices, disappearing messages, greetings, or ordinary mentor messages as guidance', () => {
  const transcript = [
    // System & disappearing-message notices (including ones containing colons!)
    '12/01/2026, 6:00 AM - Messages and calls are end-to-end encrypted. No one outside of this chat can read or listen to them.',
    '12/01/2026, 6:01 AM - Anjana turned on disappearing messages. New messages will disappear from this chat 90 days after they\'re sent, except when kept. Tap to change: settings',
    '12/01/2026, 6:02 AM - You updated the message timer. All new messages will disappear from this chat 24 hours after they\'re sent.',
    '12/01/2026, 6:03 AM - Your security code with Anjana changed. Tap to learn more.',
    '12/01/2026, 6:04 AM - Anjana pinned a message',
    '12/01/2026, 6:05 AM - Anjana: This message was deleted',
    // Ordinary mentor messages, greetings, logistics & Zoom links — MUST NOT become guidance or auto-select!
    '12/02/2026, 9:00 AM - Anjana: Hare Krishna Justin! Hope you and your family are doing well!',
    '12/02/2026, 9:02 AM - Anjana: Sorry I missed your call earlier, I can call you back after 5pm today if that works.',
    '12/02/2026, 9:05 AM - Raj: Are we still meeting at 6pm on Thursday? Let me know what time works best for you.',
    '12/02/2026, 9:06 AM - Anjana: Here is the Zoom link for tonight\'s check-in https://us02web.zoom.us/j/12345678901',
    '12/02/2026, 9:10 AM - Justin: Thank you so much, sounds great! See you then!',
    // Justin's spiritual question -> distinguished as self_question (NOT mentor guidance, NOT auto-selected)
    '12/03/2026, 7:00 AM - Justin: How should I handle my mind wandering when I chant japa early in the morning?',
    // High-confidence mentor guidance replying to Justin's question -> guidance + high confidence + preserves context!
    '12/03/2026, 7:05 AM - Anjana: Hare Krishna Justin! Don\'t worry when your mind wanders during japa. Try to gently bring your attention back to hearing the holy name clearly, one syllable at a time. Srila Prabhupada explains that steady, humble practice in Krishna consciousness purifies the heart gradually.',
    // Uncertain / potential mentor guidance -> review tier (UNSELECTED by default!)
    '12/04/2026, 8:00 AM - Raj: Keep your morning sadhana steady this week and stay peaceful.',
    // Real scripture reference -> scripture + high confidence
    '12/04/2026, 8:15 AM - Anjana: Please reflect on BG 6.26 whenever the mind wanders away.',
    // Real devotional video link -> link/video + high confidence
    '12/04/2026, 8:20 AM - Raj: Wonderful class on humility https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    // Generic WhatsApp video filename with accompanying message -> improved title, SAME dedupe fingerprint!
    '12/05/2026, 6:10 PM - Anjana: Here is the Sunday Bhagavad Gita class recording on surrender',
    '12/05/2026, 6:11 PM - Anjana: VID-20261205-WA0004.mp4 (file attached)',
    // Attachment with inline caption -> improved title from caption
    '12/05/2026, 6:15 PM - Anjana: AUD-20261205-WA0005.opus (file attached)\nTulasi puja morning kirtan recording',
  ].join('\n');

  const archiveEntries = [
    { path: 'media/VID-20261205-WA0004.mp4', uncompressedSize: 4194304, compressedSize: 4194304, crc32: 0x11111111, compressionMethod: 0, localHeaderOffset: 50 },
    { path: 'media/AUD-20261205-WA0005.opus', uncompressedSize: 204800, compressedSize: 204800, crc32: 0x22222222, compressionMethod: 0, localHeaderOffset: 500 },
  ];

  const parsed = BL.parseWhatsAppChat(transcript, {
    sourceType: 'whatsapp_anjana',
    sourceLabel: 'Anjana (WhatsApp)',
    archiveFileId: 'drv_anjana_zip',
    archiveFileName: 'Anjana_Export.zip',
    archiveEntries,
    selfNames: ['Justin'],
  });

  // 1. All 6 WhatsApp system / disappearing-message / deleted notices completely skipped
  assert.equal(parsed.stats.skippedSystem, 6);
  assert.equal(parsed.items.some((x) => /disappearing|encrypted|security code|pinned|deleted/i.test(x.excerpt || '')), false);

  // 2. Ordinary mentor messages, greetings, logistics & Zoom links are NOT guidance and NOT auto-selected!
  const missedCall = parsed.items.find((x) => /missed your call/i.test(x.excerpt));
  assert.ok(missedCall);
  assert.notEqual(missedCall.category, 'guidance');
  assert.equal(missedCall.autoSelect, false);
  assert.equal(missedCall.lowValue, true);

  const greeting = parsed.items.find((x) => /hope you and your family/i.test(x.excerpt));
  assert.ok(greeting);
  assert.notEqual(greeting.category, 'guidance');
  assert.equal(greeting.autoSelect, false);

  const meetingQ = parsed.items.find((x) => /still meeting at 6pm/i.test(x.excerpt));
  assert.ok(meetingQ);
  assert.notEqual(meetingQ.category, 'guidance');
  assert.equal(meetingQ.autoSelect, false);

  const zoomMsg = parsed.items.find((x) => /zoom\.us/i.test(x.excerpt));
  assert.ok(zoomMsg);
  assert.equal(zoomMsg.autoSelect, false);
  assert.equal(zoomMsg.lowValue, true);

  // 3. Justin's question is distinguished as self_question (NOT mentor guidance, NOT auto-selected)
  const myQ = parsed.items.find((x) => /mind wandering when I chant japa/i.test(x.excerpt));
  assert.ok(myQ);
  assert.equal(myQ.importKind, 'self_question');
  assert.notEqual(myQ.category, 'guidance');
  assert.equal(myQ.autoSelect, false);

  // 4. High-confidence mentor guidance is auto-selected AND preserves Justin's question as context!
  const highGuid = parsed.items.find((x) => /bring your attention back to hearing the holy name/i.test(x.excerpt));
  assert.ok(highGuid);
  assert.equal(highGuid.category, 'guidance');
  assert.equal(highGuid.confidence, 'high');
  assert.equal(highGuid.autoSelect, true);
  assert.ok(highGuid.meta && highGuid.meta.context, 'Guidance must preserve preceding Q&A context');
  assert.equal(highGuid.meta.context.beforeSender, 'Justin');
  assert.ok(/mind wandering/i.test(highGuid.meta.context.beforeExcerpt));

  // 5. Uncertain mentor guidance goes to review tier and stays UNSELECTED by default!
  const reviewGuid = parsed.items.find((x) => /morning sadhana steady/i.test(x.excerpt));
  assert.ok(reviewGuid);
  assert.equal(reviewGuid.category, 'guidance');
  assert.equal(reviewGuid.confidence, 'review');
  assert.equal(reviewGuid.importKind, 'guidance_review');
  assert.equal(reviewGuid.autoSelect, false);

  // 6. Scripture & Devotional Video Link recognized with high confidence
  const bgMsg = parsed.items.find((x) => (x.scriptureRefs || []).includes('BG 6.26'));
  assert.ok(bgMsg && bgMsg.category === 'scripture' && bgMsg.autoSelect === true);
  const ytMsg = parsed.items.find((x) => /youtube\.com\/watch/i.test(x.url || ''));
  assert.ok(ytMsg && ytMsg.category === 'video' && ytMsg.autoSelect === true);

  // 7. Attachment titles improved via accompanying message & inline caption while keeping EXACT dedupe fingerprint!
  const vidAtt = parsed.items.find((x) => x.entityType === 'attachment' && x.meta.attachmentName === 'VID-20261205-WA0004.mp4');
  assert.ok(vidAtt);
  assert.ok(/Sunday Bhagavad Gita class recording/i.test(vidAtt.title), `Expected enhanced video title, got: ${vidAtt.title}`);
  const expectedStableFp = BL.fingerprintAttachment({
    archiveFileId: 'drv_anjana_zip',
    sourceType: 'whatsapp_anjana',
    entryPath: 'media/VID-20261205-WA0004.mp4',
    attachmentName: 'VID-20261205-WA0004.mp4',
    sizeBytes: 4194304,
  });
  assert.equal(vidAtt.fingerprint, expectedStableFp, 'Attachment dedupe fingerprint MUST remain identical across upgrades');

  const audAtt = parsed.items.find((x) => x.entityType === 'attachment' && x.meta.attachmentName === 'AUD-20261205-WA0005.opus');
  assert.ok(audAtt);
  assert.ok(/Tulasi puja morning kirtan/i.test(audAtt.title), `Expected caption-based audio title, got: ${audAtt.title}`);

  // 8. Independent import filters strictly isolate each bucket without cross-contamination
  const onlyGuidance = BL.filterImportCandidates(parsed.items, { attachments: false, scripture: false, links: false, guidance: true, review: false, self: false }, true);
  assert.ok(onlyGuidance.length >= 1);
  assert.ok(onlyGuidance.every((x) => x.importKind === 'guidance_high'));

  const onlyReview = BL.filterImportCandidates(parsed.items, { attachments: false, scripture: false, links: false, guidance: false, review: true, self: false }, true);
  assert.ok(onlyReview.some((x) => x.fingerprint === reviewGuid.fingerprint));
  assert.ok(onlyReview.every((x) => x.importKind === 'guidance_review'));

  const onlyScripture = BL.filterImportCandidates(parsed.items, { attachments: false, scripture: true, links: false, guidance: false, review: false, self: false }, true);
  assert.ok(onlyScripture.some((x) => x.fingerprint === bgMsg.fingerprint));
  assert.ok(onlyScripture.every((x) => BL.importBucketOf(x) === 'scripture'));

  const onlyLinks = BL.filterImportCandidates(parsed.items, { attachments: false, scripture: false, links: true, guidance: false, review: false, self: false }, true);
  assert.ok(onlyLinks.some((x) => x.fingerprint === ytMsg.fingerprint));
  assert.ok(onlyLinks.every((x) => BL.importBucketOf(x) === 'links'));

  const onlyAttachments = BL.filterImportCandidates(parsed.items, { attachments: true, scripture: false, links: false, guidance: false, review: false, self: false }, true);
  assert.equal(onlyAttachments.length, 2);
  assert.ok(onlyAttachments.every((x) => x.entityType === 'attachment'));
});

/* ---------- Real-Device Stabilization & Workflow Polish Regression Suite ---------- */
test('Share Target Cleanup: strips WhatsApp boilerplate & contact links while preserving captions, URLs & media types', () => {
  const imgClean = BL.cleanSharedWhatsAppContent({
    title: 'Shared via WhatsApp',
    text: 'Forwarded\nBeautiful Sri Sri Radha Krishna darshan from BG 9.26\nhttps://wa.me/18065550199\nShared from WhatsApp',
    url: 'https://wa.me/18065550199',
    fileName: 'IMG-20261223-WA0000.jpg',
    mimeType: 'image/jpeg',
  });
  assert.equal(imgClean.category, 'image');
  assert.equal(imgClean.strippedBoilerplate, true);
  assert.equal(imgClean.url, '');
  assert.ok(imgClean.title.includes('Radha Krishna darshan'));
  assert.ok(!/wa\.me|Forwarded|Shared via WhatsApp/i.test(imgClean.excerpt));
  assert.ok(imgClean.scriptureRefs.includes('BG 9.26'));
  assert.equal(imgClean.originalFileName, 'IMG-20261223-WA0000.jpg');

  // Audio, video, PDF, text, and devotional URL shares
  const audClean = BL.cleanSharedWhatsAppContent({ fileName: 'Morning_Kirtan.opus', mimeType: 'audio/ogg' });
  assert.equal(audClean.category, 'audio');
  const vidClean = BL.cleanSharedWhatsAppContent({ fileName: 'Gita_Class.mp4', mimeType: 'video/mp4' });
  assert.equal(vidClean.category, 'video');
  const pdfClean = BL.cleanSharedWhatsAppContent({ fileName: 'BG_Study_Guide.pdf', mimeType: 'application/pdf' });
  assert.equal(pdfClean.category, 'pdf');
  const urlClean = BL.cleanSharedWhatsAppContent({
    text: 'Forwarded many times\nGreat lecture on humility https://vedabase.io/en/library/bg/13/8-12/',
    url: 'https://vedabase.io/en/library/bg/13/8-12/',
  });
  assert.equal(urlClean.category, 'scripture');
  assert.equal(urlClean.url, 'https://vedabase.io/en/library/bg/13/8-12/');
  assert.ok(!/Forwarded many times/i.test(urlClean.excerpt));
});

test('Share Target Finalization: Drive upload -> persist verifiedDriveMeta -> Firestore failure -> restart recovery without re-upload -> inbox cleanup', async () => {
  // Simulated IndexedDB pending share store (persists across simulated app restart!)
  const pendingStore = new Map();
  const savedDocs = new Map();
  const rec0 = {
    id: 'share_img_1',
    createdAt: 1766500000000,
    title: '',
    text: 'Sunday Gita darshan',
    url: '',
    files: [{ name: 'IMG-20261223-WA0000.jpg', type: 'image/jpeg', size: 109329, blob: { size: 109329 } }],
  };
  pendingStore.set(rec0.id, rec0);

  let uploadCalls = 0;
  let firestoreShouldFail = true;
  const rememberedFolder = { folderId: 'drv_bhakti_archive', name: 'Bhakti Archive' };

  const putPending = async (r) => { pendingStore.set(r.id, JSON.parse(JSON.stringify(r))); };
  const deletePending = async (id) => { pendingStore.delete(id); };
  const saveLibraryItem = async (item) => {
    if (firestoreShouldFail) throw new Error('Simulated Firestore offline / write failure');
    savedDocs.set(item.fingerprint, item);
    return item;
  };
  const uploadFile = async (opts) => {
    uploadCalls++;
    assert.equal(opts.parentFolderId, 'drv_bhakti_archive', 'Must upload into remembered Bhakti Archive folder');
    return {
      fileId: 'drv_verified_file_109329',
      name: opts.name,
      mimeType: opts.mimeType,
      sizeBytes: 109329,
      webViewLink: 'https://drive.google.com/file/d/drv_verified_file_109329/view',
      verified: true,
    };
  };

  // Attempt 1: Drive upload succeeds & verifies, then Firestore write FAILS!
  await assert.rejects(() => BL.runShareFinalization({
    rec: pendingStore.get('share_img_1'),
    draft: { title: 'Sunday Gita Darshan', category: 'image', sourceType: 'whatsapp_gita_group', excerpt: 'Sunday Gita darshan' },
    mode: 'upload',
    todayKey: '2026-12-31',
    putPending,
    deletePending,
    resolveFolder: async () => rememberedFolder,
    uploadFile,
    saveLibraryItem,
  }), /Firestore/i);

  assert.equal(uploadCalls, 1, 'Initial attempt uploads exactly once');
  assert.equal(savedDocs.size, 0, 'Firestore did not commit yet');
  assert.equal(pendingStore.has('share_img_1'), true, 'Temporary share MUST NOT be purged when Firestore fails');

  // Verify verifiedDriveMeta + draft survived into persistent pendingStore (simulated app restart!)
  const afterRestart = pendingStore.get('share_img_1');
  assert.ok(afterRestart.verifiedDriveMeta && afterRestart.verifiedDriveMeta.fileId === 'drv_verified_file_109329');
  assert.equal(afterRestart.stage, 'commit_failed');
  assert.equal(afterRestart.draft.title, 'Sunday Gita Darshan');
  assert.equal(afterRestart.draft.sourceType, 'whatsapp_gita_group');

  // Attempt 2 (after restart): Firestore recovers -> MUST skip Drive upload & commit idempotently & clean up inbox!
  firestoreShouldFail = false;
  const res2 = await BL.runShareFinalization({
    rec: afterRestart,
    draft: afterRestart.draft,
    mode: 'upload',
    todayKey: '2026-12-31',
    putPending,
    deletePending,
    resolveFolder: async () => rememberedFolder,
    uploadFile,
    saveLibraryItem,
  });

  assert.equal(res2.ok, true);
  assert.equal(res2.uploaded, false, 'Retry MUST NOT re-upload an already-verified Drive file!');
  assert.equal(uploadCalls, 1, 'Total Drive uploads across failure + restart retry must remain 1');
  assert.equal(res2.cleanedUp, true);
  assert.equal(pendingStore.has('share_img_1'), false, 'Pending share cleared ONLY after both Drive verification & Firestore commit');
  assert.equal(savedDocs.size, 1);
  const committed = [...savedDocs.values()][0];
  assert.equal(committed.storageStatus, 'archived_verified');
  assert.equal(BL.displayStorageStatus(committed).short, 'Verified in Drive ✓');

  // Duplicate share referencing same Drive file produces IDENTICAL deterministic fingerprint (idempotent)
  const dupRec = {
    id: 'share_img_dup',
    createdAt: 1766500001000,
    files: [{ name: 'IMG-20261223-WA0000.jpg', type: 'image/jpeg', size: 109329, blob: { size: 109329 } }],
  };
  pendingStore.set(dupRec.id, dupRec);
  const resDup = await BL.runShareFinalization({
    rec: dupRec,
    draft: { title: 'Sunday Gita Darshan', category: 'image', sourceType: 'whatsapp_gita_group', excerpt: '' },
    mode: 'link_existing',
    todayKey: '2026-12-31',
    putPending,
    deletePending,
    pickExistingDriveFile: async () => ({
      fileId: 'drv_verified_file_109329',
      name: 'IMG-20261223-WA0000.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 109329,
      webViewLink: 'https://drive.google.com/file/d/drv_verified_file_109329/view',
    }),
    saveLibraryItem,
  });
  assert.equal(resDup.item.fingerprint, committed.fingerprint, 'Linking/re-sharing same Drive file is 100% idempotent');
  assert.equal(savedDocs.size, 1, 'No duplicate library document created');
  assert.equal(pendingStore.has('share_img_dup'), false);
});

test('Share Target Guardrails: canceled folder selection never saves to Drive root, interrupted upload & expired OAuth preserve draft & temp file', async () => {
  const pendingStore = new Map();
  let uploadCalls = 0;
  const baseRec = {
    id: 'share_guard_1',
    createdAt: 1766500002000,
    files: [{ name: 'Prabhupada_Notes.pdf', type: 'application/pdf', size: 50000, blob: { size: 50000 } }],
  };
  pendingStore.set(baseRec.id, baseRec);
  const putPending = async (r) => { pendingStore.set(r.id, JSON.parse(JSON.stringify(r))); };
  const deletePending = async (id) => { pendingStore.delete(id); };

  // 1. Canceled folder selection MUST NOT silently upload to Drive root!
  await assert.rejects(() => BL.runShareFinalization({
    rec: pendingStore.get('share_guard_1'),
    draft: { title: 'BG Notes PDF', category: 'pdf', sourceType: 'whatsapp_anjana', excerpt: 'From class' },
    mode: 'upload',
    todayKey: '2026-12-31',
    putPending,
    deletePending,
    resolveFolder: async () => null,
    uploadFile: async () => { uploadCalls++; return { verified: true, fileId: 'should_not_run' }; },
    saveLibraryItem: async () => {},
  }), (err) => err && err.code === 'FOLDER_SELECTION_CANCELED');
  assert.equal(uploadCalls, 0, 'Canceled folder selection must NEVER trigger an upload to Drive root');
  assert.equal(pendingStore.has('share_guard_1'), true);
  assert.equal(pendingStore.get('share_guard_1').draft.title, 'BG Notes PDF');

  // 2. Expired OAuth token preserves draft & pending file safely
  await assert.rejects(() => BL.runShareFinalization({
    rec: pendingStore.get('share_guard_1'),
    draft: { title: 'BG Notes PDF', category: 'pdf', sourceType: 'whatsapp_anjana', excerpt: 'From class' },
    mode: 'upload',
    todayKey: '2026-12-31',
    putPending,
    deletePending,
    resolveFolder: async () => {
      const e = new Error('Google Drive session expired');
      e.code = 'DRIVE_AUTH_EXPIRED';
      throw e;
    },
    uploadFile: async () => { uploadCalls++; },
    saveLibraryItem: async () => {},
  }), (err) => err && err.code === 'DRIVE_AUTH_EXPIRED');
  assert.equal(pendingStore.has('share_guard_1'), true);
  assert.equal(pendingStore.get('share_guard_1').draft.sourceType, 'whatsapp_anjana');

  // 3. Interrupted network upload preserves pending file safely
  await assert.rejects(() => BL.runShareFinalization({
    rec: pendingStore.get('share_guard_1'),
    draft: { title: 'BG Notes PDF', category: 'pdf', sourceType: 'whatsapp_anjana', excerpt: 'From class' },
    mode: 'upload',
    todayKey: '2026-12-31',
    putPending,
    deletePending,
    resolveFolder: async () => ({ folderId: 'drv_folder', name: 'Bhakti Archive' }),
    uploadFile: async () => { throw new Error('Network connection lost at 45%'); },
    saveLibraryItem: async () => {},
  }), /Network connection lost/i);
  assert.equal(pendingStore.has('share_guard_1'), true);
  assert.equal(pendingStore.get('share_guard_1').verifiedDriveMeta, undefined);

  // 4. Text / URL-only share commits as cloud_only (NOT Verified in Drive!) and cleans up inbox
  const textRec = { id: 'share_text_1', createdAt: 1766500003000, text: 'https://vedabase.io/en/library/bg/2/47/', url: 'https://vedabase.io/en/library/bg/2/47/', files: [] };
  pendingStore.set(textRec.id, textRec);
  let savedText = null;
  const textRes = await BL.runShareFinalization({
    rec: textRec,
    draft: { title: 'BG 2.47 Vedabase', category: 'scripture', sourceType: 'whatsapp_raj', excerpt: 'https://vedabase.io/en/library/bg/2/47/', url: 'https://vedabase.io/en/library/bg/2/47/' },
    mode: 'metadata_only',
    todayKey: '2026-12-31',
    putPending,
    deletePending,
    saveLibraryItem: async (it) => { savedText = it; },
  });
  assert.equal(textRes.cleanedUp, true);
  assert.equal(pendingStore.has('share_text_1'), false);
  assert.equal(savedText.storageStatus, 'cloud_only');
  assert.equal(BL.displayStorageStatus(savedText).short, 'External link');
});

test('Classification & Storage Status Accuracy: excludes jobs/search URLs and only labels real Drive files as Verified in Drive', () => {
  const jobCls = BL.classifyMessage({
    sender: 'Raj',
    excerpt: 'Check out this open position hiring in Lubbock https://www.indeed.com/viewjob?jk=abc12345',
  });
  assert.equal(jobCls.autoSelect, false);
  assert.equal(jobCls.lowValue, true);

  const searchCls = BL.classifyMessage({
    sender: 'Anjana',
    excerpt: 'https://www.google.com/search?q=lubbock+weather+forecast',
  });
  assert.equal(searchCls.autoSelect, false);
  assert.equal(searchCls.lowValue, true);

  const genericLinkCls = BL.classifyMessage({
    sender: 'Anjana',
    excerpt: 'https://example.org/random-article-2026',
  });
  assert.equal(genericLinkCls.autoSelect, false, 'Generic non-devotional link must not auto-select');
  assert.equal(genericLinkCls.confidence, 'review');

  const devotionalLinkCls = BL.classifyMessage({
    sender: 'Anjana',
    excerpt: 'Great lecture on Bhagavad-gita surrender https://iskcondesiretree.com/audio/lecture.mp3',
  });
  assert.equal(devotionalLinkCls.autoSelect, true);
  assert.equal(devotionalLinkCls.confidence, 'high');

  // displayStorageStatus MUST NEVER show "Verified in Drive ✓" for plain links or text notes even on legacy archived_verified docs!
  assert.equal(BL.displayStorageStatus({ url: 'https://vedabase.io/en/library/bg/2/47/', storageStatus: 'archived_verified', metaJson: '{}' }).short, 'External link');
  assert.equal(BL.displayStorageStatus({ url: '', storageStatus: 'archived_verified', metaJson: '{}' }).short, 'Saved in Library');
  assert.equal(BL.displayStorageStatus({ storageStatus: 'archive_entry', metaJson: JSON.stringify({ archive: { fileId: 'z1', entryPath: 'a.mp4' } }) }).short, 'Inside ZIP archive');
  assert.equal(BL.displayStorageStatus({ storageStatus: 'upload_pending', metaJson: '{}' }).short, 'Upload pending');
  assert.equal(BL.displayStorageStatus({ storageStatus: 'archived_verified', metaJson: JSON.stringify({ drive: { fileId: 'drv_123' } }) }).short, 'Verified in Drive ✓');
});

test('Backup v3 & Responsive Mobile Guardrails: includes Bhakti Library without duplicates, excludes local audio, centers dialogs & has zero native confirm() in library-ui.js', () => {
  const st = SL.blankState('2026-12-31');
  const lib = [
    {
      fingerprint: 'res_drive_1',
      entityType: 'resource',
      title: 'Sunday Gita Class Audio',
      category: 'audio',
      sourceType: 'drive',
      storageStatus: 'archived_verified',
      status: 'saved',
      metaJson: JSON.stringify({ drive: { fileId: 'drv_1', webViewLink: 'https://drive.google.com/file/d/drv_1/view' } }),
      createdAt: 1766000000000,
    },
    {
      fingerprint: 'res_drive_2',
      entityType: 'resource',
      title: 'BG 18.66 Note',
      category: 'scripture',
      sourceType: 'manual',
      storageStatus: 'cloud_only',
      status: 'saved',
      metaJson: '{}',
      createdAt: 1766000001000,
    },
  ];
  const backup = SC.buildVersionedBackup(st, lib);
  assert.equal(backup.schemaVersion, 3);
  assert.equal(backup.includesLocalAudio, false);
  assert.equal(backup.bhaktiLibrary.length, 2);

  // Preview against existing library containing res_drive_1 -> 1 new, 1 overlapping, 0 duplicates
  const prev = SC.parseAndPreviewBackup(JSON.stringify(backup), st, [lib[0]]);
  assert.equal(prev.ok, true);
  assert.equal(prev.schemaVersion, 3);
  assert.equal(prev.libraryCount, 2);
  assert.equal(prev.newLibraryCount, 1);
  assert.equal(prev.overlapLibraryCount, 1);
  assert.equal(prev.bhaktiLibrary[0].createdAt, 1766000000000);

  // Responsive mobile CSS & zero native confirm() in library-ui.js
  const idxHtml = fs.readFileSync(path.join(ROOT, 'sadhana-japa/index.html'), 'utf8');
  assert.ok(idxHtml.includes('max-width:calc(100vw - 24px)'), 'Dialogs must be constrained inside mobile viewport');
  assert.ok(idxHtml.includes('@media (max-width:440px){dialog .grid2{grid-template-columns:1fr}}'), 'Dialog forms must stack vertically on narrow mobile screens');
  assert.ok(idxHtml.includes('overflow-wrap:anywhere'), 'Long URLs and filenames must wrap without horizontal overflow');
  assert.ok(idxHtml.includes('input[type=url]'), 'URL inputs must be styled cleanly');
  assert.ok(idxHtml.includes('window.visualViewport'), 'Android soft keyboard resizing must adjust dialog height');
  assert.ok(idxHtml.includes('driveArchiveFolder'), 'Remembered Drive archive folder must sync in profile prefs');

  const libUiSrc = fs.readFileSync(path.join(ROOT, 'sadhana-japa/library-ui.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.equal(/\bconfirm\s*\(/.test(libUiSrc), false, 'library-ui.js must use consistent in-app confirmation modals, never native confirm()');
});

/* ---------- Automatic Resource Naming, On-Device OCR, Embedded Metadata & WhatsApp Share Fix Tests ---------- */
const rnCtx = vm.createContext({
  BL,
  TextDecoder,
  TextEncoder,
  URL,
  Uint8Array,
  DataView,
  Number,
  Math,
  Error,
  Promise,
  AbortController,
  setTimeout,
  clearTimeout,
});
rnCtx.globalThis = rnCtx;
vm.runInContext(fs.readFileSync(path.join(ROOT, 'sadhana-japa/resource-naming.js'), 'utf8'), rnCtx);
const ResourceNaming = rnCtx.ResourceNaming;

test('WhatsApp Share Cleanup (Real-Device Fix): strips bare wa.me/ links and "Photo from Justin Timmons" without mistaking user as author', () => {
  const realWorldShare = BL.cleanSharedWhatsAppContent({
    title: 'Photo from Justin Timmons',
    text: 'Photo from Justin Timmons\nwa.me/18065550199\nForwarded',
    url: 'wa.me/18065550199',
    fileName: 'IMG-20261231-WA0001.jpg',
    mimeType: 'image/jpeg',
    selfNames: ['Justin Timmons', 'Justin'],
  });
  assert.equal(realWorldShare.strippedBoilerplate, true);
  assert.equal(realWorldShare.excerpt, '', 'Bare wa.me/ and Photo-from-user lines must be completely stripped');
  assert.equal(realWorldShare.url, '');
  assert.ok(!/Justin|Timmons|Photo from|wa\.me/i.test(realWorldShare.title), `Must never use user as author or keep Photo from header; got: ${realWorldShare.title}`);
  assert.equal(realWorldShare.titleIsGeneric, true, 'Generic image without caption must be flagged for on-device OCR auto-naming');
  assert.equal(realWorldShare.originalFileName, 'IMG-20261231-WA0001.jpg');

  // Inline bare wa.me/ inside genuine caption must be stripped while preserving the real caption & genuine URL!
  const withRealCaption = BL.cleanSharedWhatsAppContent({
    title: 'Video from Justin Timmons',
    text: 'Beautiful kirtan on BG 18.66 — wa.me/18065550199\nhttps://vedabase.io/en/library/bg/18/66/',
    fileName: 'VID-20261231-WA0002.mp4',
    mimeType: 'video/mp4',
    selfNames: ['Justin Timmons'],
  });
  assert.ok(!/wa\.me/i.test(withRealCaption.excerpt), 'Inline bare wa.me/ must be stripped from excerpt');
  assert.ok(/Beautiful kirtan on BG 18\.66/i.test(withRealCaption.title), 'Genuine caption must be preserved as title');
  assert.equal(withRealCaption.url, 'https://vedabase.io/en/library/bg/18/66/');
  assert.ok(withRealCaption.scriptureRefs.includes('BG 18.66'));
});

test('On-Device OCR Cleaning & Anti-Hallucination: extracts devotional titles/refs/keywords and refuses to invent titles from low-confidence noise', () => {
  const quoteOcr = BL.cleanOcrText(
    '9:41\n5G\n100%\nWhatsApp\nForwarded\n"Always think of Me, become My devotee"\nBhagavad-gita 18.65 — Srila Prabhupada\nType a message',
    86
  );
  assert.equal(quoteOcr.usable, true);
  assert.ok(!/9:41|WhatsApp|Forwarded|Type a message/i.test(quoteOcr.text));
  assert.ok(quoteOcr.scriptureRefs.includes('BG 18.65'));
  assert.ok(quoteOcr.keywords.includes('Bhagavad-gītā'));
  assert.ok(quoteOcr.keywords.includes('Śrīla Prabhupāda'));

  const namedFromOcr = BL.proposeResourceNaming({
    fileName: 'IMG-20261231-WA0005.jpg',
    category: 'image',
    ocrText: quoteOcr.text,
    ocrConfidence: quoteOcr.confidence,
    selfNames: ['Justin Timmons'],
  });
  assert.equal(namedFromOcr.sufficientEvidence, true);
  assert.equal(namedFromOcr.source, 'ocr');
  assert.ok(namedFromOcr.title.includes('BG 18.65'));
  assert.ok(namedFromOcr.title.includes('Always think of Me'));

  // Low-confidence / text-free darshan photo noise MUST NEVER invent a title, speaker, or verse!
  const lowConf = BL.cleanOcrText('9:41\n5G\n||| ;;; ___ x\n~~', 28);
  assert.equal(lowConf.usable, false);
  const darshanFallback = BL.proposeResourceNaming({
    fileName: 'IMG-20261231-WA0009.jpg',
    category: 'image',
    ocrText: '9:41\n5G\n||| ;;; ___',
    ocrConfidence: 28,
    selfNames: ['Justin Timmons'],
  });
  assert.equal(darshanFallback.sufficientEvidence, false);
  assert.equal(darshanFallback.source, 'fallback');
  assert.equal(darshanFallback.scriptureRefs.length, 0);
  assert.equal(darshanFallback.speaker, '');
  assert.equal(darshanFallback.title, 'Shared image (IMG-20261231-WA0009.jpg)');
});

test('Embedded Media & Document Metadata Parsers: ID3v2 MP3, OpusTags, MP4/M4A atoms, PNG tEXt, PDF Info/XMP & Webpage Titles', async () => {
  // 1. Synthetic MP3 ID3v2.3 header with TIT2 + TPE1
  const tit2Body = Buffer.concat([Buffer.from([0x03]), Buffer.from('BG 2.13 Soul Is Eternal', 'utf8')]);
  const tpe1Body = Buffer.concat([Buffer.from([0x03]), Buffer.from('Srila Prabhupada', 'utf8')]);
  function id3Frame(id, body) {
    const hdr = Buffer.alloc(10);
    hdr.write(id, 0, 4, 'latin1');
    hdr.writeUInt32BE(body.length, 4);
    return Buffer.concat([hdr, body]);
  }
  const id3Frames = Buffer.concat([id3Frame('TIT2', tit2Body), id3Frame('TPE1', tpe1Body)]);
  const id3Hdr = Buffer.alloc(10);
  id3Hdr.write('ID3', 0, 3, 'latin1');
  id3Hdr[3] = 3;
  id3Hdr[9] = id3Frames.length & 0x7f;
  const mp3Meta = ResourceNaming.parseId3Tags(new Uint8Array(Buffer.concat([id3Hdr, id3Frames])));
  assert.equal(mp3Meta.title, 'BG 2.13 Soul Is Eternal');
  assert.equal(mp3Meta.artist, 'Srila Prabhupada');

  // 2. Synthetic Ogg/Opus OpusTags packet
  const vendor = Buffer.from('libopus');
  const c1 = Buffer.from('TITLE=Mangala Arati Kirtan', 'utf8');
  const c2 = Buffer.from('ARTIST=Mayapur Devotees', 'utf8');
  const opusParts = [
    Buffer.from('OpusTags', 'latin1'),
    Buffer.alloc(4),
    vendor,
    Buffer.alloc(4),
    Buffer.alloc(4),
    c1,
    Buffer.alloc(4),
    c2,
  ];
  opusParts[1].writeUInt32LE(vendor.length, 0);
  opusParts[3].writeUInt32LE(2, 0);
  opusParts[4].writeUInt32LE(c1.length, 0);
  opusParts[6].writeUInt32LE(c2.length, 0);
  const opusMeta = ResourceNaming.parseOggOpusTags(new Uint8Array(Buffer.concat(opusParts)));
  assert.equal(opusMeta.title, 'Mangala Arati Kirtan');
  assert.equal(opusMeta.artist, 'Mayapur Devotees');

  // 3. Synthetic MP4/M4A moov > udta > meta > ilst > ©nam + ©ART
  function mp4Box(type, payload) {
    const b = Buffer.alloc(8 + payload.length);
    b.writeUInt32BE(8 + payload.length, 0);
    b.write(type, 4, 4, 'latin1');
    payload.copy(b, 8);
    return b;
  }
  function mp4DataAtom(str) {
    const txt = Buffer.from(str, 'utf8');
    const body = Buffer.concat([Buffer.alloc(8), txt]);
    return mp4Box('data', body);
  }
  const ilst = mp4Box('ilst', Buffer.concat([
    mp4Box('\u00A9nam', mp4DataAtom('Srimad-Bhagavatam 1.2.6 Class')),
    mp4Box('\u00A9ART', mp4DataAtom('HG Anjana')),
  ]));
  const meta = mp4Box('meta', Buffer.concat([Buffer.alloc(4), ilst]));
  const moov = mp4Box('moov', mp4Box('udta', meta));
  const mp4Meta = ResourceNaming.parseMp4Atoms(new Uint8Array(moov));
  assert.equal(mp4Meta.title, 'Srimad-Bhagavatam 1.2.6 Class');
  assert.equal(mp4Meta.artist, 'HG Anjana');

  // 4. Synthetic PNG tEXt chunk
  const pngSig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const textPayload = Buffer.concat([Buffer.from('Title', 'latin1'), Buffer.from([0]), Buffer.from('Siksastakam Verse 3', 'latin1')]);
  const chunkLen = Buffer.alloc(4);
  chunkLen.writeUInt32BE(textPayload.length, 0);
  const pngBuf = Buffer.concat([pngSig, chunkLen, Buffer.from('tEXt', 'latin1'), textPayload, Buffer.alloc(4)]);
  const pngMeta = ResourceNaming.parsePngTextChunks(new Uint8Array(pngBuf));
  assert.equal(pngMeta.title, 'Siksastakam Verse 3');

  // 5. Synthetic PDF Info Dictionary
  const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Title (ISKCON Disciple Course Study Notes) /Author (Bhaktivedanta Academy) >>\nendobj\n', 'latin1');
  const pdfMeta = ResourceNaming.parsePdfInfoFast(new Uint8Array(pdfBuf));
  assert.equal(pdfMeta.title, 'ISKCON Disciple Course Study Notes');
  assert.equal(pdfMeta.artist, 'Bhaktivedanta Academy');

  // 6. Offline devotional URL titles + public YouTube oEmbed
  const vbTitle = BL.titleFromKnownUrl('https://vedabase.io/en/library/bg/2/47/');
  assert.equal(vbTitle.title, 'Bhagavad-gītā 2.47 · Vedabase');
  assert.ok(vbTitle.scriptureRefs.includes('BG 2.47'));

  const sbTitle = BL.titleFromKnownUrl('https://vedabase.io/en/library/sb/1/2/6/');
  assert.equal(sbTitle.title, 'Śrīmad-Bhāgavatam 1.2.6 · Vedabase');

  const ytTitle = await ResourceNaming.fetchPublicWebpageTitle('https://youtu.be/abc123XYZ', {
    allowNetwork: true,
    fetchImpl: async (ep) => {
      assert.ok(ep.startsWith('https://www.youtube.com/oembed?url='));
      return { ok: true, async json() { return { title: 'Chanting Hare Krishna Attentively', author_name: 'ISKCON Desire Tree' }; } };
    },
  });
  assert.equal(ytTitle.title, 'Chanting Hare Krishna Attentively');
  assert.equal(ytTitle.author, 'ISKCON Desire Tree');
});

test('Improve Library Titles (Non-Destructive): detects generic/noisy items, skips manual edits & archives, preserves filenames/Drive refs/fingerprints', () => {
  const lib = [
    // 1. Old real-device bug item: "Photo from Justin Timmons" + bare wa.me/ + Drive file -> flagged for cleanup & selective scan!
    {
      id: 'u_fp1',
      fingerprint: 'res_fp1',
      entityType: 'attachment',
      title: 'Photo from Justin Timmons',
      category: 'image',
      sourceType: 'share_target',
      excerpt: 'wa.me/18065550199\nBeautiful BG 9.26 offering quote',
      url: '',
      storageStatus: 'archived_verified',
      status: 'saved',
      metaJson: JSON.stringify({ attachmentName: 'IMG-20261223-WA0000.jpg', drive: { fileId: 'drv_1', name: 'IMG-20261223-WA0000.jpg' } }),
    },
    // 2. Generic ZIP archive entry without caption -> flagged with canScanMedia=true, mediaLocation='archive' (NO automatic download!)
    {
      id: 'u_fp2',
      fingerprint: 'att_fp2',
      entityType: 'attachment',
      title: 'IMG-20261220-WA0004.jpg',
      category: 'image',
      sourceType: 'whatsapp_gita_group',
      excerpt: '',
      url: '',
      storageStatus: 'archive_entry',
      status: 'saved',
      metaJson: JSON.stringify({ attachmentName: 'IMG-20261220-WA0004.jpg', archive: { fileId: 'zip_1', entryPath: 'media/IMG-20261220-WA0004.jpg' } }),
    },
    // 3. Manually edited title -> MUST ALWAYS BE SKIPPED even if short/generic-looking!
    {
      id: 'u_fp3',
      fingerprint: 'res_fp3',
      entityType: 'attachment',
      title: 'IMG-20261220-WA9999.jpg',
      category: 'image',
      sourceType: 'drive',
      excerpt: 'Custom kept',
      storageStatus: 'archived_verified',
      status: 'saved',
      metaJson: JSON.stringify({ titleManuallyEdited: true, attachmentName: 'IMG-20261220-WA9999.jpg' }),
    },
    // 4. Already descriptive title -> skipped!
    {
      id: 'u_fp4',
      fingerprint: 'res_fp4',
      entityType: 'resource',
      title: 'Bhagavad-gītā 18.66 Purport Notes',
      category: 'scripture',
      sourceType: 'manual',
      excerpt: '',
      storageStatus: 'cloud_only',
      status: 'saved',
      metaJson: '{}',
    },
  ];

  const candidates = BL.findImprovableLibraryItems(lib, { selfNames: ['Justin Timmons'] });
  assert.equal(candidates.length, 2, 'Only generic/noisy non-manual items should be returned');
  assert.equal(candidates[0].item.id, 'u_fp1');
  assert.equal(candidates[0].hasNoise, true);
  assert.equal(candidates[0].proposal.sufficientEvidence, true);
  assert.ok(candidates[0].proposal.title.includes('Beautiful BG 9.26 offering quote'));
  assert.equal(candidates[0].canScanMedia, true);
  assert.equal(candidates[0].mediaLocation, 'drive');

  assert.equal(candidates[1].item.id, 'u_fp2');
  assert.equal(candidates[1].proposal.sufficientEvidence, false, 'Must not fabricate a title when no local evidence exists');
  assert.equal(candidates[1].canScanMedia, true);
  assert.equal(candidates[1].mediaLocation, 'archive');

  // Verify UI & SW wiring for thumbnail, auto-naming, Improve Titles tool & SW v21
  const uiSrc = fs.readFileSync(path.join(ROOT, 'sadhana-japa/library-ui.js'), 'utf8');
  assert.ok(uiSrc.includes('id="shThumbImg"'), 'Share Review dialog must render image thumbnail');
  assert.ok(uiSrc.includes('revokeShareThumbUrl'), 'Share thumbnail object URL must be revoked on close');
  assert.ok(uiSrc.includes('openImproveTitlesTool'), 'Improve library titles tool must exist');
  assert.ok(uiSrc.includes('titleManuallyEdited'), 'Manual edits must be marked and preserved');

  const swSrc = fs.readFileSync(path.join(ROOT, 'sadhana-japa/sw.js'), 'utf8');
  assert.ok(swSrc.includes('./resource-naming.js'), 'sw.js must precache resource-naming.js');
  assert.ok(swSrc.includes('sadhana-japa-v21'), 'sw.js must bump cache version to v21');
});




