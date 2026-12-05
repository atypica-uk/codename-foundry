import { captureRepoState, validateRepoCapture } from "./repoCapture.js";

async function main(): Promise<void> {
  const rawSelection = process.argv[2] ?? '"all"';
  const directory = process.argv[3] ?? "/workspace";
  let parsedSelection: unknown;
  try {
    parsedSelection = JSON.parse(rawSelection);
  } catch {
    throw new Error("Capture selection is not valid JSON");
  }
  const capture = validateRepoCapture(parsedSelection);
  const timeoutArg = process.argv[4];
  let timeoutMs: number | undefined;
  if (timeoutArg !== undefined) {
    timeoutMs = Number(timeoutArg);
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new Error("Capture timeout must be a positive integer");
    }
  }
  const state = await captureRepoState(directory, capture, { timeoutMs });
  process.stdout.write(JSON.stringify(state));
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
