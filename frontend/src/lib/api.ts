const TOKEN_KEY = "ck_token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(t: string | null) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function messageFrom(body: unknown, status: number): { message: string; code?: string } {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (typeof b.message === "string") return { message: b.message, code: b.code as string | undefined };
    if (Array.isArray(b.detail)) {
      const first = b.detail[0] as { msg?: string; loc?: string[] };
      const field = first?.loc?.slice(-1)[0];
      return { message: `${field ? field + ": " : ""}${first?.msg ?? "Invalid input"}` };
    }
    if (typeof b.detail === "string") return { message: b.detail };
  }
  if (status === 0) return { message: "You're offline. Check your connection." };
  return { message: status >= 500 ? "Server error. Please try again." : "Request failed" };
}

export async function api<T = unknown>(path: string, opts: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(opts.headers);
  const t = getToken();
  if (t) headers.set("Authorization", `Bearer ${t}`);
  let body = opts.body;
  if (opts.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.json);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...opts, headers, body });
  } catch {
    throw new ApiError(0, messageFrom(null, 0).message);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const { message, code } = messageFrom(data, res.status);
    if (res.status === 401 && t) {
      setToken(null);
      window.dispatchEvent(new Event("ck:logout"));
    }
    throw new ApiError(res.status, message, code);
  }
  return data as T;
}
