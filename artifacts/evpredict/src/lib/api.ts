// API calls with response type check:
// an HTML response means the API is unavailable.
const apiBase = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(message: string, readonly status = 0) { super(message); }
}

// number of requests in flight, for the loading strip in the top bar
let pending = 0;
const watchers = new Set<() => void>();
const bump = (d: number) => { pending += d; watchers.forEach((w) => w()); };
export const pendingRequests = {
  get: () => pending,
  subscribe: (w: () => void) => { watchers.add(w); return () => { watchers.delete(w); }; },
};

export async function apiFetch<T>(path: string, init?: Omit<RequestInit, "body"> & { json?: unknown }): Promise<T> {
  bump(1);
  try {
    return await request<T>(path, init);
  } finally {
    bump(-1);
  }
}

async function request<T>(path: string, init?: Omit<RequestInit, "body"> & { json?: unknown }): Promise<T> {
  const hasJson = init?.json !== undefined;
  let response: Response;
  try {
    response = await fetch(`${apiBase}/api${path}`, {
      ...init,
      credentials: "include",
      method: init?.method ?? (hasJson ? "POST" : "GET"),
      headers: { ...(hasJson ? { "Content-Type": "application/json" } : {}), ...init?.headers },
      body: hasJson ? JSON.stringify(init!.json) : undefined,
    });
  } catch {
    throw new ApiError("Сервер EVPredict недоступний. Перевірте з'єднання і спробуйте ще раз.");
  }
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    throw new ApiError("Сервер EVPredict тимчасово недоступний.", response.status);
  }
  const payload = await response.json();
  if (!response.ok) {
    throw new ApiError(typeof payload?.error === "string" ? payload.error : "Запит не виконано.", response.status);
  }
  return payload as T;
}
