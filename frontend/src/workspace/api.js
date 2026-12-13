export function createApi({ fetch, tr }) {
  return async function api(path, options = {}) {
    const init = { method: options.method || 'GET', headers: {} };
    if (options.signal) init.signal = options.signal;
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch('/api' + path, init);
    } catch (error) {
      if (error.name !== 'AbortError') error.networkFailure = true;
      throw error;
    }
    const { status, ok } = response;
    if (status === 204) return null;
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (ok) throw Object.assign(new Error(tr('服务器响应格式无效')), { status, code: 'invalid_response' });
    }
    if (ok) return data;
    const { code, error } = data || {};
    const message = code && error ? tr(error) : error || tr('请求失败 ') + status;
    throw Object.assign(new Error(message), { status, code });
  };
}
