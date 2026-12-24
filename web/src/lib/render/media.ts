import type { PlanV2 } from "../storyboards.ts";

interface PixabayVideoHit {
  id: number;
  duration?: number;
  picture_id?: string;
  videos?: Record<string, { url?: string; width?: number; height?: number }>;
}

interface PixabayImageHit {
  id: number;
  largeImageURL?: string;
  webformatURL?: string;
  previewURL?: string;
}

async function searchPixabayVideoUrl(query: string, apiKey: string): Promise<{ videoUrl: string; previewImage?: string } | null> {
  const clean = query.replace(/[^\w\s-]/g, " ").trim().slice(0, 80);
  if (!clean || !apiKey) return null;

  try {
    const res = await fetch(
      `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(clean)}&per_page=5&video_type=all`,
      {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; ReelFlow/1.0)", Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { hits?: PixabayVideoHit[] };
    const hit = data.hits?.[0];
    if (!hit?.videos) return null;
    const best = hit.videos.large || hit.videos.medium || hit.videos.small || hit.videos.tiny;
    if (!best?.url) return null;
    return {
      videoUrl: best.url,
      previewImage: hit.picture_id ? `https://i.vimeocdn.com/video/${hit.picture_id}_640x360.jpg` : undefined,
    };
  } catch {
    return null;
  }
}

async function searchPixabayImageUrl(query: string, apiKey: string): Promise<{ imageUrl: string; previewImage?: string } | null> {
  const clean = query.replace(/[^\w\s-]/g, " ").trim().slice(0, 80);
  if (!clean || !apiKey) return null;

  try {
    const res = await fetch(
      `https://pixabay.com/api/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(clean)}&image_type=photo&orientation=vertical&per_page=5`,
      {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; ReelFlow/1.0)", Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { hits?: PixabayImageHit[] };
    const hit = data.hits?.[0];
    const imageUrl = hit?.largeImageURL || hit?.webformatURL;
    if (!imageUrl) return null;
    return { imageUrl, previewImage: hit?.previewURL || imageUrl };
  } catch {
    return null;
  }
}

async function searchPexelsImageUrl(query: string, apiKey: string): Promise<{ imageUrl: string; previewImage?: string } | null> {
  const clean = query.replace(/[^\w\s-]/g, " ").trim().slice(0, 80);
  if (!clean || !apiKey) return null;

  try {
    const res = await fetch(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(clean)}&orientation=portrait&per_page=5`,
      {
        headers: { Authorization: apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      photos?: Array<{ src?: { portrait?: string; large2x?: string; large?: string; medium?: string } }>;
    };
    const photo = data.photos?.[0];
    const imageUrl = photo?.src?.portrait || photo?.src?.large2x || photo?.src?.large;
    if (!imageUrl) return null;
    return { imageUrl, previewImage: photo?.src?.medium || imageUrl };
  } catch {
    return null;
  }
}

async function searchPexelsVideoUrl(query: string, apiKey: string): Promise<{ videoUrl: string; previewImage?: string } | null> {
  const clean = query.replace(/[^\w\s-]/g, " ").trim().slice(0, 80);
  if (!clean || !apiKey) return null;

  try {
    const res = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(clean)}&orientation=portrait&per_page=5`,
      {
        headers: { Authorization: apiKey },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      videos?: Array<{
        image?: string;
        video_files?: Array<{ file_type?: string; link?: string; width?: number; height?: number; quality?: string }>;
      }>;
    };
    for (const vid of data.videos || []) {
      const mp4 = (vid.video_files || []).filter((f) => f.file_type === "video/mp4" && f.link);
      if (!mp4.length) continue;
      const portrait =
        mp4.find((f) => (f.width || 0) <= (f.height || 0) && (f.quality === "hd" || (f.width || 0) >= 720)) ||
        mp4.find((f) => (f.width || 0) <= (f.height || 0)) ||
        mp4[0];
      if (portrait?.link) {
        return { videoUrl: portrait.link, previewImage: vid.image };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve remote Pixabay / Pexels stock media URLs in Next.js/Inngest
 * so the isolated render sandbox needs zero stock-media API keys.
 */
export async function enrichPlanMediaUrls(plan: PlanV2): Promise<PlanV2> {
  const pixabayKey = process.env.PIXABAY_API_KEY || "";
  const pexelsKey = process.env.PEXELS_API_KEY || "";
  if (!pixabayKey && !pexelsKey) return plan;

  const enrichedScenes: PlanV2["scenes"] = [];
  for (const scene of plan.scenes) {
    const component = scene.visual?.component || "cinematic";
    const isCinematic = component === "cinematic";
    const data = { ...(scene.visual?.data || {}) } as Record<string, unknown>;
    const searchQuery =
      (typeof data.searchQuery === "string" && data.searchQuery.trim()) ||
      (isCinematic ? `${plan.title} ${scene.kicker || scene.title}` : scene.kicker || scene.title || plan.title);
    const fallbackQuery = scene.kicker || plan.title || "science technology";

    if (isCinematic && !data.videoUrl && !data.bgVideoUrl) {
      let vid =
        (pixabayKey ? await searchPixabayVideoUrl(searchQuery, pixabayKey) : null) ||
        (pixabayKey && fallbackQuery !== searchQuery ? await searchPixabayVideoUrl(fallbackQuery, pixabayKey) : null);
      if (!vid && pexelsKey) {
        vid =
          (await searchPexelsVideoUrl(searchQuery, pexelsKey)) ||
          (fallbackQuery !== searchQuery ? await searchPexelsVideoUrl(fallbackQuery, pexelsKey) : null);
      }
      if (vid) {
        data.videoUrl = vid.videoUrl;
        data.bgVideoUrl = vid.videoUrl;
        if (vid.previewImage) data.previewImage = vid.previewImage;
      }
    }

    if (!data.imageUrl && !data.bgImageUrl) {
      let img =
        (pixabayKey ? await searchPixabayImageUrl(searchQuery, pixabayKey) : null) ||
        (pixabayKey && fallbackQuery !== searchQuery ? await searchPixabayImageUrl(fallbackQuery, pixabayKey) : null);
      if (!img && pexelsKey) {
        img =
          (await searchPexelsImageUrl(searchQuery, pexelsKey)) ||
          (fallbackQuery !== searchQuery ? await searchPexelsImageUrl(fallbackQuery, pexelsKey) : null);
      }
      if (img) {
        data.imageUrl = img.imageUrl;
        data.bgImageUrl = img.imageUrl;
        if (!data.previewImage) data.previewImage = img.previewImage || img.imageUrl;
      }
    }

    enrichedScenes.push({
      ...scene,
      visual: {
        ...scene.visual,
        data,
      },
    });
  }

  return {
    ...plan,
    scenes: enrichedScenes,
  };
}
