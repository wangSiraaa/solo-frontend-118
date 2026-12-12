// 浏览器侧 API 封装：真实 fetch；离线时抛错交由会话层扣留到本地积压队列。
export function createBrowserApi(baseUrl = '') {
  async function postOps(reportId, ops) {
    const res = await fetch(`${baseUrl}/api/reports/${reportId}/ops`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ops }),
    });
    if (!res.ok) throw new Error(`补报失败：${res.status}`);
    return res.json();
  }
  return {
    postOps,
    async getReport(reportId) {
      const res = await fetch(`${baseUrl}/api/reports/${reportId}`);
      return res.ok ? res.json() : null;
    },
    getCachedSnapshot() {
      return null; // 浏览器实时拉取，测试环境另给带缓存的实现
    },
  };
}
