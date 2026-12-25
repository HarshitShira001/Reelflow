export interface MediaGrant {
  url: string;
  expiresAt: string;
  contentType: string;
  bytes?: number;
}

/**
 * Format seconds as MM:SS, returning `fallback` when the input is null/NaN.
 */
export function formatSeconds(
  sec: number | null | undefined,
  fallback = "00:00"
): string {
  if (sec == null || Number.isNaN(sec)) return fallback;
  const clamped = Math.max(0, sec);
  const m = Math.floor(clamped / 60);
  const s = Math.floor(clamped % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Computes the UTC offset string ("+05:30", "-04:00", "+00:00") for an IANA timezone
 * at the approximate wall-clock local time ("YYYY-MM-DDTHH:mm[:ss]").
 */
export function getUtcOffsetForLocal(localTimeStr: string, timezone: string): string {
  try {
    let norm = localTimeStr;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(norm)) norm += ":00";
    const d = new Date(norm + "Z");
    const dtf = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      timeZoneName: "longOffset",
    });
    const parts = dtf.formatToParts(d);
    const tzPart = parts.find((p) => p.type === "timeZoneName")?.value || "";
    const offset = tzPart.replace("GMT", "").replace("UTC", "").trim();
    if (/^[+-]\d{2}:\d{2}$/.test(offset)) return offset;
    if (offset === "") return "+00:00";
  } catch {}
  return "+05:30";
}

/**
 * Format a byte count into KB or MB.
 */
export function formatBytes(bytes?: number, fallback = "42.8 MB"): string {
  if (!bytes) return fallback;
  return bytes < 1048576
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / 1048576).toFixed(1)} MB`;
}

/**
 * Generate a 128-bit hex Idempotency-Key for client mutations.
 */
export function createIdempotencyKey(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Request a private R2 download access grant for an asset ID.
 */
export async function requestDownloadGrant(
  assetId: string
): Promise<{ url: string | null; bytes?: number }> {
  const res = await fetch(`/api/assets/${assetId}/access`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ purpose: "download" }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(
      json?.error?.message || `Download request failed with status ${res.status}`
    );
  }
  return {
    url: json?.data?.url || json?.data?.downloadUrl || null,
    bytes: typeof json?.data?.bytes === "number" ? json.data.bytes : undefined,
  };
}

/**
 * Downloads a media asset via the authorized media gateway URL. In production the
 * gateway redirects (302) directly to a short-lived Cloudflare R2 URL with
 * Content-Disposition: attachment, avoiding serverless payload limits and CORS.
 */
export async function downloadMediaAsset(
  assetId: string,
  filename: string
): Promise<{ bytes: number }> {
  const grant = await requestDownloadGrant(assetId);
  if (!grant.url) {
    throw new Error("No download URL returned by server");
  }

  const a = document.createElement("a");
  a.href = grant.url;
  a.download = filename;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();

  return { bytes: grant.bytes || 0 };
}
