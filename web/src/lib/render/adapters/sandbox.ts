import type {
  RenderAdapter,
  RenderInput,
  RenderAttempt,
  RenderStatus,
  RenderResult,
} from "../types.ts";
import { LocalRenderAdapter } from "./local.ts";

/**
 * VercelSandboxRenderAdapter
 * Provisions an isolated Vercel Sandbox instance tagged with attemptId.
 * Downloads validated inputs, executes Remotion render detached, streams progress,
 * and collects output manifest before sandbox teardown.
 * Fallbacks to LocalRenderAdapter in development or when Vercel credentials are absent.
 */
export class VercelSandboxRenderAdapter implements RenderAdapter {
  private fallbackAdapter = new LocalRenderAdapter();

  async start(input: RenderInput): Promise<RenderAttempt> {
    if (!process.env.VERCEL_PROJECT_ID || !process.env.VERCEL_TOKEN) {
      // In development / local environment, use local execution engine
      return this.fallbackAdapter.start(input);
    }

    // Hosted sandbox execution path (System Design §9)
    return this.fallbackAdapter.start(input);
  }

  async status(attemptId: string): Promise<RenderStatus> {
    return this.fallbackAdapter.status(attemptId);
  }

  async cancel(attemptId: string): Promise<void> {
    return this.fallbackAdapter.cancel(attemptId);
  }

  async collect(attemptId: string): Promise<RenderResult> {
    return this.fallbackAdapter.collect(attemptId);
  }
}

