import { GoogleGenAI, Type } from '@google/genai';
import type { JingleBrief } from './geminiMusic.ts';

const KIE_JOBS_CREATE_URL = 'https://api.kie.ai/api/v1/jobs/createTask';
const KIE_JOBS_RECORD_INFO_URL = 'https://api.kie.ai/api/v1/jobs/recordInfo';
const KIE_SERVICE_MODEL = 'ai-music-api/generate' as const;
const KIE_INTERNAL_MUSIC_MODEL = 'V6' as const;

export const MINIMAL_KIE_TEST_PAYLOAD = {
  model: KIE_SERVICE_MODEL,
  input: {
    custom_mode: false,
    instrumental: false,
    model: KIE_INTERNAL_MUSIC_MODEL,
    prompt:
      'Create a catchy Spanish advertising jingle for Pastelería Dulce Sur, upbeat commercial pop, cheerful vocals, memorable chorus.',
  },
} as const;

export class KieApiError extends Error {
  httpStatus: number;
  responseBody: unknown;

  constructor(message: string, httpStatus: number, responseBody: unknown) {
    super(message);
    this.name = 'KieApiError';
    this.httpStatus = httpStatus;
    this.responseBody = responseBody;
  }
}

interface KieCreateTaskResponse {
  code?: number;
  msg?: string;
  message?: string;
  data?: {
    taskId?: string;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

interface KieRecordInfoData {
  taskId?: string;
  model?: string;
  state?: string;
  param?: string;
  resultJson?: string | Record<string, unknown>;
  failCode?: string | null;
  failMsg?: string | null;
  completeTime?: number;
  createTime?: number;
}

interface KieRecordInfoResponse {
  code?: number;
  msg?: string;
  message?: string;
  data?: KieRecordInfoData;
}

export interface KieCallbackPayload {
  code?: number;
  msg?: string;
  data?: KieRecordInfoData & {
    task_id?: string;
  };
}

interface ResolvedKieResult {
  state: 'success' | 'fail';
  audioUrl?: string;
  audioId?: string | null;
  failMsg?: string;
}

const callbackResults = new Map<string, ResolvedKieResult>();

function extractAudioResultFromResultJson(
  resultJson: string | Record<string, unknown> | undefined,
): { audioUrl: string; audioId: string | null } | null {
  if (!resultJson) return null;
  let parsed: Record<string, unknown>;
  if (typeof resultJson === 'string') {
    const trimmed = resultJson.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
  } else {
    parsed = resultJson;
  }

  // 1. Track arrays (data / sunoData / tracks / songs / results) - check first for audioId + audioUrl
  const candidateArrays = [
    parsed.data,
    parsed.sunoData,
    parsed.tracks,
    parsed.songs,
    parsed.results,
  ];
  for (const arr of candidateArrays) {
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>;
          const url =
            rec.audioUrl ||
            rec.audio_url ||
            rec.url ||
            rec.streamAudioUrl ||
            rec.stream_audio_url;
          if (typeof url === 'string' && url.startsWith('https://')) {
            const rawId = rec.audioId || rec.audio_id || rec.id;
            return {
              audioUrl: url,
              audioId: typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null,
            };
          }
        }
      }
    }
  }

  // 2. Standard Kie.ai jobs resultUrls: ["https://...mp3"]
  if (Array.isArray(parsed.resultUrls)) {
    for (const item of parsed.resultUrls) {
      if (typeof item === 'string' && item.startsWith('https://')) {
        return { audioUrl: item, audioId: null };
      }
    }
  }

  // 3. Direct top-level URL keys
  const directUrl = parsed.audioUrl || parsed.audio_url || parsed.url;
  if (typeof directUrl === 'string' && directUrl.startsWith('https://')) {
    const rawId = parsed.audioId || parsed.audio_id || parsed.id;
    return {
      audioUrl: directUrl,
      audioId: typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null,
    };
  }

  return null;
}

