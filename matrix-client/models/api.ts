import { state } from './state';

export const SERVER_URL = process.env.MATRIX_SERVER_URL ?? 'http://localhost:8011';
const API_BASE = `${SERVER_URL}/_matrix/client/v3`;

export function nextTxnId(): string {
  return `txn${state.txnCounter++}`;
}

export async function matrixRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  queryParams?: Record<string, string>,
): Promise<T> {
  const url = new URL(`${API_BASE}${path}`);
  if (queryParams) {
    for (const [k, v] of Object.entries(queryParams)) {
      url.searchParams.set(k, v);
    }
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (state.accessToken) headers['Authorization'] = `Bearer ${state.accessToken}`;

  const res = await fetch(url.toString(), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const json = (await res.json()) as T;

  if (!res.ok) {
    const err = json as { errcode?: string; error?: string };
    throw new Error(`${res.status} ${err.errcode ?? 'ERROR'}: ${err.error ?? JSON.stringify(json)}`);
  }
  return json;
}
