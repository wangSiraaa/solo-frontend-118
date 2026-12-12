// 离线面板引导：把真实浏览器的 localStorage / BroadcastChannel 注入会话编排，
// 并把左右两窗字段编辑接到同一份共享积压队列。此模块仅在面板展开时才被下载执行。
import { createSession, openTab, edit, reconnectAndFlush, viewOf, pendingCount } from './session.js';
import { loadOutbox } from './storage.js';
import { createBrowserApi } from './api-browser.js';

const REPORT_ID = 'R-DEMO-01';

function browserEnvFactory(tabId) {
  return {
    tabId,
    storage: window.localStorage,
    channel: new BroadcastChannel('grassland-vet'),
    onSnapshot: null, // 由会话开窗时注入本窗快照回填
  };
}

export async function bootstrapOffline({ onQueue, onSnapshot, onNet }) {
  const api = createBrowserApi();
  const storage = window.localStorage;
  const session = createSession({ reportId: REPORT_ID, api, envFactory: browserEnvFactory, storage });
  const left = openTab(session, '左窗');
  const right = openTab(session, '右窗');
  let online = true;

  function bindInputs(tab) {
    document.querySelectorAll('.panel input[data-field]').forEach((input) => {
      input.addEventListener('change', () => {
        const value = input.type === 'number' ? Number(input.value) : input.value;
        edit(session, tab, input.dataset.field, value);
        if (online) reconnectAndFlush(session, 'race').then((snaps) => onSnapshot(snaps.find(Boolean)));
        onQueue();
      });
    });
  }
  bindInputs(left);

  document.querySelector('#btn-offline').addEventListener('click', () => {
    online = !online;
    onNet(online);
  });
  document.querySelector('#btn-flush-leader').addEventListener('click', async () => {
    const snaps = await reconnectAndFlush(session, 'leader');
    onSnapshot(snaps.find(Boolean));
    onQueue();
  });
  document.querySelector('#btn-flush-race').addEventListener('click', async () => {
    const snaps = await reconnectAndFlush(session, 'race');
    onSnapshot(snaps.find(Boolean));
    onQueue();
  });

  // 重载恢复：共享仓若有积压立即反映到徽标
  onQueue();
  if (loadOutbox(storage, REPORT_ID).length > 0) {
    document.querySelector('#snapshot pre').textContent = JSON.stringify(viewOf(session, left), null, 2);
  }
  return {
    pending: () => pendingCount(session),
    view: () => viewOf(session, left),
    tabs: { left, right },
  };
}
