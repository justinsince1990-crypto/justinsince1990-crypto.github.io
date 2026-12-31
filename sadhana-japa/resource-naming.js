/* Sadhana Japa — Privacy-Preserving Automatic Resource Naming, Embedded Media Metadata & Lazy On-Device OCR
   100% client-side, $0/month, zero paid AI APIs, zero external media uploads, bounded memory.
   - Pure-JS header-only readers: MP3 ID3v2/v1, MP4/M4A atoms, Ogg/Opus Vorbis comments, PNG tEXt, PDF Info/XMP
   - Lazy-loaded on-device WASM OCR (Tesseract.js) for devotional images and scanned PDFs (worker terminated after each scan)
   - Lazy-loaded PDF.js text + first-page canvas extraction for complex/scanned PDFs
   - Offline deterministic URL titling + free public YouTube oEmbed (public URL only, never private text/media) */
(function (root) {
  'use strict';

  var TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  var PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
  var PDFJS_WORKER_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

  var loadedScripts = {};
  var utf8Dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;
  var latin1Dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('iso-8859-1', { fatal: false }) : null;

  function decodeBytes(u8, encoding) {
    if (!u8 || !u8.length) return '';
    try {
      if (encoding === 'utf-16be' || encoding === 'utf-16le') {
        if (typeof TextDecoder !== 'undefined') return new TextDecoder(encoding, { fatal: false }).decode(u8);
      }
      if (encoding === 'latin1' && latin1Dec) return latin1Dec.decode(u8);
      if (utf8Dec) return utf8Dec.decode(u8);
    } catch (e) {}
    var out = '';
    for (var i = 0; i < u8.length; i++) out += String.fromCharCode(u8[i]);
    return out;
  }

  function cleanMetaStr(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
  }

  function loadScriptOnce(url) {
    if (loadedScripts[url]) return loadedScripts[url];
    if (typeof document === 'undefined') {
      return Promise.reject(new Error('Browser environment required for lazy library loading'));
    }
    loadedScripts[url] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.onload = function () { resolve(); };
      s.onerror = function () {
        delete loadedScripts[url];
        reject(new Error('Could not load on-device module (check connection)'));
      };
      document.head.appendChild(s);
    });
    return loadedScripts[url];
  }

  /* ---------- 1. Pure-JS Embedded Media Metadata Readers (Bounded Header Slices, 0 Network) ---------- */

  function decodeId3FrameText(bytes) {
    if (!bytes || bytes.length < 2) return '';
    var enc = bytes[0];
    var body = bytes.subarray(1);
    if (enc === 0) return cleanMetaStr(decodeBytes(body, 'latin1'));
    if (enc === 3) return cleanMetaStr(decodeBytes(body, 'utf-8'));
    if (enc === 1 || enc === 2) {
      var isLE = true;
      var start = 0;
      if (body.length >= 2 && body[0] === 0xFE && body[1] === 0xFF) { isLE = false; start = 2; }
      else if (body.length >= 2 && body[0] === 0xFF && body[1] === 0xFE) { isLE = true; start = 2; }
      else if (enc === 2) { isLE = false; }
      return cleanMetaStr(decodeBytes(body.subarray(start), isLE ? 'utf-16le' : 'utf-16be'));
    }
    return cleanMetaStr(decodeBytes(body, 'utf-8'));
  }

  function parseId3Tags(headBytes, tailBytes) {
    var out = { title: '', artist: '', album: '', format: 'MP3 ID3' };
    if (headBytes && headBytes.length >= 10 && headBytes[0] === 0x49 && headBytes[1] === 0x44 && headBytes[2] === 0x33) {
      var ver = headBytes[3];
      var tagSize = ((headBytes[6] & 0x7F) << 21) | ((headBytes[7] & 0x7F) << 14) | ((headBytes[8] & 0x7F) << 7) | (headBytes[9] & 0x7F);
      var limit = Math.min(headBytes.length, 10 + tagSize);
      var pos = 10;
      while (pos + 10 <= limit) {
        if (headBytes[pos] === 0) break;
        var id = String.fromCharCode(headBytes[pos], headBytes[pos + 1], headBytes[pos + 2], headBytes[pos + 3]);
        var fSize = ver === 4
          ? (((headBytes[pos + 4] & 0x7F) << 21) | ((headBytes[pos + 5] & 0x7F) << 14) | ((headBytes[pos + 6] & 0x7F) << 7) | (headBytes[pos + 7] & 0x7F))
          : (((headBytes[pos + 4] << 24) | (headBytes[pos + 5] << 16) | (headBytes[pos + 6] << 8) | headBytes[pos + 7]) >>> 0);
        if (!fSize || pos + 10 + fSize > limit) break;
        var payload = headBytes.subarray(pos + 10, pos + 10 + fSize);
        if (id === 'TIT2' && !out.title) out.title = decodeId3FrameText(payload);
        else if (id === 'TPE1' && !out.artist) out.artist = decodeId3FrameText(payload);
        else if (id === 'TALB' && !out.album) out.album = decodeId3FrameText(payload);
        pos += 10 + fSize;
      }
    }
    // ID3v1 tail fallback (last 128 bytes: "TAG" + 30 title + 30 artist + 30 album)
    var tb = tailBytes || headBytes;
    if ((!out.title || !out.artist) && tb && tb.length >= 128) {
      var off = tb.length - 128;
      if (tb[off] === 0x54 && tb[off + 1] === 0x41 && tb[off + 2] === 0x47) {
        if (!out.title) out.title = cleanMetaStr(decodeBytes(tb.subarray(off + 3, off + 33), 'latin1'));
        if (!out.artist) out.artist = cleanMetaStr(decodeBytes(tb.subarray(off + 33, off + 63), 'latin1'));
        if (!out.album) out.album = cleanMetaStr(decodeBytes(tb.subarray(off + 63, off + 93), 'latin1'));
      }
    }
    return (out.title || out.artist || out.album) ? out : null;
  }

  function indexOfBytes(haystack, needle) {
    if (!haystack || !needle || needle.length > haystack.length) return -1;
    outer: for (var i = 0; i <= haystack.length - needle.length; i++) {
      for (var j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  function parseOggOpusTags(bytes) {
    if (!bytes || bytes.length < 32) return null;
    var opusSig = [0x4F, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]; // "OpusTags"
    var vorbisSig = [0x03, 0x76, 0x6F, 0x72, 0x62, 0x69, 0x73]; // "\x03vorbis"
    var idx = indexOfBytes(bytes, opusSig);
    var start = -1, fmt = 'Opus/Ogg';
    if (idx >= 0) { start = idx + 8; fmt = 'Opus'; }
    else {
      idx = indexOfBytes(bytes, vorbisSig);
      if (idx >= 0) { start = idx + 7; fmt = 'Ogg Vorbis'; }
    }
    if (start < 0 || start + 8 > bytes.length) return null;

    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var vendorLen = dv.getUint32(start, true);
    var pos = start + 4 + vendorLen;
    if (pos + 4 > bytes.length) return null;
    var count = Math.min(dv.getUint32(pos, true), 64);
    pos += 4;
    var out = { title: '', artist: '', album: '', format: fmt };
    for (var i = 0; i < count; i++) {
      if (pos + 4 > bytes.length) break;
      var len = dv.getUint32(pos, true);
      pos += 4;
      if (len > 4096 || pos + len > bytes.length) break;
      var entry = decodeBytes(bytes.subarray(pos, pos + len), 'utf-8');
      pos += len;
      var eq = entry.indexOf('=');
      if (eq > 0) {
        var k = entry.slice(0, eq).toUpperCase().trim();
        var v = cleanMetaStr(entry.slice(eq + 1));
        if (k === 'TITLE' && !out.title) out.title = v;
        else if ((k === 'ARTIST' || k === 'AUTHOR' || k === 'PERFORMER') && !out.artist) out.artist = v;
        else if (k === 'ALBUM' && !out.album) out.album = v;
      }
    }
    return (out.title || out.artist || out.album) ? out : null;
  }

  function parseMp4Atoms(bytes) {
    if (!bytes || bytes.length < 24) return null;
    var out = { title: '', artist: '', album: '', format: 'MP4/M4A' };
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    function walk(start, end, depth) {
      if (depth > 8) return;
      var pos = start;
      while (pos + 8 <= end) {
        var size = dv.getUint32(pos, false);
        var type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
        var hdr = 8;
        if (size === 1 && pos + 16 <= end) {
          size = Number(dv.getBigUint64 ? dv.getBigUint64(pos + 8, false) : 0);
          hdr = 16;
        } else if (size === 0) {
          size = end - pos;
        }
        if (size < hdr || pos + size > end) break;
        var bodyStart = pos + hdr;
        var bodyEnd = pos + size;

        if (type === 'moov' || type === 'udta' || type === 'ilst') {
          walk(bodyStart, bodyEnd, depth + 1);
        } else if (type === 'meta' && bodyStart + 4 <= bodyEnd) {
          // MP4 FullBox 'meta' has 4-byte version+flags before child boxes
          walk(bodyStart + 4, bodyEnd, depth + 1);
        } else if (type === '\u00A9nam' || type === '\u00A9ART' || type === '\u00A9alb' || type === 'aART') {
          // Locate inner 'data' atom (8-byte box hdr + 8-byte flags/locale)
          var dPos = bodyStart;
          while (dPos + 16 <= bodyEnd) {
            var dSize = dv.getUint32(dPos, false);
            var dType = String.fromCharCode(bytes[dPos + 4], bytes[dPos + 5], bytes[dPos + 6], bytes[dPos + 7]);
            if (dSize < 16 || dPos + dSize > bodyEnd) break;
            if (dType === 'data') {
              var txt = cleanMetaStr(decodeBytes(bytes.subarray(dPos + 16, dPos + dSize), 'utf-8'));
              if (type === '\u00A9nam' && !out.title) out.title = txt;
              else if ((type === '\u00A9ART' || type === 'aART') && !out.artist) out.artist = txt;
              else if (type === '\u00A9alb' && !out.album) out.album = txt;
              break;
            }
            dPos += dSize;
          }
        }
        pos = bodyEnd;
      }
    }

    walk(0, bytes.length, 0);
    return (out.title || out.artist || out.album) ? out : null;
  }

  function parsePngTextChunks(bytes) {
    if (!bytes || bytes.length < 32) return null;
    // PNG magic: 89 50 4E 47 0D 0A 1A 0A
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4E || bytes[3] !== 0x47) return null;
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var pos = 8;
    var out = { title: '', artist: '', description: '', format: 'PNG' };
    while (pos + 12 <= bytes.length) {
      var len = dv.getUint32(pos, false);
      var type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      if (pos + 12 + len > bytes.length) break;
      if (type === 'tEXt' && len > 2 && len < 4096) {
        var chunk = bytes.subarray(pos + 8, pos + 8 + len);
        var nul = chunk.indexOf(0);
        if (nul > 0) {
          var key = decodeBytes(chunk.subarray(0, nul), 'latin1').toLowerCase().trim();
          var val = cleanMetaStr(decodeBytes(chunk.subarray(nul + 1), 'latin1'));
          if (key === 'title' && !out.title) out.title = val;
          else if ((key === 'description' || key === 'comment') && !out.description) out.description = val;
          else if (key === 'author' && !out.artist) out.artist = val;
        }
      } else if (type === 'IEND') {
        break;
      }
      pos += 12 + len;
    }
    if (!out.title && out.description) out.title = out.description;
    return (out.title || out.artist) ? out : null;
  }

  function decodePdfString(raw) {
    if (!raw) return '';
    var s = String(raw).trim();
    if (s.charAt(0) === '<' && s.charAt(s.length - 1) === '>') {
      var hex = s.slice(1, -1).replace(/\s+/g, '');
      if (hex.length % 2 === 1) hex += '0';
      var arr = new Uint8Array(hex.length / 2);
      for (var i = 0; i < arr.length; i++) arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
      if (arr.length >= 2 && arr[0] === 0xFE && arr[1] === 0xFF) {
        return cleanMetaStr(decodeBytes(arr.subarray(2), 'utf-16be'));
      }
      return cleanMetaStr(decodeBytes(arr, 'utf-8'));
    }
    if (s.charAt(0) === '(' && s.charAt(s.length - 1) === ')') {
      var inner = s.slice(1, -1)
        .replace(/\\n/g, ' ')
        .replace(/\\r/g, ' ')
        .replace(/\\t/g, ' ')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\');
      return cleanMetaStr(inner);
    }
    return cleanMetaStr(s);
  }

  function parsePdfInfoFast(bytes) {
    if (!bytes || bytes.length < 16) return null;
    var text = decodeBytes(bytes, 'latin1');
    if (text.indexOf('%PDF-') < 0 && text.indexOf('/Title') < 0 && text.indexOf('dc:title') < 0) return null;
    var out = { title: '', artist: '', subject: '', format: 'PDF' };

    // PDF Info Dictionary keys: /Title (...), /Title <FEFF...>, /Author (...), /Subject (...)
    var tM = /\/Title\s*(\((?:\\.|[^\\)]){2,240}\)|<[0-9A-Fa-f\s]{4,480}>)/.exec(text);
    if (tM) out.title = decodePdfString(tM[1]);
    var aM = /\/Author\s*(\((?:\\.|[^\\)]){2,180}\)|<[0-9A-Fa-f\s]{4,360}>)/.exec(text);
    if (aM) out.artist = decodePdfString(aM[1]);
    var sM = /\/Subject\s*(\((?:\\.|[^\\)]){2,200}\)|<[0-9A-Fa-f\s]{4,400}>)/.exec(text);
    if (sM) out.subject = decodePdfString(sM[1]);

    // XMP metadata fallback (<dc:title>...<rdf:li>...</rdf:li></dc:title>)
    if (!out.title) {
      var xmpT = /<dc:title[\s\S]{0,200}?<rdf:li[^>]*>([^<]{3,200})<\/rdf:li>/i.exec(text);
      if (xmpT) out.title = cleanMetaStr(xmpT[1]);
    }
    if (!out.artist) {
      var xmpA = /<dc:creator[\s\S]{0,200}?<rdf:li[^>]*>([^<]{2,140})<\/rdf:li>/i.exec(text);
      if (xmpA) out.artist = cleanMetaStr(xmpA[1]);
    }
    if (!out.title && out.subject) out.title = out.subject;
    return (out.title || out.artist) ? out : null;
  }

  async function readBlobSliceBytes(blob, start, end) {
    if (!blob || typeof blob.slice !== 'function') return new Uint8Array(0);
    var slice = blob.slice(start, end);
    var buf = await slice.arrayBuffer();
    return new Uint8Array(buf);
  }

  async function extractEmbeddedMetadata(blob, fileName, mimeType) {
    if (!blob || !blob.size) return null;
    var name = String(fileName || '').toLowerCase();
    var mime = String(mimeType || blob.type || '').toLowerCase();
    try {
      if (mime.indexOf('pdf') >= 0 || /\.pdf$/i.test(name)) {
        var headPdf = await readBlobSliceBytes(blob, 0, Math.min(blob.size, 262144));
        var info = parsePdfInfoFast(headPdf);
        if (info && info.title) return info;
        if (blob.size > 262144) {
          var tailPdf = await readBlobSliceBytes(blob, Math.max(0, blob.size - 131072), blob.size);
          var tailInfo = parsePdfInfoFast(tailPdf);
          if (tailInfo) return tailInfo;
        }
        return info;
      }
      if (mime.indexOf('mpeg') >= 0 || /\.mp3$/i.test(name)) {
        var headMp3 = await readBlobSliceBytes(blob, 0, Math.min(blob.size, 131072));
        var tailMp3 = blob.size > 128 ? await readBlobSliceBytes(blob, blob.size - 128, blob.size) : headMp3;
        return parseId3Tags(headMp3, tailMp3);
      }
      if (mime.indexOf('ogg') >= 0 || mime.indexOf('opus') >= 0 || /\.(?:opus|ogg|oga)$/i.test(name)) {
        var headOgg = await readBlobSliceBytes(blob, 0, Math.min(blob.size, 65536));
        return parseOggOpusTags(headOgg);
      }
      if (mime.indexOf('mp4') >= 0 || mime.indexOf('m4a') >= 0 || mime.indexOf('quicktime') >= 0 || /\.(?:mp4|m4a|mov|m4v|aac)$/i.test(name)) {
        var headMp4 = await readBlobSliceBytes(blob, 0, Math.min(blob.size, 262144));
        var m4 = parseMp4Atoms(headMp4);
        if (m4) return m4;
        if (blob.size > 262144) {
          var tailMp4 = await readBlobSliceBytes(blob, Math.max(0, blob.size - 262144), blob.size);
          return parseMp4Atoms(tailMp4);
        }
        return null;
      }
      if (mime.indexOf('png') >= 0 || /\.png$/i.test(name)) {
        var headPng = await readBlobSliceBytes(blob, 0, Math.min(blob.size, 131072));
        return parsePngTextChunks(headPng);
      }
    } catch (e) {}
    return null;
  }

  /* ---------- 2. Bounded-Memory Local Cryptographic Hashing (MD5, CRC-32, SHA-256) ---------- */
  async function computeBlobHashes(blob, maxBytes) {
    var limit = maxBytes || (25 * 1024 * 1024);
    var BL = root.BL;
    if (!blob || !blob.size || blob.size > limit || typeof blob.arrayBuffer !== 'function') {
      return { md5: '', crc32: null, sha256: '', skippedTooLarge: !!(blob && blob.size > limit) };
    }
    try {
      var buf = await blob.arrayBuffer();
      var u8 = new Uint8Array(buf);
      var md5 = (BL && BL.md5Hex) ? BL.md5Hex(u8) : '';
      var crc32 = (BL && BL.crc32Unsigned) ? BL.crc32Unsigned(u8) : null;
      var sha256 = '';
      if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
        try {
          var dig = await crypto.subtle.digest('SHA-256', buf);
          var dArr = new Uint8Array(dig);
          for (var i = 0; i < dArr.length; i++) sha256 += dArr[i].toString(16).padStart(2, '0');
        } catch (e) {}
      }
      return { md5: md5, crc32: crc32, sha256: sha256, skippedTooLarge: false };
    } catch (e) {
      return { md5: '', crc32: null, sha256: '', skippedTooLarge: false };
    }
  }

  /* ---------- 3. Image Preprocessing (EXIF Orientation, Letterbox Crop & Contrast) + Lazy On-Device OCR ---------- */
  function isUniformScanRow(data, width, y) {
    var off = y * width * 4;
    var step = Math.max(1, Math.floor(width / 32));
    var minL = 255, maxL = 0;
    for (var x = 0; x < width; x += step) {
      var i = off + x * 4;
      var l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return (maxL - minL) < 10 && (maxL < 28 || minL > 235);
  }

  function trimLetterboxAndEnhance(sourceCanvas) {
    var cw = sourceCanvas.width, ch = sourceCanvas.height;
    var ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || cw < 40 || ch < 60) return sourceCanvas;
    try {
      var imgData = ctx.getImageData(0, 0, cw, ch);
      var d = imgData.data;

      // Trim up to 16% uniform solid black/white top/bottom screenshot bars without clipping text
      var maxTrim = Math.floor(ch * 0.16);
      var topCrop = 0, botCrop = 0;
      while (topCrop < maxTrim && isUniformScanRow(d, cw, topCrop)) topCrop++;
      while (botCrop < maxTrim && isUniformScanRow(d, cw, ch - 1 - botCrop)) botCrop++;
      if (topCrop < 12) topCrop = 0;
      if (botCrop < 12) botCrop = 0;

      // Mild grayscale + contrast enhancement to make quote cards crisp for Tesseract
      for (var i = 0; i < d.length; i += 4) {
        var lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        var adj = Math.max(0, Math.min(255, (lum - 128) * 1.22 + 128));
        d[i] = d[i + 1] = d[i + 2] = adj;
      }
      ctx.putImageData(imgData, 0, 0);

      if (topCrop > 0 || botCrop > 0) {
        var newH = ch - topCrop - botCrop;
        if (newH >= 48) {
          var cropped = document.createElement('canvas');
          cropped.width = cw;
          cropped.height = newH;
          var cctx = cropped.getContext('2d', { willReadFrequently: true });
          cctx.drawImage(sourceCanvas, 0, topCrop, cw, newH, 0, 0, cw, newH);
          sourceCanvas.width = 0;
          sourceCanvas.height = 0;
          return cropped;
        }
      }
    } catch (e) {}
    return sourceCanvas;
  }

  async function preprocessImageToCanvas(blobOrCanvas, maxDim) {
    if (typeof HTMLCanvasElement !== 'undefined' && blobOrCanvas instanceof HTMLCanvasElement) {
      return { canvas: blobOrCanvas, width: blobOrCanvas.width, height: blobOrCanvas.height, cleanup: function () {} };
    }
    if (typeof document === 'undefined' || typeof URL === 'undefined') {
      return { canvas: blobOrCanvas, width: 0, height: 0, cleanup: function () {} };
    }
    var limit = maxDim || 1800;

    // Prefer createImageBitmap (auto-applies EXIF orientation on Android/iOS photos!)
    if (typeof createImageBitmap === 'function' && blobOrCanvas instanceof Blob) {
      try {
        var bmp = await createImageBitmap(blobOrCanvas);
        try {
          var bw = bmp.width || 1, bh = bmp.height || 1;
          var bScale = Math.min(1, limit / Math.max(bw, bh));
          var cw0 = Math.max(1, Math.round(bw * bScale));
          var ch0 = Math.max(1, Math.round(bh * bScale));
          var c0 = document.createElement('canvas');
          c0.width = cw0;
          c0.height = ch0;
          var ctx0 = c0.getContext('2d', { willReadFrequently: true });
          ctx0.fillStyle = '#ffffff';
          ctx0.fillRect(0, 0, cw0, ch0);
          ctx0.drawImage(bmp, 0, 0, cw0, ch0);
          var finalC0 = trimLetterboxAndEnhance(c0);
          return {
            canvas: finalC0,
            width: finalC0.width,
            height: finalC0.height,
            cleanup: function () { finalC0.width = 0; finalC0.height = 0; }
          };
        } finally {
          try { bmp.close(); } catch (e) {}
        }
      } catch (e) {
        // Fallback to HTMLImageElement below
      }
    }

    return new Promise(function (resolve, reject) {
      var objUrl = URL.createObjectURL(blobOrCanvas);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || img.width || 1;
          var h = img.naturalHeight || img.height || 1;
          var scale = Math.min(1, limit / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * scale));
          var ch = Math.max(1, Math.round(h * scale));
          var canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          var ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          var finalCanvas = trimLetterboxAndEnhance(canvas);
          URL.revokeObjectURL(objUrl);
          resolve({
            canvas: finalCanvas,
            width: finalCanvas.width,
            height: finalCanvas.height,
            cleanup: function () { finalCanvas.width = 0; finalCanvas.height = 0; }
          });
        } catch (err) {
          URL.revokeObjectURL(objUrl);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(objUrl);
        reject(new Error('Could not decode image for on-device OCR'));
      };
      img.src = objUrl;
    });
  }

  function extractTesseractLayout(resData, width, height) {
    if (!resData) return null;
    var rawLines = Array.isArray(resData.lines) ? resData.lines : [];
    var lines = [];
    for (var i = 0; i < rawLines.length; i++) {
      var ln = rawLines[i];
      if (!ln || !ln.text || !String(ln.text).trim()) continue;
      var bb = ln.bbox || {};
      var y0 = typeof bb.y0 === 'number' ? bb.y0 : 0;
      var y1 = typeof bb.y1 === 'number' ? bb.y1 : y0;
      lines.push({
        text: String(ln.text).trim(),
        confidence: typeof ln.confidence === 'number' ? ln.confidence : (typeof resData.confidence === 'number' ? resData.confidence : 0),
        y0: y0,
        y1: y1,
        height: Math.max(0, y1 - y0)
      });
    }
    return lines.length ? { lines: lines, imageWidth: width || 0, imageHeight: height || 0 } : null;
  }

  async function runOnDeviceOcr(blobOrCanvas, opts) {
    var o = opts || {};
    var onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {};
    var BL = root.BL;

    if (typeof root.Tesseract === 'undefined') {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, offline: true, usable: false, text: '', rawText: '', confidence: 0, layout: null, reason: 'Offline — connect once to load on-device OCR' };
      }
      onProgress('Loading on-device OCR engine…');
      await loadScriptOnce(TESSERACT_CDN);
    }
    if (!root.Tesseract || typeof root.Tesseract.createWorker !== 'function') {
      return { ok: false, usable: false, text: '', rawText: '', confidence: 0, layout: null, reason: 'On-device OCR unavailable' };
    }

    onProgress('Preparing image locally…');
    var prep = await preprocessImageToCanvas(blobOrCanvas, 1800);
    var worker = null;
    try {
      onProgress('Reading text on device (private, nothing uploaded)…');
      worker = await root.Tesseract.createWorker('eng', 1, {
        logger: function (m) {
          if (m && m.status === 'recognizing text' && typeof m.progress === 'number') {
            onProgress('Reading text on device (' + Math.round(m.progress * 100) + '%)…');
          }
        }
      });
      var res = await worker.recognize(prep.canvas);
      var rawText = (res && res.data && res.data.text) || '';
      var conf = (res && res.data && typeof res.data.confidence === 'number') ? res.data.confidence : 0;
      var layout = extractTesseractLayout(res && res.data, prep.width, prep.height);
      var cleaned = BL && BL.cleanOcrText
        ? BL.cleanOcrText(rawText, conf, layout)
        : { usable: !!rawText.trim(), text: rawText.trim(), rawText: rawText.trim(), confidence: conf, headline: '', scriptureRefs: [], keywords: [], isPurportQuote: false };
      return Object.assign({ ok: true, rawText: rawText, layout: layout }, cleaned);
    } finally {
      if (prep && prep.cleanup) { try { prep.cleanup(); } catch (e) {} }
      if (worker && typeof worker.terminate === 'function') {
        try { await worker.terminate(); } catch (e) {}
      }
    }
  }

  /* ---------- 4. Lazy-Loaded PDF Text Extraction & Scanned-PDF First-Page OCR ---------- */
  async function inspectPdfBlob(blob, opts) {
    var o = opts || {};
    var onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {};
    var fastMeta = await extractEmbeddedMetadata(blob, o.fileName || 'doc.pdf', 'application/pdf');
    var result = {
      title: (fastMeta && fastMeta.title) || '',
      artist: (fastMeta && fastMeta.artist) || '',
      format: 'PDF',
      extractedText: '',
      ocrResult: null
    };

    if (o.allowLazyLibs === false || typeof document === 'undefined') return result;
    if (typeof navigator !== 'undefined' && navigator.onLine === false && typeof root.pdfjsLib === 'undefined') {
      return result;
    }

    var pdfDoc = null;
    try {
      if (typeof root.pdfjsLib === 'undefined') {
        onProgress('Loading on-device PDF reader…');
        await loadScriptOnce(PDFJS_CDN);
      }
      if (!root.pdfjsLib) return result;
      if (root.pdfjsLib.GlobalWorkerOptions) {
        root.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
      }
      onProgress('Inspecting PDF pages 1–2 locally…');
      var buf = await blob.arrayBuffer();
      var loadingTask = root.pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false });
      pdfDoc = await loadingTask.promise;

      try {
        var metaRes = await pdfDoc.getMetadata();
        var info = metaRes && metaRes.info;
        if (info) {
          if (!result.title && info.Title) result.title = cleanMetaStr(info.Title);
          if (!result.artist && info.Author) result.artist = cleanMetaStr(info.Author);
        }
      } catch (e) {}

      var pagesToRead = Math.min(2, pdfDoc.numPages || 1);
      var textParts = [];
      for (var p = 1; p <= pagesToRead; p++) {
        var page = await pdfDoc.getPage(p);
        var tc = await page.getTextContent();
        var str = (tc.items || []).map(function (it) { return it.str || ''; }).join(' ').replace(/\s+/g, ' ').trim();
        if (str) textParts.push(str);
      }
      result.extractedText = textParts.join('\n').slice(0, 3000);

      if (result.extractedText.length < 30 && o.allowOcr !== false) {
        onProgress('Scanned PDF detected — rendering page 1 for on-device OCR…');
        var page1 = await pdfDoc.getPage(1);
        var vp1 = page1.getViewport({ scale: 1 });
        var scale = Math.min(1.8, 1600 / Math.max(vp1.width || 1, vp1.height || 1));
        var vp = page1.getViewport({ scale: scale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page1.render({ canvasContext: ctx, viewport: vp }).promise;
        try {
          result.ocrResult = await runOnDeviceOcr(canvas, { onProgress: onProgress });
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    } catch (e) {
      // Fall back gracefully to fast pure-JS PDF metadata
    } finally {
      if (pdfDoc && typeof pdfDoc.destroy === 'function') {
        try { await pdfDoc.destroy(); } catch (e) {}
      }
    }
    return result;
  }

  /* ---------- 5. Public Webpage Title Helper (Offline Known URLs + Free Public YouTube oEmbed) ---------- */
  async function fetchPublicWebpageTitle(url, opts) {
    var o = opts || {};
    var BL = root.BL;
    var safe = BL && BL.safeHref ? BL.safeHref(url) : String(url || '');
    if (!safe) return null;

    var known = BL && BL.titleFromKnownUrl ? BL.titleFromKnownUrl(safe) : null;
    if (known && known.title) return known;

    if (o.allowNetwork === false || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;

    if (/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)/i.test(safe)) {
      var fetchFn = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
      if (!fetchFn) return null;
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 4500) : null;
      try {
        var ep = 'https://www.youtube.com/oembed?url=' + encodeURIComponent(safe) + '&format=json';
        var resp = await fetchFn(ep, ctrl ? { signal: ctrl.signal } : undefined);
        if (!resp || !resp.ok) return null;
        var data = await resp.json();
        if (data && data.title) {
          return {
            title: cleanMetaStr(data.title),
            author: cleanMetaStr(data.author_name || ''),
            source: 'youtube_oembed'
          };
        }
      } catch (e) {
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return null;
  }

  /* ---------- 6. Unified On-Device Resource Naming Analyzer ---------- */
  async function analyzeResource(opts) {
    var o = opts || {};
    var BL = root.BL;
    if (!BL) throw new Error('Bhakti Library logic unavailable');
    var onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {};

    var blob = o.blob || null;
    var fileName = o.fileName || '';
    var mimeType = o.mimeType || (blob && blob.type) || '';
    var cat = o.category || BL.inferCategoryFromName(fileName, mimeType) || 'note';

    var mediaMeta = null;
    var ocrText = null;
    var ocrRawText = '';
    var ocrConfidence = null;
    var ocrLayout = null;
    var webMeta = null;

    // 1. Embedded media metadata (pure JS, bounded header read, instant)
    if (blob && blob.size) {
      if (cat === 'pdf' || /\.pdf$/i.test(fileName) || /pdf/i.test(mimeType)) {
        var pdfRes = await inspectPdfBlob(blob, {
          fileName: fileName,
          allowOcr: o.allowOcr !== false,
          allowLazyLibs: o.allowLazyLibs !== false,
          onProgress: onProgress
        });
        if (pdfRes.title || pdfRes.artist) {
          mediaMeta = { title: pdfRes.title, artist: pdfRes.artist, format: 'PDF' };
        }
        if (pdfRes.extractedText && pdfRes.extractedText.length >= 30) {
          ocrText = pdfRes.extractedText;
          ocrRawText = pdfRes.extractedText;
          ocrConfidence = 95;
        } else if (pdfRes.ocrResult && pdfRes.ocrResult.usable) {
          ocrText = pdfRes.ocrResult.text;
          ocrRawText = pdfRes.ocrResult.rawText || pdfRes.ocrResult.text;
          ocrConfidence = pdfRes.ocrResult.confidence;
          ocrLayout = pdfRes.ocrResult.layout || null;
        }
      } else {
        onProgress('Checking embedded file metadata…');
        mediaMeta = await extractEmbeddedMetadata(blob, fileName, mimeType);
      }
    }

    // 2. Public webpage title (offline known devotional URLs + public YouTube oEmbed)
    if (o.url) {
      webMeta = await fetchPublicWebpageTitle(o.url, { allowNetwork: o.allowWebTitle !== false, fetchImpl: o.fetchImpl });
    }

    // 3. On-device OCR for images (lazy-loaded ONLY when allowed and no stronger caption/metadata title yet)
    var prelim = BL.proposeResourceNaming({
      currentTitle: o.currentTitle || '',
      titleManuallyEdited: !!o.titleManuallyEdited,
      caption: o.caption || '',
      accompanyingText: o.accompanyingText || '',
      mediaMeta: mediaMeta,
      webpageTitle: webMeta ? webMeta.title : '',
      webpageAuthor: webMeta ? webMeta.author : '',
      url: o.url || '',
      fileName: fileName,
      mimeType: mimeType,
      category: cat,
      scriptureRefs: o.scriptureRefs || [],
      ocrText: ocrText,
      ocrConfidence: ocrConfidence,
      ocrLayout: ocrLayout,
      selfNames: o.selfNames || []
    });

    var isImage = cat === 'image' || /^image\//i.test(mimeType) || /\.(?:jpe?g|png|webp|gif|bmp)$/i.test(fileName);
    var shouldRunImageOcr = isImage && blob && blob.size && o.allowOcr !== false &&
      (o.forceOcr || !prelim.sufficientEvidence || prelim.source === 'filename' || prelim.source === 'fallback');

    if (shouldRunImageOcr) {
      var ocrRes = await runOnDeviceOcr(blob, { onProgress: onProgress });
      if (ocrRes && ocrRes.usable) {
        ocrText = ocrRes.text;
        ocrRawText = ocrRes.rawText || ocrRes.text;
        ocrConfidence = ocrRes.confidence;
        ocrLayout = ocrRes.layout || null;
      } else if (ocrRes && ocrRes.offline) {
        return Object.assign({}, prelim, { ocrOffline: true, ocrReason: ocrRes.reason });
      }
    }

    var finalProposal = BL.proposeResourceNaming({
      currentTitle: o.currentTitle || '',
      titleManuallyEdited: !!o.titleManuallyEdited,
      caption: o.caption || '',
      accompanyingText: o.accompanyingText || '',
      mediaMeta: mediaMeta,
      webpageTitle: webMeta ? webMeta.title : '',
      webpageAuthor: webMeta ? webMeta.author : '',
      url: o.url || '',
      fileName: fileName,
      mimeType: mimeType,
      category: cat,
      scriptureRefs: o.scriptureRefs || [],
      ocrText: ocrText,
      ocrConfidence: ocrConfidence,
      ocrLayout: ocrLayout,
      selfNames: o.selfNames || []
    });

    return Object.assign({}, finalProposal, {
      mediaMeta: mediaMeta,
      ocrConfidence: ocrConfidence || 0,
      ocrCleanText: finalProposal.ocrExcerpt || '',
      ocrRawText: ocrRawText || finalProposal.ocrRawText || ''
    });
  }

  var ResourceNaming = {
    parseId3Tags: parseId3Tags,
    parseOggOpusTags: parseOggOpusTags,
    parseMp4Atoms: parseMp4Atoms,
    parsePngTextChunks: parsePngTextChunks,
    parsePdfInfoFast: parsePdfInfoFast,
    extractEmbeddedMetadata: extractEmbeddedMetadata,
    computeBlobHashes: computeBlobHashes,
    runOnDeviceOcr: runOnDeviceOcr,
    inspectPdfBlob: inspectPdfBlob,
    fetchPublicWebpageTitle: fetchPublicWebpageTitle,
    analyzeResource: analyzeResource
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = ResourceNaming;
  else root.ResourceNaming = ResourceNaming;
})(typeof globalThis !== 'undefined' ? globalThis : this);
