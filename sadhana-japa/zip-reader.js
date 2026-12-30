/* Sadhana Japa — Bounded-Memory Random-Access ZIP & ZIP64 Reader
   Works over local File/Blob (File.slice) AND authenticated Google Drive HTTP Range requests.
   Never downloads or extracts an entire large archive into memory. Zero external dependencies. */
(function (root) {
  'use strict';

  var MAX_CD_BYTES = 25 * 1024 * 1024; // 25 MB cap on Central Directory buffer
  var MAX_ENTRIES = 50000;
  var DEFAULT_MAX_EXTRACT_BYTES = 60 * 1024 * 1024; // 60 MB safe single-entry cap on mobile
  var RANGE_ABORT_THRESHOLD = 20 * 1024 * 1024; // Abort immediately if a >20MB remote file ignores Range

  // Precomputed IEEE 802.3 CRC-32 table
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function u16(dv, o) { return dv.getUint16(o, true); }
  function u32(dv, o) { return dv.getUint32(o, true); }
  function u64(dv, o) {
    var lo = dv.getUint32(o, true);
    var hi = dv.getUint32(o + 4, true);
    if (hi > 0x1fffff) throw new Error('ZIP64 offset exceeds JavaScript safe integer range.');
    return hi * 4294967296 + lo;
  }

  function sanitizeEntryPath(raw) {
    var s = String(raw || '')
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .replace(/\\/g, '/')
      .trim();
    return s.split('/').filter(function (seg) {
      return seg && seg !== '.' && seg !== '..';
    }).join('/');
  }

  function dosToDate(dosDate, dosTime) {
    if (!dosDate) return { modDate: '', modTimestamp: 0 };
    var year = ((dosDate >> 9) & 0x7f) + 1980;
    var month = (dosDate >> 5) & 0x0f;
    var day = dosDate & 0x1f;
    var hour = (dosTime >> 11) & 0x1f;
    var min = (dosTime >> 5) & 0x3f;
    var sec = (dosTime & 0x1f) * 2;
    if (month < 1 || month > 12 || day < 1 || day > 31) return { modDate: '', modTimestamp: 0 };
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return {
      modDate: year + '-' + pad(month) + '-' + pad(day),
      modTimestamp: Date.UTC(year, month - 1, day, hour, min, sec)
    };
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  async function inflateRawBytes(compressedBytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser does not support native deflate-raw decompression. Please try Chrome on Android or desktop.');
    }
    var ds = new DecompressionStream('deflate-raw');
    var writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    var reader = ds.readable.getReader();
    var chunks = [];
    var total = 0;
    while (true) {
      var step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      total += step.value.byteLength;
    }
    var merged = new Uint8Array(total);
    var offset = 0;
    for (var i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return merged;
  }

  // ---- Pluggable Random-Access Readers ----
  function fromFile(file) {
    if (!file || typeof file.slice !== 'function') {
      throw new Error('Expected a valid File or Blob.');
    }
    return {
      kind: 'local',
      name: file.name || 'archive.zip',
      size: file.size,
      fileId: '',
      readRange: async function (start, endInclusive) {
        if (start < 0 || endInclusive < start || endInclusive >= file.size) {
          throw new Error('Requested ZIP byte range is out of bounds.');
        }
        var buf = await file.slice(start, endInclusive + 1).arrayBuffer();
        return new Uint8Array(buf);
      }
    };
  }

  function fromDriveRange(opts) {
    var o = opts || {};
    var fileId = String(o.fileId || '').trim();
    var size = Number(o.size || 0);
    var fetchFn = o.fetchImpl || (typeof fetch === 'function' ? fetch.bind(root) : null);
    if (!fileId || size <= 0) throw new Error('Drive archive requires a valid fileId and file size.');
    if (!fetchFn) throw new Error('Fetch API unavailable.');

    return {
      kind: 'drive',
      name: o.name || 'archive.zip',
      size: size,
      fileId: fileId,
      readRange: async function (start, endInclusive) {
        if (start < 0 || endInclusive < start || endInclusive >= size) {
          throw new Error('Requested Drive ZIP byte range is out of bounds.');
        }
        var token = typeof o.getToken === 'function' ? await o.getToken() : (o.token || '');
        if (!token) {
          var ae = new Error('Google Drive session expired. Tap Connect Drive to continue.');
          ae.code = 'DRIVE_AUTH_REQUIRED';
          throw ae;
        }
        var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media';
        var resp = await fetchFn(url, {
          method: 'GET',
          headers: {
            Authorization: 'Bearer ' + token,
            Range: 'bytes=' + start + '-' + endInclusive
          },
          signal: ctrl ? ctrl.signal : undefined
        });
        if (resp.status === 401 || resp.status === 403) {
          var pe = new Error('Google Drive per-file authorization is needed for this archive.');
          pe.code = 'DRIVE_AUTH_REQUIRED';
          throw pe;
        }
        if (resp.status === 200 && size > RANGE_ABORT_THRESHOLD) {
          if (ctrl) try { ctrl.abort(); } catch (e) {}
          var re = new Error('Remote random-access Range requests were not honored for this large archive. Use the desktop local-file import instead so your phone never downloads the entire archive.');
          re.code = 'ERR_RANGE_NOT_SUPPORTED';
          throw re;
        }
        if (resp.status !== 206 && resp.status !== 200) {
          throw new Error('Google Drive returned HTTP ' + resp.status + ' while reading archive range.');
        }
        var buf = await resp.arrayBuffer();
        var bytes = new Uint8Array(buf);
        // If server returned 200 on a tiny (<20MB) file, slice the exact requested window
        if (resp.status === 200 && bytes.byteLength > (endInclusive - start + 1)) {
          return bytes.slice(start, endInclusive + 1);
        }
        return bytes;
      }
    };
  }

  // ---- Central Directory & ZIP64 Parser ----
  async function readIndex(reader) {
    if (!reader || typeof reader.readRange !== 'function' || !reader.size || reader.size < 22) {
      throw new Error('This file is too small to be a valid ZIP archive.');
    }
    var tailLen = Math.min(65557, reader.size);
    var tailStart = reader.size - tailLen;
    var tail = await reader.readRange(tailStart, reader.size - 1);
    var dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

    // Search backwards for End of Central Directory (0x06054b50)
    var eocdOff = -1;
    for (var i = tail.byteLength - 22; i >= 0; i--) {
      if (u32(dv, i) === 0x06054b50) {
        var commentLen = u16(dv, i + 20);
        if (i + 22 + commentLen === tail.byteLength) {
          eocdOff = i;
          break;
        }
      }
    }
    if (eocdOff < 0) {
      throw new Error('Not a valid ZIP archive (End of Central Directory signature missing).');
    }

    var entryCount = u16(dv, eocdOff + 10);
    var cdSize = u32(dv, eocdOff + 12);
    var cdOffset = u32(dv, eocdOff + 16);
    var isZip64 = false;

    // Handle ZIP64 if sentinel values are present or ZIP64 locator sits right before EOCD
    if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      var locPos = eocdOff - 20;
      if (locPos < 0 || u32(dv, locPos) !== 0x07064b50) {
        throw new Error('Archive uses ZIP64 markers but the ZIP64 locator is missing or malformed.');
      }
      var zip64EocdOffset = u64(dv, locPos + 8);
      if (zip64EocdOffset < 0 || zip64EocdOffset + 56 > reader.size) {
        throw new Error('Malformed ZIP64 End of Central Directory offset.');
      }
      var z64Bytes = await reader.readRange(zip64EocdOffset, zip64EocdOffset + 55);
      var z64Dv = new DataView(z64Bytes.buffer, z64Bytes.byteOffset, z64Bytes.byteLength);
      if (u32(z64Dv, 0) !== 0x06064b50) {
        throw new Error('Invalid ZIP64 End of Central Directory signature.');
      }
      isZip64 = true;
      entryCount = u64(z64Dv, 32);
      cdSize = u64(z64Dv, 40);
      cdOffset = u64(z64Dv, 48);
    }

    if (entryCount > MAX_ENTRIES) {
      throw new Error('Archive contains ' + entryCount.toLocaleString() + ' entries (exceeds safe limit of ' + MAX_ENTRIES.toLocaleString() + '). Keep disaster-recovery backups in Drive and import curated study archives instead.');
    }
    if (cdSize > MAX_CD_BYTES) {
      throw new Error('Archive directory index is too large (' + Math.round(cdSize / 1048576) + ' MB) for bounded-memory mobile inspection.');
    }
    if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > reader.size) {
      throw new Error('Archive Central Directory bounds exceed file size (archive may be truncated).');
    }

    var cdBytes = cdSize > 0 ? await reader.readRange(cdOffset, cdOffset + cdSize - 1) : new Uint8Array(0);
    var cdDv = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

    var entries = [];
    var pos = 0;
    var totalUncompressedBytes = 0;
    var mediaCount = 0;
    var chatEntry = null;

    while (pos + 46 <= cdBytes.byteLength && entries.length < entryCount) {
      if (u32(cdDv, pos) !== 0x02014b50) {
        throw new Error('Corrupt Central Directory entry header inside ZIP archive.');
      }
      var flags = u16(cdDv, pos + 8);
      var method = u16(cdDv, pos + 10);
      var dosTime = u16(cdDv, pos + 12);
      var dosDate = u16(cdDv, pos + 14);
      var crc = u32(cdDv, pos + 16);
      var compSize = u32(cdDv, pos + 20);
      var uncompSize = u32(cdDv, pos + 24);
      var nameLen = u16(cdDv, pos + 28);
      var extraLen = u16(cdDv, pos + 30);
      var commentLen2 = u16(cdDv, pos + 32);
      var lfhOffset = u32(cdDv, pos + 42);

      var nameStart = pos + 46;
      var extraStart = nameStart + nameLen;
      var nextPos = extraStart + extraLen + commentLen2;
      if (nextPos > cdBytes.byteLength) {
        throw new Error('Truncated ZIP Central Directory entry.');
      }

      var rawName = decodeUtf8(cdBytes.subarray(nameStart, extraStart));
      var isDir = rawName.endsWith('/');
      var cleanPath = sanitizeEntryPath(rawName);

      // Parse ZIP64 Extra Field (header ID 0x0001) when needed
      if (uncompSize === 0xffffffff || compSize === 0xffffffff || lfhOffset === 0xffffffff) {
        var ep = extraStart;
        var extraEnd = extraStart + extraLen;
        while (ep + 4 <= extraEnd) {
          var hdrId = u16(cdDv, ep);
          var dataLen = u16(cdDv, ep + 2);
          var dPos = ep + 4;
          if (hdrId === 0x0001 && dPos + dataLen <= extraEnd) {
            isZip64 = true;
            var cursor = dPos;
            if (uncompSize === 0xffffffff && cursor + 8 <= dPos + dataLen) { uncompSize = u64(cdDv, cursor); cursor += 8; }
            if (compSize === 0xffffffff && cursor + 8 <= dPos + dataLen) { compSize = u64(cdDv, cursor); cursor += 8; }
            if (lfhOffset === 0xffffffff && cursor + 8 <= dPos + dataLen) { lfhOffset = u64(cdDv, cursor); cursor += 8; }
            break;
          }
          ep = dPos + dataLen;
        }
      }

      if (cleanPath && !isDir) {
        var dt = dosToDate(dosDate, dosTime);
        var entry = {
          path: cleanPath,
          isDirectory: false,
          encrypted: !!(flags & 0x0001),
          compressionMethod: method,
          crc32: crc,
          compressedSize: compSize,
          uncompressedSize: uncompSize,
          localHeaderOffset: lfhOffset,
          modDate: dt.modDate,
          modTimestamp: dt.modTimestamp
        };
        entries.push(entry);
        totalUncompressedBytes += uncompSize;

        var low = cleanPath.toLowerCase();
        var base = low.indexOf('/') >= 0 ? low.slice(low.lastIndexOf('/') + 1) : low;
        if (!chatEntry && (base === '_chat.txt' || /^whatsapp chat.*\.txt$/i.test(base) || (/\.txt$/.test(base) && entries.length <= 5))) {
          chatEntry = entry;
        } else if (/\.(mp3|m4a|opus|ogg|wav|mp4|mov|webm|pdf|jpe?g|png|webp|gif|docx?|epub)$/i.test(base)) {
          mediaCount++;
        }
      }
      pos = nextPos;
    }

    // Fallback: pick largest .txt file <= 20MB as chat transcript if no _chat.txt found
    if (!chatEntry) {
      var txts = entries.filter(function (e) { return /\.txt$/i.test(e.path) && e.uncompressedSize <= 20 * 1024 * 1024; });
      txts.sort(function (a, b) { return b.uncompressedSize - a.uncompressedSize; });
      if (txts.length) chatEntry = txts[0];
    }

    return {
      name: reader.name,
      size: reader.size,
      fileId: reader.fileId || '',
      kind: reader.kind,
      isZip64: isZip64,
      entries: entries,
      totalEntries: entries.length,
      mediaCount: mediaCount,
      chatEntry: chatEntry,
      totalUncompressedBytes: totalUncompressedBytes,
      isLargeArchive: reader.size > 100 * 1024 * 1024,
      isDisasterBackupLikely: reader.size > 1024 * 1024 * 1024 || mediaCount > 2500
    };
  }

  // ---- On-Demand Single-Entry Extraction ----
  async function extractEntry(reader, entry, opts) {
    var o = opts || {};
    var maxBytes = o.maxBytes || DEFAULT_MAX_EXTRACT_BYTES;
    if (!reader || !entry) throw new Error('Missing archive reader or entry metadata.');
    if (entry.encrypted) {
      throw new Error('Encrypted ZIP entries are not supported.');
    }
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
      throw new Error('Unsupported ZIP compression method (' + entry.compressionMethod + '). Only Stored (0) and Deflate (8) are supported.');
    }
    if (entry.uncompressedSize > maxBytes) {
      throw new Error('This file is ' + Math.round(entry.uncompressedSize / 1048576) + ' MB, which exceeds the safe ' + Math.round(maxBytes / 1048576) + ' MB in-browser extraction cap. Open the archive on desktop to access it safely.');
    }
    var lfhOffset = Number(entry.localHeaderOffset);
    if (lfhOffset < 0 || lfhOffset + 30 > reader.size) {
      throw new Error('Invalid local header offset for archive entry.');
    }

    // Read 30-byte Local File Header to determine exact data start offset
    var lfh = await reader.readRange(lfhOffset, lfhOffset + 29);
    var lfhDv = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
    if (u32(lfhDv, 0) !== 0x04034b50) {
      throw new Error('Invalid ZIP Local File Header signature.');
    }
    var lfhNameLen = u16(lfhDv, 26);
    var lfhExtraLen = u16(lfhDv, 28);
    var dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    var compSize = Number(entry.compressedSize || 0);
    if (compSize === 0) {
      return { bytes: new Uint8Array(0), size: 0 };
    }
    var dataEnd = dataStart + compSize - 1;
    if (dataEnd >= reader.size) {
      throw new Error('Archive entry payload exceeds archive bounds.');
    }

    var compBytes = await reader.readRange(dataStart, dataEnd);
    var rawBytes = entry.compressionMethod === 0 ? compBytes : await inflateRawBytes(compBytes);

    if (entry.crc32 && crc32(rawBytes) !== (entry.crc32 >>> 0)) {
      throw new Error('Archive entry checksum mismatch (CRC-32 verification failed).');
    }
    return { bytes: rawBytes, size: rawBytes.byteLength };
  }

  async function extractTextEntry(reader, entry) {
    var res = await extractEntry(reader, entry, { maxBytes: 25 * 1024 * 1024 });
    return decodeUtf8(res.bytes);
  }

  var ZipReader = {
    MAX_CD_BYTES: MAX_CD_BYTES,
    MAX_ENTRIES: MAX_ENTRIES,
    DEFAULT_MAX_EXTRACT_BYTES: DEFAULT_MAX_EXTRACT_BYTES,
    crc32: crc32,
    fromFile: fromFile,
    fromDriveRange: fromDriveRange,
    readIndex: readIndex,
    extractEntry: extractEntry,
    extractTextEntry: extractTextEntry
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = ZipReader;
  else root.ZipReader = ZipReader;
})(typeof globalThis !== 'undefined' ? globalThis : this);
