import { GoogleGenAI } from '@google/genai';
import type { JingleBrief } from './geminiMusic.ts';

const OPENROUTER_VIDEOS_URL = 'https://openrouter.ai/api/v1/videos';
const DEFAULT_OPENROUTER_VIDEO_MODEL = 'alibaba/happywan';

export interface StoryboardScenePrompt {
  sceneId: 'intro' | 'showcase' | 'dynamic' | 'closing';
  titleEs: string;
  timeWindow: string;
  prompt: string;
}

export interface StoryboardClipResult {
  sceneId: 'intro' | 'showcase' | 'dynamic' | 'closing';
  titleEs: string;
  videoBuffer: Buffer;
  model: string;
  jobId: string;
}

export class OpenRouterVideoError extends Error {
  httpStatus: number;
  responseBody: unknown;

  constructor(message: string, httpStatus: number, responseBody: unknown) {
    super(message);
    this.name = 'OpenRouterVideoError';
    this.httpStatus = httpStatus;
    this.responseBody = responseBody;
  }
}

export function isOpenRouterConfigured(): boolean {
  const key = process.env.OPENROUTER_API_KEY;
  return Boolean(key && key.trim() && key !== 'MY_OPENROUTER_API_KEY');
}

export function getOpenRouterVideoModel(): string {
  const configured = process.env.OPENROUTER_VIDEO_MODEL?.trim();
  return configured || DEFAULT_OPENROUTER_VIDEO_MODEL;
}

function getOpenRouterApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key || !key.trim() || key === 'MY_OPENROUTER_API_KEY') {
    throw new Error(
      'Falta configurar OPENROUTER_API_KEY en el archivo .env para generar videos con OpenRouter.',
    );
  }
  return key.trim();
}

