import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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
  assert.equal(backup.schemaVersion, 2);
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

test('Static syntax, SW cache isolation & privacy invariants across both apps', () => {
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
  for (const jsRel of ['sadhana-japa/companion-logic.js', 'sadhana-japa/companion-ui.js', 'disciple-course/logic.js']) {
    const code = fs.readFileSync(path.join(ROOT, jsRel), 'utf8');
    assert.doesNotThrow(() => new Function(code), `Syntax error in ${jsRel}`);
  }
  // Companion UI must never crash if ensureSettingsDefaults is called before init(api)
  const uiCtx = vm.createContext({ window: {}, document: { getElementById: () => null }, SC });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'sadhana-japa/companion-ui.js'), 'utf8'), uiCtx);
  assert.doesNotThrow(() => uiCtx.SadhanaCompanion.ensureSettingsDefaults());

  // Service workers must isolate their cache prefixes so they never wipe each other
  const sjSw = fs.readFileSync(path.join(ROOT, 'sadhana-japa/sw.js'), 'utf8');
  const dcSw = fs.readFileSync(path.join(ROOT, 'disciple-course/sw.js'), 'utf8');
  assert.ok(sjSw.includes("var PREFIX = 'sadhana-japa-'"));
  assert.ok(sjSw.includes('./companion-logic.js'));
  assert.ok(sjSw.includes('./companion-ui.js'));
  assert.ok(dcSw.includes("var PREFIX = 'disciple-course-'"));

  // No real hardcoded 10-digit phone numbers (ignoring standard 555 placeholder examples)
  for (const rel of ['sadhana-japa/index.html', 'sadhana-japa/companion-logic.js', 'sadhana-japa/companion-ui.js', 'disciple-course/index.html', 'src/cloud-sync.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const matches = [...src.matchAll(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/g)]
      .map((m) => m[0])
      .filter((m) => !/\b555\b/.test(m));
    assert.deepEqual(matches, [], `Unexpected phone-like pattern in ${rel}`);
  }
});
