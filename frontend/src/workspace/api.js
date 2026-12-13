export function createApi({ fetch, tr }) {
  return async function api(path, options = {}) {
    const init = { method: options.method || 'GET', headers: {} };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    const caller = options.signal;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (caller?.aborted) {
      cancel();
      throw controller.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    caller?.addEventListener('abort', cancel, { once: true });
    const deadline = options.timeoutMs ?? (init.method === 'GET' ? 30000 : 120000);
    let timedOut = false;
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      cancel();
    }, deadline);
    try {
      return await request(path, { ...init, signal: controller.signal });
    } catch (error) {
      if (timedOut) {
        const message = init.method === 'GET' ? '请求超时，请重试' : '请求超时，请先确认操作结果再重试';
        throw Object.assign(new Error(tr(message)), { name: 'TimeoutError', code: 'request_timeout' });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener('abort', cancel);
    }
  };

  async function request(path, init) {
    let response;
    try {
      response = await fetch('/api' + path, init);
    } catch (error) {
      if (!init.signal.aborted && error.name !== 'AbortError') error.networkFailure = true;
      throw error;
    }
    const { status, ok } = response;
    if (status === 204) return null;
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (init.signal.aborted || error.name === 'AbortError') throw error;
      if (ok) throw Object.assign(new Error(tr('服务器响应格式无效')), { status, code: 'invalid_response' });
    }
    if (ok) return data;
    const { code, error } = data || {};
    const message = code && error ? tr(error) : error || tr('请求失败 ') + status;
    throw Object.assign(new Error(message), { status, code });
  }
}
