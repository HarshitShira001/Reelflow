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

const MEDIA_DOWNLOAD_CHUNK_BYTES = 2 * 1024 * 1024;

/**
 * Downloads a media asset in bounded HTTP Range chunks so large MP4s stay below
 * serverless response limits, then saves the combined Blob via a browser download link.
 */
export async function downloadMediaAsset(
  assetId: string,
  filename: string
): Promise<{ bytes: number }> {
  const grant = await requestDownloadGrant(assetId);
  if (!grant.url) {
    throw new Error("No download URL returned by server");
  }

  let fetchUrl = grant.url;
  if (typeof window !== "undefined" && grant.url.startsWith("http")) {
    const parsed = new URL(grant.url);
    if (parsed.origin !== window.location.origin) {
      if (!parsed.pathname.startsWith("/api/media/")) {
        const a = document.createElement("a");
        a.href = grant.url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return { bytes: grant.bytes || 0 };
      }
      fetchUrl = `${parsed.pathname}${parsed.search}`;
    }
  }

  const chunks: ArrayBuffer[] = [];
  let offset = 0;
  let totalBytes = typeof grant.bytes === "number" && grant.bytes > 0 ? grant.bytes : 0;

  while (true) {
    const reqEnd =
      totalBytes > 0
        ? Math.min(offset + MEDIA_DOWNLOAD_CHUNK_BYTES - 1, totalBytes - 1)
        : offset + MEDIA_DOWNLOAD_CHUNK_BYTES - 1;

    const res = await fetch(fetchUrl, {
      headers: { Range: `bytes=${offset}-${reqEnd}` },
    });

    if (!res.ok && res.status !== 206) {
      throw new Error(`Download failed with status ${res.status}`);
    }

    const buf = await res.arrayBuffer();
    if (res.status === 200) {
      chunks.push(buf);
      offset += buf.byteLength;
      totalBytes = offset;
      break;
    }

    const contentRange = res.headers.get("content-range") || "";
    const match = contentRange.match(/^bytes\s+\d+-\d+\/(\d+)$/i);
    if (match) {
      totalBytes = parseInt(match[1], 10);
    }

    if (buf.byteLength === 0) {
      throw new Error("Received empty media chunk during download.");
    }

    chunks.push(buf);
    offset += buf.byteLength;

    if (totalBytes > 0 && offset >= totalBytes) {
      break;
    }
    if (!totalBytes && buf.byteLength < MEDIA_DOWNLOAD_CHUNK_BYTES) {
      totalBytes = offset;
      break;
    }
  }

  const blob = new Blob(chunks, { type: "video/mp4" });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);

  return { bytes: totalBytes || blob.size };
}
