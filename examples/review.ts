import { z } from "zod";

export const reviewSchema = z
  .object({
    verdict: z.enum(["clean", "changes_requested"]),
    summary: z.string(),
    findings: z.array(z.string()).default(() => []),
  })
  .superRefine((review, ctx) => {
    if (review.verdict === "clean" && review.findings.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["findings"],
        message: "A clean review must not include findings",
      });
    }
    if (review.verdict === "changes_requested" && review.findings.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["findings"],
        message: "A changes_requested review must include at least one finding",
      });
    }
  });

export type ReviewVerdict = z.infer<typeof reviewSchema>;

export function isCleanVerdict(review: unknown): boolean {
  const parsed = reviewSchema.safeParse(review);
  return parsed.success && parsed.data.verdict === "clean";
}
