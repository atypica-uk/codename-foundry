import type { CredentialSource } from "../../plugins/contract";
import { FoundryError } from "../errors";

/** The resolved initial credentials and their optional expiry hints. */
export interface ResolvedCredentials {
  values: Record<string, string>;
  expiries: Record<string, Date | undefined>;
}

/** The floor for a refresh timer, so an already-expired token is retried soon. */
export const MIN_CREDENTIAL_REFRESH_DELAY_MS = 1_000;

type TokenSource = Extract<CredentialSource, object>;

function invalidToken(providerID: string): Error {
  return new Error(`Provider "${providerID}" credential source returned an empty token`);
}

/**
 * Resolves every configured credential source to an initial token.
 *
 * Static strings pass through. A source rejection or an empty token throws
 * `FoundryError("MODEL_UNAVAILABLE")` naming the provider; it is not a generic
 * boot failure.
 */
export async function resolveCredentialValues(
  sources: Record<string, string | CredentialSource>,
  options: { signal?: AbortSignal } = {},
): Promise<ResolvedCredentials> {
  const values: Record<string, string> = Object.create(null);
  const expiries: Record<string, Date | undefined> = Object.create(null);
  const signal = options.signal ?? new AbortController().signal;

  for (const [providerID, source] of Object.entries(sources)) {
    if (typeof source === "string") {
      values[providerID] = source;
      continue;
    }
    try {
      const credential = await source.getToken({ signal });
      if (typeof credential?.token !== "string" || credential.token.trim() === "") {
        throw invalidToken(providerID);
      }
      values[providerID] = credential.token;
      if (credential.expiresAt !== undefined) {
        expiries[providerID] = credential.expiresAt;
      }
    } catch (error) {
      throw new FoundryError({
        code: "MODEL_UNAVAILABLE",
        kind: "model_unavailable",
        message: `Provider "${providerID}" credential source failed`,
        cause: error,
      });
    }
  }

  return { values, expiries };
}

/** Options for a running credential refresher. */
export interface CredentialRefreshOptions {
  sources: Record<string, string | CredentialSource>;
  values: Record<string, string>;
  expiries: Record<string, Date | undefined>;
  /** Receives the complete credential map after each successful refresh. */
  write(values: Record<string, string>): void;
  now?: () => number;
  setTimer?: (callback: () => void, milliseconds: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  minDelayMs?: number;
}

/** A running refresher; `close` stops all future timers. */
export interface CredentialRefresher {
  close(): void;
}

/**
 * Starts half-life refreshes for sourced credentials.
 *
 * Each provider refreshes at half its remaining lifetime (floored by
 * `minDelayMs`). Refreshes are serialized per provider because the next timer is
 * scheduled only after the current call settles. A failed refresh removes that
 * provider from the written map and does not retry; other providers continue.
 */
export function startCredentialRefresh(
  options: CredentialRefreshOptions,
): CredentialRefresher {
  const now = options.now ?? Date.now;
  const setTimer =
    options.setTimer ??
    ((callback: () => void, milliseconds: number) => setTimeout(callback, milliseconds));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const minDelay = options.minDelayMs ?? MIN_CREDENTIAL_REFRESH_DELAY_MS;
  const values = { ...options.values };
  const expiries = { ...options.expiries };
  const timers = new Map<string, unknown>();
  let closed = false;

  const schedule = (providerID: string, source: TokenSource): void => {
    if (closed) return;
    const expiresAt = expiries[providerID];
    if (expiresAt === undefined) return;
    const remaining = expiresAt.getTime() - now();
    const delay = Math.max(minDelay, Math.floor(remaining / 2));
    timers.set(
      providerID,
      setTimer(() => {
        void refresh(providerID, source);
      }, delay),
    );
  };

  const refresh = async (providerID: string, source: TokenSource): Promise<void> => {
    if (closed) return;
    timers.delete(providerID);
    try {
      const credential = await source.getToken({
        signal: new AbortController().signal,
      });
      if (closed) return;
      if (typeof credential?.token !== "string" || credential.token.trim() === "") {
        throw invalidToken(providerID);
      }
      values[providerID] = credential.token;
      if (credential.expiresAt === undefined) {
        delete expiries[providerID];
      } else {
        expiries[providerID] = credential.expiresAt;
      }
      options.write({ ...values });
      schedule(providerID, source);
    } catch {
      if (closed) return;
      delete values[providerID];
      delete expiries[providerID];
      options.write({ ...values });
    }
  };

  for (const [providerID, source] of Object.entries(options.sources)) {
    if (typeof source !== "string") schedule(providerID, source);
  }

  return {
    close() {
      if (closed) return;
      closed = true;
      for (const handle of timers.values()) clearTimer(handle);
      timers.clear();
    },
  };
}
