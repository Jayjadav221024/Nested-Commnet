const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
const TOKEN_KEY = 'ncs_token';
const USER_KEY = 'ncs_user';

export function getToken() {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function getStoredUser() {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(USER_KEY);
  return raw ? JSON.parse(raw) : null;
}

export function persistSession(token, user) {
  window.localStorage.setItem(TOKEN_KEY, token);
  window.localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(USER_KEY);
}

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(path, { method = 'GET', body, auth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) {
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let res;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (networkErr) {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection.');
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_e) {
    // no body
  }

  if (!res.ok) {
    const err = data && data.error ? data.error : { code: 'UNKNOWN', message: 'Request failed.' };
    throw new ApiError(res.status, err.code, err.message);
  }
  return data;
}

export const api = {
  register: (username, password) => request('/auth/register', { method: 'POST', body: { username, password } }),
  login: (username, password) => request('/auth/login', { method: 'POST', body: { username, password } }),
  me: () => request('/auth/me', { auth: true }),

  listRoots: (cursor) => request(`/comments${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { auth: true }),
  listReplies: (rootId) => request(`/comments/${rootId}/replies`, { auth: true }),
  createComment: (parentId, message) => request('/comments', { method: 'POST', body: { parentId, message }, auth: true }),
  editComment: (id, message) => request(`/comments/${id}`, { method: 'PATCH', body: { message }, auth: true }),
  deleteComment: (id) => request(`/comments/${id}`, { method: 'DELETE', auth: true }),
  likeComment: (id) => request(`/comments/${id}/like`, { method: 'POST', auth: true }),
  search: (q) => request(`/comments/search?q=${encodeURIComponent(q)}`, { auth: true }),
};

export { ApiError };
