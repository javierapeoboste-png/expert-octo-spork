import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { getAudioDurationSeconds } from './audioProcessor.ts';

const execFileAsync = promisify(execFile);

export const VIDEO_PREVIEW_MAX_SECONDS = 40;
export type VideoExportVariant = 'full' | 'commercial30' | 'social20';

const FONT_PATH = '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf';

function resolveAssetPath(...segments: string[]): string {
  const candidates = [
    path.resolve(process.cwd(), 'public', 'assets', ...segments),
    path.resolve(process.cwd(), 'assets', ...segments),
    path.resolve(process.cwd(), 'dist', 'assets', ...segments),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function escapeDrawtext(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

interface TimelineSlot {
  clipPath: string;
  durationSec: number;
  variant: 'normal' | 'closeup' | 'mirror';
  transition: 'smoothleft' | 'wipeleft' | 'dissolve' | 'slideright' | 'fade';
}

function buildStoryboardSlots(
  aiClipPaths: string[],
  targetTotalSeconds: number,
): TimelineSlot[] {
  const valid = aiClipPaths.filter((p) => fs.existsSync(p));
  if (valid.length === 0) {
    throw new Error('No hay fragmentos de video disponibles para componer.');
  }

  const pick = (idx: number) => valid[Math.min(idx, valid.length - 1)];
  const intro = pick(0);
  const showcase = pick(1);
  const dynamic = pick(2);
  const closing = pick(valid.length - 1);

  const safeTarget = Math.max(20, targetTotalSeconds);
  const xfadeDur = 0.5;

  // Build 7 storyboard fragments covering 0 -> targetTotalSeconds (up to 60s+)
  // Act 1 (intro) -> Act 2 (products/identity) -> Act 3 (dynamic chorus montage) -> Act 4 (memorable closing)
  const rawPlan: Array<{
    clipPath: string;
    weight: number;
    variant: TimelineSlot['variant'];
    transition: TimelineSlot['transition'];
  }> = [
    { clipPath: intro, weight: 0.13, variant: 'normal', transition: 'smoothleft' },
    { clipPath: showcase, weight: 0.16, variant: 'normal', transition: 'dissolve' },
    { clipPath: dynamic, weight: 0.16, variant: 'normal', transition: 'wipeleft' },
    { clipPath: showcase, weight: 0.14, variant: 'closeup', transition: 'slideright' },
    { clipPath: intro, weight: 0.12, variant: 'mirror', transition: 'dissolve' },
    { clipPath: dynamic, weight: 0.13, variant: 'closeup', transition: 'smoothleft' },
    { clipPath: closing, weight: 0.16, variant: 'normal', transition: 'fade' },
  ];

  // Compensate for 6 xfade overlaps so total rendered duration >= safeTarget + 1.5s
  const totalNeededWithoutOverlap = safeTarget + 1.5 + (rawPlan.length - 1) * xfadeDur;

  return rawPlan.map((item) => ({
    clipPath: item.clipPath,
    durationSec: Math.max(3.5, Math.round(totalNeededWithoutOverlap * item.weight * 10) / 10),
    variant: item.variant,
    transition: item.transition,
  }));
}

/**
 * Stitches multiple OpenRouter AI video fragments (Intro, Showcase, Dynamic, Closing)
 * with smooth xfade transitions across the full jingle duration (45-60s) and finishes
 * with a centered brand logo + name + slogan closing card.
 */
export async function composeCommercialVideoWithAiFragments(params: {
  aiClipPaths: string[];
  fullMp3Path: string;
  outputFullMp4Path: string;
  brandName: string;
  title: string;
  styleLabel: string;
  slogan?: string;
}): Promise<number> {
  const fullAudioDur = (await getAudioDurationSeconds(params.fullMp3Path)) || 45;
  const slots = buildStoryboardSlots(params.aiClipPaths, fullAudioDur);
  const outroDuration = Math.min(9.5, Math.max(6.5, fullAudioDur * 0.2));
  const outroStart = Math.max(6, Math.round((fullAudioDur - outroDuration) * 10) / 10);
  const outroExpr = outroStart.toFixed(1);

  const safeBrand = escapeDrawtext(params.brandName.slice(0, 40) || 'Tu Marca');
  const safeSub = escapeDrawtext(
    (params.slogan || params.title || params.styleLabel).slice(0, 62),
  );
  const safeTagline = escapeDrawtext(
    (params.slogan || `${params.title} · ${params.styleLabel}`).slice(0, 66),
  );

  const logoPath = resolveAssetPath('aistudio', 'file_0000000037d8820eb7d332a905a96370_f3653883.png');
  const hasLogo = fs.existsSync(logoPath);
  const hasFont = fs.existsSync(FONT_PATH);
  const fontArg = hasFont ? `fontfile=${FONT_PATH}:` : '';

  const inputs: string[] = [];
  for (const slot of slots) {
    inputs.push('-stream_loop', '-1', '-t', String(slot.durationSec), '-i', slot.clipPath);
  }
  const audioIdx = slots.length;
  inputs.push('-i', params.fullMp3Path);

  let logoIdx = -1;
  if (hasLogo) {
    logoIdx = slots.length + 1;
    inputs.push('-i', logoPath);
  }

  const filterParts: string[] = [];

  // Normalize each fragment clip cleanly to 1280x720 24fps
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const baseScale = 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720';
    let variantFilter = '';
    if (slot.variant === 'closeup') {
      variantFilter = ',crop=iw*0.84:ih*0.84,scale=1280:720';
    } else if (slot.variant === 'mirror') {
      variantFilter = ',hflip';
    }
    filterParts.push(
      `[${i}:v]${baseScale}${variantFilter},fps=24,format=yuv420p,setsar=1,setpts=PTS-STARTPTS[frag${i}]`,
    );
  }

  // Chain fragments with smooth xfade transitions
  const xfadeDur = 0.5;
  let currentStream = '[frag0]';
  let cumulativeDur = slots[0].durationSec;

  for (let i = 1; i < slots.length; i++) {
    const offset = Math.max(0.5, Math.round((cumulativeDur - xfadeDur) * 100) / 100);
    const outLabel = i === slots.length - 1 ? '[stitched]' : `[xf${i}]`;
    filterParts.push(
      `${currentStream}[frag${i}]xfade=transition=${slots[i].transition}:duration=${xfadeDur}:offset=${offset}${outLabel}`,
    );
    currentStream = outLabel;
    cumulativeDur = cumulativeDur + slots[i].durationSec - xfadeDur;
  }

  // Lower-third bar (Acts 1-3) + Closing dark backdrop (Act 4)
  filterParts.push(
    `[stitched]drawbox=enable='lt(t,${outroExpr})':x=0:y=ih-130:w=iw:h=130:color=#0B0D1F@0.72:t=fill,` +
      `drawbox=enable='gte(t,${outroExpr})':x=0:y=0:w=iw:h=ih:color=#0B0D1F@0.62:t=fill[basebg]`,
  );

  // Audio waveform visualizer during Acts 1-3
  filterParts.push(
    `[${audioIdx}:a]showwaves=s=420x64:mode=cline:colors=#6366F1|#8B5CF6|#F8FAFF:rate=24,format=yuva420p[waves]`,
  );
  filterParts.push(
    `[basebg][waves]overlay=W-w-36:H-96:enable='lt(t,${outroExpr})'[withwaves]`,
  );

  let videoLabel = '[withwaves]';
  if (hasLogo && logoIdx >= 0) {
    filterParts.push(`[${logoIdx}:v]split=2[logoSmallSrc][logoBigSrc]`);
    filterParts.push('[logoSmallSrc]scale=135:-1[logoSmall]');
    filterParts.push('[logoBigSrc]scale=320:-1[logoBig]');
    filterParts.push(
      `${videoLabel}[logoSmall]overlay=32:26:enable='lt(t,${outroExpr})'[withLogoSmall]`,
    );
    filterParts.push(
      `[withLogoSmall][logoBig]overlay=(W-w)/2:H*0.18:enable='gte(t,${outroExpr})'[withLogo]`,
    );
    videoLabel = '[withLogo]';
  }

  const drawCommands: string[] = [
    // Acts 1-3 lower-third brand + subtitle
    `drawtext=${fontArg}enable='lt(t,${outroExpr})':text='${safeBrand}':fontcolor=#F8FAFF:fontsize=34:shadowcolor=#090B1A@0.9:shadowx=1:shadowy=2:x=38:y=h-100`,
    `drawtext=${fontArg}enable='lt(t,${outroExpr})':text='${safeSub}':fontcolor=#C4B5FD:fontsize=20:shadowcolor=#090B1A@0.9:shadowx=1:shadowy=1:x=38:y=h-54`,
    // Act 4 centered brand name & memorable closing tagline
    `drawtext=${fontArg}enable='gte(t,${outroExpr})':text='${safeBrand}':fontcolor=#F8FAFF:fontsize=56:shadowcolor=#090B1A@0.95:shadowx=2:shadowy=3:x=(w-text_w)/2:y=h*0.54`,
    `drawtext=${fontArg}enable='gte(t,${outroExpr})':text='${safeTagline}':fontcolor=#C4B5FD:fontsize=24:shadowcolor=#090B1A@0.9:shadowx=1:shadowy=2:x=(w-text_w)/2:y=h*0.66`,
  ];

  filterParts.push(`${videoLabel}${drawCommands.join(',')}[v]`);

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[v]',
      '-map',
      `${audioIdx}:a`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '44100',
      '-movflags',
      '+faststart',
      '-shortest',
      params.outputFullMp4Path,
    ],
    { maxBuffer: 32 * 1024 * 1024 },
  );

  return getAudioDurationSeconds(params.outputFullMp4Path);
}

