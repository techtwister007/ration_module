const TOKEN_KEY = "ck_token";
const WS_KEY = "ck_ws";

function ls(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, v: string | null) {
  try {
    if (v) localStorage.setItem(key, v);
    else localStorage.removeItem(key);
  } catch {
    /* private mode */
  }
}

export const getToken = () => ls(TOKEN_KEY);
export const setToken = (t: string | null) => lsSet(TOKEN_KEY, t);
export const getWorkspace = () => ls(WS_KEY);
export const setWorkspace = (w: string | null) => lsSet(WS_KEY, w);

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

export function authHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  const t = getToken();
  const w = getWorkspace();
  if (t) h.Authorization = `Bearer ${t}`;
  if (w) h["X-Workspace"] = w;
  return h;
}

export async function api<T = unknown>(path: string, opts: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(opts.headers);
  for (const [k, v] of Object.entries(authHeaders())) headers.set(k, v);
  let body = opts.body;
  if (opts.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.json);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...opts, headers, body });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, messageFrom(null, 0).message);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const { message, code } = messageFrom(data, res.status);
    if (res.status === 401 && getToken()) {
      setToken(null);
      window.dispatchEvent(new Event("ck:logout"));
    }
    throw new ApiError(res.status, message, code);
  }
  return data as T;
}

/** Open an authenticated HTML/file response (e.g. invoice) in a new tab. */
export async function openAuthed(path: string) {
  const w = window.open("", "_blank");
  const res = await fetch(path, { headers: authHeaders() });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  if (w) w.location.href = url;
  else window.location.href = url;
}

/** Download an authenticated file (zip, srt...) */
export async function downloadAuthed(path: string, filename: string) {
  const res = await fetch(path, { headers: authHeaders() });
  if (!res.ok) throw new ApiError(res.status, messageFrom(await res.json().catch(() => null), res.status).message);
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
