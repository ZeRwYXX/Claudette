/**
 * preload.js — Pont sécurisé main ↔ renderer (contextIsolation + sandbox).
 * Le renderer n'a accès à Node/au système QUE via cet objet `window.api`.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('api', {
  i18n: {
    get: () => { try { return ipcRenderer.sendSync('i18n:get'); } catch { return { lang: 'en', dict: {} }; } }
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch),
    reset: () => invoke('settings:reset'),
    open: (section) => invoke('settings:open', section),
    onChange: (cb) => on('settings:changed', cb),
    onSection: (cb) => on('settings:section', cb)
  },
  ollama: {
    status: () => invoke('ollama:status'),
    pull: (name) => invoke('ollama:pull', name),
    chat: (req) => invoke('ollama:chat', req),
    abort: (id) => invoke('ollama:abort', id),
    steer: (id, text) => invoke('ollama:steer', id, text),
    pause: (id, on) => invoke('ollama:pause', id, on),
    start: () => invoke('ollama:start'),
    install: () => invoke('ollama:install'),
    onStatus: (cb) => on('ollama:status', cb),
    onPull: (cb) => on('ollama:pull', cb),
    onChunk: (cb) => on('ollama:chunk', cb)
  },
  checkpoints: {
    list: (id) => invoke('checkpoint:list', id),
    restore: (id) => invoke('checkpoint:restore', id)
  },
  preview: {
    open: (target) => invoke('preview:open', target),
    bounds: (r) => invoke('preview:bounds', r),
    nav: (action) => invoke('preview:nav', action),
    state: () => invoke('preview:state'),
    onState: (cb) => on('preview:state', cb),
    onShow: (cb) => on('preview:show', cb)
  },
  pc: {
    displays: () => invoke('pc:displays'),
    test: () => invoke('pc:test')
  },
  usage: {
    summary: () => invoke('usage:summary')
  },
  fivem: {
    status: () => invoke('fivem:status')
  },
  agent: {
    reply: (id, decision) => invoke('agent:reply', id, decision),
    onConfirm: (cb) => on('agent:confirm', cb),
    knowledge: () => invoke('knowledge:info')
  },
  ps: {
    check: (command) => invoke('ps:check', command),
    run: (req) => invoke('ps:run', req),
    kill: (id) => invoke('ps:kill', id),
    onData: (cb) => on('ps:data', cb)
  },
  drive: {
    status: () => invoke('drive:status'),
    mount: () => invoke('drive:mount'),
    unmount: () => invoke('drive:unmount'),
    onStatus: (cb) => on('drive:status', cb)
  },
  files: {
    roots: () => invoke('files:roots'),
    list: (dir) => invoke('files:list', dir),
    find: (q) => invoke('files:find', q),
    read: (p) => invoke('files:read', p),
    write: (p, content) => invoke('files:write', p, content),
    pickAttach: () => invoke('files:pickAttach'),
    saveUpload: (name, bytes) => invoke('files:saveUpload', name, bytes),
    attachPath: (p) => invoke('files:attachPath', p),
    pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
    saveAs: (content, suggestedName) => invoke('files:saveAs', content, suggestedName),
    openExternal: (p) => invoke('files:openExternal', p),
    reveal: (p) => invoke('files:reveal', p)
  },
  procs: {
    list: () => invoke('procs:list'),
    start: (id) => invoke('procs:start', id),
    stop: (id) => invoke('procs:stop', id),
    onEvent: (cb) => on('procs:event', cb)
  },
  sessions: {
    list: () => invoke('sessions:list'),
    get: (id) => invoke('sessions:get', id),
    save: (s) => invoke('sessions:save', s),
    remove: (id) => invoke('sessions:remove', id)
  },
  report: { send: (opts) => invoke('report:send', opts) },
  atelier: { export: (opts) => invoke('atelier:export', opts) },
  win: {
    control: (action) => invoke('win:control', action),
    onState: (cb) => on('win:state', cb)
  },
  prereq: {
    status: () => invoke('prereq:status'),
    acceptPymateria: () => invoke('prereq:acceptPymateria'),
    retry: () => invoke('prereq:retry'),
    onStatus: (cb) => on('prereq:status', cb)
  },
  remote: {
    info: () => invoke('remote:info'),
    notify: (n) => invoke('remote:notify', n),
    newPin: () => invoke('remote:newPin'),
    revoke: () => invoke('remote:revoke'),
    removeDevice: (id) => invoke('remote:removeDevice', id),
    renameDevice: (id, name) => invoke('remote:renameDevice', id, name),
    onReq: (cb) => on('remote:req', cb),
    reply: (payload) => invoke('remote:reply', payload)
  },
  moe: {
    catalog: () => invoke('moe:catalog'),
    install: (id) => invoke('moe:install', id),
    cancel: (id) => invoke('moe:cancel', id),
    onProgress: (cb) => on('moe:progress', cb)
  },
  setup: {
    hardware: () => invoke('setup:hardware'),
    disks: () => invoke('setup:disks'),
    setModelsDir: (kind, drive) => invoke('setup:setModelsDir', { kind, drive }),
    openWizard: () => invoke('setup:open'),
    onOpen: (cb) => on('setup:open', cb)
  },
  assistants: {
    list: () => invoke('assistants:list'),
    save: (a) => invoke('assistants:save', a),
    remove: (id) => invoke('assistants:remove', id),
    reset: (id) => invoke('assistants:reset', id)
  },
  snippets: {
    list: () => invoke('snippets:list'),
    save: (s) => invoke('snippets:save', s),
    remove: (id) => invoke('snippets:remove', id)
  },
  web: {
    search: (q) => invoke('web:search', q),
    fetch: (url) => invoke('web:fetch', url),
    github: (url) => invoke('web:github', url),
    githubZip: (url) => invoke('web:githubZip', url)
  },
  browser: {
    state: () => invoke('browser:state'),
    open: (url) => invoke('browser:open', url),
    screenshot: () => invoke('browser:screenshot'),
    run: (steps) => invoke('browser:run', steps),
    close: () => invoke('browser:close'),
    installEmbedded: () => invoke('browser:installEmbedded'),
    embeddedPath: () => invoke('browser:embeddedPath'),
    onProgress: (cb) => on('browser:progress', cb)
  },
  net: {
    info: () => invoke('net:info')
  },
  logs: {
    history: () => invoke('logs:history'),
    openFolder: () => invoke('logs:openFolder'),
    onEntry: (cb) => on('log:entry', cb)
  },
  system: {
    info: () => invoke('system:info'),
    relaunchAdmin: () => invoke('system:relaunchAdmin'),
    pickFolder: (title) => invoke('system:pickFolder', title),
    pickFile: (title) => invoke('system:pickFile', title)
  }
});