export async function composeCommercialVideoWithAiClip(params: {
  aiClipPath: string;
  fullMp3Path: string;
  outputFullMp4Path: string;
  brandName: string;
  title: string;
  styleLabel: string;
  slogan?: string;
}): Promise<number> {
  return composeCommercialVideoWithAiFragments({
    aiClipPaths: [params.aiClipPath],
    fullMp3Path: params.fullMp3Path,
    outputFullMp4Path: params.outputFullMp4Path,
    brandName: params.brandName,
    title: params.title,
    styleLabel: params.styleLabel,
    slogan: params.slogan,
  });
}

export async function renderStudioCommercialVideo(params: {
  fullMp3Path: string;
  outputFullMp4Path: string;
  brandName: string;
  title: string;
  styleLabel: string;
  slogan?: string;
}): Promise<number> {
  const fullAudioDur = (await getAudioDurationSeconds(params.fullMp3Path)) || 45;
  const outroDuration = Math.min(9.5, Math.max(6.5, fullAudioDur * 0.2));
  const outroStart = Math.max(6, Math.round((fullAudioDur - outroDuration) * 10) / 10);
  const outroExpr = outroStart.toFixed(1);

  const safeBrand = escapeDrawtext(params.brandName.slice(0, 42) || 'Tu Marca');
  const safeTitle = escapeDrawtext(params.title.slice(0, 56) || 'Jingle Original');
  const safeStyle = escapeDrawtext(params.styleLabel.slice(0, 38) || 'Pop comercial');
  const safeSlogan = escapeDrawtext((params.slogan || params.title).slice(0, 64));

  const bgVideoPath = resolveAssetPath(
    'aistudio',
    'AaJnpYlQxXJ92cLNhMDmcw-AaJnpYlQe9MjRVojXcJQuw_9d4810a4.mp4',
  );
  const logoPath = resolveAssetPath(
    'aistudio',
    'file_0000000037d8820eb7d332a905a96370_f3653883.png',
  );
  const hasBgVideo = fs.existsSync(bgVideoPath);
  const hasLogo = fs.existsSync(logoPath);
  const hasFont = fs.existsSync(FONT_PATH);
  const fontArg = hasFont ? `fontfile=${FONT_PATH}:` : '';

  const inputs: string[] = [];
  if (hasBgVideo) {
    inputs.push('-stream_loop', '-1', '-i', bgVideoPath);
  } else {
    inputs.push('-f', 'lavfi', '-i', 'color=c=#111329:s=1280x720:r=24');
  }
  inputs.push('-i', params.fullMp3Path);
  if (hasLogo) {
    inputs.push('-i', logoPath);
  }

  const filterParts: string[] = [];
  if (hasBgVideo) {
    filterParts.push(
      `[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,eq=brightness=0.14:contrast=1.18:saturation=1.45,drawbox=enable='gte(t,${outroExpr})':x=0:y=0:w=iw:h=ih:color=#0B0D1F@0.56:t=fill[bg]`,
    );
  } else {
    filterParts.push('[0:v]format=yuv420p[bg]');
  }

  filterParts.push(
    '[1:a]showwaves=s=1120x150:mode=cline:colors=#6366F1|#8B5CF6|#F8FAFF:rate=24,format=yuva420p[waves]',
  );
  filterParts.push(
    `[bg][waves]overlay=(W-w)/2:H-205:enable='lt(t,${outroExpr})'[withwaves]`,
  );

  let currentLabel = '[withwaves]';
  if (hasLogo) {
    filterParts.push('[2:v]scale=320:-1[logoBig]');
    filterParts.push(
      `${currentLabel}[logoBig]overlay=(W-w)/2:H*0.18:enable='gte(t,${outroExpr})'[withlogo]`,
    );
    currentLabel = '[withlogo]';
  }

  const drawCommands: string[] = [
    `drawtext=${fontArg}enable='lt(t,${outroExpr})':text='${safeBrand}':fontcolor=#F8FAFF:fontsize=56:shadowcolor=#090B1A@0.9:shadowx=2:shadowy=3:x=(w-text_w)/2:y=160`,
    `drawtext=${fontArg}enable='lt(t,${outroExpr})':text='${safeTitle}':fontcolor=#E0E7FF:fontsize=28:shadowcolor=#090B1A@0.85:shadowx=1:shadowy=2:x=(w-text_w)/2:y=236`,
    `drawtext=${fontArg}enable='lt(t,${outroExpr})':text='${safeStyle}':fontcolor=#A78BFA:fontsize=22:shadowcolor=#090B1A@0.85:shadowx=1:shadowy=2:x=(w-text_w)/2:y=284`,
    `drawtext=${fontArg}enable='gte(t,${outroExpr})':text='${safeBrand}':fontcolor=#F8FAFF:fontsize=56:shadowcolor=#090B1A@0.95:shadowx=2:shadowy=3:x=(w-text_w)/2:y=h*0.54`,
    `drawtext=${fontArg}enable='gte(t,${outroExpr})':text='${safeSlogan}':fontcolor=#C4B5FD:fontsize=24:shadowcolor=#090B1A@0.9:shadowx=1:shadowy=2:x=(w-text_w)/2:y=h*0.66`,
  ];

  filterParts.push(`${currentLabel}${drawCommands.join(',')}[v]`);

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[v]',
      '-map',
      '1:a',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '44100',
      '-movflags',
      '+faststart',
      '-shortest',
      params.outputFullMp4Path,
    ],
    { maxBuffer: 20 * 1024 * 1024 },
  );

  return getAudioDurationSeconds(params.outputFullMp4Path);
}

