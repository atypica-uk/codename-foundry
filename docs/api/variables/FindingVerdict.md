[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / FindingVerdict

# Variable: FindingVerdict

> `const` **FindingVerdict**: `ZodObject`\<\{ `reason`: `ZodString`; `verdict`: `ZodEnum`\<\{ `confirmed`: `"confirmed"`; `refuted`: `"refuted"`; \}\>; \}, `$strip`\>

The fixed per-finding verdict a verifier must return.

Extra keys are stripped. A missing or unknown verdict, or a blank reason,
fails validation.