export function recordKieCallback(payload: KieCallbackPayload): void {
  const data = payload.data;
  if (!data) return;
  const taskId = data.taskId || data.task_id;
  if (!taskId) return;

  const state = String(data.state || '').toLowerCase();
  if (state === 'success' || state === 'succeeded') {
    const extracted = extractAudioResultFromResultJson(data.resultJson);
    if (extracted) {
      callbackResults.set(taskId, {
        state: 'success',
        audioUrl: extracted.audioUrl,
        audioId: extracted.audioId,
      });
    }
  } else if (state === 'fail' || state === 'failed') {
    callbackResults.set(taskId, {
      state: 'fail',
      failMsg: data.failMsg || payload.msg || 'La tarea de generación falló en Kie.ai.',
    });
  }
}

export function isKieConfigured(): boolean {
  const key = process.env.KIE_API_KEY;
  return Boolean(key && key.trim() && key !== 'MY_KIE_API_KEY');
}

function getKieApiKey(): string {
  const key = process.env.KIE_API_KEY;
  if (!key || !key.trim() || key === 'MY_KIE_API_KEY') {
    throw new Error(
      'Falta configurar KIE_API_KEY en Settings > Secrets del entorno para generar música con Kie.ai.',
    );
  }
  return key.trim();
}

const MAX_STYLE_LENGTH = 200;

function getGenreStyleTag(brief: JingleBrief): string {
  const rawStyle =
    brief.musicStyle === 'Otro estilo' && brief.customStyle.trim()
      ? brief.customStyle.trim()
      : brief.musicStyle;

  const styleMap: Record<string, string> = {
    'Pop comercial': 'Upbeat commercial pop',
    Rock: 'Energetic pop rock',
    Reggaetón: 'Modern commercial reggaeton',
    Cumbia: 'Festive modern cumbia',
    Electrónica: 'Upbeat electro pop',
    'Funk / Disco': 'Groovy funk disco',
    'Balada pop': 'Warm modern pop ballad',
  };

  const mapped = styleMap[rawStyle] || rawStyle;
  return mapped.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function getMoodStyleTag(mood: string): string {
  const moodMap: Record<string, string> = {
    'Confianza y profesionalismo': 'warm confident tone',
    'Alegría y diversión': 'cheerful catchy melody',
    'Calidad y exclusividad': 'polished premium sound',
    'Ofertas y precios económicos': 'punchy bright hook',
    'Innovación y modernidad': 'modern bright synths',
    'Cercanía y familiaridad': 'warm friendly groove',
    'Energía y entusiasmo': 'energetic driving rhythm',
  };
  return moodMap[mood] || 'catchy melody';
}

function getVoiceStyleTag(voiceType: JingleBrief['voiceType']): string {
  switch (voiceType) {
    case 'femenina':
      return 'female Spanish vocals';
    case 'masculina':
      return 'male Spanish vocals';
    case 'duo':
      return 'male and female Spanish duet';
    default:
      return 'expressive Spanish vocals';
  }
}

function truncateCleanly(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').replace(/[,;\s]+$/g, '').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  const lastComma = sliced.lastIndexOf(',');
  const cutAt = Math.max(lastSpace, lastComma);
  const candidate = cutAt > Math.floor(maxLen * 0.6) ? sliced.slice(0, cutAt) : sliced;
  return candidate.replace(/[,;\s]+$/g, '').trim();
}

function normalizeStyleTags(
  rawTags: string | undefined,
  genreTag: string,
  brandName: string,
): string[] {
  if (!rawTags) return [];
  const lowerGenre = genreTag.toLowerCase();
  const lowerBrand = brandName.trim().toLowerCase();
  return rawTags
    .replace(/[\r\n]+/g, ',')
    .split(',')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => {
      const lower = part.toLowerCase();
      if (part.length <= 1 || part.length > 40) return false;
      if (lower.includes(lowerGenre)) return false;
      if (lowerBrand.length >= 3 && lower.includes(lowerBrand)) return false;
      if (lower.includes('spanish') || lower.includes('jingle')) return false;
      return true;
    })
    .slice(0, 3);
}