/**
 * Generates clean 30s (Muestra comercial) or 20s (Redes sociales) cuts preserving
 * both the opening hook/middle scenes AND the memorable logo closing card.
 */
export async function createCommercialDurationCut(params: {
  fullMp4Path: string;
  outputMp4Path: string;
  targetSeconds: 30 | 20;
}): Promise<number> {
  const fullDuration = await getAudioDurationSeconds(params.fullMp4Path);
  if (fullDuration <= 0 || fullDuration <= params.targetSeconds + 1.5) {
    const fadeStart = Math.max(0, Math.min(params.targetSeconds, fullDuration || params.targetSeconds) - 1.2).toFixed(2);
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        params.fullMp4Path,
        '-t',
        String(params.targetSeconds),
        '-af',
        `afade=t=out:st=${fadeStart}:d=1.2`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '22',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        params.outputMp4Path,
      ],
      { maxBuffer: 20 * 1024 * 1024 },
    );
    return getAudioDurationSeconds(params.outputMp4Path);
  }

  // Combine opening+middle hook with the memorable logo closing tail via smooth crossfade
  const tailDur = params.targetSeconds === 30 ? 8.5 : 7.0;
  const xfadeDur = 0.5;
  const headDur = params.targetSeconds - tailDur + xfadeDur;
  const tailStart = Math.max(headDur, fullDuration - tailDur);
  const fadeOutStart = Math.max(0, params.targetSeconds - 1.2).toFixed(2);
  const offset = (headDur - xfadeDur).toFixed(2);

  const filterComplex = [
    `[0:v]trim=0:${headDur.toFixed(2)},setpts=PTS-STARTPTS[vh]`,
    `[0:v]trim=${tailStart.toFixed(2)}:${fullDuration.toFixed(2)},setpts=PTS-STARTPTS[vt]`,
    `[vh][vt]xfade=transition=fade:duration=${xfadeDur}:offset=${offset}[v]`,
    `[0:a]atrim=0:${headDur.toFixed(2)},asetpts=PTS-STARTPTS[ah]`,
    `[0:a]atrim=${tailStart.toFixed(2)}:${fullDuration.toFixed(2)},asetpts=PTS-STARTPTS[at]`,
    `[ah][at]acrossfade=d=${xfadeDur},afade=t=out:st=${fadeOutStart}:d=1.2[a]`,
  ].join(';');

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      params.fullMp4Path,
      '-filter_complex',
      filterComplex,
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      params.outputMp4Path,
    ],
    { maxBuffer: 20 * 1024 * 1024 },
  );

  return getAudioDurationSeconds(params.outputMp4Path);
}

