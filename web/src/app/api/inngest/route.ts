import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { videoGenerationJob, publishSchedulerJob } from "@/lib/inngest/functions";

export const maxDuration = 300;

/**
 * Official signed Inngest workflow delivery handler.
 * System Design §7, §14: /api/inngest signed workflow delivery, no public job execution.
 */
export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [videoGenerationJob, publishSchedulerJob],
});
