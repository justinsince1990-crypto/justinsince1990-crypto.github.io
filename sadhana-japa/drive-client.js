/* Sadhana Japa — Secure Per-File Google Drive Client (drive.file + Google Picker + Resumable Uploads)
   Strictly owner-only, memory-only OAuth tokens, same-account verified, never makes files public. */
(function (root) {
  'use strict';

  var CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB (exact multiple of 256 KiB required by Drive resumable uploads)
  var pickerLoadedPromise = null;

  function getCloud() { return root.SadhanaCloud || null; }

  function loadPickerApi() {
    if (root.google && root.google.picker) return Promise.resolve();
    if (pickerLoadedPromise) return pickerLoadedPromise;
    pickerLoadedPromise = new Promise(function (resolve, reject) {
      function initGapi() {
        if (!root.gapi) { reject(new Error('Google Picker script unavailable offline.')); return; }
        root.gapi.load('picker', {
          callback: function () { resolve(); },
          onerror: function () { pickerLoadedPromise = null; reject(new Error('Failed to load Google Picker.')); }
        });
      }
      if (root.gapi) { initGapi(); return; }
      var s = document.createElement('script');
      s.src = 'https://apis.google.com/js/api.js';
      s.async = true;
      s.onload = initGapi;
      s.onerror = function () {
        pickerLoadedPromise = null;
        reject(new Error('Could not load Google Drive Picker (check your internet connection).'));
      };
      document.head.appendChild(s);
    });
    return pickerLoadedPromise;
  }

  async function ensureDriveToken() {
    var Cloud = getCloud();
    if (!Cloud || !Cloud.requestDriveAccess) {
      throw new Error('Cloud sync is not available in this session.');
    }
    var cached = Cloud.getDriveToken ? Cloud.getDriveToken() : '';
    if (cached) return { token: cached };
    var auth = await Cloud.requestDriveAccess();
    if (!auth || !auth.token) {
      throw new Error('Google Drive per-file authorization was not completed.');
    }
    return auth;
  }

  // Verify the authorized Drive token belongs to the EXACT same Google account AND inspect quota
  async function verifyAccountAndQuota(requiredBytes) {
    var Cloud = getCloud();
    var auth = await ensureDriveToken();
    var resp = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress),storageQuota(limit,usage)', {
      headers: { Authorization: 'Bearer ' + auth.token }
    });
    if (resp.status === 401 || resp.status === 403) {
      if (Cloud.clearDriveToken) Cloud.clearDriveToken();
      throw new Error('Google Drive session expired. Please reconnect Drive.');
    }
    if (!resp.ok) {
      throw new Error('Could not verify Google Drive account (HTTP ' + resp.status + ').');
    }
    var info = await resp.json();
    var driveEmail = (info && info.user && info.user.emailAddress) || '';
    var profileEmail = (Cloud.currentUser && Cloud.currentUser.email) || '';
    if (profileEmail && driveEmail && profileEmail.toLowerCase() !== driveEmail.toLowerCase()) {
      if (Cloud.clearDriveToken) Cloud.clearDriveToken();
      throw new Error('Drive account mismatch: expected ' + profileEmail + ' but authorized ' + driveEmail + '.');
    }
    var q = (info && info.storageQuota) || {};
    var limit = Number(q.limit || 0);
    var usage = Number(q.usage || 0);
    var freeBytes = limit > 0 ? Math.max(0, limit - usage) : Infinity;
    if (requiredBytes && limit > 0 && requiredBytes > freeBytes) {
      throw new Error('Not enough Google Drive storage remaining (' + Math.round(freeBytes / 1048576) + ' MB free, need ' + Math.ceil(requiredBytes / 1048576) + ' MB).');
    }
    return { token: auth.token, email: driveEmail || profileEmail, limit: limit, usage: usage, freeBytes: freeBytes };
  }

  async function fetchFileMetadata(fileId, tokenOverride) {
    var token = tokenOverride || (await ensureDriveToken()).token;
    var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) +
      '?fields=id,name,mimeType,size,webViewLink,modifiedTime,md5Checksum,trashed';
    var resp = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (resp.status === 401 || resp.status === 403) {
      var Cloud = getCloud();
      if (Cloud && Cloud.clearDriveToken) Cloud.clearDriveToken();
      throw new Error('Google Drive per-file permission is required for this file.');
    }
    if (!resp.ok) throw new Error('Could not read file metadata from Drive (HTTP ' + resp.status + ').');
    var data = await resp.json();
    if (data && data.trashed) throw new Error('This file is in Google Drive Trash.');
    return {
      fileId: data.id,
      name: data.name || 'Drive file',
      mimeType: data.mimeType || 'application/octet-stream',
      sizeBytes: Number(data.size || 0),
      webViewLink: data.webViewLink || ('https://drive.google.com/file/d/' + encodeURIComponent(data.id) + '/view'),
      modifiedTime: data.modifiedTime || '',
      md5Checksum: data.md5Checksum || ''
    };
  }

  // Open Google Picker with strict drive.file per-file authorization
  async function pickFiles(opts) {
    var o = opts || {};
    var Cloud = getCloud();
    if (!Cloud || !Cloud.firebaseProjectNumber) {
      throw new Error('Firebase Web App project number missing for Google Picker.');
    }
    var verified = await verifyAccountAndQuota(0);
    await loadPickerApi();

    return new Promise(function (resolve, reject) {
      try {
        var gp = root.google.picker;
        var pickerOrigin = (root.location && root.location.ancestorOrigins && root.location.ancestorOrigins.length)
          ? root.location.ancestorOrigins[root.location.ancestorOrigins.length - 1]
          : root.location.origin;

        // On GCP Starter Tier, omit setDeveloperKey (Firebase's browser key is restricted to Firebase APIs,
        // and OAuth token + App ID + Origin authenticates private Drive Picker sessions directly without billing).
        var builder = new gp.PickerBuilder()
          .setAppId(Cloud.firebaseProjectNumber)
          .setOAuthToken(verified.token)
          .setOrigin(pickerOrigin)
          .enableFeature(gp.Feature.NAV_HIDDEN);

        if (o.developerKey) builder.setDeveloperKey(o.developerKey);
        if (o.title) builder.setTitle(o.title);

        if (o.foldersOnly) {
          var fv = new gp.DocsView(gp.ViewId.FOLDERS)
            .setIncludeFolders(true)
            .setSelectFolderEnabled(true)
            .setMode(gp.DocsViewMode.LIST)
            .setMimeTypes('application/vnd.google-apps.folder');
          builder.addView(fv);
        } else {
          var dv = new gp.DocsView(gp.ViewId.DOCS)
            .setIncludeFolders(true)
            .setSelectFolderEnabled(false)
            .setMode(gp.DocsViewMode.LIST);
          if (o.zipOnly) {
            dv.setMimeTypes('application/zip,application/x-zip-compressed,application/x-zip,multipart/x-zip');
          }
          builder.addView(dv);
          if (o.multiSelect) builder.enableFeature(gp.Feature.MULTISELECT_ENABLED);
        }

        builder.setCallback(async function (data) {
          if (!data || data.action === gp.Action.CANCEL) {
            resolve([]);
            return;
          }
          if (data.action === gp.Action.PICKED) {
            var docs = data.docs || [];
            var out = [];
            for (var i = 0; i < docs.length; i++) {
              var d = docs[i];
              try {
                var full = await fetchFileMetadata(d.id, verified.token);
                out.push(full);
              } catch (e) {
                out.push({
                  fileId: d.id,
                  name: d.name || 'Drive file',
                  mimeType: d.mimeType || 'application/octet-stream',
                  sizeBytes: Number(d.sizeBytes || 0),
                  webViewLink: d.url || ('https://drive.google.com/file/d/' + encodeURIComponent(d.id) + '/view'),
                  modifiedTime: '',
                  md5Checksum: ''
                });
              }
            }
            resolve(out);
          }
        });
        builder.build().setVisible(true);
      } catch (err) {
        reject(err);
      }
    });
  }

  // Query resumable upload offset after an interruption
  async function queryResumableOffset(sessionUri, totalSize) {
    var resp = await fetch(sessionUri, {
      method: 'PUT',
      headers: { 'Content-Range': 'bytes */' + totalSize }
    });
    if (resp.status === 200 || resp.status === 201) {
      var doneData = await resp.json().catch(function () { return null; });
      return { completed: true, data: doneData, offset: totalSize };
    }
    if (resp.status === 308) {
      var range = resp.headers.get('Range'); // e.g. "bytes=0-2097151"
      if (!range) return { completed: false, offset: 0 };
      var m = /bytes=\d+-(\d+)/.exec(range);
      return { completed: false, offset: m ? (parseInt(m[1], 10) + 1) : 0 };
    }
    throw new Error('Resumable upload session expired (HTTP ' + resp.status + ').');
  }

  // Robust resumable upload with quota check, progress, interrupted-upload recovery, and post-upload verification
  async function uploadFileResumable(opts) {
    var o = opts || {};
    var blob = o.blob;
    var name = String(o.name || (blob && blob.name) || 'bhakti-resource').trim();
    var mimeType = o.mimeType || (blob && blob.type) || 'application/octet-stream';
    var parentFolderId = o.parentFolderId || '';
    var onProgress = typeof o.onProgress === 'function' ? o.onProgress : function () {};

    if (!blob || typeof blob.size !== 'number') {
      throw new Error('No file provided for Drive upload.');
    }
    var totalSize = blob.size;
    var verified = await verifyAccountAndQuota(totalSize);
    var token = verified.token;

    // 1. Initiate or resume session URI
    var sessionUri = o.resumeSessionUri || '';
    var offset = 0;

    if (sessionUri) {
      try {
        var qRes = await queryResumableOffset(sessionUri, totalSize);
        if (qRes.completed && qRes.data && qRes.data.id) {
          var vAlready = await verifyUploadedFile(qRes.data.id, totalSize, token);
          return vAlready;
        }
        offset = qRes.offset || 0;
      } catch (e) {
        sessionUri = '';
        offset = 0;
      }
    }

    if (!sessionUri) {
      var meta = { name: name, mimeType: mimeType };
      if (parentFolderId) meta.parents = [parentFolderId];
      var initResp = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,webViewLink,md5Checksum',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': mimeType,
            'X-Upload-Content-Length': String(totalSize)
          },
          body: JSON.stringify(meta)
        }
      );
      if (!initResp.ok) {
        throw new Error('Could not start Google Drive upload (HTTP ' + initResp.status + ').');
      }
      sessionUri = initResp.headers.get('Location') || '';
      if (!sessionUri) throw new Error('Google Drive did not return a resumable upload URI.');
      if (typeof o.onSessionUri === 'function') {
        try { await o.onSessionUri(sessionUri); } catch (e) {}
      }
    }

    // 2. Upload chunks with automatic interrupted-upload offset recovery
    var uploadedData = null;
    if (totalSize === 0) {
      var emptyResp = await fetch(sessionUri, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType, 'Content-Length': '0' },
        body: new Uint8Array(0)
      });
      if (!emptyResp.ok) throw new Error('Empty file upload failed (HTTP ' + emptyResp.status + ').');
      uploadedData = await emptyResp.json();
    } else {
      var retries = 0;
      while (offset < totalSize) {
        var end = Math.min(offset + CHUNK_SIZE, totalSize) - 1;
        var chunk = blob.slice(offset, end + 1);
        onProgress({ pct: Math.round((offset / totalSize) * 100), uploadedBytes: offset, totalBytes: totalSize, sessionUri: sessionUri });
        try {
          var putResp = await fetch(sessionUri, {
            method: 'PUT',
            headers: {
              'Content-Type': mimeType,
              'Content-Range': 'bytes ' + offset + '-' + end + '/' + totalSize
            },
            body: chunk
          });
          if (putResp.status === 308) {
            var rHdr = putResp.headers.get('Range');
            var rm = rHdr && /bytes=\d+-(\d+)/.exec(rHdr);
            offset = rm ? (parseInt(rm[1], 10) + 1) : (end + 1);
            retries = 0;
            onProgress({ pct: Math.round((offset / totalSize) * 100), uploadedBytes: offset, totalBytes: totalSize, sessionUri: sessionUri });
            continue;
          }
          if (putResp.status === 200 || putResp.status === 201) {
            uploadedData = await putResp.json();
            offset = totalSize;
            onProgress({ pct: 100, uploadedBytes: totalSize, totalBytes: totalSize, sessionUri: sessionUri });
            break;
          }
          if (putResp.status >= 500 && retries < 3) {
            retries++;
            var rec = await queryResumableOffset(sessionUri, totalSize);
            if (rec.completed && rec.data && rec.data.id) { uploadedData = rec.data; break; }
            offset = rec.offset;
            continue;
          }
          var upErr = new Error('Upload interrupted (HTTP ' + putResp.status + '). Your local copy is preserved so you can retry.');
          upErr.sessionUri = sessionUri;
          throw upErr;
        } catch (netErr) {
          if (retries < 2) {
            retries++;
            try {
              var rec2 = await queryResumableOffset(sessionUri, totalSize);
              if (rec2.completed && rec2.data && rec2.data.id) { uploadedData = rec2.data; break; }
              offset = rec2.offset;
              continue;
            } catch (ignore) {}
          }
          netErr.sessionUri = sessionUri;
          throw netErr;
        }
      }
    }

    if (!uploadedData || !uploadedData.id) {
      throw new Error('Google Drive upload did not return a file ID. Local copy has NOT been removed.');
    }

    // 3. Explicit verification check before confirming archived_verified
    return await verifyUploadedFile(uploadedData.id, totalSize, token);
  }

  async function verifyUploadedFile(fileId, expectedSize, token) {
    var meta = await fetchFileMetadata(fileId, token);
    if (expectedSize > 0 && meta.sizeBytes > 0 && meta.sizeBytes !== expectedSize) {
      throw new Error('Uploaded file size verification mismatch (' + meta.sizeBytes + ' vs ' + expectedSize + ' bytes). Local copy kept safe.');
    }
    meta.verified = true;
    return meta;
  }

  // Revalidate access to a remembered private Drive destination folder under strict drive.file scope.
  // Distinguishes auth vs account mismatch vs transient network error vs genuine per-file permission loss,
  // and retries once after refreshing an expired token before ever asking the user to re-select the folder!
  async function verifyFolderAccess(folderId, opts) {
    var o = opts || {};
    var fetchFn = o.fetchImpl || fetch;
    if (!folderId) return { ok: false, reason: 'missing', code: 'DRIVE_FOLDER_MISSING', message: 'No destination folder saved.' };

    var Cloud = getCloud();
    var attempt = 0;
    while (attempt < 2) {
      attempt++;
      var verified;
      try {
        verified = o.verifyAccountImpl ? await o.verifyAccountImpl() : await verifyAccountAndQuota(0);
      } catch (authErr) {
        var msg = (authErr && authErr.message) || 'Google Drive authorization needed.';
        var isMismatch = (authErr && authErr.code === 'DRIVE_AUTH_MISMATCH') || /mismatch/i.test(msg);
        var isNet = !isMismatch && (/failed to fetch|network|offline|load failed/i.test(msg) || (typeof navigator !== 'undefined' && navigator.onLine === false));
        if (isNet) {
          return { ok: false, reason: 'network', code: 'DRIVE_NETWORK_ERROR', message: 'Could not reach Google Drive right now (check your connection).' };
        }
        return {
          ok: false,
          reason: isMismatch ? 'account_mismatch' : 'auth',
          code: (authErr && authErr.code) || (isMismatch ? 'DRIVE_AUTH_MISMATCH' : 'DRIVE_AUTH_EXPIRED'),
          message: msg
        };
      }

      var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(folderId) +
        '?fields=id,name,mimeType,trashed,webViewLink,capabilities(canAddChildren)';
      var resp;
      try {
        resp = await fetchFn(url, { headers: { Authorization: 'Bearer ' + verified.token } });
      } catch (netErr) {
        return { ok: false, reason: 'network', code: 'DRIVE_NETWORK_ERROR', message: 'Temporary connection error while checking your Drive folder.' };
      }

      if (resp.status === 401) {
        if (Cloud && Cloud.clearDriveToken) Cloud.clearDriveToken();
        if (attempt === 1 && !o.noRetryAuth) continue; // Refresh token and retry folder verification once!
        return { ok: false, reason: 'auth', code: 'DRIVE_AUTH_EXPIRED', message: 'Your Google Drive session expired. Authorize to continue using your saved folder.' };
      }
      if (resp.status >= 500 || resp.status === 429) {
        return { ok: false, reason: 'network', code: 'DRIVE_TEMP_UNAVAILABLE', message: 'Google Drive is temporarily busy (HTTP ' + resp.status + '). Please retry in a moment.' };
      }
      if (resp.status === 403 || resp.status === 404) {
        return { ok: false, reason: 'no_access', code: 'DRIVE_FOLDER_NO_ACCESS', message: 'Per-file access to this folder is not active in the current Drive grant.' };
      }
      if (!resp.ok) {
        return { ok: false, reason: 'http_error', code: 'DRIVE_HTTP_' + resp.status, message: 'Google Drive returned HTTP ' + resp.status + ' while checking your folder.' };
      }
      var data = await resp.json();
      if (!data || data.trashed || data.mimeType !== 'application/vnd.google-apps.folder') {
        return { ok: false, reason: 'trashed_or_invalid', code: 'DRIVE_FOLDER_INVALID', message: 'The remembered folder was moved to Trash or is no longer a folder.' };
      }
      if (data.capabilities && data.capabilities.canAddChildren === false) {
        return { ok: false, reason: 'read_only', code: 'DRIVE_FOLDER_READONLY', message: 'This folder does not allow adding new files.' };
      }
      var folderObj = {
        id: data.id,
        folderId: data.id,
        name: data.name || 'Bhakti Archive',
        webViewLink: data.webViewLink || ('https://drive.google.com/drive/folders/' + encodeURIComponent(data.id))
      };
      return { ok: true, id: folderObj.id, name: folderObj.name, folder: folderObj };
    }
    return { ok: false, reason: 'auth', code: 'DRIVE_AUTH_EXPIRED', message: 'Google Drive authorization required.' };
  }

  // On-demand random-access fetch of ONE entry inside a Drive ZIP archive (never downloads full archive!)
  async function extractEntryFromDriveArchive(archiveFileId, entryMeta, opts) {
    var ZipReader = root.ZipReader;
    if (!ZipReader) throw new Error('ZIP reader module not loaded.');
    var verified = await verifyAccountAndQuota(0);
    var fileInfo = await fetchFileMetadata(archiveFileId, verified.token);
    var reader = ZipReader.fromDriveRange({
      fileId: archiveFileId,
      name: fileInfo.name,
      size: fileInfo.sizeBytes,
      getToken: async function () {
        var Cloud = getCloud();
        var t = Cloud && Cloud.getDriveToken ? Cloud.getDriveToken() : '';
        if (t) return t;
        var a = await ensureDriveToken();
        return a.token;
      }
    });
    var extracted = await ZipReader.extractEntry(reader, entryMeta, opts);
    var mime = (root.BL && root.BL.inferMimeFromName(entryMeta.entryPath || entryMeta.path || '')) || 'application/octet-stream';
    var blob = new Blob([extracted.bytes], { type: mime });
    return { blob: blob, mimeType: mime, sizeBytes: extracted.size, archiveName: fileInfo.name };
  }

  // Fetch a small standalone private Drive file for inline playback/preview
  async function fetchStandaloneBlob(fileId, maxBytes) {
    var cap = maxBytes || (50 * 1024 * 1024);
    var verified = await verifyAccountAndQuota(0);
    var meta = await fetchFileMetadata(fileId, verified.token);
    if (meta.sizeBytes > cap) {
      throw new Error('This file is ' + Math.round(meta.sizeBytes / 1048576) + ' MB. Open it directly in Google Drive to stream without using phone memory.');
    }
    var resp = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media', {
      headers: { Authorization: 'Bearer ' + verified.token }
    });
    if (!resp.ok) throw new Error('Could not stream file from Drive (HTTP ' + resp.status + ').');
    var blob = await resp.blob();
    return { blob: blob, meta: meta };
  }

  var DriveClient = {
    CHUNK_SIZE: CHUNK_SIZE,
    verifyAccountAndQuota: verifyAccountAndQuota,
    verifyFolderAccess: verifyFolderAccess,
    fetchFileMetadata: fetchFileMetadata,
    pickFiles: pickFiles,
    uploadFileResumable: uploadFileResumable,
    verifyUploadedFile: verifyUploadedFile,
    extractEntryFromDriveArchive: extractEntryFromDriveArchive,
    fetchStandaloneBlob: fetchStandaloneBlob
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = DriveClient;
  else root.DriveClient = DriveClient;
})(typeof globalThis !== 'undefined' ? globalThis : this);
