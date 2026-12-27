/**
 * Mera Music AI - Agnes Video Worker
 * Deploy this file as the Cloudflare Worker script for mera-music-ai-video.
 * Required secret: AGNES_API_KEY
 */
const ORIGIN = "https://pa12345pp-cmyk.github.io";
const API = "https://apihub.agnes-ai.com";
const MODEL = "agnes-video-2.5-flash";
const MAX_BODY = 28 * 1024 * 1024;

function cors(extra = {}) {
  return {
    "Access-Control-Allow-Origin": ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    ...extra
  };
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: cors({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
  });
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors() });
    if (request.headers.get("Origin") && request.headers.get("Origin") !== ORIGIN) return json({ error: "origin_not_allowed" }, 403);
    if (!env.AGnes_API_KEY && !env.AGNES_API_KEY) return json({ error: "server_secret_missing", message: "AGNES_API_KEY secret is not configured." }, 500);
    const key = env.AGNES_API_KEY || env.AGnes_API_KEY;

    if (request.method === "GET" && url.pathname.endsWith("/status")) {
      const videoId = url.searchParams.get("video_id");
      if (!videoId || !/^[A-Za-z0-9_-]{4,160}$/.test(videoId)) return json({ error: "invalid_video_id" }, 400);
      const poll = new URL(API + "/agnesapi");
      poll.searchParams.set("video_id", videoId);
      poll.searchParams.set("model_name", MODEL);
      const response = await fetch(poll, { headers: { Authorization: "Bearer " + key } });
      const body = await response.text();
      return new Response(body, { status: response.status, headers: cors({ "Content-Type": response.headers.get("Content-Type") || "application/json", "Cache-Control": "no-store" }) });
    }

    if (request.method === "POST" && (url.pathname.endsWith("/generate") || url.pathname === "/")) {
      const length = Number(request.headers.get("Content-Length") || 0);
      if (length > MAX_BODY) return json({ error: "upload_too_large", message: "Audio plus image must be under 28 MB." }, 413);
      let input;
      try { input = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      const { audio, image, prompt, seconds = 10, aspect_ratio = "9:16" } = input || {};
      const dataUri = value => typeof value === "string" && /^data:(audio\/(mpeg|wav|mp3|mp4|ogg|x-wav)|image\/(jpeg|png));base64,[A-Za-z0-9+/=\r\n]+$/.test(value);
      if (!dataUri(audio) || !dataUri(image) || typeof prompt !== "string" || prompt.trim().length < 5) {
        return json({ error: "invalid_input", message: "Valid audio/image data URLs and a prompt are required." }, 400);
      }
      if (audio.length + image.length > MAX_BODY) return json({ error: "upload_too_large", message: "Audio plus image must be under 28 MB." }, 413);
      const duration = Math.max(4, Math.min(12, Number(seconds) || 10));
      const ratios = new Set(["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"]);
      const payload = {
        model: MODEL,
        prompt: prompt.trim().slice(0, 1600) + ". Preserve the supplied character identity and synchronize visual motion to the supplied music.",
        mode: "reference",
        images: [image],
        audios: [audio],
        seconds: String(duration),
        size: "720P",
        aspect_ratio: ratios.has(aspect_ratio) ? aspect_ratio : "9:16",
        n: 1
      };
      let response, bodyText = "";
      // Retry only transient queue/server overloads; never retry auth, validation or billing errors.
      for (let attempt = 0; attempt < 4; attempt++) {
        response = await fetch(API + "/v1/videos", {
          method: "POST",
          headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        bodyText = await response.text();
        let parsed;
        try { parsed = JSON.parse(bodyText); } catch { parsed = null; }
        const queueFull = response.status === 503 && /queue_full|queue is full/i.test(bodyText);
        const transient = [429, 500, 502, 503, 504, 520, 522, 524].includes(response.status);
        if (response.ok || !transient || attempt === 3) {
          return new Response(bodyText || JSON.stringify({ error: "empty_provider_response" }), {
            status: response.status, headers: cors({ "Content-Type": "application/json", "Cache-Control": "no-store" })
          });
        }
        await wait(queueFull ? 5000 * (attempt + 1) : 1500 * (2 ** attempt));
      }
      return json({ error: "provider_unavailable", message: "Agnes video service is temporarily unavailable." }, 503);
    }
    return json({ service: "Mera Music AI Video Worker", provider: "Agnes AI", model: MODEL, status: "ready" });
  }
};
