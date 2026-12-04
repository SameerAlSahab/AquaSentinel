// Thin fetch wrapper + operator identity (kept in localStorage when available).

const store = {
  get(key, fallback) {
    try { const v = window.localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; }
  },
  set(key, value) {
    try { window.localStorage.setItem(key, value); } catch { /* storage unavailable: keep in memory */ }
    memory[key] = value;
  },
};
const memory = {};

export const identity = {
  get actor() { return memory.aqs_actor ?? store.get('aqs_actor', 'Coordinator (demo)'); },
  set actor(v) { store.set('aqs_actor', v); },
  get role() { return memory.aqs_role ?? store.get('aqs_role', 'coordinator'); },
  set role(v) { store.set('aqs_role', v); },
  get token() { return memory.aqs_token ?? store.get('aqs_token', ''); },
  set token(v) { store.set('aqs_token', v); },
};

export class ApiError extends Error {
  constructor(status, message, body) { super(message); this.status = status; this.body = body; }
}

async function request(method, path, body, isForm = false) {
  const headers = {};
  if (identity.token) headers['X-Admin-Token'] = identity.token;
  let payload;
  if (body !== undefined && !isForm) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  if (isForm) payload = body;
  let res;
  try {
    res = await fetch(path, { method, headers, body: payload });
  } catch (err) {
    throw new ApiError(0, 'API unreachable – is the server running?', null);
  }
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.detail || data.error)) || `HTTP ${res.status}`;
    throw new ApiError(res.status, typeof msg === 'string' ? msg : JSON.stringify(msg), data);
  }
  return data;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b = {}) => request('POST', p, b),
  upload: (p, formData) => request('POST', p, formData, true),
};
