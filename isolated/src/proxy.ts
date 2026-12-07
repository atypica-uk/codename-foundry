import { timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { dirname } from "node:path";

/** How the proxy attaches a real provider credential to an upstream request. */
export type ProxyAuth =
  | { type: "bearer" }
  | { type: "header"; header: string; headers?: Record<string, string> }
  | { type: "query"; parameter: string }
  | { type: "none" };

/** One upstream provider route, limited to its model paths. */
export interface ProxyRoute {
  baseURL: string;
  auth: ProxyAuth;
  modelPaths: string[];
}

/** Everything the proxy needs to reach upstream providers without exposing keys to the agent. */
export interface ProxyConfig {
  token: string;
  routes: Record<string, ProxyRoute>;
  credentials: Record<string, string>;
  /** A host-only JSON credential file, read per request so refreshes need no restart. */
  credentialsFile?: string;
  socketPath?: string;
}

/** A listening proxy and its Unix socket. */
export interface RunningProxy {
  socketPath: string;
  close(): Promise<void>;
}

/** The default proxy Unix socket inside the IPC directory. */
export const DEFAULT_PROXY_SOCKET = "/run/foundry/proxy.sock";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const TOKEN_HEADERS = ["authorization", "x-api-key", "x-goog-api-key"] as const;

interface Upstream {
  request: typeof httpRequest | typeof httpsRequest;
  socketPath?: string;
  hostname?: string;
  port?: number;
  basePath: string;
}

interface RouteMatch {
  providerID: string;
  route: ProxyRoute;
  credential: string | undefined;
  modelPath: string;
  rawQuery: string;
}

interface RouteError {
  status: number;
  message: string;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseJSONRecord(value: string | undefined, name: string): Record<string, unknown> {
  if (value === undefined || value.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error(`${name} must be valid JSON`, { cause: error });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/** Reads and validates the proxy token, routes and credentials from the environment. */
export function proxyConfigFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): ProxyConfig {
  const token = env.FOUNDRY_PROXY_TOKEN;
  if (typeof token !== "string" || token === "") {
    throw new Error("FOUNDRY_PROXY_TOKEN is required");
  }
  const routes = parseJSONRecord(env.FOUNDRY_ROUTES, "FOUNDRY_ROUTES") as Record<string, ProxyRoute>;
  const credentialsFile = env.FOUNDRY_CREDENTIALS_FILE?.trim();
  const credentials =
    credentialsFile === undefined || credentialsFile === ""
      ? (parseJSONRecord(env.FOUNDRY_CREDENTIALS, "FOUNDRY_CREDENTIALS") as Record<
          string,
          string
        >)
      : readCredentialsFile(credentialsFile);
  const config: ProxyConfig = {
    token,
    routes,
    credentials,
    ...(credentialsFile === undefined || credentialsFile === ""
      ? {}
      : { credentialsFile }),
    socketPath: env.FOUNDRY_PROXY_SOCKET ?? DEFAULT_PROXY_SOCKET,
  };
  validateProxyConfig(config);
  return config;
}

function readCredentialsFile(path: string): Record<string, string> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed)) throw new Error("credentials file must be a JSON object");
  const values: Record<string, string> = {};
  for (const [providerID, value] of Object.entries(parsed)) {
    if (typeof value !== "string" || value === "") {
      throw new Error(`credential for "${providerID}" must be a non-empty string`);
    }
    values[providerID] = value;
  }
  return values;
}

function requestCredentials(config: ProxyConfig): Record<string, string> {
  if (config.credentialsFile === undefined) return config.credentials;
  try {
    return readCredentialsFile(config.credentialsFile);
  } catch {
    return {};
  }
}

function splitURL(rawURL: string): { rawPath: string; rawQuery: string } | undefined {
  if (!rawURL.startsWith("/")) return undefined;
  const marker = rawURL.indexOf("?");
  if (marker === -1) return { rawPath: rawURL, rawQuery: "" };
  return { rawPath: rawURL.slice(0, marker), rawQuery: rawURL.slice(marker + 1) };
}

function decodeSegments(rawPath: string): string[] | undefined {
  let segments: string[];
  try {
    segments = rawPath
      .slice(1)
      .split("/")
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return undefined;
  }
  for (const segment of segments) {
    if (
      segment === "." ||
      segment === ".." ||
      segment.includes("%") ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("?") ||
      segment.includes("#") ||
      /[\u0000-\u0020\u007f]/.test(segment)
    ) {
      return undefined;
    }
  }
  return segments;
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

function matchesModelPath(modelPath: string, allowed: readonly string[]): boolean {
  for (const pattern of allowed) {
    if (pattern === "*") return true;
    const expression = new RegExp(
      `^${pattern.split("*").map(escapeRegExp).join("[^/]+")}$`,
    );
    if (expression.test(modelPath)) return true;
  }
  return false;
}

function hasToken(request: IncomingMessage, query: URLSearchParams, token: string): boolean {
  const authorization = firstHeader(request.headers.authorization);
  if (authorization !== undefined) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match !== null && safeEqual(match[1].trim(), token)) return true;
  }
  for (const name of ["x-api-key", "x-goog-api-key"] as const) {
    const value = firstHeader(request.headers[name]);
    if (value !== undefined && safeEqual(value.trim(), token)) return true;
  }
  const key = query.get("key");
  return key !== null && safeEqual(key, token);
}

