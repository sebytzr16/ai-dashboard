import type { ApiError, PairCompleteRequest, PairCompleteResponse } from '@aidash/contracts';

/** Paired-device credential written by the pairing flow. Never log or render it. */
export const TOKEN_STORAGE_KEY = 'aidash.token';

export function readDeviceToken(): string | null {
  try {
    const token = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    return token && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const token = readDeviceToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, error: ApiError) {
    super(error.message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = error.code;
  }
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

async function readError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as Partial<ApiError>;
    if (typeof body.code === 'string' && typeof body.message === 'string') {
      return { code: body.code, message: body.message };
    }
  } catch {
    // The body was not JSON; fall back to a generic message below.
  }
  return { code: 'request_failed', message: `Request failed with status ${response.status}` };
}

/** Same-origin fetch with bearer credentials, JSON bodies and no-store semantics. */
export async function apiFetch(path: string, options: ApiOptions = {}): Promise<Response> {
  const hasBody = options.body !== undefined;
  const headers = authHeaders({
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...options.headers,
  });
  return fetch(path, {
    method: options.method ?? 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
    ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
  });
}

export async function getJson<T>(path: string): Promise<T> {
  const response = await apiFetch(path);
  if (!response.ok) throw new ApiRequestError(response.status, await readError(response));
  return (await response.json()) as T;
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await apiFetch(path, { method: 'POST', body });
  if (!response.ok) throw new ApiRequestError(response.status, await readError(response));
  return (await response.json()) as T;
}

export function completePairing(request: PairCompleteRequest): Promise<PairCompleteResponse> {
  return postJson<PairCompleteResponse>('/api/v1/pair/complete', request);
}
