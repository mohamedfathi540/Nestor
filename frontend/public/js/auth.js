// Centralized Frontend Authentication Store & API Client for Nestor
// TODO(security): Per user roadmap specification, JWT is persisted in localStorage
// under "nestor-auth" and attached via Authorization Bearer header. For future
// hardening, consider migrating to HttpOnly + Secure + SameSite cookies with CSRF tokens.

export const AUTH_STORAGE_KEY = 'nestor-auth';
export const LEGACY_STATE_STORAGE_KEY = 'pattern_nest_studio_v3';

export function getAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return { token: null, email: null };
    const parsed = JSON.parse(raw);
    return {
      token: typeof parsed?.token === 'string' && parsed.token ? parsed.token : null,
      email: typeof parsed?.email === 'string' && parsed.email ? parsed.email : null,
    };
  } catch (_) {
    return { token: null, email: null };
  }
}

export function setAuth(token, email) {
  const payload = { token: String(token || ''), email: String(email || '').trim().toLowerCase() };
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload));
  } catch (_) {}
}

export function logout(redirect = false) {
  const current = getAuth();
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
    localStorage.removeItem(LEGACY_STATE_STORAGE_KEY);
    if (current.email) {
      localStorage.removeItem(`nestor_state_${current.email}`);
      localStorage.removeItem(`nestor_ui_session_${current.email}`);
      localStorage.removeItem(`nestor_last_nest_${current.email}`);
      localStorage.removeItem(`nestor_saved_nests_${current.email}`);
    }
  } catch (_) {}
  if (redirect && !window.location.pathname.endsWith('/login.html') && window.location.pathname !== '/login') {
    window.location.replace('/login.html');
  }
}

export function isAuthenticated() {
  return Boolean(getAuth().token);
}

export function getUserStorageKey() {
  const { email } = getAuth();
  return email ? `nestor_state_${email}` : LEGACY_STATE_STORAGE_KEY;
}

export function getUiSessionKey() {
  const { email } = getAuth();
  return email ? `nestor_ui_session_${email}` : 'nestor_ui_session_guest';
}

export function getLastNestKey() {
  const { email } = getAuth();
  return email ? `nestor_last_nest_${email}` : 'nestor_last_nest_guest';
}

export function getSavedNestsKey() {
  const { email } = getAuth();
  return email ? `nestor_saved_nests_${email}` : 'nestor_saved_nests_guest';
}

export function requireAuth() {
  if (!isAuthenticated()) {
    window.location.replace('/login.html');
    return false;
  }
  return true;
}

export function extractErrorMessage(data, fallback = 'Request failed') {
  if (!data) return fallback;
  if (typeof data === 'string') return data;
  if (typeof data.detail === 'string' && data.detail.trim()) return data.detail;
  if (Array.isArray(data.detail) && data.detail.length > 0) {
    const first = data.detail[0];
    if (typeof first === 'string') return first;
    if (first && typeof first.msg === 'string') return first.msg;
  }
  if (typeof data.error === 'string' && data.error.trim()) return data.error;
  if (typeof data.message === 'string' && data.message.trim()) return data.message;
  return fallback;
}

export async function apiFetch(url, options = {}) {
  const { token } = getAuth();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(url, { ...options, headers });

  const isLoginEndpoint = String(url).includes('/api/v1/auth/login');
  if (resp.status === 401 && !isLoginEndpoint) {
    logout(true);
    const err = new Error('Session expired. Please sign in again.');
    err.status = 401;
    throw err;
  }

  return resp;
}

async function apiJson(url, options = {}) {
  const resp = await apiFetch(url, options);
  let data = null;
  try {
    data = await resp.json();
  } catch (_) {}

  if (!resp.ok) {
    const msg = extractErrorMessage(data, `Request failed (${resp.status})`);
    const err = new Error(msg);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function loginUser({ email, password }) {
  return apiJson('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function registerUser({ email, password }) {
  return apiJson('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function verifyEmail(token) {
  const qs = new URLSearchParams({ token }).toString();
  return apiJson(`/api/v1/auth/verify?${qs}`, { method: 'GET' });
}

export function resendVerification(email) {
  return apiJson('/api/v1/auth/resend-verification', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export function getCurrentUser() {
  return apiJson('/api/v1/auth/me', { method: 'GET' });
}

export function changePassword({ current_password, new_password }) {
  return apiJson('/api/v1/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ current_password, new_password }),
  });
}

export function deleteAccount() {
  return apiJson('/api/v1/auth/account', { method: 'DELETE' });
}
