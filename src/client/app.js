// 冷启入口：首屏只拉当日简报；离线填报与合流逻辑（session + 两套策略）按需动态 import，
// 不进入冷启首包，从而把进站载荷压在 126 KB 红线以内。
const statusEl = document.querySelector('#net-status');
const tbody = document.querySelector('#briefing-table tbody');
const placeholder = document.querySelector('#offline-placeholder');
const panel = document.querySelector('#offline-panel');
const badge = document.querySelector('#queue-badge');
const snapPre = document.querySelector('#snapshot pre');

async function loadBriefing() {
  const res = await fetch('/api/briefing');
  const { items } = await res.json();
  tbody.innerHTML = items
    .map(
      (it) => `<tr>
        <td>${it.pastureId}</td><td>${it.name}</td><td>${it.banner}</td>
        <td class="${it.gateOpen ? 'gate-open' : 'gate-closed'}">${it.gateOpen ? '敞开' : '闭合'}</td>
        <td>${it.householdCount}</td><td>${it.cattleTotal}</td>
      </tr>`,
    )
    .join('');
}

function refreshBadge(session) {
  const pending = session.pending();
  badge.textContent = `待发队列 ${pending} 笔`;
  if (pending === 0) badge.style.color = '#2f6b3f';
}

// 展开面板时才按需拉取合流逻辑（代码分割点）
document.querySelector('#load-offline').addEventListener('click', async () => {
  const [{ bootstrapOffline }] = await Promise.all([
    import('./lib/bootstrap.js'),
  ]);
  placeholder.hidden = true;
  panel.hidden = false;
  const session = await bootstrapOffline({
    onQueue: () => refreshBadge(session),
    onSnapshot: (snap) => {
      snapPre.textContent = JSON.stringify(snap, null, 2);
      refreshBadge(session);
    },
    onNet: (online) => {
      statusEl.textContent = online ? '联网中' : '断网暂存';
      statusEl.classList.toggle('offline', !online);
    },
  });
  refreshBadge(session);
});

loadBriefing().catch((err) => {
  tbody.innerHTML = `<tr><td colspan="6">简报加载失败：${err.message}</td></tr>`;
});
