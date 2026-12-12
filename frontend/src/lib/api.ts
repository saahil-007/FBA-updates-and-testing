import { API_URL } from "@/config";

const LEGACY_TOKEN_KEY = "fba_token";
const LEGACY_USER_KEY = "fba_user";

export interface AuthUser {
  id: string;
  email: string;
  full_name?: string;
  role?: string;
}

// Keep bearer credentials in JS module memory rather than Web Storage so XSS or
// shared-browser inspection cannot extract persisted session tokens.
let memoryToken: string | null = null;
let memoryUser: AuthUser | null = null;

function purgeLegacyWebStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(LEGACY_TOKEN_KEY);
      window.localStorage.removeItem(LEGACY_USER_KEY);
    }
  } catch {
    // ignore storage access errors
  }
}

purgeLegacyWebStorage();

export function getToken(): string | null {
  return memoryToken;
}

export function getStoredUser(): AuthUser | null {
  return memoryUser;
}

export function getAuthHeaders(): Record<string, string> {
  return memoryToken ? { Authorization: `Bearer ${memoryToken}` } : {};
}

export function setAuth(token: string, user: AuthUser) {
  memoryToken = token;
  memoryUser = user;
  purgeLegacyWebStorage();
}

export function clearAuth() {
  memoryToken = null;
  memoryUser = null;
  purgeLegacyWebStorage();
}

export async function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };

  if (!(options.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errData = await res.json();
      if (typeof errData.detail === "string") {
        message = errData.detail;
      } else if (errData.detail?.message) {
        message = errData.detail.message;
      } else if (errData.message) {
        message = errData.message;
      }
    } catch {
      // ignore JSON parse error
    }
    throw new Error(message);
  }

  return res.json();
}

export const authApi = {
  async login(email: string, password: string) {
    const data = await apiFetch<{ user: AuthUser; access_token: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    setAuth(data.access_token, data.user);
    return data;
  },

  async signup(email: string, password: string, full_name: string) {
    const data = await apiFetch<{ user: AuthUser; access_token: string }>("/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email, password, full_name }),
    });
    setAuth(data.access_token, data.user);
    return data;
  },

  async resetPassword(
    email: string,
    new_password: string,
    reset_code?: string,
    current_password?: string
  ) {
    return apiFetch<{ success: boolean; message: string }>("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({
        email,
        new_password,
        ...(reset_code ? { reset_code } : {}),
        ...(current_password ? { current_password } : {}),
      }),
    });
  },

  async me() {
    const data = await apiFetch<{ user: AuthUser }>("/auth/me");
    memoryUser = data.user;
    return data.user;
  },

  logout() {
    clearAuth();
  },
};
