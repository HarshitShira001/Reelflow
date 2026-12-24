const DEFAULT_PRIMARY_GEMINI_MODEL = "gemini-3.5-flash";
const FALLBACK_GEMINI_MODEL = "gemini-3.5-flash-lite";

export interface GeminiFetchParams {
  label: string;
  apiKey?: string;
  defaultModel?: string;
  fallbackModel?: string;
  primaryTimeoutMs?: number;
  fallbackTimeoutMs?: number;
  request: {
    method?: string;
    headers?: Record<string, string>;
    body: string;
  };
}

/**
 * Resolves deduplicated Gemini candidate models, prioritizing configured/primary
 * before falling back to the low-latency lite tier when the primary is unavailable.
 */
export function resolveGeminiCandidateModels(
  defaultModel = DEFAULT_PRIMARY_GEMINI_MODEL,
  fallbackModel = FALLBACK_GEMINI_MODEL
): string[] {
  const configured = process.env.GEMINI_MODEL?.trim();
  const candidates = [configured || defaultModel, defaultModel, fallbackModel];
  return candidates.filter((m, idx) => Boolean(m) && candidates.indexOf(m) === idx);
}

/**
 * Calls the Gemini generateContent endpoint across the configured candidate models,
 * falling back cleanly on non-OK HTTP statuses (e.g. 503/429/404) or timeouts.
 */
export async function fetchGeminiGenerateContent(
  params: GeminiFetchParams
): Promise<Response | null> {
  const apiKey = params.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "mock-gemini-key") {
    return null;
  }

  const models = resolveGeminiCandidateModels(params.defaultModel, params.fallbackModel);
  const primaryTimeout = params.primaryTimeoutMs ?? 20000;
  const fallbackTimeout = params.fallbackTimeoutMs ?? primaryTimeout;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const isLast = i === models.length - 1;
    const timeoutMs = i === 0 && !isLast ? primaryTimeout : fallbackTimeout;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    try {
      const res = await fetch(url, {
        method: params.request.method ?? "POST",
        headers: params.request.headers ?? { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        body: params.request.body,
      });

      if (res.ok) {
        return res;
      }

      const errText = await res.text().catch(() => "");
      console.warn(
        `[gemini:${params.label}] model=${model} status=${res.status}: ${errText.slice(0, 200)}`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[gemini:${params.label}] model=${model} failed: ${msg}`);
    }
  }

  return null;
}
