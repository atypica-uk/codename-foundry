import type { FoundryEvent } from "../src/runtime/events";
import type { WorkflowEvent } from "../src/orchestration/events";

function describeStepEvent(event: FoundryEvent): string | undefined {
  switch (event.type) {
    case "tool.started":
      return `⚙ ${event.tool}`;
    case "tool.completed":
      return `⚙ ${event.tool} ✓`;
    case "tool.failed":
      return `⚙ ${event.tool} ✗`;
    default:
      return undefined;
  }
}

export function describeEvent(event: WorkflowEvent, verbose: boolean): string | undefined {
  switch (event.type) {
    case "workflow.started":
      return `▶ ${event.workflowID}`;
    case "step.started": {
      const loop = event.loopID ? ` [${event.loopID} #${(event.iteration ?? 0) + 1}]` : "";
      return `→ ${event.stepID} (${event.agentID})${loop}`;
    }
    case "step.completed":
      return `✓ ${event.stepID} → ${event.artifact.name}`;
    case "artifact.captured":
      return `✓ ${event.stepID} captured`;
    case "step.skipped":
      return `· ${event.stepID} (skipped)`;
    case "loop.started":
      return `↻ ${event.loopID}`;
    case "loop.iteration":
      return `  · iteration ${event.iteration + 1}`;
    case "loop.completed":
      return `✓ ${event.loopID} — ${event.iterations} iteration(s), ${event.converged ? "converged" : "not converged"}`;
    case "step.failed":
      return `✗ ${event.stepID} failed: ${event.error.message}`;
    case "workflow.completed":
      return `✔ ${event.result.status} — artifacts: ${Object.keys(event.result.artifacts).join(", ")}`;
    case "workflow.failed":
      return `✗ workflow failed: ${event.error.message}`;
    case "step.event":
      return verbose ? describeStepEvent(event.event) : undefined;
    default:
      return undefined;
  }
}

export interface RendererOptions {
  verbose: boolean;
  write: (chunk: string) => void;
}

export function createRenderer(options: RendererOptions): (event: WorkflowEvent) => void {
  let streaming = false;

  return (event) => {
    if (event.type === "step.event" && event.event.type === "text.delta") {
      if (options.verbose) {
        options.write(event.event.text);
        streaming = true;
      }
      return;
    }

    const line = describeEvent(event, options.verbose);
    if (line === undefined) return;
    if (streaming) {
      options.write("\n");
      streaming = false;
    }
    options.write(`${line}\n`);
  };
}
