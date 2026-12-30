```javascript
/* NanoVPN Client - renderer process UI logic
   Работает через IPC из main.js
*/
const els = {
  statusDot: document.getElementById('statusDot'),
  statusTitle: document.getElementById('statusTitle'),
  statusSub: document.getElementById('statusSub'),
  profilesSelect: document.getElementById('profilesSelect'),
  btnRefresh: document.getElementById('btnRefresh'),
  btnDelete: document.getElementById('btnDelete'),
  uriInput: document.getElementById('uriInput'),
  btnImport: document.getElementById('btnImport'),
  btnConnect: document.getElementById('btnConnect'),
  btnDisconnect: document.getElementById('btnDisconnect'),
  logBox: document.getElementById('logBox'),
  btnClearLog: document.getElementById('btnClearLog'),
  btnOpenData: document.getElementById('btnOpenData')
};

function setStatus(state, title, sub) {
  els.statusDot.classList.remove('dot-on', 'dot-off');
  if (state === 'on') els.statusDot.classList.add('dot-on');
  else els.statusDot.classList.add('dot-off');

  els.statusTitle.textContent = title || (state === 'on' ? 'Подключено' : 'Отключено');
  els.statusSub.textContent = sub || '—';
}

function appendLog(line) {
  const atBottom = els.logBox.scrollHeight - els.logBox.scrollTop - els.logBox.clientHeight < 40;
  const div = document.createElement('div');
  div.textContent = line;
  els.logBox.appendChild(div);
  if (atBottom) els.logBox.scrollTop = els.logBox.scrollHeight;
}

function clearLog() {
  els.logBox.innerHTML = '';
}

function safeGetSelectedProfileId() {
  const id = els.profilesSelect.value;
  return id || null;
}

function renderProfiles(profiles) {
  const prev = els.profilesSelect.value;
  els.profilesSelect.innerHTML = '';
  for (const p of profiles) {
    const opt = document.createElement('option');
    opt.value = String(p.id);
    opt.textContent = p.name || p.id;
    els.profilesSelect.appendChild(opt);
  }
  // restore selection
  if (prev && profiles.some(x => String(x.id) === prev)) els.profilesSelect.value = prev;
  else if (profiles.length) els.profilesSelect.value = String(profiles[0].id);
}

function refreshProfiles() {
  window.electronAPI.getProfiles().then(renderProfiles);
}

async function importUri() {
  const uri = (els.uriInput.value || '').trim();
  if (!uri) return;

  els.btnImport.disabled = true;
  try {
    const result = await window.electronAPI.importProfileByUri(uri);
    els.uriInput.value = '';
    appendLog(`✅ Imported: ${result.name} (${result.id})`);
    await refreshProfiles();
  } catch (e) {
    appendLog(`❌ Import error: ${e && e.message ? e.message : String(e)}`);
  } finally {
    els.btnImport.disabled = false;
  }
}

async function deleteSelected() {
  const id = safeGetSelectedProfileId();
  if (!id) return;
  const ok = confirm('Удалить выбранный профиль?');
  if (!ok) return;

  try {
    await window.electronAPI.deleteProfile(id);
    appendLog(`🗑️ Deleted profile ${id}`);
    await refreshProfiles();
  } catch (e) {
    appendLog(`❌ Delete error: ${e && e.message ? e.message : String(e)}`);
  }
}

async function connect() {
  const id = safeGetSelectedProfileId();
  if (!id) {
    appendLog('⚠️ Выберите профиль');
    return;
  }
  els.btnConnect.disabled = true;
  try {
    await window.electronAPI.connectToProfile(id);
  } catch (e) {
    appendLog(`❌ Connect error: ${e && e.message ? e.message : String(e)}`);
  } finally {
    els.btnConnect.disabled = false;
  }
}

async function disconnect() {
  try {
    await window.electronAPI.disconnect();
  } catch (e) {
    appendLog(`❌ Disconnect error: ${e && e.message ? e.message : String(e)}`);
  }
}

async function openDataFolder() {
  try {
    await window.electronAPI.openUserData();
  } catch (e) {
    appendLog(`❌ Open data error: ${e && e.message ? e.message : String(e)}`);
  }
}

window.addEventListener('DOMContentLoaded', async () => {
  // IPC channel init (через contextBridge не используем — nodeIntegration true)
  // поэтому electronAPI могут не быть. Обрабатываем оба варианта:
  const ipc = require('electron').ipcRenderer;

  // status from main
  ipc.on('vpn-status', (_evt, payload) => {
    if (!payload) return;
    setStatus(payload.state, payload.title, payload.sub);
    els.btnDisconnect.disabled = payload.state !== 'on';
    els.btnConnect.disabled = payload.state === 'on';
  });

  ipc.on('vpn-log', (_evt, line) => appendLog(line));

  ipc.on('vpn-cleared', () =>
