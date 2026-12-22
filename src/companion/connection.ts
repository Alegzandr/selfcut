import type { CompanionErrorBody } from './protocol';

/**
 * A reachable, authenticated Companion: all any HTTP call needs to know.
 *
 * Passed explicitly rather than read from a global, because the same code runs
 * in two places holding different ones: the user's tab, with the token pairing
 * gave it, and the headless engine page, with the one its launch ticket bought.
 */
export interface Connection {
  /** `http://127.0.0.1:47811`, no trailing slash. */
  readonly baseUrl: string;
  readonly token: string;
}

/** A failure the Companion described, or `unreachable` when it did not answer. */
export class CompanionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'CompanionError';
  }
}

/**
 * One authenticated request. Resolves with the response when it is a success and
 * throws a `CompanionError` otherwise, so no caller can mistake an error body
 * for a result. An abort is rethrown untouched: it is the caller's own.
 */
export async function companionFetch(
  { baseUrl, token }: Connection,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, { ...init, headers, cache: 'no-store' });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new CompanionError('unreachable', 'The Companion is not answering.', undefined, {
      cause: err,
    });
  }
  if (response.ok) return response;
  const body = (await response.json().catch(() => null)) as { error?: CompanionErrorBody } | null;
  throw new CompanionError(
    body?.error?.code ?? 'http_error',
    body?.error?.message ?? `The Companion answered ${response.status}.`,
    body?.error?.details,
  );
}

/** The same, for the routes that answer JSON, with an optional JSON body. */
export async function companionJson<T>(
  connection: Connection,
  path: string,
  init: Omit<RequestInit, 'body'> & { json?: unknown } = {},
): Promise<T> {
  const { json, ...rest } = init;
  const response = await companionFetch(connection, path, {
    ...rest,
    ...(json === undefined
      ? {}
      : {
          body: JSON.stringify(json),
          headers: { ...(rest.headers as Record<string, string>), 'Content-Type': 'application/json' },
        }),
  });
  return (await response.json()) as T;
}
