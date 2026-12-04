**@foundry/core**

***

# @foundry/core

## Classes

- [AttemptUsageTracker](classes/AttemptUsageTracker.md)
- [FoundryError](classes/FoundryError.md)
- [WorkflowError](classes/WorkflowError.md)

## Interfaces

- [ArtifactSpec](interfaces/ArtifactSpec.md)
- [Attachment](interfaces/Attachment.md)
- [Budget](interfaces/Budget.md)
- [CapabilitySet](interfaces/CapabilitySet.md)
- [CommandInput](interfaces/CommandInput.md)
- [CommandResult](interfaces/CommandResult.md)
- [Foundry](interfaces/Foundry.md)
- [FoundryConfig](interfaces/FoundryConfig.md)
- [FoundryErrorOptions](interfaces/FoundryErrorOptions.md)
- [IsolatedRuntimeOptions](interfaces/IsolatedRuntimeOptions.md)
- [LoopDescriptor](interfaces/LoopDescriptor.md)
- [ParallelDescriptor](interfaces/ParallelDescriptor.md)
- [RawEvent](interfaces/RawEvent.md)
- [RepoState](interfaces/RepoState.md)
- [RetryConfig](interfaces/RetryConfig.md)
- [RunInput](interfaces/RunInput.md)
- [RunResult](interfaces/RunResult.md)
- [RunUsage](interfaces/RunUsage.md)
- [SessionUsage](interfaces/SessionUsage.md)
- [StepDescriptor](interfaces/StepDescriptor.md)
- [ToolContext](interfaces/ToolContext.md)
- [ToolDescriptor](interfaces/ToolDescriptor.md)
- [ToolResult](interfaces/ToolResult.md)
- [WorkflowContext](interfaces/WorkflowContext.md)
- [WorkflowDescriptor](interfaces/WorkflowDescriptor.md)
- [WorkflowInput](interfaces/WorkflowInput.md)
- [WorkflowResult](interfaces/WorkflowResult.md)

## Type Aliases

- [AgentDescriptor](type-aliases/AgentDescriptor.md)
- [AgentsConfig](type-aliases/AgentsConfig.md)
- [ConcreteModel](type-aliases/ConcreteModel.md)
- [FoundryErrorCode](type-aliases/FoundryErrorCode.md)
- [FoundryErrorKind](type-aliases/FoundryErrorKind.md)
- [FoundryEvent](type-aliases/FoundryEvent.md)
- [Json](type-aliases/Json.md)
- [JSONSchema](type-aliases/JSONSchema.md)
- [ModelPolicy](type-aliases/ModelPolicy.md)
- [ModelRef](type-aliases/ModelRef.md)
- [ModelTier](type-aliases/ModelTier.md)
- [PermissionRule](type-aliases/PermissionRule.md)
- [RepoCapture](type-aliases/RepoCapture.md)
- [RunStatus](type-aliases/RunStatus.md)
- [RuntimeOptions](type-aliases/RuntimeOptions.md)
- [StepPromptContext](type-aliases/StepPromptContext.md)
- [TierModels](type-aliases/TierModels.md)
- [WorkflowEvent](type-aliases/WorkflowEvent.md)
- [WorkflowNode](type-aliases/WorkflowNode.md)

## Variables

- [DEFAULT\_GATE\_TIMEOUT\_MS](variables/DEFAULT_GATE_TIMEOUT_MS.md)
- [DEFAULT\_RETRY](variables/DEFAULT_RETRY.md)
- [GATE\_OUTPUT\_LIMIT\_BYTES](variables/GATE_OUTPUT_LIMIT_BYTES.md)
- [KNOWN\_TOOLS](variables/KNOWN_TOOLS.md)
- [MAX\_GATE\_TIMEOUT\_MS](variables/MAX_GATE_TIMEOUT_MS.md)
- [VERSION](variables/VERSION.md)

## Functions

- [addRunUsage](functions/addRunUsage.md)
- [classifyRunError](functions/classifyRunError.md)
- [composeBudgets](functions/composeBudgets.md)
- [createAttemptUsageTracker](functions/createAttemptUsageTracker.md)
- [createFoundry](functions/createFoundry.md)
- [defineAgent](functions/defineAgent.md)
- [defineConfig](functions/defineConfig.md)
- [defineModelPolicy](functions/defineModelPolicy.md)
- [defineTool](functions/defineTool.md)
- [defineWorkflow](functions/defineWorkflow.md)
- [emptyRunUsage](functions/emptyRunUsage.md)
- [exceededDimension](functions/exceededDimension.md)
- [intersectCapabilities](functions/intersectCapabilities.md)
- [isBudgetExhausted](functions/isBudgetExhausted.md)
- [isFoundryError](functions/isFoundryError.md)
- [isRepoState](functions/isRepoState.md)
- [loadAgents](functions/loadAgents.md)
- [remainingBudget](functions/remainingBudget.md)
- [resolveModel](functions/resolveModel.md)
- [resolveModels](functions/resolveModels.md)
- [resolveRetryConfig](functions/resolveRetryConfig.md)
- [retryDelayMs](functions/retryDelayMs.md)
- [runWorkflow](functions/runWorkflow.md)
- [sessionUsageFromInfo](functions/sessionUsageFromInfo.md)
- [streamWorkflow](functions/streamWorkflow.md)
- [usageToJson](functions/usageToJson.md)
- [validateBudget](functions/validateBudget.md)
- [validateCapabilities](functions/validateCapabilities.md)
- [validateRepoCapture](functions/validateRepoCapture.md)
