// Runs before each page's own scripts. The pages talk to window.electronAPI, which the Electron app's preload.js makes;
// that same file runs here (main.rs puts it in place of PRELOAD), with a stand-in for the few parts of Electron it uses.
// So a channel is named in one place, and one this version doesn't answer yet fails with a message that says so.
(() => {
  const listeners = new Map(); // channel → [fn]
  const under = new Set(); // saves on their way
  let db = null; // the page's data as last saved or loaded: its secrets are taken out of History
  const call = async (channel, arg) => {
    try { return await window.__TAURI_INTERNALS__.invoke('call', { channel, arg: arg ?? null }); } catch (err) {
      const text = String(err?.message || err);
      throw Object.assign(new Error(text), { notYet: text.startsWith("This isn't in the Rust version yet") });
    }
  };
  // What a page asks for by itself, such as updates when it opens, fails quietly while it's missing here. After a click or
  // a key the page says so (renderer/shared/failures.js, whose listener comes after this one).
  window.addEventListener('unhandledrejection', (e) => { if (e.reason?.notYet && !navigator.userActivation?.isActive) { e.preventDefault(); e.stopImmediatePropagation(); } });

  // main/secrets.js and main/history.js as they are, for what they do to texts. What they need for files isn't there.
  let cleaner = null;
  const clean = () => (cleaner ||= (async () => {
    const loaded = {};
    for (const name of ['secrets', 'history']) {
      const res = await fetch(`/main/${name}.js`), module = { exports: {} };
      if (!res.ok) throw new Error(`main/${name}.js is missing`);
      new Function('require', 'module', 'exports', await res.text())((id) => loaded[id] || {}, module, module.exports);
      loaded[`./${name}`] = module.exports;
    }
    return (entry) => loaded['./history'].trimForDisk(entry, loaded['./secrets'].secretValues(db));
  })());

  const HERE = {
    'storage-get': async () => { const data = await call('storage-get'); db = data?.db || null; return data; },
    'storage-set': (data) => {
      db = data.db;
      const saving = call('storage-set', data);
      under.add(saving);
      saving.catch(() => {}).finally(() => under.delete(saving));
      return saving;
    },
    'history-append': async (entry) => call('history-append', (await clean())(entry)),
  };
  const invoke = (channel, arg) => (Object.hasOwn(HERE, channel) ? HERE[channel](arg) : call(channel, arg));
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => Object.defineProperty(window, name, { value: Object.freeze(api) }) },
    ipcRenderer: {
      invoke,
      send: (channel, arg) => { invoke(channel, arg).catch(() => {}); },
      on: (channel, fn) => { listeners.set(channel, [...(listeners.get(channel) || []), fn]); },
    },
    webFrame: { setZoomFactor: (factor) => { call('zoom', factor); } },
  };

  // Called by main.rs
  Object.defineProperty(window, '__workbench', { value: Object.freeze({
    event: (channel, payload) => { for (const fn of listeners.get(channel) || []) fn({}, payload); },
    // The window is about to close: the page saves what it hasn't yet, and that is waited for.
    closing: async () => { window.dispatchEvent(new Event('beforeunload')); await Promise.allSettled([...under]); await call('close-now'); },
  }) });

  ((require) => { PRELOAD })(() => electron);
})();