function assertSafeHttpsUrl(rawUrl: string, allowedHosts?: string[]): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('La URL de OpenRouter debe usar HTTPS.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    hostname.startsWith('172.16.') ||
    hostname === '169.254.169.254'
  ) {
    throw new Error('Host no permitido para descarga de video.');
  }
  if (allowedHosts && allowedHosts.length > 0) {
    const ok = allowedHosts.some(
      (allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`),
    );
    if (!ok) {
      throw new Error(`Host inesperado en polling_url de OpenRouter: ${hostname}`);
    }
  }
  return parsed.toString();
}

function buildFallbackStoryboardPrompts(brief: JingleBrief): StoryboardScenePrompt[] {
  const moodVisualMap: Record<string, string> = {
    'Confianza y profesionalismo': 'clean modern architectural lighting, confident smiling team, polished commercial look',
    'Alegría y diversión': 'vibrant golden sunlight, joyful smiling customers, lively energetic camera movement',
    'Calidad y exclusividad': 'luxury studio rim lighting, slow motion macro details, refined cinematic textures',
    'Ofertas y precios económicos': 'bright inviting retail space, colorful vibrant display, enthusiastic upbeat mood',
    'Innovación y modernidad': 'sleek contemporary space with soft indigo and violet accent lighting, smooth gimbal shot',
    'Cercanía y familiaridad': 'warm golden hour glow, welcoming friendly people, authentic candid smiles',
    'Energía y entusiasmo': 'dynamic rhythmic tracking shot, crisp high-contrast highlights, high commercial energy',
  };
  const visualMood = moodVisualMap[brief.mood] || 'warm cinematic advertising lighting, smooth camera tracking';
  const desc = brief.businessDescription.slice(0, 180);

  return [
    {
      sceneId: 'intro',
      titleEs: 'Presentación impactante',
      timeWindow: '0-5 seg',
      prompt: `Dramatic opening commercial hook for ${brief.promoType} "${brief.brandName}". ${desc}. ${visualMood}, sweeping cinematic push-in shot, 4k photorealistic, no text, no logos, no watermarks.`,
    },
    {
      sceneId: 'showcase',
      titleEs: 'Productos, servicios e identidad',
      timeWindow: '5-15 seg',
      prompt: `Detailed close-up showcase of signature products and services of ${brief.brandName} (${brief.promoType}). ${desc}. Rich tactile textures, happy customers experiencing the service, ${visualMood}, no overlaid text.`,
    },
    {
      sceneId: 'dynamic',
      titleEs: 'Imágenes dinámicas y ritmo',
      timeWindow: '15-30 seg',
      prompt: `Dynamic upbeat commercial montage scenes matching ${brief.musicStyle} music for ${brief.brandName}. Fast smooth camera orbit, vibrant lifestyle action, joyful atmosphere, ${visualMood}, 4k b-roll, no text.`,
    },
    {
      sceneId: 'closing',
      titleEs: 'Cierre memorable de marca',
      timeWindow: '30-60 seg',
      prompt: `Aspirational wide closing commercial shot for ${brief.brandName}, warm glowing background with clean open center framing ideal for a final brand reveal, ${visualMood}, smooth pull-back, 4k, no text or logos.`,
    },
  ];
}

export async function composeStoryboardVideoPrompts(
  brief: JingleBrief,
): Promise<StoryboardScenePrompt[]> {
  const fallback = buildFallbackStoryboardPrompts(brief);
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey || geminiKey === 'MY_GEMINI_API_KEY') {
    return fallback;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const res = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      config: { responseMimeType: 'application/json' },
      contents: `Design a 4-fragment commercial video storyboard in English for an AI text-to-video generator, tailored to this business:
- Type: ${brief.promoType}
- Brand: ${brief.brandName}
- Description: ${brief.businessDescription}
- Mood: ${brief.mood}
- Music Style: ${brief.musicStyle}

Return a JSON object with this exact shape:
{
  "intro": "Fragment 1 (0-5s impactful opening hook introducing the brand atmosphere, max 320 chars)",
  "showcase": "Fragment 2 (5-15s close-up products/services/craftsmanship & brand identity in action, max 320 chars)",
  "dynamic": "Fragment 3 (15-30s energetic dynamic lifestyle & rhythm shots matching the upbeat jingle, max 320 chars)",
  "closing": "Fragment 4 (30-60s warm aspirational closing scene with clean open center framing for logo & brand reveal, max 320 chars)"
}

Strict rules for ALL 4 prompts:
- Photorealistic 4k commercial b-roll with vivid lighting and camera movement.
- NEVER include text, words, letters, typography, logos, or watermarks inside the generated video scenes.`,
    });

    const parsed = JSON.parse(res.text ?? '{}') as Partial<
      Record<'intro' | 'showcase' | 'dynamic' | 'closing', string>
    >;
    const clean = (val: unknown, fb: string): string => {
      if (typeof val !== 'string') return fb;
      const trimmed = val.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      return trimmed.length >= 25 ? trimmed.slice(0, 420) : fb;
    };

    return [
      { ...fallback[0], prompt: clean(parsed.intro, fallback[0].prompt) },
      { ...fallback[1], prompt: clean(parsed.showcase, fallback[1].prompt) },
      { ...fallback[2], prompt: clean(parsed.dynamic, fallback[2].prompt) },
      { ...fallback[3], prompt: clean(parsed.closing, fallback[3].prompt) },
    ];
  } catch {
    return fallback;
  }
}

interface OpenRouterVideoSubmitResponse {
  id?: string;
  generation_id?: string;
  polling_url?: string;
  status?: string;
  error?: { message?: string; code?: number };
}

interface OpenRouterVideoPollResponse {
  id?: string;
  status?: string;
  unsigned_urls?: string[];
  video_url?: string;
  url?: string;
  output?: Array<{ url?: string }>;
  error?: { message?: string; code?: number } | string;
}

async function submitOpenRouterVideoJob(params: {
  apiKey: string;
  model: string;
  prompt: string;
  duration?: number;
  appUrl?: string;
}): Promise<{ id: string; pollingUrl: string; httpStatus: number; rawJson: unknown }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.apiKey}`,
    'Content-Type': 'application/json',
    'X-Title': 'Jingle Studio AI',
  };
  if (params.appUrl && params.appUrl.startsWith('http')) {
    headers['HTTP-Referer'] = params.appUrl;
  }

  const isHappyWan = params.model.toLowerCase().includes('happywan');
  const payloads: Array<{ body: Record<string, unknown>; reason: 'schema' | 'budget' }> = [
    {
      reason: 'schema',
      body: {
        model: params.model,
        prompt: params.prompt,
        duration: params.duration ?? (isHappyWan ? 5 : 8),
        aspect_ratio: '16:9',
        resolution: '720p',
        generate_audio: false,
      },
    },
    {
      reason: 'budget',
      body: {
        model: params.model,
        prompt: params.prompt,
        duration: 4,
        aspect_ratio: '16:9',
        resolution: '480p',
        generate_audio: false,
      },
    },
    {
      reason: 'schema',
      body: {
        model: params.model,
        prompt: params.prompt,
        aspect_ratio: '16:9',
      },
    },
    {
      reason: 'schema',
      body: {
        model: params.model,
        prompt: params.prompt,
      },
    },
  ];

  let lastStatus = 500;
  let lastBody: unknown = null;

  for (let i = 0; i < payloads.length; i++) {
    const res = await fetch(OPENROUTER_VIDEOS_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(payloads[i].body),
    });
    lastStatus = res.status;
    const rawText = await res.text();
    let parsed: OpenRouterVideoSubmitResponse | null = null;
    try {
      parsed = JSON.parse(rawText) as OpenRouterVideoSubmitResponse;
    } catch {
      parsed = null;
    }
    lastBody = parsed ?? rawText;

    if (res.ok && parsed?.id) {
      const pollingUrl = parsed.polling_url
        ? assertSafeHttpsUrl(parsed.polling_url, ['openrouter.ai'])
        : `${OPENROUTER_VIDEOS_URL}/${encodeURIComponent(parsed.id)}`;
      return {
        id: parsed.id,
        pollingUrl,
        httpStatus: res.status,
        rawJson: parsed,
      };
    }

    // Retry with lower-cost 480p/4s payload if OpenRouter returned 402 (in-flight budget)
    if (res.status === 402 && i === 0) {
      continue;
    }
    // Retry with simpler schema if 400/422
    if ((res.status === 400 || res.status === 422) && i < payloads.length - 1) {
      continue;
    }
    break;
  }

  throw new OpenRouterVideoError(
    `OpenRouter /api/v1/videos devolvió HTTP ${lastStatus}: ${JSON.stringify(lastBody)}`,
    lastStatus,
    lastBody,
  );
}

