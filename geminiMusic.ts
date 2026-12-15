import { GoogleGenAI, Type } from '@google/genai';

export interface JingleBrief {
  promoType: string;
  brandName: string;
  slogan: string;
  businessDescription: string;
  musicStyle: string;
  customStyle: string;
  mood: string;
  keyPhrases: string;
  voiceType: 'femenina' | 'masculina' | 'duo' | 'automatica';
}

export interface GeneratedLyricsPlan {
  title: string;
  lyrics: string;
  musicalPrompt: string;
}

export interface GeneratedMusicResult {
  title: string;
  lyrics: string;
  musicalPrompt: string;
  audioBuffer: Buffer;
  mimeType: string;
  ext: string;
}

function getGenAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'Falta configurar GEMINI_API_KEY en los secretos del entorno para generar música con IA.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function describeVoiceForPrompt(voiceType: JingleBrief['voiceType']): string {
  switch (voiceType) {
    case 'femenina':
      return 'bright, charismatic female lead commercial vocalist singing clearly in Spanish with crisp studio harmonies';
    case 'masculina':
      return 'warm, confident male lead commercial vocalist singing clearly in Spanish with rich backing harmonies';
    case 'duo':
      return 'dynamic male and female vocal duet singing catchy call-and-response hooks and harmonies in Spanish';
    default:
      return 'expressive, radio-ready lead commercial vocalist singing clearly in Spanish with polished vocal doubles';
  }
}

export async function generateOriginalJingleMusic(
  brief: JingleBrief,
): Promise<GeneratedMusicResult> {
  const ai = getGenAIClient();
  const effectiveStyle =
    brief.musicStyle === 'Otro estilo' && brief.customStyle.trim()
      ? brief.customStyle.trim()
      : brief.musicStyle;

  const planResponse = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Eres un compositor y productor musical profesional de jingles publicitarios para radio, TV y redes sociales en Latinoamérica y Chile.

Crea un plan de jingle original y memorable basado en este brief real:
- Tipo de promoción: ${brief.promoType}
- Marca o producto: ${brief.brandName}
- Eslogan: ${brief.slogan || '(sin eslogan específico)'}
- Descripción del negocio: ${brief.businessDescription}
- Estilo musical: ${effectiveStyle}
- Sensación / Emoción a transmitir: ${brief.mood}
- Información, beneficios o frases obligatorias: ${brief.keyPhrases || '(ninguna adicional)'}
- Tipo de voz: ${brief.voiceType}

Instrucciones estrictas:
1. "title": Título comercial breve y atractivo del jingle (máx. 80 caracteres).
2. "lyrics": Letra publicitaria 100% original en español, estructurada para durar ~60–90 segundos al cantarse ([Intro], [Verso 1], [Coro], [Verso 2], [Coro Final], [Outro]). Debe incluir de forma natural y rítmica el nombre "${brief.brandName}", integrar el eslogan o frases clave solicitadas y reflejar exactamente el estilo ${effectiveStyle} y emoción ${brief.mood}.
3. "musicalPrompt": Prompt detallado en inglés para el modelo de generación musical Lyria Pro que incluya:
   - Género musical exacto (${effectiveStyle}), tempo BPM apropiado, instrumentación rica (batería, bajo, guitarras/sintetizadores/metales según estilo), mezcla profesional tipo estudio publicitario.
   - Arreglo vocal: ${describeVoiceForPrompt(brief.voiceType)}.
   - La letra completa en español entre comillas para que sea cantada con melodía pegadiza y coro memorable.`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          lyrics: { type: Type.STRING },
          musicalPrompt: { type: Type.STRING },
        },
        required: ['title', 'lyrics', 'musicalPrompt'],
      },
    },
  });

  const planJson = (planResponse.text ?? '').trim();
  if (!planJson) {
    throw new Error('No se pudo generar la letra del jingle desde el modelo de texto.');
  }

  const plan = JSON.parse(planJson) as GeneratedLyricsPlan;

  const musicStream = await ai.models.generateContentStream({
    model: 'lyria-3-pro-preview',
    contents: `${plan.musicalPrompt}\n\nSung Spanish Lyrics:\n${plan.lyrics}`,
  });

  const audioChunks: Buffer[] = [];
  let lyriaText = '';
  let mimeType = 'audio/mpeg';

  for await (const chunk of musicStream) {
    const parts = chunk.candidates?.[0]?.content?.parts;
    if (!parts) continue;
    for (const part of parts) {
      if (part.inlineData?.data) {
        if (audioChunks.length === 0 && part.inlineData.mimeType) {
          mimeType = part.inlineData.mimeType;
        }
        audioChunks.push(Buffer.from(part.inlineData.data, 'base64'));
      }
      if (part.text) {
        lyriaText += part.text;
      }
    }
  }

  if (audioChunks.length === 0) {
    throw new Error(
      'El proveedor musical Lyria no devolvió datos de audio. Verifica que tu clave API tenga acceso de pago habilitado para lyria-3-pro-preview.',
    );
  }

  const audioBuffer = Buffer.concat(audioChunks);
  let ext = 'mp3';
  if (mimeType.includes('wav')) ext = 'wav';
  else if (mimeType.includes('ogg')) ext = 'ogg';
  else if (mimeType.includes('aac') || mimeType.includes('mp4')) ext = 'm4a';

  return {
    title: plan.title.slice(0, 150),
    lyrics: (plan.lyrics || lyriaText).slice(0, 3900),
    musicalPrompt: plan.musicalPrompt,
    audioBuffer,
    mimeType,
    ext,
  };
}
