/* Sadhana Japa Companion Logic (Phases 2–5)
   Pure deterministic JavaScript — zero external APIs, zero chanting timers, zero spiritual scoring.
   Safe in both browser (window.SC) and Node regression tests (module.exports). */
(function (root) {
  'use strict';

  var QUESTION_STATES = ['open', 'asked', 'answered', 'applying', 'archived'];
  var QUESTION_LABELS = {
    open: 'Open',
    asked: 'Asked',
    answered: 'Answered',
    applying: 'Applying',
    archived: 'Archived'
  };

  var DEFAULT_REPORT_PREFS = {
    rounds: true,
    scripture: true,
    hearing: true,
    discipleCourse: true,
    devotional: true,
    challenges: false,
    accomplishments: false,
    reflections: false, // Personal journal/reflections ALWAYS excluded by default
    questions: true,
    followups: true
  };

  function defaultMentorProfiles() {
    return {
      anjana: {
        name: 'Anjana',
        freq: 'weekly',
        day: 0, // Sunday
        time: '18:00',
        lastConfirmedAt: '',
        commitments: '',
        reportPrefs: Object.assign({}, DEFAULT_REPORT_PREFS),
        drafts: [],
        sentLog: []
      },
      raj: {
        name: 'Raj',
        freq: 'weekly',
        day: 3, // Wednesday
        time: '18:00',
        lastConfirmedAt: '',
        commitments: '',
        reportPrefs: Object.assign({}, DEFAULT_REPORT_PREFS),
        drafts: [],
        sentLog: []
      }
    };
  }

  function ensureMentorProfile(profiles, key) {
    var defs = defaultMentorProfiles();
    var base = defs[key] || defs.anjana;
    var cur = (profiles && profiles[key]) || {};
    return Object.assign({}, base, cur, {
      name: cur.name || base.name,
      reportPrefs: Object.assign({}, DEFAULT_REPORT_PREFS, cur.reportPrefs || {}),
      drafts: Array.isArray(cur.drafts) ? cur.drafts : [],
      sentLog: Array.isArray(cur.sentLog) ? cur.sentLog : []
    });
  }

  function parseDateUTC(k) {
    var p = String(k || '').split('-');
    if (p.length !== 3) return 0;
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  function daysDiff(a, b) {
    return Math.round((parseDateUTC(b) - parseDateUTC(a)) / 86400000);
  }
  function weekdayOf(k) {
    return new Date(parseDateUTC(k)).getUTCDay();
  }
  var WDN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function niceDate(k) {
    if (!k || k.length < 10) return String(k || '');
    var p = k.split('-');
    return WDN[weekdayOf(k)] + ' ' + MON[+p[1] - 1] + ' ' + (+p[2]);
  }

  // Recognize when a mentor check-in is due today or tomorrow (without auto-sending or nagging)
  function mentorCheckInStatus(profile, todayKey) {
    if (!profile || profile.freq === 'as-needed' || profile.freq === 'off') {
      return { approaching: false, dueToday: false, label: 'As needed' };
    }
    var wd = weekdayOf(todayKey);
    var targetDay = typeof profile.day === 'number' ? profile.day : 0;
    var daysUntil = (targetDay - wd + 7) % 7;
    var alreadySentToday = profile.lastConfirmedAt && profile.lastConfirmedAt.slice(0, 10) === todayKey;
    var recentSent = profile.lastConfirmedAt && daysDiff(profile.lastConfirmedAt.slice(0, 10), todayKey) < (profile.freq === 'biweekly' ? 12 : 5);
    if (alreadySentToday) {
      return { approaching: false, dueToday: false, sentToday: true, label: 'Confirmed sent today' };
    }
    if (profile.freq === 'daily') {
      return { approaching: true, dueToday: true, label: 'Daily check-in' };
    }
    if (daysUntil === 0 && !recentSent) {
      return { approaching: true, dueToday: true, label: 'Check-in day (' + WDN[targetDay] + ')' };
    }
    if (daysUntil === 1 && !recentSent) {
      return { approaching: true, dueToday: false, label: 'Approaching tomorrow (' + WDN[targetDay] + ')' };
    }
    return { approaching: false, dueToday: false, label: 'Next: ' + WDN[targetDay] + (profile.time ? ' ' + profile.time : '') };
  }

  // Question / Guidance Journal normalization (backward-compatible with existing { id, text, mentor, done, added })
  function normalizeQuestion(q) {
    if (!q || typeof q !== 'object') return null;
    var meta = {};
    if (q.metaJson) {
      try { meta = JSON.parse(q.metaJson); } catch (e) { meta = {}; }
    } else if (q.meta && typeof q.meta === 'object') {
      meta = q.meta;
    }
    var status = meta.status;
    if (QUESTION_STATES.indexOf(status) < 0) {
      status = q.done ? 'answered' : 'open';
    }
    return {
      id: q.id || '',
      text: String(q.text || '').trim(),
      mentor: ['anjana', 'raj', 'both'].indexOf(q.mentor) >= 0 ? q.mentor : 'both',
      done: status === 'answered' || status === 'archived',
      added: q.added || '',
      updatedAt: q.updatedAt || 0,
      status: status,
      askedDate: meta.askedDate || '',
      guidance: meta.guidance || '',
      scriptureRef: meta.scriptureRef || '',
      application: meta.application || '',
      revisitDate: meta.revisitDate || '',
      lessonRef: meta.lessonRef || '',
      aspirationRef: meta.aspirationRef || ''
    };
  }

  function serializeQuestionMeta(norm) {
    return JSON.stringify({
      status: QUESTION_STATES.indexOf(norm.status) >= 0 ? norm.status : (norm.done ? 'answered' : 'open'),
      askedDate: norm.askedDate || '',
      guidance: String(norm.guidance || '').slice(0, 4000),
      scriptureRef: String(norm.scriptureRef || '').slice(0, 200),
      application: String(norm.application || '').slice(0, 1000),
      revisitDate: norm.revisitDate || '',
      lessonRef: String(norm.lessonRef || '').slice(0, 200),
      aspirationRef: String(norm.aspirationRef || '').slice(0, 200)
    });
  }

  function filterQuestions(list, mentorFilter, stateFilter, queryStr) {
    var q = String(queryStr || '').trim().toLowerCase();
    return (list || []).map(normalizeQuestion).filter(function (item) {
      if (!item || !item.text) return false;
      if (mentorFilter && mentorFilter !== 'all') {
        if (item.mentor !== mentorFilter && item.mentor !== 'both') return false;
      }
      if (stateFilter && stateFilter !== 'all') {
        if (stateFilter === 'active') {
          if (item.status === 'archived') return false;
        } else if (item.status !== stateFilter) {
          return false;
        }
      }
      if (q) {
        var hay = [item.text, item.guidance, item.scriptureRef, item.application, item.lessonRef, item.mentor].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function upcomingRevisits(list, todayKey) {
    return (list || []).map(normalizeQuestion).filter(function (item) {
      return item && item.status !== 'archived' && item.revisitDate && item.revisitDate <= todayKey;
    });
  }

  // Natural-language, privacy-safe WhatsApp report builder (never invents feelings/struggles; excludes reflections by default)
  function buildMentorReport(mentorKey, state, discipleState, opts, SL) {
    var o = opts || {};
    var profiles = (state && state.settings && state.settings.mentorProfiles) || {};
    var prof = ensureMentorProfile(profiles, mentorKey);
    var prefs = Object.assign({}, prof.reportPrefs, o.prefsOverride || {});
    var scope = o.scope || 'weekly'; // 'daily' | 'weekly'
    var who = prof.name || (mentorKey === 'anjana' ? 'Anjana' : mentorKey === 'raj' ? 'Raj' : 'Prabhu / Mataji');
    var lines = ['Hare Krishna ' + who + ' 🙏'];

    var today = state.today;
    var history = state.history || {};
    var days = scope === 'daily' ? SL.trends(history, today, 1) : SL.trends(history, today, 7);
    var logged = days.filter(function (x) { return x.hasRecord || x.rounds > 0 || x.sick; });

    if (scope === 'daily') {
      lines.push('Quick sadhana check-in for ' + niceDate(today.date) + ':');
    } else if (days.length) {
      lines.push('Weekly sadhana check-in (' + niceDate(days[0].date) + ' – ' + niceDate(days[days.length - 1].date) + '):');
    }

    if (prefs.rounds) {
      if (scope === 'daily') {
        var tot = SL.totalRounds(today);
        var rLine = '• Japa: ' + tot + '/' + today.target + ' rounds';
        if (today.sick || today.dayType === 'sick') rLine += ' (rest/sick day)';
        else if (today.dayType === 'travel') rLine += ' (travel day)';
        lines.push(rLine);
      } else {
        var sumR = days.reduce(function (a, x) { return a + x.rounds; }, 0);
        var nonSickLogged = logged.filter(function (x) { return !x.sick; });
        var sickN = days.filter(function (x) { return x.sick; }).length;
        var avg = nonSickLogged.length ? Math.round((sumR / nonSickLogged.length) * 10) / 10 : 0;
        var summary = '• Japa: ' + sumR + ' rounds across ' + logged.length + ' logged day' + (logged.length === 1 ? '' : 's');
        if (nonSickLogged.length) summary += ' (avg ' + avg + '/day';
        if (sickN) summary += (nonSickLogged.length ? ', ' : ' (') + sickN + ' rest day' + (sickN === 1 ? '' : 's');
        if (nonSickLogged.length || sickN) summary += ')';
        lines.push(summary);
      }
    }

    if (prefs.scripture) {
      var books = (state.settings && state.settings.scriptures) || [];
      var activeBooks = books.filter(function (b) { return b && b.loc && b.lastConfirmedDate; });
      var gitaDays = days.filter(function (x) { return x.gita; }).length;
      if (activeBooks.length) {
        var bStr = activeBooks.slice(0, 3).map(function (b) { return b.title + ' (' + b.loc + ')'; }).join(', ');
        lines.push('• Reading: ' + bStr + (scope === 'weekly' && gitaDays ? ' · ' + gitaDays + ' study day' + (gitaDays === 1 ? '' : 's') : ''));
      } else if (state.bookmark || gitaDays) {
        lines.push('• Gītā study: ' + (gitaDays ? gitaDays + ' day' + (gitaDays === 1 ? '' : 's') : 'logged') + (state.bookmark ? ' (at BG ' + state.bookmark + ')' : ''));
      }
    }

    if (prefs.hearing) {
      var listenMin = days.reduce(function (a, x) { return a + (x.listenMin || 0); }, 0);
      if (listenMin > 0) lines.push('• Hearing: ' + SL.fmtMinutes(listenMin));
    }

    if (prefs.discipleCourse && discipleState) {
      var dc = discipleSummary(discipleState, today.date);
      if (dc.completedCount > 0) {
        lines.push('• Disciple Course: ' + dc.completedCount + ' lesson' + (dc.completedCount === 1 ? '' : 's') + ' completed' + (dc.recentThisWeek.length ? ' (' + dc.recentThisWeek.length + ' this week)' : ''));
      }
    }

    if (prefs.devotional) {
      var mealDays = days.filter(function (x) { return x.meals > 0; }).length;
      if (mealDays > 0) {
        lines.push('• Offered meals recorded on ' + mealDays + ' day' + (mealDays === 1 ? '' : 's'));
      }
      var satsang = (state.settings && state.settings.satsangLog) || [];
      var startD = days.length ? days[0].date : today.date;
      var recentSat = satsang.filter(function (x) { return x && x.date >= startD && x.date <= today.date; });
      if (recentSat.length) {
        lines.push('• Satsang / Seva: ' + recentSat.map(function (x) { return x.title || x.kind; }).slice(0, 3).join(', '));
      }
    }

    // Explicit user-selected optional items (never auto-invented!)
    if (prefs.challenges && o.selectedChallenge && String(o.selectedChallenge).trim()) {
      lines.push('• Challenge I’m working through: ' + String(o.selectedChallenge).trim());
    }
    if (prefs.accomplishments && o.selectedAccomplishment && String(o.selectedAccomplishment).trim()) {
      lines.push('• Grateful for: ' + String(o.selectedAccomplishment).trim());
    }

    // Personal reflections EXCLUDED by default unless explicitly opted in
    if (prefs.reflections) {
      var notes = days.filter(function (x) { return x.note || x.sankalpa; }).slice(-2);
      if (notes.length) {
        lines.push('• Reflection: ' + notes.map(function (x) { return x.note || x.sankalpa; }).join(' / '));
      }
    }

    if (prefs.followups) {
      var applying = filterQuestions(state.anjana || [], mentorKey, 'applying', '').slice(0, 3);
      if (applying.length) {
        lines.push('', 'Applying your guidance:');
        applying.forEach(function (g) {
          lines.push('• ' + (g.application || g.guidance || g.text));
        });
      }
    }

    if (prefs.questions) {
      var openQs = filterQuestions(state.anjana || [], mentorKey, 'open', '').slice(0, 5);
      if (openQs.length) {
        lines.push('', 'Questions when you have a moment:');
        openQs.forEach(function (q, i) { lines.push((i + 1) + '. ' + q.text); });
      }
    }

    return lines.join('\n');
  }

  // ---- Phase 3: Unified Scripture Study & Disciple Course Bridge ----
  function defaultScriptures() {
    return [
      { id: 'bg', title: 'Bhagavad-gītā As It Is', short: 'BG', loc: '', lastOpenedLoc: '', bookmarks: [], lastConfirmedDate: '', readerUrl: 'https://vedabase.io/en/library/bg/', notes: '' },
      { id: 'sb', title: 'Śrīmad-Bhāgavatam', short: 'SB', loc: '', lastOpenedLoc: '', bookmarks: [], lastConfirmedDate: '', readerUrl: 'https://vedabase.io/en/library/sb/', notes: '' },
      { id: 'cc', title: 'Śrī Caitanya-caritāmṛta', short: 'CC', loc: '', lastOpenedLoc: '', bookmarks: [], lastConfirmedDate: '', readerUrl: 'https://vedabase.io/en/library/cc/', notes: '' },
      { id: 'nod', title: 'The Nectar of Devotion', short: 'NoD', loc: '', lastOpenedLoc: '', bookmarks: [], lastConfirmedDate: '', readerUrl: 'https://vedabase.io/en/library/nod/', notes: '' }
    ];
  }

  function scriptureUrl(book) {
    if (!book) return 'https://vedabase.io/en/library/';
    var base = book.readerUrl || 'https://vedabase.io/en/library/';
    if (book.id === 'bg' && book.loc) {
      var m = /^\s*(\d{1,2})\s*[.:]\s*(\d{1,3})/.exec(book.loc);
      if (m) return 'https://vedabase.io/en/library/bg/' + m[1] + '/' + m[2] + '/';
    }
    return base;
  }

  // Opening an external link records lastOpenedLoc ONLY — NEVER marks confirmed study
  function recordScriptureOpened(book) {
    if (!book) return book;
    book.lastOpenedLoc = book.loc || book.lastOpenedLoc || '';
    return book;
  }

  function confirmScriptureStudy(book, dateKeyStr, loc, insight) {
    if (!book) return book;
    if (loc != null && String(loc).trim()) book.loc = String(loc).trim();
    book.lastConfirmedDate = dateKeyStr;
    if (insight && String(insight).trim()) {
      book.notes = String(insight).trim().slice(0, 600);
    }
    return book;
  }

  function discipleSummary(dcState, todayKey) {
    var empty = { completedCount: 0, totalLessons: 14, completedIds: [], recentThisWeek: [], todayIds: [], lastLessonId: 'l2', markedCount: 0, needsReviewCount: 0 };
    if (!dcState || typeof dcState !== 'object') return empty;
    var prog = dcState.progress || {};
    var dates = dcState.progressDates || {};
    var completedIds = Object.keys(prog).filter(function (k) { return !!prog[k]; });
    var recentThisWeek = completedIds.filter(function (id) {
      var d = dates[id];
      return d && todayKey && daysDiff(d, todayKey) >= 0 && daysDiff(d, todayKey) <= 6;
    });
    var todayIds = completedIds.filter(function (id) { return dates[id] === todayKey; });
    var markedCount = (dcState.quiz && Array.isArray(dcState.quiz.marked)) ? dcState.quiz.marked.length : 0;
    var ratings = dcState.ratings || {};
    var needsReviewCount = Object.keys(ratings).filter(function (k) { return ratings[k] === 'needs'; }).length;
    return {
      completedCount: completedIds.length,
      totalLessons: 14,
      completedIds: completedIds,
      recentThisWeek: recentThisWeek,
      todayIds: todayIds,
      lastLessonId: dcState.lastLessonId || (completedIds[completedIds.length - 1] || 'l2'),
      markedCount: markedCount,
      needsReviewCount: needsReviewCount
    };
  }

  // ---- Phase 3: Personal Reference Library Search ----
  function searchReferenceLibrary(prayers, libraryItems, questions, queryStr) {
    var q = String(queryStr || '').trim().toLowerCase();
    var out = [];
    (prayers || []).forEach(function (p) {
      if (!q || (p.title + ' ' + p.id).toLowerCase().indexOf(q) >= 0) {
        out.push({ kind: 'prayer', id: p.id, title: p.title, body: 'Prayer card in Study' });
      }
    });
    (libraryItems || []).forEach(function (it) {
      if (!it) return;
      var hay = [it.title, it.category, it.source, it.body].join(' ').toLowerCase();
      if (!q || hay.indexOf(q) >= 0) {
        out.push({ kind: it.category || 'reference', id: it.id, title: it.title, source: it.source || '', body: it.body || '' });
      }
    });
    (questions || []).map(normalizeQuestion).forEach(function (item) {
      if (!item || !item.guidance) return;
      var hay = [item.text, item.guidance, item.scriptureRef, item.application].join(' ').toLowerCase();
      if (!q || hay.indexOf(q) >= 0) {
        out.push({ kind: 'guidance', id: item.id, title: 'Guidance · ' + item.text, source: item.mentor, body: item.guidance });
      }
    });
    return out;
  }

  // ---- Phase 3 / Bhakti Library: Versioned Backup Preview & Obsidian Exports ----
  function sanitizeBackupLibraryItem(it) {
    if (!it || typeof it !== 'object' || !it.fingerprint || it.legacyId) return null;
    return {
      fingerprint: String(it.fingerprint).slice(0, 80),
      entityType: it.entityType || 'resource',
      title: String(it.title || 'Saved resource').slice(0, 220),
      category: it.category || 'note',
      sourceType: it.sourceType || 'manual',
      sourceLabel: String(it.sourceLabel || '').slice(0, 120),
      sender: String(it.sender || '').slice(0, 80),
      originDate: String(it.originDate || '').slice(0, 16),
      originTimestamp: Number(it.originTimestamp || 0),
      excerpt: String(it.excerpt || '').slice(0, 2500),
      url: String(it.url || '').slice(0, 1000),
      scriptureRefs: Array.isArray(it.scriptureRefs) ? it.scriptureRefs.slice(0, 12) : [],
      tags: Array.isArray(it.tags) ? it.tags.slice(0, 12) : [],
      storageStatus: it.storageStatus || 'cloud_only',
      status: it.status || 'saved',
      favorite: !!it.favorite,
      notes: String(it.notes || '').slice(0, 1500),
      metaJson: typeof it.metaJson === 'string' ? it.metaJson.slice(0, 8000) : JSON.stringify(it.meta || {}).slice(0, 8000),
      createdAt: Number(it.createdAt || 0)
    };
  }

  function buildVersionedBackup(state, libraryItems) {
    var lib = Array.isArray(libraryItems)
      ? libraryItems.map(sanitizeBackupLibraryItem).filter(Boolean)
      : [];
    return {
      schema: 'sadhana-japa-backup',
      schemaVersion: 3,
      exportedAt: new Date().toISOString(),
      includesLocalAudio: false,
      includesBhaktiLibrary: true,
      bhaktiLibrary: lib,
      data: state
    };
  }

  function parseAndPreviewBackup(jsonStr, currentState, currentLibraryItems) {
    var raw;
    try { raw = JSON.parse(jsonStr); } catch (e) { return { ok: false, error: 'Not valid JSON.' }; }
    var data = (raw && raw.schema === 'sadhana-japa-backup' && raw.data) ? raw.data : raw;
    if (!data || typeof data !== 'object' || !data.today || !data.settings || !data.history || typeof data.today.date !== 'string') {
      return { ok: false, error: 'Does not match Sadhana Japa backup schema.' };
    }
    var curHist = (currentState && currentState.history) || {};
    var incKeys = Object.keys(data.history || {});
    var newDays = incKeys.filter(function (k) { return !curHist[k]; }).length;
    var overlapDays = incKeys.length - newDays;
    var qCount = Array.isArray(data.anjana) ? data.anjana.length : 0;

    var rawLib = Array.isArray(raw && raw.bhaktiLibrary)
      ? raw.bhaktiLibrary.map(sanitizeBackupLibraryItem).filter(Boolean)
      : [];
    // Deduplicate within backup by fingerprint
    var seenInBackup = {};
    var cleanLib = [];
    rawLib.forEach(function (it) {
      if (!seenInBackup[it.fingerprint]) {
        seenInBackup[it.fingerprint] = true;
        cleanLib.push(it);
      }
    });
    var curFps = {};
    (currentLibraryItems || []).forEach(function (it) { if (it && it.fingerprint) curFps[it.fingerprint] = true; });
    var newLibCount = cleanLib.filter(function (it) { return !curFps[it.fingerprint]; }).length;
    var overlapLibCount = cleanLib.length - newLibCount;

    return {
      ok: true,
      schemaVersion: raw.schemaVersion || 1,
      includesLocalAudio: false,
      totalHistoryDays: incKeys.length,
      newDays: newDays,
      overlapDays: overlapDays,
      questionCount: qCount,
      libraryCount: cleanLib.length,
      newLibraryCount: newLibCount,
      overlapLibraryCount: overlapLibCount,
      bhaktiLibrary: cleanLib,
      todayDate: data.today.date,
      data: data
    };
  }

  function buildObsidianExport(kind, state, discipleState, SL) {
    var today = state.today;
    var dateStr = today ? today.date : new Date().toISOString().slice(0, 10);
    var fm = function (type, extra) {
      var L = ['---', 'type: ' + type, 'date: ' + dateStr, 'source: Sadhana Japa'];
      (extra || []).forEach(function (x) { L.push(x); });
      L.push('---', '');
      return L;
    };
    if (kind === 'guidance') {
      var L = fm('mentor-guidance', ['tags: [sadhana, mentorship]']);
      L.push('# Mentor Guidance Journal', '');
      var items = (state.anjana || []).map(normalizeQuestion).filter(Boolean);
      if (!items.length) L.push('_No mentor questions or guidance recorded yet._');
      items.forEach(function (q) {
        L.push('## ' + q.text);
        L.push('- Mentor: [[' + (q.mentor === 'anjana' ? 'Anjana' : q.mentor === 'raj' ? 'Raj' : 'Anjana & Raj') + ']]');
        L.push('- Status: ' + (QUESTION_LABELS[q.status] || q.status) + (q.added ? ' · Added ' + q.added : ''));
        if (q.scriptureRef) L.push('- Reference: [[' + q.scriptureRef + ']]');
        if (q.lessonRef) L.push('- Disciple Course: [[' + q.lessonRef + ']]');
        if (q.guidance) L.push('', '**Guidance received:**', q.guidance);
        if (q.application) L.push('', '**Personal application:**', q.application);
        L.push('');
      });
      return L.join('\n');
    }
    if (kind === 'weekly') {
      var w = SL.trends(state.history || {}, today, 7);
      var L2 = fm('weekly-sadhana', ['tags: [sadhana, weekly-review]']);
      L2.push('# Weekly Sadhana & Reflection (' + w[0].date + ' to ' + w[w.length - 1].date + ')', '');
      w.forEach(function (x) {
        L2.push('- [[' + x.date + ']] · ' + x.rounds + '/' + x.target + ' rounds' + (x.sick ? ' (rest)' : '') + (x.bm ? ' · [[BG ' + x.bm + ']]' : '') + (x.listenMin ? ' · Hearing ' + SL.fmtMinutes(x.listenMin) : ''));
      });
      var revs = (state.settings && state.settings.weeklyReviews) || [];
      if (revs.length) {
        var latest = revs[0];
        L2.push('', '## Weekly Reflection (' + latest.date + ')');
        Object.keys(latest.answers || {}).forEach(function (p) {
          if (latest.answers[p]) L2.push('- **' + p + '**: ' + latest.answers[p]);
        });
      }
      if (discipleState) {
        var ds = discipleSummary(discipleState, dateStr);
        if (ds.completedCount) L2.push('', '## [[ISKCON Disciple Course]]', '- Completed lessons: ' + ds.completedCount + '/' + ds.totalLessons);
      }
      return L2.join('\n') + '\n';
    }
    if (kind === 'scripture') {
      var L3 = fm('scripture-study', ['tags: [sadhana, bhakti-study]']);
      L3.push('# Scripture Study Log', '');
      var books = (state.settings && state.settings.scriptures) || defaultScriptures();
      books.forEach(function (b) {
        L3.push('## [[' + b.title + ']]');
        L3.push('- Current location: ' + (b.loc || 'Not recorded'));
        if (b.lastConfirmedDate) L3.push('- Last confirmed study: ' + b.lastConfirmedDate);
        if (b.notes) L3.push('- Personal insight: ' + b.notes);
        L3.push('');
      });
      return L3.join('\n');
    }
    // Default: daily history (current month) with YAML frontmatter
    var month = dateStr.slice(0, 7);
    var L4 = fm('sadhana-month', ['month: "' + month + '"', 'tags: [sadhana, japa]']);
    L4.push(SL.monthMarkdown(state.history || {}, today, month));
    return L4.join('\n');
  }

  // ---- Phase 4: Local Deterministic Intelligence Engine (ZERO AI, ZERO spiritual scoring, ZERO pace) ----
  function generateLocalInsights(history, today, settings, SL) {
    var out = [];
    if (!today || !today.date) return out;
    var dismissed = (settings && settings.dismissedInsights) || {};
    var window28 = SL.trends(history || {}, today, 28);
    var logged = window28.filter(function (x) { return x.hasRecord || x.rounds > 0 || x.sick; });
    var nonSick = logged.filter(function (x) { return !x.sick; });

    // Require sufficient evidence (>= 7 logged non-sick days) before surfacing pattern observations
    if (nonSick.length >= 7) {
      // 1. Disrupted weekday pattern (e.g. a weekday with >= 2 logged instances consistently below target)
      var byWd = {};
      nonSick.forEach(function (x) {
        var wd = weekdayOf(x.date);
        byWd[wd] = byWd[wd] || { n: 0, short: 0 };
        byWd[wd].n++;
        if (x.rounds < x.target) byWd[wd].short++;
      });
      var worstWd = null;
      Object.keys(byWd).forEach(function (wd) {
        var b = byWd[wd];
        if (b.n >= 2 && b.short / b.n >= 0.65) {
          if (!worstWd || b.short / b.n > worstWd.rate) worstWd = { wd: +wd, n: b.n, short: b.short, rate: b.short / b.n };
        }
      });
      if (worstWd && !dismissed['wd_' + worstWd.wd]) {
        out.push({
          id: 'wd_' + worstWd.wd,
          title: WDN[worstWd.wd] + 's often feel busier',
          body: 'In the last 28 days, ' + worstWd.short + ' of ' + worstWd.n + ' logged ' + WDN[worstWd.wd] + 's ended below your target. Consider protecting an earlier window or switching ' + WDN[worstWd.wd] + 's to Late AM / flexible windows.',
          explain: 'Based on ' + worstWd.n + ' logged non-sick ' + WDN[worstWd.wd] + 's over 28 days (unlogged days excluded).'
        });
      }

      // 2. Hearing / Scripture balance observation
      var gitaLogged = nonSick.filter(function (x) { return x.gita; }).length;
      var listenLogged = nonSick.filter(function (x) { return x.listenMin > 0; }).length;
      if (nonSick.length >= 10 && gitaLogged >= 4 && !dismissed['study_steady']) {
        out.push({
          id: 'study_steady',
          title: 'Steady scripture rhythm',
          body: 'You confirmed scripture study on ' + gitaLogged + ' of your last ' + nonSick.length + ' logged days' + (listenLogged ? ', alongside ' + listenLogged + ' hearing days.' : '.'),
          explain: 'Counted from confirmed study entries in the last 28 days.'
        });
      }
    }

    // 3. Gentle return after recent sick / rest day
    var y = SL.addDays(today.date, -1);
    var prev = (history || {})[y];
    if (prev && prev.sick && !today.sick && !dismissed['gentle_return_' + today.date]) {
      out.push({
        id: 'gentle_return_' + today.date,
        title: 'Gentle return after rest',
        body: 'Yesterday was marked as a rest day. No carryover was added today—ease back into your regular rhythm peacefully.',
        explain: 'Triggered because ' + niceDate(y) + ' was marked as a sick/rest day.'
      });
    }

    return out.slice(0, 2); // Keep infrequent and calm
  }

  // ---- Phase 4: Quiet Remembrance, Notification Tiers, Weekly Review & Aspirations ----
  var QUIET_REMEMBRANCE = [
    { id: 'r1', kind: 'reflection', text: 'Take a quiet breath and remember Krishna right here.' },
    { id: 'r2', kind: 'reflection', text: 'How can you offer what you are doing right now in service to Krishna?' },
    { id: 'r3', kind: 'reflection', text: 'Pause for a moment—what choice right now would be pleasing to Krishna?' },
    { id: 'r4', kind: 'reflection', text: 'Remember to meet your family and everyone around you with patience and compassion.' },
    { id: 'r5', kind: 'scripture', ref: 'BG 9.27', text: 'Whatever you do, whatever you eat, whatever you offer or give away—do that as an offering unto Me. (Bhagavad-gītā 9.27)' },
    { id: 'r6', kind: 'scripture', ref: 'BG 18.65', text: 'Always think of Me, become My devotee, worship Me and offer your homage unto Me. (Bhagavad-gītā 18.65)' },
    { id: 'r7', kind: 'scripture', ref: 'BG 8.7', text: 'Therefore, Arjuna, you should always think of Me in the form of Kṛṣṇa and at the same time carry out your prescribed duty. (Bhagavad-gītā 8.7)' }
  ];

  function defaultNotifPrefs() {
    return {
      important: true, // Mentor appointments, break-fast windows
      helpful: true,   // Planned devotional blocks, holy days
      optional: false, // Quiet remembrance prompts, weekly reflections
      quietStart: '21:30',
      quietEnd: '04:15'
    };
  }

  function toMinLocal(hhmm) {
    if (!hhmm) return null;
    var p = String(hhmm).split(':');
    return p.length === 2 ? (+p[0] * 60 + +p[1]) : null;
  }

  function isInQuietHours(nowMin, notifPrefs) {
    var np = Object.assign(defaultNotifPrefs(), notifPrefs || {});
    var qs = toMinLocal(np.quietStart), qe = toMinLocal(np.quietEnd);
    if (qs == null || qe == null) return false;
    if (qs > qe) return (nowMin >= qs || nowMin < qe);
    return (nowMin >= qs && nowMin < qe);
  }

  function isInProtectedWindow(nowMin, activePlan) {
    return (activePlan || []).some(function (b) {
      if (!b || !b.fixed) return false;
      var s = toMinLocal(b.start), e = toMinLocal(b.end);
      if (s == null) return false;
      var end = e != null ? e : s + 30;
      return nowMin >= s && nowMin < end;
    });
  }

  function pickRemembrancePrompt(todayKey, hour, notifPrefs, activePlan, isChanting, dismissedKey) {
    var np = Object.assign(defaultNotifPrefs(), notifPrefs || {});
    if (!np.optional || isChanting) return null;
    if (dismissedKey === todayKey) return null;
    var nowMin = hour * 60;
    if (isInQuietHours(nowMin, np) || isInProtectedWindow(nowMin, activePlan)) return null;
    var idx = Math.abs(Math.floor(parseDateUTC(todayKey) / 86400000) + Math.floor(hour / 6)) % QUIET_REMEMBRANCE.length;
    return QUIET_REMEMBRANCE[idx];
  }

  var WEEKLY_REVIEW_PROMPTS = [
    'When did you feel most connected to Krishna this week?',
    'What helped you remember Krishna during ordinary daily life?',
    'What guidance from Anjana, Raj, or scripture are you working to apply?',
    'How did your practice affect the way you treated your family and others?',
    'What is one gentle adjustment you want to try next week?'
  ];

  function defaultAspirations() {
    return [
      { id: 'asp_1', kind: 'commitment', text: 'Daily japa rounds (base commitment)' },
      { id: 'asp_2', kind: 'aspiration', text: 'Chant with greater attention and sincerity' },
      { id: 'asp_3', kind: 'aspiration', text: 'Practice patience and kindness with my family' },
      { id: 'asp_4', kind: 'aspiration', text: 'Remember Krishna before making decisions' },
      { id: 'asp_5', kind: 'opportunity', text: 'Attend weekly satsang and hear Śrīmad-Bhāgavatam' }
    ];
  }

  // ---- Phase 5: Quiet Application Health Diagnostics (surfaces ONLY actionable items) ----
  function runQuietDiagnostics(ctx) {
    var issues = [];
    if (!ctx) return issues;
    if (ctx.syncState === 'off' && ctx.signedIn) {
      issues.push({ level: 'info', title: 'Offline mode active', detail: 'Changes are safely stored in your active checkpoint and will sync automatically when you reconnect.' });
    }
    if (ctx.notifEnabled && ctx.notifPermission === 'denied') {
      issues.push({ level: 'warn', title: 'Browser notifications blocked', detail: 'Block reminders are switched on, but Chrome has blocked notifications for this site. Re-allow them in site settings or rely on Google Calendar.' });
    }
    if (ctx.calStatus && (ctx.calStatus.expired || ctx.calStatus.expiringSoon)) {
      issues.push({ level: 'warn', title: ctx.calStatus.expired ? 'Holy day calendar ended' : 'Holy day calendar expiring soon', detail: 'Your Lubbock, TX Vaishnava calendar covers through ' + (ctx.calStatus.validThrough || 'unknown') + '. Add next year’s dates in More › Holy days.' });
    }
    if (!ctx.signedIn && ctx.backupDue) {
      issues.push({ level: 'info', title: 'Cloud sync not connected', detail: 'Sign in with Google or export a JSON backup so your practice history is protected off this device.' });
    }
    if (ctx.swUpdatePending) {
      issues.push({ level: 'info', title: 'App update ready', detail: 'A newer version of Sadhana Japa is ready to load when you finish chanting.' });
    }
    return issues;
  }

  var SC = {
    QUESTION_STATES: QUESTION_STATES,
    QUESTION_LABELS: QUESTION_LABELS,
    DEFAULT_REPORT_PREFS: DEFAULT_REPORT_PREFS,
    QUIET_REMEMBRANCE: QUIET_REMEMBRANCE,
    WEEKLY_REVIEW_PROMPTS: WEEKLY_REVIEW_PROMPTS,
    defaultMentorProfiles: defaultMentorProfiles,
    ensureMentorProfile: ensureMentorProfile,
    mentorCheckInStatus: mentorCheckInStatus,
    normalizeQuestion: normalizeQuestion,
    serializeQuestionMeta: serializeQuestionMeta,
    filterQuestions: filterQuestions,
    upcomingRevisits: upcomingRevisits,
    buildMentorReport: buildMentorReport,
    defaultScriptures: defaultScriptures,
    scriptureUrl: scriptureUrl,
    recordScriptureOpened: recordScriptureOpened,
    confirmScriptureStudy: confirmScriptureStudy,
    discipleSummary: discipleSummary,
    searchReferenceLibrary: searchReferenceLibrary,
    buildVersionedBackup: buildVersionedBackup,
    parseAndPreviewBackup: parseAndPreviewBackup,
    buildObsidianExport: buildObsidianExport,
    generateLocalInsights: generateLocalInsights,
    defaultNotifPrefs: defaultNotifPrefs,
    isInQuietHours: isInQuietHours,
    isInProtectedWindow: isInProtectedWindow,
    pickRemembrancePrompt: pickRemembrancePrompt,
    defaultAspirations: defaultAspirations,
    runQuietDiagnostics: runQuietDiagnostics
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SC;
  else root.SC = SC;
})(typeof globalThis !== 'undefined' ? globalThis : this);
