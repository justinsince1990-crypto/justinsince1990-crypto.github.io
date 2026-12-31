/* Sadhana Japa service worker: cache-first, offline-ready, plus Android Web Share Target POST staging. */
var CACHE = 'sadhana-japa-v21';
var PREFIX = 'sadhana-japa-';
var LEGACY = 'sadhana-japa-v1';
var SHARE_DB = 'sjShareInbox.v1';
var SHARE_STORE = 'pending';
var FILES = [
  './',
  './index.html',
  './companion-logic.js',
  './companion-ui.js',
  './library-logic.js',
  './resource-naming.js',
  './zip-reader.js',
  './drive-client.js',
  './library-ui.js',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-192.png',
  './icon-maskable-512.png',
  '../shared/cloud-sync.js'
];

function openShareDb() {
  return new Promise(function (resolve, reject) {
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

function stageSharedPayload(rec) {
  return openShareDb().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(SHARE_STORE, 'readwrite');
      tx.objectStore(SHARE_STORE).put(rec);
      tx.oncomplete = function () { try { db.close(); } catch (e) {} resolve(); };
      tx.onerror = function () { try { db.close(); } catch (e) {} reject(tx.error); };
    });
  });
}

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(FILES.map(function (f) { return new Request(f, { cache: 'reload' }); })); })
      .then(function () { return caches.has(LEGACY); })
      .then(function (legacy) { if (legacy) return self.skipWaiting(); })
  );
});

self.addEventListener('message', function (e) { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.has(LEGACY).then(function (legacy) {
    return caches.keys()
      .then(function (ks) { return Promise.all(ks.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); })); })
      .then(function () { return self.clients.claim(); })
      .then(function () {
        if (!legacy) return;
        return self.clients.matchAll({ type: 'window' }).then(function (cs) {
          cs.forEach(function (c) { if (c.navigate) c.navigate(c.url).catch(function () {}); });
        });
      });
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(function (cs) {
    if (cs.length) return cs[0].focus();
    return self.clients.openWindow('./');
  }));
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  // Handle Android PWA Share Target POST -> stage in IndexedDB & redirect to ?share=1
  if (e.request.method === 'POST' && /\/share-target\/?$/.test(url.pathname)) {
    e.respondWith((async function () {
      try {
        var fd = await e.request.formData();
        var title = String(fd.get('title') || '').slice(0, 240);
        var text = String(fd.get('text') || '').slice(0, 4000);
        var sharedUrl = String(fd.get('url') || '').slice(0, 1000);
        var files = fd.getAll('media').filter(function (f) { return f && typeof f.size === 'number' && f.size > 0; });
        var stagedFiles = files.slice(0, 5).map(function (f) {
          return { name: String(f.name || 'shared-file').slice(0, 200), type: String(f.type || 'application/octet-stream'), size: f.size, blob: f };
        });
        var id = 'sh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        await stageSharedPayload({
          id: id,
          receivedAt: Date.now(),
          title: title,
          text: text,
          url: sharedUrl,
          files: stagedFiles
        });
        return Response.redirect('./index.html?share=' + encodeURIComponent(id), 303);
      } catch (err) {
        return Response.redirect('./index.html?share_err=1', 303);
      }
    })());
    return;
  }

  if (e.request.method !== 'GET') return;

  if (e.request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html') || url.pathname.endsWith('.webmanifest')) {
    e.respondWith(fetch(e.request, url.pathname.endsWith('.webmanifest') ? { cache: 'no-cache' } : undefined).then(function (resp) {
      var copy = resp.clone();
      caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
      return resp;
    }).catch(function () {
      return caches.match(e.request, { ignoreSearch: true }).then(function (r) {
        return r || (url.pathname.endsWith('.webmanifest') ? Response.error() : caches.match('./index.html'));
      });
    }));
    return;
  }

  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (r) {
    return r || fetch(e.request).then(function (resp) {
      var copy = resp.clone();
      caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
      return resp;
    }).catch(function () { return caches.match('./index.html'); });
  }));
});
