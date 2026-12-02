import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { performServerHandshake } from "../../../isolated/src/handshake";
import { createUnixFetch } from "../../../src/runtime/isolated/fetch";

const password = "test-server-password";
const roots: string[] = [];

interface TestServer {
  socketPath: string;
  connections: () => number;
  close: () => Promise<void>;
}

function root(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "foundry-fetch-"));
  roots.push(directory);
  return directory;
}

function listen(server: net.Server, socketPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}

async function startServer(
  handler: http.RequestListener,
  options: { password?: string } = {},
): Promise<TestServer> {
  const directory = root();
  const socketPath = path.join(directory, "server.sock");
  const httpServer = http.createServer(handler);
  let connections = 0;
  const netServer = net.createServer((socket) => {
    connections += 1;
    void performServerHandshake(socket, options.password ?? password).then((ok) => {
      if (!ok) {
        socket.destroy();
        return;
      }
      httpServer.emit("connection", socket);
      socket.resume();
    });
  });
  await listen(netServer, socketPath);
  return {
    socketPath,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        netServer.close(() => {
          httpServer.close(() => resolve());
        });
      }),
  };
}

afterEach(() => {
  for (const directory of roots.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("createUnixFetch", () => {
  it("performs the handshake and sends an authenticated GET", async () => {
    let seen: http.IncomingMessage | undefined;
    const server = await startServer((request, response) => {
      seen = request;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true }));
    });
    const fetch = createUnixFetch({ socketPath: server.socketPath, password });

    const response = await fetch("http://unix/api/info", {
      headers: { Authorization: "Basic abc" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(seen?.method).toBe("GET");
    expect(seen?.url).toBe("/api/info");
    expect(seen?.headers.authorization).toBe("Basic abc");
    expect(seen?.headers.host).toBe("unix");
    await server.close();
  });

  it("sends JSON POST bodies with their headers", async () => {
    const server = await startServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            method: request.method,
            body: Buffer.concat(chunks).toString("utf8"),
            contentType: request.headers["content-type"],
            contentLength: request.headers["content-length"],
          }),
        );
      });
    });
    const fetch = createUnixFetch({ socketPath: server.socketPath, password });

    const response = await fetch("http://unix/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    });

    expect(await response.json()).toEqual({
      method: "POST",
      body: '{"prompt":"hello"}',
      contentType: "application/json",
      contentLength: "18",
    });
    await server.close();
  });

  it("streams SSE chunks before the response ends", async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: one\n\n");
      setTimeout(() => {
        response.write("data: two\n\n");
        response.end();
      }, 20);
    });
    const fetch = createUnixFetch({ socketPath: server.socketPath, password });

    const response = await fetch("http://unix/event");
    expect(response.headers.get("content-type")).toBe("text/event-stream");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(decoder.decode(first.value)).toContain("data: one");

    let rest = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      rest += decoder.decode(chunk.value);
    }
    expect(rest).toContain("data: two");
    await server.close();
  });

  it("rejects a bad handshake proof", async () => {
    const directory = root();
    const socketPath = path.join(directory, "server.sock");
    let connections = 0;
    const server = net.createServer((socket) => {
      connections += 1;
      socket.once("data", () => socket.write("FOUNDRY/1 not-the-digest\n"));
    });
    await listen(server, socketPath);
    const fetch = createUnixFetch({ socketPath, password });

    await expect(fetch("http://unix/api/info")).rejects.toThrow("Host handshake failed");
    expect(connections).toBe(1);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("times out a silent handshake", async () => {
    const directory = root();
    const socketPath = path.join(directory, "server.sock");
    const sockets: net.Socket[] = [];
    const server = net.createServer((socket) => {
      sockets.push(socket);
    });
    await listen(server, socketPath);
    const fetch = createUnixFetch({
      socketPath,
      password,
      handshake: { timeoutMs: 50 },
    });

    await expect(fetch("http://unix/api/info")).rejects.toThrow("Host handshake failed");
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("rejects a symlinked socket path without connecting", async () => {
    const server = await startServer((_request, response) => response.end("ok"));
    const link = path.join(path.dirname(server.socketPath), "link.sock");
    symlinkSync(server.socketPath, link);
    const fetch = createUnixFetch({ socketPath: link, password });

    await expect(fetch("http://unix/api/info")).rejects.toThrow("must not be a symlink");
    expect(server.connections()).toBe(0);
    await server.close();
  });

  it("rejects a path that is not a socket", async () => {
    const directory = root();
    const file = path.join(directory, "not-a-socket");
    writeFileSync(file, "");
    const fetch = createUnixFetch({ socketPath: file, password });

    await expect(fetch("http://unix/api/info")).rejects.toThrow("is not a socket");
  });

  it("destroys the socket when the HTTP request cannot be created", async () => {
    const server = await startServer((_request, response) => response.end("unexpected"));
    const fetch = createUnixFetch({ socketPath: server.socketPath, password });

    await expect(
      fetch("http://unix/api/info", { method: "BAD METHOD" }),
    ).rejects.toThrow();
    expect(server.connections()).toBe(1);
    await server.close();
  });

  it("rejects an already-aborted signal before connecting", async () => {
    const server = await startServer((_request, response) => response.end("ok"));
    const fetch = createUnixFetch({ socketPath: server.socketPath, password });
    const controller = new AbortController();
    controller.abort();

    await expect(
      fetch("http://unix/api/info", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(server.connections()).toBe(0);
    await server.close();
  });

  it("aborts an in-flight request", async () => {
    const server = await startServer((_request, response) => {
      const timer = setTimeout(() => response.end("late"), 200);
      response.on("close", () => clearTimeout(timer));
    });
    const fetch = createUnixFetch({ socketPath: server.socketPath, password });
    const controller = new AbortController();

    const pending = fetch("http://unix/api/info", { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await server.close();
  });
});