function matchRoute(config: ProxyConfig, request: IncomingMessage): RouteMatch | RouteError {
  const parts = splitURL(request.url ?? "/");
  if (parts === undefined) return { status: 400, message: "Invalid request target" };
  const query = new URLSearchParams(parts.rawQuery);
  if (!hasToken(request, query, config.token)) {
    return { status: 401, message: "Invalid proxy token" };
  }
  const segments = decodeSegments(parts.rawPath);
  if (segments === undefined) {
    return { status: 400, message: "Invalid or traversal path" };
  }
  const providerID = segments[0];
  if (providerID === undefined || providerID === "" || !Object.hasOwn(config.routes, providerID)) {
    return { status: 404, message: "Unknown provider" };
  }
  const route = config.routes[providerID];
  const modelPath = `/${segments.slice(1).join("/")}`;
  if (!matchesModelPath(modelPath, route.modelPaths)) {
    return { status: 404, message: "Unknown provider path" };
  }
  const credential = requestCredentials(config)[providerID];
  if (
    route.auth.type !== "none" &&
    (credential === undefined || credential === "")
  ) {
    return { status: 400, message: "model credential unavailable" };
  }
  return {
    providerID,
    route,
    credential,
    modelPath,
    rawQuery: parts.rawQuery,
  };
}

function parseUpstream(baseURL: string): Upstream {
  if (baseURL.startsWith("unix:")) {
    return { request: httpRequest, socketPath: baseURL.slice("unix:".length), basePath: "" };
  }
  const url = new URL(baseURL);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported provider base URL protocol: ${url.protocol}`);
  }
  return {
    request: url.protocol === "https:" ? httpsRequest : httpRequest,
    hostname: url.hostname,
    ...(url.port === "" ? {} : { port: Number(url.port) }),
    basePath: url.pathname.replace(/\/$/, ""),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configError(message: string): never {
  throw new Error(`Invalid proxy config: ${message}`);
}

function validateAuth(providerID: string, auth: unknown): void {
  if (!isRecord(auth)) configError(`route "${providerID}" auth must be an object`);
  switch (auth.type) {
    case "bearer":
    case "none":
      return;
    case "header":
      if (typeof auth.header !== "string" || auth.header.trim() === "") {
        configError(`route "${providerID}" header auth requires a header name`);
      }
      if (auth.headers !== undefined) {
        if (!isRecord(auth.headers)) {
          configError(`route "${providerID}" auth headers must be an object`);
        }
        for (const [name, value] of Object.entries(auth.headers)) {
          if (typeof value !== "string" || name.trim() === "") {
            configError(`route "${providerID}" auth headers must be strings`);
          }
        }
      }
      return;
    case "query":
      if (typeof auth.parameter !== "string" || auth.parameter.trim() === "") {
        configError(`route "${providerID}" query auth requires a parameter name`);
      }
      return;
    default:
      configError(`route "${providerID}" has an unknown auth type`);
  }
}

/** Validates the proxy token, routes, credentials and auth shapes before the listener starts. */
export function validateProxyConfig(config: ProxyConfig): void {
  if (typeof config.token !== "string" || config.token === "") {
    configError("a non-empty token is required");
  }
  if (!isRecord(config.routes)) configError("routes must be an object");
  if (!isRecord(config.credentials)) configError("credentials must be an object");
  if (
    config.credentialsFile !== undefined &&
    (typeof config.credentialsFile !== "string" || config.credentialsFile.trim() === "")
  ) {
    configError("credentialsFile must be a non-empty string");
  }
  const initialCredentials =
    config.credentialsFile === undefined
      ? config.credentials
      : readCredentialsFile(config.credentialsFile);
  for (const [providerID, value] of Object.entries(initialCredentials)) {
    if (typeof value !== "string" || value === "") {
      configError(`credential for "${providerID}" must be a non-empty string`);
    }
  }
  for (const [providerID, value] of Object.entries(config.routes)) {
    if (providerID.trim() === "") configError("route provider ids must be non-empty");
    if (!isRecord(value)) configError(`route "${providerID}" must be an object`);
    if (typeof value.baseURL !== "string" || value.baseURL.trim() === "") {
      configError(`route "${providerID}" requires a baseURL`);
    }
    try {
      parseUpstream(value.baseURL);
    } catch (error) {
      configError(
        `route "${providerID}" has an invalid baseURL: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (
      !Array.isArray(value.modelPaths) ||
      value.modelPaths.length === 0 ||
      !value.modelPaths.every((path) => typeof path === "string" && path !== "")
    ) {
      configError(`route "${providerID}" requires non-empty modelPaths`);
    }
    validateAuth(providerID, value.auth);
    if (
      isRecord(value.auth) &&
      value.auth.type !== "none" &&
      (typeof initialCredentials[providerID] !== "string" ||
        initialCredentials[providerID] === "")
    ) {
      configError(`route "${providerID}" requires a credential`);
    }
  }
  if (
    config.socketPath !== undefined &&
    (typeof config.socketPath !== "string" || config.socketPath.trim() === "")
  ) {
    configError("socketPath must be a non-empty string");
  }
}

