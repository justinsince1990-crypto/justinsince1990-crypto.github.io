/* Sadhana Japa — Calm Private Bhakti Library UI (Study Section)
   Search, Recent, Favorites, Study-Related, Optional Review Queue, Per-File Google Drive Picker,
   Remote Range ZIP Indexing, On-Demand Entry Extraction, Resumable Uploads & Android Share Target. */
(function (root) {
  'use strict';

  var A = null;
  var SHARE_DB = 'sjShareInbox.v1';
  var SHARE_STORE = 'pending';
  var GUEST_LIB_KEY = 'sj_guest_library_v1';

  var ui = {
    tab: 'recent', // recent | favorites | study | review | all | archived
    query: '',
    category: 'all',
    source: 'all',
    limit: 8,
    studyBookFilter: null,
    pendingShares: [],
    pendingRecon: {},
    activePreviewUrl: '',
    activeShareThumbUrl: '',
    diag: {
      lastSyncAt: 0,
      folderAuthStatus: 'Not checked yet',
      lastErrorStage: '',
      lastErrorMessage: ''
    }
  };
  var reconcileInFlight = false;

  function recordDiagError(stage, err) {
    var BL = getBL();
    ui.diag.lastErrorStage = String(stage || '');
    var raw = (err && err.message) ? err.message : String(err || '');
    ui.diag.lastErrorMessage = BL && BL.sanitizeDiagnosticText ? BL.sanitizeDiagnosticText(raw) : raw.slice(0, 180);
  }

  function setLastSyncAt(ts) {
    ui.diag.lastSyncAt = ts || Date.now();
  }

  function getDiagState() {
    return Object.assign({}, ui.diag, {
      pendingCount: (ui.pendingShares || []).length
    });
  }

  function getDiagnosticsReport(extra) {
    var BL = getBL();
    if (!BL || !BL.buildSanitizedDiagnostics) return 'Diagnostics unavailable';
    var savedFolder = getSavedArchiveFolder();
    var Cloud = root.SadhanaCloud || null;
    var e = extra || {};
    return BL.buildSanitizedDiagnostics({
      appVersion: e.appVersion || 'sadhana-japa-v22',
      swControlled: !!(typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.controller),
      syncState: e.syncState || (typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online'),
      signedIn: !!(Cloud && Cloud.currentUser),
      lastSyncIso: ui.diag.lastSyncAt ? new Date(ui.diag.lastSyncAt).toISOString() : '',
      libraryItems: allLibraryItems(),
      pendingShares: ui.pendingShares || [],
      folderConfigured: !!(savedFolder && savedFolder.folderId),
      folderName: (savedFolder && savedFolder.name) || '',
      folderAuthStatus: ui.diag.folderAuthStatus || 'Not checked yet',
      lastErrorStage: ui.diag.lastErrorStage || 'none',
      lastErrorMessage: ui.diag.lastErrorMessage || 'none'
    });
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function getBL() { return root.BL; }
  function getRN() { return root.ResourceNaming; }
  function getDC() { return root.DriveClient; }
  function getZR() { return root.ZipReader; }
  function getSL() { return A && A.SL; }

  function getSelfNames() {
    var names = ['justin', 'justin timmons', 'you', 'me'];
    var Cloud = root.SadhanaCloud || null;
    if (Cloud && Cloud.currentUser && Cloud.currentUser.displayName) {
      var dn = String(Cloud.currentUser.displayName).trim();
      if (dn) {
        names.push(dn);
        dn.split(/\s+/).forEach(function (part) {
          if (part && part.length >= 3) names.push(part);
        });
      }
    }
    return names;
  }

  function revokeShareThumbUrl() {
    if (ui.activeShareThumbUrl) {
      try { URL.revokeObjectURL(ui.activeShareThumbUrl); } catch (e) {}
      ui.activeShareThumbUrl = '';
    }
  }

  function fmtSize(bytes) {
    var b = Number(bytes || 0);
    if (!b) return '';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return Math.round(b / 1024) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  }

  function pendingStageLabel(rec, recon) {
    var st = (rec && rec.stage) || '';
    if (recon && recon.action === 'verified_archive_duplicate') return '✓ Identical file already in ZIP archive';
    if (recon && recon.action === 'suggest_verified_drive') return '🔎 Possible Drive match — verify hash';
    if (st === 'saved_awaiting_cleanup') return '✓ Saved — awaiting temporary cleanup';
    if (st === 'uploaded_uncommitted' || (rec && rec.verifiedDriveMeta && rec.verifiedDriveMeta.fileId)) return '✓ Uploaded to Drive — finish saving';
    if (st === 'uploading') return 'Uploading (interrupted — resumable)';
    if (st === 'failed' || (rec && rec.lastError)) return '⚠️ Interrupted — tap to resume';
    var f0 = (rec && rec.files && rec.files[0]) || null;
    return f0 ? ('Waiting for upload · ' + fmtSize(f0.size)) : 'Ready to save';
  }

  var ARCHIVE_FOLDER_KEY = 'sj_drive_archive_folder_v1';

  /* ---------- Share Target IndexedDB Helpers (Never purge before verified cloud save!) ---------- */
  function openShareDb() {
    return new Promise(function (resolve, reject) {
      if (!('indexedDB' in root)) { resolve(null); return; }
      var req = indexedDB.open(SHARE_DB, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(SHARE_STORE)) {
          req.result.createObjectStore(SHARE_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function listPendingShares() {
    return openShareDb().then(function (db) {
      if (!db) return [];
      return new Promise(function (resolve) {
        var tx = db.transaction(SHARE_STORE, 'readonly');
        var st = tx.objectStore(SHARE_STORE);
        var req = st.getAll ? st.getAll() : null;
        if (req) {
          req.onsuccess = function () { try { db.close(); } catch (e) {} resolve(req.result || []); };
          req.onerror = function () { try { db.close(); } catch (e) {} resolve([]); };
        } else {
          try { db.close(); } catch (e) {}
          resolve([]);
        }
      });
    }).catch(function () { return []; });
  }

  function putPendingShare(rec) {
    if (!rec || !rec.id) return Promise.resolve();
    return openShareDb().then(function (db) {
      if (!db) return;
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(SHARE_STORE, 'readwrite');
        tx.objectStore(SHARE_STORE).put(rec);
        tx.oncomplete = function () { try { db.close(); } catch (e) {} resolve(); };
        tx.onerror = function () { try { db.close(); } catch (e) {} reject(tx.error || new Error('Could not save pending share')); };
      });
    });
  }

  function deletePendingShare(id) {
    return openShareDb().then(function (db) {
      if (!db) return;
      return new Promise(function (resolve) {
        var tx = db.transaction(SHARE_STORE, 'readwrite');
        tx.objectStore(SHARE_STORE).delete(id);
        tx.oncomplete = function () { try { db.close(); } catch (e) {} resolve(); };
        tx.onerror = function () { try { db.close(); } catch (e) {} resolve(); };
      });
    }).catch(function () {});
  }

  async function ensureLocalHashes(rec) {
    if (!rec || !rec.files || !rec.files[0] || !rec.files[0].blob) return rec;
    if (rec.localMd5 && rec.localCrc32 != null) return rec;
    var RN = getRN();
    if (!RN || !RN.computeBlobHashes) return rec;
    try {
      var h = await RN.computeBlobHashes(rec.files[0].blob);
      var changed = false;
      if (h.md5 && !rec.localMd5) { rec.localMd5 = h.md5; changed = true; }
      if (h.crc32 != null && rec.localCrc32 == null) { rec.localCrc32 = h.crc32; changed = true; }
      if (h.sha256 && !rec.localSha256) { rec.localSha256 = h.sha256; changed = true; }
      if (changed) { try { await putPendingShare(rec); } catch (e) {} }
    } catch (e) {}
    return rec;
  }

  // Cryptographic / ID-verified reconciliation against cloud-synced library items.
  // NEVER auto-clears based on filename or size alone!
  async function reconcilePendingShares(cloudItems) {
    var BL = getBL();
    if (!BL || !BL.reconcilePendingShare || reconcileInFlight) return { cleaned: 0, remaining: ui.pendingShares.length };
    reconcileInFlight = true;
    try {
      var list = await listPendingShares();
      var items = Array.isArray(cloudItems) ? cloudItems : allLibraryItems();
      var cleaned = 0;
      var reconMap = {};
      var remaining = [];

      for (var i = 0; i < list.length; i++) {
        var rec = list[i];
        await ensureLocalHashes(rec);
        var res = BL.reconcilePendingShare(rec, items);
        if (res.action === 'auto_cleanup') {
          await deletePendingShare(rec.id);
          cleaned++;
          continue;
        }
        reconMap[rec.id] = res;
        remaining.push(rec);
      }

      ui.pendingShares = remaining;
      ui.pendingRecon = reconMap;
      if (cleaned > 0 || list.length > 0) render();
      return { cleaned: cleaned, remaining: remaining.length };
    } finally {
      reconcileInFlight = false;
    }
  }

  async function verifyPendingAgainstDriveItem(rec, cloudItem) {
    var DC = getDC(), BL = getBL();
    if (!DC || !BL || !rec || !cloudItem) return;
    var meta = BL.parseItemMeta(cloudItem);
    var fileId = meta.drive && meta.drive.fileId;
    if (!fileId) { A.toast('No Drive file ID found on this library record.'); return; }
    await ensureLocalHashes(rec);
    if (!rec.localMd5) { A.toast('Could not compute local file hash for verification.'); return; }
    try {
      A.toast('Checking Drive file hash (MD5)…');
      var dMeta = await DC.fetchFileMetadata(fileId);
      var remoteMd5 = String((dMeta && dMeta.md5Checksum) || '').toLowerCase();
      if (!remoteMd5) {
        A.toast('Google Drive did not return an MD5 checksum for this item — kept safely for manual review.');
        return;
      }
      if (remoteMd5 === rec.localMd5.toLowerCase()) {
        // Exact cryptographic proof! Persist contentMd5 on cloud record (non-destructive) & clean up temp copy.
        meta.contentMd5 = remoteMd5;
        if (dMeta.sizeBytes && !meta.drive.sizeBytes) meta.drive.sizeBytes = dMeta.sizeBytes;
        meta.drive.md5Checksum = remoteMd5;
        if (!cloudItem.legacyId) {
          try {
            await A.saveLibraryItem(Object.assign({}, cloudItem, { metaJson: JSON.stringify(meta) }));
          } catch (e) {}
        }
        await deletePendingShare(rec.id);
        await reconcilePendingShares(allLibraryItems());
        A.toast('Verified exact MD5 match in Drive ✓ Cleared temporary copy 🙏');
      } else {
        A.toast('Different file content (MD5 did not match) — kept safely so nothing is lost.');
      }
    } catch (err) {
      recordDiagError('verify_drive_md5', err);
      if (isDriveAuthError(err)) {
        showDriveAuthRecovery(err, function () { verifyPendingAgainstDriveItem(rec, cloudItem); });
      } else {
        A.toast((err && err.message) || 'Could not verify Drive file right now');
      }
    }
  }

  async function openRepairPendingSharesModal() {
    var BL = getBL();
    if (!BL) return;
    var recRes = await reconcilePendingShares(allLibraryItems());
    var d = $('dlg'), f = $('dlgForm');
    if (!d || !f) return;
    if (d.open) { try { d.close(); } catch (e) {} }

    if (!ui.pendingShares.length) {
      f.innerHTML =
        '<b>🔧 Pending Shares Check</b>' +
        '<div class="small" style="margin:8px 0 12px;color:var(--text)">' +
          (recRes.cleaned
            ? ('Automatically verified and cleared <b>' + recRes.cleaned + '</b> completed temporary share' + (recRes.cleaned === 1 ? '' : 's') + '. Your share inbox is now clean. Hare Krishna 🙏')
            : 'No pending Android shares are waiting on this device. Everything is clean. Hare Krishna 🙏') +
        '</div>' +
        '<div class="row" style="justify-content:flex-end"><button class="btn s p" value="cancel" formnovalidate>Done</button></div>';
      d.onclose = null;
      d.returnValue = '';
      d.showModal();
      return;
    }

    var rowsHtml = ui.pendingShares.map(function (ps, idx) {
      var f0 = (ps.files && ps.files[0]) || null;
      var recon = ui.pendingRecon[ps.id] || BL.reconcilePendingShare(ps, allLibraryItems());
      var label = (ps.draft && ps.draft.title) || (f0 && f0.name) || ps.title || 'Shared item';
      var stText = pendingStageLabel(ps, recon);
      var matchInfo = '';
      var btns = '';

      if (ps.stage === 'saved_awaiting_cleanup' && ps.committedFingerprint) {
        btns += '<button type="button" class="btn xs p" data-rp-clear="' + idx + '">✓ Clear finished temp</button>';
      } else if (recon.action === 'resume_commit') {
        btns += '<button type="button" class="btn xs p" data-rp-open="' + idx + '">✓ Finish saving (0 re-upload)</button>';
      } else if (recon.action === 'suggest_verified_drive' && recon.item) {
        matchInfo = '<div class="small" style="margin-top:3px;color:var(--saf2)">Matches saved Library item: <b>' + esc(recon.item.title) + '</b> (' + esc(recon.proof) + ')</div>';
        btns += '<button type="button" class="btn xs p" data-rp-verify-md5="' + idx + '">🔐 Verify MD5 in Drive &amp; Clear</button>';
        btns += '<button type="button" class="btn xs" data-rp-open="' + idx + '">Review</button>';
      } else if (recon.action === 'verified_archive_duplicate' && recon.item) {
        matchInfo = '<div class="small" style="margin-top:3px;color:var(--ok)">Exact content match (CRC-32 + size) in ZIP archive: <b>' + esc(recon.item.title) + '</b></div>';
        btns += '<button type="button" class="btn xs p" data-rp-clear-zip="' + idx + '">✓ Keep ZIP copy &amp; clear temp</button>';
        btns += '<button type="button" class="btn xs" data-rp-open="' + idx + '">Upload standalone &amp; link</button>';
      } else {
        if (recon.action === 'suggest_archive_match' && recon.item) {
          matchInfo = '<div class="small" style="margin-top:3px">Same filename in ZIP (unverified content): ' + esc(recon.item.title) + '</div>';
        }
        btns += '<button type="button" class="btn xs p" data-rp-open="' + idx + '">Resume / Review</button>';
      }

      return '<div class="soft-card" style="margin:6px 0;padding:8px 10px">' +
        '<div class="small" style="color:var(--text);overflow-wrap:anywhere"><b>' + esc(label) + '</b>' + (f0 ? (' · ' + esc(f0.name) + ' (' + fmtSize(f0.size) + ')') : '') + '</div>' +
        '<div class="small" style="margin-top:2px">' + esc(stText) + (ps.localMd5 ? ' · Hash ready ✓' : '') + '</div>' +
        matchInfo +
        '<div class="row" style="margin:6px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:6px">' + btns + '</div>' +
      '</div>';
    }).join('');

    f.innerHTML =
      '<b>🔧 Repair Pending Shares</b>' +
      '<div class="small" style="margin:4px 0 8px">' +
        (recRes.cleaned ? ('Auto-cleared ' + recRes.cleaned + ' verified item(s). ') : '') +
        'Unfinished shares are never cleared on filename or size alone — only cryptographic proof (MD5 / CRC-32) or your explicit confirmation.' +
      '</div>' +
      '<div style="max-height:52vh;overflow-y:auto">' + rowsHtml + '</div>' +
      '<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn s" value="cancel" formnovalidate>Close</button></div>';
    d.onclose = null;
    d.returnValue = '';
    d.showModal();

    f.querySelectorAll('[data-rp-open]').forEach(function (b) {
      b.onclick = function () {
        var ps = ui.pendingShares[parseInt(b.dataset.rpOpen, 10)];
        d.close();
        if (ps) openShareReviewDialog(ps);
      };
    });
    f.querySelectorAll('[data-rp-clear]').forEach(function (b) {
      b.onclick = async function () {
        var ps = ui.pendingShares[parseInt(b.dataset.rpClear, 10)];
        if (!ps) return;
        await deletePendingShare(ps.id);
        await reconcilePendingShares(allLibraryItems());
        A.toast('Cleared finished temporary copy ✓');
        openRepairPendingSharesModal();
      };
    });
    f.querySelectorAll('[data-rp-clear-zip]').forEach(function (b) {
      b.onclick = async function () {
        var ps = ui.pendingShares[parseInt(b.dataset.rpClearZip, 10)];
        if (!ps) return;
        await deletePendingShare(ps.id);
        await reconcilePendingShares(allLibraryItems());
        A.toast('Kept existing ZIP archive entry & cleared temp copy ✓');
        openRepairPendingSharesModal();
      };
    });
    f.querySelectorAll('[data-rp-verify-md5]').forEach(function (b) {
      b.onclick = async function () {
        var ps = ui.pendingShares[parseInt(b.dataset.rpVerifyMd5, 10)];
        var recon = ps && ui.pendingRecon[ps.id];
        if (!ps || !recon || !recon.item) return;
        d.close();
        await verifyPendingAgainstDriveItem(ps, recon.item);
      };
    });
  }

  /* ---------- Consistent In-App Confirmation Dialog (replaces native browser confirm()) ---------- */
  function inAppConfirm(opts) {
    var o = opts || {};
    return new Promise(function (resolve) {
      var d = $('dlg'), f = $('dlgForm');
      if (!d || !f) { resolve(false); return; }
      if (d.open) { try { d.close(); } catch (e) {} }
      var settled = false;
      function finish(val) {
        if (settled) return;
        settled = true;
        d.onclose = null;
        if (d.open) { try { d.close(); } catch (e) {} }
        resolve(val);
      }
      f.innerHTML =
        '<b>' + esc(o.title || 'Please confirm') + '</b>' +
        '<div class="small" style="margin:8px 0 12px;color:var(--text);line-height:1.5">' + (o.bodyHtml || esc(o.body || '')) + '</div>' +
        '<div class="row" style="justify-content:flex-end;gap:8px;flex-wrap:wrap">' +
          '<button type="button" class="btn s" id="iacCancel">' + esc(o.cancelLabel || 'Cancel') + '</button>' +
          '<button type="button" class="btn s ' + (o.danger ? 'd' : 'p') + '" id="iacOk">' + esc(o.okLabel || 'Continue') + '</button>' +
        '</div>';
      d.onclose = function () { finish(false); };
      d.returnValue = '';
      d.showModal();
      f.querySelector('#iacCancel').onclick = function () { finish(false); };
      f.querySelector('#iacOk').onclick = function () { finish(true); };
    });
  }

  /* ---------- Remembered Private Drive Archive Destination (strictly drive.file) ---------- */
  function getSavedArchiveFolder() {
    var S = A && A.getState ? A.getState() : null;
    var f = S && S.settings && S.settings.driveArchiveFolder;
    if (f && f.folderId) return f;
    try {
      var raw = localStorage.getItem(ARCHIVE_FOLDER_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.folderId) {
        if (S && S.settings) S.settings.driveArchiveFolder = parsed;
        return parsed;
      }
    } catch (e) {}
    return null;
  }

  function setSavedArchiveFolder(folder) {
    var clean = folder && folder.folderId ? {
      folderId: String(folder.folderId),
      name: String(folder.name || 'Private Drive Folder').slice(0, 120),
      webViewLink: folder.webViewLink ? String(folder.webViewLink).slice(0, 300) : '',
      verifiedAt: Date.now()
    } : null;
    var S = A && A.getState ? A.getState() : null;
    if (S && S.settings) {
      S.settings.driveArchiveFolder = clean;
      if (A && A.persistProfile) A.persistProfile();
    }
    try {
      if (clean) localStorage.setItem(ARCHIVE_FOLDER_KEY, JSON.stringify(clean));
      else localStorage.removeItem(ARCHIVE_FOLDER_KEY);
    } catch (e) {}
    if (clean) ui.diag.folderAuthStatus = 'Selected & saved';
    else ui.diag.folderAuthStatus = 'Not configured';
    return clean;
  }

  function resetArchiveFolder() {
    setSavedArchiveFolder(null);
    if (A && A.toast) A.toast('Remembered Drive folder cleared');
    render();
  }

  async function chooseArchiveFolder(title) {
    var DC = getDC();
    if (!DC) throw new Error('Google Drive client unavailable');
    var folders = await DC.pickFiles({
      foldersOnly: true,
      title: title || 'Select your private Bhakti Archive folder'
    });
    if (!folders || !folders.length || !folders[0].fileId) return null;
    return setSavedArchiveFolder({
      folderId: folders[0].fileId,
      name: folders[0].name || 'Bhakti Archive',
      webViewLink: folders[0].webViewLink || ''
    });
  }

  // Revalidates remembered folder access with accurate error taxonomy:
  // - auth / account_mismatch -> trigger Drive auth recovery & retry WITHOUT forcing folder re-selection!
  // - network -> surface transient connectivity error WITHOUT forcing folder re-selection!
  // - no_access / trashed_or_invalid / read_only -> request folder re-selection (NEVER silently fall back to Drive root!).
  async function ensureArchiveFolder(opts) {
    var o = opts || {};
    var DC = getDC();
    if (!DC) throw new Error('Google Drive client unavailable');
    var saved = o.forcePick ? null : getSavedArchiveFolder();

    if (saved && saved.folderId) {
      var check = await DC.verifyFolderAccess(saved.folderId);
      if (check.ok && (check.folder || check.id)) {
        var verifiedName = (check.folder && check.folder.name) || check.name || saved.name;
        var verifiedLink = (check.folder && check.folder.webViewLink) || check.webViewLink || saved.webViewLink;
        ui.diag.folderAuthStatus = 'Verified ✓';
        if (verifiedName && verifiedName !== saved.name) {
          saved = setSavedArchiveFolder({
            folderId: saved.folderId,
            name: verifiedName,
            webViewLink: verifiedLink
          });
        }
        return saved;
      }
      if (check.reason === 'auth' || check.reason === 'account_mismatch') {
        ui.diag.folderAuthStatus = check.reason === 'account_mismatch' ? 'Wrong Google account' : 'Authorization refresh needed';
        var authErr = new Error(check.message || 'Your Google Drive session needs authorization. Tap Authorize & Resume to continue.');
        authErr.code = check.reason === 'account_mismatch' ? 'DRIVE_AUTH_MISMATCH' : 'DRIVE_AUTH_EXPIRED';
        recordDiagError('folder_auth', authErr);
        throw authErr;
      }
      if (check.reason === 'network') {
        ui.diag.folderAuthStatus = 'Temporary network error';
        var netErr = new Error(check.message || 'Could not reach Google Drive right now. Your remembered folder and draft are safely preserved — please retry when online.');
        netErr.code = 'DRIVE_NETWORK_ERROR';
        recordDiagError('folder_network', netErr);
        throw netErr;
      }
      ui.diag.folderAuthStatus = 'Re-selection needed (' + (check.reason || 'no_access') + ')';
      var repick = await inAppConfirm({
        title: 'Re-select your private Drive folder',
        bodyHtml: 'Sadhana Japa uses per-file Drive access (<code>drive.file</code>) and Google Drive reported that <b>' + esc(saved.name) + '</b> needs folder permission refreshed (' + esc(check.message || check.reason || 'access check failed') + '). Choose the folder again so uploads stay organized in your private archive (never dropped in Drive root).',
        okLabel: 'Choose folder',
        cancelLabel: 'Cancel'
      });
      if (!repick) return null;
      return await chooseArchiveFolder('Re-select your private Bhakti Archive folder');
    }

    var pickNow = await inAppConfirm({
      title: 'Choose your private Drive archive folder',
      bodyHtml: 'Select your private folder (such as <b>Bhakti Archive</b>). Sadhana Japa will remember it across sessions so future shares upload in one tap.<br><br>If you cancel, nothing will be uploaded to your Drive root.',
      okLabel: 'Choose folder',
      cancelLabel: 'Cancel'
    });
    if (!pickNow) return null;
    return await chooseArchiveFolder('Select your private Bhakti Archive folder');
  }

  /* ---------- OAuth Reliability & Auto-Resume Helpers ---------- */
  function isDriveAuthError(err) {
    if (!err) return false;
    var code = String(err.code || '');
    if (code.indexOf('DRIVE_AUTH_') === 0) return true;
    if (code === 'DRIVE_NETWORK_ERROR') return false;
    var msg = String(err.message || '');
    return /sign in|session expired|authorization|popup|token|401|same google account/i.test(msg);
  }

  function showDriveAuthRecovery(err, onResume, onCancel) {
    var d = $('dlg'), f = $('dlgForm');
    if (!d || !f) return;
    if (d.open) { try { d.close(); } catch (e) {} }
    var code = String((err && err.code) || '');
    var headline = code === 'DRIVE_AUTH_MISMATCH'
      ? 'Wrong Google account selected'
      : code === 'DRIVE_AUTH_BLOCKED'
        ? 'Authorization window was blocked'
        : code === 'DRIVE_AUTH_TIMEOUT'
          ? 'Authorization window timed out'
          : 'Google Drive authorization needed';
    var detail = (err && err.message) ? err.message : 'Your temporary Google Drive access needs to be refreshed.';
    var Cloud = root.SadhanaCloud;
    var acctHint = (Cloud && Cloud.currentUser && Cloud.currentUser.email)
      ? '<div class="small" style="margin-top:6px">Expected Google account: <b>' + esc(Cloud.currentUser.email) + '</b></div>'
      : '';

    f.innerHTML =
      '<b>🔐 ' + esc(headline) + '</b>' +
      '<div class="small" style="margin-top:8px;color:var(--text);line-height:1.5">' + esc(detail) + '</div>' +
      acctHint +
      '<div class="small" style="margin-top:6px">All of your entered details and temporary files are safely preserved. Tap below to authorize Google Drive (<code>drive.file</code> only) and automatically continue.</div>' +
      '<div class="row" style="margin-top:12px;justify-content:flex-end;gap:8px;flex-wrap:wrap">' +
        '<button type="button" class="btn s" id="darCancel">Not now</button>' +
        '<button type="button" class="btn s p" id="darRetry">Authorize &amp; Resume</button>' +
      '</div>';
    d.onclose = null;
    d.returnValue = '';
    d.showModal();

    f.querySelector('#darCancel').onclick = function () {
      d.close();
      if (typeof onCancel === 'function') onCancel();
    };
    f.querySelector('#darRetry').onclick = async function () {
      var btn = f.querySelector('#darRetry');
      btn.disabled = true;
      btn.textContent = 'Authorizing…';
      try {
        if (!Cloud || !Cloud.requestDriveAccess) throw new Error('Cloud sync unavailable');
        await Cloud.requestDriveAccess({ forceConsent: code === 'DRIVE_AUTH_MISMATCH' || code === 'DRIVE_AUTH_EXPIRED' });
        d.close();
        if (typeof onResume === 'function') onResume();
      } catch (e2) {
        btn.disabled = false;
        btn.textContent = 'Authorize & Resume';
        A.toast((e2 && e2.message) || 'Authorization did not complete');
      }
    };
  }

  /* ---------- Guest Local Fallback (small metadata only) ---------- */
  function loadGuestLibrary() {
    try {
      var raw = localStorage.getItem(GUEST_LIB_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function saveGuestLibrary(items) {
    try {
      localStorage.setItem(GUEST_LIB_KEY, JSON.stringify((items || []).slice(0, 120)));
    } catch (e) {}
  }
  function clearGuestLibrary() {
    try { localStorage.removeItem(GUEST_LIB_KEY); } catch (e) {}
  }

  /* ---------- Combined Non-Destructive View (Firestore bhaktiLibrary + Legacy refLibrary) ---------- */
  function allLibraryItems() {
    var BL = getBL();
    var primary = (A && A.getLibraryItems ? A.getLibraryItems() : []) || [];
    var seen = {};
    primary.forEach(function (it) { if (it && it.fingerprint) seen[it.fingerprint] = true; });
    var S = A && A.getState ? A.getState() : null;
    var legacy = (S && S.settings && Array.isArray(S.settings.refLibrary)) ? S.settings.refLibrary : [];
    var merged = primary.slice();
    legacy.forEach(function (r) {
      if (!r || !r.id) return;
      var fp = 'leg_' + String(r.id).replace(/[^a-zA-Z0-9_-]/g, '');
      if (seen[fp]) return;
      merged.push({
        id: 'legacy:' + r.id,
        legacyId: r.id,
        fingerprint: fp,
        entityType: 'resource',
        title: r.title || 'Saved note',
        category: (r.category || '').toLowerCase().indexOf('scripture') >= 0 ? 'scripture' : 'note',
        sourceType: 'manual',
        sourceLabel: r.category || 'Reference Library',
        sender: r.source || '',
        originDate: r.added || '',
        originTimestamp: 0,
        excerpt: r.body || '',
        url: '',
        scriptureRefs: BL ? BL.extractScriptureRefs((r.title || '') + ' ' + (r.source || '') + ' ' + (r.body || '')) : [],
        tags: [r.category || 'reference'],
        storageStatus: 'cloud_only',
        status: 'saved',
        favorite: false,
        notes: '',
        metaJson: '{}',
        createdAt: 1,
        updatedAt: 1
      });
    });
    return merged;
  }

  function currentStudyTokens() {
    if (ui.studyBookFilter) return ui.studyBookFilter.tokens;
    var S = A && A.getState ? A.getState() : null;
    var books = (S && S.settings && S.settings.scriptures) || [];
    var tokens = [];
    books.forEach(function (b) {
      if (b && b.loc) {
        if (b.id === 'bg') tokens.push('bg ', 'bhagavad', 'gita', 'gītā');
        else if (b.id === 'sb') tokens.push('sb ', 'bhagavatam', 'bhāgavatam');
        else if (b.id === 'cc') tokens.push('cc ', 'caitanya');
        else if (b.id === 'nod') tokens.push('nod', 'nectar of devotion');
        else tokens.push(String(b.title || '').toLowerCase().slice(0, 12));
      }
    });
    return tokens;
  }

  function revokePreviewUrl() {
    if (ui.activePreviewUrl) {
      try { URL.revokeObjectURL(ui.activePreviewUrl); } catch (e) {}
      ui.activePreviewUrl = '';
    }
  }

  /* ---------- Main Calm Bhakti Library Renderer (#refLibCard inside Study) ---------- */
  function render() {
    var box = $('refLibCard');
    if (!box || !A || !getBL()) return;
    var BL = getBL(), SL = getSL();
    var all = allLibraryItems();
    var activeCount = all.filter(function (x) { return x && x.status !== 'archived'; }).length;
    var archivedCount = all.filter(function (x) { return x && x.status === 'archived'; }).length;
    // Content review queue stays strictly separate from Android pending share operations
    var reviewCount = BL.filterLibrary(all, { tab: 'review' }).length;
    if (ui.tab === 'archived' && archivedCount === 0) ui.tab = 'recent';
    var filtered = BL.filterLibrary(all, {
      tab: ui.tab,
      query: ui.query,
      category: ui.category,
      source: ui.source,
      studyTokens: currentStudyTokens()
    });

    // When searching, also show matching prayers & mentor guidance calmly below
    var prayerHits = [];
    if (ui.query.trim().length >= 2 && SL && SL.PRAYER_CARDS) {
      var qLow = ui.query.trim().toLowerCase();
      prayerHits = SL.PRAYER_CARDS.filter(function (p) {
        return (p.title + ' ' + p.id).toLowerCase().indexOf(qLow) >= 0;
      }).slice(0, 4);
    }

    var shown = filtered.slice(0, ui.limit);
    var hasMore = filtered.length > shown.length;

    var html =
      '<div class="card-hd">' +
        '<b>📚 Bhakti Library</b>' +
        '<div style="display:flex;gap:5px;align-items:center">' +
          '<button type="button" class="btn xs p" id="blAddMenuBtn">+ Add / Import</button>' +
        '</div>' +
      '</div>' +
      '<div class="small" style="margin-bottom:8px">Private searchable archive of devotional audio, PDFs, links, scripture notes, and mentor guidance. Large files stay in Google Drive (0 KB on phone).</div>';

    // Pending Share Target banner (separate from content Review queue; includes Repair action)
    if (ui.pendingShares.length) {
      html += '<div class="banner" style="margin:0 0 8px">' +
        '<div class="row" style="margin:0;align-items:center;justify-content:space-between;gap:6px">' +
          '<b>📥 ' + ui.pendingShares.length + ' pending shared item' + (ui.pendingShares.length === 1 ? '' : 's') + '</b>' +
          '<button type="button" class="btn xs" id="blRepairSharesBtn">🔧 Repair</button>' +
        '</div>' +
        '<div class="small" style="margin-top:2px">Temporary copies stay safe until verified in Drive and saved to your Library.</div>' +
        ui.pendingShares.slice(0, 3).map(function (ps, idx) {
          var f0 = (ps.files && ps.files[0]) || null;
          var recon = ui.pendingRecon[ps.id] || null;
          var label = (ps.draft && ps.draft.title) || (f0 && f0.name) || ps.title || 'Shared item';
          var stText = pendingStageLabel(ps, recon);
          var btnText = (ps.stage === 'saved_awaiting_cleanup')
            ? 'Clear'
            : (ps.verifiedDriveMeta && ps.verifiedDriveMeta.fileId)
              ? 'Finish saving'
              : (recon && (recon.action === 'suggest_verified_drive' || recon.action === 'verified_archive_duplicate'))
                ? 'Resolve'
                : ps.lastError ? 'Resume' : 'Review';
          return '<div class="row" style="margin:6px 0 0;gap:6px;align-items:center">' +
            '<div class="small" style="flex:1;min-width:0;overflow-wrap:anywhere"><b>' + esc(label.slice(0, 56)) + '</b><br>' + esc(stText) + '</div>' +
            '<button type="button" class="btn xs p" data-bl-open-share="' + idx + '">' + btnText + '</button>' +
          '</div>';
        }).join('') +
      '</div>';
    }

    // Search box
    html += '<input type="text" id="blSearchIn" placeholder="Search verses, audio, Anjana, Raj…" value="' + esc(ui.query) + '">';

    // Calm primary tabs (All clearly shows active count; Archived appears when archived records exist)
    var tabDefs = [
      ['recent', 'Recent'],
      ['favorites', '★ Favorites'],
      ['study', ui.studyBookFilter ? ('📖 ' + ui.studyBookFilter.label) : '📖 Study'],
      ['review', 'Review' + (reviewCount ? ' (' + reviewCount + ')' : '')],
      ['all', 'All (' + activeCount + ' active)']
    ];
    if (archivedCount > 0) {
      tabDefs.push(['archived', '🗄️ Archived (' + archivedCount + ')']);
    }

    html += '<div class="qchips" id="blTabs" style="margin-top:8px">' +
      tabDefs.map(function (t) {
        return '<button type="button" class="chip' + (ui.tab === t[0] ? ' on' : '') + '" data-bltab="' + t[0] + '">' + esc(t[1]) + '</button>';
      }).join('') +
      (ui.studyBookFilter ? '<button type="button" class="chip" id="blClearBookF">✕ Clear book filter</button>' : '') +
    '</div>';

    if (ui.tab === 'archived') {
      html += '<div class="small" style="margin-top:6px;color:var(--mute)">Archived items are hidden from All and Recent views, never deleted. Tap <b>Restore</b> on any item to bring it back.</div>';
    } else if (ui.tab === 'all' && archivedCount > 0) {
      html += '<div class="small" style="margin-top:5px;color:var(--mute)">Showing ' + activeCount + ' active item' + (activeCount === 1 ? '' : 's') + ' (' + archivedCount + ' archived hidden in 🗄️ Archived).</div>';
    }

    // Progressive-disclosure Source & Category filters
    var activeFilterCount = (ui.category !== 'all' ? 1 : 0) + (ui.source !== 'all' ? 1 : 0);
    html += '<details style="margin:8px 0 4px"' + (activeFilterCount ? ' open' : '') + '>' +
      '<summary class="small" style="cursor:pointer;color:var(--mute)">Filter by source or type' + (activeFilterCount ? ' (' + activeFilterCount + ' active)' : '') + '</summary>' +
      '<div class="qchips" id="blSrcChips" style="margin-top:6px">' +
        [['all', 'All sources'], ['whatsapp_gita_group', 'Gita Study'], ['whatsapp_anjana', 'Anjana'], ['whatsapp_raj', 'Raj'], ['drive', 'Drive'], ['share_target', 'Shared'], ['manual', 'Notes']].map(function (s) {
          return '<button type="button" class="chip' + (ui.source === s[0] ? ' on' : '') + '" data-blsrc="' + s[0] + '">' + esc(s[1]) + '</button>';
        }).join('') +
      '</div>' +
      '<div class="qchips" id="blCatChips" style="margin-top:6px">' +
        [['all', 'All types']].concat(BL.CATEGORIES.map(function (c) {
          return [c, BL.CATEGORY_META[c].icon + ' ' + BL.CATEGORY_META[c].label];
        })).map(function (c) {
          return '<button type="button" class="chip' + (ui.category === c[0] ? ' on' : '') + '" data-blcat="' + c[0] + '">' + esc(c[1]) + '</button>';
        }).join('') +
      '</div>' +
    '</details>';

    // Prayer quick hits when searching
    if (prayerHits.length) {
      html += '<div style="margin-top:8px"><div class="small" style="color:var(--saf2);font-weight:600">Matching Prayers</div>' +
        prayerHits.map(function (p) {
          return '<div class="jentry" data-bl-prayer="' + esc(p.id) + '"><div class="jentry-hd"><b>🙏 ' + esc(p.title) + '</b><span class="mtag">Prayer</span></div></div>';
        }).join('') + '</div>';
    }

    // Library list
    html += '<div id="blList" style="margin-top:8px">';
    if (!shown.length) {
      html += '<div class="small" style="padding:6px 0">' +
        (ui.tab === 'favorites' ? 'Star any resource to keep it handy here.'
          : ui.tab === 'review' ? 'Your review queue is clear. Hare Krishna 🙏'
          : ui.tab === 'archived' ? 'No archived items.'
          : ui.tab === 'study' ? 'No library items linked to your current scripture study yet. Import chats or add notes with verse references (e.g. BG 2.47).'
          : 'Your Bhakti Library is ready. Tap “+ Add / Import” to pick files from Google Drive, index a WhatsApp study archive, or save a note.') +
        '</div>';
    } else {
      html += shown.map(function (it) { return renderItemRow(it); }).join('');
      if (hasMore) {
        html += '<div class="row" style="justify-content:center;margin-top:8px"><button type="button" class="btn xs" id="blMoreBtn">Show more (' + (filtered.length - shown.length) + ' remaining)</button></div>';
      }
    }
    html += '</div>';

    box.innerHTML = html;
    bindMainEvents(box);
  }

  function renderItemRow(it) {
    var BL = getBL();
    var meta = BL.parseItemMeta(it);
    var cm = BL.CATEGORY_META[it.category] || { icon: '📝', label: it.category };
    var sm = BL.displayStorageStatus(it);
    var safeUrl = BL.safeHref(it.url);
    var driveLink = meta.drive && BL.safeHref(meta.drive.webViewLink);
    var hasArchiveEntry = !!(meta.archive && meta.archive.fileId && meta.archive.entryPath);
    var sizeStr = fmtSize((meta.drive && meta.drive.sizeBytes) || meta.sizeBytes || (meta.archive && meta.archive.uncompressedSize) || 0);
    var sugMatch = meta.suggestedDriveMatch || null;
    var isArchived = it.status === 'archived';
    var isUnrelated = !!(BL.isUnrelatedNonDevotional && BL.isUnrelatedNonDevotional(it));

    var prov = [it.sourceLabel || BL.SOURCE_LABELS[it.sourceType] || 'Library'];
    if (it.sender) prov.push(it.sender);
    if (it.originDate) prov.push(A.nice(it.originDate));
    if (sizeStr) prov.push(sizeStr);

    var refsHtml = (it.scriptureRefs || []).slice(0, 5).map(function (r) {
      var vUrl = BL.vedabaseLinkForRef(r);
      return vUrl
        ? '<a class="mtag" target="_blank" rel="noopener" href="' + esc(vUrl) + '" style="text-decoration:none">📖 ' + esc(r) + ' ↗</a>'
        : '<span class="mtag">📖 ' + esc(r) + '</span>';
    }).join('');

    var actionsHtml = '<div class="row" style="margin:6px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:5px">';
    if (isArchived && !it.legacyId) {
      actionsHtml += '<button type="button" class="btn xs p" data-bl-restore="' + esc(it.id) + '">↩️ Restore</button>';
    }
    if (driveLink) {
      actionsHtml += '<a class="btn xs p" target="_blank" rel="noopener" href="' + esc(driveLink) + '">↗ Open in Drive</a>';
      if (meta.drive && meta.drive.fileId && (it.category === 'audio' || it.category === 'image' || it.category === 'pdf')) {
        actionsHtml += '<button type="button" class="btn xs" data-bl-stream="' + esc(it.id) + '">▶ Preview</button>';
      }
    } else if (hasArchiveEntry) {
      actionsHtml += '<button type="button" class="btn xs p" data-bl-extract-preview="' + esc(it.id) + '">▶ Retrieve from ZIP</button>';
      actionsHtml += '<button type="button" class="btn xs" data-bl-extract-drive="' + esc(it.id) + '">☁️ Save standalone to Drive</button>';
    } else if (safeUrl) {
      actionsHtml += '<a class="btn xs p" target="_blank" rel="noopener" href="' + esc(safeUrl) + '">↗ Open link</a>';
    }
    if (!isArchived && !isUnrelated && (it.category === 'audio' || it.category === 'video')) {
      actionsHtml += '<button type="button" class="btn xs" data-bl-hear="' + esc(it.id) + '">🎧 Log hearing</button>';
    }
    if (!isArchived && !isUnrelated && (it.category === 'guidance' || it.sourceType === 'whatsapp_anjana' || it.sourceType === 'whatsapp_raj')) {
      actionsHtml += '<button type="button" class="btn xs" data-bl-guidance="' + esc(it.id) + '">🙏 To Guidance</button>';
    }
    if (!isArchived && !isUnrelated) {
      actionsHtml += '<button type="button" class="btn xs" data-bl-sankalpa="' + esc(it.id) + '">🌅 Sankalpa</button>';
    }
    actionsHtml += '<button type="button" class="btn xs" data-bl-edit="' + esc(it.id) + '">Edit</button>';
    actionsHtml += '</div>';

    var sugHtml = '';
    if (sugMatch && sugMatch.fileId) {
      var matchLbl = sugMatch.matchReason === 'filename+size' ? 'filename &amp; size — confirm' : 'filename only — confirm';
      sugHtml = '<div class="soft-card" style="margin:6px 0;padding:8px 10px">' +
        '<div class="small" style="overflow-wrap:anywhere"><b>Possible Drive match (' + matchLbl + '):</b> ' + esc(sugMatch.name) + (sugMatch.sizeBytes ? ' · ' + fmtSize(sugMatch.sizeBytes) : '') + '</div>' +
        '<div class="row" style="margin:5px 0 0;justify-content:flex-start;gap:6px">' +
          '<button type="button" class="btn xs p" data-bl-confirm-match="' + esc(it.id) + '">✓ Confirm link</button>' +
          '<button type="button" class="btn xs" data-bl-dismiss-match="' + esc(it.id) + '">Not a match</button>' +
        '</div>' +
      '</div>';
    }

    var ctxHtml = '';
    if (meta.context && meta.context.beforeExcerpt) {
      ctxHtml = '<div class="small" style="margin-top:4px;padding:4px 8px;border-left:2px solid var(--line);color:var(--muted);font-style:italic;overflow-wrap:anywhere">' +
        'In reply to ' + esc(meta.context.beforeSender || 'earlier') + ': “' +
        esc(meta.context.beforeExcerpt.length > 140 ? (meta.context.beforeExcerpt.slice(0, 137) + '…') : meta.context.beforeExcerpt) + '”' +
      '</div>';
    }

    // Concise caption/excerpt with expandable full-text view for longer teachings
    var excerptHtml = '';
    if (it.excerpt) {
      if (it.excerpt.length > 220) {
        excerptHtml =
          '<div class="small" style="margin-top:4px;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere">' + esc(it.excerpt.slice(0, 217) + '…') + '</div>' +
          '<details style="margin-top:3px"><summary class="small" style="cursor:pointer;color:var(--saf2)">Read full text</summary>' +
            '<div class="small" style="margin-top:4px;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere">' + esc(it.excerpt) + '</div>' +
          '</details>';
      } else {
        excerptHtml = '<div class="small" style="margin-top:4px;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere">' + esc(it.excerpt) + '</div>';
      }
    }

    // OCR text is strictly separated from captions & shown ONLY via progressive disclosure!
    var ocrVisibleText = (meta.ocr && (meta.ocr.cleanText || meta.ocr.text || '')) || '';
    var ocrHtml = '';
    if (ocrVisibleText && ocrVisibleText !== it.excerpt) {
      var ocrConfLbl = (meta.ocr && meta.ocr.confidence) ? (' · ' + Math.round(meta.ocr.confidence) + '%') : '';
      ocrHtml = '<details style="margin-top:4px"><summary class="small" style="cursor:pointer;color:var(--mute)">🔍 Recognized text (on-device OCR' + ocrConfLbl + ')</summary>' +
        '<div class="small" style="margin-top:4px;padding:6px 8px;background:var(--bg);border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere">' + esc(ocrVisibleText) + '</div>' +
      '</details>';
    }

    return '<div class="jentry" style="cursor:default">' +
      '<div class="jentry-hd" style="align-items:flex-start">' +
        '<div style="flex:1;min-width:0;overflow-wrap:anywhere"><b>' + cm.icon + ' ' + esc(it.title) + '</b></div>' +
        '<button type="button" class="btn xs" data-bl-fav="' + esc(it.id) + '" aria-label="Toggle favorite" style="flex:none;padding:2px 8px">' + (it.favorite ? '★' : '☆') + '</button>' +
      '</div>' +
      '<div class="small" style="margin-top:2px;overflow-wrap:anywhere">' + esc(prov.join(' · ')) + ' · <span class="state-tag' + (sm.kind === 'drive_verified' ? ' completed' : '') + '">' + esc(sm.short) + '</span>' + (isArchived ? ' · <span class="mtag">Archived</span>' : '') + '</div>' +
      (refsHtml ? '<div style="margin-top:4px">' + refsHtml + '</div>' : '') +
      ctxHtml +
      excerptHtml +
      ocrHtml +
      (it.notes ? '<div class="small" style="margin-top:3px;color:var(--saf2);overflow-wrap:anywhere">Note: ' + esc(it.notes) + '</div>' : '') +
      sugHtml +
      actionsHtml +
    '</div>';
  }

  function findItem(id) {
    return allLibraryItems().find(function (x) { return x && x.id === id; }) || null;
  }

  async function restoreArchivedItem(itemId) {
    var it = findItem(itemId);
    if (!it || it.legacyId) return;
    await A.saveLibraryItem(Object.assign({}, it, { status: 'saved' }));
    render();
    A.toast('Restored to Bhakti Library 🙏');
  }

  function bindMainEvents(box) {
    var searchEl = $('blSearchIn');
    if (searchEl) {
      searchEl.addEventListener('input', function () {
        ui.query = this.value;
        ui.limit = 8;
        var pos = this.selectionStart;
        render();
        var el = $('blSearchIn');
        if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (e) {} }
      });
    }
    var addBtn = $('blAddMenuBtn');
    if (addBtn) addBtn.onclick = openAddImportMenu;
    var repBtn = $('blRepairSharesBtn');
    if (repBtn) repBtn.onclick = openRepairPendingSharesModal;
    var clrBook = $('blClearBookF');
    if (clrBook) clrBook.onclick = function () { ui.studyBookFilter = null; render(); };

    var tabs = $('blTabs');
    if (tabs) {
      tabs.onclick = function (e) {
        var b = e.target.closest('[data-bltab]');
        if (!b) return;
        ui.tab = b.dataset.bltab;
        ui.limit = 8;
        render();
      };
    }
    var sc = $('blSrcChips');
    if (sc) sc.onclick = function (e) { var b = e.target.closest('[data-blsrc]'); if (!b) return; ui.source = b.dataset.blsrc; ui.limit = 8; render(); };
    var cc = $('blCatChips');
    if (cc) cc.onclick = function (e) { var b = e.target.closest('[data-blcat]'); if (!b) return; ui.category = b.dataset.blcat; ui.limit = 8; render(); };
    var mb = $('blMoreBtn');
    if (mb) mb.onclick = function () { ui.limit += 16; render(); };

    box.onclick = function (e) {
      var os = e.target.closest('[data-bl-open-share]');
      if (os) {
        var idx = parseInt(os.dataset.blOpenShare, 10) || 0;
        var rec = ui.pendingShares[idx];
        if (!rec) return;
        var recon = ui.pendingRecon[rec.id] || null;
        if (recon && recon.action === 'suggest_verified_drive') { openRepairPendingSharesModal(); return; }
        openShareReviewDialog(rec);
        return;
      }
      var pr = e.target.closest('[data-bl-prayer]');
      if (pr) {
        var card = document.querySelector('details[data-prayer="' + pr.dataset.blPrayer + '"]');
        if (card) { card.classList.remove('hide'); card.open = true; card.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        return;
      }
      var rst = e.target.closest('[data-bl-restore]');
      if (rst) { restoreArchivedItem(rst.dataset.blRestore); return; }
      var fav = e.target.closest('[data-bl-fav]');
      if (fav) { toggleFavorite(fav.dataset.blFav); return; }
      var hear = e.target.closest('[data-bl-hear]');
      if (hear) { logHearingFromItem(hear.dataset.blHear); return; }
      var guid = e.target.closest('[data-bl-guidance]');
      if (guid) { promoteToGuidance(guid.dataset.blGuidance); return; }
      var sank = e.target.closest('[data-bl-sankalpa]');
      if (sank) { setItemAsSankalpa(sank.dataset.blSankalpa); return; }
      var ed = e.target.closest('[data-bl-edit]');
      if (ed) { openEditDialog(ed.dataset.blEdit); return; }
      var str = e.target.closest('[data-bl-stream]');
      if (str) { previewStandaloneDriveItem(str.dataset.blStream); return; }
      var exp = e.target.closest('[data-bl-extract-preview]');
      if (exp) { retrieveAndPreviewArchiveEntry(exp.dataset.blExtractPreview); return; }
      var exd = e.target.closest('[data-bl-extract-drive]');
      if (exd) { extractArchiveEntryToDrive(exd.dataset.blExtractDrive); return; }
      var cm = e.target.closest('[data-bl-confirm-match]');
      if (cm) { confirmSuggestedMatch(cm.dataset.blConfirmMatch, true); return; }
      var dm = e.target.closest('[data-bl-dismiss-match]');
      if (dm) { confirmSuggestedMatch(dm.dataset.blDismissMatch, false); return; }
    };
  }

  /* ---------- Actions: Add / Import Menu ---------- */
  function openAddImportMenu() {
    var d = $('dlg'), f = $('dlgForm');
    var BL = getBL();
    var savedFolder = getSavedArchiveFolder();
    var improvableCount = (BL && BL.findImprovableLibraryItems)
      ? BL.findImprovableLibraryItems(allLibraryItems(), { selfNames: getSelfNames() }).length
      : 0;
    f.innerHTML =
      '<b>📚 Add to Private Bhakti Library</b>' +
      '<p class="small" style="margin:4px 0 10px">Large media stays in Google Drive. Per-file authorization (<code>drive.file</code>) never accesses or modifies your other Drive files.</p>' +
      '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<button type="button" class="btn p" id="amPickDrive">📂 Pick files from Google Drive</button>' +
        '<button type="button" class="btn" id="amDriveZip">🗜️ Index a Drive WhatsApp ZIP (no full download)</button>' +
        '<button type="button" class="btn" id="amLocalImport">📄 Import local WhatsApp .txt or .zip</button>' +
        '<button type="button" class="btn" id="amManual">✍️ Add manual note, quote, or link</button>' +
        '<button type="button" class="btn" id="amImproveTitles">✨ Improve library titles' + (improvableCount ? (' (' + improvableCount + ' generic)') : '') + '</button>' +
      '</div>' +
      '<div class="soft-card" style="margin-top:10px;padding:8px 10px">' +
        '<div class="row" style="margin:0;gap:6px">' +
          '<div class="small" style="flex:1;min-width:0;overflow-wrap:anywhere">📁 Default archive folder: <b>' + esc(savedFolder ? savedFolder.name : 'Not set yet') + '</b></div>' +
          '<button type="button" class="btn xs" id="amSetFolder">' + (savedFolder ? 'Change' : 'Choose') + '</button>' +
        '</div>' +
      '</div>' +
      '<input type="file" id="amLocalFile" accept=".txt,.zip,text/plain,application/zip,application/x-zip-compressed" class="hide">' +
      '<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn s" value="cancel" formnovalidate>Close</button></div>';
    d.onclose = null;
    d.returnValue = '';
    d.showModal();

    f.querySelector('#amPickDrive').onclick = function () { d.close(); handlePickDriveFiles(); };
    f.querySelector('#amDriveZip').onclick = function () { d.close(); handleIndexDriveZip(); };
    f.querySelector('#amManual').onclick = function () { d.close(); openManualAddDialog(); };
    f.querySelector('#amImproveTitles').onclick = function () { d.close(); openImproveTitlesTool(); };
    f.querySelector('#amSetFolder').onclick = async function () {
      d.close();
      try {
        var picked = await chooseArchiveFolder('Select your default private Bhakti Archive folder');
        if (picked) A.toast('Default archive folder saved: ' + picked.name + ' ✓');
        else A.toast('Folder selection canceled');
      } catch (err) {
        if (isDriveAuthError(err)) showDriveAuthRecovery(err, function () { openAddImportMenu(); });
        else A.toast((err && err.message) || 'Could not select folder');
      }
    };
    var lf = f.querySelector('#amLocalFile');
    f.querySelector('#amLocalImport').onclick = function () { lf.click(); };
    lf.onchange = function () {
      var file = lf.files && lf.files[0];
      if (!file) return;
      d.close();
      handleLocalWhatsAppFile(file);
    };
  }

  /* ---------- Stage 2: Pick Private Drive Files & Safe Filename Matching ---------- */
  async function handlePickDriveFiles() {
    var DC = getDC(), BL = getBL();
    if (!DC) { A.toast('Google Drive client unavailable'); return; }
    try {
      A.toast('Opening Google Drive Picker (per-file access)…');
      var picked = await DC.pickFiles({ multiSelect: true, title: 'Select devotional files from Bhakti Archive or WhatsApp Media Archive' });
      if (!picked || !picked.length) return;

      var existing = allLibraryItems();
      var toSave = [];
      var verifiedLinks = 0, suggestedLinks = 0, addedNew = 0;

      picked.forEach(function (df) {
        var match = BL.matchDriveFileToLibrary(df, existing);
        if (match.kind === 'verified' && match.item && !match.item.legacyId) {
          var m = BL.parseItemMeta(match.item);
          m.drive = df;
          delete m.suggestedDriveMatch;
          var updated = Object.assign({}, match.item, {
            storageStatus: 'archived_verified',
            status: 'saved',
            metaJson: JSON.stringify(m)
          });
          toSave.push(updated);
          verifiedLinks++;
          return;
        }
        if (match.kind === 'suggested' && match.item && !match.item.legacyId) {
          var m2 = BL.parseItemMeta(match.item);
          m2.suggestedDriveMatch = Object.assign({}, df, { matchReason: match.reason });
          var sugUpd = Object.assign({}, match.item, {
            metaJson: JSON.stringify(m2)
          });
          toSave.push(sugUpd);
          suggestedLinks++;
          return;
        }
        // New standalone Drive resource
        var cat = BL.categorizeItem({ filename: df.name, mimeType: df.mimeType, title: df.name });
        var refs = BL.extractScriptureRefs(df.name);
        toSave.push({
          fingerprint: BL.fingerprintResource({ driveFileId: df.fileId }),
          entityType: 'resource',
          title: BL.sanitizeText(df.name, 220),
          category: cat,
          sourceType: 'drive',
          sourceLabel: 'Google Drive',
          sender: '',
          originDate: df.modifiedTime ? df.modifiedTime.slice(0, 10) : A.todayKey(),
          originTimestamp: df.modifiedTime ? Date.parse(df.modifiedTime) || 0 : Date.now(),
          excerpt: '',
          url: '',
          scriptureRefs: refs,
          tags: [cat, 'drive'],
          storageStatus: 'archived_verified',
          status: 'saved',
          favorite: false,
          notes: '',
          metaJson: JSON.stringify({ drive: df, mimeType: df.mimeType, sizeBytes: df.sizeBytes })
        });
        addedNew++;
      });

      await A.saveLibraryBatch(toSave);
      var msgParts = [];
      if (addedNew) msgParts.push(addedNew + ' added');
      if (verifiedLinks) msgParts.push(verifiedLinks + ' matched & verified');
      if (suggestedLinks) msgParts.push(suggestedLinks + ' suggested match in Review');
      A.toast('Drive updated: ' + (msgParts.join(' · ') || 'saved') + ' 🙏');
      if (suggestedLinks && !addedNew && !verifiedLinks) ui.tab = 'review';
      render();
    } catch (err) {
      if (isDriveAuthError(err)) showDriveAuthRecovery(err, handlePickDriveFiles);
      else A.toast(err && err.message ? err.message : 'Google Drive selection canceled');
    }
  }

  /* ---------- Stage 3: Index Drive ZIP Archive via HTTP Range Requests ---------- */
  async function handleIndexDriveZip() {
    var DC = getDC(), ZR = getZR();
    if (!DC || !ZR) { A.toast('Archive reader unavailable'); return; }
    try {
      A.toast('Choose your study ZIP archive in Google Drive…');
      var picked = await DC.pickFiles({ multiSelect: false, zipOnly: true, title: 'Select a WhatsApp study ZIP archive (indexed without full download)' });
      if (!picked || !picked.length) return;
      var zf = picked[0];

      // Disaster-recovery backup guardrail (> 1 GB)
      if (zf.sizeBytes > 1024 * 1024 * 1024) {
        var proceed = await inAppConfirm({
          title: '⚠️ Disaster-Recovery Archive Guardrail',
          bodyHtml: '<b>' + esc(zf.name) + '</b> is ' + (zf.sizeBytes / 1073741824).toFixed(2) + ' GB.<br><br>Full WhatsApp media backups should remain disaster recovery rather than bulk-imported into the Bhakti Library. Only continue if you specifically want to inspect its directory index via Range requests without downloading media.',
          okLabel: 'Inspect index only',
          cancelLabel: 'Cancel'
        });
        if (!proceed) return;
      }

      A.toast('Reading archive index via HTTP Range (no full download)…');
      var reader = ZR.fromDriveRange({
        fileId: zf.fileId,
        name: zf.name,
        size: zf.sizeBytes,
        getToken: async function () {
          var t = root.SadhanaCloud && root.SadhanaCloud.getDriveToken ? root.SadhanaCloud.getDriveToken() : '';
          if (t) return t;
          var auth = await root.SadhanaCloud.requestDriveAccess();
          return auth ? auth.token : '';
        }
      });
      var index = await ZR.readIndex(reader);
      var chatText = '';
      if (index.chatEntry) {
        chatText = await ZR.extractTextEntry(reader, index.chatEntry);
      }
      openCuratedImportPreview({
        archiveIndex: index,
        archiveFileId: zf.fileId,
        archiveFileName: zf.name,
        chatText: chatText,
        defaultSource: inferSourceFromFilename(zf.name)
      });
    } catch (err) {
      if (err && err.code === 'ERR_RANGE_NOT_SUPPORTED') {
        A.dialog(
          '<b>Desktop Import Recommended</b>' +
          '<p class="small" style="margin-top:6px">' + esc(err.message) + '</p>' +
          '<p class="small">To protect your Pixel 9 memory, Sadhana Japa aborted immediately. You can select the ZIP from your computer in Study › Bhakti Library › Import local .txt or .zip, where it reads the index locally with zero RAM spike.</p>',
          function () {}
        );
        return;
      }
      if (isDriveAuthError(err)) showDriveAuthRecovery(err, handleIndexDriveZip);
      else A.toast(err && err.message ? err.message : 'Could not inspect Drive archive');
    }
  }

  /* ---------- Stage 3: Bounded-Memory Local .txt or .zip Import ---------- */
  async function handleLocalWhatsAppFile(file, opts) {
    var o = opts || {};
    var ZR = getZR();
    var fname = o.fileName || (file && file.name) || 'WhatsApp export';
    var isZip = /\.zip$/i.test(fname) || /zip/i.test((file && file.type) || '');
    try {
      if (isZip) {
        if (file.size > 1024 * 1024 * 1024) {
          var ok = await inAppConfirm({
            title: '⚠️ Large Disaster-Recovery Archive (' + (file.size / 1073741824).toFixed(2) + ' GB)',
            bodyHtml: 'Sadhana Japa will read ONLY the ZIP directory index and chat transcript without extracting media to your phone. Continue?',
            okLabel: 'Inspect index only',
            cancelLabel: 'Cancel'
          });
          if (!ok) return;
        }
        A.toast('Reading ZIP index (zero media extraction)…');
        var reader = ZR.fromFile(file);
        var index = await ZR.readIndex(reader);
        var chatText = index.chatEntry ? await ZR.extractTextEntry(reader, index.chatEntry) : '';
        openCuratedImportPreview({
          archiveIndex: index,
          archiveFileId: '',
          archiveFileName: fname,
          chatText: chatText,
          defaultSource: inferSourceFromFilename(fname),
          onImported: o.onImported
        });
      } else {
        if (file.size > 25 * 1024 * 1024) {
          A.toast('Chat text file exceeds 25 MB safe limit.');
          return;
        }
        var txt = await file.text();
        openCuratedImportPreview({
          archiveIndex: null,
          archiveFileId: '',
          archiveFileName: fname,
          chatText: txt,
          defaultSource: inferSourceFromFilename(fname),
          onImported: o.onImported
        });
      }
    } catch (err) {
      A.toast(err && err.message ? err.message : 'Could not read WhatsApp archive');
    }
  }

  function inferSourceFromFilename(name) {
    var low = String(name || '').toLowerCase();
    if (low.indexOf('anjana') >= 0) return 'whatsapp_anjana';
    if (low.indexOf('raj') >= 0) return 'whatsapp_raj';
    return 'whatsapp_gita_group';
  }

  /* ---------- Curated Import Preview Modal (Independent Filters, Confidence Tiers & Stable Selection) ---------- */
  function openCuratedImportPreview(cfg) {
    var BL = getBL();
    var existingFps = {};
    allLibraryItems().forEach(function (it) { if (it && it.fingerprint) existingFps[it.fingerprint] = true; });

    var Cloud = root.SadhanaCloud || null;
    var selfNames = ['justin', 'you', 'me'];
    if (Cloud && Cloud.currentUser && Cloud.currentUser.displayName) {
      var dn = String(Cloud.currentUser.displayName).trim();
      if (dn) {
        selfNames.push(dn);
        var first = dn.split(/\s+/)[0];
        if (first && first.length >= 3) selfNames.push(first);
      }
    }

    var curSource = cfg.defaultSource || 'whatsapp_gita_group';
    var hideNoise = true;
    // Independent visibility toggles — changing these NEVER alters selectedMap or overrides explicit user checkboxes!
    var buckets = {
      attachments: true,
      scripture: true,
      links: true,
      guidance: true,
      review: true,
      self: false
    };
    var parsed = null;
    var selectedMap = {};

    function recompute() {
      parsed = BL.parseWhatsAppChat(cfg.chatText || '', {
        sourceType: curSource,
        sourceLabel: BL.SOURCE_LABELS[curSource],
        archiveFileId: cfg.archiveFileId || '',
        archiveFileName: cfg.archiveFileName || '',
        archiveEntries: cfg.archiveIndex ? cfg.archiveIndex.entries : [],
        selfNames: selfNames
      });
      // Auto-select ONLY high-confidence, non-duplicate resources; leave uncertain/review guidance unselected
      selectedMap = {};
      parsed.items.forEach(function (it) {
        var dup = !!existingFps[it.fingerprint];
        var keep = !dup && !!it.autoSelect && it.confidence === 'high' && it.storageStatus !== 'import_incomplete';
        if (keep) selectedMap[it.fingerprint] = true;
      });
    }
    recompute();

    var d = $('dlg'), f = $('dlgForm');

    function renderModal() {
      var counts = { attachments: 0, scripture: 0, links: 0, guidance: 0, review: 0, self: 0, noise: 0 };
      parsed.items.forEach(function (it) {
        var b = BL.importBucketOf(it);
        if (counts[b] != null) counts[b]++;
      });

      var visible = BL.filterImportCandidates(parsed.items, buckets, hideNoise);
      var dupCount = parsed.items.filter(function (it) { return !!existingFps[it.fingerprint]; }).length;
      var selCount = Object.keys(selectedMap).filter(function (k) { return selectedMap[k]; }).length;
      var visSelCount = visible.filter(function (it) { return !!selectedMap[it.fingerprint]; }).length;

      var idxBanner = cfg.archiveIndex
        ? '<div class="soft-card" style="margin:6px 0;padding:8px 10px"><b>🗜️ ' + esc(cfg.archiveFileName) + '</b>' +
            '<div class="small">' + fmtSize(cfg.archiveIndex.size) + ' · ' + cfg.archiveIndex.totalEntries + ' entries (' + cfg.archiveIndex.mediaCount + ' media)' +
            (cfg.archiveIndex.isZip64 ? ' · ZIP64' : '') + ' · Zero media extracted to phone ✓</div>' +
          '</div>'
        : '<div class="small" style="margin-bottom:6px">File: <b>' + esc(cfg.archiveFileName || 'WhatsApp chat') + '</b></div>';

      var chipDefs = [
        ['attachments', '📎 Attachments (' + counts.attachments + ')'],
        ['scripture', '📖 Scripture (' + counts.scripture + ')'],
        ['links', '🔗 Links (' + counts.links + ')'],
        ['guidance', '🙏 Guidance (' + counts.guidance + ')'],
        ['review', '🔎 Review guidance (' + counts.review + ')'],
        ['self', '📝 My notes (' + counts.self + ')']
      ];

      f.innerHTML =
        '<b>📥 Curated WhatsApp Import Preview</b>' +
        idxBanner +
        '<label class="f"><span>Source attribution</span><select id="ciSource">' +
          [['whatsapp_gita_group', 'Bhagavad Gita Study Group'], ['whatsapp_anjana', 'Anjana (WhatsApp)'], ['whatsapp_raj', 'Raj (WhatsApp)']].map(function (o) {
            return '<option value="' + o[0] + '"' + (curSource === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') +
        '</select></label>' +
        '<div class="small">' +
          '<b>' + selCount + ' selected</b> to import · Showing ' + visible.length + ' (' + visSelCount + ' selected)' +
          (dupCount ? ' · ' + dupCount + ' already saved' : '') +
          (parsed.stats.skippedSystem ? ' · ' + parsed.stats.skippedSystem + ' system notices skipped' : '') +
        '</div>' +
        '<div class="small" style="margin-top:3px;color:var(--muted)">High-confidence resources are pre-selected; uncertain guidance stays unchecked for optional review. Toggling filters never changes your selections.</div>' +
        '<div class="qchips" style="margin:6px 0">' +
          chipDefs.map(function (m) {
            return '<button type="button" class="chip' + (buckets[m[0]] ? ' on' : '') + '" data-cib="' + m[0] + '" aria-pressed="' + (buckets[m[0]] ? 'true' : 'false') + '">' + m[1] + '</button>';
          }).join('') +
        '</div>' +
        '<label class="chk" style="min-height:32px;font-size:13px"><input type="checkbox" id="ciHideNoise"' + (hideNoise ? ' checked' : '') + '> Hide greetings, logistics &amp; chatter (' + counts.noise + ')</label>' +
        '<div class="row" style="margin:4px 0 6px;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
          '<button type="button" class="btn xs" id="ciSelVis">Select visible</button>' +
          '<button type="button" class="btn xs" id="ciDeselVis">Deselect visible</button>' +
          '<button type="button" class="btn xs" id="ciClrAll">Clear all</button>' +
        '</div>' +
        '<div style="max-height:245px;overflow:auto;border:1px solid var(--line);border-radius:12px;padding:6px 8px">' +
        (visible.slice(0, 80).map(function (it) {
          var dup = !!existingFps[it.fingerprint];
          var cm = BL.CATEGORY_META[it.category] || { icon: '📝' };
          var meta = it.meta || {};
          var badge = dup
            ? '<span class="mtag">Already saved</span>'
            : it.confidence === 'high'
              ? '<span class="state-tag completed" style="font-size:11px">High confidence</span>'
              : it.importKind === 'guidance_review'
                ? '<span class="mtag">Review · optional</span>'
                : (it.importKind === 'self_question' || it.importKind === 'self_reflection')
                  ? '<span class="mtag">' + (it.importKind === 'self_question' ? 'Your question' : 'Your reflection') + '</span>'
                  : '<span class="mtag">' + esc(it.matchReason || 'Optional') + '</span>';
          var origFileLine = (it.entityType === 'attachment' && meta.attachmentName && it.title !== meta.attachmentName)
            ? '<div class="small" style="opacity:.8">File: ' + esc(meta.attachmentName) + '</div>'
            : '';
          var ctxLine = (meta.context && meta.context.beforeExcerpt)
            ? '<div class="small" style="margin-top:2px;padding-left:6px;border-left:2px solid var(--line);font-style:italic">Re: ' + esc(meta.context.beforeSender || 'earlier') + ': “' + esc(meta.context.beforeExcerpt.slice(0, 90)) + (meta.context.beforeExcerpt.length > 90 ? '…' : '') + '”</div>'
            : '';
          return '<label class="chk" style="min-height:34px;font-size:13px;align-items:flex-start;padding:5px 0;border-bottom:1px solid var(--line-soft)">' +
            '<input type="checkbox" data-cifp="' + esc(it.fingerprint) + '"' + (selectedMap[it.fingerprint] ? ' checked' : '') + (dup ? ' disabled' : '') + '>' +
            '<span style="flex:1;min-width:0"><b>' + cm.icon + ' ' + esc(it.title.slice(0, 84)) + '</b> ' + badge +
              '<div class="small">' + esc((it.sender || it.entityType) + (it.originDate ? ' · ' + it.originDate : '') + (it.matchReason ? ' · ' + it.matchReason : '')) + '</div>' +
              origFileLine +
              ctxLine +
            '</span>' +
          '</label>';
        }).join('') || '<div class="small">No items match the currently enabled filters.</div>') +
        (visible.length > 80 ? '<div class="small" style="padding:6px 0">Showing first 80 of ' + visible.length + ' matching items (all ' + selCount + ' selected items will import).</div>' : '') +
        '</div>' +
        '<div class="row" style="margin-top:12px"><button class="btn" value="cancel" formnovalidate>Cancel</button><button type="button" class="btn p" id="ciCommitBtn"' + (selCount === 0 ? ' disabled' : '') + '>Import ' + selCount + ' selected</button></div>';

      f.querySelector('#ciSource').onchange = function () { curSource = this.value; recompute(); renderModal(); };
      f.querySelector('#ciHideNoise').onchange = function () { hideNoise = this.checked; renderModal(); };
      f.querySelectorAll('[data-cib]').forEach(function (b) {
        b.onclick = function () {
          var key = b.dataset.cib;
          buckets[key] = !buckets[key];
          // Strictly visibility only — never alters selectedMap!
          renderModal();
        };
      });
      f.querySelector('#ciSelVis').onclick = function () {
        visible.forEach(function (it) { if (!existingFps[it.fingerprint]) selectedMap[it.fingerprint] = true; });
        renderModal();
      };
      f.querySelector('#ciDeselVis').onclick = function () {
        visible.forEach(function (it) { delete selectedMap[it.fingerprint]; });
        renderModal();
      };
      f.querySelector('#ciClrAll').onclick = function () { selectedMap = {}; renderModal(); };
      f.querySelectorAll('[data-cifp]').forEach(function (chk) {
        chk.onchange = function () {
          if (chk.checked) selectedMap[chk.dataset.cifp] = true;
          else delete selectedMap[chk.dataset.cifp];
          renderModal();
        };
      });
      f.querySelector('#ciCommitBtn').onclick = async function () {
        var chosen = parsed.items.filter(function (it) { return !!selectedMap[it.fingerprint]; }).map(function (it) {
          return Object.assign({}, it, { metaJson: JSON.stringify(it.meta || {}) });
        });
        if (!chosen.length) return;
        f.querySelector('#ciCommitBtn').disabled = true;
        f.querySelector('#ciCommitBtn').textContent = 'Importing…';
        try {
          await A.saveLibraryBatch(chosen);
          d.close();
          if (cfg.onImported) cfg.onImported();
          A.toast('Imported ' + chosen.length + ' curated item' + (chosen.length === 1 ? '' : 's') + ' into Bhakti Library 🙏');
          render();
        } catch (err) {
          f.querySelector('#ciCommitBtn').disabled = false;
          f.querySelector('#ciCommitBtn').textContent = 'Retry import';
          A.toast(err && err.message ? err.message : 'Import failed');
        }
      };
    }

    d.onclose = null;
    d.returnValue = '';
    d.showModal();
    renderModal();
  }

  /* ---------- On-Demand Remote Archive Entry Preview & Standalone Extraction ---------- */
  async function retrieveAndPreviewArchiveEntry(itemId) {
    var DC = getDC(), BL = getBL();
    var it = findItem(itemId);
    if (!it || !DC) return;
    var meta = BL.parseItemMeta(it);
    if (!meta.archive || !meta.archive.fileId) {
      A.toast('This entry was indexed from a local ZIP. Index the ZIP from Google Drive to retrieve entries on demand.');
      return;
    }
    try {
      A.toast('Retrieving only this entry via HTTP Range…');
      var res = await DC.extractEntryFromDriveArchive(meta.archive.fileId, meta.archive);
      openEphemeralBlobPreview(it.title, res.blob, res.mimeType);
    } catch (err) {
      A.toast(err && err.message ? err.message : 'Could not retrieve archive entry');
    }
  }

  async function extractArchiveEntryToDrive(itemId) {
    var DC = getDC(), BL = getBL();
    var it = findItem(itemId);
    if (!it || !DC) return;
    var meta = BL.parseItemMeta(it);
    if (!meta.archive || !meta.archive.fileId) {
      A.toast('Index the archive from Google Drive first to extract entries into Drive.');
      return;
    }
    try {
      var folder = await ensureArchiveFolder();
      if (!folder || !folder.folderId) {
        A.toast('Folder selection canceled — nothing was uploaded to Drive root.');
        return;
      }
      A.toast('Extracting single entry via Range request…');
      var res = await DC.extractEntryFromDriveArchive(meta.archive.fileId, meta.archive);
      var uploaded = await runResumableUploadWithProgress({
        blob: res.blob,
        name: BL.basenameOf(meta.archive.entryPath || it.title),
        mimeType: res.mimeType,
        parentFolderId: folder.folderId,
        folderName: folder.name
      });
      if (!uploaded || !uploaded.verified) return;
      meta.drive = uploaded;
      var updated = Object.assign({}, it, {
        storageStatus: 'archived_verified',
        status: 'saved',
        metaJson: JSON.stringify(meta)
      });
      await A.saveLibraryItem(updated);
      A.toast('Saved & verified in ' + folder.name + ' ✓ Original archive untouched 🙏');
      render();
    } catch (err) {
      if (isDriveAuthError(err)) showDriveAuthRecovery(err, function () { extractArchiveEntryToDrive(itemId); });
      else A.toast(err && err.message ? err.message : 'Extraction canceled');
    }
  }

  async function previewStandaloneDriveItem(itemId) {
    var DC = getDC(), BL = getBL();
    var it = findItem(itemId);
    if (!it || !DC) return;
    var meta = BL.parseItemMeta(it);
    if (!meta.drive || !meta.drive.fileId) return;
    try {
      A.toast('Loading private preview from Drive…');
      var res = await DC.fetchStandaloneBlob(meta.drive.fileId);
      openEphemeralBlobPreview(it.title, res.blob, res.meta.mimeType || meta.mimeType);
    } catch (err) {
      if (isDriveAuthError(err)) showDriveAuthRecovery(err, function () { previewStandaloneDriveItem(itemId); });
      else A.toast(err && err.message ? err.message : 'Could not preview file');
    }
  }

  function openEphemeralBlobPreview(title, blob, mimeType) {
    revokePreviewUrl();
    ui.activePreviewUrl = URL.createObjectURL(blob);
    var d = $('dlg'), f = $('dlgForm');
    if (d.open) { try { d.close(); } catch (e) {} }
    var m = String(mimeType || blob.type || '').toLowerCase();
    var body = '';
    if (m.indexOf('audio/') === 0) {
      body = '<audio controls autoplay playsinline src="' + ui.activePreviewUrl + '" style="width:100%;margin-top:8px"></audio>';
    } else if (m.indexOf('image/') === 0) {
      body = '<img src="' + ui.activePreviewUrl + '" alt="' + esc(title) + '" style="max-width:100%;max-height:58vh;border-radius:12px;margin-top:8px;display:block">';
    } else if (m.indexOf('video/') === 0) {
      body = '<video controls playsinline src="' + ui.activePreviewUrl + '" style="max-width:100%;max-height:52vh;border-radius:12px;margin-top:8px"></video>';
    } else {
      body = '<div class="small" style="margin-top:8px">File retrieved safely (' + fmtSize(blob.size) + '). Tap below to view or download temporarily.</div>' +
        '<div class="row" style="justify-content:flex-start"><a class="btn s p" target="_blank" rel="noopener" href="' + ui.activePreviewUrl + '" download="' + esc(title) + '">Open / Save temporarily</a></div>';
    }
    f.innerHTML = '<b style="overflow-wrap:anywhere">' + esc(title) + '</b><div class="small">Temporary in-memory preview · cleared when closed (0 KB stored on phone).</div>' +
      body + '<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn s p" value="cancel" formnovalidate>Close</button></div>';
    d.onclose = function () { revokePreviewUrl(); };
    d.returnValue = '';
    d.showModal();
  }

  function showProgressModal(title, initialStatus) {
    var d = $('dlg'), f = $('dlgForm');
    if (d.open) { try { d.close(); } catch (e) {} }
    f.innerHTML =
      '<b>' + esc(title || '☁️ Saving to Private Bhakti Library') + '</b>' +
      '<div class="small" id="upStatus" style="margin-top:6px;color:var(--text);overflow-wrap:anywhere">' + esc(initialStatus || 'Preparing…') + '</div>' +
      '<div style="background:var(--track);height:10px;border-radius:999px;overflow:hidden;margin:10px 0"><div id="upBar" style="height:100%;width:8%;background:var(--saf);transition:width .2s"></div></div>' +
      '<div class="small" id="upBytes">Working…</div>';
    d.onclose = null;
    d.returnValue = '';
    d.showModal();
    return {
      update: function (statusText, pct, subText) {
        var b = f.querySelector('#upBar'), s = f.querySelector('#upStatus'), bt = f.querySelector('#upBytes');
        if (s && statusText != null) s.textContent = statusText;
        if (b && pct != null) b.style.width = Math.max(4, Math.min(100, pct)) + '%';
        if (bt && subText != null) bt.textContent = subText;
      },
      close: function () {
        if (d.open) { try { d.close(); } catch (e) {} }
      }
    };
  }

  function runResumableUploadWithProgress(opts) {
    var DC = getDC();
    var prog = opts.progressModal || showProgressModal('☁️ Uploading to Private Google Drive', 'Checking Drive account & quota…');
    return DC.uploadFileResumable(Object.assign({}, opts, {
      onProgress: function (p) {
        prog.update(
          p.pct >= 100 ? 'Verifying uploaded file in Google Drive…' : ('Uploading ' + opts.name + (opts.folderName ? (' to ' + opts.folderName) : '') + '…'),
          Math.min(88, Math.max(10, Math.round(p.pct * 0.85))),
          p.pct + '% (' + fmtSize(p.uploadedBytes) + ' / ' + fmtSize(p.totalBytes) + ')'
        );
      }
    })).then(function (verifiedMeta) {
      if (!opts.progressModal) prog.close();
      return verifiedMeta;
    }).catch(function (err) {
      if (!opts.progressModal) prog.close();
      throw err;
    });
  }

  /* ---------- Stage 4: Crash-Safe, Idempotent Android Share Target Review Dialog ---------- */
  function openShareReviewDialog(rec) {
    var BL = getBL(), DC = getDC(), RN = getRN();
    if (!rec || !BL) return;
    var firstFile = (rec.files && rec.files[0]) || null;

    // Shared WhatsApp .txt or .zip -> route straight to Curated Importer & clear inbox ONLY after import commits!
    if (firstFile && /\.(txt|zip)$/i.test(firstFile.name || '')) {
      handleLocalWhatsAppFile(firstFile.blob, {
        fileName: firstFile.name,
        onImported: async function () {
          await deletePendingShare(rec.id);
          await reconcilePendingShares(allLibraryItems());
          render();
        }
      });
      return;
    }

    var selfNames = getSelfNames();

    // Clean WhatsApp boilerplate & bare/schemed wa.me contact links while preserving genuine captions & URLs
    var cleaned = BL.cleanSharedWhatsAppContent({
      title: rec.title || '',
      text: rec.text || '',
      url: rec.url || '',
      fileName: firstFile ? firstFile.name : '',
      mimeType: firstFile ? firstFile.type : '',
      selfNames: selfNames
    });

    // Restore any previously entered draft values (survives OAuth retries, folder cancels, and restarts!)
    // Also clean any stale pre-v21 draft that still held bare wa.me/ or "Photo from Justin Timmons"
    var prevDraft = rec.draft ? Object.assign({}, rec.draft) : null;
    if (prevDraft) {
      if (prevDraft.excerpt && BL.stripWhatsAppShareNoise) {
        prevDraft.excerpt = BL.stripWhatsAppShareNoise(prevDraft.excerpt, selfNames);
      }
      if (!prevDraft.titleManuallyEdited && prevDraft.title && BL.isGenericTitle && BL.isGenericTitle(prevDraft.title, firstFile ? firstFile.name : '')) {
        prevDraft.title = cleaned.title;
      }
    }

    var draft = Object.assign({
      title: cleaned.title,
      category: cleaned.category,
      sourceType: 'share_target',
      excerpt: cleaned.excerpt,
      url: cleaned.url,
      scriptureRefs: cleaned.scriptureRefs || [],
      keywords: cleaned.keywords || [],
      ocrExcerpt: '',
      ocrCleanText: '',
      ocrRawText: '',
      ocrConfidence: 0,
      isPurportQuote: false,
      namingSource: cleaned.titleSource || '',
      titleManuallyEdited: false
    }, prevDraft || {});

    var titleTouched = !!draft.titleManuallyEdited;
    var alreadyVerifiedDrive = !!(rec.verifiedDriveMeta && rec.verifiedDriveMeta.fileId && rec.verifiedDriveMeta.verified);
    var savedFolder = getSavedArchiveFolder();
    var isImageFile = !!(firstFile && firstFile.blob && (/^image\//i.test(firstFile.type || '') || /\.(?:jpe?g|png|webp|gif|bmp)$/i.test(firstFile.name || '')));
    var isPdfFile = !!(firstFile && firstFile.blob && (/pdf/i.test(firstFile.type || '') || /\.pdf$/i.test(firstFile.name || '')));
    var isAudioVideoFile = !!(firstFile && firstFile.blob && (/^(?:audio|video)\//i.test(firstFile.type || '') || /\.(?:mp3|m4a|opus|ogg|mp4|mov|aac)$/i.test(firstFile.name || '')));

    revokeShareThumbUrl();
    if (isImageFile && typeof URL !== 'undefined' && URL.createObjectURL) {
      try { ui.activeShareThumbUrl = URL.createObjectURL(firstFile.blob); } catch (e) {}
    }

    var d = $('dlg'), f = $('dlgForm');
    if (d.open) { try { d.close(); } catch (e) {} }

    var sourceChips = [
      ['whatsapp_anjana', 'Anjana'],
      ['whatsapp_raj', 'Raj'],
      ['whatsapp_gita_group', 'Gita Study'],
      ['share_target', 'WhatsApp'],
      ['manual', 'Personal']
    ];

    var thumbHtml = ui.activeShareThumbUrl
      ? '<div style="margin:0 0 8px;text-align:center"><img id="shThumbImg" src="' + ui.activeShareThumbUrl + '" alt="Shared image preview" style="max-width:100%;max-height:190px;object-fit:contain;border-radius:10px;border:1px solid var(--line);display:inline-block"></div>'
      : '';

    var fileBannerHtml = '';
    if (alreadyVerifiedDrive) {
      fileBannerHtml =
        '<div class="soft-card" style="margin:8px 0;padding:8px 10px;border-color:var(--ok)">' +
          thumbHtml +
          '<b style="overflow-wrap:anywhere">✓ Already verified in Google Drive</b>' +
          '<div class="small" style="overflow-wrap:anywhere">' + esc(rec.verifiedDriveMeta.name || (firstFile && firstFile.name) || 'Drive file') +
          (rec.verifiedDriveMeta.sizeBytes ? (' · ' + fmtSize(rec.verifiedDriveMeta.sizeBytes)) : '') +
          ' · No re-upload needed. Tap Finish saving below.</div>' +
        '</div>';
    } else if (firstFile) {
      fileBannerHtml =
        '<div class="soft-card" style="margin:8px 0;padding:8px 10px">' +
          thumbHtml +
          '<b style="overflow-wrap:anywhere">📎 ' + esc(firstFile.name) + '</b>' +
          '<div class="small">' + fmtSize(firstFile.size) + ' · Staged safely until verified in Drive &amp; saved</div>' +
          '<div class="row" style="margin:6px 0 0;gap:6px;align-items:center">' +
            '<div class="small" style="flex:1;min-width:0;overflow-wrap:anywhere" id="shFolderLbl">📁 Destination: <b>' + esc(savedFolder ? savedFolder.name : 'Choose folder on save') + '</b></div>' +
            '<button type="button" class="btn xs" id="shChgFolder">' + (savedFolder ? 'Change' : 'Choose') + '</button>' +
          '</div>' +
        '</div>';
    }

    var errBannerHtml = rec.lastError
      ? '<div class="banner" style="margin:8px 0;padding:8px 10px"><div class="small" style="color:var(--text);overflow-wrap:anywhere"><b>Previous attempt paused:</b> ' + esc(rec.lastError) + '</div></div>'
      : '';

    var canLocalScan = !!(RN && (isImageFile || isPdfFile || isAudioVideoFile));
    var autoStatusHtml = (canLocalScan || draft.url)
      ? '<div id="shAutoBox" class="row" style="margin:4px 0 6px;gap:6px;align-items:center;justify-content:space-between;flex-wrap:wrap">' +
          '<div class="small" id="shAutoStatus" style="flex:1;min-width:0;overflow-wrap:anywhere">' +
            ((draft.ocrCleanText || draft.ocrExcerpt) ? '✨ Text recognized on device (kept separate from caption) · edit title anytime' : (canLocalScan ? 'On-device title detection ready (private, 0 uploads)' : '')) +
          '</div>' +
          (canLocalScan ? '<button type="button" class="btn xs" id="shScanBtn">🔍 Scan on device</button>' : '') +
        '</div>'
      : '';

    f.innerHTML =
      '<b>📥 Save Shared Resource</b>' +
      '<div class="small" style="margin-top:4px">' +
        (cleaned.strippedBoilerplate ? 'Cleaned WhatsApp boilerplate automatically. ' : '') +
        'Review or edit if needed, then tap Save.' +
      '</div>' +
      errBannerHtml +
      '<div id="shDupBox"></div>' +
      fileBannerHtml +
      '<label class="f"><span>Title</span><input type="text" id="shTitle" value="' + esc(draft.title) + '"></label>' +
      autoStatusHtml +
      '<div id="shExtractedTags" style="margin:0 0 6px"></div>' +
      '<div id="shOcrPreview" style="margin:0 0 6px"></div>' +
      '<div style="margin:6px 0">' +
        '<div class="small" style="margin-bottom:4px">Source attribution</div>' +
        '<div class="qchips" id="shSrcChips">' +
          sourceChips.map(function (s) {
            return '<button type="button" class="chip' + (draft.sourceType === s[0] ? ' on' : '') + '" data-shsrc="' + s[0] + '">' + esc(s[1]) + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      '<div class="grid2">' +
        '<label class="f"><span>Category</span><select id="shCat">' +
          BL.CATEGORIES.map(function (c) { return '<option value="' + c + '"' + (c === draft.category ? ' selected' : '') + '>' + BL.CATEGORY_META[c].label + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="f"><span>Source (all)</span><select id="shSrc">' +
          sourceChips.concat([['drive', 'Google Drive']]).map(function (s) {
            return '<option value="' + s[0] + '"' + (draft.sourceType === s[0] ? ' selected' : '') + '>' + s[1] + '</option>';
          }).join('') +
        '</select></label>' +
      '</div>' +
      '<label class="f"><span>Caption / notes (kept separate from OCR)</span><textarea id="shText" style="min-height:70px;font-family:var(--sans)">' + esc(draft.excerpt) + '</textarea></label>' +
      (!firstFile ? '<input type="file" id="shAttachIn" class="hide">' : '') +
      '<div class="row" style="margin-top:12px;flex-wrap:wrap;justify-content:flex-start;gap:6px">' +
        (alreadyVerifiedDrive
          ? '<button type="button" class="btn s p" id="shFinishVerified">✓ Finish saving to Library</button>'
          : (firstFile
            ? '<button type="button" class="btn s p" id="shUploadDrive">☁️ Save &amp; Upload to Drive</button>'
            : '<button type="button" class="btn s p" id="shSaveMeta">✓ Save to Library</button>')) +
        (!firstFile ? '<button type="button" class="btn s" id="shAttachBtn">📎 Attach file</button>' : '') +
        (firstFile && !alreadyVerifiedDrive ? '<button type="button" class="btn xs" id="shLinkExisting">🔗 Already in Drive? Link file</button>' : '') +
        (firstFile && !alreadyVerifiedDrive ? '<button type="button" class="btn xs" id="shSaveMeta">Save metadata (upload later)</button>' : '') +
        '<button type="button" class="btn xs" id="shDiscard">Discard</button>' +
      '</div>';

    var dialogActive = true;
    var scanAborted = false;
    d.onclose = function () {
      dialogActive = false;
      scanAborted = true;
      revokeShareThumbUrl();
    };
    d.returnValue = '';
    d.showModal();

    var titleIn = f.querySelector('#shTitle');
    if (titleIn) {
      titleIn.addEventListener('input', function () {
        titleTouched = true;
        draft.titleManuallyEdited = true;
      });
    }

    function renderExtractedBadges() {
      var box = f.querySelector('#shExtractedTags');
      if (box) {
        var parts = [];
        (draft.scriptureRefs || []).slice(0, 4).forEach(function (r) {
          parts.push('<span class="mtag">📖 ' + esc(r) + '</span>');
        });
        (draft.keywords || []).slice(0, 5).forEach(function (k) {
          parts.push('<span class="mtag">' + esc(k) + '</span>');
        });
        box.innerHTML = parts.join('');
      }
      var ocrBox = f.querySelector('#shOcrPreview');
      var ocrShown = draft.ocrCleanText || draft.ocrExcerpt || '';
      if (ocrBox) {
        if (ocrShown) {
          ocrBox.innerHTML = '<details><summary class="small" style="cursor:pointer;color:var(--mute)">🔍 Recognized OCR text (' + Math.round(draft.ocrConfidence || 0) + '% · saved separately for search)</summary>' +
            '<div class="small" style="margin-top:4px;padding:6px 8px;background:var(--bg);border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere">' + esc(ocrShown) + '</div></details>';
        } else {
          ocrBox.innerHTML = '';
        }
      }
    }
    renderExtractedBadges();

    // Cross-source duplicate detection (checks MD5 vs Drive & CRC-32+size vs ZIP archive without blocking UI!)
    if (firstFile && !alreadyVerifiedDrive && BL.reconcilePendingShare) {
      (async function checkCrossSourceDup() {
        await ensureLocalHashes(rec);
        if (!dialogActive) return;
        var recon = BL.reconcilePendingShare(rec, allLibraryItems());
        ui.pendingRecon[rec.id] = recon;
        var dupBox = f.querySelector('#shDupBox');
        if (!dupBox || !recon) return;

        if (recon.action === 'auto_cleanup') {
          await deletePendingShare(rec.id);
          await reconcilePendingShares(allLibraryItems());
          d.close();
          A.toast('Already verified in Drive & Bhakti Library ✓ Cleared duplicate temp copy 🙏');
          return;
        }
        if (recon.action === 'verified_archive_duplicate' && recon.item) {
          var arItem = recon.item;
          dupBox.innerHTML =
            '<div class="soft-card" style="margin:8px 0;padding:8px 10px;border-color:var(--ok)">' +
              '<b>✓ Identical file already in your WhatsApp ZIP archive</b>' +
              '<div class="small" style="margin-top:3px;overflow-wrap:anywhere">Verified by exact content checksum (CRC-32 + size) against: <b>' + esc(arItem.title) + '</b>' +
                (arItem.sourceLabel ? (' · ' + esc(arItem.sourceLabel)) : '') + (arItem.originDate ? (' · ' + esc(arItem.originDate)) : '') +
              '</div>' +
              '<div class="row" style="margin:6px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
                '<button type="button" class="btn xs p" id="shReuseZipBtn">✓ Reuse ZIP entry &amp; clear temp</button>' +
                '<button type="button" class="btn xs" id="shLinkZipDriveBtn">☁️ Upload standalone &amp; link to ZIP entry</button>' +
              '</div>' +
            '</div>';
          var reuseBtn = dupBox.querySelector('#shReuseZipBtn');
          if (reuseBtn) {
            reuseBtn.onclick = async function () {
              await deletePendingShare(rec.id);
              await reconcilePendingShares(allLibraryItems());
              d.close();
              A.toast('Reused existing ZIP archive record & cleared temp copy 🙏');
            };
          }
          var linkZipBtn = dupBox.querySelector('#shLinkZipDriveBtn');
          if (linkZipBtn) {
            linkZipBtn.onclick = function () {
              executeWorkflow('upload', captureDraft(), arItem);
            };
          }
        } else if (recon.action === 'suggest_verified_drive' && recon.item) {
          var drItem = recon.item;
          dupBox.innerHTML =
            '<div class="banner" style="margin:8px 0;padding:8px 10px">' +
              '<b>🔎 Already in Google Drive?</b>' +
              '<div class="small" style="margin-top:2px;overflow-wrap:anywhere">Matches <b>' + esc(drItem.title) + '</b> (' + esc(recon.proof) + '). Verify its MD5 checksum in Drive before uploading a duplicate.</div>' +
              '<div class="row" style="margin:6px 0 0;justify-content:flex-start;gap:6px">' +
                '<button type="button" class="btn xs p" id="shVerifyMd5Btn">🔐 Verify MD5 in Drive &amp; Clear</button>' +
              '</div>' +
            '</div>';
          var vBtn = dupBox.querySelector('#shVerifyMd5Btn');
          if (vBtn) {
            vBtn.onclick = async function () {
              d.close();
              await verifyPendingAgainstDriveItem(rec, drItem);
            };
          }
        } else if (recon.action === 'suggest_archive_match' && recon.item) {
          dupBox.innerHTML =
            '<div class="soft-card" style="margin:8px 0;padding:6px 10px">' +
              '<div class="small" style="overflow-wrap:anywhere">ℹ️ Similar filename found in ZIP archive (<b>' + esc(recon.item.title) + '</b>), but identical content is not verified yet.</div>' +
            '</div>';
        }
      })();
    }

    // Automatic & on-demand privacy-preserving naming (never overwrites manual edits!)
    async function runSmartNaming(forceOcr) {
      if (!RN || !dialogActive) return;
      var stEl = f.querySelector('#shAutoStatus');
      var scanBtn = f.querySelector('#shScanBtn');
      if (scanBtn) { scanBtn.disabled = true; scanBtn.textContent = 'Scanning…'; }
      try {
        var res = await RN.analyzeResource({
          blob: firstFile ? firstFile.blob : null,
          fileName: firstFile ? firstFile.name : '',
          mimeType: firstFile ? firstFile.type : '',
          category: f.querySelector('#shCat') ? f.querySelector('#shCat').value : draft.category,
          caption: f.querySelector('#shText') ? f.querySelector('#shText').value : draft.excerpt,
          url: draft.url || '',
          currentTitle: titleIn ? titleIn.value : draft.title,
          titleManuallyEdited: titleTouched && !forceOcr,
          selfNames: selfNames,
          allowOcr: true,
          forceOcr: !!forceOcr,
          onProgress: function (msg) {
            if (dialogActive && !scanAborted && stEl) stEl.textContent = '🔍 ' + msg;
          }
        });
        if (!dialogActive || scanAborted) return;

        if (res.scriptureRefs && res.scriptureRefs.length) draft.scriptureRefs = res.scriptureRefs;
        if (res.keywords && res.keywords.length) draft.keywords = res.keywords;
        if (res.ocrCleanText || res.ocrExcerpt) {
          draft.ocrCleanText = res.ocrCleanText || res.ocrExcerpt;
          draft.ocrExcerpt = draft.ocrCleanText;
          draft.ocrRawText = res.ocrRawText || draft.ocrCleanText;
          draft.ocrConfidence = res.ocrConfidence || 0;
          draft.isPurportQuote = !!res.isPurportQuote;
        }
        renderExtractedBadges();

        if (res.sufficientEvidence && (!titleTouched || forceOcr) && titleIn && res.title) {
          titleIn.value = res.title;
          draft.title = res.title;
          draft.namingSource = res.source;
          if (stEl) stEl.textContent = '✨ Suggested (' + res.reason + ') · edit anytime';
        } else if (res.ocrOffline) {
          if (stEl) stEl.textContent = 'Offline — OCR needs a one-time download when online. Edit title anytime.';
        } else if (!res.sufficientEvidence) {
          if (stEl) stEl.textContent = 'No readable text/metadata found — keeping honest title (never invented).';
        } else if (stEl) {
          stEl.textContent = '✓ Preserved your title';
        }
      } catch (e) {
        if (dialogActive && stEl) stEl.textContent = 'On-device scan skipped — you can edit the title manually.';
      } finally {
        if (dialogActive && scanBtn) {
          scanBtn.disabled = false;
          scanBtn.textContent = '🔍 Re-scan';
        }
      }
    }

    var scanBtnEl = f.querySelector('#shScanBtn');
    if (scanBtnEl) {
      scanBtnEl.onclick = function () { scanAborted = false; runSmartNaming(true); };
    }

    // Automatically suggest title when generic (image/PDF/audio/video/YouTube URL) without blocking the UI!
    var isYtUrl = !!(draft.url && /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/|youtu\.be\/)/i.test(draft.url));
    if (RN && !titleTouched && !(draft.ocrCleanText || draft.ocrExcerpt) && ((cleaned.titleIsGeneric && (isImageFile || isPdfFile || isAudioVideoFile)) || (isYtUrl && cleaned.titleIsGeneric))) {
      setTimeout(function () { if (dialogActive && !titleTouched) runSmartNaming(false); }, 60);
    }

    // Sync source chips <-> select
    var srcSel = f.querySelector('#shSrc');
    var srcChipBox = f.querySelector('#shSrcChips');
    function syncSourceChips(val) {
      if (srcSel) srcSel.value = val;
      if (srcChipBox) {
        srcChipBox.querySelectorAll('[data-shsrc]').forEach(function (b) {
          b.classList.toggle('on', b.dataset.shsrc === val);
        });
      }
    }
    if (srcChipBox) {
      srcChipBox.onclick = function (e) {
        var b = e.target.closest('[data-shsrc]');
        if (!b) return;
        syncSourceChips(b.dataset.shsrc);
      };
    }
    if (srcSel) srcSel.onchange = function () { syncSourceChips(srcSel.value); };

    // Capture current form edits BEFORE any DOM mutation or async workflow!
    function captureDraft() {
      var tEl = f.querySelector('#shTitle');
      var cEl = f.querySelector('#shCat');
      var sEl = f.querySelector('#shSrc');
      var xEl = f.querySelector('#shText');
      return {
        title: BL.sanitizeText(tEl ? tEl.value : draft.title, 220) || draft.title,
        category: cEl ? cEl.value : draft.category,
        sourceType: sEl ? sEl.value : draft.sourceType,
        excerpt: BL.sanitizeText(xEl ? xEl.value : draft.excerpt, 2500),
        url: draft.url || '',
        scriptureRefs: draft.scriptureRefs || [],
        keywords: draft.keywords || [],
        ocrExcerpt: draft.ocrCleanText || draft.ocrExcerpt || '',
        ocrCleanText: draft.ocrCleanText || draft.ocrExcerpt || '',
        ocrRawText: draft.ocrRawText || '',
        ocrConfidence: draft.ocrConfidence || 0,
        isPurportQuote: !!draft.isPurportQuote,
        namingSource: titleTouched ? 'manual' : (draft.namingSource || ''),
        titleManuallyEdited: !!titleTouched
      };
    }

    var chgFolderBtn = f.querySelector('#shChgFolder');
    if (chgFolderBtn) {
      chgFolderBtn.onclick = async function () {
        rec.draft = captureDraft();
        await putPendingShare(rec);
        d.close();
        try {
          var picked = await chooseArchiveFolder('Select your default private Bhakti Archive folder');
          if (picked) A.toast('Destination folder set: ' + picked.name + ' ✓');
          else A.toast('Folder selection canceled');
          openShareReviewDialog(rec);
        } catch (err) {
          recordDiagError('choose_folder', err);
          if (isDriveAuthError(err)) {
            showDriveAuthRecovery(err, function () { openShareReviewDialog(rec); }, function () { openShareReviewDialog(rec); });
          } else {
            A.toast((err && err.message) || 'Could not change folder');
            openShareReviewDialog(rec);
          }
        }
      };
    }

    var attachBtn = f.querySelector('#shAttachBtn');
    var attachIn = f.querySelector('#shAttachIn');
    if (attachBtn && attachIn) {
      attachBtn.onclick = function () { attachIn.click(); };
      attachIn.onchange = async function () {
        var picked = attachIn.files && attachIn.files[0];
        if (!picked) return;
        rec.draft = captureDraft();
        rec.files = [{ name: picked.name, type: picked.type || 'application/octet-stream', size: picked.size, blob: picked }];
        delete rec.localMd5; delete rec.localCrc32; delete rec.localSha256;
        await putPendingShare(rec);
        d.close();
        openShareReviewDialog(rec);
      };
    }

    async function executeWorkflow(mode, capturedDraft, targetExistingItem) {
      scanAborted = true;
      revokeShareThumbUrl();
      var activeDraft = capturedDraft || captureDraft();
      var prog = showProgressModal(
        mode === 'metadata_only' ? '📚 Saving to Bhakti Library' : '☁️ Archiving to Private Bhakti Library',
        'Preparing…'
      );
      try {
        await ensureLocalHashes(rec);
        var res = await BL.runShareFinalization({
          rec: rec,
          draft: activeDraft,
          mode: mode,
          targetExistingItem: targetExistingItem || null,
          todayKey: A.todayKey(),
          putPending: putPendingShare,
          deletePending: deletePendingShare,
          saveLibraryItem: A.saveLibraryItem,
          resolveFolder: async function () {
            prog.close();
            var folder = await ensureArchiveFolder();
            if (folder && folder.folderId) {
              prog = showProgressModal('☁️ Uploading to ' + folder.name, 'Checking Drive quota…');
            }
            return folder;
          },
          pickExistingDriveFile: async function () {
            prog.close();
            var picked = await DC.pickFiles({ multiSelect: false, title: 'Select the file already uploaded to your Bhakti Archive' });
            if (picked && picked[0]) {
              prog = showProgressModal('📚 Linking Drive File', 'Saving metadata to Bhakti Library…');
              return picked[0];
            }
            return null;
          },
          uploadFile: async function (upOpts) {
            return await runResumableUploadWithProgress(Object.assign({}, upOpts, {
              folderName: (getSavedArchiveFolder() && getSavedArchiveFolder().name) || 'Google Drive',
              progressModal: prog
            }));
          },
          onStage: function (stage, msg) {
            var pctMap = { folder: 12, linking: 25, uploading: 35, saving: 90, cleanup: 96, completed: 100 };
            prog.update(msg, pctMap[stage] || 50, stage === 'saving' ? 'Saving to Firestore…' : stage === 'cleanup' ? 'Clearing local temp copy…' : '');
          }
        });
        prog.close();
        ui.diag.lastErrorStage = '';
        ui.diag.lastErrorMessage = '';
        await reconcilePendingShares(allLibraryItems());
        render();
        if (res.cleanedUp && res.driveMeta) {
          A.toast(targetExistingItem ? 'Uploaded & linked to existing ZIP record ✓ Local temp cleared 🙏' : 'Saved & verified in Drive ✓ Local temp cleared 🙏');
        } else if (res.cleanedUp) {
          A.toast('Saved to Bhakti Library ✓ 🙏');
        } else {
          A.toast('Metadata saved (Upload pending — temp copy kept safely)');
        }
      } catch (err) {
        prog.close();
        recordDiagError('share_' + mode, err);
        ui.pendingShares = await listPendingShares();
        render();
        if (err && (err.code === 'FOLDER_SELECTION_CANCELED' || err.code === 'PICK_CANCELED')) {
          A.toast(err.message);
          openShareReviewDialog(rec);
          return;
        }
        if (isDriveAuthError(err)) {
          showDriveAuthRecovery(
            err,
            function () { executeWorkflow(mode, activeDraft, targetExistingItem); },
            function () { openShareReviewDialog(rec); }
          );
          return;
        }
        var driveDone = !!(rec.verifiedDriveMeta && rec.verifiedDriveMeta.fileId);
        var retryNow = await inAppConfirm({
          title: driveDone ? '✓ Uploaded to Drive — Library save paused' : '⚠️ Upload interrupted',
          bodyHtml: (driveDone
            ? 'Your file is already uploaded and verified in Google Drive (<b>' + esc(rec.verifiedDriveMeta.name || '') + '</b>). Saving its Library record failed:<br><br><i>' + esc(err && err.message || 'Network or permission error') + '</i><br><br>Tap <b>Finish saving</b> to retry without uploading again.'
            : 'The upload did not complete:<br><br><i>' + esc(err && err.message || 'Network error') + '</i><br><br>Your temporary copy and entered details are safely preserved.'),
          okLabel: driveDone ? 'Finish saving' : 'Retry now',
          cancelLabel: 'Back to review'
        });
        if (retryNow) executeWorkflow(mode, activeDraft, targetExistingItem);
        else openShareReviewDialog(rec);
      }
    }

    var finBtn = f.querySelector('#shFinishVerified');
    if (finBtn) finBtn.onclick = function () { executeWorkflow('upload'); };

    var upBtn = f.querySelector('#shUploadDrive');
    if (upBtn && firstFile && DC) upBtn.onclick = function () { executeWorkflow('upload'); };

    var linkBtn = f.querySelector('#shLinkExisting');
    if (linkBtn && firstFile && DC) linkBtn.onclick = function () { executeWorkflow('link_existing'); };

    var saveMetaBtn = f.querySelector('#shSaveMeta');
    if (saveMetaBtn) saveMetaBtn.onclick = function () { executeWorkflow('metadata_only'); };

    f.querySelector('#shDiscard').onclick = async function () {
      scanAborted = true;
      rec.draft = captureDraft();
      await putPendingShare(rec);
      var ok = await inAppConfirm({
        title: 'Discard temporary shared item?',
        bodyHtml: 'This removes only the temporary staged copy inside Sadhana Japa. Your original WhatsApp file is never touched.',
        okLabel: 'Discard share',
        cancelLabel: 'Keep it',
        danger: true
      });
      if (!ok) {
        openShareReviewDialog(rec);
        return;
      }
      await deletePendingShare(rec.id);
      await reconcilePendingShares(allLibraryItems());
      render();
      A.toast('Temporary share discarded');
    };
  }

  /* ---------- Non-Destructive "Improve Library Titles" Tool (Confidence-Gated Preview, Filter Chips & Batch Review) ---------- */
  function openImproveTitlesTool() {
    var BL = getBL(), DC = getDC(), RN = getRN();
    if (!BL) return;
    var selfNames = getSelfNames();
    var candidates = BL.findImprovableLibraryItems(allLibraryItems(), { selfNames: selfNames, includeManual: true });
    var improvableOnly = candidates.filter(function (c) { return !c.isManual; });

    var d = $('dlg'), f = $('dlgForm');
    if (d.open) { try { d.close(); } catch (e) {} }

    if (!improvableOnly.length && !candidates.length) {
      f.innerHTML =
        '<b>✨ Improve Library Titles</b>' +
        '<div class="small" style="margin:8px 0 12px;color:var(--text)">All active library titles look descriptive already (manually edited titles are always preserved). Hare Krishna 🙏</div>' +
        '<div class="row" style="justify-content:flex-end"><button class="btn s p" value="cancel" formnovalidate>Done</button></div>';
      d.onclose = null;
      d.returnValue = '';
      d.showModal();
      return;
    }

    function sourceBadgeLabel(src) {
      if (src === 'ocr') return 'OCR';
      if (src === 'caption') return 'Caption';
      if (src === 'accompanying_message') return 'Chat context';
      if (src === 'media_metadata') return 'File metadata';
      if (src === 'webpage_title' || src === 'youtube_oembed') return 'Webpage title';
      if (src === 'scripture_ref' || src === 'vedabase_url' || src === 'vanisource_url') return 'Scripture ref';
      if (src === 'filename') return 'Filename';
      if (src === 'manual') return 'Manual';
      return '';
    }

    var rows = candidates.map(function (c) {
      var hasReadyChange = !c.isManual && !!(c.proposal && c.proposal.changed && c.proposal.sufficientEvidence);
      var cleanExcerpt = c.hasNoise && BL.stripWhatsAppShareNoise ? BL.stripWhatsAppShareNoise(c.item.excerpt || '', selfNames) : (c.item.excerpt || '');
      var hasCaptionNoise = !!(c.hasNoise && cleanExcerpt !== (c.item.excerpt || ''));
      return {
        id: c.item.id,
        item: c.item,
        meta: c.meta,
        fileName: c.fileName,
        isManual: !!c.isManual,
        buckets: c.buckets || [],
        canScanMedia: c.canScanMedia,
        mediaLocation: c.mediaLocation,
        hasNoise: c.hasNoise,
        hasCaptionNoise: hasCaptionNoise,
        cleanExcerpt: cleanExcerpt,
        cleanCaptionOnly: hasCaptionNoise,
        proposedTitle: hasReadyChange ? c.proposal.title : '',
        confidence: (c.proposal && c.proposal.confidence) || 'none',
        reason: c.isManual
          ? 'Manually approved title (protected)'
          : (hasReadyChange ? c.proposal.reason : (hasCaptionNoise ? 'WhatsApp boilerplate in caption (title unchanged)' : (c.canScanMedia ? 'Needs selective on-device scan' : 'Insufficient evidence — enter manually if desired'))),
        source: hasReadyChange ? c.proposal.source : (c.isManual ? 'manual' : ''),
        scriptureRefs: (c.proposal && c.proposal.scriptureRefs) || [],
        keywords: (c.proposal && c.proposal.keywords) || [],
        ocrCleanText: (c.proposal && c.proposal.ocrExcerpt) || '',
        ocrRawText: (c.proposal && c.proposal.ocrRawText) || '',
        ocrConfidence: 0,
        isPurportQuote: !!(c.proposal && c.proposal.isPurportQuote),
        // Confidence-gated default selection: ONLY well-supported high-confidence improvements pre-checked!
        approved: !c.isManual && !!c.autoApprove,
        scanning: false,
        scanned: false,
        scanNote: ''
      };
    });

    var activeBucket = 'all';
    var limit = 15;
    var busyBatch = false;

    function filteredRows() {
      if (activeBucket === 'manual_edited') return rows.filter(function (r) { return r.isManual; });
      if (activeBucket === 'all') return rows.filter(function (r) { return !r.isManual; });
      return rows.filter(function (r) { return !r.isManual && r.buckets.indexOf(activeBucket) >= 0; });
    }

    function rowHasActionableChange(r) {
      if (r.isManual) return false;
      var hasTitle = !!(r.proposedTitle && r.proposedTitle.trim() && r.proposedTitle.trim() !== r.item.title);
      var hasCap = !!(r.hasCaptionNoise && r.cleanCaptionOnly);
      return hasTitle || hasCap;
    }

    function countApprovedReady() {
      return rows.filter(function (r) { return r.approved && rowHasActionableChange(r); }).length;
    }

    function updateApplyBtn() {
      var cnt = countApprovedReady();
      var ab = f.querySelector('#impApplyBtn');
      if (ab) { ab.disabled = cnt === 0 || busyBatch; ab.textContent = '✓ Apply ' + cnt + ' approved'; }
    }

    async function scanSingleRow(row) {
      if (!RN || !DC || !row.canScanMedia || row.scanning || row.isManual) return;
      row.scanning = true;
      row.scanNote = 'Fetching single resource on demand…';
      renderImproveModal();
      try {
        var blobRes = null;
        if (row.mediaLocation === 'drive' && row.meta.drive && row.meta.drive.fileId) {
          blobRes = await DC.fetchStandaloneBlob(row.meta.drive.fileId);
        } else if (row.mediaLocation === 'archive' && row.meta.archive && row.meta.archive.fileId) {
          blobRes = await DC.extractEntryFromDriveArchive(row.meta.archive.fileId, row.meta.archive);
        }
        if (!blobRes || !blobRes.blob) throw new Error('Could not retrieve file for local inspection');

        var res = await RN.analyzeResource({
          blob: blobRes.blob,
          fileName: row.fileName,
          mimeType: blobRes.mimeType || (blobRes.meta && blobRes.meta.mimeType) || row.meta.mimeType || '',
          category: row.item.category,
          caption: row.cleanExcerpt,
          accompanyingText: row.meta.accompanyingText || '',
          url: row.item.url || '',
          currentTitle: row.item.title,
          selfNames: selfNames,
          allowOcr: true,
          forceOcr: row.item.category === 'image',
          onProgress: function (msg) {
            row.scanNote = msg;
            var el = f.querySelector('[data-imp-note="' + CSS.escape(row.id) + '"]');
            if (el) el.textContent = msg;
          }
        });
        row.scanned = true;
        if (res.ocrCleanText || res.ocrExcerpt) {
          row.ocrCleanText = res.ocrCleanText || res.ocrExcerpt;
          row.ocrRawText = res.ocrRawText || row.ocrCleanText;
          row.ocrConfidence = res.ocrConfidence || 0;
          row.isPurportQuote = !!res.isPurportQuote;
        }
        if (res.sufficientEvidence && res.title && res.title !== row.item.title) {
          row.proposedTitle = res.title;
          row.confidence = res.confidence || 'review';
          row.reason = res.reason;
          row.source = res.source;
          row.scriptureRefs = res.scriptureRefs || [];
          row.keywords = res.keywords || [];
          row.approved = res.confidence === 'high';
          row.scanNote = (res.confidence === 'high' ? '✓ ' : '🔎 Review: ') + res.reason;
        } else {
          row.scanNote = res.ocrOffline ? 'Offline — connect once for on-device OCR' : 'No readable title/text found (kept untouched)';
        }
      } catch (err) {
        recordDiagError('improve_scan', err);
        if (isDriveAuthError(err)) {
          row.scanning = false;
          row.scanNote = 'Drive authorization needed';
          showDriveAuthRecovery(err, function () { openImproveTitlesTool(); });
          return;
        }
        row.scanNote = (err && err.message) || 'Could not inspect right now';
      } finally {
        row.scanning = false;
        renderImproveModal();
      }
    }

    async function fetchYoutubeTitlesForRows() {
      if (!RN || busyBatch) return;
      var ytRows = filteredRows().filter(function (r) {
        return !r.isManual && !r.proposedTitle && r.item.url && /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/|youtu\.be\/)/i.test(r.item.url);
      }).slice(0, 10);
      if (!ytRows.length) { A.toast('No generic YouTube links waiting for titles in this filter'); return; }
      busyBatch = true;
      renderImproveModal();
      var found = 0;
      for (var i = 0; i < ytRows.length; i++) {
        var r = ytRows[i];
        try {
          var wm = await RN.fetchPublicWebpageTitle(r.item.url, { allowNetwork: true });
          if (wm && wm.title) {
            var prop = BL.proposeResourceNaming({
              currentTitle: r.item.title,
              webpageTitle: wm.title,
              webpageAuthor: wm.author || '',
              url: r.item.url,
              category: r.item.category,
              selfNames: selfNames
            });
            if (prop.sufficientEvidence && prop.title) {
              r.proposedTitle = prop.title;
              r.confidence = 'high';
              r.reason = 'YouTube title';
              r.source = 'youtube_oembed';
              r.scriptureRefs = prop.scriptureRefs || [];
              r.keywords = prop.keywords || [];
              r.approved = true;
              found++;
            }
          }
        } catch (e) {}
      }
      busyBatch = false;
      renderImproveModal();
      A.toast(found ? ('Found ' + found + ' YouTube title' + (found === 1 ? '' : 's') + ' for review') : 'Could not fetch YouTube titles right now');
    }

    function renderImproveModal() {
      var vis = filteredRows();
      var shown = vis.slice(0, limit);
      var readyCount = countApprovedReady();
      var ytPending = vis.filter(function (r) { return !r.isManual && !r.proposedTitle && r.item.url && /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/|youtu\.be\/)/i.test(r.item.url); }).length;
      var mediaScanCount = vis.filter(function (r) { return !r.isManual && r.canScanMedia && !r.scanned; }).length;
      var highPreCount = rows.filter(function (r) { return !r.isManual && r.confidence === 'high' && r.proposedTitle; }).length;

      function bCount(key) {
        if (key === 'all') return rows.filter(function (r) { return !r.isManual; }).length;
        if (key === 'manual_edited') return rows.filter(function (r) { return r.isManual; }).length;
        return rows.filter(function (r) { return !r.isManual && r.buckets.indexOf(key) >= 0; }).length;
      }

      var bucketChips = [
        ['all', 'All (' + bCount('all') + ')'],
        ['missing_generic', 'Generic (' + bCount('missing_generic') + ')'],
        ['images_ocr', 'Images/PDF (' + bCount('images_ocr') + ')'],
        ['audio_video', 'Audio/Video (' + bCount('audio_video') + ')'],
        ['scripture', 'Scripture (' + bCount('scripture') + ')'],
        ['links', 'Links (' + bCount('links') + ')'],
        ['boilerplate', 'WhatsApp noise (' + bCount('boilerplate') + ')'],
        ['manual_edited', '🔒 Manual (' + bCount('manual_edited') + ')']
      ];

      f.innerHTML =
        '<b>✨ Improve Library Titles</b>' +
        '<div class="small" style="margin:4px 0 8px"><b>' + bCount('all') + '</b> improvable item' + (bCount('all') === 1 ? '' : 's') +
          ' · <b>' + highPreCount + '</b> high-confidence pre-selected (ambiguous suggestions stay unchecked). Manually edited titles, original filenames, Drive links, and fingerprints are always protected.</div>' +
        '<div class="qchips" id="impBucketChips" style="margin:0 0 6px">' +
          bucketChips.map(function (bc) {
            return '<button type="button" class="chip' + (activeBucket === bc[0] ? ' on' : '') + '" data-imp-bucket="' + bc[0] + '">' + esc(bc[1]) + '</button>';
          }).join('') +
        '</div>' +
        (activeBucket !== 'manual_edited'
          ? '<div class="row" style="margin:0 0 8px;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
              '<button type="button" class="btn xs" id="impSelVis"' + (busyBatch ? ' disabled' : '') + '>Select visible</button>' +
              '<button type="button" class="btn xs" id="impDeselVis"' + (busyBatch ? ' disabled' : '') + '>Deselect visible</button>' +
              '<button type="button" class="btn xs" id="impClrAll"' + (busyBatch ? ' disabled' : '') + '>Clear all</button>' +
              (ytPending ? '<button type="button" class="btn xs" id="impYtBtn"' + (busyBatch ? ' disabled' : '') + '>🌐 Fetch YouTube (' + ytPending + ')</button>' : '') +
              (mediaScanCount ? '<button type="button" class="btn xs" id="impScanTopBtn"' + (busyBatch ? ' disabled' : '') + '>🔍 Scan next 3</button>' : '') +
            '</div>'
          : '<div class="small" style="margin:0 0 8px;color:var(--mute)">Manually approved titles are protected from automatic renames. Use Edit on any library card if you want to adjust one manually.</div>') +
        '<div style="max-height:44vh;overflow-y:auto;border:1px solid var(--line);border-radius:12px;padding:6px 8px">' +
          (shown.length ? shown.map(function (r) {
            var rIdx = rows.indexOf(r);
            var cm = BL.CATEGORY_META[r.item.category] || { icon: '📝' };
            if (r.isManual) {
              return '<div style="padding:7px 0;border-bottom:1px solid var(--line-soft)">' +
                '<div class="small" style="color:var(--text);overflow-wrap:anywhere">🔒 <b>' + cm.icon + ' ' + esc(r.item.title) + '</b></div>' +
                '<div class="small" style="margin-top:2px;color:var(--mute)">Protected manually edited title' + (r.fileName ? (' · File: ' + esc(r.fileName)) : '') + '</div>' +
              '</div>';
            }
            var srcTag = sourceBadgeLabel(r.source);
            var confTag = r.proposedTitle
              ? (r.confidence === 'high'
                ? '<span class="state-tag completed" style="font-size:11px">High confidence</span>'
                : '<span class="mtag">Review</span>')
              : '';
            var srcPill = srcTag ? (' <span class="mtag">' + esc(srcTag) + '</span>') : '';
            return '<div style="padding:7px 0;border-bottom:1px solid var(--line-soft)">' +
              '<label class="chk" style="min-height:30px;font-size:13px;align-items:flex-start">' +
                '<input type="checkbox" data-imp-chk="' + rIdx + '"' + (r.approved ? ' checked' : '') + '>' +
                '<span style="flex:1;min-width:0;overflow-wrap:anywhere">' +
                  '<div class="small" style="opacity:.82">Before: ' + cm.icon + ' ' + esc(r.item.title) + '</div>' +
                  '<div style="margin-top:3px">' + confTag + srcPill + '</div>' +
                  '<input type="text" data-imp-in="' + rIdx + '" value="' + esc(r.proposedTitle) + '" placeholder="After: leave blank to keep current title, or type/scan…" style="margin-top:4px;min-height:36px;font-size:13.5px">' +
                  '<div class="small" style="margin-top:3px" data-imp-note="' + esc(r.id) + '">' + esc(r.scanNote || r.reason) + '</div>' +
                '</span>' +
              '</label>' +
              (r.hasCaptionNoise
                ? '<label class="chk" style="margin:2px 0 0 34px;min-height:26px;font-size:12px"><input type="checkbox" data-imp-cap="' + rIdx + '"' + (r.cleanCaptionOnly ? ' checked' : '') + '> Clean WhatsApp boilerplate in caption (keeps title untouched if blank)</label>'
                : '') +
              (r.canScanMedia
                ? '<div class="row" style="margin:4px 0 0 34px;justify-content:flex-start;gap:6px">' +
                    '<button type="button" class="btn xs" data-imp-scan="' + rIdx + '"' + (r.scanning || busyBatch ? ' disabled' : '') + '>' +
                      (r.scanning ? 'Scanning…' : (r.scanned ? '🔍 Re-scan on device' : ('🔍 Scan on device (' + (r.mediaLocation === 'archive' ? 'single ZIP entry' : 'Drive file') + ')'))) +
                    '</button>' +
                  '</div>'
                : '') +
            '</div>';
          }).join('') : '<div class="small" style="padding:8px 0">No items in this filter.</div>') +
          (vis.length > limit ? '<div class="row" style="justify-content:center;margin:6px 0"><button type="button" class="btn xs" id="impMoreBtn">Show more (' + (vis.length - limit) + ' remaining)</button></div>' : '') +
        '</div>' +
        '<div class="row" style="margin-top:12px;justify-content:flex-end;gap:8px;flex-wrap:wrap">' +
          '<button class="btn s" value="cancel" formnovalidate>Close</button>' +
          '<button type="button" class="btn s p" id="impApplyBtn"' + (readyCount === 0 || busyBatch ? ' disabled' : '') + '>✓ Apply ' + readyCount + ' approved</button>' +
        '</div>';

      var bBox = f.querySelector('#impBucketChips');
      if (bBox) {
        bBox.onclick = function (e) {
          var b = e.target.closest('[data-imp-bucket]');
          if (!b) return;
          activeBucket = b.dataset.impBucket;
          limit = 15;
          renderImproveModal();
        };
      }
      var selVisBtn = f.querySelector('#impSelVis');
      if (selVisBtn) selVisBtn.onclick = function () {
        vis.forEach(function (r) { if (rowHasActionableChange(r)) r.approved = true; });
        renderImproveModal();
      };
      var deselVisBtn = f.querySelector('#impDeselVis');
      if (deselVisBtn) deselVisBtn.onclick = function () {
        vis.forEach(function (r) { r.approved = false; });
        renderImproveModal();
      };
      var clrAllBtn = f.querySelector('#impClrAll');
      if (clrAllBtn) clrAllBtn.onclick = function () {
        rows.forEach(function (r) { r.approved = false; });
        renderImproveModal();
      };
      var ytBtn = f.querySelector('#impYtBtn');
      if (ytBtn) ytBtn.onclick = fetchYoutubeTitlesForRows;
      var scanTopBtn = f.querySelector('#impScanTopBtn');
      if (scanTopBtn) {
        scanTopBtn.onclick = async function () {
          var targets = vis.filter(function (r) { return !r.isManual && r.canScanMedia && !r.scanned; }).slice(0, 3);
          busyBatch = true;
          renderImproveModal();
          for (var i = 0; i < targets.length; i++) {
            await scanSingleRow(targets[i]);
          }
          busyBatch = false;
          renderImproveModal();
        };
      }
      var moreBtn = f.querySelector('#impMoreBtn');
      if (moreBtn) moreBtn.onclick = function () { limit += 15; renderImproveModal(); };

      f.querySelectorAll('[data-imp-chk]').forEach(function (chk) {
        chk.onchange = function () {
          var idx = parseInt(chk.dataset.impChk, 10);
          if (rows[idx] && !rows[idx].isManual) rows[idx].approved = chk.checked;
          updateApplyBtn();
        };
      });
      f.querySelectorAll('[data-imp-cap]').forEach(function (chk) {
        chk.onchange = function () {
          var idx = parseInt(chk.dataset.impCap, 10);
          if (rows[idx]) rows[idx].cleanCaptionOnly = chk.checked;
          updateApplyBtn();
        };
      });
      f.querySelectorAll('[data-imp-in]').forEach(function (inp) {
        inp.oninput = function () {
          var idx = parseInt(inp.dataset.impIn, 10);
          if (!rows[idx] || rows[idx].isManual) return;
          rows[idx].proposedTitle = inp.value;
          rows[idx].source = inp.value.trim() ? 'manual' : '';
          if (inp.value.trim()) {
            rows[idx].confidence = 'high';
            rows[idx].approved = true;
          }
          var chk = f.querySelector('[data-imp-chk="' + idx + '"]');
          if (chk && inp.value.trim()) chk.checked = true;
          updateApplyBtn();
        };
      });
      f.querySelectorAll('[data-imp-scan]').forEach(function (btn) {
        btn.onclick = function () {
          var idx = parseInt(btn.dataset.impScan, 10);
          if (rows[idx]) scanSingleRow(rows[idx]);
        };
      });

      f.querySelector('#impApplyBtn').onclick = async function () {
        var toUpdate = [];
        rows.forEach(function (r) {
          if (!r.approved || r.isManual) return;
          var nextTitle = BL.sanitizeText(r.proposedTitle, 220);
          var titleChanged = !!(nextTitle && nextTitle !== r.item.title);
          var excerptChanged = !!(r.hasCaptionNoise && r.cleanCaptionOnly && r.cleanExcerpt !== (r.item.excerpt || ''));
          if (!titleChanged && !excerptChanged) return;

          var meta = BL.parseItemMeta(r.item);
          if (r.fileName && !meta.attachmentName) meta.attachmentName = r.fileName;
          // Cleanup-only operations NEVER mark an existing title as algorithmically generated!
          if (titleChanged) {
            if (r.source === 'manual') meta.titleManuallyEdited = true;
            if (r.source) meta.namingSource = r.source;
          }
          // Store OCR strictly in meta.ocr — NEVER inject raw OCR into item.excerpt!
          if (r.ocrCleanText) {
            meta.ocr = {
              cleanText: r.ocrCleanText.slice(0, 900),
              rawText: (r.ocrRawText || r.ocrCleanText).slice(0, 1200),
              confidence: r.ocrConfidence || 0,
              keywords: (r.keywords || []).slice(0, 8),
              isPurportQuote: !!r.isPurportQuote,
              scannedAt: Date.now()
            };
          }
          var refSet = {}, mergedRefs = [];
          (r.item.scriptureRefs || []).concat(r.scriptureRefs || []).forEach(function (rf) {
            if (rf && !refSet[rf] && mergedRefs.length < 16) { refSet[rf] = true; mergedRefs.push(rf); }
          });
          var tagSet = {}, mergedTags = [];
          (r.item.tags || []).concat(r.keywords || []).forEach(function (tg) {
            var ct = BL.sanitizeText(tg, 36);
            if (ct && !tagSet[ct.toLowerCase()] && mergedTags.length < 16) { tagSet[ct.toLowerCase()] = true; mergedTags.push(ct); }
          });

          toUpdate.push(Object.assign({}, r.item, {
            title: titleChanged ? nextTitle : r.item.title,
            excerpt: excerptChanged ? r.cleanExcerpt : (r.item.excerpt || ''),
            scriptureRefs: mergedRefs,
            tags: mergedTags,
            metaJson: JSON.stringify(meta)
          }));
        });

        if (!toUpdate.length) return;
        var ab = f.querySelector('#impApplyBtn');
        ab.disabled = true;
        ab.textContent = 'Saving…';
        try {
          await A.saveLibraryBatch(toUpdate);
          d.close();
          render();
          A.toast('Updated ' + toUpdate.length + ' library item' + (toUpdate.length === 1 ? '' : 's') + ' 🙏');
        } catch (err) {
          recordDiagError('improve_apply', err);
          ab.disabled = false;
          ab.textContent = 'Retry save';
          A.toast((err && err.message) || 'Could not save improvements right now');
        }
      };
    }

    d.onclose = null;
    d.returnValue = '';
    d.showModal();
    renderImproveModal();
  }

  /* ---------- Manual Add, Non-Destructive Edit/Reclassify & Ecosystem Bridges ---------- */
  function openManualAddDialog() {
    var BL = getBL();
    A.dialog(
      '<b>✍️ Add to Bhakti Library</b>' +
      '<label class="f"><span>Title</span><input type="text" id="mlTitle" placeholder="e.g. BG 9.27 Purport or Prabhupāda lecture"></label>' +
      '<div class="grid2">' +
        '<label class="f"><span>Category</span><select id="mlCat">' +
          BL.CATEGORIES.map(function (c) { return '<option value="' + c + '">' + BL.CATEGORY_META[c].label + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="f"><span>Source / Speaker</span><input type="text" id="mlSender" placeholder="e.g. Śrīla Prabhupāda, Anjana"></label>' +
      '</div>' +
      '<label class="f"><span>Link (optional)</span><input type="url" id="mlUrl" placeholder="https://vedabase.io/... or YouTube URL"></label>' +
      '<label class="f"><span>Quote, summary, or reflection</span><textarea id="mlBody" style="min-height:85px;font-family:var(--sans)" placeholder="Write or paste devotional text…"></textarea></label>',
      async function (f) {
        var title = BL.sanitizeText(f.querySelector('#mlTitle').value, 220);
        var body = BL.sanitizeText(f.querySelector('#mlBody').value, 2500);
        var url = BL.safeHref(f.querySelector('#mlUrl').value);
        if (!title && !body && !url) return;
        var cat = f.querySelector('#mlCat').value;
        var sender = BL.sanitizeText(f.querySelector('#mlSender').value, 80);
        var refs = BL.extractScriptureRefs(title + ' ' + body);
        var urlMeta = (!title && url && BL.titleFromKnownUrl) ? BL.titleFromKnownUrl(url) : null;
        var finalTitle = title || (urlMeta && urlMeta.title) || (url ? 'Saved devotional link' : body.slice(0, 70));
        var item = {
          fingerprint: BL.fingerprintResource({ sourceType: 'manual', url: url, title: finalTitle, excerpt: body }),
          entityType: 'resource',
          title: finalTitle,
          category: cat,
          sourceType: 'manual',
          sourceLabel: 'Personal Library',
          sender: sender,
          originDate: A.todayKey(),
          originTimestamp: Date.now(),
          excerpt: body,
          url: url,
          scriptureRefs: refs,
          tags: [cat].concat(BL.extractKeywordsFromText ? BL.extractKeywordsFromText(finalTitle + ' ' + body, 5) : []),
          storageStatus: 'cloud_only',
          status: 'saved',
          favorite: false,
          notes: '',
          metaJson: JSON.stringify(title ? { titleManuallyEdited: true } : {})
        };
        await A.saveLibraryItem(item);
        render();
        A.toast('Saved to Bhakti Library 🙏');
      }
    );
  }

  async function openEditDialog(itemId) {
    var BL = getBL(), DC = getDC(), RN = getRN();
    var it = findItem(itemId);
    if (!it) return;
    if (it.legacyId) {
      var ok = await inAppConfirm({
        title: 'Remove legacy Reference Library note?',
        bodyHtml: 'Remove <b>' + esc(it.title) + '</b> from your legacy Reference Library notes?',
        okLabel: 'Remove',
        cancelLabel: 'Keep',
        danger: true
      });
      if (ok) {
        var S = A.getState();
        S.settings.refLibrary = (S.settings.refLibrary || []).filter(function (x) { return x.id !== it.legacyId; });
        A.persistProfile();
        render();
        A.toast('Removed');
      }
      return;
    }
    var sm = BL.displayStorageStatus(it);
    var curMeta = BL.parseItemMeta(it);
    var origName = curMeta.attachmentName || (curMeta.drive && curMeta.drive.name) || '';
    var curOcrText = (curMeta.ocr && (curMeta.ocr.cleanText || curMeta.ocr.text || '')) || '';
    var curOcrConf = (curMeta.ocr && curMeta.ocr.confidence) ? Math.round(curMeta.ocr.confidence) : 0;
    var hasDrive = !!(curMeta.drive && curMeta.drive.fileId);
    var hasArchive = !!(curMeta.archive && curMeta.archive.fileId && curMeta.archive.entryPath);
    var canRescan = !!(RN && DC && (it.category === 'image' || it.category === 'pdf') && (hasDrive || hasArchive));
    var ocrState = {
      rawText: (curMeta.ocr && curMeta.ocr.rawText) || curOcrText,
      confidence: curOcrConf,
      keywords: (curMeta.ocr && curMeta.ocr.keywords) || [],
      isPurportQuote: !!(curMeta.ocr && curMeta.ocr.isPurportQuote),
      extraRefs: []
    };

    var d = $('dlg'), f = $('dlgForm');
    if (d.open) { try { d.close(); } catch (e) {} }
    f.innerHTML =
      '<b style="overflow-wrap:anywhere">Edit · ' + esc(it.title.slice(0, 80)) + '</b>' +
      '<div class="small" style="margin:4px 0 8px">Storage: <b>' + esc(sm.label) + '</b>' + (origName ? (' · File: ' + esc(origName)) : '') + '</div>' +
      '<label class="f"><span>Title</span><input type="text" id="elTitle" value="' + esc(it.title) + '"></label>' +
      '<div class="grid2">' +
        '<label class="f"><span>Category</span><select id="elCat">' +
          BL.CATEGORIES.map(function (c) { return '<option value="' + c + '"' + (c === it.category ? ' selected' : '') + '>' + BL.CATEGORY_META[c].label + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="f"><span>Source</span><select id="elSrc">' +
          BL.SOURCE_TYPES.map(function (st) {
            return '<option value="' + st + '"' + (st === it.sourceType ? ' selected' : '') + '>' + esc(BL.SOURCE_LABELS[st] || st) + '</option>';
          }).join('') +
        '</select></label>' +
      '</div>' +
      '<label class="f"><span>Status</span><select id="elStatus">' +
        [['saved', 'Saved in Library'], ['inbox', 'Review queue'], ['archived', 'Archived / Hidden (non-destructive)']].map(function (s) {
          return '<option value="' + s[0] + '"' + (s[0] === it.status ? ' selected' : '') + '>' + s[1] + '</option>';
        }).join('') +
      '</select></label>' +
      '<label class="f"><span>Link (optional)</span><input type="url" id="elUrl" value="' + esc(it.url || '') + '" placeholder="https://…"></label>' +
      '<label class="f"><span>Caption / Excerpt (resource text)</span><textarea id="elExcerpt" style="min-height:76px;font-family:var(--sans)" placeholder="Original WhatsApp caption, quote, or excerpt…">' + esc(it.excerpt || '') + '</textarea></label>' +
      '<div class="row" style="margin:2px 0 8px;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
        '<button type="button" class="btn xs" id="elStripNoiseBtn">🧹 Clean WhatsApp boilerplate</button>' +
      '</div>' +
      '<label class="f"><span>Personal reflection / study note (always separate)</span><textarea id="elNotes" style="min-height:72px;font-family:var(--sans)" placeholder="Your own reflection or study notes…">' + esc(it.notes || '') + '</textarea></label>' +
      '<details style="margin:8px 0;padding:8px 10px;border:1px solid var(--line);border-radius:10px"' + (curOcrText ? '' : '') + '>' +
        '<summary class="small" style="cursor:pointer;color:var(--mute)">🔍 Recognized text (on-device OCR' + (curOcrConf ? (' · ' + curOcrConf + '%') : '') + ' · separate from caption)</summary>' +
        '<textarea id="elOcrText" style="min-height:68px;margin-top:6px;font-family:var(--sans)" placeholder="No on-device OCR text stored.">' + esc(curOcrText) + '</textarea>' +
        '<div class="small" id="elOcrStatus" style="margin-top:4px"></div>' +
        '<div class="row" style="margin:6px 0 0;justify-content:flex-start;flex-wrap:wrap;gap:6px">' +
          '<button type="button" class="btn xs" id="elClearOcrBtn">Clear OCR text</button>' +
          (canRescan ? '<button type="button" class="btn xs" id="elRescanBtn">🔍 Re-scan on device (keeps title)</button>' : '') +
        '</div>' +
      '</details>' +
      '<label class="chk"><input type="checkbox" id="elDel"> Remove this library entry (never deletes Drive files)</label>' +
      '<div class="row" style="margin-top:14px"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn p" value="ok">Save</button></div>';

    var stripBtn = f.querySelector('#elStripNoiseBtn');
    if (stripBtn) {
      stripBtn.onclick = function () {
        var ex = f.querySelector('#elExcerpt');
        if (!ex || !BL.stripWhatsAppShareNoise) return;
        var before = ex.value;
        var after = BL.stripWhatsAppShareNoise(before, getSelfNames());
        ex.value = after;
        A.toast(after !== before ? 'Cleaned WhatsApp boilerplate ✓' : 'No WhatsApp boilerplate found');
      };
    }
    var clrOcrBtn = f.querySelector('#elClearOcrBtn');
    if (clrOcrBtn) {
      clrOcrBtn.onclick = function () {
        var ot = f.querySelector('#elOcrText');
        if (ot) ot.value = '';
        ocrState.rawText = '';
        ocrState.confidence = 0;
        A.toast('OCR text cleared (tap Save to keep)');
      };
    }
    var rescanBtn = f.querySelector('#elRescanBtn');
    if (rescanBtn) {
      rescanBtn.onclick = async function () {
        var stEl = f.querySelector('#elOcrStatus');
        rescanBtn.disabled = true;
        rescanBtn.textContent = 'Scanning…';
        try {
          var blobRes = hasDrive
            ? await DC.fetchStandaloneBlob(curMeta.drive.fileId)
            : await DC.extractEntryFromDriveArchive(curMeta.archive.fileId, curMeta.archive);
          if (!blobRes || !blobRes.blob) throw new Error('Could not retrieve file for local scan');
          var res = await RN.analyzeResource({
            blob: blobRes.blob,
            fileName: origName,
            mimeType: blobRes.mimeType || (blobRes.meta && blobRes.meta.mimeType) || curMeta.mimeType || '',
            category: it.category,
            currentTitle: f.querySelector('#elTitle').value,
            titleManuallyEdited: true, // Strictly preserve approved title on manual re-scan!
            selfNames: getSelfNames(),
            allowOcr: true,
            forceOcr: true,
            onProgress: function (msg) { if (stEl) stEl.textContent = msg; }
          });
          var ot = f.querySelector('#elOcrText');
          if (res.ocrCleanText || res.ocrExcerpt) {
            if (ot) ot.value = res.ocrCleanText || res.ocrExcerpt;
            ocrState.rawText = res.ocrRawText || res.ocrCleanText || res.ocrExcerpt;
            ocrState.confidence = res.ocrConfidence || 0;
            ocrState.keywords = res.keywords || [];
            ocrState.isPurportQuote = !!res.isPurportQuote;
            ocrState.extraRefs = res.scriptureRefs || [];
            if (stEl) stEl.textContent = '✓ Re-scanned on device (' + Math.round(ocrState.confidence) + '%) — title preserved. Tap Save.';
          } else if (stEl) {
            stEl.textContent = res.ocrOffline ? 'Offline — connect once to load OCR.' : 'No readable text found.';
          }
        } catch (err) {
          recordDiagError('edit_rescan', err);
          if (stEl) stEl.textContent = (err && err.message) || 'Could not re-scan right now.';
        } finally {
          rescanBtn.disabled = false;
          rescanBtn.textContent = '🔍 Re-scan on device (keeps title)';
        }
      };
    }

    d.onclose = async function () {
      if (d.returnValue !== 'ok') return;
      if (f.querySelector('#elDel').checked) {
        await A.deleteLibraryItem(it.id);
        render();
        A.toast('Removed from library (Drive files untouched)');
        return;
      }
      var newSrc = f.querySelector('#elSrc').value;
      var newTitle = BL.sanitizeText(f.querySelector('#elTitle').value, 220) || it.title;
      var newExcerpt = BL.sanitizeText(f.querySelector('#elExcerpt').value, 2500);
      var newOcrClean = BL.sanitizeText(f.querySelector('#elOcrText').value, 900);
      var nextMeta = Object.assign({}, curMeta);
      if (newTitle !== it.title) {
        nextMeta.titleManuallyEdited = true;
        nextMeta.namingSource = 'manual';
      }
      if (newOcrClean) {
        nextMeta.ocr = {
          cleanText: newOcrClean,
          rawText: (ocrState.rawText || newOcrClean).slice(0, 1200),
          confidence: ocrState.confidence || 0,
          keywords: (ocrState.keywords || []).slice(0, 8),
          isPurportQuote: !!ocrState.isPurportQuote,
          scannedAt: (curMeta.ocr && curMeta.ocr.scannedAt) || Date.now()
        };
      } else {
        delete nextMeta.ocr;
      }
      var refSet = {}, mergedRefs = [];
      (it.scriptureRefs || [])
        .concat(BL.extractScriptureRefs(newTitle + ' ' + newExcerpt + ' ' + newOcrClean))
        .concat(ocrState.extraRefs || [])
        .forEach(function (rf) {
          if (rf && !refSet[rf] && mergedRefs.length < 16) { refSet[rf] = true; mergedRefs.push(rf); }
        });

      var upd = Object.assign({}, it, {
        title: newTitle,
        category: f.querySelector('#elCat').value,
        sourceType: newSrc,
        sourceLabel: BL.SOURCE_LABELS[newSrc] || it.sourceLabel,
        status: f.querySelector('#elStatus').value,
        url: BL.safeHref(f.querySelector('#elUrl').value),
        excerpt: newExcerpt,
        scriptureRefs: mergedRefs,
        notes: BL.sanitizeText(f.querySelector('#elNotes').value, 1500),
        metaJson: JSON.stringify(nextMeta)
      });
      await A.saveLibraryItem(upd);
      render();
      A.toast('Updated 🙏');
    };
    d.returnValue = '';
    d.showModal();
  }

  async function toggleFavorite(itemId) {
    var it = findItem(itemId);
    if (!it || it.legacyId) return;
    await A.saveLibraryItem(Object.assign({}, it, { favorite: !it.favorite }));
    render();
  }

  async function confirmSuggestedMatch(itemId, accept) {
    var BL = getBL();
    var it = findItem(itemId);
    if (!it || it.legacyId) return;
    var meta = BL.parseItemMeta(it);
    var sug = meta.suggestedDriveMatch;
    delete meta.suggestedDriveMatch;
    var upd = Object.assign({}, it, { metaJson: JSON.stringify(meta) });
    if (accept && sug && sug.fileId) {
      meta.drive = sug;
      upd.storageStatus = 'archived_verified';
      upd.status = 'saved';
      upd.metaJson = JSON.stringify(meta);
    }
    await A.saveLibraryItem(upd);
    A.toast(accept ? 'Confirmed & linked to Drive ✓' : 'Suggestion dismissed');
    render();
  }

  function logHearingFromItem(itemId) {
    var it = findItem(itemId);
    if (!it) return;
    A.dialog(
      '<b>🎧 Log hearing</b><div class="small" style="margin:4px 0 8px;overflow-wrap:anywhere">' + esc(it.title) + ' (counted as hearing, never as japa rounds).</div>' +
      '<label class="f"><span>Minutes heard</span><input type="number" id="lhMin" min="1" max="600" value="20"></label>',
      function (f) {
        var mins = Math.max(1, parseInt(f.querySelector('#lhMin').value, 10) || 20);
        var S = A.getState();
        A.SL.addListen(S, S.today.date, it.title.slice(0, 100), mins);
        A.persistDay(S.today.date);
        A.renderJapa();
        A.toast('Logged ' + A.SL.fmtMinutes(mins) + ' hearing 🎧');
      }
    );
  }

  function promoteToGuidance(itemId) {
    var it = findItem(itemId);
    if (!it || !root.SC) return;
    var mentor = it.sourceType === 'whatsapp_anjana' ? 'anjana' : it.sourceType === 'whatsapp_raj' ? 'raj' : 'both';
    var qObj = {
      id: 'q_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      text: it.title.slice(0, 200),
      mentor: mentor,
      done: true,
      added: it.originDate || A.todayKey(),
      metaJson: root.SC.serializeQuestionMeta({
        status: 'applying',
        guidance: it.excerpt || it.title,
        scriptureRef: (it.scriptureRefs && it.scriptureRefs[0]) || ''
      })
    };
    A.saveQuestionItem(qObj).then(function () {
      A.toast('Saved to Mentor Hub Guidance Journal 🙏');
    });
  }

  function setItemAsSankalpa(itemId) {
    var it = findItem(itemId);
    if (!it) return;
    var S = A.getState();
    S.today.sankalpa = (it.notes || it.title || it.excerpt).slice(0, 160);
    A.persistDay(S.today.date);
    A.renderJapa();
    A.toast('Set as Today’s Sankalpa 🌅');
  }

  function filterByBook(book) {
    var BL = getBL();
    if (!book || !BL) return;
    var prefixes = book.id === 'bg' ? ['bg ', 'bhagavad', 'gita', 'gītā']
      : book.id === 'sb' ? ['sb ', 'bhagavatam', 'bhāgavatam']
      : book.id === 'cc' ? ['cc ', 'caitanya']
      : book.id === 'nod' ? ['nod', 'nectar of devotion']
      : [String(book.title || '').toLowerCase().slice(0, 14)];
    ui.studyBookFilter = { label: book.short || book.title.slice(0, 12), tokens: prefixes };
    ui.tab = 'study';
    render();
    var card = $('refLibCard');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function checkShareTargetOnLoad() {
    return reconcilePendingShares(allLibraryItems()).then(function () {
      var params = new URLSearchParams(root.location.search || '');
      var shId = params.get('share');
      if (shId) {
        try { root.history.replaceState({}, '', root.location.pathname); } catch (e) {}
        var found = ui.pendingShares.find(function (x) { return x.id === shId; }) || ui.pendingShares[0];
        if (found) {
          A.show('guide');
          setTimeout(function () { openShareReviewDialog(found); }, 120);
        }
      }
      render();
    });
  }

  function init(api) {
    A = api;
    checkShareTargetOnLoad();
  }

  root.BhaktiLibraryUI = {
    init: init,
    render: render,
    allLibraryItems: allLibraryItems,
    loadGuestLibrary: loadGuestLibrary,
    saveGuestLibrary: saveGuestLibrary,
    clearGuestLibrary: clearGuestLibrary,
    filterByBook: filterByBook,
    checkShareTargetOnLoad: checkShareTargetOnLoad,
    reconcilePendingShares: reconcilePendingShares,
    openRepairPendingSharesModal: openRepairPendingSharesModal,
    setLastSyncAt: setLastSyncAt,
    getDiagState: getDiagState,
    getDiagnosticsReport: getDiagnosticsReport,
    getSavedArchiveFolder: getSavedArchiveFolder,
    chooseArchiveFolder: chooseArchiveFolder,
    resetArchiveFolder: resetArchiveFolder,
    openImproveTitlesTool: openImproveTitlesTool,
    isDriveAuthError: isDriveAuthError,
    showDriveAuthRecovery: showDriveAuthRecovery
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
