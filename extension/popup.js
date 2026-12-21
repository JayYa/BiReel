import { SYNC_NOW_MESSAGE, SYNC_RECORD_KEY } from './cookieSync.js';

function findElements() {
  const status = document.getElementById('status');
  const detail = document.getElementById('detail');
  const button = document.querySelector('button');
  if (!status || !detail || !button) {
    throw new Error('popup.html is missing its status elements');
  }
  return { status, detail, button };
}

const { status, detail, button } = findElements();

function render(record) {
  if (!record) {
    status.textContent = '尚未同步';
    status.className = '';
    detail.textContent = '';
    return;
  }
  const at = new Date(record.at).toLocaleString();
  if (record.ok) {
    status.textContent = record.cookieCount > 0 ? `已同步 ${record.cookieCount} 个 Cookie` : '已同步：未登录 YouTube';
    status.className = '';
  } else {
    status.textContent = `同步失败：${record.error}`;
    status.className = 'failed';
  }
  detail.textContent = `最近一次：${at}`;
}

chrome.storage.local.onChanged.addListener((changes) => {
  if (SYNC_RECORD_KEY in changes) {
    render(changes[SYNC_RECORD_KEY].newValue);
  }
});

async function syncNow() {
  button.disabled = true;
  button.textContent = '同步中…';
  try {
    render(await chrome.runtime.sendMessage({ type: SYNC_NOW_MESSAGE }));
  } catch {
    status.textContent = '同步失败：扩展后台未响应';
    status.className = 'failed';
  } finally {
    button.disabled = false;
    button.textContent = '立即同步';
  }
}

button.addEventListener('click', () => {
  syncNow().catch(() => undefined);
});

const stored = await chrome.storage.local.get(SYNC_RECORD_KEY);
render(stored[SYNC_RECORD_KEY]);
