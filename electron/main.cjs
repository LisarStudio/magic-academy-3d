'use strict';

const { app, BrowserWindow, dialog, protocol, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const APP_NAME = 'Wukong - Los Sellos del Reino Celestial';
const APP_ORIGIN = 'wukong://game';
const BASE_PATH = '/magic-academy-3d/';
const MIME_TYPES = {
  '.avif': 'image/avif', '.css': 'text/css; charset=utf-8', '.fbx': 'application/octet-stream',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.ktx2': 'image/ktx2', '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.otf': 'font/otf', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.wav': 'audio/wav',
  '.webm': 'video/webm', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2',
};
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

protocol.registerSchemesAsPrivileged([{
  scheme: 'wukong',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
    codeCache: true,
  },
}]);

app.setName(APP_NAME);
// On Windows hybrid-graphics laptops, Electron may otherwise select the
// integrated adapter despite WebGL's powerPreference hint. Ask Windows/ANGLE
// for the high-performance adapter before Chromium initializes WebGL.
if (process.platform === 'win32') app.commandLine.appendSwitch('force_high_performance_gpu');
const platformSaveFolder = process.platform === 'darwin'
  ? 'Wukong macOS'
  : process.platform === 'win32' ? 'Wukong Windows' : 'Wukong Linux';
// Test/audit runs can isolate Chromium's Local Storage as well as its profile;
// production leaves this unset and keeps the existing save location.
const auditUserDataPath = process.env.WUKONG_AUDIT_USER_DATA;
const persistentDataPath = auditUserDataPath
  ? path.resolve(auditUserDataPath)
  : path.join(app.getPath('appData'), 'Lisar Studio', platformSaveFolder);
fs.mkdirSync(persistentDataPath, { recursive: true });
app.setPath('userData', persistentDataPath);
if (process.platform === 'win32') app.setAppUserModelId('com.lisarstudio.wukong');

// Allow isolated release/audit builds to be exercised without replacing the
// user's current dist-desktop folder. Production packages leave this unset.
const rendererRoot = path.resolve(process.env.WUKONG_RENDERER_ROOT || path.resolve(__dirname, '..', 'dist-desktop'));
let mainWindow = null;

function response(status, body, headers = {}) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers } });
}

function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size <= 0) return false;
  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!suffixLength) return false;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return false;
  return { start, end: Math.min(end, size - 1) };
}

async function serveBundledFile(request) {
  const url = new URL(request.url);
  if (url.hostname !== 'game' || !url.pathname.startsWith(BASE_PATH)) return response(404, 'Not found');
  if (request.method !== 'GET' && request.method !== 'HEAD') return response(405, 'Method not allowed', { Allow: 'GET, HEAD' });

  let relativePath;
  try {
    relativePath = decodeURIComponent(url.pathname.slice(BASE_PATH.length));
  } catch {
    return response(400, 'Invalid path');
  }
  if (!relativePath) relativePath = 'index.html';
  const requestedPath = path.resolve(rendererRoot, relativePath);
  const pathFromRoot = path.relative(rendererRoot, requestedPath);
  if (pathFromRoot === '..' || pathFromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(pathFromRoot)) {
    return response(403, 'Forbidden');
  }

  let filePath = requestedPath;
  try {
    const info = await fs.promises.stat(filePath);
    if (info.isDirectory()) filePath = path.join(filePath, 'index.html');
  } catch {
    return response(404, 'Not found');
  }

  let info;
  try { info = await fs.promises.stat(filePath); } catch { return response(404, 'Not found'); }
  if (!info.isFile()) return response(404, 'Not found');
  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const headers = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': path.extname(filePath).toLowerCase() === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
    'Content-Type': contentType,
    'Content-Security-Policy': path.extname(filePath).toLowerCase() === '.html' ? CSP : "default-src 'none'; style-src 'unsafe-inline'",
    'X-Content-Type-Options': 'nosniff',
  };

  if (request.method === 'HEAD') {
    headers['Content-Length'] = String(info.size);
    return new Response(null, { status: 200, headers });
  }

  const range = parseRange(request.headers.get('range'), info.size);
  if (range === false) return response(416, 'Range not satisfiable', { 'Content-Range': `bytes */${info.size}` });
  if (range) {
    headers['Content-Length'] = String(range.end - range.start + 1);
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${info.size}`;
    const stream = fs.createReadStream(filePath, range);
    return new Response(Readable.toWeb(stream), { status: 206, headers });
  }

  headers['Content-Length'] = String(info.size);
  return new Response(Readable.toWeb(fs.createReadStream(filePath)), { status: 200, headers });
}

function isAllowedAppUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'wukong:' && url.hostname === 'game' && url.pathname.startsWith(BASE_PATH);
  } catch {
    return false;
  }
}

function isAllowedPointerLockUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'wukong:' && url.hostname === 'game'
      && (url.pathname === '/' || url.pathname.startsWith(BASE_PATH));
  } catch {
    return false;
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'build-resources', process.platform === 'darwin' ? 'wukong-app-icon.icns' : 'wukong.ico'),
    show: false,
    fullscreen: true,
    autoHideMenuBar: true,
    backgroundColor: '#050310',
    minWidth: 1024,
    minHeight: 640,
    webPreferences: {
      partition: 'persist:wukong-desktop',
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  mainWindow.setMenu(null);

  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedAppUrl(targetUrl)) event.preventDefault();
  });
  contents.on('will-redirect', (event, targetUrl) => {
    if (!isAllowedAppUrl(targetUrl)) event.preventDefault();
  });
  contents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.key === 'F11' || (input.alt && input.key === 'Enter'))) {
      event.preventDefault();
      mainWindow?.setFullScreen(!mainWindow.isFullScreen());
    }
  });
  contents.on('render-process-gone', (_event, details) => {
    console.error('[Wukong Desktop] Renderer process stopped:', details.reason);
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(`${APP_ORIGIN}${BASE_PATH}`).catch((error) => {
    console.error('[Wukong Desktop] Could not open bundled game.', error);
    dialog.showErrorBox('No se pudo iniciar Wukong', 'No se pudieron abrir los recursos locales del juego. Reinstala la aplicación y vuelve a intentarlo.');
    app.quit();
  });
}

const hasSingleInstance = app.requestSingleInstanceLock();
if (!hasSingleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    const desktopSession = session.fromPartition('persist:wukong-desktop');
    desktopSession.protocol.handle('wukong', serveBundledFile);
    // Pointer Lock is required for uncapped relative camera movement. Keep all
    // other browser permissions denied, and grant this one only to our game.
    desktopSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const requestingUrl = details?.requestingUrl || contents.getURL();
      callback(permission === 'pointerLock' && isAllowedPointerLockUrl(requestingUrl));
    });
    desktopSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
      const requestingUrl = details?.requestingUrl || requestingOrigin || contents?.getURL() || '';
      return permission === 'pointerLock' && isAllowedPointerLockUrl(requestingUrl);
    });
    createMainWindow();
  }).catch((error) => {
    console.error('[Wukong Desktop] Startup failed.', error);
    dialog.showErrorBox('No se pudo iniciar Wukong', 'La aplicación no pudo preparar su perfil local.');
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