async function generateSingleOpenRouterScene(params: {
  apiKey: string;
  model: string;
  scene: StoryboardScenePrompt;
  appUrl?: string;
}): Promise<StoryboardClipResult> {
  const isHappyWanModel = params.model.toLowerCase().includes('happywan');
  const submitted = await submitOpenRouterVideoJob({
    apiKey: params.apiKey,
    model: params.model,
    prompt: params.scene.prompt,
    duration: isHappyWanModel ? 5 : 8,
    appUrl: params.appUrl,
  });

  const maxAttempts = 48; // up to ~240 seconds
  let completedData: OpenRouterVideoPollResponse | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await new Promise((r) => setTimeout(r, 5000));

    const pollRes = await fetch(submitted.pollingUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
      },
    });
    const rawPoll = await pollRes.text();
    let pollJson: OpenRouterVideoPollResponse | null = null;
    try {
      pollJson = JSON.parse(rawPoll) as OpenRouterVideoPollResponse;
    } catch {
      if (!pollRes.ok) {
        throw new OpenRouterVideoError(
          `OpenRouter polling HTTP ${pollRes.status}: ${rawPoll.slice(0, 400)}`,
          pollRes.status,
          rawPoll,
        );
      }
      continue;
    }

    if (!pollRes.ok) {
      throw new OpenRouterVideoError(
        `OpenRouter polling HTTP ${pollRes.status}: ${JSON.stringify(pollJson)}`,
        pollRes.status,
        pollJson,
      );
    }

    const status = String(pollJson.status || '').toLowerCase();
    if (status === 'completed' || status === 'succeeded' || status === 'success') {
      completedData = pollJson;
      break;
    }
    if (status === 'failed' || status === 'cancelled' || status === 'expired') {
      throw new OpenRouterVideoError(
        `La generación de video en OpenRouter terminó con estado "${status}": ${JSON.stringify(pollJson)}`,
        502,
        pollJson,
      );
    }
  }

  if (!completedData) {
    throw new OpenRouterVideoError(
      `OpenRouter excedió el tiempo de espera generando el fragmento ${params.scene.sceneId} (jobId=${submitted.id}).`,
      504,
      { jobId: submitted.id },
    );
  }

  const contentUrl = `${OPENROUTER_VIDEOS_URL}/${encodeURIComponent(submitted.id)}/content?index=0`;
  let videoRes = await fetch(contentUrl, {
    headers: { Authorization: `Bearer ${params.apiKey}` },
  });

  const fallbackMediaUrl =
    (Array.isArray(completedData.unsigned_urls) && completedData.unsigned_urls[0]) ||
    completedData.video_url ||
    completedData.url ||
    (Array.isArray(completedData.output) && completedData.output[0]?.url) ||
    '';

  if (!videoRes.ok && fallbackMediaUrl) {
    const safeUnsigned = assertSafeHttpsUrl(fallbackMediaUrl);
    videoRes = await fetch(safeUnsigned, {
      headers: { Authorization: `Bearer ${params.apiKey}` },
    });
  }

  if (!videoRes.ok) {
    throw new OpenRouterVideoError(
      `No se pudo descargar el MP4 del fragmento ${params.scene.sceneId} desde OpenRouter (HTTP ${videoRes.status}).`,
      videoRes.status,
      completedData,
    );
  }

  const arr = await videoRes.arrayBuffer();
  if (arr.byteLength === 0) {
    throw new OpenRouterVideoError(
      `OpenRouter devolvió un archivo vacío para el fragmento ${params.scene.sceneId}.`,
      502,
      completedData,
    );
  }

  return {
    sceneId: params.scene.sceneId,
    titleEs: params.scene.titleEs,
    videoBuffer: Buffer.from(arr),
    model: params.model,
    jobId: submitted.id,
  };
}

