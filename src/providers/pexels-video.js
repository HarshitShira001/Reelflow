/**
 * ReelFlow — Cinematic Video Footage Provider
 * Supports Pixabay Video API (instant 100% free keys) and Pexels Video API.
 * Fetches real 4K/HD video footage matching scene topics and keywords.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

export class PexelsVideoProvider {
  constructor() {
    this.pixabayApiKey = process.env.PIXABAY_API_KEY || '';
    this.pexelsApiKey = process.env.PEXELS_API_KEY || '';
  }

  /**
   * Search Pixabay Video API (Primary free provider — instant keys).
   */
  async searchPixabayVideo({ query, perPage = 5 }) {
    if (!this.pixabayApiKey) return null;

    const cleanQuery = String(query || '')
      .replace(/[^\w\s-]/g, ' ')
      .trim()
      .slice(0, 80);

    if (!cleanQuery) return null;

    const url = `https://pixabay.com/api/videos/?key=${this.pixabayApiKey}&q=${encodeURIComponent(cleanQuery)}&per_page=${perPage}&video_type=all`;

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) {
        console.warn(`[PixabayVideo] API error ${res.status}: ${res.statusText}`);
        return null;
      }

      const data = await res.json();
      const hits = Array.isArray(data.hits) ? data.hits : [];
      if (hits.length === 0) {
        console.log(`[PixabayVideo] No videos found for query: "${cleanQuery}"`);
        return null;
      }

      const hit = hits[0];
      const videoFiles = hit.videos || {};
      const best = videoFiles.large || videoFiles.medium || videoFiles.small || videoFiles.tiny;
      if (!best?.url) return null;

      return {
        id: hit.id,
        url: best.url,
        width: best.width,
        height: best.height,
        duration: hit.duration || 10,
        previewImage: hit.picture_id ? `https://i.vimeocdn.com/video/${hit.picture_id}_640x360.jpg` : undefined,
        source: 'pixabay',
      };
    } catch (err) {
      console.warn(`[PixabayVideo] Search failed for "${cleanQuery}":`, err?.message || err);
      return null;
    }
  }

  /**
   * Search Pixabay for vertical high-resolution photos/illustrations.
   */
  async searchPixabayImage({ query, perPage = 5 }) {
    if (!this.pixabayApiKey) return null;

    const cleanQuery = String(query || '')
      .replace(/[^\w\s-]/g, ' ')
      .trim()
      .slice(0, 80);

    if (!cleanQuery) return null;

    const url = `https://pixabay.com/api/?key=${this.pixabayApiKey}&q=${encodeURIComponent(cleanQuery)}&image_type=photo&orientation=vertical&per_page=${perPage}`;

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ReelFlow/1.0)', Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) return null;

      const data = await res.json();
      const hits = Array.isArray(data.hits) ? data.hits : [];
      if (hits.length === 0) return null;

      const hit = hits[0];
      const imageUrl = hit.largeImageURL || hit.webformatURL;
      if (!imageUrl) return null;

      return {
        id: hit.id,
        imageUrl,
        altImageUrl: hit.webformatURL && hit.webformatURL !== imageUrl ? hit.webformatURL : hit.previewURL,
        previewImage: hit.previewURL,
        width: hit.imageWidth,
        height: hit.imageHeight,
        source: 'pixabay-image',
      };
    } catch {
      return null;
    }
  }

  /**
   * Search Pexels Photos API (fallback when Pixabay image CDN rate-limits).
   */
  async searchPexelsImage({ query, orientation = 'portrait', perPage = 5 }) {
    if (!this.pexelsApiKey) return null;

    const cleanQuery = String(query || '')
      .replace(/[^\w\s-]/g, ' ')
      .trim()
      .slice(0, 80);

    if (!cleanQuery) return null;

    const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(cleanQuery)}&orientation=${orientation}&per_page=${perPage}`;
    try {
      const res = await fetch(url, {
        headers: { Authorization: this.pexelsApiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const photo = Array.isArray(data.photos) ? data.photos[0] : null;
      const imageUrl = photo?.src?.portrait || photo?.src?.large2x || photo?.src?.large;
      if (!imageUrl) return null;
      return {
        id: photo.id,
        imageUrl,
        previewImage: photo.src?.medium || imageUrl,
        width: photo.width,
        height: photo.height,
        source: 'pexels-image',
      };
    } catch {
      return null;
    }
  }

  /**
   * Search Pexels Video API (Secondary provider if key is available).
   */
  async searchPexelsVideo({ query, orientation = 'portrait', perPage = 5 }) {
    if (!this.pexelsApiKey) return null;

    const cleanQuery = String(query || '')
      .replace(/[^\w\s-]/g, ' ')
      .trim()
      .slice(0, 80);

    if (!cleanQuery) return null;

    const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(cleanQuery)}&orientation=${orientation}&per_page=${perPage}`;

    try {
      const res = await fetch(url, {
        headers: { Authorization: this.pexelsApiKey },
        signal: AbortSignal.timeout(12000),
      });

      if (!res.ok) return null;

      const data = await res.json();
      const videos = Array.isArray(data.videos) ? data.videos : [];
      if (videos.length === 0) return null;

      for (const video of videos) {
        const files = Array.isArray(video.video_files) ? video.video_files : [];
        const mp4Files = files.filter(f => f.file_type === 'video/mp4' && f.link);
        if (mp4Files.length === 0) continue;

        const portraitHd = mp4Files.find(f => f.width <= f.height && (f.quality === 'hd' || f.width >= 720));
        if (portraitHd) {
          return {
            id: video.id,
            url: portraitHd.link,
            width: portraitHd.width,
            height: portraitHd.height,
            duration: video.duration || 10,
            previewImage: video.image,
            source: 'pexels',
          };
        }

        const portraitAny = mp4Files.find(f => f.width <= f.height);
        if (portraitAny) {
          return {
            id: video.id,
            url: portraitAny.link,
            width: portraitAny.width,
            height: portraitAny.height,
            duration: video.duration || 10,
            previewImage: video.image,
            source: 'pexels',
          };
        }

        mp4Files.sort((a, b) => (b.width * b.height) - (a.width * a.height));
        const best = mp4Files[0];
        return {
          id: video.id,
          url: best.link,
          width: best.width,
          height: best.height,
          duration: video.duration || 10,
          previewImage: video.image,
          source: 'pexels',
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Download video or image from direct URL to local file with polite headers & 429 retry.
   */
  async downloadVideo({ url, outputPath }) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        const res = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: '*/*',
          },
          signal: AbortSignal.timeout(30000),
        });
        if (res.status === 429 && attempt === 0) {
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }
        if (!res.ok) {
          throw new Error(`Failed to download media: ${res.status} ${res.statusText}`);
        }

        const fileStream = fs.createWriteStream(outputPath);
        // @ts-ignore
        await pipeline(Readable.fromWeb(res.body), fileStream);
        return fs.existsSync(outputPath) && fs.statSync(outputPath).size > 1000;
      } catch (err) {
        if (attempt === 1) {
          console.warn(`[VideoFootage] Download failed for ${url}:`, err?.message || err);
        }
        if (fs.existsSync(outputPath)) {
          try { fs.unlinkSync(outputPath); } catch {}
        }
      }
    }
    return false;
  }

  /**
   * Orchestrate video lookup and acquisition for a scene.
   * Checks Pixabay first, then Pexels, with automatic keyword fallbacks.
   */
  async fetchVideoForScene({ sceneId, query, fallbackQuery, workDir }) {
    const hasAnyKey = Boolean(this.pixabayApiKey || this.pexelsApiKey);
    if (!hasAnyKey) {
      return { success: false, reason: 'NO_API_KEY' };
    }

    const outputPath = path.join(workDir, `${sceneId}-bg.mp4`);

    // Cached check
    if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 5000) {
      return { success: true, videoPath: outputPath };
    }

    let video = null;

    // 1. Try Pixabay
    if (this.pixabayApiKey) {
      video = await this.searchPixabayVideo({ query });
      if (!video && fallbackQuery && fallbackQuery !== query) {
        video = await this.searchPixabayVideo({ query: fallbackQuery });
      }
    }

    // 2. Try Pexels if no video yet
    if (!video && this.pexelsApiKey) {
      video = await this.searchPexelsVideo({ query });
      if (!video && fallbackQuery && fallbackQuery !== query) {
        video = await this.searchPexelsVideo({ query: fallbackQuery });
      }
    }

    // 3. Also fetch vertical high-res image
    let image = null;
    let imagePath = null;
    if (this.pixabayApiKey) {
      image = await this.searchPixabayImage({ query });
      if (!image && fallbackQuery && fallbackQuery !== query) {
        image = await this.searchPixabayImage({ query: fallbackQuery });
      }
      if (image?.imageUrl) {
        const imgOut = path.join(workDir, `${sceneId}-img.jpg`);
        const imgOk = await this.downloadVideo({ url: image.imageUrl, outputPath: imgOut });
        if (imgOk) imagePath = imgOut;
      }
    }

    if (!video && !image) {
      return { success: false, reason: 'NOT_FOUND' };
    }

    if (video) {
      console.log(`[VideoFootage] Found ${video.source} video for scene ${sceneId}: ${video.width}x${video.height} (${video.duration}s)...`);
      const downloaded = await this.downloadVideo({ url: video.url, outputPath });

      return {
        success: true,
        videoPath: downloaded ? outputPath : undefined,
        videoUrl: video.url,
        previewImage: video.previewImage || image?.imageUrl,
        imagePath,
        imageUrl: image?.imageUrl,
        duration: video.duration,
        source: video.source,
      };
    }

    // High-res image fallback
    console.log(`[VideoFootage] Using high-res image for scene ${sceneId}: "${image.imageUrl.slice(0, 50)}..."`);
    return {
      success: true,
      imagePath,
      imageUrl: image.imageUrl,
      previewImage: image.previewImage || image.imageUrl,
      duration: 10,
      source: 'pixabay-image',
    };
  }

  /**
   * Search and download a high-res vertical photo specifically for diagram/flow scenes.
   * Falls back to Pexels if Pixabay fails or rate-limits.
   */
  async fetchImageForScene({ sceneId, query, fallbackQuery, workDir }) {
    if (!this.pixabayApiKey && !this.pexelsApiKey) return { success: false, reason: 'NO_API_KEY' };

    const imgOut = path.join(workDir, `${sceneId}-img.jpg`);
    if (fs.existsSync(imgOut) && fs.statSync(imgOut).size > 1000) {
      return { success: true, imagePath: imgOut, source: 'cache' };
    }

    let image = null;
    if (this.pixabayApiKey) {
      image = await this.searchPixabayImage({ query });
      if (!image && fallbackQuery && fallbackQuery !== query) {
        image = await this.searchPixabayImage({ query: fallbackQuery });
      }
    }

    if (image?.imageUrl) {
      let ok = await this.downloadVideo({ url: image.imageUrl, outputPath: imgOut });
      if (!ok && image.altImageUrl) {
        ok = await this.downloadVideo({ url: image.altImageUrl, outputPath: imgOut });
      }
      if (ok) {
        return {
          success: true,
          imagePath: imgOut,
          imageUrl: image.imageUrl,
          previewImage: image.previewImage || image.imageUrl,
          source: 'pixabay-image',
        };
      }
    }

    if (this.pexelsApiKey) {
      const pexImg =
        (await this.searchPexelsImage({ query })) ||
        (fallbackQuery && fallbackQuery !== query ? await this.searchPexelsImage({ query: fallbackQuery }) : null);
      if (pexImg?.imageUrl && (await this.downloadVideo({ url: pexImg.imageUrl, outputPath: imgOut }))) {
        return {
          success: true,
          imagePath: imgOut,
          imageUrl: pexImg.imageUrl,
          previewImage: pexImg.previewImage || pexImg.imageUrl,
          source: 'pexels-image',
        };
      }
    }

    return { success: false, reason: image ? 'DOWNLOAD_FAILED' : 'NOT_FOUND' };
  }
}