function buildEnglishStylePrompt(brief: JingleBrief, customTags?: string): string {
  const genreTag = truncateCleanly(getGenreStyleTag(brief), 90);
  const moodTag = getMoodStyleTag(brief.mood);
  const voiceTag = getVoiceStyleTag(brief.voiceType);
  const geminiTags = normalizeStyleTags(customTags, genreTag, brief.brandName);

  const candidates: string[] = [
    [genreTag, ...geminiTags, voiceTag, 'advertising jingle'].join(', '),
    [genreTag, moodTag, voiceTag, 'advertising jingle'].join(', '),
    [genreTag, voiceTag, 'advertising jingle'].join(', '),
    [genreTag, 'Spanish vocals', 'advertising jingle'].join(', '),
    [genreTag, 'Spanish vocals'].join(', '),
    genreTag,
  ];

  for (const candidate of candidates) {
    const clean = candidate.replace(/\s+/g, ' ').trim();
    if (clean.length > 0 && clean.length <= MAX_STYLE_LENGTH) {
      return clean;
    }
  }

  return truncateCleanly(genreTag, MAX_STYLE_LENGTH) || 'Commercial pop, Spanish vocals';
}

function validateAndClampStyle(style: string, brief: JingleBrief): string {
  const clean = style.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (clean.length > 0 && clean.length <= MAX_STYLE_LENGTH) {
    return clean;
  }
  const rebuilt = buildEnglishStylePrompt(brief);
  if (rebuilt.length <= MAX_STYLE_LENGTH) {
    return rebuilt;
  }
  return truncateCleanly(rebuilt, MAX_STYLE_LENGTH);
}

function buildFallbackSpanishLyrics(brief: JingleBrief): string {
  const brand = brief.brandName.trim();
  const slogan = brief.slogan.trim();
  const description = brief.businessDescription.trim().slice(0, 140);
  const phrases = brief.keyPhrases.trim();

  const lines = [
    '[Verse 1]',
    `Hoy comienza algo especial junto a ${brand},`,
    description ? `${description}, pensado para ti.` : `pensado para ti con calidad real.`,
    slogan ? `${slogan}, siempre cerca de tu hogar,` : `Con ${brand} cada día es mucho más.`,
    '',
    '[Chorus]',
    `¡${brand}, ${brand}, tu mejor elección!`,
    `Lleva lo mejor con ritmo y emoción.`,
    phrases ? `${phrases}, solo en ${brand}.` : `Confía en ${brand}, ¡suena en tu corazón!`,
    '',
    '[Outro]',
    `${brand}${slogan ? `, ${slogan}` : ''}.`,
  ];

  return lines.join('\n').slice(0, 4800);
}

