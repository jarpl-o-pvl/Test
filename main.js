/* NanoVPN Client (Electron) - UI + управление sing-box
   Требуется: разместить sing-box бинарники в ./sing-box
*/
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const Store = require('electron-store');

const store = new Store({ name: 'nanovpn' });

let mainWindow = null;
let singBoxProc = null;
let lastConfigPath = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 720,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function normalizeLine(s) {
  return (s || '').trim().replace(/\s+/g, ' ');
}

function inferUriScheme(uri) {
  const u = normalizeLine(uri);
  const m = u.match(/^([a-zA-Z0-9+.-]+):\/\//);
  return m ? m[1].toLowerCase() : null;
}

function decodeMaybeB64(s) {
  // В URI ss:// часто base64 url-safe
  const x = (s || '').trim();
  if (!x) return '';
  const normalized = x.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 ? '='.repeat(4 - (normalized.length % 4)) : '';
  return Buffer.from(normalized + pad, 'base64').toString('utf8');
}

function parseSsFromUri(uri) {
  const raw = normalizeLine(uri);
  // Частые варианты:
  // 1) ss://BASE64#tag
  // 2) ss://BASE64 (без #)
  // 3) ss://method:password@host:port#tag
  // 4) ss://method:password@host:port (без #)
  const u = raw;

  const scheme = inferUriScheme(u);
  if (scheme !== 'ss') throw new Error('Внутренняя ошибка: ожидался ss URI');

  // try base64 form
  const base64Part = u.replace(/^ss:\/\//i, '');
  const beforeHash = base64Part.split('#')[0];

  // If looks like method:password@host:port => treat as non-b64
  if (/^[^:@]+:[^@]+@[^:]+:\d+/.test(beforeHash)) {
    const m = beforeHash.match(/^([^:]+):([^@]+)@([^:/?#]+):(\d+)(\/?.*)?$/i);
    if (!m) throw new Error('Некорректный ss URI.');
    return {
      scheme: 'ss',
      method: decodeURIComponent(m[1]),
      password: decodeURIComponent(m[2]),
      host: m[3],
      port: Number(m[4])
    };
  }

  let decoded = '';
  try {
    decoded = decodeMaybeB64(beforeHash);
  } catch {
    decoded = '';
  }
  if (!decoded) throw new Error('Некорректный ss URI (не удалось декодировать base64).');

  // decoded: method:password@host:port
  const m = decoded.match(/^([^:]+):([^@]+)@([^:/?#]+):(\d+)(\/?.*)?$/i);
  if (!m) throw new Error('Некорректные данные в ss base64.');
  return {
    scheme: 'ss',
    method: m[1],
    password: m[2],
    host: m[3],
    port: Number(m[4])
  };
}

function parseBasicFromUri(uri) {
  const scheme = inferUriScheme(uri);
  const raw = normalizeLine(uri);

  if (!scheme) throw new Error('Не удалось определить схему URI (пример: vless://, trojan://, ss://).');

  if (scheme === 'vless') {
    const m = raw.match(/^vless:\/\/([^@]+)@([^:/?#]+):(\d+)(\/?.*)?$/i);
    if (!m) throw new Error('Некорректный vless URI.');
    return {
      scheme: 'vless',
      uuid: decodeURIComponent(m[1]),
      host: m[2],
      port: Number(m[3])
    };
  }

  if (scheme === 'trojan') {
    const m = raw.match(/^trojan:\/\/([^@]+)@([^:/?#]+):(\d+)(\/?.*)?$/i);
    if (!m) throw new Error('Некорректный trojan URI.');
    return {
      scheme: 'trojan',
      password: decodeURIComponent(m[1]),
      host: m[2],
      port: Number(m[3])
    };
  }

  if (scheme === 'ss') {
    return parseSsFromUri(raw);
  }

  throw new Error(`Схема URI "${scheme}" пока не поддерживается.`);
}

function safeId(name) {
  return String(name).replace(/[^\w.-]+/g, '_').slice(0, 80);
}

function guessProfileNameFromUri(uri, parsed) {
  const shortHost = parsed.host ? String(parsed.host) : '';
  if (parsed.scheme === 'vless') return `vless ${shortHost}:${parsed.port}`;
  if (parsed.scheme === 'trojan') return `trojan ${shortHost}:${parsed.port}`;
  if (parsed.scheme === 'ss') return `ss ${parsed.method} ${shortHost}:${parsed.port}`;
  return `profile ${shortHost}:${parsed.port}`;
}

/**
 * Формируем sing-box config "минимально необходимое".
 * Важно: sing-box варианты конфигов немного отличаются по версиям.
 * Мы делаем универсальный базовый шаблон: inbound(socks) + routing all to outbounds.
 */
function buildSingBoxConfigForProfile(profile) {
  // profile: stored with scheme + fields
  const out = (() => {
    if (profile.scheme === 'vless') {
      return {
        type: 'vless',
        tag: 'out-vless',
        server: profile.host,
        server_port: profile.port,
        uuid: profile.uuid,
        tls: profile.tls || undefined,
        // sing-box может игнорировать нераспознанные поля
      };
    }
    if (profile.scheme === 'trojan') {
      return {
        type: 'trojan',
        tag: 'out-trojan',
        server: profile.host,
        server_port
