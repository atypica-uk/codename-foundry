import { FoundryError, type FoundryErrorOptions } from "../runtime/errors";

export interface WorkflowErrorOptions extends FoundryErrorOptions {
  stepID?: string;
}

/** A workflow error: a `FoundryError` carrying the failing `stepID` when known. */
export class WorkflowError extends FoundryError {
  readonly stepID?: string;

  constructor(options: WorkflowErrorOptions) {
    super(options);
    this.name = "WorkflowError";
    this.stepID = options.stepID;
  }
}
