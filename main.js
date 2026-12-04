const { app, BrowserWindow, WebContentsView, ipcMain, Menu, clipboard, nativeTheme, session } = require('electron');
const path = require('path');
const fs = require('fs');

const TAB_H = 44;   // высота полосы вкладок (должна совпадать с CSS в ui.html)
const TOOL_H = 48;  // высота панели адреса (должна совпадать с CSS)
const PARTITION = 'persist:orbis';

// ---------- настройки ----------
const DEFAULTS = {
  theme: 'dark',                 // system | dark | amoled | light
  accent: '#9b7bff',
  searchUrl: 'https://www.google.com/search?q=',
  home: '',                      // пусто = стартовая страница Orbis
  shortcuts: [
    { name: 'Google', url: 'https://www.google.com' },
    { name: 'YouTube', url: 'https://www.youtube.com' },
    { name: 'Discord', url: 'https://discord.com/app' },
  ],
};
let settings = { ...DEFAULTS };
let settingsFile = '';

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings = { ...DEFAULTS, ...raw };
  } catch (e) {
    settings = { ...DEFAULTS };
  }
}
function saveSettings() {
  try { fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch (e) { /* ignore */ }
}

// ---------- вкладки ----------
let win = null;
let tabs = [];
let activeId = null;
let nextId = 1;
let overlay = false; // true, когда в интерфейсе открыто меню или настройки: страницу временно прячем

const active = () => tabs.find((t) => t.id === activeId);

function toUrl(input) {
  const s = String(input || '').trim();
  if (!s) return 'https://www.google.com';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(s)) return 'http://' + s;
  if (!/\s/.test(s) && s.includes('.')) return 'https://' + s;
  return settings.searchUrl + encodeURIComponent(s);
}

function newTab(url) {
  const tab = {
    id: nextId++, view: null, home: true,
    title: 'Новая вкладка', url: '', favicon: '',
    loading: false, canBack: false, canForward: false,
  };
  tabs.push(tab);
  activeId = tab.id;
  if (url) navigate(tab, url);
  else sync();
  return tab;
}

function refreshNav(tab) {
  if (!tab.view) return;
  const h = tab.view.webContents.navigationHistory;
  tab.canBack = h.canGoBack();
  tab.canForward = h.canGoForward();
}

