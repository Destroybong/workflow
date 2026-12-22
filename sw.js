/* WORKFLOW — change VERSION and the page marker for every release.
 * Change icon filenames in the manifest, HTML and ICONS when artwork changes.
 * Only WORKFLOW caches in this registration scope are managed here.
 */
const VERSION = '1.0.5';
const SCOPE = self.registration.scope;
const CACHE = 'mywork-v' + VERSION + '@' + SCOPE;
const ICONS = ['icon-192-v1.0.3.png', 'icon-512-v1.0.3.png'];
const ASSETS = ['index.html', 'manifest.webmanifest', ...ICONS, 'release.json'];
const url = file => new URL(file, SCOPE).href;
const INDEX = url('index.html');

async function refreshAssets() {
  // Fetch every file first. Never empty the working cache before validating a
  // complete, compatible release; failed/offline refresh leaves it usable.
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 20000);
  try {
    const responses = await Promise.all(ASSETS.map(async file => {
      const response = await fetch(url(file), {cache:'reload', signal:abort.signal});
      if (!response.ok) throw new Error(file + ': ' + response.status);
      return response;
    }));
    const html = await responses[0].clone().text();
    if (!html.includes('<meta name="workflow-version" content="' + VERSION + '">'))
      throw new Error('A different release is being deployed.');
    const manifest = await responses[1].clone().json();
    if (!ICONS.every(icon => manifest.icons.some(entry => entry.src === icon)))
      throw new Error('Icon version mismatch.');
    // Require an actual image response, not a hosting error page.
    if (responses.slice(2, 2 + ICONS.length).some(r => !/^image\//i.test(r.headers.get('content-type') || '')))
      throw new Error('Invalid icon response.');
    const release = await responses[ASSETS.indexOf('release.json')].clone().json();
    if (release.version !== VERSION || !['normal','reinstall'].includes(release.updateType) ||
        typeof release.updateUrl !== 'string' || !Array.isArray(release.changes) || release.changes.some(x => typeof x !== 'string'))
      throw new Error('Release metadata mismatch.');
    const destination = new URL(release.updateUrl);
    if (destination.protocol !== 'https:' || destination.username || destination.password) throw new Error('Invalid update URL.');
    const match = html.match(/<script type="application\/json" id="workflowRelease">([\s\S]*?)<\/script>/);
    if (!match || JSON.stringify(JSON.parse(match[1])) !== JSON.stringify(release))
      throw new Error('Embedded release metadata mismatch.');
    const cache = await caches.open(CACHE);
    await Promise.all(responses.map((response, index) => cache.put(url(ASSETS[index]), response)));
    // Remove only surplus entries in this version after the refresh succeeded.
    const allowed = new Set(ASSETS.map(url));
    await Promise.all((await cache.keys()).filter(req => !allowed.has(req.url)).map(req => cache.delete(req)));
  } finally {
    clearTimeout(timeout);
  }
}
function isOlder(version) {
  const own = VERSION.split('.').map(Number);
  const other = version.split('.').map(Number);
  for (let i = 0; i < own.length; i++) {
    if (other[i] !== own[i]) return other[i] < own[i];
  }
  return false;
}
async function cleanupOldCaches() {
  for (const name of await caches.keys()) {
    if (name === CACHE) continue;
    const version = name.match(/^mywork-v(\d+\.\d+\.\d+)(?:@|$)/)?.[1];
    if (!version || !isOlder(version)) continue;
    if (name.endsWith('@' + SCOPE)) {
      // Activation may remove earlier releases; never remove a waiting/newer
      // worker's cache during routine cache refresh.
      await caches.delete(name);
    } else if (/^mywork-v\d+\.\d+\.\d+$/.test(name)) {
      const legacy = await caches.open(name);
      if (await legacy.match(INDEX) || await legacy.match(SCOPE)) await caches.delete(name);
    }
  }
}
self.addEventListener('install', event => {
  event.waitUntil(refreshAssets());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try { await cleanupOldCaches(); } catch (err) { console.warn('WORKFLOW cache cleanup', err); }
    await self.clients.claim();
  })());
});
let refreshing = null;
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (event.data?.type === 'WORKFLOW_VERSION') {
    const port = event.ports[0];
    if (port) event.waitUntil((async()=>{
      try {
        const response = await (await caches.open(CACHE)).match(url('release.json'));
        const release = response ? await response.json() : null;
        port.postMessage({ok:true,version:VERSION,release});
      } catch(error) { port.postMessage({ok:false,error:String(error.message || error)}); }
    })());
    return;
  }
  if (event.data?.type !== 'WORKFLOW_REFRESH_CACHE' || !event.ports[0]) return;
  const port = event.ports[0];
  if (!refreshing) refreshing = refreshAssets().then(() => cleanupOldCaches()).finally(() => { refreshing = null; });
  event.waitUntil(refreshing.then(
    () => port.postMessage({ok:true,version:VERSION}),
    error => port.postMessage({ok:false,error:String(error.message || error)})
  ));
});
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(SCOPE)) return;
  // Offline launch uses only the precached application shell. Do not intercept
  // other websites, subpaths or arbitrary same-origin navigations.
  const requestURL = new URL(req.url);
  const path = requestURL.origin + requestURL.pathname;
  const navigation = req.mode === 'navigate' && (path === SCOPE || path === INDEX);
  // Release checks always reach the network, not the cached release metadata.
  const asset = ASSETS.some(file => file !== 'release.json' && url(file) === path);
  if (!navigation && !asset) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = navigation ? INDEX : path;
    return (await cache.match(key)) || fetch(req);
  })());
});

// Focus the installed app when a reminder notification is tapped.
self.addEventListener('notificationclick',event=>{
  if(!event.notification.data?.workflowReminder)return;
  event.notification.close();
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const app=windows.find(c=>c.url.startsWith(SCOPE));
    if(app&&app.focus){await app.focus();return}
    if(self.clients.openWindow)await self.clients.openWindow(SCOPE);
  })());
});
