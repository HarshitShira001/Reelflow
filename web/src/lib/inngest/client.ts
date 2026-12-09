import { Inngest } from "inngest";

/**
 * Inngest client for ReelFlow durable workflow orchestration.
 * Pinned per System Design §8 and API Design §14.
 */
const isDev = process.env.NODE_ENV !== "production" || process.env.INNGEST_DEV === "1";

export const inngest = new Inngest({
  id: "reelflow",
  baseUrl: process.env.INNGEST_BASE_URL || (isDev ? "http://127.0.0.1:8288" : undefined),
  eventKey: process.env.INNGEST_EVENT_KEY,
  signingKey: process.env.INNGEST_SIGNING_KEY,
  isDev,
});