function connectionTokens(headers: IncomingHttpHeaders): Set<string> {
  const value = firstHeader(headers.connection);
  if (value === undefined) return new Set();
  return new Set(
    value
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token !== ""),
  );
}

function filterHeaders(
  headers: IncomingHttpHeaders,
  tokens: ReadonlySet<string>,
): Record<string, string | string[]> {
  const filtered: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || tokens.has(lower) || lower === "host") continue;
    if ((TOKEN_HEADERS as readonly string[]).includes(lower)) continue;
    filtered[lower] = value;
  }
  return filtered;
}

function buildTarget(match: RouteMatch, upstream: Upstream): string {
  const query = new URLSearchParams(match.rawQuery);
  query.delete("key");
  if (match.route.auth.type === "query") {
    query.set(match.route.auth.parameter, match.credential ?? "");
  }
  const search = query.toString();
  const encodedPath = `/${match.modelPath
    .slice(1)
    .split("/")
    .map((segment) => encodeURIComponent(segment).replace(/%3A/gi, ":"))
    .join("/")}`;
  return `${upstream.basePath}${encodedPath}${search === "" ? "" : `?${search}`}`;
}

function injectAuth(headers: Record<string, string | string[]>, route: ProxyRoute, credential: string | undefined): void {
  if (route.auth.type === "none") return;
  if (credential === undefined || credential === "") {
    throw new Error("Provider credential is not configured");
  }
  if (route.auth.type === "bearer") {
    headers.authorization = `Bearer ${credential}`;
    return;
  }
  if (route.auth.type === "header") {
    headers[route.auth.header.toLowerCase()] = credential;
    for (const [name, value] of Object.entries(route.auth.headers ?? {})) {
      headers[name.toLowerCase()] = value;
    }
    return;
  }
}

function sendJSON(response: ServerResponse, status: number, message: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const body = JSON.stringify({ error: message });
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

/**
 * Handles one proxy request: authenticates the run token, checks the provider
 * and model path, injects the real provider credential and streams the
 * upstream response unchanged.
 */
export function handleProxyRequest(
  config: ProxyConfig,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const match = matchRoute(config, request);
  if ("status" in match) {
    request.resume();
    sendJSON(response, match.status, match.message);
    return;
  }

  let upstream: Upstream;
  let target: string;
  const headers = filterHeaders(request.headers, connectionTokens(request.headers));
  try {
    upstream = parseUpstream(match.route.baseURL);
    injectAuth(headers, match.route, match.credential);
    target = buildTarget(match, upstream);
  } catch (error) {
    request.resume();
    sendJSON(response, 502, error instanceof Error ? error.message : "Invalid provider route");
    return;
  }

  let upstreamRequest: ReturnType<Upstream["request"]>;
  let upstreamResponse: IncomingMessage | undefined;
  try {
    upstreamRequest = upstream.request(
      {
        method: request.method,
        headers,
        path: target,
        ...(upstream.socketPath === undefined
          ? { hostname: upstream.hostname, port: upstream.port }
          : { socketPath: upstream.socketPath }),
      },
      (responseFromUpstream) => {
        upstreamResponse = responseFromUpstream;
        const tokens = connectionTokens(responseFromUpstream.headers);
        const responseHeaders = filterHeaders(responseFromUpstream.headers, tokens);
        response.writeHead(responseFromUpstream.statusCode ?? 502, responseHeaders);
        responseFromUpstream.pipe(response);
        responseFromUpstream.on("error", () => response.destroy());
      },
    );
  } catch (error) {
    request.resume();
    sendJSON(
      response,
      400,
      error instanceof Error ? error.message : "Invalid provider request path",
    );
    return;
  }

  const abortUpstream = (): void => {
    upstreamRequest.destroy();
    upstreamResponse?.destroy();
  };

  upstreamRequest.on("error", () => {
    sendJSON(response, 502, "Upstream request failed");
  });
  request.on("aborted", abortUpstream);
  request.on("close", () => {
    if (!request.complete) abortUpstream();
  });
  response.on("close", () => {
    if (!response.writableEnded) abortUpstream();
  });
  request.pipe(upstreamRequest);
}

function removeSocket(socketPath: string): void {
  try {
    unlinkSync(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * Starts the proxy on its Unix socket.
 *
 * Any stale socket is replaced. Closing the proxy stops the listener and
 * removes the socket file.
 */
export async function startProxy(config: ProxyConfig): Promise<RunningProxy> {
  validateProxyConfig(config);
  const socketPath = config.socketPath ?? DEFAULT_PROXY_SOCKET;
  mkdirSync(dirname(socketPath), { recursive: true });
  removeSocket(socketPath);
  const server: HttpServer = createHttpServer((request, response) => {
    handleProxyRequest(config, request, response);
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return {
    socketPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          removeSocket(socketPath);
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

export { HOP_BY_HOP };
