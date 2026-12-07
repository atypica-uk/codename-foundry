import { describe, expect, it } from "vitest";
import { FoundryError } from "../../../src/runtime/errors";
import {
  resolveCredentialValues,
  startCredentialRefresh,
} from "../../../src/runtime/isolated/credentials";
import type { CredentialSource } from "../../../src/plugins/contract";

function source(
  token: string | (() => string),
  expiresAt?: Date,
  onCall?: () => void,
): CredentialSource {
  return {
    getToken: async () => {
      onCall?.();
      return {
        token: typeof token === "function" ? token() : token,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      };
    },
  };
}

function expectUnavailable(fn: () => Promise<unknown>): Promise<void> {
  return fn().then(
    () => {
      throw new Error("expected MODEL_UNAVAILABLE");
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("MODEL_UNAVAILABLE");
    },
  );
}

describe("resolveCredentialValues", () => {
  it("resolves static strings and source values with expiries", async () => {
    const expiresAt = new Date("2027-01-01T00:00:00Z");
    const result = await resolveCredentialValues({
      static: "static-key",
      source: source("source-token", expiresAt),
    });

    expect(result.values).toEqual({ static: "static-key", source: "source-token" });
    expect(result.expiries.static).toBeUndefined();
    expect(result.expiries.source).toBe(expiresAt);
  });

  it("maps a thrown source to MODEL_UNAVAILABLE", async () => {
    const bad: CredentialSource = {
      getToken: async () => {
        throw new Error("boom");
      },
    };

    await expectUnavailable(() => resolveCredentialValues({ bad }));
  });

  it("maps an empty token to MODEL_UNAVAILABLE", async () => {
    await expectUnavailable(() =>
      resolveCredentialValues({ empty: source("") }),
    );
  });
});

