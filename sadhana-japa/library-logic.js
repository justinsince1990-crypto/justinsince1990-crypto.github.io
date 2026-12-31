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
    archived_verified: { label: 'Verified in private Drive', short: 'Verified in Drive ✓' },
    upload_pending: { label: 'Upload pending', short: 'Upload pending' },
    archive_entry: { label: 'Archived (inside ZIP)', short: 'Inside ZIP archive' },
    offline_local: { label: 'Available offline', short: 'Offline on device' },
    cloud_only: { label: 'Saved in Library (0 KB)', short: 'Saved in Library' },
    import_incomplete: { label: 'Import incomplete', short: 'Media not linked' }
  };

  // Accurate user-facing storage badge: ONLY claims "Verified in Drive ✓" when a real verified Drive file exists!
  function displayStorageStatus(item) {
    if (!item) return { kind: 'library_note', short: 'Saved in Library', label: 'Saved in Library' };
    var meta = parseItemMeta(item);
    var st = item.storageStatus || 'cloud_only';
    var hasDriveFile = !!(meta.drive && meta.drive.fileId);
    var hasArchive = !!(meta.archive && (meta.archive.entryPath || meta.archive.fileId));
    if (st === 'upload_pending') {
      return { kind: 'upload_pending', short: 'Upload pending', label: 'Pending Drive upload' };
    }
    if (st === 'import_incomplete') {
      return { kind: 'import_incomplete', short: 'Media not linked', label: 'Import incomplete' };
    }
    if (st === 'offline_local') {
      return { kind: 'offline_local', short: 'Offline on device', label: 'Available offline' };
    }
    if (hasDriveFile && st === 'archived_verified') {
      return { kind: 'drive_verified', short: 'Verified in Drive ✓', label: 'Archived & verified in Google Drive' };
    }
    if (hasArchive || st === 'archive_entry') {
      return { kind: 'archive_entry', short: 'Inside ZIP archive', label: 'Indexed inside Drive ZIP archive' };
    }
    if (safeHref(item.url || '')) {
      return { kind: 'external_link', short: 'External link', label: 'External link (0 KB on phone)' };
    }
    return { kind: 'library_note', short: 'Saved in Library', label: 'Saved text note (0 KB on phone)' };
  }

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

  var LOGISTICS_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|maps\.google\.com|maps\.app\.goo\.gl|goo\.gl\/maps|calendar\.google\.com|calendly\.com|venmo\.com|paypal\.me|wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com)\b/i;
  var NON_DEVOTIONAL_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:(?:www\.)?google\.com\/(?:search|maps|travel|flights|shopping|url|aclk)|bing\.com\/search|duckduckgo\.com\/\?|search\.yahoo\.com|indeed\.com|linkedin\.com\/jobs|glassdoor\.com|ziprecruiter\.com|monster\.com|simplyhired\.com|careerbuilder\.com|myworkdayjobs\.com|boards\.greenhouse\.io|jobs\.lever\.co|icims\.com|usajobs\.gov|amazon\.com|a\.co|amzn\.to|walmart\.com|target\.com|ebay\.com|etsy\.com|bestbuy\.com|homedepot\.com|lowes\.com|costco\.com|doordash\.com|ubereats\.com|grubhub\.com|instacart\.com|zillow\.com|redfin\.com|realtor\.com|apartments\.com|craigslist\.org|ticketmaster\.com|stubhub\.com|ups\.com|fedex\.com|usps\.com|tiktok\.com|facebook\.com\/marketplace)\b/i;
  var SCRIPTURE_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:vedabase\.io|vanisource\.org|prabhupadavani\.org|prabhupadabooks\.com|gitabase\.com)\b/i;
  var DEVOTIONAL_RESOURCE_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:vedabase\.io|vanisource\.org|prabhupadavani\.org|prabhupadabooks\.com|gitabase\.com|iskcondesiretree\.com|iskconnews\.org|dandavats\.com|krishna\.com|bhaktivedanta\.org|bbt\.org|bhakticenter\.org|gitadaily\.com|mayapur\.com|iskconcongregation\.com|youtube\.com|youtu\.be|vimeo\.com|soundcloud\.com|spotify\.com|drive\.google\.com|docs\.google\.com)\b/i;

  var NON_DEVOTIONAL_CONTENT_PATTERNS = [
    /\b(?:job opening|now hiring|we['’]re hiring|apply now|submit (?:your )?resume|hourly pay|salary range|full[- ]time position|part[- ]time position|shift differential|hiring manager|job description|job posting|careers? at|workday|indeed)\b/i,
    /\b(?:promo code|coupon code|limited time offer|free shipping|order confirmed|tracking number|out for delivery|package delivered|discount code|% off your order)\b/i
  ];

  function isUnrelatedNonDevotional(item) {
    if (!item) return true;
    if (item.status === 'archived') return true;
    var u = safeHref(item.url || '');
    var txt = sanitizeText((item.title || '') + ' ' + (item.excerpt || ''), 1200);
    var refs = (item.scriptureRefs && item.scriptureRefs.length) ? item.scriptureRefs : extractScriptureRefs(txt);
    if (refs.length > 0) return false;
    var devHits = countMatches(txt, DEVOTIONAL_TERMS);
    if (devHits > 0) return false;
    if (u && NON_DEVOTIONAL_URL_RE.test(u)) return true;
    if (NON_DEVOTIONAL_CONTENT_PATTERNS.some(function (re) { return re.test(txt); })) return true;
    return false;
  }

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

  function isExcludedUrl(u) {
    return LOGISTICS_URL_RE.test(u) || NON_DEVOTIONAL_URL_RE.test(u);
  }

  function cleanMessageBody(raw) {
    var s = sanitizeText(raw, 2500);
    // Strip WhatsApp edited suffix cleanly without dropping message
    s = s.replace(/\s*<This message was edited>\s*$/i, '').trim();
    return s;
  }

  // ---- WhatsApp Share Boilerplate Removal & Privacy-Preserving Automatic Resource Naming ----
  var WA_CONTACT_LINK_GLOBAL_RE = /(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)?(?:wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|whatsapp\.com\/(?:channel|catalog|product|biz))(?:\b|\/)[^\s<>"]*/gi;
  var WA_CONTACT_LINK_TEST_RE = /(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)?(?:wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|whatsapp\.com\/(?:channel|catalog|product|biz))(?:\b|\/)/i;
  var WA_SHARE_HEADER_RE = /^(?:(?:photo|image|picture|pic|video|audio|voice(?:\s+(?:note|message))?|document|pdf|file|media|gif|sticker|contact|message|status|shared|sent)\s+(?:from|by)\s+.+|forwarded(?:\s+many\s+times)?|shared\s+(?:via|from|on)\s+whatsapp|sent\s+(?:via|from|on)\s+whatsapp|whatsapp\s+(?:image|video|audio|document|voice\s+note|photo|media|share)|message\s+on\s+whatsapp|follow\s+the\s+.*\s+channel\s+on\s+whatsapp|open\s+this\s+link\s+to\s+join\s+my\s+whatsapp\s+group)[\s:.!—–-]*$/i;
  var WA_INLINE_SHARE_PREFIX_RE = /^(?:(?:photo|image|picture|video|audio|voice(?:\s+(?:note|message))?|document|pdf|file|media|gif|sticker)\s+(?:from|by)\s+[^:\n|—–-]{1,60}\s*[:|—–-]\s*)/i;
  var WA_ATTRIBUTION_SUFFIX_RE = /\s*(?:[-–—|]\s*)?(?:shared\s+(?:via|from|on)\s+whatsapp|sent\s+(?:via|from|on)\s+whatsapp)\s*$/i;
  var PHONE_CONTACT_LINE_RE = /^(?:(?:phone|mobile|tel|whatsapp|contact)\s*:\s*)?[\+\d][\d\s().-]{6,22}$/i;

  function normalizeSelfNameSet(selfNames) {
    var list = ['justin', 'justin timmons', 'you', 'me'];
    if (Array.isArray(selfNames)) {
      selfNames.forEach(function (n) {
        var s = sanitizeText(n, 80).toLowerCase();
        if (s && list.indexOf(s) < 0) list.push(s);
        var parts = s.split(/\s+/).filter(function (p) { return p.length >= 3; });
        parts.forEach(function (p) { if (list.indexOf(p) < 0) list.push(p); });
      });
    }
    return list;
  }

  function isSelfAccountName(name, selfNames) {
    var s = sanitizeText(name || '', 120).toLowerCase().replace(/^[@~]+/, '').trim();
    if (!s) return false;
    var set = normalizeSelfNameSet(selfNames);
    return set.indexOf(s) >= 0;
  }

  function stripWhatsAppShareNoise(raw, selfNames) {
    if (!raw) return '';
    var lines = String(raw).replace(/\r\n?/g, '\n').split('\n').map(function (ln) {
      // Remove both schemed and BARE wa.me/... links anywhere on the line
      var c = ln.replace(WA_CONTACT_LINK_GLOBAL_RE, ' ');
      c = c.replace(WA_ATTRIBUTION_SUFFIX_RE, '').trim();
      // Remove trailing/leading punctuation left behind after stripping wa.me link
      c = c.replace(/^[\s•·|—–:-]+/, '').replace(/[\s•·|—–:-]+$/, '').trim();
      // Strip WhatsApp copied timestamp+sender prefix if someone shared a single copied message
      c = c.replace(/^\[?\d{1,4}[\/-]\d{1,2}[\/-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM|am|pm)?\]?\s*(?:[-–]\s*)?[^:\n]{1,40}:\s+/, '').trim();
      if (!c) return '';
      if (WA_SHARE_HEADER_RE.test(c) || PHONE_CONTACT_LINE_RE.test(c)) return '';
      if (WA_INLINE_SHARE_PREFIX_RE.test(c)) {
        c = c.replace(WA_INLINE_SHARE_PREFIX_RE, '').trim();
      }
      if (!c || WA_SHARE_HEADER_RE.test(c) || isSelfAccountName(c, selfNames)) return '';
      // Collapse extra internal spaces left by inline wa.me removal
      c = c.replace(/[ \t]{2,}/g, ' ').trim();
      return c;
    }).filter(Boolean);
    return sanitizeText(lines.join('\n'), 2500);
  }

  function isGenericTitle(title, fileName) {
    var t = sanitizeText(title || '', 220);
    if (!t || t.length < 3) return true;
    if (WA_CONTACT_LINK_TEST_RE.test(t)) return true;
    if (WA_SHARE_HEADER_RE.test(t)) return true;
    if (/^https?:\/\/\S+$/i.test(t)) return true;
    if (/^(?:untitled|document\s*\d*|img|vid|aud|ptt|photo|image|video|audio|file|media|shared\s+(?:devotional\s+)?(?:resource|link|image|photo|video|audio|file|pdf)|saved\s+(?:note|devotional\s+link)|whatsapp(?:\s+share)?)$/i.test(t)) return true;
    if (/^(?:image|photo|video|audio|pdf\s*\/\s*doc|media)\s+from\s+[^·\n]{1,50}(?:\s*·\s*.+)?$/i.test(t)) return true;
    if (/^(?:shared\s+)?(?:image|photo|video|audio|pdf|document)\s*\([^)]+\)$/i.test(t)) return true;
    if (isGenericMediaFilename(t)) return true;
    if (fileName && t.toLowerCase() === basenameOf(fileName).toLowerCase() && isGenericMediaFilename(fileName)) return true;
    return false;
  }

  function titleFromKnownUrl(url) {
    var safe = safeHref(url);
    if (!safe || isExcludedUrl(safe) || WA_CONTACT_LINK_TEST_RE.test(safe)) return null;
    try {
      var u = new URL(safe);
      var host = u.hostname.replace(/^www\./i, '').toLowerCase();
      var segs = u.pathname.split('/').filter(Boolean).map(function (s) {
        try { return decodeURIComponent(s); } catch (e) { return s; }
      });

      // Vedabase structured scripture URLs
      if (host === 'vedabase.io' || host.endsWith('.vedabase.io')) {
        var libIdx = segs.indexOf('library');
        var parts = libIdx >= 0 ? segs.slice(libIdx + 1) : segs;
        var book = (parts[0] || '').toLowerCase();
        if (book === 'bg' && parts[1]) {
          var bgRef = parts[2] ? ('BG ' + parts[1] + '.' + parts[2]) : ('BG Chapter ' + parts[1]);
          return { title: 'Bhagavad-gītā ' + (parts[2] ? (parts[1] + '.' + parts[2]) : ('Ch. ' + parts[1])) + ' · Vedabase', scriptureRefs: parts[2] ? [bgRef] : [], source: 'vedabase_url' };
        }
        if (book === 'sb' && parts[1]) {
          var sbFull = parts[3] ? (parts[1] + '.' + parts[2] + '.' + parts[3]) : parts[2] ? (parts[1] + '.' + parts[2]) : ('Canto ' + parts[1]);
          return { title: 'Śrīmad-Bhāgavatam ' + sbFull + ' · Vedabase', scriptureRefs: parts[3] ? ['SB ' + sbFull] : [], source: 'vedabase_url' };
        }
        if (book === 'cc' && parts[1]) {
          var div = parts[1].charAt(0).toUpperCase() + parts[1].slice(1).toLowerCase();
          var ccFull = parts[3] ? (div + ' ' + parts[2] + '.' + parts[3]) : parts[2] ? (div + ' ' + parts[2]) : div;
          return { title: 'Caitanya-caritāmṛta ' + ccFull + ' · Vedabase', scriptureRefs: parts[3] ? ['CC ' + ccFull] : [], source: 'vedabase_url' };
        }
        if (book === 'nod' && parts[1]) {
          return { title: 'Nectar of Devotion Ch. ' + parts[1] + ' · Vedabase', scriptureRefs: [], source: 'vedabase_url' };
        }
        if (book === 'noi' && parts[1]) {
          return { title: 'Nectar of Instruction Text ' + parts[1] + ' · Vedabase', scriptureRefs: [], source: 'vedabase_url' };
        }
        if (book === 'iso' && parts[1]) {
          return { title: 'Śrī Īśopaniṣad Mantra ' + parts[1] + ' · Vedabase', scriptureRefs: [], source: 'vedabase_url' };
        }
      }

      // Vanisource wiki pages
      if (host === 'vanisource.org' || host.endsWith('.vanisource.org')) {
        var slugV = segs[segs.length - 1] || '';
        if (slugV && slugV.toLowerCase() !== 'wiki') {
          var cleanV = slugV.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
          if (cleanV.length >= 4) {
            return { title: cleanV.slice(0, 100) + ' · Vanisource', scriptureRefs: extractScriptureRefs(cleanV), source: 'vanisource_url' };
          }
        }
      }

      // Devotional article sites with readable word slugs (never opaque IDs)
      var slugHosts = {
        'gitadaily.com': 'Gita Daily',
        'dandavats.com': 'Dandavats',
        'iskconnews.org': 'ISKCON News',
        'krishna.com': 'Krishna.com',
        'iskcondesiretree.com': 'ISKCON Desire Tree',
        'prabhupadavani.org': 'Prabhupāda Vāṇī',
        'bhakticenter.org': 'Bhakti Center'
      };
      var siteLbl = slugHosts[host] || '';
      if (siteLbl && segs.length) {
        var lastSeg = segs[segs.length - 1].replace(/\.[a-z0-9]{2,5}$/i, '');
        var words = lastSeg.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
        var wordTokens = words.split(' ').filter(function (w) { return /[a-z]{2,}/i.test(w); });
        if (wordTokens.length >= 2 && words.length >= 8 && !/^\d+$/.test(words)) {
          var titled = words.charAt(0).toUpperCase() + words.slice(1);
          return { title: titled.slice(0, 95) + ' · ' + siteLbl, scriptureRefs: extractScriptureRefs(titled), source: 'url_slug' };
        }
      }
    } catch (e) {}
    return null;
  }

  var DEVOTIONAL_KEYWORD_MAP = [
    [/\bbhagavad[- ]?g[iī]t[aā]\b|\bb\.?g\.?\s+\d{1,2}\.\d{1,2}\b/i, 'Bhagavad-gītā'],
    [/\bbh[aā]gavatam\b|\bs\.?b\.?\s+\d{1,2}\.\d{1,2}\.\d{1,2}\b/i, 'Śrīmad-Bhāgavatam'],
    [/\bcaitanya[- ]?carit[aā]m[rṛ]ta\b|\bc\.?c\.?\s+(?:adi|madhya|antya)/i, 'Caitanya-caritāmṛta'],
    [/\bnectar of devotion\b/i, 'Nectar of Devotion'],
    [/\bnectar of instruction\b|\bupade[sś][aā]m[rṛ]ta\b/i, 'Nectar of Instruction'],
    [/\b[iī][sś]opani[sś]ad\b/i, 'Śrī Īśopaniṣad'],
    [/\bprabhup[aā]da\b|\bbhaktivedanta\b/i, 'Śrīla Prabhupāda'],
    [/\bjapa\b|\bholy name\b|\bmah[aā]mantra\b|\bharin[aā]ma\b/i, 'Japa'],
    [/\bk[iī]rtan(?:a)?\b|\bbhajan(?:a)?\b/i, 'Kīrtana'],
    [/\bs[aā]dhana\b/i, 'Sādhana'],
    [/\bbhakti\b|\bdevotional service\b/i, 'Bhakti'],
    [/\bek[aā]da[sś][iī]\b/i, 'Ekādaśī'],
    [/\btulas[iī]\b/i, 'Tulasī'],
    [/\bpras[aā]dam?\b/i, 'Prasādam'],
    [/\bsurrender\b|\b[sś]ara[nṇ][aā]gati\b/i, 'Surrender'],
    [/\bhumil(?:ity|e)\b|\btrnad api\b|\btṛṇād api\b/i, 'Humility'],
    [/\bguru\b|\bparampar[aā]\b|\bdisciple\b|\bd[iī]k[sṣ][aā]\b|\b[sś]ik[sṣ][aā]\b/i, 'Guru & Paramparā'],
    [/\bsatsang(?:a)?\b|\bassociation of devotees\b/i, 'Satsang'],
    [/\bpa[nñ]ca[- ]?tattva\b|\bcaitanya\b|\bgaura[- ]?nit[aā]i\b/i, 'Gaura-Nitāi'],
    [/\br[aā]dh[aā]\b|\bgovinda\b|\bk[rṛ][iṣs]h?[nṇ]a\b/i, 'Kṛṣṇa'],
    [/\bn[rṛ]si[mṁ]ha\b|\bnarasimha\b/i, 'Nṛsiṁha'],
    [/\bpurport\b|\b[sś]loka\b|\bverse\b/i, 'Verse'],
    [/\bm[aā]y[aā]\b|\bdetachment\b|\bthree modes\b|\bgu[nṇ]a/i, 'Philosophy'],
    [/\bprayer\b|\bpra[nṇ][aā]ma\b|\bmantra\b|\b[aā]rati\b/i, 'Prayer']
  ];

  function extractKeywordsFromText(text, maxCount) {
    var s = sanitizeText(text || '', 4000);
    if (!s) return [];
    var cap = maxCount || 8;
    var out = [], seen = {};
    DEVOTIONAL_KEYWORD_MAP.forEach(function (pair) {
      if (out.length >= cap) return;
      if (pair[0].test(s) && !seen[pair[1]]) {
        seen[pair[1]] = true;
        out.push(pair[1]);
      }
    });
    return out;
  }

  // Publisher branding, watermarks, social handles, logos & screenshot UI chrome to deprioritize in OCR titles
  var OCR_BRANDING_LINE_RE = /^(?:(?:every\s*day\s+with\s+(?:srila|śrīla)\s*prabhup[aā]da|daily\s+(?:quote|quotes|nectar|darshan|inspiration|wisdom)|quote\s+of\s+the\s+day|prabhup[aā]da\s+(?:daily|quotes|van[iī])|iskcon\s+(?:desire\s+tree|news|congregation|center|temple)|bhaktivedanta\s+book\s+trust|bbt\b|vedabase\.io|vanisource\.org|krishna\.com|dandavats\.com|follow\s+us|subscribe\s+now|share\s+this|like\s+and\s+share|all\s+glories\s+to\s+sri\s+guru|hare\s+krishna\s+movement)|[^A-Za-z]*@[A-Za-z0-9_.-]+.*|#[A-Za-z0-9_]+(?:\s+#[A-Za-z0-9_]+)*|https?:\/\/\S+|www\.\S+|©.*|all\s+rights\s+reserved.*)$/i;
  var OCR_BRANDING_INLINE_RE = /\b(?:every\s*day\s+with\s+(?:srila|śrīla)\s*prabhup[aā]da|iskcon\s+desire\s+tree|bhaktivedanta\s+book\s+trust|daily\s+quote|quote\s+of\s+the\s+day|follow\s+us\s+on|vedabase\.io)\b/i;

  function stripLeadingOcrArtifacts(ln) {
    return String(ln || '')
      .replace(/^[\s"'“”‘’()[\]{}|\\/<>•·*+=~^`©®™—–-]+/, '')
      // Strip short garbled leading logo fragments like "ee] ", "o) ", "a| ", "il] "
      .replace(/^[a-z]{1,2}[\]})|/>]\s+/i, '')
      .replace(/[\s"'“”‘’()[\]{}|\\/<>•·*+=~^`©®™—–-]+$/, '')
      .trim();
  }

  function looksCorruptedOcrLine(ln) {
    var s = String(ln || '').trim();
    if (!s || s.length < 4) return true;
    var tokens = s.split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;
    var weird = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (/[^\w\u00C0-\u024F\u1E00-\u1EFF.,!?;:'"“”‘’—–()-]/.test(tok)) weird++;
      else if (tok.length >= 4 && !/[aeiouyāīūṛṝḷeēoō]/i.test(tok) && !/^\d/.test(tok)) weird++;
      else if (/^[a-z]{1,2}[\]})]/.test(tok)) weird++;
    }
    return (weird / tokens.length) >= 0.34;
  }

  // Layout-aware OCR cleaner: uses line position, height, confidence, density & semantic relevance;
  // deprioritizes watermarks/branding/handles/headers; distinguishes purport quotes vs verses; never invents titles!
  function cleanOcrText(rawText, confidence, layout) {
    var conf = Number(confidence == null ? 75 : confidence);
    var raw = sanitizeText(rawText || '', 6000);
    var lay = (layout && typeof layout === 'object') ? layout : null;
    var imgH = (lay && Number(lay.imageHeight)) || 0;
    var structLines = (lay && Array.isArray(lay.lines) && lay.lines.length) ? lay.lines : null;

    if (!raw && (!structLines || !structLines.length)) {
      return {
        usable: false, text: '', rawText: '', headline: '', bodyHeadlineConf: 0,
        scriptureRefs: [], keywords: [], isPurportQuote: false, hasPrabhupadaText: false,
        confidence: conf, reason: 'No text detected'
      };
    }

    var uiChromeRe = /^(?:\d{1,2}:\d{2}(?:\s*[AP]M)?|\d{1,3}%|5G|4G|LTE|Wi-?Fi|VoLTE|WhatsApp|Forwarded(?:\s+many\s+times)?|Type a message|Message|Today|Yesterday|Online|Last seen.*|Read more|Reply|Share|Like|Comment|Subscribe|Follow|Tap to.*|Swipe.*|www\.[^\s]+|@[\w.]+|\d+\s*(?:likes?|comments?|views?|shares?))$/i;

    var sourceItems = structLines
      ? structLines.map(function (sl, idx) {
          return {
            text: sanitizeText(sl && sl.text, 500),
            conf: (sl && typeof sl.confidence === 'number') ? sl.confidence : conf,
            y0: (sl && typeof sl.y0 === 'number') ? sl.y0 : -1,
            y1: (sl && typeof sl.y1 === 'number') ? sl.y1 : -1,
            height: (sl && typeof sl.height === 'number') ? sl.height : ((sl && typeof sl.y1 === 'number' && typeof sl.y0 === 'number') ? Math.max(0, sl.y1 - sl.y0) : 0),
            idx: idx
          };
        })
      : raw.split('\n').map(function (ln, idx) {
          return { text: ln, conf: conf, y0: -1, y1: -1, height: 0, idx: idx };
        });

    var totalLines = sourceItems.length || 1;
    var maxLineH = 0;
    sourceItems.forEach(function (it) { if (it.height > maxLineH) maxLineH = it.height; });

    var keptEntries = [];
    for (var i = 0; i < sourceItems.length; i++) {
      var item = sourceItems[i];
      var ln = String(item.text || '')
        .replace(WA_CONTACT_LINK_GLOBAL_RE, ' ')
        .replace(/[|~`^\\_=<>[\]{}]{2,}/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!ln || ln.length < 3) continue;
      if (uiChromeRe.test(ln)) continue;
      if (WA_SHARE_HEADER_RE.test(ln) || PHONE_CONTACT_LINE_RE.test(ln)) continue;

      var letters = (ln.match(/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/g) || []).length;
      var nonSpace = ln.replace(/\s+/g, '').length;
      if (!nonSpace || (letters / nonSpace) < 0.48) continue;
      var words = ln.match(/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]{2,}/g) || [];
      if (words.length === 0) continue;
      var lineRefs = extractScriptureRefs(ln);
      if (words.length === 1 && ln.length < 5 && lineRefs.length === 0) continue;

      var cleanedLine = stripLeadingOcrArtifacts(ln);
      if (!cleanedLine || cleanedLine.length < 3) continue;

      var relY = (imgH > 0 && item.y0 >= 0) ? (item.y0 / imgH) : (item.idx / totalLines);
      var isEdgeBand = (relY < 0.14 || relY > 0.86);
      var isBranding = OCR_BRANDING_LINE_RE.test(cleanedLine) || OCR_BRANDING_INLINE_RE.test(cleanedLine);
      var isCorrupt = looksCorruptedOcrLine(cleanedLine);
      var isPureRefLine = lineRefs.length > 0 && cleanedLine.replace(/(?:bhagavad[- ]?g[iī]t[aā]|srimad[- ]?bh[aā]gavatam|śrīmad[- ]?bh[aā]gavatam|caitanya[- ]?carit[aā]m[rṛ]ta|b\.?g\.?|s\.?b\.?|c\.?c\.?|purport|verse|text|chapter|canto|adi|madhya|antya|srila|śrīla|prabhup[aā]da|\d+(?:\.\d+){1,2}|[,.:;—–\-()]+)/gi, '').trim().length < 5;

      keptEntries.push({
        text: cleanedLine,
        conf: item.conf,
        relY: relY,
        height: item.height,
        relH: maxLineH > 0 ? (item.height / maxLineH) : 0.6,
        isEdgeBand: isEdgeBand,
        isBranding: isBranding,
        isCorrupt: isCorrupt,
        isPureRefLine: isPureRefLine,
        wordCount: words.length,
        letterRatio: letters / nonSpace,
        refs: lineRefs,
        devHits: countMatches(cleanedLine, DEVOTIONAL_TERMS)
      });
    }

    var bodyEntries = keptEntries.filter(function (e) { return !e.isBranding; });
    var cleanText = (bodyEntries.length ? bodyEntries : keptEntries).map(function (e) { return e.text; }).join('\n').trim();
    var fullSearchText = keptEntries.map(function (e) { return e.text; }).join('\n').trim();
    var allWords = cleanText.match(/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]{3,}/g) || [];
    var refs = extractScriptureRefs(fullSearchText);
    var keywords = extractKeywordsFromText(fullSearchText, 8);
    var hasPurportWord = /\bpurport\b/i.test(fullSearchText);
    var hasPrabhupadaText = /\b(?:srila|śrīla)?\s*prabhup[aā]da\b/i.test(bodyEntries.map(function (e) { return e.text; }).join(' '));
    // Distinguish purport commentary quote vs verse text (never claim surrounding prose is the verse itself!)
    var isPurportQuote = hasPurportWord || (refs.length > 0 && hasPrabhupadaText && allWords.length >= 8);

    var usable = conf >= 42 && (allWords.length >= 3 || (refs.length > 0 && allWords.length >= 1) || (keywords.length >= 2 && allWords.length >= 2));
    if (!usable) {
      return {
        usable: false,
        text: '',
        rawText: raw.slice(0, 2000),
        headline: '',
        bodyHeadlineConf: 0,
        scriptureRefs: [],
        keywords: [],
        isPurportQuote: false,
        hasPrabhupadaText: false,
        confidence: Math.round(conf),
        reason: conf < 42 ? 'Low OCR confidence — keeping honest fallback' : 'Insufficient readable text in image'
      };
    }

    // Score candidate body lines using vertical center-body weight, line height, confidence, cleanliness & semantics
    var scored = [];
    for (var j = 0; j < bodyEntries.length; j++) {
      var be = bodyEntries[j];
      if (be.isPureRefLine || be.isCorrupt) continue;
      if (be.wordCount < 2 || be.text.length < 8) continue;
      if (be.conf < 52) continue;

      var score = 0;
      // Center-body zone (15%..82%) gets strong preference over top/bottom edge headers & footers
      score += be.isEdgeBand ? -18 : 24;
      // Larger relative font size (heading/main quote)
      score += Math.round(be.relH * 18);
      // OCR line confidence & clean letter density
      score += Math.round((be.conf - 50) * 0.55);
      score += Math.round(be.letterRatio * 14);
      // Ideal concise headline length (20..78 chars)
      if (be.text.length >= 18 && be.text.length <= 78) score += 16;
      else if (be.text.length <= 105) score += 8;
      // Semantic devotional richness
      score += Math.min(20, be.devHits * 7);
      // Penalize lines that still mention branding keywords or start with lowercase continuation
      if (/^[a-z]/.test(be.text)) score -= 8;
      if (OCR_BRANDING_INLINE_RE.test(be.text)) score -= 35;

      scored.push({ entry: be, idx: j, score: score });
    }
    scored.sort(function (a, b) { return b.score - a.score; });

    var headline = '';
    var bodyHeadlineConf = 0;
    if (scored.length && scored[0].score >= 22) {
      var best = scored[0].entry;
      bodyHeadlineConf = best.conf;
      headline = best.text;
      // Optionally join the immediately following clean body line ONLY if best line is short (< 36 chars)
      var nextIdx = scored[0].idx + 1;
      if (headline.length < 36 && nextIdx < bodyEntries.length) {
        var nb = bodyEntries[nextIdx];
        if (!nb.isPureRefLine && !nb.isCorrupt && !nb.isEdgeBand && nb.conf >= 60 && nb.wordCount >= 2 && (headline.length + nb.text.length + 1) <= 84) {
          headline = headline + ' ' + nb.text;
        }
      }
      // Trim to a clean clause/sentence boundary (<= 78 chars) so titles stay concise!
      var firstSent = /^([^.!?]{14,76}[.!?]?)/.exec(headline);
      if (firstSent && firstSent[1].length >= 16) headline = firstSent[1].replace(/[.,;:\s]+$/, '');
      if (headline.length > 78) headline = headline.slice(0, 75).replace(/\s+\S*$/, '') + '…';
    }

    // Honest fallback when a scripture ref is confirmed but OCR body is low-confidence or corrupted!
    var honestFallbackUsed = false;
    if ((!headline || bodyHeadlineConf < 60) && refs.length) {
      honestFallbackUsed = true;
      headline = isPurportQuote
        ? (refs[0] + ' — Prabhupāda Purport Quote')
        : (hasPrabhupadaText ? (refs[0] + ' — Prabhupāda Quote') : (refs[0] + ' — Devotional Quote'));
    }

    return {
      usable: true,
      text: cleanText.slice(0, 2000),
      rawText: raw.slice(0, 2000),
      headline: headline,
      bodyHeadlineConf: Math.round(bodyHeadlineConf || conf),
      honestFallbackUsed: honestFallbackUsed,
      scriptureRefs: refs,
      keywords: keywords,
      isPurportQuote: isPurportQuote,
      hasPrabhupadaText: hasPrabhupadaText,
      confidence: Math.round(conf),
      reason: honestFallbackUsed
        ? ('On-device OCR (' + Math.round(conf) + '% · verified ' + refs[0] + ')')
        : ('On-device OCR (' + Math.round(conf) + '% confidence)')
    };
  }

  function cleanFilenameToTitle(fileName) {
    var base = basenameOf(fileName || '');
    if (!base || isGenericMediaFilename(base)) return '';
    var stem = base.replace(/\.[a-z0-9]{2,5}$/i, '');
    var cleaned = stem.replace(/[_]+/g, ' ').replace(/\s*-\s*/g, ' — ').replace(/\s+/g, ' ').trim();
    if (cleaned.length < 4 || /^\d+$/.test(cleaned)) return '';
    return cleaned.slice(0, 120);
  }

  function cleanMetaField(val, selfNames) {
    var s = stripWhatsAppShareNoise(sanitizeText(val || '', 180), selfNames);
    if (!s || s.length < 3) return '';
    if (/^(?:untitled|document\s*\d*|microsoft\s+word|powerpoint\s+presentation|slide\s*\d*|unknown\s*(?:artist|album|title)?|track\s*\d+|audio\s*\d+|recording\s*\d+|none|null|n\/a|whatsapp)$/i.test(s)) return '';
    if (isGenericMediaFilename(s) || isSelfAccountName(s, selfNames)) return '';
    return s;
  }

  // Central deterministic naming synthesizer — NEVER invents titles, speakers, or scripture refs!
  function proposeResourceNaming(ev) {
    var e = ev || {};
    var selfNames = e.selfNames || [];
    var fileName = basenameOf(e.fileName || '');
    var cat = e.category || inferCategoryFromName(fileName, e.mimeType || '') || 'note';

    // 0. Never override manually edited titles!
    if (e.titleManuallyEdited && e.currentTitle && !isGenericTitle(e.currentTitle, fileName)) {
      return {
        title: sanitizeText(e.currentTitle, 180),
        sufficientEvidence: true,
        confidence: 'high',
        changed: false,
        source: 'manual',
        reason: 'Preserved manually edited title',
        scriptureRefs: Array.isArray(e.scriptureRefs) ? e.scriptureRefs.slice() : [],
        keywords: [],
        speaker: '',
        ocrExcerpt: '',
        ocrRawText: '',
        isPurportQuote: false
      };
    }

    var allRefs = [];
    var refSeen = {};
    function addRefs(list) {
      (list || []).forEach(function (r) {
        if (r && !refSeen[r]) { refSeen[r] = true; allRefs.push(r); }
      });
    }
    addRefs(e.scriptureRefs);

    var allKw = [];
    var kwSeen = {};
    function addKws(list) {
      (list || []).forEach(function (k) {
        if (k && !kwSeen[k]) { kwSeen[k] = true; allKw.push(k); }
      });
    }

    var captionClean = stripWhatsAppShareNoise(e.caption || '', selfNames);
    var accClean = stripWhatsAppShareNoise(e.accompanyingText || '', selfNames);
    var docTitle = cleanMetaField(e.docTitle || (e.mediaMeta && e.mediaMeta.title), selfNames);
    var docArtist = cleanMetaField(e.docAuthor || (e.mediaMeta && e.mediaMeta.artist), selfNames);
    var webTitle = cleanMetaField(e.webpageTitle || '', selfNames);
    var webAuthor = cleanMetaField(e.webpageAuthor || '', selfNames);
    var urlMeta = titleFromKnownUrl(e.url || '');
    var ocrInfo = (e.ocrText != null || (e.ocrLayout && e.ocrLayout.lines && e.ocrLayout.lines.length))
      ? cleanOcrText(e.ocrText || '', e.ocrConfidence, e.ocrLayout)
      : null;
    var niceFile = cleanFilenameToTitle(fileName);

    addRefs(extractScriptureRefs(captionClean + ' ' + accClean + ' ' + docTitle + ' ' + webTitle + ' ' + niceFile));
    if (urlMeta) addRefs(urlMeta.scriptureRefs);
    if (ocrInfo && ocrInfo.usable) {
      addRefs(ocrInfo.scriptureRefs);
      addKws(ocrInfo.keywords);
    }
    addKws(extractKeywordsFromText(captionClean + ' ' + accClean + ' ' + docTitle + ' ' + webTitle + ' ' + niceFile, 8));

    var proposed = '';
    var source = 'none';
    var confidence = 'none';
    var reason = 'Insufficient evidence for automatic naming';
    var speaker = '';

    // Priority 1: Genuine user-written caption (not chatter/URL-only/boilerplate)
    var capSnip = captionClean ? cleanTitleSnippet(captionClean, 84) : '';
    if (capSnip && capSnip.length >= 6 && !isGenericTitle(capSnip, fileName) && !CHATTER_PATTERNS.some(function (re) { return re.test(capSnip); })) {
      var capDevHits = countMatches(capSnip, DEVOTIONAL_TERMS) + (extractScriptureRefs(capSnip).length ? 1 : 0);
      var capLooksLogi = LOGISTICS_PATTERNS.some(function (re) { return re.test(capSnip); }) || NON_DEVOTIONAL_CONTENT_PATTERNS.some(function (re) { return re.test(capSnip); });
      if (!capLooksLogi) {
        proposed = capSnip;
        source = 'caption';
        // Well-supported devotional/scripture captions -> high; ambiguous short captions -> review (unchecked by default!)
        confidence = (capDevHits >= 1 || capSnip.length >= 22) ? 'high' : 'review';
        reason = confidence === 'high' ? 'From caption' : 'Ambiguous caption · review';
      }
    }

    // Priority 2: Embedded document / media metadata (PDF /Title, ID3, MP4, Opus/Vorbis, PNG tEXt)
    if (!proposed && docTitle) {
      proposed = (docArtist && docTitle.toLowerCase().indexOf(docArtist.toLowerCase()) < 0 && (docTitle.length + docArtist.length + 3) <= 105)
        ? (docTitle + ' — ' + docArtist)
        : docTitle;
      speaker = docArtist;
      source = 'media_metadata';
      confidence = 'high';
      reason = e.mediaMeta && e.mediaMeta.format ? ('From ' + e.mediaMeta.format + ' metadata') : 'From embedded metadata';
    }

    // Priority 3: Verified webpage title (e.g. YouTube oEmbed or Vedabase/Vanisource URL)
    if (!proposed && webTitle) {
      proposed = (webAuthor && webTitle.toLowerCase().indexOf(webAuthor.toLowerCase()) < 0 && (webTitle.length + webAuthor.length + 3) <= 105)
        ? (webTitle + ' · ' + webAuthor)
        : webTitle;
      speaker = webAuthor;
      source = 'webpage_title';
      confidence = 'high';
      reason = 'From public webpage title';
    }
    if (!proposed && urlMeta && urlMeta.title) {
      proposed = urlMeta.title;
      source = urlMeta.source;
      confidence = 'high';
      reason = 'From devotional URL';
    }

    // Priority 4: On-device OCR recognized text (images & scanned PDFs — ONLY when usable!)
    if (!proposed && ocrInfo && ocrInfo.usable && ocrInfo.headline) {
      var hl = ocrInfo.headline;
      if (ocrInfo.scriptureRefs.length && hl.toLowerCase().indexOf(ocrInfo.scriptureRefs[0].toLowerCase()) < 0 && (ocrInfo.scriptureRefs[0].length + hl.length + 3) <= 95) {
        proposed = ocrInfo.scriptureRefs[0] + ' — ' + hl;
      } else {
        proposed = hl;
      }
      source = 'ocr';
      confidence = (ocrInfo.honestFallbackUsed || ocrInfo.bodyHeadlineConf >= 68) ? 'high' : 'review';
      reason = ocrInfo.reason;
    }

    // Priority 5: Accompanying WhatsApp message
    if (!proposed && accClean) {
      var accSnip = cleanTitleSnippet(accClean, 84);
      if (accSnip && accSnip.length >= 8 && !isGenericTitle(accSnip, fileName) && !CHATTER_PATTERNS.some(function (re) { return re.test(accSnip); })) {
        var accDev = countMatches(accSnip, DEVOTIONAL_TERMS) + (extractScriptureRefs(accSnip).length ? 1 : 0);
        var accLogi = LOGISTICS_PATTERNS.some(function (re) { return re.test(accSnip); }) || NON_DEVOTIONAL_CONTENT_PATTERNS.some(function (re) { return re.test(accSnip); });
        if (!accLogi) {
          proposed = accSnip;
          source = 'accompanying_message';
          confidence = accDev >= 1 ? 'high' : 'review';
          reason = accDev >= 1 ? 'From accompanying message' : 'Accompanying message · review';
        }
      }
    }

    // Priority 6: Descriptive non-generic original filename
    if (!proposed && niceFile) {
      proposed = niceFile;
      source = 'filename';
      confidence = (countMatches(niceFile, DEVOTIONAL_TERMS) >= 1 || extractScriptureRefs(niceFile).length > 0) ? 'high' : 'review';
      reason = 'From descriptive filename';
    }

    // Priority 7: Verified scripture reference alone
    if (!proposed && allRefs.length) {
      var cLbl = (CATEGORY_META[cat] && CATEGORY_META[cat].label) || 'Reference';
      proposed = allRefs[0] + ' · ' + cLbl;
      source = 'scripture_ref';
      confidence = 'high';
      reason = 'From verified scripture reference (' + allRefs[0] + ')';
    }

    var sufficient = !!proposed;
    if (!proposed) {
      var fallbackLbl = cat === 'image' ? 'Shared image'
        : cat === 'audio' ? 'Shared audio'
          : cat === 'video' ? 'Shared video'
            : cat === 'pdf' ? 'Shared PDF'
              : cat === 'link' ? 'Shared link'
                : 'Shared devotional resource';
      proposed = fileName ? (fallbackLbl + ' (' + fileName + ')') : fallbackLbl;
      source = 'fallback';
      confidence = 'none';
    }

    var cleanProposed = sanitizeText(proposed, 180);
    var changed = sufficient && cleanProposed !== sanitizeText(e.currentTitle || '', 180);

    return {
      title: cleanProposed,
      sufficientEvidence: sufficient,
      confidence: confidence,
      changed: changed,
      source: source,
      reason: reason,
      scriptureRefs: allRefs.slice(0, 12),
      keywords: allKw.slice(0, 8),
      speaker: speaker,
      ocrExcerpt: (ocrInfo && ocrInfo.usable) ? ocrInfo.text.slice(0, 800) : '',
      ocrRawText: (ocrInfo && ocrInfo.rawText) ? ocrInfo.rawText.slice(0, 1200) : '',
      isPurportQuote: !!(ocrInfo && ocrInfo.isPurportQuote)
    };
  }

  // Strip automatic WhatsApp share boilerplate & personal contact links (including bare wa.me/ and "Photo from <User>")
  function cleanSharedWhatsAppContent(opts) {
    var o = opts || {};
    var selfNames = o.selfNames || [];
    var rawTitle = sanitizeText(o.title || '', 240);
    var rawText = sanitizeText(o.text || '', 4000);
    var rawUrlIn = sanitizeText(o.url || '', 1000);
    var rawUrl = WA_CONTACT_LINK_TEST_RE.test(rawUrlIn) ? '' : safeHref(rawUrlIn);
    var fileName = basenameOf(o.fileName || '');

    var cleanText = stripWhatsAppShareNoise(rawText, selfNames);
    var cleanTitle = stripWhatsAppShareNoise(rawTitle, selfNames);
    if (/^(?:whatsapp|shared\s+from\s+whatsapp|whatsapp\s+share)$/i.test(cleanTitle) || isSelfAccountName(cleanTitle, selfNames)) {
      cleanTitle = '';
    }

    // Merge explicit shared URL if not already present in text
    var combined = cleanText;
    if (rawUrl && combined.indexOf(rawUrl) < 0) {
      combined = combined ? (combined + '\n' + rawUrl) : rawUrl;
    }
    var urls = extractUrls(combined).filter(function (u) { return !WA_CONTACT_LINK_TEST_RE.test(u); });
    var primaryUrl = urls[0] || '';
    var refs = extractScriptureRefs((cleanTitle ? cleanTitle + ' ' : '') + combined + (fileName ? ' ' + fileName : ''));

    var cat = inferCategoryFromName(fileName, o.mimeType || '') || categorizeItem({
      filename: fileName,
      mimeType: o.mimeType || '',
      title: cleanTitle,
      excerpt: combined,
      url: primaryUrl,
      scriptureRefs: refs
    });

    var naming = proposeResourceNaming({
      caption: cleanTitle || cleanText,
      accompanyingText: cleanTitle ? cleanText : '',
      url: primaryUrl,
      fileName: fileName,
      mimeType: o.mimeType || '',
      category: cat,
      scriptureRefs: refs,
      selfNames: selfNames
    });

    return {
      title: naming.title,
      titleIsGeneric: !naming.sufficientEvidence || isGenericTitle(naming.title, fileName),
      titleSource: naming.source,
      titleReason: naming.reason,
      excerpt: combined,
      url: primaryUrl,
      scriptureRefs: naming.scriptureRefs,
      keywords: naming.keywords,
      category: cat,
      originalFileName: fileName,
      strippedBoilerplate: (rawText !== cleanText) || (rawTitle !== cleanTitle) || (!!rawUrlIn && !rawUrl)
    };
  }

  // Non-destructive scan of existing Bhakti Library items with confidence-based selection & rich filter buckets
  function findImprovableLibraryItems(items, opts) {
    var o = opts || {};
    var selfNames = o.selfNames || [];
    var includeManual = !!o.includeManual;
    var out = [];
    (items || []).forEach(function (it) {
      if (!it || it.legacyId || it.status === 'archived') return;
      var meta = parseItemMeta(it);
      var fileName = meta.attachmentName || (meta.drive && meta.drive.name) || (meta.archive && basenameOf(meta.archive.entryPath)) || '';
      var hasNoise = WA_CONTACT_LINK_TEST_RE.test(it.title || '') || WA_SHARE_HEADER_RE.test(it.title || '') || WA_CONTACT_LINK_TEST_RE.test(it.excerpt || '');
      var generic = isGenericTitle(it.title, fileName);

      if (meta.titleManuallyEdited) {
        if (includeManual) {
          out.push({
            item: it,
            meta: meta,
            fileName: fileName,
            hasNoise: hasNoise,
            isManual: true,
            proposal: {
              title: it.title, sufficientEvidence: true, confidence: 'high', changed: false,
              source: 'manual', reason: 'Manually approved title (protected)',
              scriptureRefs: it.scriptureRefs || [], keywords: [], speaker: '', ocrExcerpt: ''
            },
            autoApprove: false,
            buckets: ['manual_edited'],
            canScanMedia: false,
            mediaLocation: 'none'
          });
        }
        return; // Never modify manually edited titles!
      }

      if (!generic && !hasNoise) return;

      var storedOcrText = (meta.ocr && (meta.ocr.cleanText || meta.ocr.text)) || null;
      var storedOcrConf = (meta.ocr && meta.ocr.confidence != null) ? meta.ocr.confidence : null;

      // Instant 0-KB local metadata pass (never downloads media automatically!)
      var proposal = proposeResourceNaming({
        currentTitle: it.title,
        caption: it.excerpt || '',
        accompanyingText: meta.accompanyingText || '',
        url: it.url || '',
        fileName: fileName,
        mimeType: meta.mimeType || (meta.drive && meta.drive.mimeType) || '',
        category: it.category,
        scriptureRefs: it.scriptureRefs || [],
        ocrText: storedOcrText,
        ocrConfidence: storedOcrConf,
        selfNames: selfNames
      });

      var hasDrive = !!(meta.drive && meta.drive.fileId);
      var hasArchive = !!(meta.archive && meta.archive.fileId && meta.archive.entryPath);
      var scannableCat = (it.category === 'image' || it.category === 'pdf' || it.category === 'audio' || it.category === 'video');
      var canScanMedia = scannableCat && (hasDrive || hasArchive);

      var buckets = [];
      if (generic) buckets.push('missing_generic');
      if (it.category === 'image' || it.category === 'pdf') buckets.push('images_ocr');
      if (it.category === 'audio' || it.category === 'video') buckets.push('audio_video');
      if ((it.scriptureRefs && it.scriptureRefs.length) || (proposal.scriptureRefs && proposal.scriptureRefs.length) || it.category === 'scripture') buckets.push('scripture');
      if (safeHref(it.url || '') || it.category === 'link') buckets.push('links');
      if (hasNoise) buckets.push('boilerplate');

      // Default-select ONLY high-confidence well-supported improvements (leave ambiguous suggestions UNCHECKED!)
      var autoApprove = !!(proposal.changed && proposal.sufficientEvidence && proposal.confidence === 'high');

      out.push({
        item: it,
        meta: meta,
        fileName: fileName,
        hasNoise: hasNoise,
        isManual: false,
        proposal: proposal,
        autoApprove: autoApprove,
        buckets: buckets,
        canScanMedia: canScanMedia,
        mediaLocation: hasDrive ? 'drive' : (hasArchive ? 'archive' : 'none')
      });
    });
    return out;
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
    var resUrls = (urls || []).filter(function (u) { return !isExcludedUrl(u); });
    if (resUrls.length > 0 && resUrls.some(function (u) { return DEVOTIONAL_RESOURCE_URL_RE.test(u) || /\.pdf(?:\?|$)/i.test(u); })) return false;
    var full = cleanMessageBody(text);
    if (!full) return true;
    var core = stripLeadingGreeting(full);
    if (!core || core.length < 18) return true;
    if (CHATTER_PATTERNS.some(function (re) { return re.test(full) || re.test(core); })) return true;
    var devHits = countMatches(core, DEVOTIONAL_TERMS);
    var advHits = countMatches(core, ADVICE_SIGNALS);
    if (devHits === 0 && NON_DEVOTIONAL_CONTENT_PATTERNS.some(function (re) { return re.test(full); })) return true;
    if (devHits === 0 && advHits === 0 && LOGISTICS_PATTERNS.some(function (re) { return re.test(full); })) return true;
    return false;
  }

  // Deterministic local classifier: never assigns guidance solely from sender, excludes job/search/ad URLs!
  function classifyMessage(opts) {
    var o = opts || {};
    var full = cleanMessageBody(o.excerpt || o.text || '');
    var core = stripLeadingGreeting(full);
    var urls = Array.isArray(o.urls) ? o.urls : extractUrls(full);
    var resourceUrls = urls.filter(function (u) { return !isExcludedUrl(u); });
    var excludedUrls = urls.filter(function (u) { return isExcludedUrl(u); });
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
    var isNonDevotional = NON_DEVOTIONAL_CONTENT_PATTERNS.some(function (re) { return re.test(full); }) ||
      (excludedUrls.length > 0 && resourceUrls.length === 0 && urls.some(function (u) { return NON_DEVOTIONAL_URL_RE.test(u); }));
    var isLogi = (excludedUrls.length > 0 && resourceUrls.length === 0) || LOGISTICS_PATTERNS.some(function (re) { return re.test(full); });
    var endsQ = /\?\s*$/.test(core);
    var startsQ = QUESTION_START_RE.test(core);
    var isQuestion = (startsQ || endsQ) && !(advHits >= 2 && core.length >= 130);
    var hasScriptureUrl = resourceUrls.some(function (u) { return SCRIPTURE_URL_RE.test(u); });

    // 2b. Exclude clearly unrelated job listings, search results, shopping & ads when no scripture/devotional content
    if (isNonDevotional && refs.length === 0 && devHits === 0) {
      return {
        category: 'note',
        confidence: 'low',
        autoSelect: false,
        lowValue: true,
        kind: 'non_devotional',
        speakerRole: role,
        reason: 'Job listing, search, or non-devotional link'
      };
    }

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

    // 4. Shared links: high confidence ONLY for recognized devotional/media/study URLs or links with devotional context!
    if (resourceUrls.length > 0) {
      var u0 = resourceUrls[0];
      var linkCat = 'link';
      if (/(youtube\.com\/watch|youtu\.be\/|youtube\.com\/shorts|vimeo\.com\/)/i.test(u0)) linkCat = 'video';
      else if (/(soundcloud\.com|spotify\.com|iskcondesiretree\.com\/.*audio|audio\.iskcondesiretree)/i.test(u0)) linkCat = 'audio';
      else if (/\.pdf(?:\?|$)/i.test(u0)) linkCat = 'pdf';

      var isKnownDevotionalOrMedia = DEVOTIONAL_RESOURCE_URL_RE.test(u0) || /\.pdf(?:\?|$)/i.test(u0);
      var textWithoutUrls = core.replace(/https?:\/\/\S+/gi, '').trim();
      var hasDevContext = countMatches(textWithoutUrls, DEVOTIONAL_TERMS) >= 1;

      if (isKnownDevotionalOrMedia || hasDevContext) {
        return {
          category: linkCat,
          confidence: 'high',
          autoSelect: true,
          lowValue: false,
          kind: 'link',
          speakerRole: role,
          reason: linkCat === 'video' ? 'Shared video link' : linkCat === 'audio' ? 'Shared audio link' : linkCat === 'pdf' ? 'Shared PDF link' : 'Shared devotional / study link'
        };
      }
      // Generic external link with no devotional context -> optional review (NEVER auto-selected!)
      return {
        category: 'link',
        confidence: 'review',
        autoSelect: false,
        lowValue: false,
        kind: 'link_review',
        speakerRole: role,
        reason: 'External link · review (no devotional context)'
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
    return /^(?:img|vid|aud|ptt|doc|stk|wa|pxl|dji|mov|dsc|photo|image|video|audio|screenshot|screen[-_]?recording)[-_ ]?\d/i.test(b) ||
      /^whatsapp\s+(?:image|video|audio|ptt|document)\s+\d/i.test(b) ||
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

  function buildAttachmentTitle(filename, caption, accompanyingText, cat, sender, selfNames) {
    var capClean = caption ? cleanTitleSnippet(stripWhatsAppShareNoise(caption, selfNames), 84) : '';
    if (capClean && capClean.length >= 6 && !CHATTER_PATTERNS.some(function (re) { return re.test(capClean); })) {
      return capClean;
    }
    var accClean = accompanyingText ? cleanTitleSnippet(stripWhatsAppShareNoise(accompanyingText, selfNames), 84) : '';
    if (accClean && accClean.length >= 8 && !CHATTER_PATTERNS.some(function (re) { return re.test(accClean); })) {
      return accClean;
    }
    var base = basenameOf(filename || '');
    if (base && !isGenericMediaFilename(base)) {
      return base.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    }
    var catLabel = (CATEGORY_META[cat] && CATEGORY_META[cat].label) || 'Media';
    var safeSender = (sender && !isSelfAccountName(sender, selfNames)) ? sender : '';
    return (safeSender ? (catLabel + ' from ' + safeSender + ' · ') : '') + (base || catLabel);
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
        var niceAttTitle = buildAttachmentTitle(em.att.filename, em.att.caption, accText, cat, em.sender, o.selfNames);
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
              storageStatus: 'cloud_only',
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
      var resUrls = em.urls.filter(function (u) { return !isExcludedUrl(u); });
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
        storageStatus: 'cloud_only',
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

    var sizeCandidate = null;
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

      // Only a cryptographic checksum proves identical file content; filename + size is a strong suggestion requiring user confirmation.
      if (hashMatch) {
        return { kind: 'verified', reason: 'checksum', item: it };
      }
      if (sizeMatch && !sizeCandidate) sizeCandidate = it;
      if (!filenameCandidate) filenameCandidate = it;
    }
    if (sizeCandidate) {
      return { kind: 'suggested', reason: 'filename+size', item: sizeCandidate };
    }
    if (filenameCandidate) {
      return { kind: 'suggested', reason: 'filename-only', item: filenameCandidate };
    }
    return { kind: 'none', item: null };
  }

  // ---- Filtering, Study Relevance, Archived Filter, Review Queue & Obsidian Export ----
  function filterLibrary(items, opts) {
    var o = opts || {};
    var q = String(o.query || '').trim().toLowerCase();
    var cat = o.category || 'all';
    var src = o.source || 'all';
    var tab = o.tab || 'recent'; // recent | favorites | study | review | archived | all
    var studyTokens = (o.studyTokens || []).map(function (t) { return String(t || '').toLowerCase(); }).filter(Boolean);

    return (items || []).filter(function (it) {
      if (!it) return false;
      if (tab === 'archived') {
        if (it.status !== 'archived') return false;
      } else {
        if (it.status === 'archived') return false;
      }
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
          var metaS = parseItemMeta(it);
          var ocrS = (metaS.ocr && (metaS.ocr.cleanText || metaS.ocr.text)) || '';
          var hayS = [it.title, it.excerpt, ocrS, (it.scriptureRefs || []).join(' '), (it.tags || []).join(' ')].join(' ').toLowerCase();
          var hit = studyTokens.some(function (tok) { return hayS.indexOf(tok) >= 0; });
          if (!hit) return false;
        }
      }
      if (cat && cat !== 'all' && it.category !== cat) return false;
      if (src && src !== 'all' && it.sourceType !== src) return false;
      if (q) {
        var metaQ = parseItemMeta(it);
        var ocrQ = (metaQ.ocr && (metaQ.ocr.cleanText || metaQ.ocr.text)) || '';
        var ocrKwQ = (metaQ.ocr && Array.isArray(metaQ.ocr.keywords)) ? metaQ.ocr.keywords.join(' ') : '';
        var hay = [it.title, it.excerpt, it.sender, it.sourceLabel, it.notes, ocrQ, ocrKwQ, (it.scriptureRefs || []).join(' '), (it.tags || []).join(' ')].join(' ').toLowerCase();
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
      var stLbl = displayStorageStatus(it).label;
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
    if (it.importKind === 'omitted' || it.importKind === 'non_devotional' || it.importKind === 'system' || it.importKind === 'chatter') return 'noise';
    if (it.entityType === 'attachment' || it.importKind === 'attachment') return 'attachments';
    if (it.importKind === 'self_question' || it.importKind === 'self_reflection') return 'self';
    if (it.importKind === 'scripture' || (it.category === 'scripture' && !it.lowValue)) return 'scripture';
    if (it.importKind === 'link' || it.importKind === 'link_review') return 'links';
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

  /* ---------- Pure-JS Content Hashes (MD5 for Drive md5Checksum & CRC-32 for ZIP archive.crc32) ---------- */
  var CRC32_TBL = null;
  function crc32Unsigned(u8) {
    if (!CRC32_TBL) {
      CRC32_TBL = new Uint32Array(256);
      for (var i = 0; i < 256; i++) {
        var c = i;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        CRC32_TBL[i] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var j = 0; j < u8.length; j++) crc = CRC32_TBL[(crc ^ u8[j]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function md5Hex(u8) {
    var len = u8.length;
    var numWords = (((len + 8) >>> 6) + 1) << 4;
    var words = new Uint32Array(numWords);
    for (var i = 0; i < len; i++) words[i >>> 2] |= u8[i] << ((i & 3) << 3);
    words[len >>> 2] |= 0x80 << ((len & 3) << 3);
    var bitLen = len * 8;
    words[numWords - 2] = bitLen >>> 0;
    words[numWords - 1] = Math.floor(bitLen / 0x100000000) >>> 0;

    var a0 = 0x67452301, b0 = 0xEFCDAB89, c0 = 0x98BADCFE, d0 = 0x10325476;
    var S = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
    ];
    var K = [
      0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
      0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
      0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
      0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
      0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
      0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
      0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
      0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
    ];

    for (var offset = 0; offset < words.length; offset += 16) {
      var A = a0, B = b0, C = c0, D = d0;
      for (var r = 0; r < 64; r++) {
        var F, g;
        if (r < 16) { F = (B & C) | ((~B) & D); g = r; }
        else if (r < 32) { F = (D & B) | ((~D) & C); g = (5 * r + 1) & 15; }
        else if (r < 48) { F = B ^ C ^ D; g = (3 * r + 5) & 15; }
        else { F = C ^ (B | (~D)); g = (7 * r) & 15; }
        var tmp = D;
        D = C;
        C = B;
        var sum = (A + F + K[r] + words[offset + g]) >>> 0;
        var sh = S[r];
        B = (B + (((sum << sh) | (sum >>> (32 - sh))) >>> 0)) >>> 0;
        A = tmp;
      }
      a0 = (a0 + A) >>> 0;
      b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0;
      d0 = (d0 + D) >>> 0;
    }

    function leHex(n) {
      var s = '';
      for (var b = 0; b < 4; b++) s += ('0' + ((n >>> (b * 8)) & 0xFF).toString(16)).slice(-2);
      return s;
    }
    return leHex(a0) + leHex(b0) + leHex(c0) + leHex(d0);
  }

  /* ---------- Cross-Source Duplicate Detection & Persistent Share Inbox Reconciliation ---------- */
  // Strictly distinguishes cryptographic/ID proof from filename+size suggestions; NEVER infers archival from filename/size alone!
  function detectCrossSourceMatch(probe, existingItems) {
    var p = probe || {};
    var pName = basenameOf(p.fileName || '').toLowerCase();
    var pSize = Number(p.sizeBytes || 0);
    var pMd5 = String(p.md5 || '').toLowerCase();
    var pSha = String(p.sha256 || '').toLowerCase();
    var pCrc = (p.crc32 != null) ? (Number(p.crc32) >>> 0) : null;
    var pDriveId = String(p.driveFileId || '');
    var pFp = String(p.fingerprint || '');

    var verifiedDrive = null;
    var verifiedArchive = null;
    var suggestedDrive = null;
    var suggestedArchive = null;
    var differentContentSameName = null;

    (existingItems || []).forEach(function (it) {
      if (!it || it.legacyId || it.status === 'archived') return;
      var meta = parseItemMeta(it);
      var d = meta.drive || null;
      var ar = meta.archive || null;

      // 1. Exact verified Drive file ID or committed fingerprint match
      if (pDriveId && d && d.fileId === pDriveId) {
        verifiedDrive = { kind: 'verified_drive', proof: 'drive_file_id', item: it };
        return;
      }
      if (pFp && it.fingerprint === pFp && (it.storageStatus === 'archived_verified' || !pName)) {
        verifiedDrive = { kind: 'verified_drive', proof: 'fingerprint', item: it };
        return;
      }

      // 2. Cryptographic MD5 / SHA-256 content match against a verified Drive item
      var itemMd5 = String((d && d.md5Checksum) || meta.contentMd5 || meta.contentHash || '').toLowerCase();
      var itemSha = String(meta.contentSha256 || '').toLowerCase();
      if (d && d.fileId && it.storageStatus === 'archived_verified') {
        if ((pMd5 && itemMd5 && pMd5 === itemMd5) || (pSha && itemSha && pSha === itemSha)) {
          if (!verifiedDrive) verifiedDrive = { kind: 'verified_drive', proof: pMd5 && itemMd5 === pMd5 ? 'md5' : 'sha256', item: it };
          return;
        }
      }

      // 3. Exact ZIP archive entry CRC-32 + byte size match (for WhatsApp ZIP vs Android Share dedupe!)
      if (ar && ar.fileId && ar.entryPath && pCrc != null && pSize > 0) {
        var arSize = Number(ar.uncompressedSize || meta.sizeBytes || 0);
        var arCrc = (ar.crc32 != null) ? (Number(ar.crc32) >>> 0) : null;
        if (arSize === pSize && arCrc != null && arCrc === pCrc) {
          if (!verifiedArchive) verifiedArchive = { kind: 'verified_archive', proof: 'crc32+size', item: it };
          return;
        }
      }

      // 4. Filename / size suggestion (NEVER proof!)
      var aName = basenameOf(meta.attachmentName || (d && d.name) || (ar && ar.entryPath) || '').toLowerCase();
      if (!pName || !aName || aName !== pName) return;
      var aSize = Number((d && d.sizeBytes) || meta.sizeBytes || (ar && ar.uncompressedSize) || 0);
      var sizeEq = !!(pSize > 0 && aSize > 0 && pSize === aSize);

      if (d && d.fileId && it.storageStatus === 'archived_verified') {
        if (pMd5 && itemMd5 && pMd5 !== itemMd5) {
          differentContentSameName = { kind: 'different_content', item: it };
        } else if (!suggestedDrive || sizeEq) {
          suggestedDrive = { kind: 'suggested_drive', proof: sizeEq ? 'filename+size' : 'filename', item: it };
        }
      } else if (ar && ar.fileId && ar.entryPath) {
        var arCrc2 = (ar.crc32 != null) ? (Number(ar.crc32) >>> 0) : null;
        if (pCrc != null && arCrc2 != null && (arCrc2 !== pCrc || (aSize > 0 && pSize > 0 && aSize !== pSize))) {
          differentContentSameName = { kind: 'different_content', item: it };
        } else if (!suggestedArchive || sizeEq) {
          suggestedArchive = { kind: 'suggested_archive', proof: sizeEq ? 'filename+size' : 'filename', item: it };
        }
      }
    });

    if (verifiedDrive) return verifiedDrive;
    if (verifiedArchive) return verifiedArchive;
    if (suggestedDrive) return suggestedDrive;
    if (suggestedArchive) return suggestedArchive;
    if (differentContentSameName) return differentContentSameName;
    return { kind: 'none', proof: 'none', item: null };
  }

  function reconcilePendingShare(rec, cloudItems, probe) {
    if (!rec) return { action: 'none', stage: 'completed', match: null };
    var firstFile = (rec.files && rec.files[0]) || null;
    var p = Object.assign({
      fileName: firstFile ? firstFile.name : '',
      sizeBytes: firstFile ? firstFile.size : 0,
      driveFileId: (rec.verifiedDriveMeta && rec.verifiedDriveMeta.fileId) || '',
      fingerprint: rec.committedFingerprint || '',
      md5: rec.localMd5 || '',
      crc32: rec.localCrc32 != null ? rec.localCrc32 : null,
      sha256: rec.localSha256 || ''
    }, probe || {});

    var match = detectCrossSourceMatch(p, cloudItems);

    // 1. Cryptographically or ID-proven already uploaded & saved in cloud -> SAFE automatic inbox cleanup!
    if (match.kind === 'verified_drive') {
      return {
        action: 'auto_cleanup',
        stage: 'completed',
        proof: match.proof,
        item: match.item,
        reason: 'Verified in Google Drive & Bhakti Library (' + match.proof + ')'
      };
    }

    // 2. Uploaded & verified in Drive locally, awaiting Firestore commit (never re-upload!)
    if (rec.verifiedDriveMeta && rec.verifiedDriveMeta.fileId && rec.verifiedDriveMeta.verified) {
      return {
        action: 'resume_commit',
        stage: 'uploaded_uncommitted',
        proof: 'local_verified_drive',
        item: null,
        reason: 'Already uploaded & verified in Drive — finish saving metadata'
      };
    }

    // 3. Exact content duplicate of an existing ZIP archive entry (CRC-32 + size match!)
    if (match.kind === 'verified_archive') {
      return {
        action: 'verified_archive_duplicate',
        stage: 'waiting_upload',
        proof: match.proof,
        item: match.item,
        reason: 'Identical file already exists inside your WhatsApp ZIP archive'
      };
    }

    // 4. Filename/size suggestion against a verified Drive item (requires cryptographic MD5 check or explicit user confirmation!)
    if (match.kind === 'suggested_drive') {
      return {
        action: 'suggest_verified_drive',
        stage: rec.stage || 'waiting_upload',
        proof: match.proof,
        item: match.item,
        reason: 'Same filename' + (match.proof === 'filename+size' ? ' & exact size' : '') + ' already in Drive — verify hash before clearing'
      };
    }

    // 5. Filename/size suggestion against a ZIP entry
    if (match.kind === 'suggested_archive') {
      return {
        action: 'suggest_archive_match',
        stage: rec.stage || 'waiting_upload',
        proof: match.proof,
        item: match.item,
        reason: 'Similar filename in WhatsApp ZIP archive (unverified content)'
      };
    }

    return {
      action: rec.lastError ? 'failed' : 'pending_upload',
      stage: rec.lastError ? 'failed' : (rec.stage || 'waiting_upload'),
      proof: match.kind === 'different_content' ? 'different_content' : 'none',
      item: null,
      reason: match.kind === 'different_content' ? 'Different image content than earlier file with same name' : 'Waiting for upload'
    };
  }

  // Separate Resource Content from OCR & Personal Reflections: NEVER put raw OCR into item.excerpt!
  function buildSharedLibraryItem(rec, draft, driveMeta, storageStatus, todayKey) {
    var firstFile = (rec && rec.files && rec.files[0]) || null;
    var title = sanitizeText(draft && draft.title, 220) || (firstFile && firstFile.name) || 'Shared devotional resource';
    var cat = (draft && CATEGORIES.indexOf(draft.category) >= 0) ? draft.category : 'note';
    var src = (draft && SOURCE_TYPES.indexOf(draft.sourceType) >= 0) ? draft.sourceType : 'share_target';
    var body = sanitizeText(draft && draft.excerpt, 2500);
    var explicitUrl = safeHref((draft && draft.url) || '');
    var itemUrls = extractUrls(body);
    var finalUrl = explicitUrl || itemUrls[0] || '';
    var ocrClean = sanitizeText((draft && (draft.ocrCleanText || draft.ocrExcerpt)) || '', 900);
    var ocrRaw = sanitizeText((draft && draft.ocrRawText) || '', 1200);

    var refSet = {}, itemRefs = [];
    extractScriptureRefs(title + ' ' + body + ' ' + ocrClean).concat((draft && draft.scriptureRefs) || []).forEach(function (r) {
      if (r && !refSet[r]) { refSet[r] = true; itemRefs.push(r); }
    });

    var tagSet = {}, itemTags = [];
    [cat, 'shared'].concat((draft && draft.keywords) || []).concat(extractKeywordsFromText(title + ' ' + body + ' ' + ocrClean, 6)).forEach(function (tg) {
      var cleanTag = sanitizeText(tg, 36);
      if (cleanTag && !tagSet[cleanTag.toLowerCase()] && itemTags.length < 16) {
        tagSet[cleanTag.toLowerCase()] = true;
        itemTags.push(cleanTag);
      }
    });

    var fp = (driveMeta && driveMeta.fileId)
      ? fingerprintResource({ driveFileId: driveMeta.fileId })
      : (firstFile
        ? fingerprintAttachment({ sourceType: src, attachmentName: firstFile.name, sizeBytes: firstFile.size })
        : fingerprintResource({ sourceType: src, url: finalUrl, title: title, excerpt: body }));

    var sender = src === 'whatsapp_anjana' ? 'Anjana' : src === 'whatsapp_raj' ? 'Raj' : '';
    var finalStorage = storageStatus || ((driveMeta && driveMeta.fileId) ? 'archived_verified' : (firstFile ? 'upload_pending' : 'cloud_only'));

    var metaObj = {
      drive: driveMeta || null,
      attachmentName: firstFile ? firstFile.name : '',
      sizeBytes: (driveMeta && driveMeta.sizeBytes) || (firstFile ? firstFile.size : 0),
      mimeType: (driveMeta && driveMeta.mimeType) || (firstFile ? firstFile.type : '')
    };
    if (rec && rec.localMd5) metaObj.contentMd5 = rec.localMd5;
    if (driveMeta && driveMeta.md5Checksum) metaObj.contentMd5 = String(driveMeta.md5Checksum).toLowerCase();
    if (rec && rec.localSha256) metaObj.contentSha256 = rec.localSha256;
    if (rec && rec.localCrc32 != null) metaObj.contentCrc32 = rec.localCrc32 >>> 0;
    if (draft && draft.titleManuallyEdited) metaObj.titleManuallyEdited = true;
    if (draft && draft.namingSource) metaObj.namingSource = sanitizeText(draft.namingSource, 40);
    if (ocrClean || ocrRaw) {
      metaObj.ocr = {
        cleanText: ocrClean,
        rawText: ocrRaw || ocrClean,
        confidence: Number((draft && draft.ocrConfidence) || 0),
        keywords: ((draft && draft.keywords) || []).slice(0, 8),
        isPurportQuote: !!(draft && draft.isPurportQuote),
        scannedAt: Date.now()
      };
    }

    return {
      fingerprint: fp,
      entityType: firstFile ? 'attachment' : 'resource',
      title: title,
      category: cat,
      sourceType: src,
      sourceLabel: SOURCE_LABELS[src] || 'Shared',
      sender: sender,
      originDate: todayKey || new Date().toISOString().slice(0, 10),
      originTimestamp: (rec && rec.createdAt) || Date.now(),
      // Strictly genuine caption/teaching ONLY — NEVER raw OCR output!
      excerpt: body,
      url: finalUrl,
      scriptureRefs: itemRefs.slice(0, 12),
      tags: itemTags,
      storageStatus: finalStorage,
      status: finalStorage === 'upload_pending' ? 'inbox' : 'saved',
      favorite: false,
      notes: '',
      metaJson: JSON.stringify(metaObj)
    };
  }

  // Merge a newly verified standalone Drive copy onto an existing ZIP-indexed library record without losing provenance!
  function mergeDriveIntoExistingArchiveItem(existingItem, driveMeta, draft, rec) {
    var meta = parseItemMeta(existingItem);
    meta.drive = driveMeta;
    delete meta.suggestedDriveMatch;
    if (driveMeta && driveMeta.md5Checksum) meta.contentMd5 = String(driveMeta.md5Checksum).toLowerCase();
    else if (rec && rec.localMd5) meta.contentMd5 = rec.localMd5;
    if (rec && rec.localSha256) meta.contentSha256 = rec.localSha256;
    if (draft && (draft.ocrCleanText || draft.ocrExcerpt || draft.ocrRawText)) {
      meta.ocr = {
        cleanText: sanitizeText(draft.ocrCleanText || draft.ocrExcerpt || '', 900),
        rawText: sanitizeText(draft.ocrRawText || draft.ocrCleanText || draft.ocrExcerpt || '', 1200),
        confidence: Number(draft.ocrConfidence || 0),
        keywords: (draft.keywords || []).slice(0, 8),
        isPurportQuote: !!draft.isPurportQuote,
        scannedAt: Date.now()
      };
    }
    var refSet = {}, mergedRefs = [];
    (existingItem.scriptureRefs || []).concat((draft && draft.scriptureRefs) || []).forEach(function (r) {
      if (r && !refSet[r] && mergedRefs.length < 16) { refSet[r] = true; mergedRefs.push(r); }
    });
    var tagSet = {}, mergedTags = [];
    (existingItem.tags || []).concat((draft && draft.keywords) || []).forEach(function (tg) {
      var ct = sanitizeText(tg, 36);
      if (ct && !tagSet[ct.toLowerCase()] && mergedTags.length < 16) { tagSet[ct.toLowerCase()] = true; mergedTags.push(ct); }
    });
    var keepExistingTitle = meta.titleManuallyEdited || !isGenericTitle(existingItem.title, meta.attachmentName);
    var nextTitle = keepExistingTitle ? existingItem.title : ((draft && draft.title && !isGenericTitle(draft.title, meta.attachmentName)) ? sanitizeText(draft.title, 220) : existingItem.title);
    if (!keepExistingTitle && draft && draft.titleManuallyEdited && nextTitle !== existingItem.title) {
      meta.titleManuallyEdited = true;
    }
    return Object.assign({}, existingItem, {
      title: nextTitle,
      storageStatus: 'archived_verified',
      status: 'saved',
      scriptureRefs: mergedRefs,
      tags: mergedTags,
      metaJson: JSON.stringify(meta)
    });
  }

  // Explicit 6-state crash-safe, idempotent Share Target finalization state machine:
  // waiting_upload -> uploading -> uploaded_uncommitted -> saved_awaiting_cleanup -> completed (or failed)
  async function runShareFinalization(opts) {
    var o = opts || {};
    var rec = o.rec;
    if (!rec) throw new Error('Missing shared item record');
    var firstFile = (rec.files && rec.files[0]) || null;
    var mode = o.mode || (firstFile ? 'upload' : 'metadata_only');
    var onStage = typeof o.onStage === 'function' ? o.onStage : function () {};
    var putPending = typeof o.putPending === 'function' ? o.putPending : function () { return Promise.resolve(); };
    var deletePending = typeof o.deletePending === 'function' ? o.deletePending : function () { return Promise.resolve(); };
    var saveLibraryItem = o.saveLibraryItem;

    // 1. Snapshot and persist draft BEFORE any async upload/DOM mutation
    var draft = {
      title: sanitizeText(o.draft && o.draft.title, 220) || (firstFile && firstFile.name) || 'Shared devotional resource',
      category: (o.draft && CATEGORIES.indexOf(o.draft.category) >= 0) ? o.draft.category : 'note',
      sourceType: (o.draft && SOURCE_TYPES.indexOf(o.draft.sourceType) >= 0) ? o.draft.sourceType : 'share_target',
      excerpt: sanitizeText(o.draft && o.draft.excerpt, 2500),
      url: safeHref((o.draft && o.draft.url) || ''),
      scriptureRefs: Array.isArray(o.draft && o.draft.scriptureRefs) ? o.draft.scriptureRefs.slice(0, 12) : [],
      keywords: Array.isArray(o.draft && o.draft.keywords) ? o.draft.keywords.slice(0, 8) : [],
      ocrExcerpt: sanitizeText((o.draft && (o.draft.ocrCleanText || o.draft.ocrExcerpt)) || '', 900),
      ocrCleanText: sanitizeText((o.draft && (o.draft.ocrCleanText || o.draft.ocrExcerpt)) || '', 900),
      ocrRawText: sanitizeText((o.draft && o.draft.ocrRawText) || '', 1200),
      ocrConfidence: Number((o.draft && o.draft.ocrConfidence) || 0),
      isPurportQuote: !!(o.draft && o.draft.isPurportQuote),
      namingSource: sanitizeText((o.draft && o.draft.namingSource) || '', 40),
      titleManuallyEdited: !!(o.draft && o.draft.titleManuallyEdited)
    };
    rec.draft = draft;
    rec.lastError = '';
    rec.updatedAt = Date.now();
    await putPending(rec);

    try {
      // Fast-path: if already saved_awaiting_cleanup from a previous interrupted cleanup, just clear inbox!
      if (rec.stage === 'saved_awaiting_cleanup' && rec.committedFingerprint && (rec.verifiedDriveMeta || !firstFile)) {
        onStage('cleanup', 'Finishing cleanup of temporary copy…');
        await deletePending(rec.id);
        onStage('completed', 'Already saved — temporary copy cleaned up ✓');
        return {
          ok: true,
          stage: 'completed',
          item: null,
          driveMeta: rec.verifiedDriveMeta || null,
          uploaded: false,
          cleanedUp: true
        };
      }

      if (mode === 'metadata_only') {
        onStage('saving', 'Saving to Bhakti Library…');
        var metaItem = buildSharedLibraryItem(rec, draft, null, firstFile ? 'upload_pending' : 'cloud_only', o.todayKey);
        await saveLibraryItem(metaItem);
        if (!firstFile) {
          rec.stage = 'saved_awaiting_cleanup';
          rec.committedFingerprint = metaItem.fingerprint;
          await putPending(rec);
          await deletePending(rec.id);
          onStage('completed', 'Saved to Bhakti Library ✓');
          return { ok: true, stage: 'completed', item: metaItem, uploaded: false, cleanedUp: true };
        }
        rec.stage = 'waiting_upload';
        rec.committedFingerprint = metaItem.fingerprint;
        rec.updatedAt = Date.now();
        await putPending(rec);
        onStage('completed', 'Metadata saved — temporary file kept safely until Drive upload');
        return { ok: true, stage: 'waiting_upload', item: metaItem, uploaded: false, cleanedUp: false };
      }

      var verified = (rec.verifiedDriveMeta && rec.verifiedDriveMeta.fileId && rec.verifiedDriveMeta.verified)
        ? rec.verifiedDriveMeta
        : null;
      var didUpload = false;

      if (!verified) {
        if (mode === 'link_existing') {
          onStage('linking', 'Selecting existing Drive file…');
          var picked = await o.pickExistingDriveFile();
          if (!picked || !picked.fileId) {
            var cancelPickErr = new Error('Drive file selection canceled — temporary copy kept safely.');
            cancelPickErr.code = 'PICK_CANCELED';
            throw cancelPickErr;
          }
          verified = Object.assign({}, picked, { verified: true });
          rec.verifiedDriveMeta = verified;
          rec.stage = 'uploaded_uncommitted';
          rec.lastError = '';
          rec.updatedAt = Date.now();
          await putPending(rec);
        } else {
          if (!firstFile) throw new Error('No file attached to upload');
          onStage('folder', 'Checking private Drive folder…');
          var folder = await o.resolveFolder();
          if (!folder || !folder.folderId) {
            var cancelFolderErr = new Error('Folder selection canceled — nothing was uploaded to Drive root.');
            cancelFolderErr.code = 'FOLDER_SELECTION_CANCELED';
            throw cancelFolderErr;
          }
          rec.stage = 'uploading';
          rec.updatedAt = Date.now();
          await putPending(rec);

          onStage('uploading', 'Uploading to ' + (folder.name || 'private Drive') + '…', { folder: folder });
          var up = await o.uploadFile({
            blob: firstFile.blob,
            name: firstFile.name,
            mimeType: firstFile.type,
            parentFolderId: folder.folderId,
            resumeSessionUri: rec.resumeSessionUri || '',
            onSessionUri: async function (uri) {
              // Persist resumable session URI only (never OAuth token!) for byte-offset resume after interruptions
              if (uri) {
                rec.resumeSessionUri = uri;
                rec.updatedAt = Date.now();
                await putPending(rec);
              }
            }
          });
          if (!up || !up.verified || !up.fileId) {
            throw new Error('Drive upload could not be verified — temporary copy kept safely.');
          }
          verified = up;
          didUpload = true;
          delete rec.resumeSessionUri;
          // Persist verified Drive file ID BEFORE attempting Firestore metadata commit!
          rec.verifiedDriveMeta = verified;
          rec.stage = 'uploaded_uncommitted';
          rec.lastError = '';
          rec.updatedAt = Date.now();
          await putPending(rec);
        }
      }

      onStage('saving', 'Saving metadata to Bhakti Library…');
      var finalItem = (o.targetExistingItem && o.targetExistingItem.fingerprint)
        ? mergeDriveIntoExistingArchiveItem(o.targetExistingItem, verified, draft, rec)
        : buildSharedLibraryItem(rec, draft, verified, 'archived_verified', o.todayKey);
      await saveLibraryItem(finalItem);

      // Persist durable saved_awaiting_cleanup checkpoint BEFORE deleting temporary copy!
      rec.stage = 'saved_awaiting_cleanup';
      rec.committedFingerprint = finalItem.fingerprint;
      rec.lastError = '';
      rec.updatedAt = Date.now();
      await putPending(rec);

      onStage('cleanup', 'Cleaning up temporary copy…');
      await deletePending(rec.id);
      onStage('completed', 'Verified in Google Drive & saved to Bhakti Library ✓');
      return {
        ok: true,
        stage: 'completed',
        item: finalItem,
        driveMeta: verified,
        uploaded: didUpload,
        cleanedUp: true
      };
    } catch (err) {
      if (err && err.sessionUri) rec.resumeSessionUri = err.sessionUri;
      if (rec.stage !== 'saved_awaiting_cleanup') {
        rec.stage = (rec.verifiedDriveMeta && rec.verifiedDriveMeta.fileId) ? 'uploaded_uncommitted' : 'failed';
      }
      rec.lastError = (err && err.message) ? String(err.message) : 'Interrupted';
      rec.updatedAt = Date.now();
      try { await putPending(rec); } catch (e) {}
      throw err;
    }
  }

  /* ---------- Sanitized Bhakti Library Diagnostics Report (Zero Secrets, Zero Private Content!) ---------- */
  function sanitizeDiagnosticText(s) {
    return sanitizeText(s || '', 240)
      .replace(/ya29\.[A-Za-z0-9._-]+/g, '[redacted-token]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
      .replace(/https?:\/\/\S+/gi, '[url-omitted]')
      .replace(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/g, '[phone-omitted]')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email-omitted]');
  }

  function buildSanitizedDiagnostics(ctx) {
    var c = ctx || {};
    var items = Array.isArray(c.libraryItems) ? c.libraryItems.filter(function (x) { return x && !x.legacyId; }) : [];
    var pending = Array.isArray(c.pendingShares) ? c.pendingShares : [];
    var activeCount = items.filter(function (x) { return x.status !== 'archived'; }).length;
    var archivedCount = items.filter(function (x) { return x.status === 'archived'; }).length;
    var incompleteCount = items.filter(function (x) { return x.status !== 'archived' && (x.storageStatus === 'upload_pending' || x.storageStatus === 'import_incomplete'); }).length;

    var stageCounts = { waiting_upload: 0, uploading: 0, uploaded_uncommitted: 0, saved_awaiting_cleanup: 0, failed: 0 };
    pending.forEach(function (ps) {
      var st = (ps && ps.stage) || ((ps && ps.verifiedDriveMeta && ps.verifiedDriveMeta.fileId) ? 'uploaded_uncommitted' : (ps && ps.lastError ? 'failed' : 'waiting_upload'));
      if (stageCounts[st] != null) stageCounts[st]++;
      else stageCounts.waiting_upload++;
    });

    var lines = [
      'Sadhana Japa — Bhakti Library Diagnostics (Sanitized)',
      'Generated: ' + (c.nowIso || new Date().toISOString()),
      'App / SW Version: ' + sanitizeText(c.appVersion || 'unknown', 40) + ' (controller: ' + (c.swControlled ? 'active' : 'inactive') + ')',
      'Cloud Sync: ' + sanitizeText(c.syncState || 'unknown', 30) + ' · Signed in: ' + (c.signedIn ? 'yes' : 'no'),
      'Last Library Sync: ' + (c.lastSyncIso || 'not yet synced'),
      'Library Items: ' + activeCount + ' active, ' + archivedCount + ' archived, ' + incompleteCount + ' incomplete/unlinked',
      'Pending Android Shares: ' + pending.length + ' (waiting=' + stageCounts.waiting_upload + ', uploading=' + stageCounts.uploading + ', awaiting_save=' + stageCounts.uploaded_uncommitted + ', awaiting_cleanup=' + stageCounts.saved_awaiting_cleanup + ', failed=' + stageCounts.failed + ')',
      'Remembered Drive Folder: ' + (c.folderConfigured ? ('configured (' + sanitizeText(c.folderName || 'named', 40) + ')') : 'not configured') + ' · Auth check: ' + sanitizeText(c.folderAuthStatus || 'not checked yet', 60),
      'Last Failure Stage: ' + sanitizeDiagnosticText(c.lastErrorStage || 'none'),
      'Last Error: ' + sanitizeDiagnosticText(c.lastErrorMessage || 'none'),
      'Privacy Note: No OAuth tokens, credentials, phone numbers, URLs, message bodies, or local prayer audio included.'
    ];
    return lines.join('\n');
  }

  var BL = {
    CATEGORIES: CATEGORIES,
    CATEGORY_META: CATEGORY_META,
    SOURCE_TYPES: SOURCE_TYPES,
    SOURCE_LABELS: SOURCE_LABELS,
    STORAGE_STATUSES: STORAGE_STATUSES,
    STORAGE_META: STORAGE_META,
    displayStorageStatus: displayStorageStatus,
    isUnrelatedNonDevotional: isUnrelatedNonDevotional,
    stripWhatsAppShareNoise: stripWhatsAppShareNoise,
    isGenericTitle: isGenericTitle,
    titleFromKnownUrl: titleFromKnownUrl,
    extractKeywordsFromText: extractKeywordsFromText,
    cleanOcrText: cleanOcrText,
    proposeResourceNaming: proposeResourceNaming,
    findImprovableLibraryItems: findImprovableLibraryItems,
    cleanSharedWhatsAppContent: cleanSharedWhatsAppContent,
    crc32Unsigned: crc32Unsigned,
    md5Hex: md5Hex,
    detectCrossSourceMatch: detectCrossSourceMatch,
    reconcilePendingShare: reconcilePendingShare,
    mergeDriveIntoExistingArchiveItem: mergeDriveIntoExistingArchiveItem,
    buildSharedLibraryItem: buildSharedLibraryItem,
    runShareFinalization: runShareFinalization,
    sanitizeDiagnosticText: sanitizeDiagnosticText,
    buildSanitizedDiagnostics: buildSanitizedDiagnostics,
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
