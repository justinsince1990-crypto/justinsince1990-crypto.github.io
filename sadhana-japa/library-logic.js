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

  function isMentorSender(sender, sourceType) {
    var s = String(sender || '').toLowerCase();
    if (s.indexOf('anjana') >= 0 || s.indexOf('raj') >= 0) return true;
    return false;
  }

  function categorizeItem(opts) {
    var o = opts || {};
    var fromMedia = inferCategoryFromName(o.filename || o.title || '', o.mimeType || '');
    if (fromMedia) return fromMedia;
    var url = safeHref(o.url || '');
    if (url) {
      if (/(youtube\.com\/watch|youtu\.be\/|vimeo\.com\/)/i.test(url)) return 'video';
      if (/(soundcloud\.com|spotify\.com|iskcondesiretree\.com\/.*audio|audio\.iskcondesiretree)/i.test(url)) return 'audio';
      if (/vedabase\.io\/en\/library\/(bg|sb|cc|noi|nod|iso)/i.test(url)) return 'scripture';
      if (!o.excerpt || o.excerpt.trim() === url) return 'link';
    }
    var refs = o.scriptureRefs || extractScriptureRefs((o.title || '') + ' ' + (o.excerpt || ''));
    if (isMentorSender(o.sender, o.sourceType) && sanitizeText(o.excerpt || '', 500).length >= 30) {
      return 'guidance';
    }
    if (refs.length > 0) return 'scripture';
    if (url) return 'link';
    return 'note';
  }

  // ---- WhatsApp Chat Parsing (Android & iOS, multi-line, noise filtering, separate message + attachment identities) ----
  var SYSTEM_PATTERNS = [
    /^messages and calls are end-to-end encrypted/i,
    /^this message was deleted/i,
    /^you deleted this message/i,
    /^null$/i,
    /^waiting for this message/i,
    /changed the subject (?:from|to)/i,
    /changed this group's (?:icon|description|settings)/i,
    /created group "/i,
    /(?:added|removed|left|joined using this group's invite link)/i,
    /^missed (?:voice|video) call/i,
    /^your security code with .* changed/i
  ];

  var CHATTER_PATTERNS = [
    /^(?:ok|okay|k|kk|yes|yeah|yep|yup|no|nope|sure|thanks|thank you|thx|ty|np|welcome|great|nice|good|awesome|alright|got it|sounds good|see you|on my way|omw|lol|haha|hehe)[.!?🙏😊👍❤️🌸✨\s]*$/i,
    /^(?:hare krishna|haribol|hari bol|jaya|jai|prabhu|mataji|pamho|dandavat pranams?|all glories to srila prabhupada)[.!?🙏😊👍❤️🌸✨\s]*$/i,
    /^[\p{Emoji}\s.,!?]+$/u
  ];

  function isSystemMessage(text) {
    var t = sanitizeText(text, 300);
    if (!t) return true;
    return SYSTEM_PATTERNS.some(function (re) { return re.test(t); });
  }

  function isLowValueChatter(text, hasAttachment, urls, refs) {
    if (hasAttachment || (urls && urls.length) || (refs && refs.length)) return false;
    var t = sanitizeText(text, 400);
    if (!t || t.length < 18) return true;
    return CHATTER_PATTERNS.some(function (re) { return re.test(t); });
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
    var clean = sanitizeText(body, 2500);
    if (/^<media omitted>$/i.test(clean) || /^image omitted$/i.test(clean) || /^audio omitted$/i.test(clean) || /^video omitted$/i.test(clean) || /^document omitted$/i.test(clean)) {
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

    // Normalize line endings and strip directional marks
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    // Android: "12/30/26, 5:14 PM - Sender: message" | iOS: "[12/30/26, 5:14:00 PM] Sender: message"
    var androidRe = /^[\u200E\u200F]*(\d{1,4}[\/-]\d{1,2}[\/-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*[\u202F\s]*(AM|PM|am|pm)?\s*[-–]\s*([^:]+?):\s(.*)$/;
    var iosRe = /^[\u200E\u200F]*\[(\d{1,4}[\/-]\d{1,2}[\/-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*[\u202F\s]*(AM|PM|am|pm)?\]\s*([^:]+?):\s(.*)$/;
    var sysLineRe = /^[\u200E\u200F]*(?:\[)?(\d{1,4}[\/-]\d{1,2}[\/-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*[\u202F\s]*(AM|PM|am|pm)?(?:\]|\s*[-–])\s+/;

    var rawMsgs = [];
    var cur = null;
    var sysLineCount = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var m = androidRe.exec(line) || iosRe.exec(line);
      if (m) {
        if (cur) rawMsgs.push(cur);
        cur = { datePart: m[1], timePart: m[2], ampm: m[3] || '', sender: sanitizeText(m[4], 80), body: m[5] };
      } else if (sysLineRe.test(line)) {
        if (cur) { rawMsgs.push(cur); cur = null; }
        sysLineCount++;
      } else if (cur) {
        cur.body += '\n' + line;
      }
    }
    if (cur) rawMsgs.push(cur);

    var items = [];
    var stats = { totalMessages: rawMsgs.length, skippedSystem: sysLineCount, lowValueChatter: 0, attachmentItems: 0, messageItems: 0, omittedMedia: 0 };

    rawMsgs.forEach(function (rm) {
      var body = sanitizeText(rm.body, 2500);
      if (isSystemMessage(body)) { stats.skippedSystem++; return; }
      var tsInfo = parseChatTimestamp(rm.datePart, rm.timePart, rm.ampm);
      var att = detectAttachmentInText(body);
      var urls = extractUrls(body);
      var refs = extractScriptureRefs(body);

      if (att) {
        if (att.omitted) {
          stats.omittedMedia++;
          var omFp = fingerprintAttachment({
            sourceType: sourceType,
            attachmentName: 'omitted_' + tsInfo.originDate + '_' + tsInfo.originTimestamp + '_' + rm.sender,
            sizeBytes: 0
          });
          items.push({
            fingerprint: omFp,
            entityType: 'attachment',
            title: 'Unlinked media from ' + (rm.sender || sourceLabel) + (tsInfo.originDate ? ' (' + tsInfo.originDate + ')' : ''),
            category: 'note',
            sourceType: sourceType,
            sourceLabel: sourceLabel,
            sender: rm.sender,
            originDate: tsInfo.originDate,
            originTimestamp: tsInfo.originTimestamp,
            excerpt: body,
            url: '',
            scriptureRefs: refs,
            tags: ['media-omitted'],
            storageStatus: 'import_incomplete',
            status: 'inbox',
            favorite: false,
            notes: '',
            lowValue: true,
            meta: { omitted: true }
          });
          stats.attachmentItems++;
          return;
        }

        // Real named attachment -> separate attachment entity!
        var baseLow = att.filename.toLowerCase();
        var zEnt = entryByBase[baseLow] || null;
        if (zEnt) matchedEntryPaths[zEnt.path] = true;
        var entryPath = zEnt ? sanitizePath(zEnt.path) : att.filename;
        var sizeBytes = zEnt ? (zEnt.uncompressedSize || 0) : 0;
        var cat = inferCategoryFromName(att.filename, '') || 'note';
        var attFp = fingerprintAttachment({
          archiveFileId: archiveFileId,
          sourceType: sourceType,
          entryPath: entryPath,
          attachmentName: att.filename,
          sizeBytes: sizeBytes
        });
        var attRefs = extractScriptureRefs(att.filename + ' ' + att.caption);
        var attUrls = extractUrls(att.caption);
        var attMeta = {
          attachmentName: att.filename,
          attachmentPath: entryPath,
          mimeType: inferMimeFromName(att.filename),
          sizeBytes: sizeBytes
        };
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
        items.push({
          fingerprint: attFp,
          entityType: 'attachment',
          title: att.filename,
          category: cat,
          sourceType: sourceType,
          sourceLabel: sourceLabel,
          sender: rm.sender,
          originDate: tsInfo.originDate,
          originTimestamp: tsInfo.originTimestamp,
          excerpt: att.caption || ('Shared by ' + (rm.sender || sourceLabel)),
          url: attUrls[0] || '',
          scriptureRefs: attRefs,
          tags: [cat],
          storageStatus: zEnt ? 'archive_entry' : 'import_incomplete',
          status: 'saved',
          favorite: false,
          notes: '',
          lowValue: false,
          meta: attMeta
        });
        stats.attachmentItems++;

        // If the attachment also has a substantial caption/teaching, emit a separate linked message record
        if (att.caption && !isLowValueChatter(att.caption, false, attUrls, attRefs)) {
          var capMsgFp = fingerprintMessage({
            sourceType: sourceType,
            sender: rm.sender,
            originDate: tsInfo.originDate,
            originTimestamp: tsInfo.originTimestamp,
            text: att.caption
          });
          var capCat = categorizeItem({ sender: rm.sender, sourceType: sourceType, excerpt: att.caption, url: attUrls[0] || '', scriptureRefs: attRefs });
          items.push({
            fingerprint: capMsgFp,
            entityType: 'message',
            title: att.caption.split('\n')[0].slice(0, 90),
            category: capCat,
            sourceType: sourceType,
            sourceLabel: sourceLabel,
            sender: rm.sender,
            originDate: tsInfo.originDate,
            originTimestamp: tsInfo.originTimestamp,
            excerpt: att.caption,
            url: attUrls[0] || '',
            scriptureRefs: attRefs,
            tags: [capCat],
            storageStatus: 'archived_verified',
            status: 'saved',
            favorite: false,
            notes: '',
            lowValue: false,
            meta: { linkedAttachmentKey: attFp, attachmentName: att.filename, attachmentPath: entryPath }
          });
          stats.messageItems++;
        }
        return;
      }

      // Plain text message (may include links, scripture references, mentor guidance, or reflection)
      var lowVal = isLowValueChatter(body, false, urls, refs);
      if (lowVal) stats.lowValueChatter++;
      var msgCat = categorizeItem({ sender: rm.sender, sourceType: sourceType, excerpt: body, url: urls[0] || '', scriptureRefs: refs });
      var msgFp = fingerprintMessage({
        sourceType: sourceType,
        sender: rm.sender,
        originDate: tsInfo.originDate,
        originTimestamp: tsInfo.originTimestamp,
        text: body
      });
      var firstLine = body.split('\n')[0].trim();
      var title = firstLine.length > 95 ? (firstLine.slice(0, 92) + '…') : (firstLine || (rm.sender + ' note'));
      items.push({
        fingerprint: msgFp,
        entityType: 'message',
        title: title,
        category: msgCat,
        sourceType: sourceType,
        sourceLabel: sourceLabel,
        sender: rm.sender,
        originDate: tsInfo.originDate,
        originTimestamp: tsInfo.originTimestamp,
        excerpt: body,
        url: urls[0] || '',
        scriptureRefs: refs,
        tags: [msgCat],
        storageStatus: 'archived_verified',
        status: 'saved',
        favorite: false,
        notes: '',
        lowValue: lowVal,
        meta: { urls: urls.slice(0, 5) }
      });
      stats.messageItems++;
    });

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
      items.push({
        fingerprint: attFp,
        entityType: 'attachment',
        title: base,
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
      if (it.excerpt) L.push('', it.excerpt);
      if (it.notes) L.push('', '**Personal notes:** ' + it.notes);
      L.push('');
    });
    return L.join('\n');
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
    categorizeItem: categorizeItem,
    isSystemMessage: isSystemMessage,
    isLowValueChatter: isLowValueChatter,
    parseWhatsAppChat: parseWhatsAppChat,
    parseItemMeta: parseItemMeta,
    matchDriveFileToLibrary: matchDriveFileToLibrary,
    filterLibrary: filterLibrary,
    relatedToBook: relatedToBook,
    buildLibraryObsidianMarkdown: buildLibraryObsidianMarkdown
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = BL;
  else root.BL = BL;
})(typeof globalThis !== 'undefined' ? globalThis : this);
