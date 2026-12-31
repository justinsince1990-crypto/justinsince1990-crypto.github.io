/* Sadhana Japa — Bhakti Library Core Logic (Pure, Deterministic, Node-Testable)
   Zero external AI, zero paid services, zero spiritual scoring, untrusted-input safe. */
(function (root) {
  'use strict';

  var CATEGORIES = ['audio', 'video', 'pdf', 'image', 'link', 'scripture', 'guidance', 'note'];
  var CATEGORY_META = {
    audio: { label: 'Audio', icon: '🎧' },
    video: { label: 'Video', icon: '🎬' },
    pdf: { label: 'PDF / Doc', icon: '📄' },
    image: { label: 'Image', icon: '🖼️' },
    link: { label: 'Link', icon: '🔗' },
    scripture: { label: 'Scripture', icon: '📖' },
    guidance: { label: 'Guidance', icon: '🙏' },
    note: { label: 'Note', icon: '📝' }
  };

  var SOURCE_TYPES = ['whatsapp_anjana', 'whatsapp_raj', 'whatsapp_gita_group', 'drive', 'share_target', 'manual'];
  var SOURCE_LABELS = {
    whatsapp_anjana: 'Anjana (WhatsApp)',
    whatsapp_raj: 'Raj (WhatsApp)',
    whatsapp_gita_group: 'Bhagavad Gita Study',
    drive: 'Google Drive',
    share_target: 'Shared from WhatsApp',
    manual: 'Personal Note'
  };

  var STORAGE_STATUSES = [
    'archived_verified',
    'upload_pending',
    'archive_entry',
    'offline_local',
    'cloud_only',
    'import_incomplete'
  ];

  var STORAGE_META = {
    archived_verified: { label: 'Archived & verified', short: 'Verified in Drive ✓' },
    upload_pending: { label: 'Upload pending', short: 'Upload pending…' },
    archive_entry: { label: 'Archived (inside ZIP)', short: 'Inside ZIP archive' },
    offline_local: { label: 'Available offline', short: 'Offline on device' },
    cloud_only: { label: 'Cloud-only', short: 'Cloud-only (0 KB)' },
    import_incomplete: { label: 'Import incomplete', short: 'Media not linked yet' }
  };

  // ---- Input Sanitization (treat all imported chat/filenames/URLs as untrusted) ----
  function sanitizeText(s, maxLen) {
    var out = String(s == null ? '' : s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\r\n?/g, '\n')
      .trim();
    return maxLen ? out.slice(0, maxLen) : out;
  }

  function sanitizePath(p) {
    var raw = sanitizeText(p, 400).replace(/\\/g, '/');
    var parts = raw.split('/').filter(function (seg) {
      return seg && seg !== '.' && seg !== '..';
    });
    return parts.join('/');
  }

  function basenameOf(p) {
    var clean = sanitizePath(p);
    var idx = clean.lastIndexOf('/');
    return idx >= 0 ? clean.slice(idx + 1) : clean;
  }

  function safeHref(url) {
    var s = sanitizeText(url, 1000);
    if (!s) return '';
    if (/^https?:\/\/[^\s<>"]+$/i.test(s)) return s;
    return '';
  }

  // ---- Deterministic 128-bit FNV-1a Dual Hash (pure sync JS, collision-resistant for dedupe) ----
  function fnvHashHex(str, seed) {
    var h = seed >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function stableHash(parts) {
    var joined = (parts || []).map(function (x) {
      return String(x == null ? '' : x).toLowerCase().replace(/\s+/g, ' ').trim();
    }).join('\u001f');
    var a = fnvHashHex(joined, 0x811c9dc5);
    var b = fnvHashHex(joined.split('').reverse().join('') + '|' + joined.length, 0x9e3779b1);
    var c = fnvHashHex('sj|' + joined, 0x01000193);
    return a + b + c;
  }

  // Separate identities for chat messages vs attachment files vs standalone resources
  function fingerprintMessage(opts) {
    var o = opts || {};
    return 'msg_' + stableHash([
      o.sourceType || 'manual',
      o.sender || '',
      o.originDate || '',
      o.originTimestamp ? Math.floor(o.originTimestamp / 60000) : 0,
      sanitizeText(o.text || o.excerpt || '', 400)
    ]);
  }

  function fingerprintAttachment(opts) {
    var o = opts || {};
    return 'att_' + stableHash([
      o.archiveFileId || o.sourceType || 'drive',
      sanitizePath(o.entryPath || o.attachmentName || ''),
      Number(o.sizeBytes) || 0,
      o.contentHash || ''
    ]);
  }

  function fingerprintResource(opts) {
    var o = opts || {};
    if (o.driveFileId) {
      return 'drv_' + String(o.driveFileId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    }
    return 'res_' + stableHash([
      o.sourceType || 'manual',
      safeHref(o.url || ''),
      sanitizeText(o.title || '', 160),
      sanitizeText(o.excerpt || '', 240)
    ]);
  }

  // ---- Deterministic Auto-Categorization & Scripture Extraction ----
  function extractUrls(text) {
    var s = String(text || '');
    var matches = s.match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
    var seen = {}, out = [];
    matches.forEach(function (m) {
      var clean = m.replace(/[.,;:!?]+$/, '');
      var ok = safeHref(clean);
      if (ok && !seen[ok]) { seen[ok] = true; out.push(ok); }
    });
    return out;
  }

  function extractScriptureRefs(text) {
    var s = String(text || '');
    var seen = {}, out = [];
    function add(ref) {
      var k = ref.toUpperCase();
      if (!seen[k]) { seen[k] = true; out.push(ref); }
    }
    var m;
    // Bhagavad-gita: BG 2.47, Gita 9.27, Bhagavad-gita 18.66
    var bgRe = /\b(?:bg|b\.g\.|bhagavad[- ]?g[iī]t[aā]|g[iī]t[aā])\s*(\d{1,2})\s*[.:]\s*(\d{1,3}(?:[-–]\d{1,3})?)/gi;
    while ((m = bgRe.exec(s)) !== null) {
      var ch = parseInt(m[1], 10);
      if (ch >= 1 && ch <= 18) add('BG ' + ch + '.' + m[2].replace('–', '-'));
    }
    // Srimad-Bhagavatam: SB 1.2.6, Bhagavatam 3.25.25
    var sbRe = /\b(?:sb|s\.b\.|[sś]r[iī]mad[- ]?bh[aā]gavatam|bh[aā]gavatam)\s*(\d{1,2})\s*[.:]\s*(\d{1,3})\s*[.:]\s*(\d{1,3})/gi;
    while ((m = sbRe.exec(s)) !== null) {
      var canto = parseInt(m[1], 10);
      if (canto >= 1 && canto <= 12) add('SB ' + canto + '.' + m[2] + '.' + m[3]);
    }
    // Caitanya-caritamrta: CC Adi 1.1, CC Madhya 20.108, CC Antya 20.12
    var ccRe = /\b(?:cc|c\.c\.|caitanya[- ]?carit[aā]m[rṛ]ta)\s*(adi|[aā]di|madhya|antya)\s*(\d{1,2})\s*[.:]\s*(\d{1,3})/gi;
    while ((m = ccRe.exec(s)) !== null) {
      var lila = m[1].toLowerCase().indexOf('mad') === 0 ? 'Madhya' : m[1].toLowerCase().indexOf('ant') === 0 ? 'Antya' : 'Adi';
      add('CC ' + lila + ' ' + m[2] + '.' + m[3]);
    }
    // Nectar of Instruction: NOI 1, Upadesamrta 4
    var noiRe = /\b(?:noi|nectar of instruction|upade[sś][aā]m[rṛ]ta)\s*(?:text\s*)?(\d{1,2})\b/gi;
    while ((m = noiRe.exec(s)) !== null) {
      var t = parseInt(m[1], 10);
      if (t >= 1 && t <= 11) add('NOI ' + t);
    }
    // Nectar of Devotion: NOD Ch 2 / NOD 2
    var nodRe = /\b(?:nod|nectar of devotion)(?:\s*(?:ch(?:apter)?\.?\s*)?(\d{1,2}))?\b/gi;
    while ((m = nodRe.exec(s)) !== null) {
      if (m[0].length > 3 || m[1]) add(m[1] ? 'NOD Ch ' + m[1] : 'NOD');
    }
    // Sri Isopanisad: ISO 1 / Isopanisad Mantra 1
    var isoRe = /\b(?:iso|[iī][sś]opani[sṣ]ad)\s*(?:mantra\s*)?(\d{1,2})\b/gi;
    while ((m = isoRe.exec(s)) !== null) {
      var im = parseInt(m[1], 10);
      if (im >= 1 && im <= 18) add('ISO ' + im);
    }
    return out.slice(0, 20);
  }

  function vedabaseLinkForRef(ref) {
    var s = String(ref || '').trim();
    var m;
    if ((m = /^BG\s+(\d{1,2})\.(\d{1,3})/i.exec(s))) {
      return 'https://vedabase.io/en/library/bg/' + m[1] + '/' + m[2] + '/';
    }
    if ((m = /^SB\s+(\d{1,2})\.(\d{1,3})\.(\d{1,3})/i.exec(s))) {
      return 'https://vedabase.io/en/library/sb/' + m[1] + '/' + m[2] + '/' + m[3] + '/';
    }
    if ((m = /^CC\s+(Adi|Madhya|Antya)\s+(\d{1,2})\.(\d{1,3})/i.exec(s))) {
      return 'https://vedabase.io/en/library/cc/' + m[1].toLowerCase() + '/' + m[2] + '/' + m[3] + '/';
    }
    if ((m = /^NOI\s+(\d{1,2})/i.exec(s))) {
      return 'https://vedabase.io/en/library/noi/' + m[1] + '/';
    }
    if ((m = /^ISO\s+(\d{1,2})/i.exec(s))) {
      return 'https://vedabase.io/en/library/iso/' + m[1] + '/';
    }
    if (/^NOD/i.test(s)) {
      return 'https://vedabase.io/en/library/nod/';
    }
    return '';
  }

  function inferCategoryFromName(name, mimeType) {
    var n = String(name || '').toLowerCase();
    var m = String(mimeType || '').toLowerCase();
    if (m.indexOf('audio/') === 0 || /\.(mp3|m4a|aac|ogg|opus|wav|flac|amr)$/i.test(n) || /^(aud|ptt)-/i.test(basenameOf(n))) return 'audio';
    if (m.indexOf('video/') === 0 || /\.(mp4|mov|webm|mkv|3gp|m4v)$/i.test(n) || /^vid-/i.test(basenameOf(n))) return 'video';
    if (m === 'application/pdf' || /\.pdf$/i.test(n) || /\.(epub|docx?|rtf)$/i.test(n)) return 'pdf';
    if (m.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif|heic)$/i.test(n) || /^img-/i.test(basenameOf(n))) return 'image';
    return '';
  }

  function inferMimeFromName(name) {
    var n = String(name || '').toLowerCase();
    if (/\.mp3$/.test(n)) return 'audio/mpeg';
    if (/\.m4a$/.test(n)) return 'audio/mp4';
    if (/\.opus$/.test(n)) return 'audio/ogg';
    if (/\.ogg$/.test(n)) return 'audio/ogg';
    if (/\.wav$/.test(n)) return 'audio/wav';
    if (/\.mp4$/.test(n)) return 'video/mp4';
    if (/\.webm$/.test(n)) return 'video/webm';
    if (/\.pdf$/.test(n)) return 'application/pdf';
    if (/\.png$/.test(n)) return 'image/png';
    if (/\.webp$/.test(n)) return 'image/webp';
    if (/\.jpe?g$/.test(n)) return 'image/jpeg';
    if (/\.txt$/.test(n)) return 'text/plain';
    return 'application/octet-stream';
  }

  function isMentorSender(sender, sourceType, opts) {
    var s = String(sender || '').toLowerCase();
    var mentors = (opts && Array.isArray(opts.mentorNames) && opts.mentorNames.length)
      ? opts.mentorNames
      : ['anjana', 'raj'];
    return mentors.some(function (m) {
      var k = String(m || '').trim().toLowerCase();
      return k && s.indexOf(k) >= 0;
    });
  }

  function isSelfSender(sender, opts) {
    var s = String(sender || '').trim().toLowerCase();
    if (!s) return false;
    var selves = ['justin', 'you', 'me'];
    if (opts && Array.isArray(opts.selfNames)) {
      opts.selfNames.forEach(function (n) {
        var k = String(n || '').trim().toLowerCase();
        if (k && selves.indexOf(k) < 0) selves.push(k);
      });
    }
    return selves.some(function (k) {
      return s === k || s.indexOf(k + ' ') === 0 || (k.length >= 4 && s.indexOf(k) >= 0);
    });
  }

  function detectSpeakerRole(sender, opts) {
    if (isSelfSender(sender, opts)) return 'self';
    if (isMentorSender(sender, opts && opts.sourceType, opts)) return 'mentor';
    return 'devotee';
  }

  // ---- WhatsApp System Notifications, Social/Logistics Noise & Devotional Signal Heuristics ----
  var SYSTEM_PATTERNS = [
    /^messages and calls are end-to-end encrypted/i,
    /messages (?:and calls )?(?:to this (?:chat|group) )?are (?:now )?(?:secured with )?end-to-end encrypted/i,
    /turned (?:on|off) disappearing messages/i,
    /disappearing messages (?:were|are) turned (?:on|off)/i,
    /new messages will disappear from this chat/i,
    /all new messages will disappear from this chat/i,
    /(?:updated|changed) the (?:message|disappearing message) timer/i,
    /default message timer/i,
    /^this message was deleted/i,
    /^you deleted this message/i,
    /^null$/i,
    /^waiting for this message/i,
    /changed the subject (?:from|to)/i,
    /changed the group (?:name|description|icon|settings)/i,
    /changed this group['’]s (?:icon|description|settings)/i,
    /created (?:this )?group/i,
    /\b(?:added|removed)\b.+\b(?:to|from)\b/i,
    /(?:you were added|you joined|joined using this group['’]s invite link|joined from the community|left$)/i,
    /\bpinned a message\b/i,
    /(?:is now an admin|you['’]re now an admin|no longer an admin)/i,
    /^missed (?:voice|video|group) call/i,
    /^(?:voice|video) call(?:\s*[·•-].*)?$/i,
    /security code with .* changed/i,
    /this chat is with a business account/i,
    /live location shared/i,
    /^poll:/i
  ];

  var GREETING_PREFIX_RE = /^(?:(?:hare\s+k[rṛ][iṣs][h]?[nṇ]a|haribol|hari\s+bol|pamho|please accept my humble obeisances|dandavat\s+pranams?|all glories to [sś]r[iī]la prabhup[aā]da|jaya\s+[sś]r[iī]la prabhup[aā]da|radhe\s+radhe|jai\s+radhe|hi|hey|hello|good\s+(?:morning|afternoon|evening|night)|namaste|dear)\b[\s,!.:;🙏😊❤️🌸✨-]*|(?:prabhu(?:ji)?|mataji|everyone|all|justin|anjana|raj)\b[\s,!.:;🙏😊❤️🌸✨-]*)+/i;

  var CHATTER_PATTERNS = [
    /^(?:ok|okay|k|kk|yes|yeah|yep|yup|no|nope|sure|thanks|thank you|thank you so much|thanks a lot|thx|ty|np|no problem|you['’]re welcome|welcome|great|nice|good|awesome|wonderful|alright|all right|got it|sounds good|sounds great|will do|see you|see you soon|see you there|on my way|omw|lol|haha|hehe|agreed|makes sense|totally|absolutely|perfect|cool)[.!?🙏😊👍❤️🌸✨\s]*$/i,
    /^(?:hare krishna|haribol|hari bol|jaya|jai|prabhu|mataji|pamho|dandavat pranams?|all glories to srila prabhupada|jaya srila prabhupada)[.!?🙏😊👍❤️🌸✨\s]*$/i,
    /^(?:hope you(?: and your family)? are doing well|how are you(?: doing)?|happy birthday|happy anniversary|safe travels|have a (?:great|good|wonderful|blessed) (?:day|week|weekend|evening|night)|good (?:morning|afternoon|evening|night)|nice (?:seeing|talking to) you|take care|get well soon|feel better soon)[.!?🙏😊👍❤️🌸✨\s]*$/i,
    /^[\p{Emoji}\s.,!?-]+$/u
  ];

  var LOGISTICS_PATTERNS = [
    /\b(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|maps\.app\.goo\.gl|maps\.google\.com|goo\.gl\/maps|calendly\.com)\b/i,
    /\b(?:meeting id|passcode|zoom link|join (?:the |our )?(?:zoom|call|meeting)|dial in)\b/i,
    /\b(?:missed your call|call you back|give you a call|can we call|free to talk|running (?:\d+\s*min\w*\s*)?late|on my way|omw|stuck in traffic|be there in \d+)\b/i,
    /\b(?:are we still (?:on|meeting)|what time (?:are we|do we|does it|works)|can we reschedule|let me know what time|see you (?:at|on|tomorrow|tonight|sunday|saturday|monday|tuesday|wednesday|thursday|friday))\b/i,
    /\b(?:parking|address is|gate code|front door|potluck|what should i bring|rsvp|text me when you)\b/i
  ];

  var LOGISTICS_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|maps\.google\.com|maps\.app\.goo\.gl|goo\.gl\/maps|calendar\.google\.com|calendly\.com|venmo\.com|paypal\.me)\b/i;
  var SCRIPTURE_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:vedabase\.io|vanisource\.org|prabhupadavani\.org|prabhupadabooks\.com|gitabase\.com)\b/i;

  // Substantive devotional concepts (deliberately excludes bare greeting words like "hare krishna", "prabhu", "mataji", "haribol")
  var DEVOTIONAL_TERMS = [
    /\b(?:k[rṛ][iṣs][h]?[nṇ]a|krsna|radha|r[aā]dh[aā]|radharani|caitanya|chaitanya|nityananda|gauranga|govinda|madhava|narayana|vishnu|nrsimha|narasimha|balarama|jagannatha)\b/i,
    /\b(?:prabhup[aā]da|bhaktivedanta|acharya|[aā]c[aā]rya|goswami|gosvami|guru|gurudeva|parampar[aā]|d[iī]k[sṣ][aā]|[sś]ik[sṣ][aā]|disciple|initiation)\b/i,
    /\b(?:japa|rounds|beads|mala|m[aā]l[aā]|chant(?:ing)?|holy name|mah[aā]mantra|panca-tattva|pañca-tattva|harin[aā]ma|k[iī]rtan(?:a)?)\b/i,
    /\b(?:s[aā]dhana|bhakti|devotional service|sev[aā]|satsang(?:a)?|association of devotees|vai[sṣ][nṇ]ava|vaishnava)\b/i,
    /\b(?:bhagavad[- ]?g[iī]t[aā]|bh[aā]gavatam|carit[aā]m[rṛ]ta|nectar of (?:devotion|instruction)|upade[sś][aā]m[rṛ]ta|[iī][sś]opani[sṣ]ad|purport|[sś]loka|verse|scripture|[sś][aā]stra|vedic)\b/i,
    /\b(?:ek[aā]da[sś][iī]|tulas[iī]|pras[aā]dam|pras[aā]da|mangala[- ]?[aā]rati|[aā]rati|altar|deity|deities|temple|darsana|darshan|sankalpa)\b/i,
    /\b(?:surrender|humility|humble|tolerance|detachment|m[aā]y[aā]|material nature|three modes|sattva|karma|dharma|atma|[aā]tm[aā]|soul|supersoul|param[aā]tm[aā]|offense|apar[aā]dha|regulative principles|mercy|lotus feet|consciousness)\b/i
  ];

  var ADVICE_SIGNALS = [
    /\b(?:try to|try not to|remember to|focus on|don['’]t worry|do not worry|don['’]t feel guilty|don['’]t rush|be gentle|be patient|take it step by step|start with|start small)\b/i,
    /\b(?:it helps to|what helps is|make sure to|make it a habit|avoid|practice|meditate on|reflect on|contemplate|take shelter|offer it to|pray to|depend on)\b/i,
    /\b(?:the key is|the point is|the essence is|the goal is|most important(?:ly)?|keep in mind|my advice|i recommend|i suggest|would recommend|would suggest|encourag(?:e|ing) you)\b/i,
    /\b(?:prabhup[aā]da (?:says|explains|writes|teaches|emphasizes)|(?:g[iī]t[aā]|krishna|krsna|scripture|[sś][aā]stra) (?:says|explains|teaches|reminds)|this verse (?:explains|teaches|shows|means)|we learn (?:from|that))\b/i,
    /\b(?:when you chant|during japa|before chanting|for your (?:japa|sadhana|rounds|practice|study)|in krishna consciousness|in devotional service|chant attentively|hear carefully|read daily)\b/i
  ];

  var QUESTION_START_RE = /^(?:how (?:do|should|can|would) (?:i|we)|should (?:i|we)|can (?:you|i|we)|could you|would you|what (?:does|is|are|should)|why (?:does|do|is)|is it (?:okay|ok|better|important)|quick question|my question|i have a question|i was wondering|wondering if|struggling with|having trouble with)\b/i;

  function cleanMessageBody(raw) {
    var s = sanitizeText(raw, 2500);
    // Strip WhatsApp edited suffix cleanly without dropping message
    s = s.replace(/\s*<This message was edited>\s*$/i, '').trim();
    return s;
  }

  function stripLeadingGreeting(text) {
    var s = String(text || '').trim();
    // Strip up to 2 leading greeting clauses so we judge the real substance
    for (var i = 0; i < 2; i++) {
      var next = s.replace(GREETING_PREFIX_RE, '').trim();
      if (next === s) break;
      s = next;
    }
    return s;
  }

  function isSystemMessage(text) {
    var t = sanitizeText(String(text || '').replace(/[\uFEFF\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, ''), 400);
    if (!t) return true;
    return SYSTEM_PATTERNS.some(function (re) { return re.test(t); });
  }

  function countMatches(text, patterns) {
    var n = 0;
    for (var i = 0; i < patterns.length; i++) {
      if (patterns[i].test(text)) n++;
    }
    return n;
  }

  function isLowValueChatter(text, hasAttachment, urls, refs) {
    if (hasAttachment || (refs && refs.length)) return false;
    var resUrls = (urls || []).filter(function (u) { return !LOGISTICS_URL_RE.test(u); });
    if (resUrls.length > 0) return false;
    var full = cleanMessageBody(text);
    if (!full) return true;
    var core = stripLeadingGreeting(full);
    if (!core || core.length < 18) return true;
    if (CHATTER_PATTERNS.some(function (re) { return re.test(full) || re.test(core); })) return true;
    var devHits = countMatches(core, DEVOTIONAL_TERMS);
    var advHits = countMatches(core, ADVICE_SIGNALS);
    if (devHits === 0 && advHits === 0 && LOGISTICS_PATTERNS.some(function (re) { return re.test(full); })) return true;
    return false;
  }

  // Deterministic local classifier: never assigns guidance solely from sender!
  function classifyMessage(opts) {
    var o = opts || {};
    var full = cleanMessageBody(o.excerpt || o.text || '');
    var core = stripLeadingGreeting(full);
    var urls = Array.isArray(o.urls) ? o.urls : extractUrls(full);
    var resourceUrls = urls.filter(function (u) { return !LOGISTICS_URL_RE.test(u); });
    var logisticsUrls = urls.filter(function (u) { return LOGISTICS_URL_RE.test(u); });
    var refs = Array.isArray(o.scriptureRefs) ? o.scriptureRefs : extractScriptureRefs((o.title || '') + ' ' + full);
    var role = o.speakerRole || detectSpeakerRole(o.sender, o);
    var repliedToQuestion = !!o.repliedToQuestion;

    // 1. Media filename / MIME always takes precedence
    var fromMedia = inferCategoryFromName(o.filename || o.title || '', o.mimeType || '');
    if (fromMedia) {
      return {
        category: fromMedia,
        confidence: 'high',
        autoSelect: true,
        lowValue: false,
        kind: 'attachment',
        speakerRole: role,
        reason: 'Media attachment'
      };
    }

    // 2. System notification guard
    if (isSystemMessage(full)) {
      return {
        category: 'note',
        confidence: 'low',
        autoSelect: false,
        lowValue: true,
        kind: 'system',
        speakerRole: role,
        reason: 'WhatsApp system notice'
      };
    }

    var devHits = countMatches(core, DEVOTIONAL_TERMS);
    var advHits = countMatches(core, ADVICE_SIGNALS);
    var isLogi = (logisticsUrls.length > 0 && resourceUrls.length === 0) || LOGISTICS_PATTERNS.some(function (re) { return re.test(full); });
    var endsQ = /\?\s*$/.test(core);
    var startsQ = QUESTION_START_RE.test(core);
    var isQuestion = (startsQ || endsQ) && !(advHits >= 2 && core.length >= 130);
    var hasScriptureUrl = resourceUrls.some(function (u) { return SCRIPTURE_URL_RE.test(u); });

    // 3. Explicit Scripture references or Vedabase links
    if (refs.length > 0 || hasScriptureUrl) {
      if (role === 'self' && isQuestion && core.length < 140 && !hasScriptureUrl) {
        return {
          category: 'scripture',
          confidence: 'review',
          autoSelect: false,
          lowValue: false,
          kind: 'self_question',
          speakerRole: role,
          reason: 'Your scripture question (' + refs[0] + ') · optional review'
        };
      }
      return {
        category: 'scripture',
        confidence: 'high',
        autoSelect: true,
        lowValue: false,
        kind: 'scripture',
        speakerRole: role,
        reason: refs.length ? ('Scripture: ' + refs.slice(0, 2).join(', ')) : 'Scripture link'
      };
    }

    // 4. Shared devotional / study resource links (non-logistics)
    if (resourceUrls.length > 0) {
      var u0 = resourceUrls[0];
      var linkCat = 'link';
      if (/(youtube\.com\/watch|youtu\.be\/|youtube\.com\/shorts|vimeo\.com\/)/i.test(u0)) linkCat = 'video';
      else if (/(soundcloud\.com|spotify\.com|iskcondesiretree\.com\/.*audio|audio\.iskcondesiretree)/i.test(u0)) linkCat = 'audio';
      return {
        category: linkCat,
        confidence: 'high',
        autoSelect: true,
        lowValue: false,
        kind: 'link',
        speakerRole: role,
        reason: linkCat === 'video' ? 'Shared video link' : linkCat === 'audio' ? 'Shared audio link' : 'Shared resource link'
      };
    }

    // 5. Pure greetings, acknowledgments, emoji-only, or pure logistics
    var isChatter = !core || core.length < 18 || CHATTER_PATTERNS.some(function (re) { return re.test(full) || re.test(core); });
    if (isChatter || (isLogi && devHits < 2 && advHits === 0)) {
      return {
        category: 'note',
        confidence: 'low',
        autoSelect: false,
        lowValue: true,
        kind: 'chatter',
        speakerRole: role,
        reason: isLogi ? 'Scheduling / logistics' : 'Greeting or short acknowledgment'
      };
    }

    // 6. User's own questions & reflections — NEVER misclassified as mentor guidance!
    if (role === 'self') {
      if (isQuestion && (devHits >= 1 || advHits >= 1 || core.length >= 45)) {
        return {
          category: 'note',
          confidence: 'review',
          autoSelect: false,
          lowValue: false,
          kind: 'self_question',
          speakerRole: role,
          reason: 'Your question · optional review'
        };
      }
      if (devHits >= 2 || (devHits >= 1 && core.length >= 65)) {
        return {
          category: 'note',
          confidence: 'review',
          autoSelect: false,
          lowValue: false,
          kind: 'self_reflection',
          speakerRole: role,
          reason: 'Your reflection · optional review'
        };
      }
      return {
        category: 'note',
        confidence: 'low',
        autoSelect: false,
        lowValue: true,
        kind: 'chatter',
        speakerRole: role,
        reason: 'Ordinary message'
      };
    }

    // 7. Mentor / Devotee messages: NEVER classify as guidance solely because sender is a mentor!
    if (isQuestion && devHits < 2 && advHits === 0) {
      return {
        category: 'note',
        confidence: 'low',
        autoSelect: false,
        lowValue: true,
        kind: 'chatter',
        speakerRole: role,
        reason: 'Casual question / check-in'
      };
    }

    // High-confidence devotional teaching or practical spiritual advice
    var highGuidance =
      (devHits >= 2 && (advHits >= 1 || core.length >= 100 || repliedToQuestion)) ||
      (devHits >= 1 && advHits >= 1 && core.length >= 55) ||
      (devHits >= 1 && core.length >= 180 && !isLogi) ||
      (advHits >= 2 && repliedToQuestion && core.length >= 60 && !isLogi);

    if (highGuidance) {
      return {
        category: 'guidance',
        confidence: 'high',
        autoSelect: true,
        lowValue: false,
        kind: 'guidance_high',
        speakerRole: role,
        reason: repliedToQuestion ? 'Spiritual guidance (reply to question)' : 'Devotional teaching / practical advice'
      };
    }

    // Potential guidance requiring user review (left UNSELECTED by default)
    var potentialGuidance =
      (devHits >= 1 && core.length >= 30 && !isLogi) ||
      (advHits >= 1 && core.length >= 45 && !isLogi) ||
      (repliedToQuestion && core.length >= 35 && !isLogi && (devHits >= 1 || advHits >= 1 || role === 'mentor'));

    if (potentialGuidance) {
      return {
        category: 'guidance',
        confidence: 'review',
        autoSelect: false,
        lowValue: false,
        kind: 'guidance_review',
        speakerRole: role,
        reason: 'Potential guidance · review'
      };
    }

    // Ordinary social conversation (even if sent by Anjana or Raj!)
    return {
      category: 'note',
      confidence: 'low',
      autoSelect: false,
      lowValue: true,
      kind: 'chatter',
      speakerRole: role,
      reason: 'Ordinary conversation'
    };
  }

  function categorizeItem(opts) {
    return classifyMessage(opts).category;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function parseChatTimestamp(datePart, timePart, ampm) {
    var dp = datePart.replace(/-/g, '/').split('/');
    if (dp.length !== 3) return { originDate: '', originTimestamp: 0 };
    var a = parseInt(dp[0], 10), b = parseInt(dp[1], 10), c = parseInt(dp[2], 10);
    var year, month, day;
    if (a > 1900) {
      year = a; month = b; day = c;
    } else {
      year = c < 100 ? (2000 + c) : c;
      if (a > 12) { day = a; month = b; }
      else { month = a; day = b; } // US default (Lubbock, TX)
    }
    if (month < 1 || month > 12 || day < 1 || day > 31) return { originDate: '', originTimestamp: 0 };
    var originDate = year + '-' + pad2(month) + '-' + pad2(day);
    var tp = timePart.split(':');
    var h = parseInt(tp[0], 10) || 0, m = parseInt(tp[1], 10) || 0, sec = parseInt(tp[2], 10) || 0;
    var ap = String(ampm || '').trim().toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    var ts = Date.UTC(year, month - 1, day, h, m, sec);
    return { originDate: originDate, originTimestamp: isNaN(ts) ? 0 : ts };
  }

  function detectAttachmentInText(body) {
    var clean = cleanMessageBody(body);
    if (/^<media omitted>$/i.test(clean) || /^image omitted$/i.test(clean) || /^audio omitted$/i.test(clean) || /^video omitted$/i.test(clean) || /^document omitted$/i.test(clean) || /^sticker omitted$/i.test(clean) || /^gif omitted$/i.test(clean)) {
      return { omitted: true, filename: '', caption: '' };
    }
    // Android: "IMG-20260412-WA0001.jpg (file attached)" (optionally followed by newline + caption)
    var m1 = /^([^\n<>:"|?*]+\.[a-z0-9]{2,6})\s*\(file attached\)\s*(?:\n([\s\S]*))?$/i.exec(clean);
    if (m1) {
      return { omitted: false, filename: basenameOf(m1[1]), caption: sanitizeText(m1[2] || '', 1500) };
    }
    // iOS: "<attached: 00000012-AUDIO-2026-04-12.opus>"
    var m2 = /^<attached:\s*([^>\n]+)>\s*(?:\n([\s\S]*))?$/i.exec(clean);
    if (m2) {
      return { omitted: false, filename: basenameOf(m2[1]), caption: sanitizeText(m2[2] || '', 1500) };
    }
    return null;
  }

  function isGenericMediaFilename(name) {
    var b = basenameOf(name || '');
    return /^(?:img|vid|aud|ptt|doc|stk|wa|pxl|dji|mov)[-_]?\d/i.test(b) ||
      /^\d{5,}[-_](?:audio|video|photo|image|document|ptt)/i.test(b) ||
      /^[0-9a-f]{16,}\.[a-z0-9]{2,5}$/i.test(b);
  }

  function cleanTitleSnippet(text, maxLen) {
    var s = stripLeadingGreeting(cleanMessageBody(text)).split('\n')[0].trim();
    if (!s) s = cleanMessageBody(text).split('\n')[0].trim();
    // Avoid using a raw URL alone as title
    if (/^https?:\/\/\S+$/i.test(s)) return '';
    var cap = maxLen || 88;
    return s.length > cap ? (s.slice(0, cap - 1) + '…') : s;
  }

  function buildAttachmentTitle(filename, caption, accompanyingText, cat, sender) {
    var capClean = caption ? cleanTitleSnippet(caption, 84) : '';
    if (capClean && capClean.length >= 6 && !CHATTER_PATTERNS.some(function (re) { return re.test(capClean); })) {
      return capClean;
    }
    var accClean = accompanyingText ? cleanTitleSnippet(accompanyingText, 84) : '';
    if (accClean && accClean.length >= 8 && !CHATTER_PATTERNS.some(function (re) { return re.test(accClean); })) {
      return accClean;
    }
    var base = basenameOf(filename || '');
    if (base && !isGenericMediaFilename(base)) {
      return base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    }
    var catLabel = (CATEGORY_META[cat] && CATEGORY_META[cat].label) || 'Media';
    return (sender ? (catLabel + ' from ' + sender + ' · ') : '') + (base || catLabel);
  }

  function parseWhatsAppChat(text, opts) {
    var o = opts || {};
    var sourceType = SOURCE_TYPES.indexOf(o.sourceType) >= 0 ? o.sourceType : 'whatsapp_gita_group';
    var sourceLabel = sanitizeText(o.sourceLabel || SOURCE_LABELS[sourceType] || 'WhatsApp', 120);
    var archiveFileId = o.archiveFileId || '';
    var archiveFileName = o.archiveFileName || '';

    // Build case-insensitive basename lookup for ZIP archive entries
    var entryByBase = {};
    var matchedEntryPaths = {};
    (o.archiveEntries || []).forEach(function (ent) {
      if (!ent || !ent.path || ent.isDirectory) return;
      var base = basenameOf(ent.path).toLowerCase();
      if (base && !entryByBase[base]) entryByBase[base] = ent;
    });

    // Normalize line endings and strip BOM / directional marks
    var lines = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    // Match timestamp header FIRST so colon-containing system notices never masquerade as "Sender: body"
    var androidHdrRe = /^[\u200E\u200F]*(\d{1,4}[\/-]\d{1,2}[\/-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*[\u202F\s]*(AM|PM|am|pm)?\s*[-–]\s*(.*)$/;
    var iosHdrRe = /^[\u200E\u200F]*\[(\d{1,4}[\/-]\d{1,2}[\/-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*[\u202F\s]*(AM|PM|am|pm)?\]\s*(.*)$/;
    var senderSplitRe = /^([^:\n]{1,70}?):\s([\s\S]*)$/;

    var rawMsgs = [];
    var cur = null;
    var sysLineCount = 0;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var hm = androidHdrRe.exec(line) || iosHdrRe.exec(line);
      if (hm) {
        if (cur) { rawMsgs.push(cur); cur = null; }
        var rest = String(hm[4] || '').replace(/^[\u200E\u200F]+/, '');
        if (isSystemMessage(rest)) {
          sysLineCount++;
          continue;
        }
        var sm = senderSplitRe.exec(rest);
        if (!sm) {
          sysLineCount++;
          continue;
        }
        cur = {
          datePart: hm[1],
          timePart: hm[2],
          ampm: hm[3] || '',
          sender: sanitizeText(sm[1], 80),
          body: sm[2]
        };
      } else if (cur) {
        cur.body += '\n' + line;
      }
    }
    if (cur) rawMsgs.push(cur);

    // Pre-pass: parse timestamps, clean bodies, detect attachments & roles for context lookback / attachment caption linking
    var enriched = [];
    for (var j = 0; j < rawMsgs.length; j++) {
      var rm = rawMsgs[j];
      var body = cleanMessageBody(rm.body);
      if (isSystemMessage(body)) { sysLineCount++; continue; }
      var tsInfo = parseChatTimestamp(rm.datePart, rm.timePart, rm.ampm);
      var att = detectAttachmentInText(body);
      var urls = extractUrls(body);
      var refs = extractScriptureRefs(body);
      var role = detectSpeakerRole(rm.sender, o);
      enriched.push({
        sender: rm.sender,
        speakerRole: role,
        body: body,
        originDate: tsInfo.originDate,
        originTimestamp: tsInfo.originTimestamp,
        att: att,
        urls: urls,
        refs: refs,
        isQuestion: !att && (QUESTION_START_RE.test(stripLeadingGreeting(body)) || /\?\s*$/.test(stripLeadingGreeting(body)))
      });
    }

    var items = [];
    var stats = {
      totalMessages: enriched.length,
      skippedSystem: sysLineCount,
      lowValueChatter: 0,
      attachmentItems: 0,
      messageItems: 0,
      omittedMedia: 0,
      highConfidence: 0,
      reviewGuidance: 0,
      selfItems: 0
    };

    var ADJACENT_MS = 5 * 60 * 1000; // 5 minutes for accompanying attachment caption/message
    var CONTEXT_MS = 24 * 60 * 60 * 1000; // 24 hours for conversational Q&A context

    function findAccompanyingText(idx) {
      var me = enriched[idx];
      var best = '';
      var candidates = [idx + 1, idx - 1];
      for (var c = 0; c < candidates.length; c++) {
        var nb = enriched[candidates[c]];
        if (!nb || nb.att || nb.sender !== me.sender) continue;
        var dt = Math.abs((nb.originTimestamp || 0) - (me.originTimestamp || 0));
        if (me.originTimestamp && nb.originTimestamp && dt > ADJACENT_MS) continue;
        var core = stripLeadingGreeting(nb.body);
        if (!core || core.length < 8) continue;
        if (CHATTER_PATTERNS.some(function (re) { return re.test(nb.body) || re.test(core); })) continue;
        if (LOGISTICS_PATTERNS.some(function (re) { return re.test(nb.body); }) && countMatches(core, DEVOTIONAL_TERMS) === 0) continue;
        best = nb.body;
        break;
      }
      return best;
    }

    function findContextBefore(idx) {
      var me = enriched[idx];
      for (var k = idx - 1; k >= Math.max(0, idx - 3); k--) {
        var prev = enriched[k];
        if (!prev || prev.att || prev.sender === me.sender) continue;
        var dt = (me.originTimestamp || 0) - (prev.originTimestamp || 0);
        if (me.originTimestamp && prev.originTimestamp && (dt < 0 || dt > CONTEXT_MS)) break;
        var prevCore = stripLeadingGreeting(prev.body);
        if (!prevCore || prevCore.length < 15) continue;
        if (CHATTER_PATTERNS.some(function (re) { return re.test(prev.body) || re.test(prevCore); })) continue;
        return {
          beforeSender: prev.sender,
          beforeRole: prev.speakerRole,
          beforeDate: prev.originDate,
          beforeExcerpt: prev.body.slice(0, 280),
          wasQuestion: prev.isQuestion || prev.speakerRole === 'self'
        };
      }
      return null;
    }

    for (var idx = 0; idx < enriched.length; idx++) {
      var em = enriched[idx];

      if (em.att) {
        if (em.att.omitted) {
          stats.omittedMedia++;
          var omFp = fingerprintAttachment({
            sourceType: sourceType,
            attachmentName: 'omitted_' + em.originDate + '_' + em.originTimestamp + '_' + em.sender,
            sizeBytes: 0
          });
          items.push({
            fingerprint: omFp,
            entityType: 'attachment',
            title: 'Unlinked media from ' + (em.sender || sourceLabel) + (em.originDate ? ' (' + em.originDate + ')' : ''),
            category: 'note',
            sourceType: sourceType,
            sourceLabel: sourceLabel,
            sender: em.sender,
            originDate: em.originDate,
            originTimestamp: em.originTimestamp,
            excerpt: em.body,
            url: '',
            scriptureRefs: em.refs,
            tags: ['media-omitted'],
            storageStatus: 'import_incomplete',
            status: 'inbox',
            favorite: false,
            notes: '',
            lowValue: true,
            confidence: 'low',
            autoSelect: false,
            importKind: 'omitted',
            matchReason: 'Media omitted in text export',
            meta: { omitted: true }
          });
          stats.attachmentItems++;
          continue;
        }

        // Real named attachment -> keep EXACT existing fingerprintAttachment formula for 100% dedupe preservation!
        var baseLow = em.att.filename.toLowerCase();
        var zEnt = entryByBase[baseLow] || null;
        if (zEnt) matchedEntryPaths[zEnt.path] = true;
        var entryPath = zEnt ? sanitizePath(zEnt.path) : em.att.filename;
        var sizeBytes = zEnt ? (zEnt.uncompressedSize || 0) : 0;
        var cat = inferCategoryFromName(em.att.filename, '') || 'note';
        var attFp = fingerprintAttachment({
          archiveFileId: archiveFileId,
          sourceType: sourceType,
          entryPath: entryPath,
          attachmentName: em.att.filename,
          sizeBytes: sizeBytes
        });
        var accText = em.att.caption ? '' : findAccompanyingText(idx);
        var attContextText = em.att.caption || accText || '';
        var attRefs = extractScriptureRefs(em.att.filename + ' ' + attContextText);
        var attUrls = extractUrls(em.att.caption);
        var niceAttTitle = buildAttachmentTitle(em.att.filename, em.att.caption, accText, cat, em.sender);
        var attMeta = {
          attachmentName: em.att.filename,
          attachmentPath: entryPath,
          mimeType: inferMimeFromName(em.att.filename),
          sizeBytes: sizeBytes
        };
        if (accText) attMeta.accompanyingText = accText.slice(0, 300);
        if (zEnt) {
          attMeta.archive = {
            fileId: archiveFileId,
            fileName: archiveFileName,
            entryPath: entryPath,
            compressedSize: zEnt.compressedSize,
            uncompressedSize: zEnt.uncompressedSize,
            compressionMethod: zEnt.compressionMethod,
            localHeaderOffset: zEnt.localHeaderOffset,
            crc32: zEnt.crc32
          };
        }
        var attHigh = !!zEnt;
        if (attHigh) stats.highConfidence++;
        items.push({
          fingerprint: attFp,
          entityType: 'attachment',
          title: niceAttTitle,
          category: cat,
          sourceType: sourceType,
          sourceLabel: sourceLabel,
          sender: em.sender,
          originDate: em.originDate,
          originTimestamp: em.originTimestamp,
          excerpt: em.att.caption || accText || ('Shared by ' + (em.sender || sourceLabel)),
          url: attUrls[0] || '',
          scriptureRefs: attRefs,
          tags: [cat],
          storageStatus: zEnt ? 'archive_entry' : 'import_incomplete',
          status: 'saved',
          favorite: false,
          notes: '',
          lowValue: false,
          confidence: attHigh ? 'high' : 'review',
          autoSelect: attHigh,
          importKind: 'attachment',
          matchReason: zEnt ? 'Attachment indexed in archive' : 'Attachment referenced in chat',
          meta: attMeta
        });
        stats.attachmentItems++;

        // If the attachment caption itself is substantial scripture/link/guidance, emit linked message record
        if (em.att.caption) {
          var capCls = classifyMessage({
            sender: em.sender,
            speakerRole: em.speakerRole,
            sourceType: sourceType,
            excerpt: em.att.caption,
            urls: attUrls,
            scriptureRefs: attRefs,
            selfNames: o.selfNames,
            mentorNames: o.mentorNames
          });
          if (!capCls.lowValue && capCls.confidence !== 'low') {
            var capMsgFp = fingerprintMessage({
              sourceType: sourceType,
              sender: em.sender,
              originDate: em.originDate,
              originTimestamp: em.originTimestamp,
              text: em.att.caption
            });
            if (capCls.confidence === 'high') stats.highConfidence++;
            else if (capCls.kind === 'guidance_review') stats.reviewGuidance++;
            items.push({
              fingerprint: capMsgFp,
              entityType: 'message',
              title: cleanTitleSnippet(em.att.caption, 90) || em.att.caption.split('\n')[0].slice(0, 90),
              category: capCls.category,
              sourceType: sourceType,
              sourceLabel: sourceLabel,
              sender: em.sender,
              originDate: em.originDate,
              originTimestamp: em.originTimestamp,
              excerpt: em.att.caption,
              url: attUrls[0] || '',
              scriptureRefs: attRefs,
              tags: [capCls.category],
              storageStatus: 'archived_verified',
              status: capCls.confidence === 'high' ? 'saved' : 'inbox',
              favorite: false,
              notes: '',
              lowValue: false,
              confidence: capCls.confidence,
              autoSelect: capCls.autoSelect,
              importKind: capCls.kind,
              matchReason: capCls.reason,
              meta: {
                linkedAttachmentKey: attFp,
                attachmentName: em.att.filename,
                attachmentPath: entryPath,
                classification: { confidence: capCls.confidence, kind: capCls.kind, reason: capCls.reason, speakerRole: capCls.speakerRole }
              }
            });
            stats.messageItems++;
          }
        }
        continue;
      }

      // Plain text message -> deterministic local classifier + conversational context preservation
      var prevCtx = findContextBefore(idx);
      var cls = classifyMessage({
        sender: em.sender,
        speakerRole: em.speakerRole,
        sourceType: sourceType,
        excerpt: em.body,
        urls: em.urls,
        scriptureRefs: em.refs,
        repliedToQuestion: !!(prevCtx && prevCtx.wasQuestion),
        selfNames: o.selfNames,
        mentorNames: o.mentorNames
      });

      if (cls.lowValue) stats.lowValueChatter++;
      if (cls.confidence === 'high') stats.highConfidence++;
      if (cls.kind === 'guidance_review') stats.reviewGuidance++;
      if (cls.kind === 'self_question' || cls.kind === 'self_reflection') stats.selfItems++;

      var msgFp = fingerprintMessage({
        sourceType: sourceType,
        sender: em.sender,
        originDate: em.originDate,
        originTimestamp: em.originTimestamp,
        text: em.body
      });
      var firstLine = em.body.split('\n')[0].trim();
      var title = firstLine.length > 95 ? (firstLine.slice(0, 92) + '…') : (firstLine || (em.sender + ' note'));
      var resUrls = em.urls.filter(function (u) { return !LOGISTICS_URL_RE.test(u); });
      var msgTags = [cls.category];
      if (cls.kind === 'self_question') msgTags.push('my-question');
      if (cls.kind === 'self_reflection') msgTags.push('my-reflection');
      if (cls.kind === 'guidance_review') msgTags.push('review-guidance');

      var msgMeta = {
        urls: resUrls.slice(0, 5),
        classification: {
          confidence: cls.confidence,
          kind: cls.kind,
          reason: cls.reason,
          speakerRole: cls.speakerRole
        }
      };
      // Preserve surrounding conversational context for mentor guidance so advice stays understandable
      if ((cls.kind === 'guidance_high' || cls.kind === 'guidance_review') && prevCtx) {
        msgMeta.context = {
          beforeSender: prevCtx.beforeSender,
          beforeDate: prevCtx.beforeDate,
          beforeExcerpt: prevCtx.beforeExcerpt
        };
      }

      items.push({
        fingerprint: msgFp,
        entityType: 'message',
        title: title,
        category: cls.category,
        sourceType: sourceType,
        sourceLabel: sourceLabel,
        sender: em.sender,
        originDate: em.originDate,
        originTimestamp: em.originTimestamp,
        excerpt: em.body,
        url: resUrls[0] || '',
        scriptureRefs: em.refs,
        tags: msgTags,
        storageStatus: 'archived_verified',
        status: cls.confidence === 'high' ? 'saved' : 'inbox',
        favorite: false,
        notes: '',
        lowValue: cls.lowValue,
        confidence: cls.confidence,
        autoSelect: cls.autoSelect,
        importKind: cls.kind,
        matchReason: cls.reason,
        meta: msgMeta
      });
      stats.messageItems++;
    }

    // Also index any remaining media entries in the ZIP that weren't referenced by filename in _chat.txt
    (o.archiveEntries || []).forEach(function (ent) {
      if (!ent || !ent.path || ent.isDirectory || matchedEntryPaths[ent.path]) return;
      var base = basenameOf(ent.path);
      if (/\.txt$/i.test(base) && /chat/i.test(base)) return;
      var cat = inferCategoryFromName(base, '');
      if (!cat) return;
      var cleanPath = sanitizePath(ent.path);
      var attFp = fingerprintAttachment({
        archiveFileId: archiveFileId,
        sourceType: sourceType,
        entryPath: cleanPath,
        attachmentName: base,
        sizeBytes: ent.uncompressedSize || 0
      });
      stats.highConfidence++;
      items.push({
        fingerprint: attFp,
        entityType: 'attachment',
        title: buildAttachmentTitle(base, '', '', cat, ''),
        category: cat,
        sourceType: sourceType,
        sourceLabel: sourceLabel,
        sender: '',
        originDate: ent.modDate || '',
        originTimestamp: ent.modTimestamp || 0,
        excerpt: 'Indexed inside ' + (archiveFileName || 'ZIP archive'),
        url: '',
        scriptureRefs: extractScriptureRefs(base),
        tags: [cat, 'archive-media'],
        storageStatus: 'archive_entry',
        status: 'saved',
        favorite: false,
        notes: '',
        lowValue: false,
        confidence: 'high',
        autoSelect: true,
        importKind: 'attachment',
        matchReason: 'Media file in ZIP archive',
        meta: {
          attachmentName: base,
          attachmentPath: cleanPath,
          mimeType: inferMimeFromName(base),
          sizeBytes: ent.uncompressedSize || 0,
          archive: {
            fileId: archiveFileId,
            fileName: archiveFileName,
            entryPath: cleanPath,
            compressedSize: ent.compressedSize,
            uncompressedSize: ent.uncompressedSize,
            compressionMethod: ent.compressionMethod,
            localHeaderOffset: ent.localHeaderOffset,
            crc32: ent.crc32
          }
        }
      });
      stats.attachmentItems++;
    });

    // Deduplicate within the parsed batch itself by fingerprint
    var seenFp = {}, deduped = [];
    items.forEach(function (it) {
      if (!seenFp[it.fingerprint]) {
        seenFp[it.fingerprint] = true;
        deduped.push(it);
      }
    });

    return { items: deduped, stats: stats };
  }

  // ---- Safe Drive File Matching (filename-only is ALWAYS a suggestion, never silent auto-link) ----
  function parseItemMeta(item) {
    if (!item) return {};
    if (item.meta && typeof item.meta === 'object') return item.meta;
    if (item.metaJson) {
      try { return JSON.parse(item.metaJson); } catch (e) { return {}; }
    }
    return {};
  }

  function matchDriveFileToLibrary(driveFile, existingItems) {
    if (!driveFile || !driveFile.name) return { kind: 'none', item: null };
    var dName = basenameOf(driveFile.name).toLowerCase();
    var dSize = Number(driveFile.size || driveFile.sizeBytes || 0);
    var dHash = String(driveFile.md5Checksum || driveFile.sha256Checksum || '').toLowerCase();

    var filenameCandidate = null;
    for (var i = 0; i < (existingItems || []).length; i++) {
      var it = existingItems[i];
      if (!it || it.entityType !== 'attachment') continue;
      var meta = parseItemMeta(it);
      if (meta.drive && meta.drive.fileId) continue; // already linked to a standalone Drive file
      var aName = basenameOf(meta.attachmentName || it.title || '').toLowerCase();
      if (!aName || aName !== dName) continue;

      var aSize = Number(meta.sizeBytes || (meta.archive && meta.archive.uncompressedSize) || 0);
      var aHash = String(meta.contentHash || '').toLowerCase();
      var hashMatch = !!(dHash && aHash && dHash === aHash);
      var sizeMatch = !!(dSize > 0 && aSize > 0 && dSize === aSize);

      if (hashMatch || sizeMatch) {
        return { kind: 'verified', reason: hashMatch ? 'checksum' : 'size+filename', item: it };
      }
      if (!filenameCandidate) filenameCandidate = it;
    }
    if (filenameCandidate) {
      return { kind: 'suggested', reason: 'filename-only', item: filenameCandidate };
    }
    return { kind: 'none', item: null };
  }

  // ---- Filtering, Study Relevance, Review Queue & Obsidian Export ----
  function filterLibrary(items, opts) {
    var o = opts || {};
    var q = String(o.query || '').trim().toLowerCase();
    var cat = o.category || 'all';
    var src = o.source || 'all';
    var tab = o.tab || 'recent'; // recent | favorites | study | review | all
    var studyTokens = (o.studyTokens || []).map(function (t) { return String(t || '').toLowerCase(); }).filter(Boolean);

    return (items || []).filter(function (it) {
      if (!it) return false;
      if (tab !== 'all' && it.status === 'archived') return false;
      if (tab === 'favorites' && !it.favorite) return false;
      if (tab === 'review') {
        var meta = parseItemMeta(it);
        var needsReview = it.status === 'inbox' || it.storageStatus === 'upload_pending' || it.storageStatus === 'import_incomplete' || !!meta.suggestedDriveMatch;
        if (!needsReview) return false;
      }
      if (tab === 'study') {
        if (!studyTokens.length) {
          if (!(it.scriptureRefs && it.scriptureRefs.length) && it.category !== 'scripture') return false;
        } else {
          var hayS = [it.title, it.excerpt, (it.scriptureRefs || []).join(' '), (it.tags || []).join(' ')].join(' ').toLowerCase();
          var hit = studyTokens.some(function (tok) { return hayS.indexOf(tok) >= 0; });
          if (!hit) return false;
        }
      }
      if (cat && cat !== 'all' && it.category !== cat) return false;
      if (src && src !== 'all' && it.sourceType !== src) return false;
      if (q) {
        var hay = [it.title, it.excerpt, it.sender, it.sourceLabel, it.notes, (it.scriptureRefs || []).join(' '), (it.tags || []).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      return (b.updatedAt || b.createdAt || b.originTimestamp || 0) - (a.updatedAt || a.createdAt || a.originTimestamp || 0);
    });
  }

  function relatedToBook(items, book) {
    if (!book) return [];
    var prefixes = [];
    if (book.id === 'bg') prefixes = ['bg ', 'bhagavad', 'gita', 'gītā'];
    else if (book.id === 'sb') prefixes = ['sb ', 'bhagavatam', 'bhāgavatam'];
    else if (book.id === 'cc') prefixes = ['cc ', 'caitanya'];
    else if (book.id === 'nod') prefixes = ['nod', 'nectar of devotion'];
    else prefixes = [String(book.title || '').toLowerCase().slice(0, 14)];
    if (book.loc) {
      var ch = /^\s*(\d{1,2})/.exec(book.loc);
      if (book.id === 'bg' && ch) prefixes.unshift('bg ' + ch[1] + '.');
    }
    return filterLibrary(items, { tab: 'study', studyTokens: prefixes });
  }

  function buildLibraryObsidianMarkdown(items, dateStr) {
    var d = dateStr || new Date().toISOString().slice(0, 10);
    var L = ['---', 'type: bhakti-library', 'date: ' + d, 'source: Sadhana Japa', 'tags: [sadhana, bhakti-library]', '---', '', '# Private Bhakti Library', ''];
    var active = (items || []).filter(function (it) { return it && it.status !== 'archived'; });
    if (!active.length) {
      L.push('_No Bhakti Library items saved yet._');
      return L.join('\n') + '\n';
    }
    active.forEach(function (it) {
      var meta = parseItemMeta(it);
      var catLbl = (CATEGORY_META[it.category] && CATEGORY_META[it.category].label) || it.category;
      var stLbl = (STORAGE_META[it.storageStatus] && STORAGE_META[it.storageStatus].label) || it.storageStatus;
      L.push('## ' + it.title);
      L.push('- Type: ' + catLbl + ' · Status: ' + stLbl);
      L.push('- Source: ' + (it.sourceLabel || SOURCE_LABELS[it.sourceType] || it.sourceType) + (it.sender ? ' · From [[' + it.sender + ']]' : '') + (it.originDate ? ' · ' + it.originDate : ''));
      if (it.scriptureRefs && it.scriptureRefs.length) {
        L.push('- Scripture: ' + it.scriptureRefs.map(function (r) { return '[[' + r + ']]'; }).join(', '));
      }
      if (it.url) L.push('- Link: ' + it.url);
      if (meta.drive && meta.drive.webViewLink) L.push('- Private Drive: ' + meta.drive.webViewLink);
      if (meta.archive && meta.archive.entryPath) L.push('- Archive Entry: `' + meta.archive.entryPath + '`' + (meta.archive.fileName ? ' in `' + meta.archive.fileName + '`' : ''));
      if (meta.context && meta.context.beforeExcerpt) {
        L.push('- Context (' + (meta.context.beforeSender || 'earlier') + '): ' + meta.context.beforeExcerpt);
      }
      if (it.excerpt) L.push('', it.excerpt);
      if (it.notes) L.push('', '**Personal notes:** ' + it.notes);
      L.push('');
    });
    return L.join('\n');
  }

  function importBucketOf(it) {
    if (!it) return 'noise';
    if (it.importKind === 'omitted') return 'noise';
    if (it.entityType === 'attachment' || it.importKind === 'attachment') return 'attachments';
    if (it.importKind === 'self_question' || it.importKind === 'self_reflection') return 'self';
    if (it.importKind === 'scripture' || (it.category === 'scripture' && !it.lowValue)) return 'scripture';
    if (it.importKind === 'link') return 'links';
    if (it.importKind === 'guidance_high') return 'guidance';
    if (it.importKind === 'guidance_review') return 'review';
    if (!it.lowValue && it.category === 'guidance') return it.confidence === 'high' ? 'guidance' : 'review';
    if (!it.lowValue && it.url) return 'links';
    return 'noise';
  }

  function filterImportCandidates(items, buckets, hideNoise) {
    var b = buckets || { attachments: true, scripture: true, links: true, guidance: true, review: true, self: false };
    return (items || []).filter(function (it) {
      if (!it) return false;
      var bucket = importBucketOf(it);
      if (bucket === 'noise') return !hideNoise;
      return !!b[bucket];
    });
  }

  var BL = {
    CATEGORIES: CATEGORIES,
    CATEGORY_META: CATEGORY_META,
    SOURCE_TYPES: SOURCE_TYPES,
    SOURCE_LABELS: SOURCE_LABELS,
    STORAGE_STATUSES: STORAGE_STATUSES,
    STORAGE_META: STORAGE_META,
    sanitizeText: sanitizeText,
    sanitizePath: sanitizePath,
    basenameOf: basenameOf,
    safeHref: safeHref,
    stableHash: stableHash,
    fingerprintMessage: fingerprintMessage,
    fingerprintAttachment: fingerprintAttachment,
    fingerprintResource: fingerprintResource,
    extractUrls: extractUrls,
    extractScriptureRefs: extractScriptureRefs,
    vedabaseLinkForRef: vedabaseLinkForRef,
    inferCategoryFromName: inferCategoryFromName,
    inferMimeFromName: inferMimeFromName,
    detectSpeakerRole: detectSpeakerRole,
    classifyMessage: classifyMessage,
    buildAttachmentTitle: buildAttachmentTitle,
    categorizeItem: categorizeItem,
    isSystemMessage: isSystemMessage,
    isLowValueChatter: isLowValueChatter,
    parseWhatsAppChat: parseWhatsAppChat,
    parseItemMeta: parseItemMeta,
    matchDriveFileToLibrary: matchDriveFileToLibrary,
    importBucketOf: importBucketOf,
    filterImportCandidates: filterImportCandidates,
    filterLibrary: filterLibrary,
    relatedToBook: relatedToBook,
    buildLibraryObsidianMarkdown: buildLibraryObsidianMarkdown
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = BL;
  else root.BL = BL;
})(typeof globalThis !== 'undefined' ? globalThis : this);
