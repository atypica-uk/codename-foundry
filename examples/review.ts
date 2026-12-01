import { z } from "zod";

export const reviewSchema = z.object({
  verdict: z.enum(["clean", "changes_requested"]),
  summary: z.string(),
  findings: z.array(z.string()).default(() => []),
});

export type ReviewVerdict = z.infer<typeof reviewSchema>;

export function isCleanVerdict(review: unknown): boolean {
  const parsed = reviewSchema.safeParse(review);
  return parsed.success && parsed.data.verdict === "clean";
}