describe("startCredentialRefresh", () => {
  function scheduled() {
    const calls: Array<{ fn: () => void; ms: number; id: number }> = [];
    let nextID = 1;
    return {
      calls,
      setTimer: (fn: () => void, ms: number) => {
        const id = nextID++;
        calls.push({ fn, ms, id });
        return id;
      },
      clearTimer: () => {},
    };
  }

  it("refreshes at half the remaining lifetime and rewrites the value", async () => {
    const now = 1_000_000;
    const firstExpiry = new Date(now + 10_000);
    const secondExpiry = new Date(now + 20_000);
    let calls = 0;
    const refreshSource: CredentialSource = {
      getToken: async () => {
        calls += 1;
        return calls === 1
          ? { token: "first", expiresAt: firstExpiry }
          : { token: "second", expiresAt: secondExpiry };
      },
    };
    const initial = await resolveCredentialValues({ provider: refreshSource });
    const written: Array<Record<string, string>> = [];
    const timers = scheduled();
    const refresher = startCredentialRefresh({
      sources: { provider: refreshSource },
      values: initial.values,
      expiries: initial.expiries,
      write: (values) => written.push(values),
      now: () => now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    expect(timers.calls[0]?.ms).toBe(5_000);
    timers.calls[0]!.fn();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(calls).toBe(2);
    expect(written.at(-1)).toEqual({ provider: "second" });
    expect(timers.calls[1]?.ms).toBe(10_000);
    refresher.close();
  });

  it("removes only the failed provider and keeps other values", async () => {
    const now = 1_000_000;
    let calls = 0;
    const flaky: CredentialSource = {
      getToken: async () => {
        calls += 1;
        if (calls === 1) return { token: "first", expiresAt: new Date(now + 2_000) };
        throw new Error("refresh failed");
      },
    };
    const initial = await resolveCredentialValues({ flaky, stable: "stable-key" });
    const written: Array<Record<string, string>> = [];
    const timers = scheduled();
    const refresher = startCredentialRefresh({
      sources: { flaky, stable: "stable-key" },
      values: initial.values,
      expiries: initial.expiries,
      write: (values) => written.push(values),
      now: () => now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    timers.calls[0]!.fn();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(written.at(-1)).toEqual({ stable: "stable-key" });
    refresher.close();
  });

  it("does not schedule a source without an expiry", async () => {
    const timers = scheduled();
    const refresher = startCredentialRefresh({
      sources: { static: "key", noExpiry: source("token") },
      values: { static: "key", noExpiry: "token" },
      expiries: {},
      write: () => {},
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    expect(timers.calls).toHaveLength(0);
    refresher.close();
  });

  it("clears timers on close and ignores a late refresh", async () => {
    const timers = scheduled();
    let calls = 0;
    const late: CredentialSource = {
      getToken: async () => {
        calls += 1;
        return { token: `token-${calls}`, expiresAt: new Date(2_000_000) };
      },
    };
    const written: Array<Record<string, string>> = [];
    const refresher = startCredentialRefresh({
      sources: { late },
      values: { late: "initial" },
      expiries: { late: new Date(1_100_000) },
      write: (values) => written.push(values),
      now: () => 1_000_000,
      setTimer: timers.setTimer,
      clearTimer: () => {},
    });

    refresher.close();
    timers.calls[0]!.fn();
    await Promise.resolve();
    await Promise.resolve();

    expect(written).toHaveLength(0);
  });
});

describe("credential source deadlines", () => {
  function scheduled() {
    const calls: Array<{ fn: () => void; ms: number; id: number }> = [];
    let nextID = 1;
    return {
      calls,
      setTimer: (fn: () => void, ms: number) => {
        const id = nextID++;
        calls.push({ fn, ms, id });
        return id;
      },
      clearTimer: () => {},
    };
  }

  it("bounds an initial source call", async () => {
    await expectUnavailable(() =>
      resolveCredentialValues(
        { hang: { getToken: () => new Promise<never>(() => {}) } },
        { timeoutMs: 5 },
      ),
    );
  });

  it("rejects an invalid expiry", async () => {
    await expectUnavailable(() =>
      resolveCredentialValues({ bad: source("token", new Date("invalid")) }),
    );
  });

  it("removes a provider when a refresh times out", async () => {
    const now = 1_000_000;
    let calls = 0;
    const flaky: CredentialSource = {
      async getToken() {
        calls += 1;
        if (calls === 1) return { token: "first", expiresAt: new Date(now + 2_000) };
        return new Promise<never>(() => {});
      },
    };
    const initial = await resolveCredentialValues({ flaky });
    const written: Array<Record<string, string>> = [];
    const timers = scheduled();
    const refresher = startCredentialRefresh({
      sources: { flaky },
      values: initial.values,
      expiries: initial.expiries,
      write: (values) => written.push(values),
      now: () => now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      timeoutMs: 5,
    });

    timers.calls[0]!.fn();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(written.at(-1)).toEqual({});
    refresher.close();
  });

  it("does not reject when write throws", async () => {
    const now = 1_000_000;
    let calls = 0;
    const refreshSource: CredentialSource = {
      async getToken() {
        calls += 1;
        return { token: `token-${calls}`, expiresAt: new Date(now + 2_000) };
      },
    };
    const initial = await resolveCredentialValues({ provider: refreshSource });
    const timers = scheduled();
    const refresher = startCredentialRefresh({
      sources: { provider: refreshSource },
      values: initial.values,
      expiries: initial.expiries,
      write: () => {
        throw new Error("write failed");
      },
      now: () => now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    timers.calls[0]!.fn();
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(calls).toBe(2);
    refresher.close();
  });

  it("aborts an in-flight refresh on close", async () => {
    let aborted = false;
    const slow: CredentialSource = {
      getToken({ signal }) {
        return new Promise<never>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      },
    };
    const timers = scheduled();
    const refresher = startCredentialRefresh({
      sources: { slow },
      values: { slow: "initial" },
      expiries: { slow: new Date(1_100_000) },
      write: () => {},
      now: () => 1_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      timeoutMs: 60_000,
    });

    timers.calls[0]!.fn();
    await Promise.resolve();
    refresher.close();
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(aborted).toBe(true);
  });
});