function createView(tab) {
  const view = new WebContentsView({
    webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true },
  });
  const wc = view.webContents;

  wc.setWindowOpenHandler(({ url }) => { newTab(url); return { action: 'deny' }; });
  wc.on('page-title-updated', (e, title) => { tab.title = title; sync(); });
  wc.on('page-favicon-updated', (e, favs) => { tab.favicon = (favs && favs[0]) || ''; sync(); });
  wc.on('did-start-loading', () => { tab.loading = true; sync(); });
  wc.on('did-stop-loading', () => { tab.loading = false; refreshNav(tab); sync(); });
  wc.on('did-navigate', (e, url) => { tab.url = url; refreshNav(tab); sync(); });
  wc.on('did-navigate-in-page', (e, url, isMain) => {
    if (isMain) { tab.url = url; refreshNav(tab); sync(); }
  });
  wc.on('context-menu', (e, p) => {
    const items = [];
    if (p.linkURL) {
      items.push(
        { label: 'Открыть в новой вкладке', click: () => newTab(p.linkURL) },
        { label: 'Копировать адрес ссылки', click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.isEditable) {
      items.push({ role: 'cut', label: 'Вырезать' }, { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' }, { role: 'selectAll', label: 'Выделить всё' });
    } else if (p.selectionText) {
      items.push({ role: 'copy', label: 'Копировать' });
    }
    items.push(
      { type: 'separator' },
      { label: 'Назад', enabled: tab.canBack, click: () => wc.navigationHistory.goBack() },
      { label: 'Вперёд', enabled: tab.canForward, click: () => wc.navigationHistory.goForward() },
      { label: 'Обновить', click: () => wc.reload() },
      { type: 'separator' },
      { label: 'Просмотреть код', click: () => wc.inspectElement(p.x, p.y) },
    );
    if (win) Menu.buildFromTemplate(items).popup({ window: win });
  });
  tab.view = view;
}

function navigate(tab, input) {
  const url = toUrl(input);
  tab.home = false;
  tab.url = url;
  if (!tab.view) createView(tab);
  tab.view.webContents.loadURL(url).catch(() => {});
  sync();
}

function goHome(tab) {
  if (!settings.home.trim()) { tab.home = true; sync(); }
  else navigate(tab, settings.home);
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const t = tabs[i];
  if (t.view) {
    if (win && win.contentView.children.includes(t.view)) win.contentView.removeChildView(t.view);
    try { t.view.webContents.close(); } catch (e) { /* ignore */ }
  }
  tabs.splice(i, 1);
  if (tabs.length === 0) { newTab(); return; }
  if (activeId === id) activeId = tabs[Math.min(i, tabs.length - 1)].id;
  sync();
}

function switchTab(id) {
  if (tabs.some((t) => t.id === id)) { activeId = id; sync(); }
}

function layout() {
  if (!win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  for (const t of tabs) {
    if (!t.view) continue;
    const show = t.id === activeId && !t.home && !overlay;
    const attached = win.contentView.children.includes(t.view);
    if (show) {
      if (!attached) win.contentView.addChildView(t.view);
      const top = TAB_H + TOOL_H;
      t.view.setBounds({ x: 0, y: top, width: w, height: Math.max(0, h - top) });
    } else if (attached) {
      win.contentView.removeChildView(t.view);
    }
  }
}

function sync() {
  layout();
  if (!win || win.isDestroyed()) return;
  win.webContents.send('state', {
    activeId,
    tabs: tabs.map((t) => ({
      id: t.id,
      title: t.home ? 'Новая вкладка' : (t.title || t.url),
      url: t.home ? '' : t.url,
      favicon: t.home ? '' : t.favicon,
      loading: t.loading, canBack: t.canBack, canForward: t.canForward, home: t.home,
    })),
  });
}

function nav(kind) {
  const t = active();
  if (!t) return;
  if (kind === 'home') { goHome(t); return; }
  if (kind === 'forward' && t.home && t.view) { t.home = false; sync(); return; }
  if (!t.view) return;
  const wc = t.view.webContents;
  if (kind === 'back') {
    if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else { t.home = true; sync(); }
  } else if (kind === 'forward') {
    if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  } else if (kind === 'reload') {
    wc.reload();
  } else if (kind === 'stop') {
    wc.stop();
  }
}

// ---------- окно ----------
function isDark() {
  return settings.theme === 'system' ? nativeTheme.shouldUseDarkColors : settings.theme !== 'light';
}
function barColor() {
  return settings.theme === 'amoled' ? '#000000' : (isDark() ? '#0e0e14' : '#f6f5fb');
}
function applyOverlayTheme() {
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(barColor());
  try {
    win.setTitleBarOverlay({ color: barColor(), symbolColor: isDark() ? '#e6e3f5' : '#15141c', height: TAB_H });
  } catch (e) { /* ignore */ }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 720, minHeight: 480,
    title: 'Orbis',
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: barColor(),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: barColor(), symbolColor: isDark() ? '#e6e3f5' : '#15141c', height: TAB_H },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'ui.html'));
  win.on('resize', layout);
  win.on('closed', () => { win = null; });
}

function buildMenu() {
  const reload = () => nav('reload');
  const zoomBy = (d) => {
    const t = active();
    if (t && t.view) { const wc = t.view.webContents; wc.setZoomLevel(d === 0 ? 0 : wc.getZoomLevel() + d); }
  };
  const cycle = (d) => {
    if (!tabs.length) return;
    const i = tabs.findIndex((t) => t.id === activeId);
    switchTab(tabs[(i + d + tabs.length) % tabs.length].id);
  };
  const template = [{
    label: 'Orbis',
    submenu: [
      { label: 'Новая вкладка', accelerator: 'CmdOrCtrl+T', click: () => newTab() },
      { label: 'Закрыть вкладку', accelerator: 'CmdOrCtrl+W', click: () => { if (activeId) closeTab(activeId); } },
      { label: 'Адресная строка', accelerator: 'CmdOrCtrl+L', click: () => { if (win) win.webContents.send('focus-address'); } },
      { label: 'Адресная строка (F6)', accelerator: 'F6', visible: false, click: () => { if (win) win.webContents.send('focus-address'); } },
      { label: 'Обновить', accelerator: 'CmdOrCtrl+R', click: reload },
      { label: 'Обновить (F5)', accelerator: 'F5', visible: false, click: reload },
      { label: 'Назад', accelerator: 'Alt+Left', click: () => nav('back') },
      { label: 'Вперёд', accelerator: 'Alt+Right', click: () => nav('forward') },
      { label: 'Следующая вкладка', accelerator: 'Ctrl+Tab', click: () => cycle(1) },
      { label: 'Предыдущая вкладка', accelerator: 'Ctrl+Shift+Tab', click: () => cycle(-1) },
      { label: 'Увеличить', accelerator: 'CmdOrCtrl+=', click: () => zoomBy(0.5) },
      { label: 'Увеличить (+)', accelerator: 'CmdOrCtrl+Plus', visible: false, click: () => zoomBy(0.5) },
      { label: 'Уменьшить', accelerator: 'CmdOrCtrl+-', click: () => zoomBy(-0.5) },
      { label: 'Сбросить масштаб', accelerator: 'CmdOrCtrl+0', click: () => zoomBy(0) },
      { label: 'Инструменты разработчика', accelerator: 'F12', click: () => { const t = active(); if (t && t.view) t.view.webContents.openDevTools({ mode: 'detach' }); } },
    ],
  }];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- связь с интерфейсом ----------
ipcMain.on('ui:ready', () => {
  sync();
  if (win) win.webContents.send('settings', settings);
});
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (e, patch) => {
  settings = { ...settings, ...patch };
  saveSettings();
  applyOverlayTheme();
  return settings;
});
ipcMain.on('tab:new', (e, url) => newTab(url));
ipcMain.on('tab:close', (e, id) => closeTab(id));
ipcMain.on('tab:switch', (e, id) => switchTab(id));
ipcMain.on('tab:go', (e, { id, input }) => {
  const t = tabs.find((x) => x.id === id);
  if (t) navigate(t, input);
});
ipcMain.on('nav', (e, kind) => nav(kind));
ipcMain.on('zoom', (e, kind) => {
  const t = active();
  if (!t || !t.view) return;
  const wc = t.view.webContents;
  wc.setZoomLevel(kind === 'in' ? wc.getZoomLevel() + 0.5 : kind === 'out' ? wc.getZoomLevel() - 0.5 : 0);
});
ipcMain.on('devtools', () => {
  const t = active();
  if (t && t.view) t.view.webContents.openDevTools({ mode: 'detach' });
});
ipcMain.on('overlay', async (e, v) => {
  const on = !!v;
  if (on && !overlay) {
    // Снимок страницы, чтобы под меню/настройками не было пустоты, пока страница спрятана.
    const t = active();
    if (t && t.view && !t.home && win) {
      try {
        const img = await t.view.webContents.capturePage();
        win.webContents.send('snapshot', img.toDataURL());
      } catch (err) { /* ignore */ }
    }
  }
  overlay = on;
  layout();
  if (!on && win) win.webContents.send('snapshot', '');
});

// ---------- запуск ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      const u = argv.find((a) => /^https?:\/\//i.test(a));
      if (u) newTab(u);
    }
  });
  app.whenReady().then(() => {
    settingsFile = path.join(app.getPath('userData'), 'settings.json');
    loadSettings();
    const ses = session.fromPartition(PARTITION);
    ses.setUserAgent(ses.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\sorbis\/\S+/i, ''));
    createWindow();
    buildMenu();
    nativeTheme.on('updated', applyOverlayTheme);
    const u = process.argv.find((a) => /^https?:\/\//i.test(a));
    newTab(u);
  });
  app.on('window-all-closed', () => app.quit());
}