/**
 * Generates up to 4 distinct AI video fragments sequentially (1 in-flight job at a time
 * so OpenRouter's in_flight_budget is never exhausted by parallel submissions),
 * with a soft 140s time cap so obtained fragments still stitch cleanly into a 45-60s commercial.
 */
export async function generateStoryboardClipsWithOpenRouter(
  brief: JingleBrief,
  appUrl?: string,
): Promise<{
  clips: StoryboardClipResult[];
  model: string;
  warnings: string[];
}> {
  const apiKey = getOpenRouterApiKey();
  const model = getOpenRouterVideoModel();
  const storyboard = await composeStoryboardVideoPrompts(brief);

  const clips: StoryboardClipResult[] = [];
  const warnings: string[] = [];
  const startedAt = Date.now();
  const SOFT_TIME_BUDGET_MS = 140_000;

  for (let i = 0; i < storyboard.length; i++) {
    if (clips.length >= 1 && Date.now() - startedAt > SOFT_TIME_BUDGET_MS) {
      break;
    }
    const scene = storyboard[i];
    try {
      const clip = await generateSingleOpenRouterScene({
        apiKey,
        model,
        scene,
        appUrl,
      });
      clips.push(clip);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`${scene.sceneId}: ${msg}`);
      // If OpenRouter returns HTTP 402 (credits/in-flight budget exhausted), stop hammering remaining scenes
      if (err instanceof OpenRouterVideoError && err.httpStatus === 402) {
        break;
      }
    }
  }

  if (clips.length === 0) {
    throw new OpenRouterVideoError(
      warnings[0] || 'No se pudo generar ningún fragmento de video con OpenRouter.',
      502,
      { warnings },
    );
  }

  return { clips, model, warnings };
}

export async function generateVideoClipWithOpenRouter(
  brief: JingleBrief,
  appUrl?: string,
): Promise<{ videoBuffer: Buffer; model: string; jobId: string }> {
  const res = await generateStoryboardClipsWithOpenRouter(brief, appUrl);
  return {
    videoBuffer: res.clips[0].videoBuffer,
    model: res.model,
    jobId: res.clips[0].jobId,
  };
}

export async function runOpenRouterVideoConnectionTest(appUrl?: string): Promise<{
  ok: boolean;
  configured: boolean;
  model: string;
  httpStatus?: number;
  jobId?: string;
  pollingUrl?: string;
  response?: unknown;
  error?: string;
}> {
  const model = getOpenRouterVideoModel();
  if (!isOpenRouterConfigured()) {
    return {
      ok: false,
      configured: false,
      model,
      error: 'Falta configurar OPENROUTER_API_KEY en el archivo .env.',
    };
  }
  const apiKey = getOpenRouterApiKey();
  try {
    const submitted = await submitOpenRouterVideoJob({
      apiKey,
      model,
      prompt:
        'Warm golden morning sunlight over freshly baked artisan croissants in a cozy boutique bakery, cinematic slow motion commercial shot, no text',
      appUrl,
    });
    return {
      ok: true,
      configured: true,
      model,
      httpStatus: submitted.httpStatus,
      jobId: submitted.id,
      pollingUrl: submitted.pollingUrl,
      response: submitted.rawJson,
    };
  } catch (err) {
    if (err instanceof OpenRouterVideoError) {
      return {
        ok: false,
        configured: true,
        model,
        httpStatus: err.httpStatus,
        response: err.responseBody,
        error: err.message,
      };
    }
    return {
      ok: false,
      configured: true,
      model,
      error: err instanceof Error ? err.message : 'Error conectando con OpenRouter.',
    };
  }
}