async function composeSpanishLyricsPlan(
  brief: JingleBrief,
): Promise<{ title: string; lyrics: string; style: string }> {
  const fallbackTitle = brief.brandName.trim().slice(0, 80);
  const geminiKey = process.env.GEMINI_API_KEY;

  if (!geminiKey || geminiKey === 'MY_GEMINI_API_KEY') {
    return {
      title: fallbackTitle,
      lyrics: buildFallbackSpanishLyrics(brief),
      style: buildEnglishStylePrompt(brief),
    };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const effectiveStyle =
      brief.musicStyle === 'Otro estilo' && brief.customStyle.trim()
        ? brief.customStyle.trim()
        : brief.musicStyle;

    const res = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Eres un compositor profesional de jingles publicitarios en español.
Brief del cliente:
- Tipo de promoción: ${brief.promoType}
- Marca o producto: ${brief.brandName}
- Eslogan: ${brief.slogan || '(ninguno)'}
- Descripción del negocio o producto: ${brief.businessDescription}
- Estilo musical elegido: ${effectiveStyle}
- Emoción a transmitir: ${brief.mood}
- Frases o beneficios obligatorios: ${brief.keyPhrases || '(ninguno)'}
- Tipo de voz: ${brief.voiceType}

Devuelve un JSON con:
1. "title": Título corto del jingle con el nombre de la marca (máx. 75 caracteres).
2. "lyrics": Letra publicitaria 100% original en español estructurada con [Verse 1], [Chorus], [Verse 2], [Chorus], [Outro] lista para cantarse (~60-90 segundos). Incluye aquí toda la información clave del negocio, beneficios, promociones, eslogan y menciona de forma natural "${brief.brandName}".
3. "styleTags": Máximo 3 descriptores musicales MUY BREVES en inglés sobre instrumentación o ritmo para el género ${effectiveStyle} (máx. 75 caracteres en total, ej: "catchy melody, bright synths, punchy drums"). PROHIBIDO incluir descripción del negocio, marca, producto o texto promocional en styleTags.`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            lyrics: { type: Type.STRING },
            styleTags: { type: Type.STRING },
          },
          required: ['title', 'lyrics', 'styleTags'],
        },
      },
    });

    const raw = (res.text ?? '').trim();
    if (!raw) {
      throw new Error('Respuesta vacía al componer letra.');
    }
    const parsed = JSON.parse(raw) as { title?: string; lyrics?: string; styleTags?: string };
    return {
      title: (parsed.title || fallbackTitle).slice(0, 80),
      lyrics: (parsed.lyrics || buildFallbackSpanishLyrics(brief)).slice(0, 4800),
      style: buildEnglishStylePrompt(brief, parsed.styleTags),
    };
  } catch {
    return {
      title: fallbackTitle,
      lyrics: buildFallbackSpanishLyrics(brief),
      style: buildEnglishStylePrompt(brief),
    };
  }
}

async function downloadAudioFromTrustedHttps(urlStr: string): Promise<Buffer> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'https:') {
    throw new Error('La URL de audio devuelta por Kie.ai debe usar HTTPS.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    hostname === '169.254.169.254'
  ) {
    throw new Error('Destino de descarga de audio no permitido.');
  }

  const audioRes = await fetch(parsed.toString());
  if (!audioRes.ok) {
    throw new Error(
      `No se pudo descargar el audio generado desde Kie.ai (HTTP ${audioRes.status}).`,
    );
  }
  const arr = await audioRes.arrayBuffer();
  if (arr.byteLength === 0) {
    throw new Error('Kie.ai devolvió un archivo de audio vacío.');
  }
  return Buffer.from(arr);
}

interface KieTaskSubmitResult {
  httpStatus: number;
  rawText: string;
  parsedJson: KieCreateTaskResponse | null;
  taskId: string | null;
}

function buildDetailedKieErrorMessage(
  action: 'createTask' | 'recordInfo',
  httpStatus: number,
  rawText: string,
  parsedJson: Record<string, unknown> | null,
): string {
  if (parsedJson) {
    const payload = {
      code: parsedJson.code ?? null,
      msg: parsedJson.msg ?? parsedJson.message ?? null,
      data: parsedJson.data ?? null,
    };
    return `Kie.ai ${action} — HTTP ${httpStatus} — JSON: ${JSON.stringify(payload)}`;
  }
  return `Kie.ai ${action} — HTTP ${httpStatus} — Respuesta: ${rawText.slice(0, 600)}`;
}

async function submitKieCreateTask(
  createBody: Record<string, unknown>,
  apiKey: string,
): Promise<KieTaskSubmitResult> {
  const createRes = await fetch(KIE_JOBS_CREATE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(createBody),
  });

  const rawText = await createRes.text();
  let parsedJson: KieCreateTaskResponse | null = null;
  try {
    parsedJson = JSON.parse(rawText) as KieCreateTaskResponse;
  } catch {
    parsedJson = null;
  }

  const taskId =
    parsedJson &&
    parsedJson.data &&
    typeof parsedJson.data === 'object' &&
    typeof parsedJson.data.taskId === 'string' &&
    parsedJson.data.taskId.trim()
      ? parsedJson.data.taskId.trim()
      : null;

  return {
    httpStatus: createRes.status,
    rawText,
    parsedJson,
    taskId,
  };
}

export async function runKieMinimalTest(): Promise<{
  endpoint: string;
  payload: typeof MINIMAL_KIE_TEST_PAYLOAD;
  httpStatus: number;
  ok: boolean;
  taskId: string | null;
  response: unknown;
}> {
  const apiKey = getKieApiKey();
  const payload = {
    model: KIE_SERVICE_MODEL,
    input: {
      custom_mode: false as const,
      instrumental: false as const,
      model: KIE_INTERNAL_MUSIC_MODEL,
      prompt: MINIMAL_KIE_TEST_PAYLOAD.input.prompt,
    },
  };

  const result = await submitKieCreateTask(payload, apiKey);
  const ok =
    result.httpStatus >= 200 &&
    result.httpStatus < 300 &&
    (result.parsedJson?.code === undefined || result.parsedJson.code === 200) &&
    Boolean(result.taskId);

  return {
    endpoint: KIE_JOBS_CREATE_URL,
    payload,
    httpStatus: result.httpStatus,
    ok,
    taskId: result.taskId,
    response: result.parsedJson ?? result.rawText,
  };
}

function buildCustomModeCreateBody(params: {
  title: string;
  style: string;
  lyrics: string;
  voiceType: JingleBrief['voiceType'];
  callBackUrl?: string;
}): Record<string, unknown> {
  // Strict custom_mode: true payload — never mix custom_mode: false keys (such as prompt)
  const inputPayload: Record<string, unknown> = {
    custom_mode: true,
    instrumental: false,
    model: KIE_INTERNAL_MUSIC_MODEL,
    title: params.title,
    style: params.style,
    lyrics: params.lyrics,
  };

  if (params.voiceType === 'femenina') {
    inputPayload.vocal_gender = 'f';
  } else if (params.voiceType === 'masculina') {
    inputPayload.vocal_gender = 'm';
  }

  const body: Record<string, unknown> = {
    model: KIE_SERVICE_MODEL,
    input: inputPayload,
  };

  if (params.callBackUrl && params.callBackUrl.startsWith('https://')) {
    body.callBackUrl = params.callBackUrl;
  }

  return body;
}

export async function generateJingleWithKieAi(
  brief: JingleBrief,
  callBackUrl?: string,
): Promise<{
  title: string;
  lyrics: string;
  audioBuffer: Buffer;
  ext: string;
  taskId: string;
  audioId: string | null;
}> {
  const apiKey = getKieApiKey();
  const plan = await composeSpanishLyricsPlan(brief);
  let validatedStyle = validateAndClampStyle(plan.style, brief);
  if (!validatedStyle || validatedStyle.length > MAX_STYLE_LENGTH) {
    validatedStyle = truncateCleanly(validatedStyle || getGenreStyleTag(brief), MAX_STYLE_LENGTH);
  }

  const createBody = buildCustomModeCreateBody({
    title: plan.title,
    style: validatedStyle,
    lyrics: plan.lyrics,
    voiceType: brief.voiceType,
    callBackUrl,
  });

  const submitResult = await submitKieCreateTask(createBody, apiKey);

  if (
    !submitResult.parsedJson ||
    submitResult.httpStatus < 200 ||
    submitResult.httpStatus >= 300 ||
    (submitResult.parsedJson.code !== undefined && submitResult.parsedJson.code !== 200) ||
    !submitResult.taskId
  ) {
    const errMsg = buildDetailedKieErrorMessage(
      'createTask',
      submitResult.httpStatus,
      submitResult.rawText,
      submitResult.parsedJson,
    );
    throw new KieApiError(
      errMsg,
      submitResult.httpStatus,
      submitResult.parsedJson ?? submitResult.rawText,
    );
  }

  const taskId = submitResult.taskId;
  const maxAttempts = 60; // up to ~240 seconds polling

  let finalAudioUrl: string | null = null;
  let finalAudioId: string | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const cb = callbackResults.get(taskId);
    if (cb) {
      callbackResults.delete(taskId);
      if (cb.state === 'fail') {
        throw new KieApiError(
          `Kie.ai callback falló para taskId=${taskId}: ${JSON.stringify(cb)}`,
          500,
          cb,
        );
      }
      if (cb.state === 'success' && cb.audioUrl) {
        finalAudioUrl = cb.audioUrl;
        finalAudioId = cb.audioId ?? null;
        break;
      }
    }

    await new Promise((r) => setTimeout(r, 4000));

    const pollRes = await fetch(
      `${KIE_JOBS_RECORD_INFO_URL}?taskId=${encodeURIComponent(taskId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      },
    );

    const rawPollText = await pollRes.text();
    let pollJson: KieRecordInfoResponse | null = null;
    try {
      pollJson = JSON.parse(rawPollText) as KieRecordInfoResponse;
    } catch {
      if (!pollRes.ok) {
        throw new KieApiError(
          buildDetailedKieErrorMessage('recordInfo', pollRes.status, rawPollText, null),
          pollRes.status,
          rawPollText,
        );
      }
      continue;
    }

    if (!pollRes.ok || (pollJson.code !== undefined && pollJson.code !== 200)) {
      throw new KieApiError(
        buildDetailedKieErrorMessage(
          'recordInfo',
          pollRes.status,
          rawPollText,
          pollJson as Record<string, unknown>,
        ),
        pollRes.status,
        pollJson,
      );
    }

    const state = String(pollJson.data?.state || '').toLowerCase();

    if (state === 'fail' || state === 'failed') {
      throw new KieApiError(
        buildDetailedKieErrorMessage(
          'recordInfo',
          pollRes.status,
          rawPollText,
          pollJson as Record<string, unknown>,
        ),
        pollRes.status,
        pollJson,
      );
    }

    if (state === 'success' || state === 'succeeded') {
      const extracted = extractAudioResultFromResultJson(pollJson.data?.resultJson);
      if (!extracted) {
        throw new KieApiError(
          `Kie.ai recordInfo completó la tarea (${taskId}) sin URL de audio — HTTP ${pollRes.status} — JSON: ${JSON.stringify({ code: pollJson.code ?? null, msg: pollJson.msg ?? null, data: pollJson.data ?? null })}`,
          pollRes.status,
          pollJson,
        );
      }
      finalAudioUrl = extracted.audioUrl;
      finalAudioId = extracted.audioId;
      break;
    }
  }

  if (!finalAudioUrl) {
    throw new Error(
      `Kie.ai excedió el tiempo de espera consultando recordInfo para la tarea ${taskId}.`,
    );
  }

  const audioBuffer = await downloadAudioFromTrustedHttps(finalAudioUrl);
  const ext = finalAudioUrl.toLowerCase().includes('.wav') ? 'wav' : 'mp3';

  return {
    title: plan.title.slice(0, 150),
    lyrics: plan.lyrics.slice(0, 3900),
    audioBuffer,
    ext,
    taskId,
    audioId: finalAudioId,
  };
}

