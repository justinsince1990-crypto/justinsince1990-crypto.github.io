/* Sadhana Japa Companion UI (Phases 2–5)
   Calm, mobile-first devotional UI wired cleanly to window.SC and window.SL.
   Zero external APIs, zero chanting timers, zero spiritual scoring, privacy-first. */
(function (root) {
  'use strict';

  var A = null; // Host API from index.html
  var ui = {
    mentorTab: 'anjana',
    reportScope: 'weekly',
    qMentorFilter: 'all',
    qStateFilter: 'active',
    qSearch: '',
    refQuery: '',
    challengeDraft: '',
    accomplishmentDraft: '',
    lastDraftKey: '',
    lastDraftText: ''
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function makeId(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }
  function getSC() { return root.SC; }
  function getSL() { return A.SL; }

  function ensureSettingsDefaults() {
    if (!A) return;
    var SC = getSC();
    var S = A.getState();
    if (!S || !S.settings || !SC) return;
    var st = S.settings;
    if (!st.mentorProfiles || typeof st.mentorProfiles !== 'object') st.mentorProfiles = SC.defaultMentorProfiles();
    st.mentorProfiles.anjana = SC.ensureMentorProfile(st.mentorProfiles, 'anjana');
    st.mentorProfiles.raj = SC.ensureMentorProfile(st.mentorProfiles, 'raj');
    if (!Array.isArray(st.scriptures) || !st.scriptures.length) {
      st.scriptures = SC.defaultScriptures();
      if (S.bookmark && st.scriptures[0] && !st.scriptures[0].loc) st.scriptures[0].loc = S.bookmark;
    }
    if (!Array.isArray(st.refLibrary)) st.refLibrary = [];
    if (!Array.isArray(st.weeklyReviews)) st.weeklyReviews = [];
    if (!Array.isArray(st.aspirations) || !st.aspirations.length) st.aspirations = SC.defaultAspirations();
    if (!Array.isArray(st.satsangLog)) st.satsangLog = [];
    if (!Array.isArray(st.journeyArchive)) st.journeyArchive = [];
    if (!Array.isArray(st.privateReflections)) st.privateReflections = [];
    if (!st.notifPrefs || typeof st.notifPrefs !== 'object') st.notifPrefs = SC.defaultNotifPrefs();
    else st.notifPrefs = Object.assign(SC.defaultNotifPrefs(), st.notifPrefs);
    if (!st.dismissedInsights || typeof st.dismissedInsights !== 'object') st.dismissedInsights = {};
    if (typeof st.minimalMode !== 'boolean') st.minimalMode = false;
    if (typeof st.showMilestones !== 'boolean') st.showMilestones = false;
    if (typeof st.remembranceDismissed !== 'string') st.remembranceDismissed = '';
  }

  /* ---------- Minimal Mode, Milestones Toggle & Floating Quick Capture ---------- */
  function applyMinimalAndDisplayPrefs() {
    ensureSettingsDefaults();
    var st = A.getState().settings;
    document.body.classList.toggle('minimal-mode', !!st.minimalMode);
    var mb = $('minimalBtn');
    if (mb) {
      mb.classList.toggle('on', !!st.minimalMode);
      mb.textContent = st.minimalMode ? '🍃 Minimal: On' : '🍃 Minimal';
    }
    var sm = $('sMinimalMode');
    if (sm) sm.checked = !!st.minimalMode;
    var sms = $('sShowMilestones');
    if (sms) sms.checked = !!st.showMilestones;
    var milCard = $('milestonesCard');
    if (milCard) milCard.classList.toggle('hide', !st.showMilestones);
    var hmToggle = $('histMilestonesToggle');
    if (hmToggle) hmToggle.textContent = st.showMilestones ? 'Hide streaks & milestones' : 'Show streaks & milestones';
    syncQuickCapVisibility();
  }

  function syncQuickCapVisibility() {
    var btn = $('quickCapBtn');
    if (!btn) return;
    var hide = A.isChantingActive() || document.body.classList.contains('zen');
    btn.classList.toggle('hide', hide);
  }

  /* ---------- Today Additions: Quiet Remembrance, Local Insights & Disciple Activity ---------- */
  function renderTodayExtras() {
    ensureSettingsDefaults();
    var SC = getSC(), SL = getSL(), S = A.getState();
    var st = S.settings, t = S.today;
    var cp = A.curPlan();
    var hr = A.nowParts().hour;

    // Quiet Remembrance (strictly suppressed during chanting, quiet hours, protected windows, or when disabled)
    var remEl = $('remembranceCard');
    if (remEl) {
      var prompt = SC.pickRemembrancePrompt(t.date, hr, st.notifPrefs, cp.plan, A.isChantingActive(), st.remembranceDismissed);
      if (prompt) {
        remEl.innerHTML =
          '<div class="card-hd" style="margin-bottom:4px"><span class="small" style="color:var(--saf2);font-weight:600">' +
          (prompt.kind === 'scripture' ? '📖 Scripture remembrance · ' + esc(prompt.ref || '') : '🪷 Quiet remembrance') +
          '</span><button type="button" class="btn xs" id="remDismissBtn">Dismiss</button></div>' +
          '<div style="font-family:var(--serif);font-size:15px;line-height:1.5">' + esc(prompt.text) + '</div>';
        remEl.classList.remove('hide');
        var rd = $('remDismissBtn');
        if (rd) rd.onclick = function () {
          st.remembranceDismissed = t.date;
          remEl.classList.add('hide');
          A.persistProfile();
        };
      } else {
        remEl.classList.add('hide');
      }
    }

    // Local Deterministic Intelligence Insights (gentle, explainable, max 2)
    var insEl = $('insightsToday');
    if (insEl) {
      var insights = SC.generateLocalInsights(S.history, t, st, SL);
      if (insights.length && !A.isChantingActive()) {
        insEl.innerHTML = insights.map(function (ins) {
          return '<div class="soft-card" style="margin:6px 0">' +
            '<div class="card-hd" style="margin-bottom:4px"><b>💡 ' + esc(ins.title) + '</b>' +
            '<button type="button" class="btn xs" data-ins-dismiss="' + esc(ins.id) + '">Dismiss</button></div>' +
            '<div class="small">' + esc(ins.body) + '</div>' +
            '<details style="margin-top:5px"><summary class="small" style="cursor:pointer;color:var(--mute)">Why am I seeing this?</summary>' +
            '<div class="small" style="margin-top:3px">' + esc(ins.explain) + '</div></details></div>';
        }).join('');
        insEl.classList.remove('hide');
        insEl.onclick = function (e) {
          var b = e.target.closest('[data-ins-dismiss]');
          if (!b) return;
          st.dismissedInsights[b.dataset.insDismiss] = t.date;
          A.persistProfile();
          renderTodayExtras();
          renderHistoryExtras();
        };
      } else {
        insEl.innerHTML = '';
        insEl.classList.add('hide');
      }
    }

    // Subtle Disciple Course activity notice on Today when studied today or review items exist
    var dcToday = $('dcTodayStrip');
    if (dcToday) {
      var dcSum = SC.discipleSummary(A.getDisciple(), t.date);
      if (dcSum.todayIds.length > 0) {
        dcToday.innerHTML = '🎓 Disciple Course: <b>' + dcSum.todayIds.length + ' lesson' + (dcSum.todayIds.length === 1 ? '' : 's') +
          ' completed today</b> (' + dcSum.completedCount + '/' + dcSum.totalLessons + ' total) · <a href="../disciple-course/#' + esc(dcSum.lastLessonId) + '">Continue ↗</a>';
        dcToday.classList.remove('hide');
      } else {
        dcToday.classList.add('hide');
      }
    }

    // Subtle approaching mentor check-in or revisit cue in Evening context
    var mCue = $('mentorTodayCue');
    if (mCue) {
      var anjSt = SC.mentorCheckInStatus(st.mentorProfiles.anjana, t.date);
      var rajSt = SC.mentorCheckInStatus(st.mentorProfiles.raj, t.date);
      var revisits = SC.upcomingRevisits(S.anjana || [], t.date);
      var cues = [];
      if (anjSt.dueToday) cues.push('Anjana check-in today');
      if (rajSt.dueToday) cues.push('Raj check-in today');
      if (revisits.length) cues.push(revisits.length + ' guidance note' + (revisits.length === 1 ? '' : 's') + ' ready to revisit');
      if (cues.length && !A.isChantingActive()) {
        mCue.innerHTML = '<div class="row" style="margin:0"><span class="small">🙏 ' + esc(cues.join(' · ')) + '</span><button type="button" class="btn xs" id="openMentorsCue">Open Mentors</button></div>';
        mCue.classList.remove('hide');
        var ob = $('openMentorsCue');
        if (ob) ob.onclick = function () { A.show('mentors'); };
      } else {
        mCue.classList.add('hide');
      }
    }

    syncQuickCapVisibility();
  }

  /* ---------- Phase 2: Mentor Hub (#v-mentors) ---------- */
  var WDN_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var REPORT_PREF_LABELS = [
    ['rounds', 'Japa rounds'],
    ['scripture', 'Scripture reading'],
    ['hearing', 'Hearing time'],
    ['discipleCourse', 'Disciple Course progress'],
    ['devotional', 'Offered meals & Satsang/Seva'],
    ['challenges', 'Selected challenge (manual)'],
    ['accomplishments', 'Selected gratitude / win (manual)'],
    ['reflections', 'Personal notes & sankalpa (off by default)'],
    ['followups', 'Guidance I am applying'],
    ['questions', 'Open questions']
  ];

  function renderMentors() {
    ensureSettingsDefaults();
    var container = $('v-mentors');
    if (!container) return;
    var SC = getSC(), SL = getSL(), S = A.getState();
    var st = S.settings, t = S.today;
    var mKey = ui.mentorTab;
    var prof = SC.ensureMentorProfile(st.mentorProfiles, mKey);
    var phones = st.mentors || {};
    var phone = mKey === 'anjana' ? (phones.anjanaPhone || '') : (phones.rajPhone || '');
    var status = SC.mentorCheckInStatus(prof, t.date);

    // Build approaching banner across both mentors
    var anjS = SC.mentorCheckInStatus(st.mentorProfiles.anjana, t.date);
    var rajS = SC.mentorCheckInStatus(st.mentorProfiles.raj, t.date);
    var revisits = SC.upcomingRevisits(S.anjana || [], t.date);
    var alerts = [];
    if (anjS.approaching) alerts.push('Anjana: ' + anjS.label);
    if (rajS.approaching) alerts.push('Raj: ' + rajS.label);
    if (revisits.length) alerts.push(revisits.length + ' guidance item' + (revisits.length === 1 ? '' : 's') + ' scheduled for revisit');

    // Generate draft when mentor/scope/prefs change
    var draftKey = mKey + '|' + ui.reportScope + '|' + JSON.stringify(prof.reportPrefs) + '|' + ui.challengeDraft + '|' + ui.accomplishmentDraft + '|' + (S.anjana || []).length + '|' + SL.totalRounds(t);
    if (ui.lastDraftKey !== draftKey) {
      ui.lastDraftKey = draftKey;
      ui.lastDraftText = SC.buildMentorReport(mKey, S, A.getDisciple(), {
        scope: ui.reportScope,
        selectedChallenge: ui.challengeDraft,
        selectedAccomplishment: ui.accomplishmentDraft
      }, SL);
    }

    var lastConfirmedLabel = prof.lastConfirmedAt
      ? ('Last confirmed sent: ' + A.nice(prof.lastConfirmedAt.slice(0, 10)))
      : 'No confirmed check-in recorded yet';

    var html = '';
    if (alerts.length) {
      html += '<div class="banner">🙏 <b>Mentorship check-in:</b> ' + esc(alerts.join(' · ')) +
        '<div class="small" style="margin-top:3px">Drafts are prepared privately for you to review. Nothing is ever sent automatically.</div></div>';
    }

    // Mentor selector tabs
    html += '<div class="seg" id="mentorTabs" style="margin-bottom:10px">' +
      '<button type="button" data-mtab="anjana" class="' + (mKey === 'anjana' ? 'on' : '') + '">Anjana</button>' +
      '<button type="button" data-mtab="raj" class="' + (mKey === 'raj' ? 'on' : '') + '">Raj</button>' +
      '</div>';

    // Active mentor profile card
    html += '<div class="card">' +
      '<div class="card-hd"><b>🙏 ' + esc(prof.name) + '</b><span class="pill' + (status.sentToday ? ' done' : '') + '">' + esc(status.label) + '</span></div>' +
      '<div class="small">' + esc(lastConfirmedLabel) + ' · ' + (phone ? 'Private WhatsApp linked ✓' : 'No number stored (pick chat in WhatsApp)') + '</div>' +
      (prof.commitments ? '<div class="small" style="margin-top:6px;color:var(--text)"><b>Commitments:</b> ' + esc(prof.commitments) + '</div>' : '') +
      '<div class="row" style="margin:10px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
        '<button type="button" class="btn xs" id="editMentorProfBtn">⚙️ Schedule &amp; contact</button>' +
        (prof.sentLog.length ? '<span class="small">' + prof.sentLog.length + ' confirmed check-in' + (prof.sentLog.length === 1 ? '' : 's') + '</span>' : '') +
      '</div>' +
    '</div>';

    // Intelligent WhatsApp Check-In Composer
    html += '<div class="card">' +
      '<div class="card-hd"><b>💬 WhatsApp check-in for ' + esc(prof.name) + '</b>' +
        '<div class="ctx-pills" id="mScopePills">' +
          '<button type="button" data-mscope="weekly" class="' + (ui.reportScope === 'weekly' ? 'on' : '') + '">Weekly</button>' +
          '<button type="button" data-mscope="daily" class="' + (ui.reportScope === 'daily' ? 'on' : '') + '">Daily</button>' +
        '</div>' +
      '</div>' +
      '<details style="margin:4px 0 8px"><summary class="small" style="cursor:pointer;color:var(--saf2)">Customize what ' + esc(prof.name) + '’s check-in includes (reflections off by default)</summary>' +
        '<div style="margin-top:6px">' +
        REPORT_PREF_LABELS.map(function (pair) {
          var k = pair[0], lbl = pair[1], on = !!prof.reportPrefs[k];
          return '<label class="chk" style="min-height:34px;font-size:14px"><input type="checkbox" data-rpref="' + k + '"' + (on ? ' checked' : '') + '> ' + esc(lbl) + '</label>';
        }).join('') +
        '</div>' +
      '</details>';

    if (prof.reportPrefs.challenges) {
      html += '<label class="f"><span>Challenge to share (optional, your own words)</span><input type="text" id="mChalIn" value="' + esc(ui.challengeDraft) + '" placeholder="e.g. Staying focused during late evening rounds"></label>';
    }
    if (prof.reportPrefs.accomplishments) {
      html += '<label class="f"><span>Gratitude / accomplishment (optional)</span><input type="text" id="mAccIn" value="' + esc(ui.accomplishmentDraft) + '" placeholder="e.g. Completed morning rounds before work"></label>';
    }

    html += '<textarea id="mDraftBox" style="min-height:155px;font-family:var(--sans);font-size:14px">' + esc(ui.lastDraftText) + '</textarea>' +
      '<div class="small" style="margin-top:5px">Opening WhatsApp prepares the draft in your chat—it never sends automatically. Tap <b>Mark as sent</b> only after you actually send it.</div>' +
      '<div class="row" style="margin:10px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
        '<a class="btn s p" id="mOpenWa" target="_blank" rel="noopener" href="' + esc(SL.waUrl(phone, ui.lastDraftText)) + '">💬 Open in WhatsApp</a>' +
        '<button type="button" class="btn s" id="mCopyDraft">Copy</button>' +
        '<button type="button" class="btn s" id="mConfirmSent">✓ Mark as sent</button>' +
        '<button type="button" class="btn xs" id="mRegenDraft">↻ Refresh draft</button>' +
      '</div>' +
    '</div>';

    // Connected Questions & Guidance Journal (5-state lifecycle)
    var filtered = SC.filterQuestions(S.anjana || [], ui.qMentorFilter, ui.qStateFilter, ui.qSearch);
    html += '<div class="card">' +
      '<div class="card-hd"><b>📓 Questions &amp; Guidance Journal</b><span class="pill">' + filtered.length + ' shown</span></div>' +
      '<div class="small">Track questions from <b>Open → Asked → Answered → Applying → Archived</b>, paste guidance from WhatsApp, and connect it to daily practice.</div>' +
      '<div class="row" style="gap:6px;margin-top:8px">' +
        '<input type="text" id="mhQNew" placeholder="Add a question for your mentors…" style="flex:1">' +
        '<select id="mhQMentor" aria-label="Mentor" style="width:auto;min-width:92px">' +
          '<option value="both">Both</option>' +
          '<option value="anjana"' + (mKey === 'anjana' ? ' selected' : '') + '>Anjana</option>' +
          '<option value="raj"' + (mKey === 'raj' ? ' selected' : '') + '>Raj</option>' +
        '</select>' +
        '<button type="button" class="btn s p" id="mhQAdd">Add</button>' +
      '</div>' +
      '<input type="text" id="mhQSearch" placeholder="Search questions, guidance, scripture, or application…" value="' + esc(ui.qSearch) + '" style="margin-top:6px">' +
      '<div class="qchips" id="mhQMFilter">' +
        [['all', 'All mentors'], ['anjana', 'Anjana'], ['raj', 'Raj']].map(function (p) {
          return '<button type="button" class="chip' + (ui.qMentorFilter === p[0] ? ' on' : '') + '" data-qmf="' + p[0] + '">' + p[1] + '</button>';
        }).join('') +
      '</div>' +
      '<div class="qchips" id="mhQSFilter">' +
        [['active', 'Active'], ['open', 'Open'], ['asked', 'Asked'], ['answered', 'Answered'], ['applying', 'Applying'], ['archived', 'Archived']].map(function (p) {
          return '<button type="button" class="chip' + (ui.qStateFilter === p[0] ? ' on' : '') + '" data-qsf="' + p[0] + '">' + p[1] + '</button>';
        }).join('') +
      '</div>' +
      '<div id="mhQList" style="margin-top:10px">' +
      (filtered.length ? filtered.map(function (item) {
        var dueRevisit = item.revisitDate && item.revisitDate <= t.date && item.status !== 'archived';
        return '<div class="jentry" style="cursor:default">' +
          '<div class="jentry-hd"><div><span class="mtag">' + esc(A.mentorLabel(item.mentor)) + '</span>' +
            '<span class="state-tag' + (item.status === 'applying' || item.status === 'answered' ? ' completed' : '') + '">' + esc(SC.QUESTION_LABELS[item.status] || item.status) + '</span>' +
            (dueRevisit ? ' <span class="mtag">Revisit due</span>' : '') +
          '</div><span class="small">' + esc(item.added ? A.nice(item.added) : '') + '</span></div>' +
          '<div style="font-weight:600;margin-top:5px">' + esc(item.text) + '</div>' +
          (item.scriptureRef || item.lessonRef ? '<div class="small" style="margin-top:3px">' +
            (item.scriptureRef ? '📖 ' + esc(item.scriptureRef) : '') +
            (item.scriptureRef && item.lessonRef ? ' · ' : '') +
            (item.lessonRef ? '🎓 ' + esc(item.lessonRef) : '') + '</div>' : '') +
          (item.guidance ? '<div class="small" style="margin-top:5px;color:var(--text);white-space:pre-wrap"><b>Guidance:</b> ' + esc(item.guidance) + '</div>' : '') +
          (item.application ? '<div class="small" style="margin-top:4px;color:var(--saf2)"><b>Applying:</b> ' + esc(item.application) + '</div>' : '') +
          (item.revisitDate ? '<div class="small" style="margin-top:2px">Revisit: ' + esc(A.nice(item.revisitDate)) + '</div>' : '') +
          '<div class="row" style="margin:7px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
            '<button type="button" class="btn xs" data-qedit="' + esc(item.id) + '">✍️ Edit / Paste guidance</button>' +
            (item.application || item.guidance ? '<button type="button" class="btn xs" data-qsank="' + esc(item.id) + '">🌅 Set as Sankalpa</button>' : '') +
            '<button type="button" class="btn xs" data-qdelid="' + esc(item.id) + '" aria-label="Delete">✕</button>' +
          '</div>' +
        '</div>';
      }).join('') : '<div class="small">No items match this filter yet.</div>') +
      '</div>' +
    '</div>';

    container.innerHTML = html;

    // Bind events inside Mentors tab
    $('mentorTabs').onclick = function (e) {
      var b = e.target.closest('[data-mtab]');
      if (!b) return;
      ui.mentorTab = b.dataset.mtab;
      ui.lastDraftKey = '';
      renderMentors();
    };
    $('mScopePills').onclick = function (e) {
      var b = e.target.closest('[data-mscope]');
      if (!b) return;
      ui.reportScope = b.dataset.mscope;
      ui.lastDraftKey = '';
      renderMentors();
    };
    container.querySelectorAll('[data-rpref]').forEach(function (chk) {
      chk.onchange = function () {
        st.mentorProfiles[mKey].reportPrefs[chk.dataset.rpref] = !!chk.checked;
        ui.lastDraftKey = '';
        A.persistProfile();
        renderMentors();
      };
    });
    var chalIn = $('mChalIn');
    if (chalIn) chalIn.onchange = function () { ui.challengeDraft = this.value.trim(); ui.lastDraftKey = ''; renderMentors(); };
    var accIn = $('mAccIn');
    if (accIn) accIn.onchange = function () { ui.accomplishmentDraft = this.value.trim(); ui.lastDraftKey = ''; renderMentors(); };

    var draftBox = $('mDraftBox');
    var waLink = $('mOpenWa');
    if (draftBox && waLink) {
      draftBox.oninput = function () {
        ui.lastDraftText = draftBox.value;
        waLink.href = SL.waUrl(phone, draftBox.value);
      };
    }
    $('mCopyDraft').onclick = function () { A.copyText(draftBox ? draftBox.value : ui.lastDraftText, 'Check-in copied'); };
    $('mRegenDraft').onclick = function () { ui.lastDraftKey = ''; renderMentors(); A.toast('Draft refreshed from recorded practice'); };
    $('mConfirmSent').onclick = function () {
      var p = st.mentorProfiles[mKey];
      var stamp = t.date + 'T' + A.nowParts().hhmm;
      p.lastConfirmedAt = stamp;
      p.sentLog = Array.isArray(p.sentLog) ? p.sentLog : [];
      p.sentLog.unshift({ date: t.date, scope: ui.reportScope });
      p.sentLog = p.sentLog.slice(0, 24);
      // Offer to transition open questions for this mentor to "asked" if included
      if (p.reportPrefs.questions) {
        var openForM = SC.filterQuestions(S.anjana || [], mKey, 'open', '');
        if (openForM.length && confirm('Mark ' + openForM.length + ' open question(s) for ' + p.name + ' as "Asked"?')) {
          openForM.forEach(function (oq) {
            var raw = (S.anjana || []).find(function (x) { return x.id === oq.id; });
            if (raw) {
              oq.status = 'asked';
              oq.askedDate = t.date;
              raw.done = false;
              raw.metaJson = SC.serializeQuestionMeta(oq);
              A.persistQuestion(raw);
            }
          });
        }
      }
      A.persistProfile();
      renderMentors();
      renderTodayExtras();
      A.toast('Confirmed check-in sent to ' + p.name + ' 🙏');
    };

    $('editMentorProfBtn').onclick = function () {
      var p = st.mentorProfiles[mKey];
      var ph = mKey === 'anjana' ? (phones.anjanaPhone || '') : (phones.rajPhone || '');
      A.dialog(
        '<b>🙏 ' + esc(p.name) + ' · Settings</b>' +
        '<label class="f"><span>Private WhatsApp number (optional, owner-only)</span><input type="text" id="mpPhone" inputmode="tel" placeholder="+1 555 123 4567" value="' + esc(ph) + '"></label>' +
        '<div class="grid2">' +
          '<label class="f"><span>Check-in cadence</span><select id="mpFreq">' +
            [['weekly', 'Weekly'], ['biweekly', 'Every 2 weeks'], ['daily', 'Daily'], ['as-needed', 'As needed']].map(function (o) {
              return '<option value="' + o[0] + '"' + (p.freq === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
            }).join('') +
          '</select></label>' +
          '<label class="f"><span>Preferred day</span><select id="mpDay">' +
            WDN_LONG.map(function (d, i) {
              return '<option value="' + i + '"' + (p.day === i ? ' selected' : '') + '>' + d + '</option>';
            }).join('') +
          '</select></label>' +
        '</div>' +
        '<label class="f"><span>Preferred time</span><input type="time" id="mpTime" value="' + esc(p.time || '18:00') + '"></label>' +
        '<label class="f"><span>Personal commitments discussed with ' + esc(p.name) + '</span><input type="text" id="mpComm" placeholder="e.g. 16 rounds daily, Gītā study" value="' + esc(p.commitments || '') + '"></label>',
        function (f) {
          st.mentors = st.mentors || { anjanaPhone: '', rajPhone: '' };
          var newPh = f.querySelector('#mpPhone').value.trim();
          if (mKey === 'anjana') st.mentors.anjanaPhone = newPh;
          else st.mentors.rajPhone = newPh;
          p.freq = f.querySelector('#mpFreq').value;
          p.day = parseInt(f.querySelector('#mpDay').value, 10) || 0;
          p.time = f.querySelector('#mpTime').value || '18:00';
          p.commitments = f.querySelector('#mpComm').value.trim();
          A.persistProfile();
          renderMentors();
          A.toast('Saved ' + p.name + '’s check-in preferences 🙏');
        }
      );
    };

    function addMentorQ() {
      var inp = $('mhQNew');
      var txt = inp ? inp.value.trim() : '';
      if (!txt) return;
      var mn = $('mhQMentor') ? $('mhQMentor').value : mKey;
      var qObj = {
        id: makeId('q'),
        text: txt,
        mentor: mn,
        done: false,
        added: t.date,
        metaJson: SC.serializeQuestionMeta({ status: 'open' })
      };
      inp.value = '';
      A.saveQuestionItem(qObj).then(function () {
        ui.lastDraftKey = '';
        renderMentors();
        A.toast('Question saved 🙏');
      });
    }
    $('mhQAdd').onclick = addMentorQ;
    $('mhQNew').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addMentorQ(); } });
    $('mhQSearch').addEventListener('input', function () {
      ui.qSearch = this.value;
      var pos = this.selectionStart;
      renderMentors();
      var el = $('mhQSearch');
      if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (e) {} }
    });
    $('mhQMFilter').onclick = function (e) {
      var b = e.target.closest('[data-qmf]');
      if (!b) return;
      ui.qMentorFilter = b.dataset.qmf;
      renderMentors();
    };
    $('mhQSFilter').onclick = function (e) {
      var b = e.target.closest('[data-qsf]');
      if (!b) return;
      ui.qStateFilter = b.dataset.qsf;
      renderMentors();
    };
    $('mhQList').onclick = function (e) {
      var ed = e.target.closest('[data-qedit]');
      if (ed) { openGuidanceModal(ed.dataset.qedit); return; }
      var sk = e.target.closest('[data-qsank]');
      if (sk) {
        var norm = (S.anjana || []).map(SC.normalizeQuestion).find(function (x) { return x && x.id === sk.dataset.qsank; });
        if (norm) {
          var line = (norm.application || norm.guidance || norm.text).slice(0, 140);
          S.today.sankalpa = line;
          A.persistDay(S.today.date);
          A.renderJapa();
          A.toast('Added to Today’s Sankalpa 🌅');
        }
        return;
      }
      var dl = e.target.closest('[data-qdelid]');
      if (dl) {
        if (!confirm('Remove this question/guidance entry?')) return;
        A.deleteQuestionItem(dl.dataset.qdelid).then(function () {
          ui.lastDraftKey = '';
          renderMentors();
          A.toast('Removed');
        });
      }
    };
  }

  function openGuidanceModal(qId) {
    var SC = getSC(), S = A.getState();
    var raw = (S.anjana || []).find(function (x) { return x.id === qId; });
    if (!raw) return;
    var norm = SC.normalizeQuestion(raw);
    A.dialog(
      '<b>📓 Question &amp; Guidance</b>' +
      '<label class="f"><span>Question</span><input type="text" id="gqText" value="' + esc(norm.text) + '"></label>' +
      '<div class="grid2">' +
        '<label class="f"><span>Mentor</span><select id="gqMentor">' +
          [['anjana', 'Anjana'], ['raj', 'Raj'], ['both', 'Both']].map(function (o) {
            return '<option value="' + o[0] + '"' + (norm.mentor === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') +
        '</select></label>' +
        '<label class="f"><span>Status</span><select id="gqStatus">' +
          SC.QUESTION_STATES.map(function (stKey) {
            return '<option value="' + stKey + '"' + (norm.status === stKey ? ' selected' : '') + '>' + esc(SC.QUESTION_LABELS[stKey]) + '</option>';
          }).join('') +
        '</select></label>' +
      '</div>' +
      '<label class="f"><span>Guidance received (paste from WhatsApp)</span><textarea id="gqGuidance" style="min-height:90px;font-family:var(--sans)">' + esc(norm.guidance) + '</textarea></label>' +
      '<label class="f"><span>How I am applying this</span><input type="text" id="gqApp" placeholder="One gentle practical step…" value="' + esc(norm.application) + '"></label>' +
      '<div class="grid2">' +
        '<label class="f"><span>Scripture / teaching ref</span><input type="text" id="gqScr" placeholder="e.g. BG 6.35" value="' + esc(norm.scriptureRef) + '"></label>' +
        '<label class="f"><span>Revisit date (optional)</span><input type="date" id="gqRev" value="' + esc(norm.revisitDate) + '"></label>' +
      '</div>' +
      '<label class="f"><span>Disciple Course lesson (optional)</span><input type="text" id="gqLes" placeholder="e.g. Lesson 4" value="' + esc(norm.lessonRef) + '"></label>',
      function (f) {
        var newStatus = f.querySelector('#gqStatus').value;
        norm.text = f.querySelector('#gqText').value.trim() || norm.text;
        norm.mentor = f.querySelector('#gqMentor').value;
        norm.status = newStatus;
        if (newStatus === 'asked' && !norm.askedDate) norm.askedDate = S.today.date;
        norm.guidance = f.querySelector('#gqGuidance').value.trim();
        norm.application = f.querySelector('#gqApp').value.trim();
        norm.scriptureRef = f.querySelector('#gqScr').value.trim();
        norm.revisitDate = f.querySelector('#gqRev').value;
        norm.lessonRef = f.querySelector('#gqLes').value.trim();
        raw.text = norm.text;
        raw.mentor = norm.mentor;
        raw.done = (newStatus === 'answered' || newStatus === 'archived');
        raw.metaJson = SC.serializeQuestionMeta(norm);
        A.saveQuestionItem(raw).then(function () {
          ui.lastDraftKey = '';
          renderMentors();
          renderStudyExtras();
          renderTodayExtras();
          A.toast('Guidance saved 🙏');
        });
      }
    );
  }

  /* ---------- Phase 3: Unified Scripture, Disciple Course Bridge & Reference Library ---------- */
  function renderStudyExtras() {
    ensureSettingsDefaults();
    var SC = getSC(), SL = getSL(), S = A.getState();
    var st = S.settings, t = S.today;

    // 1. Unified Scripture Bookshelf
    var scBox = $('scriptureCard');
    if (scBox) {
      var books = st.scriptures || [];
      scBox.innerHTML =
        '<div class="card-hd"><b>📖 Scripture Study</b><button type="button" class="btn xs" id="addBookBtn">+ Add text</button></div>' +
        '<div class="small" style="margin-bottom:8px">Opening an external reader saves where you tapped—study is only marked complete when you confirm it.</div>' +
        books.map(function (b, i) {
          var url = SC.scriptureUrl(b);
          return '<div class="jentry" style="cursor:default">' +
            '<div class="jentry-hd"><b>' + esc(b.title) + '</b><span class="pill' + (b.lastConfirmedDate === t.date ? ' done' : '') + '">' +
              (b.lastConfirmedDate === t.date ? 'Studied today ✓' : (b.loc ? esc(b.loc) : 'Not started')) + '</span></div>' +
            '<div class="small" style="margin-top:3px">' +
              (b.loc ? 'Location: <b>' + esc(b.loc) + '</b>' : 'No bookmark yet') +
              (b.lastOpenedLoc && b.lastOpenedLoc !== b.loc ? ' · Last opened: ' + esc(b.lastOpenedLoc) : '') +
              (b.lastConfirmedDate ? ' · Confirmed ' + A.nice(b.lastConfirmedDate) : '') +
            '</div>' +
            (b.notes ? '<div class="small" style="margin-top:3px;color:var(--text)">💡 ' + esc(b.notes) + '</div>' : '') +
            '<div class="row" style="margin:7px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
              '<a class="btn xs" target="_blank" rel="noopener" data-bopen="' + i + '" href="' + esc(url) + '">Open reader ↗</a>' +
              '<button type="button" class="btn xs p" data-bconf="' + i + '">✓ Confirm study</button>' +
              '<button type="button" class="btn xs" data-bedit="' + i + '">Edit</button>' +
            '</div>' +
          '</div>';
        }).join('');

      $('addBookBtn').onclick = function () {
        A.dialog(
          '<b>📖 Add devotional text</b>' +
          '<label class="f"><span>Title</span><input type="text" id="nbTitle" placeholder="e.g. Nectar of Instruction"></label>' +
          '<label class="f"><span>Current location (optional)</span><input type="text" id="nbLoc" placeholder="e.g. Text 1"></label>' +
          '<label class="f"><span>External reader URL (optional)</span><input type="url" id="nbUrl" placeholder="https://vedabase.io/en/library/noi/"></label>',
          function (f) {
            var title = f.querySelector('#nbTitle').value.trim();
            if (!title) return;
            st.scriptures.push({
              id: makeId('bk'),
              title: title,
              short: title.slice(0, 6),
              loc: f.querySelector('#nbLoc').value.trim(),
              lastOpenedLoc: '',
              bookmarks: [],
              lastConfirmedDate: '',
              readerUrl: f.querySelector('#nbUrl').value.trim() || 'https://vedabase.io/en/library/',
              notes: ''
            });
            A.persistProfile();
            renderStudyExtras();
            A.toast('Added ' + title + ' 🙏');
          }
        );
      };

      scBox.onclick = function (e) {
        var op = e.target.closest('[data-bopen]');
        if (op) {
          var bk = st.scriptures[+op.dataset.bopen];
          if (bk) {
            // Explicitly NEVER marks study as complete on external link click
            SC.recordScriptureOpened(bk);
            A.persistProfile();
          }
          return;
        }
        var cf = e.target.closest('[data-bconf]');
        if (cf) {
          var b = st.scriptures[+cf.dataset.bconf];
          if (!b) return;
          A.dialog(
            '<b>✓ Confirm study · ' + esc(b.title) + '</b>' +
            '<label class="f"><span>Current chapter / verse / page</span><input type="text" id="cbLoc" value="' + esc(b.loc || '') + '" placeholder="e.g. 2.47 or Canto 1, Ch. 2"></label>' +
            '<label class="f"><span>Personal insight (optional)</span><textarea id="cbNote" style="min-height:80px;font-family:var(--sans)" placeholder="A phrase or teaching to remember…">' + esc(b.notes || '') + '</textarea></label>',
            function (f) {
              var loc = f.querySelector('#cbLoc').value.trim();
              var ins = f.querySelector('#cbNote').value.trim();
              SC.confirmScriptureStudy(b, t.date, loc, ins);
              SL.setActivityState(t, 'gita', 'completed');
              SL.noteFirstActivity(t, 'study', A.nowParts().hhmm);
              if (b.id === 'bg' && loc) { S.bookmark = loc; t.bm = loc; }
              if (ins && !t.note) t.note = b.short + (loc ? ' ' + loc : '') + ': ' + ins;
              A.persistProfile();
              A.persistDay(t.date);
              renderStudyExtras();
              A.renderJapa();
              A.toast('Confirmed ' + b.title + ' study 🙏');
            }
          );
          return;
        }
        var ed = e.target.closest('[data-bedit]');
        if (ed) {
          var idx = +ed.dataset.bedit, b2 = st.scriptures[idx];
          if (!b2) return;
          var removable = ['bg', 'sb', 'cc', 'nod'].indexOf(b2.id) < 0;
          A.dialog(
            '<b>Edit · ' + esc(b2.title) + '</b>' +
            '<label class="f"><span>Title</span><input type="text" id="ebTitle" value="' + esc(b2.title) + '"></label>' +
            '<label class="f"><span>Current location</span><input type="text" id="ebLoc" value="' + esc(b2.loc || '') + '"></label>' +
            '<label class="f"><span>External reader URL</span><input type="url" id="ebUrl" value="' + esc(b2.readerUrl || '') + '"></label>' +
            (removable ? '<label class="chk"><input type="checkbox" id="ebRm"> Remove this custom text</label>' : ''),
            function (f) {
              if (removable && f.querySelector('#ebRm') && f.querySelector('#ebRm').checked) {
                st.scriptures.splice(idx, 1);
              } else {
                b2.title = f.querySelector('#ebTitle').value.trim() || b2.title;
                b2.loc = f.querySelector('#ebLoc').value.trim();
                b2.readerUrl = f.querySelector('#ebUrl').value.trim() || b2.readerUrl;
                if (b2.id === 'bg' && b2.loc) S.bookmark = b2.loc;
              }
              A.persistProfile();
              renderStudyExtras();
              A.renderJapa();
            }
          );
        }
      };
    }

    // 2. Live Disciple Course Integration Card
    var dcCard = $('dcCard');
    if (dcCard) {
      var dc = SC.discipleSummary(A.getDisciple(), t.date);
      var reviewBits = [];
      if (dc.markedCount) reviewBits.push(dc.markedCount + ' marked quiz question' + (dc.markedCount === 1 ? '' : 's'));
      if (dc.needsReviewCount) reviewBits.push(dc.needsReviewCount + ' flashcard' + (dc.needsReviewCount === 1 ? '' : 's') + ' marked for review');
      dcCard.innerHTML =
        '<div class="card-hd"><b>🎓 ISKCON Disciple Course</b><span class="pill' + (dc.completedCount >= dc.totalLessons ? ' done' : '') + '">' + dc.completedCount + ' / ' + dc.totalLessons + ' lessons</span></div>' +
        '<div class="small">Confirmed lessons sync automatically with Sadhana Japa—no duplicate logging needed.' +
          (dc.recentThisWeek.length ? ' <b>' + dc.recentThisWeek.length + ' completed this week.</b>' : '') +
        '</div>' +
        (reviewBits.length ? '<div class="small" style="margin-top:5px;color:var(--saf2)">Optional review waiting: ' + esc(reviewBits.join(' · ')) + '.</div>' : '') +
        '<div class="row" style="margin:10px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:8px">' +
          '<a class="btn s p" id="openCompanion" href="../disciple-course/#' + esc(dc.lastLessonId) + '">▶ Resume Lesson</a>' +
          '<a class="btn s" href="../disciple-course/">📚 All Lessons</a>' +
          '<a class="btn xs" id="openDC" target="_blank" rel="noopener" href="https://iskconcongregation.com/courses/iskcon-disciple-course-online/">Official Site ↗</a>' +
        '</div>';
    }

    // 3. Searchable Personal Reference Library
    var rlCard = $('refLibCard');
    if (rlCard) {
      var results = SC.searchReferenceLibrary(SL.PRAYER_CARDS || [], st.refLibrary, S.anjana || [], ui.refQuery);
      var showing = ui.refQuery.trim() ? results.slice(0, 18) : results.filter(function (r) { return r.kind !== 'prayer'; }).slice(0, 10);
      rlCard.innerHTML =
        '<div class="card-hd"><b>📚 Personal Reference Library</b><button type="button" class="btn xs" id="addRefBtn">+ Add note</button></div>' +
        '<div class="small" style="margin-bottom:6px">Search prayers, Śrīla Prabhupāda teachings, mentor guidance, scripture passages, and realizations.</div>' +
        '<input type="text" id="refSearchIn" placeholder="Search prayers, verses, guidance, or teachings…" value="' + esc(ui.refQuery) + '">' +
        '<div id="refResults" style="margin-top:8px">' +
        (showing.length ? showing.map(function (r) {
          var badge = r.kind === 'prayer' ? 'Prayer' : r.kind === 'guidance' ? 'Mentor guidance' : r.kind;
          return '<div class="jentry" ' + (r.kind === 'prayer' ? 'data-jump-prayer="' + esc(r.id) + '"' : 'style="cursor:default"') + '>' +
            '<div class="jentry-hd"><b>' + esc(r.title) + '</b><span class="mtag">' + esc(badge) + '</span></div>' +
            (r.source ? '<div class="small">' + esc(r.source) + '</div>' : '') +
            (r.body && r.kind !== 'prayer' ? '<div class="small" style="margin-top:3px;color:var(--text);white-space:pre-wrap">' + esc(r.body) + '</div>' : '') +
            (r.kind !== 'prayer' && r.kind !== 'guidance' ? '<div style="margin-top:5px"><button type="button" class="btn xs" data-refdel="' + esc(r.id) + '">Remove</button></div>' : '') +
          '</div>';
        }).join('') : '<div class="small">' + (ui.refQuery.trim() ? 'No matching references.' : 'Save favorite teachings, verses, or personal realizations here.') + '</div>') +
        '</div>';

      $('refSearchIn').addEventListener('input', function () {
        ui.refQuery = this.value;
        var pos = this.selectionStart;
        renderStudyExtras();
        var el = $('refSearchIn');
        if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (e) {} }
      });
      $('addRefBtn').onclick = function () {
        A.dialog(
          '<b>📚 Add to Reference Library</b>' +
          '<label class="f"><span>Category</span><select id="rfCat"><option value="Prabhupāda teaching">Śrīla Prabhupāda teaching</option><option value="Scripture passage">Scripture passage</option><option value="Personal realization">Personal realization</option><option value="Mantra / prayer">Mantra / prayer</option></select></label>' +
          '<label class="f"><span>Title</span><input type="text" id="rfTitle" placeholder="e.g. Chanting without offense"></label>' +
          '<label class="f"><span>Source / reference (optional)</span><input type="text" id="rfSrc" placeholder="e.g. BG 6.35 purport"></label>' +
          '<label class="f"><span>Text / notes</span><textarea id="rfBody" style="min-height:90px;font-family:var(--sans)" placeholder="Paste or write the teaching…"></textarea></label>',
          function (f) {
            var title = f.querySelector('#rfTitle').value.trim();
            var body = f.querySelector('#rfBody').value.trim();
            if (!title && !body) return;
            st.refLibrary.unshift({
              id: makeId('ref'),
              category: f.querySelector('#rfCat').value,
              title: title || 'Saved note',
              source: f.querySelector('#rfSrc').value.trim(),
              body: body,
              added: t.date
            });
            A.persistProfile();
            renderStudyExtras();
            A.toast('Saved to Reference Library 🙏');
          }
        );
      };
      $('refResults').onclick = function (e) {
        var jp = e.target.closest('[data-jump-prayer]');
        if (jp) {
          var card = document.querySelector('details[data-prayer="' + jp.dataset.jumpPrayer + '"]');
          if (card) { card.classList.remove('hide'); card.open = true; card.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
          return;
        }
        var dl = e.target.closest('[data-refdel]');
        if (dl) {
          st.refLibrary = (st.refLibrary || []).filter(function (x) { return x.id !== dl.dataset.refdel; });
          A.persistProfile();
          renderStudyExtras();
        }
      };
    }
  }

  /* ---------- Phase 3: Floating Quick Capture (2-tap capture from anywhere outside chanting) ---------- */
  function openQuickCapture() {
    ensureSettingsDefaults();
    var SC = getSC(), SL = getSL(), S = A.getState(), st = S.settings, t = S.today;
    A.dialog(
      '<b>✨ Quick Capture</b>' +
      '<p class="small" style="margin:4px 0 8px">Capture a thought without leaving your flow. Everything routes automatically to its home.</p>' +
      '<label class="f"><span>What are you capturing?</span><select id="qcKind">' +
        '<option value="question">Mentor question</option>' +
        '<option value="reflection">Personal reflection (private)</option>' +
        '<option value="prayer">Private prayer (never shared)</option>' +
        '<option value="insight">Scripture insight</option>' +
        '<option value="hearing">Hearing activity</option>' +
        '<option value="guidance">Mentor guidance received</option>' +
        '<option value="satsang">Satsang or Seva</option>' +
      '</select></label>' +
      '<div id="qcExtra"></div>' +
      '<label class="f"><span>Note</span><textarea id="qcText" style="min-height:85px;font-family:var(--sans)" placeholder="Write briefly…"></textarea></label>',
      function (f) {
        var kind = f.querySelector('#qcKind').value;
        var text = f.querySelector('#qcText').value.trim();
        var sub = f.querySelector('#qcSub') ? f.querySelector('#qcSub').value.trim() : '';
        var sub2 = f.querySelector('#qcSub2') ? f.querySelector('#qcSub2').value.trim() : '';
        if (!text && kind !== 'hearing') return;

        if (kind === 'question' || kind === 'guidance') {
          var mentor = sub || 'both';
          var qObj = {
            id: makeId('q'),
            text: kind === 'question' ? text : (sub2 || 'Guidance received (' + A.nice(t.date) + ')'),
            mentor: mentor,
            done: kind === 'guidance',
            added: t.date,
            metaJson: SC.serializeQuestionMeta(kind === 'guidance'
              ? { status: 'applying', guidance: text }
              : { status: 'open' })
          };
          A.saveQuestionItem(qObj).then(function () {
            ui.lastDraftKey = '';
            renderMentors();
            A.toast(kind === 'guidance' ? 'Guidance saved in Mentor Hub 🙏' : 'Question added to Mentor Hub 🙏');
          });
          return;
        }
        if (kind === 'reflection' || kind === 'prayer') {
          st.privateReflections.unshift({ id: makeId('pr'), date: t.date, kind: kind, text: text });
          st.privateReflections = st.privateReflections.slice(0, 120);
          if (kind === 'reflection' && !t.note) { t.note = text.slice(0, 300); A.persistDay(t.date); }
          A.persistProfile();
          renderHistoryExtras();
          A.toast(kind === 'prayer' ? 'Private prayer saved 🪷' : 'Reflection saved 🙏');
          return;
        }
        if (kind === 'insight') {
          st.refLibrary.unshift({ id: makeId('ref'), category: 'Scripture passage', title: sub || 'Scripture insight', source: sub || '', body: text, added: t.date });
          SL.noteFirstActivity(t, 'study', A.nowParts().hhmm);
          A.persistProfile();
          A.persistDay(t.date);
          renderStudyExtras();
          A.toast('Insight saved to Study Library 📖');
          return;
        }
        if (kind === 'hearing') {
          var mins = Math.max(5, parseInt(sub2, 10) || 20);
          SL.addListen(S, t.date, sub || text || 'Hearing', mins);
          A.persistDay(t.date);
          A.renderJapa();
          A.toast('Logged ' + SL.fmtMinutes(mins) + ' hearing 🎧');
          return;
        }
        if (kind === 'satsang') {
          st.satsangLog.unshift({ id: makeId('sat'), date: t.date, kind: sub || 'Satsang', title: sub2 || (sub || 'Satsang'), takeaways: text, recurring: '' });
          A.persistProfile();
          renderSatsang();
          renderHistoryExtras();
          A.toast('Saved to Satsang & Seva 🙏');
        }
      }
    );
    var f = $('dlgForm'), sel = f.querySelector('#qcKind'), ex = f.querySelector('#qcExtra');
    function syncExtra() {
      var k = sel.value;
      if (k === 'question') {
        ex.innerHTML = '<label class="f"><span>Mentor</span><select id="qcSub"><option value="both">Both</option><option value="anjana">Anjana</option><option value="raj">Raj</option></select></label>';
      } else if (k === 'guidance') {
        ex.innerHTML = '<div class="grid2"><label class="f"><span>From</span><select id="qcSub"><option value="anjana">Anjana</option><option value="raj">Raj</option><option value="both">Both</option></select></label>' +
          '<label class="f"><span>Topic</span><input type="text" id="qcSub2" placeholder="e.g. Morning japa"></label></div>';
      } else if (k === 'insight') {
        ex.innerHTML = '<label class="f"><span>Verse / book reference</span><input type="text" id="qcSub" placeholder="e.g. BG 9.27"></label>';
      } else if (k === 'hearing') {
        ex.innerHTML = '<div class="grid2"><label class="f"><span>Class / speaker</span><input type="text" id="qcSub" placeholder="e.g. SB Canto 1"></label>' +
          '<label class="f"><span>Minutes</span><input type="number" id="qcSub2" min="1" value="20"></label></div>';
      } else if (k === 'satsang') {
        ex.innerHTML = '<div class="grid2"><label class="f"><span>Type</span><select id="qcSub"><option value="Satsang">Satsang</option><option value="Seva">Seva</option><option value="Devotee association">Devotee association</option></select></label>' +
          '<label class="f"><span>Title</span><input type="text" id="qcSub2" placeholder="e.g. Sunday feast / Tulasi care"></label></div>';
      } else {
        ex.innerHTML = '';
      }
    }
    sel.onchange = syncExtra;
    syncExtra();
  }

  /* ---------- Phase 4 & 5: History Extras (Weekly Review, Aspirations, Journey Archive, Private Reflections & Unified Activity) ---------- */
  function renderHistoryExtras() {
    ensureSettingsDefaults();
    var SC = getSC(), SL = getSL(), S = A.getState(), st = S.settings, t = S.today;

    applyMinimalAndDisplayPrefs();

    // Local Insights in History
    var insH = $('insightsHist');
    if (insH) {
      var list = SC.generateLocalInsights(S.history, t, st, SL);
      if (list.length) {
        insH.innerHTML = '<div class="card-hd"><b>💡 Gentle pattern observations</b><span class="small">28-day window</span></div>' +
          list.map(function (ins) {
            return '<div class="jentry" style="cursor:default"><div class="jentry-hd"><b>' + esc(ins.title) + '</b><button type="button" class="btn xs" data-hins-dis="' + esc(ins.id) + '">Dismiss</button></div>' +
              '<div class="small" style="margin-top:3px">' + esc(ins.body) + '</div>' +
              '<div class="small" style="margin-top:2px;opacity:.8">' + esc(ins.explain) + '</div></div>';
          }).join('');
        insH.classList.remove('hide');
        insH.onclick = function (e) {
          var b = e.target.closest('[data-hins-dis]');
          if (!b) return;
          st.dismissedInsights[b.dataset.hinsDis] = t.date;
          A.persistProfile();
          renderHistoryExtras();
          renderTodayExtras();
        };
      } else {
        insH.classList.add('hide');
      }
    }

    // Weekly Review Card
    var wrCard = $('weeklyReviewCard');
    if (wrCard) {
      var revs = st.weeklyReviews || [];
      wrCard.innerHTML =
        '<div class="card-hd"><b>🪷 Weekly reflection</b><button type="button" class="btn xs p" id="startWeeklyRevBtn">✍️ Reflect</button></div>' +
        '<div class="small">Private, ungraded weekly prompts to notice moments of connection with Krishna. Never shared automatically.</div>' +
        (revs.length ? revs.slice(0, 3).map(function (r) {
          var ansKeys = Object.keys(r.answers || {}).filter(function (k) { return r.answers[k]; });
          return '<details style="margin-top:8px"><summary class="small" style="cursor:pointer;color:var(--saf2)"><b>' + A.nice(r.date) + '</b> (' + ansKeys.length + ' reflections)</summary>' +
            '<div style="margin-top:5px">' + ansKeys.map(function (k) {
              return '<div class="small" style="margin-bottom:5px"><span style="color:var(--mute)">' + esc(k) + '</span><br><span style="color:var(--text)">' + esc(r.answers[k]) + '</span></div>';
            }).join('') + '</div></details>';
        }).join('') : '');
      $('startWeeklyRevBtn').onclick = function () {
        var prompts = SC.WEEKLY_REVIEW_PROMPTS;
        A.dialog(
          '<b>🪷 Weekly Reflection (' + A.nice(t.date) + ')</b><p class="small">Answer whichever prompts speak to you today—leave the rest blank.</p>' +
          prompts.map(function (p, i) {
            return '<label class="f"><span>' + esc(p) + '</span><textarea id="wr_' + i + '" style="min-height:60px;font-family:var(--sans)"></textarea></label>';
          }).join(''),
          function (f) {
            var answers = {}, any = false;
            prompts.forEach(function (p, i) {
              var v = f.querySelector('#wr_' + i).value.trim();
              if (v) { answers[p] = v; any = true; }
            });
            if (!any) return;
            st.weeklyReviews.unshift({ date: t.date, answers: answers });
            st.weeklyReviews = st.weeklyReviews.slice(0, 26);
            A.persistProfile();
            renderHistoryExtras();
            A.toast('Weekly reflection saved privately 🪷');
          }
        );
      };
    }

    // Commitments · Aspirations · Opportunities (ZERO scores/XP/percentages)
    var aspCard = $('aspirationsCard');
    if (aspCard) {
      var groups = [
        ['commitment', 'Commitments', 'Practices you deliberately chose'],
        ['aspiration', 'Aspirations', 'Qualities you are gently cultivating'],
        ['opportunity', 'Opportunities', 'Optional devotional invitations']
      ];
      aspCard.innerHTML =
        '<div class="card-hd"><b>🌱 Commitments &amp; Aspirations</b><button type="button" class="btn xs" id="addAspBtn">+ Add</button></div>' +
        groups.map(function (g) {
          var items = (st.aspirations || []).filter(function (a) { return a.kind === g[0]; });
          return '<div style="margin-top:8px"><div class="small" style="color:var(--saf2);font-weight:600">' + g[1] + ' <span style="color:var(--mute);font-weight:400">· ' + g[2] + '</span></div>' +
            (items.length ? items.map(function (it) {
              return '<div class="lrow"><span style="flex:1;font-size:14px">' + esc(it.text) + '</span><button type="button" class="btn xs x" data-aspdel="' + esc(it.id) + '" aria-label="Remove">✕</button></div>';
            }).join('') : '<div class="small" style="padding:3px 0">None listed.</div>') +
          '</div>';
        }).join('');
      $('addAspBtn').onclick = function () {
        A.dialog(
          '<b>🌱 Add commitment, aspiration, or opportunity</b>' +
          '<label class="f"><span>Kind</span><select id="aspKind"><option value="aspiration">Aspiration (cultivating gradually)</option><option value="commitment">Commitment (deliberate daily/weekly practice)</option><option value="opportunity">Opportunity (optional devotional activity)</option></select></label>' +
          '<label class="f"><span>Description</span><input type="text" id="aspText" placeholder="e.g. Practice patience with my family"></label>',
          function (f) {
            var txt = f.querySelector('#aspText').value.trim();
            if (!txt) return;
            st.aspirations.push({ id: makeId('asp'), kind: f.querySelector('#aspKind').value, text: txt });
            A.persistProfile();
            renderHistoryExtras();
            A.toast('Saved 🌱');
          }
        );
      };
      aspCard.onclick = function (e) {
        var b = e.target.closest('[data-aspdel]');
        if (!b) return;
        st.aspirations = (st.aspirations || []).filter(function (x) { return x.id !== b.dataset.aspdel; });
        A.persistProfile();
        renderHistoryExtras();
      };
    }

    // Spiritual Journey Archive (memories, never badges or gamification)
    var jCard = $('journeyCard');
    if (jCard) {
      var mems = (st.journeyArchive || []).slice().sort(function (a, b) { return (b.date || '') < (a.date || '') ? -1 : 1; });
      jCard.innerHTML =
        '<div class="card-hd"><b>✨ Spiritual Journey Archive</b><button type="button" class="btn xs" id="addJourneyBtn">+ Memory</button></div>' +
        '<div class="small" style="margin-bottom:6px">A quiet private keepsake of meaningful moments in your life in Krishna consciousness—never badges or scores.</div>' +
        (mems.length ? mems.map(function (m) {
          return '<div class="jentry" style="cursor:default"><div class="jentry-hd"><b>' + esc(m.title) + '</b><span class="small">' + esc(m.date ? A.nice(m.date) : '') + '</span></div>' +
            (m.note ? '<div class="small" style="margin-top:3px;color:var(--text)">' + esc(m.note) + '</div>' : '') +
            '<div style="margin-top:4px"><button type="button" class="btn xs" data-jrm="' + esc(m.id) + '">Remove</button></div></div>';
        }).join('') : '<div class="small">Record meaningful milestones whenever you like—first satsang, beginning regular japa, finishing a book, or a memorable festival.</div>');
      $('addJourneyBtn').onclick = function () {
        A.dialog(
          '<b>✨ Add a spiritual memory</b>' +
          '<label class="f"><span>Date</span><input type="date" id="jmDate" value="' + esc(t.date) + '"></label>' +
          '<label class="f"><span>Title</span><input type="text" id="jmTitle" placeholder="e.g. First Sunday feast / Began 16 rounds"></label>' +
          '<label class="f"><span>Memory (optional)</span><textarea id="jmNote" style="min-height:80px;font-family:var(--sans)" placeholder="What made this moment meaningful…"></textarea></label>',
          function (f) {
            var title = f.querySelector('#jmTitle').value.trim();
            if (!title) return;
            st.journeyArchive.push({ id: makeId('jm'), date: f.querySelector('#jmDate').value || t.date, title: title, note: f.querySelector('#jmNote').value.trim() });
            A.persistProfile();
            renderHistoryExtras();
            A.toast('Memory saved ✨');
          }
        );
      };
      jCard.onclick = function (e) {
        var b = e.target.closest('[data-jrm]');
        if (!b) return;
        st.journeyArchive = (st.journeyArchive || []).filter(function (x) { return x.id !== b.dataset.jrm; });
        A.persistProfile();
        renderHistoryExtras();
      };
    }

    // Unified Activity Summary (Disciple Course + Private Reflections + Satsang count)
    var uni = $('unifiedHistCard');
    if (uni) {
      var dc = SC.discipleSummary(A.getDisciple(), t.date);
      var privCount = (st.privateReflections || []).length;
      var satCount = (st.satsangLog || []).length;
      var guidCount = (S.anjana || []).map(SC.normalizeQuestion).filter(function (q) { return q && q.guidance; }).length;
      uni.innerHTML =
        '<div class="card-hd"><b>🧭 Connected Devotional History</b></div>' +
        '<div class="statgrid">' +
          '<div class="stat sm"><b>' + dc.completedCount + '/' + dc.totalLessons + '</b><span>Disciple Course lessons</span></div>' +
          '<div class="stat sm"><b>' + satCount + '</b><span>Satsang &amp; Seva entries</span></div>' +
          '<div class="stat sm"><b>' + guidCount + '</b><span>Mentor guidance notes</span></div>' +
          '<div class="stat sm"><b>' + privCount + '</b><span>Private prayers &amp; notes</span></div>' +
        '</div>' +
        (privCount ? '<details style="margin-top:8px"><summary class="small" style="cursor:pointer;color:var(--saf2)">View private prayers &amp; quick reflections (' + privCount + ')</summary><div style="margin-top:6px">' +
          st.privateReflections.slice(0, 12).map(function (p) {
            return '<div class="jentry" style="cursor:default"><div class="jentry-hd"><span class="mtag">' + esc(p.kind === 'prayer' ? 'Private prayer' : 'Reflection') + '</span><span class="small">' + A.nice(p.date) + '</span></div><div class="small" style="margin-top:3px;color:var(--text)">' + esc(p.text) + '</div></div>';
          }).join('') + '</div></details>' : '');
    }
  }

  /* ---------- Phase 4: Notification Intelligence (inside #v-plan) ---------- */
  function renderNotifIntelligence() {
    ensureSettingsDefaults();
    var box = $('notifIntelCard');
    if (!box) return;
    var st = A.getState().settings;
    var np = st.notifPrefs;
    box.innerHTML =
      '<b>🔔 Notification intelligence &amp; quiet hours</b>' +
      '<p class="small" style="margin:4px 0 8px">Active chanting, protected 🔒 windows, sick/rest days, and quiet hours always suppress nonessential prompts. For guaranteed background timing, keep Google Calendar / phone alarms as your primary alert.</p>' +
      '<label class="chk" style="min-height:36px;font-size:14.5px"><input type="checkbox" id="npImp"' + (np.important ? ' checked' : '') + '> Important (mentor check-ins &amp; break-fast windows)</label>' +
      '<label class="chk" style="min-height:36px;font-size:14.5px"><input type="checkbox" id="npHelp"' + (np.helpful ? ' checked' : '') + '> Helpful (planned devotional blocks &amp; holy days)</label>' +
      '<label class="chk" style="min-height:36px;font-size:14.5px"><input type="checkbox" id="npOpt"' + (np.optional ? ' checked' : '') + '> Optional (quiet Krishna remembrance prompts)</label>' +
      '<div class="grid2" style="margin-top:6px">' +
        '<label class="f"><span>Quiet hours start</span><input type="time" id="npQs" value="' + esc(np.quietStart || '21:30') + '"></label>' +
        '<label class="f"><span>Quiet hours end</span><input type="time" id="npQe" value="' + esc(np.quietEnd || '04:15') + '"></label>' +
      '</div>';

    function saveNp() {
      np.important = $('npImp').checked;
      np.helpful = $('npHelp').checked;
      np.optional = $('npOpt').checked;
      np.quietStart = $('npQs').value || '21:30';
      np.quietEnd = $('npQe').value || '04:15';
      A.persistProfile();
      A.scheduleNotifs();
      renderTodayExtras();
    }
    ['npImp', 'npHelp', 'npOpt', 'npQs', 'npQe'].forEach(function (id) {
      var el = $(id);
      if (el) el.onchange = saveNp;
    });
  }

  /* ---------- Phase 5: Satsang & Recurring Seva (#v-satsang) ---------- */
  function renderSatsang() {
    ensureSettingsDefaults();
    var box = $('satsangContent');
    if (!box) return;
    var S = A.getState(), st = S.settings, t = S.today;
    var list = st.satsangLog || [];
    box.innerHTML =
      '<div class="card">' +
        '<div class="card-hd"><b>🤝 Satsang &amp; Seva</b><button type="button" class="btn xs p" id="addSatBtn">+ Log entry</button></div>' +
        '<div class="small">Optional space to remember devotee association, classes attended, takeaways, and personal or temple seva—never another mandatory daily checkbox.</div>' +
      '</div>' +
      '<div class="card">' +
        '<b>Recent Satsang &amp; Seva</b>' +
        (list.length ? list.map(function (x) {
          return '<div class="jentry" style="cursor:default">' +
            '<div class="jentry-hd"><b>' + esc(x.title || x.kind) + '</b><span class="mtag">' + esc(x.kind || 'Satsang') + '</span></div>' +
            '<div class="small">' + esc(x.date ? A.nice(x.date) : '') + (x.recurring ? ' · Recurring: ' + esc(x.recurring) : '') + '</div>' +
            (x.topics ? '<div class="small" style="margin-top:3px"><b>Topics:</b> ' + esc(x.topics) + '</div>' : '') +
            (x.takeaways ? '<div class="small" style="margin-top:3px;color:var(--text)">' + esc(x.takeaways) + '</div>' : '') +
            '<div style="margin-top:5px"><button type="button" class="btn xs" data-satdel="' + esc(x.id) + '">Remove</button></div>' +
          '</div>';
        }).join('') : '<div class="small" style="margin-top:6px">No entries yet. Tap “+ Log entry” whenever you want to remember a satsang or seva.</div>') +
      '</div>';

    $('addSatBtn').onclick = function () {
      A.dialog(
        '<b>🤝 Log Satsang or Seva</b>' +
        '<div class="grid2">' +
          '<label class="f"><span>Type</span><select id="stKind"><option value="Satsang">Satsang</option><option value="Seva">Seva</option><option value="Devotee association">Devotee association</option></select></label>' +
          '<label class="f"><span>Date</span><input type="date" id="stDate" value="' + esc(t.date) + '"></label>' +
        '</div>' +
        '<label class="f"><span>Title / activity</span><input type="text" id="stTitle" placeholder="e.g. Sunday program / Weekly altar cleaning"></label>' +
        '<label class="f"><span>Topics discussed (optional)</span><input type="text" id="stTopics" placeholder="e.g. BG Chapter 9, Tulasi care"></label>' +
        '<label class="f"><span>Meaningful takeaway (optional)</span><textarea id="stTake" style="min-height:75px;font-family:var(--sans)"></textarea></label>' +
        '<label class="f"><span>Recurring seva rhythm (optional)</span><input type="text" id="stRec" placeholder="e.g. Every Saturday morning"></label>',
        function (f) {
          var title = f.querySelector('#stTitle').value.trim();
          if (!title) return;
          st.satsangLog.unshift({
            id: makeId('sat'),
            kind: f.querySelector('#stKind').value,
            date: f.querySelector('#stDate').value || t.date,
            title: title,
            topics: f.querySelector('#stTopics').value.trim(),
            takeaways: f.querySelector('#stTake').value.trim(),
            recurring: f.querySelector('#stRec').value.trim()
          });
          st.satsangLog = st.satsangLog.slice(0, 100);
          A.persistProfile();
          renderSatsang();
          renderHistoryExtras();
          A.toast('Saved 🙏');
        }
      );
    };
    box.onclick = function (e) {
      var b = e.target.closest('[data-satdel]');
      if (!b) return;
      st.satsangLog = (st.satsangLog || []).filter(function (x) { return x.id !== b.dataset.satdel; });
      A.persistProfile();
      renderSatsang();
      renderHistoryExtras();
    };
  }

  /* ---------- Phase 5: Quiet Diagnostics & Obsidian Exports (inside #v-set) ---------- */
  function renderDiagnosticsAndObsidian() {
    ensureSettingsDefaults();
    var SC = getSC(), SL = getSL(), S = A.getState();
    var diagBox = $('diagCard');
    if (diagBox) {
      var issues = SC.runQuietDiagnostics({
        syncState: A.getSyncState(),
        signedIn: A.isSignedIn(),
        notifEnabled: !!S.settings.notify,
        notifPermission: ('Notification' in window) ? Notification.permission : 'unsupported',
        calStatus: SL.calendarStatus(S.holy, S.today.date),
        backupDue: SL.backupDue(S.today.date, S.lastExport, S.backupSnooze),
        swUpdatePending: A.hasPendingSw()
      });
      if (issues.length) {
        diagBox.innerHTML =
          '<div class="card-hd"><b>🩺 App health notes</b><span class="pill">' + issues.length + '</span></div>' +
          issues.map(function (it) {
            return '<div class="jentry" style="cursor:default"><b>' + (it.level === 'warn' ? '⚠️ ' : 'ℹ️ ') + esc(it.title) + '</b><div class="small" style="margin-top:2px">' + esc(it.detail) + '</div></div>';
          }).join('');
        diagBox.classList.remove('hide');
      } else {
        diagBox.classList.add('hide');
      }
    }

    var obsBox = $('obsidianCard');
    if (obsBox && !obsBox.dataset.bound) {
      obsBox.dataset.bound = '1';
      obsBox.onclick = function (e) {
        var b = e.target.closest('[data-obs]');
        if (!b) return;
        var kind = b.dataset.obs;
        var md = SC.buildObsidianExport(kind, A.getState(), A.getDisciple(), SL);
        var fname = 'sadhana-' + kind + '-' + A.getState().today.date + '.md';
        A.shareOrDownload(fname, md, 'text/markdown', 'Obsidian ' + kind, function () {
          A.toast('Obsidian Markdown ready 🙏');
        });
      };
    }
  }

  /* ---------- Safe Versioned Backup Import Preview ---------- */
  function handleVersionedExport() {
    var SC = getSC(), S = A.getState();
    var payload = SC.buildVersionedBackup(S);
    A.shareOrDownload('sadhana-japa-backup-' + S.today.date + '.json', JSON.stringify(payload, null, 1), 'application/json', 'Sadhana Japa backup', A.markExported);
  }

  function handleVersionedImportPreview(jsonStr, onConfirmImport) {
    var SC = getSC(), S = A.getState();
    var prev = SC.parseAndPreviewBackup(jsonStr, S);
    if (!prev.ok) {
      A.toast(prev.error || 'That does not look like a Sadhana Japa backup');
      return;
    }
    A.dialog(
      '<b>📦 Import Preview (Schema v' + prev.schemaVersion + ')</b>' +
      '<div class="small" style="margin-top:6px">Review before importing into your account:</div>' +
      '<ul class="small" style="margin:8px 0;padding-left:20px;color:var(--text)">' +
        '<li>Backup date: <b>' + esc(prev.todayDate) + '</b></li>' +
        '<li>History days: <b>' + prev.totalHistoryDays + '</b> (' + prev.newDays + ' new, ' + prev.overlapDays + ' overlapping)</li>' +
        '<li>Mentor questions &amp; guidance: <b>' + prev.questionCount + '</b></li>' +
        '<li>Local prayer audio: <b>Not included</b> (audio stays on-device)</li>' +
      '</ul>' +
      '<div class="small">Overlapping dates will keep the imported history safely without creating duplicate entries.</div>',
      function () {
        onConfirmImport(prev.data);
      }
    );
  }

  /* ---------- Public Bootstrap ---------- */
  function init(api) {
    A = api;
    ensureSettingsDefaults();
    var qcBtn = $('quickCapBtn');
    if (qcBtn) qcBtn.onclick = openQuickCapture;
    var minBtn = $('minimalBtn');
    if (minBtn) {
      minBtn.onclick = function () {
        var st = A.getState().settings;
        st.minimalMode = !st.minimalMode;
        applyMinimalAndDisplayPrefs();
        A.persistProfile();
        A.toast(st.minimalMode ? 'Minimal practice mode: Chant · Read · Hear · Reflect 🍃' : 'Full dashboard restored');
      };
    }
    var hmBtn = $('histMilestonesToggle');
    if (hmBtn) {
      hmBtn.onclick = function () {
        var st = A.getState().settings;
        st.showMilestones = !st.showMilestones;
        applyMinimalAndDisplayPrefs();
        A.persistProfile();
      };
    }
    var smChk = $('sMinimalMode');
    if (smChk) {
      smChk.onchange = function () {
        A.getState().settings.minimalMode = !!this.checked;
        applyMinimalAndDisplayPrefs();
        A.persistProfile();
      };
    }
    var smsChk = $('sShowMilestones');
    if (smsChk) {
      smsChk.onchange = function () {
        A.getState().settings.showMilestones = !!this.checked;
        applyMinimalAndDisplayPrefs();
        A.persistProfile();
      };
    }
    applyMinimalAndDisplayPrefs();
  }

  root.SadhanaCompanion = {
    init: init,
    ensureSettingsDefaults: ensureSettingsDefaults,
    applyMinimalAndDisplayPrefs: applyMinimalAndDisplayPrefs,
    syncQuickCapVisibility: syncQuickCapVisibility,
    renderTodayExtras: renderTodayExtras,
    renderMentors: renderMentors,
    renderStudyExtras: renderStudyExtras,
    renderHistoryExtras: renderHistoryExtras,
    renderNotifIntelligence: renderNotifIntelligence,
    renderSatsang: renderSatsang,
    renderDiagnosticsAndObsidian: renderDiagnosticsAndObsidian,
    handleVersionedExport: handleVersionedExport,
    handleVersionedImportPreview: handleVersionedImportPreview,
    openQuickCapture: openQuickCapture
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
