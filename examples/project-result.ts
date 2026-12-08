import type { WorkflowResult } from "../src/orchestration/events";

/** The process exit code for a completed project workflow result. */
export function projectExitCode(result: WorkflowResult): number {
  if (result.status !== "completed") return 1;
  const unconverged = Object.values(result.loops ?? {}).some((loop) => !loop.converged);
  const integrationVerifications = [
    result.artifacts["integration-verification"],
    result.artifacts["integration-security-verification"],
  ] as Array<{ confirmed?: string[] } | undefined>;
  return unconverged ||
    integrationVerifications.some((verification) => (verification?.confirmed?.length ?? 0) > 0)
    ? 1
    : 0;
}