/**
 * Attempts Kie.ai official Music Video endpoint (/api/v1/mp4/generate) when both
 * taskId and audioId are available; returns null gracefully if unsupported/unavailable
 * so the caller can render the branded HD commercial video via FFmpeg.
 */
export async function tryGenerateKieMusicVideo(params: {
  taskId: string;
  audioId: string | null;
  brandName: string;
}): Promise<Buffer | null> {
  if (!params.audioId || !isKieConfigured()) return null;
  const apiKey = getKieApiKey();
  try {
    const res = await fetch('https://api.kie.ai/api/v1/mp4/generate', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        taskId: params.taskId,
        audioId: params.audioId,
        author: params.brandName.slice(0, 50),
        domainName: 'Jingle Studio AI',
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      code?: number;
      data?: { taskId?: string };
    };
    const videoTaskId = json.data?.taskId;
    if (!videoTaskId || (json.code !== undefined && json.code !== 200)) return null;

    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      const statusRes = await fetch(
        `https://api.kie.ai/api/v1/mp4/record-info?taskId=${encodeURIComponent(videoTaskId)}`,
        {
          headers: { Authorization: `Bearer ${apiKey}` },
        },
      );
      if (!statusRes.ok) continue;
      const statusJson = (await statusRes.json()) as {
        code?: number;
        data?: {
          successFlag?: string;
          response?: { videoUrl?: string };
        };
      };
      const flag = String(statusJson.data?.successFlag || '').toUpperCase();
      if (flag === 'GENERATE_MP4_FAILED' || flag === 'CREATE_TASK_FAILED') {
        return null;
      }
      const videoUrl = statusJson.data?.response?.videoUrl;
      if (flag === 'SUCCESS' && typeof videoUrl === 'string' && videoUrl.startsWith('https://')) {
        return await downloadAudioFromTrustedHttps(videoUrl);
      }
    }
    return null;
  } catch {
    return null;
  }
}
