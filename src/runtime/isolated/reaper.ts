import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  FOUNDRY_INSTANCE_LABEL,
  FOUNDRY_OWNER_LABEL,
  withCommandTimeout,
  type ContainerRunner,
} from "./container";

const CONTAINER_FORMAT = `{{.Names}}\t{{.Label "${FOUNDRY_INSTANCE_LABEL}"}}\t{{.Label "${FOUNDRY_OWNER_LABEL}"}}\t{{.CreatedAt}}`;
const NETWORK_FORMAT = `{{.ID}}\t{{.Name}}\t{{.Label "${FOUNDRY_INSTANCE_LABEL}"}}\t{{.Label "${FOUNDRY_OWNER_LABEL}"}}`;

/** Timing and liveness seams for orphan reaping. */
export interface ReaperOptions {
  now?: () => number;
  isProcessAlive?: (pid: number) => boolean;
  commandTimeoutMs?: number;
}

/** The resources removed by one reap pass. */
export interface ReapResult {
  containers: string[];
  networks: string[];
}

interface LabelledResource {
  name: string;
  owner?: number;
  createdAt?: number;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseOwner(value: string | undefined): number | undefined {
  const trimmed = (value ?? "").trim();
  if (trimmed === "" || trimmed === "<no value>") return undefined;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const pid = Number(trimmed);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function parseCreatedAt(value: string | undefined): number | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? ([+-]\d{4})/.exec(
    (value ?? "").trim(),
  );
  if (!match) return undefined;
  const iso = `${match[1]}T${match[2]}${match[3]!.slice(0, 3)}:${match[3]!.slice(3)}`;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function parseRFC3339(value: string | undefined): number | undefined {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(
      (value ?? "").trim(),
    );
  if (!match) return undefined;
  const parsed = Date.parse(`${match[1]}${match[2]}`);
  return Number.isNaN(parsed) ? undefined : parsed;
}

async function listLines(runner: ContainerRunner, args: readonly string[]): Promise<string[]> {
  try {
    const result = await runner(args);
    if (result.code !== 0) return [];
    return result.stdout
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim() !== "");
  } catch {
    return [];
  }
}

function parseContainers(lines: readonly string[]): LabelledResource[] {
  const resources: LabelledResource[] = [];
  for (const line of lines) {
    const columns = line.split("\t");
    if (columns.length < 2) continue;
    const name = columns[0]!.trim();
    if (name === "") continue;
    resources.push({
      name,
      owner: parseOwner(columns[2]),
      createdAt: parseCreatedAt(columns[3]),
    });
  }
  return resources;
}

function parseNetworks(lines: readonly string[]): LabelledResource[] {
  const resources: LabelledResource[] = [];
  for (const line of lines) {
    const columns = line.split("\t");
    if (columns.length < 3) continue;
    const name = columns[1]!.trim();
    if (name === "") continue;
    resources.push({ name, owner: parseOwner(columns[3]) });
  }
  return resources;
}

async function fillNetworkAge(
  runner: ContainerRunner,
  networks: readonly LabelledResource[],
): Promise<void> {
  for (const network of networks) {
    if (network.owner !== undefined) continue;
    try {
      const result = await runner([
        "network",
        "inspect",
        "--format",
        "{{.Created}}",
        network.name,
      ]);
      if (result.code === 0) network.createdAt = parseRFC3339(result.stdout);
    } catch {
      continue;
    }
  }
}

function shouldReap(
  resource: LabelledResource,
  ownerPID: number,
  olderThanMs: number,
  options: Required<ReaperOptions>,
): boolean {
  if (resource.owner === ownerPID) return false;
  if (resource.owner !== undefined) return !options.isProcessAlive(resource.owner);
  if (resource.createdAt === undefined) return false;
  return options.now() - resource.createdAt > olderThanMs;
}

async function remove(
  runner: ContainerRunner,
  args: readonly string[],
): Promise<boolean> {
  try {
    const result = await runner(args);
    return result.code === 0;
  } catch {
    return false;
  }
}

/**
 * Removes labelled containers and networks left by crashed runs.
 *
 * A resource is removed only when its `foundry.owner` PID is dead. Resources
 * whose owner label is missing or unparseable are removed only when their
 * creation time is older than `olderThanMs` (normally 24 h). The current
 * owner's resources are never removed. Listing and removal failures are
 * tolerated.
 */
export async function reapOrphans(
  runner: ContainerRunner,
  ownerPID: number,
  olderThanMs: number,
  options: ReaperOptions = {},
): Promise<ReapResult> {
  const resolvedOptions: Required<ReaperOptions> = {
    now: options.now ?? Date.now,
    isProcessAlive: options.isProcessAlive ?? processAlive,
    commandTimeoutMs: options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
  };
  const call = withCommandTimeout(runner, resolvedOptions.commandTimeoutMs);

  const containers = parseContainers(
    await listLines(call, [
      "ps",
      "-a",
      "--filter",
      `label=${FOUNDRY_INSTANCE_LABEL}`,
      "--format",
      CONTAINER_FORMAT,
    ]),
  );
  const networks = parseNetworks(
    await listLines(call, [
      "network",
      "ls",
      "--filter",
      `label=${FOUNDRY_INSTANCE_LABEL}`,
      "--format",
      NETWORK_FORMAT,
    ]),
  );
  await fillNetworkAge(call, networks);

  const result: ReapResult = { containers: [], networks: [] };

  for (const container of containers) {
    if (!shouldReap(container, ownerPID, olderThanMs, resolvedOptions)) continue;
    if (await remove(call, ["rm", "-f", container.name])) {
      result.containers.push(container.name);
    }
  }

  for (const network of networks) {
    if (!shouldReap(network, ownerPID, olderThanMs, resolvedOptions)) continue;
    if (await remove(call, ["network", "rm", network.name])) {
      result.networks.push(network.name);
    }
  }

  return result;
}
