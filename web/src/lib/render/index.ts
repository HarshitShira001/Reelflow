import { RenderAdapter } from "./types";
import { LocalRenderAdapter } from "./adapters/local";
import { VercelSandboxRenderAdapter } from "./adapters/sandbox";

export * from "./types";
export * from "./slots";
export * from "./adapters/local";
export * from "./adapters/sandbox";

let renderAdapterInstance: RenderAdapter | null = null;

/**
 * Factory to retrieve the configured RenderAdapter.
 * System Design §9: "Implement RenderAdapter.start(input), status(attempt), cancel(attempt) and collect(attempt).
 * Keep LocalRenderAdapter for development and implement VercelSandboxRenderAdapter behind the same interface."
 */
export function getRenderAdapter(): RenderAdapter {
  if (renderAdapterInstance) return renderAdapterInstance;

  const mode = process.env.RENDER_ADAPTER || (process.env.NODE_ENV === "production" ? "sandbox" : "local");

  if (mode === "sandbox") {
    renderAdapterInstance = new VercelSandboxRenderAdapter();
  } else {
    renderAdapterInstance = new LocalRenderAdapter();
  }

  return renderAdapterInstance;
}