/**
 * Cuts the first 40 seconds of the video and stamps the official brand logo PNG
 * as a semi-transparent tiled watermark across the entire video frame ("marca de agua con mi logo").
 */
export async function createWatermarkedPreviewVideo(params: {
  fullMp4Path: string;
  previewMp4Path: string;
  maxSeconds?: number;
}): Promise<number> {
  const clampedMax = Math.max(
    10,
    Math.min(VIDEO_PREVIEW_MAX_SECONDS, Math.round(params.maxSeconds ?? VIDEO_PREVIEW_MAX_SECONDS)),
  );
  const fullDuration = await getAudioDurationSeconds(params.fullMp4Path);
  const effectiveDuration =
    fullDuration > 0 ? Math.min(clampedMax, fullDuration) : clampedMax;
  const fadeStart = Math.max(0, effectiveDuration - 1.5).toFixed(2);

  const logoPath = resolveAssetPath(
    'aistudio',
    'file_0000000037d8820eb7d332a905a96370_f3653883.png',
  );
  const hasLogo = fs.existsSync(logoPath);
  const hasFont = fs.existsSync(FONT_PATH);
  const fontArg = hasFont ? `fontfile=${FONT_PATH}:` : '';

  if (hasLogo) {
    // 8 staggered perimeter logo tiles (3x3 minus center) + 1 prominent semi-transparent centered logo
    const tileCoords = [
      { x: 'W*0.16', y: 'H*0.14' },
      { x: '(W-w)/2', y: 'H*0.07' },
      { x: 'W-w-W*0.08', y: 'H*0.14' },
      { x: 'W*0.07', y: '(H-h)/2' },
      { x: 'W-w-W*0.07', y: '(H-h)/2' },
      { x: 'W*0.12', y: 'H-h-H*0.12' },
      { x: '(W-w)/2', y: 'H-h-H*0.06' },
      { x: 'W-w-W*0.10', y: 'H-h-H*0.12' },
    ];

    const filterParts: string[] = [
      `[1:v]format=rgba,scale=190:-1,colorchannelmixer=aa=0.34,split=${tileCoords.length}${tileCoords
        .map((_, idx) => `[wt${idx}]`)
        .join('')}`,
      '[1:v]format=rgba,scale=420:-1,colorchannelmixer=aa=0.45[wmCenter]',
    ];

    let cur = '[0:v]';
    for (let i = 0; i < tileCoords.length; i++) {
      const next = `[step${i}]`;
      filterParts.push(
        `${cur}[wt${i}]overlay=${tileCoords[i].x}:${tileCoords[i].y}:eof_action=repeat${next}`,
      );
      cur = next;
    }

    const previewNote = escapeDrawtext('VISTA PREVIA 40S · SIN LICENCIA COMERCIAL');
    filterParts.push(
      `${cur}[wmCenter]overlay=(W-w)/2:(H-h)/2:eof_action=repeat,` +
        `drawtext=${fontArg}text='${previewNote}':fontcolor=white@0.82:fontsize=h*0.026:box=1:boxcolor=#111329@0.65:boxborderw=8:x=(w-text_w)/2:y=h*0.64[v]`,
    );

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        params.fullMp4Path,
        '-i',
        logoPath,
        '-t',
        String(clampedMax),
        '-filter_complex',
        filterParts.join(';'),
        '-map',
        '[v]',
        '-map',
        '0:a',
        '-af',
        `afade=t=out:st=${fadeStart}:d=1.5`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '24',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        params.previewMp4Path,
      ],
      { maxBuffer: 20 * 1024 * 1024 },
    );
  } else {
    const wmText = escapeDrawtext('JINGLE STUDIO AI · VISTA PREVIA');
    const centerBanner = escapeDrawtext('VISTA PREVIA 40S · SIN LICENCIA COMERCIAL');

    const xPositions = ['w*0.03', 'w*0.36', 'w*0.69'];
    const yPositions = ['h*0.09', 'h*0.31', 'h*0.56', 'h*0.79'];

    const wmDraws: string[] = [];
    for (let row = 0; row < yPositions.length; row++) {
      for (let col = 0; col < xPositions.length; col++) {
        const xExpr = row % 2 === 1 ? `${xPositions[col]}+w*0.02` : xPositions[col];
        wmDraws.push(
          `drawtext=${fontArg}text='${wmText}':fontcolor=white@0.32:fontsize=h*0.026:shadowcolor=black@0.45:shadowx=1:shadowy=1:x=${xExpr}:y=${yPositions[row]}`,
        );
      }
    }

    wmDraws.push(
      `drawtext=${fontArg}text='${centerBanner}':fontcolor=white@0.82:fontsize=h*0.032:box=1:boxcolor=#111329@0.68:boxborderw=12:x=(w-text_w)/2:y=h*0.44`,
    );

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        params.fullMp4Path,
        '-t',
        String(clampedMax),
        '-vf',
        wmDraws.join(','),
        '-af',
        `afade=t=out:st=${fadeStart}:d=1.5`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '24',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        params.previewMp4Path,
      ],
      { maxBuffer: 20 * 1024 * 1024 },
    );
  }

  const previewDur = await getAudioDurationSeconds(params.previewMp4Path);
  return previewDur || effectiveDuration;
}
