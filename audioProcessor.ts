import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function getAudioDurationSeconds(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    const parsed = Number.parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 10) / 10 : 0;
  } catch {
    return 0;
  }
}

export async function convertAudioBufferToMp3(
  inputBuffer: Buffer,
  inputExt: string,
  outputMp3Path: string,
): Promise<number> {
  if (inputExt === 'mp3') {
    fs.writeFileSync(outputMp3Path, inputBuffer);
    return getAudioDurationSeconds(outputMp3Path);
  }
  const tempInput = `${outputMp3Path}.src.${inputExt}`;
  fs.writeFileSync(tempInput, inputBuffer);
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      tempInput,
      '-vn',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      '-ar',
      '44100',
      outputMp3Path,
    ]);
  } finally {
    if (fs.existsSync(tempInput)) {
      fs.unlinkSync(tempInput);
    }
  }
  return getAudioDurationSeconds(outputMp3Path);
}

export async function createTruncatedPreviewMp3(
  fullMp3Path: string,
  previewMp3Path: string,
  maxSeconds: number,
): Promise<{ fullDuration: number; previewDuration: number }> {
  const clampedMax = Math.max(10, Math.min(180, Math.round(maxSeconds)));
  const fullDuration = await getAudioDurationSeconds(fullMp3Path);
  const effectiveDuration =
    fullDuration > 0 ? Math.min(clampedMax, fullDuration) : clampedMax;
  const fadeStart = Math.max(0, effectiveDuration - 1.8).toFixed(2);

  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    fullMp3Path,
    '-t',
    String(clampedMax),
    '-af',
    `afade=t=out:st=${fadeStart}:d=1.8`,
    '-c:a',
    'libmp3lame',
    '-b:a',
    '192k',
    previewMp3Path,
  ]);

  const previewDuration = await getAudioDurationSeconds(previewMp3Path);
  return {
    fullDuration: fullDuration || previewDuration,
    previewDuration: previewDuration || effectiveDuration,
  };
}

/**
 * Generates clean studio reference loops ONLY for the landing page "Escuchar ejemplos"
 * showcase section (never used as user-generated AI results).
 */
export async function ensureShowcaseSampleFiles(): Promise<void> {
  const samplesDir = path.resolve(process.cwd(), 'public', 'assets', 'samples');
  fs.mkdirSync(samplesDir, { recursive: true });

  const specs = [
    {
      filename: 'cafe-aurora-pop.mp3',
      filter:
        "sine=f=261.63:d=18[a];sine=f=329.63:d=18[b];sine=f=392.00:d=18[c];sine=f=523.25:d=18[d];[a][b][c][d]amix=inputs=4:duration=longest,tremolo=f=4:d=0.45,afade=t=in:st=0:d=0.6,afade=t=out:st=16.5:d=1.5,volume=0.35",
    },
    {
      filename: 'fitpulse-electro.mp3',
      filter:
        "sine=f=220.00:d=18[a];sine=f=277.18:d=18[b];sine=f=329.63:d=18[c];sine=f=440.00:d=18[d];[a][b][c][d]amix=inputs=4:duration=longest,tremolo=f=6.5:d=0.6,afade=t=in:st=0:d=0.4,afade=t=out:st=16.5:d=1.5,volume=0.35",
    },
    {
      filename: 'mercado-sol-cumbia.mp3',
      filter:
        "sine=f=293.66:d=18[a];sine=f=369.99:d=18[b];sine=f=440.00:d=18[c];sine=f=587.33:d=18[d];[a][b][c][d]amix=inputs=4:duration=longest,tremolo=f=5.2:d=0.5,afade=t=in:st=0:d=0.5,afade=t=out:st=16.5:d=1.5,volume=0.35",
    },
  ];

  for (const spec of specs) {
    const outPath = path.join(samplesDir, spec.filename);
    if (!fs.existsSync(outPath)) {
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-f',
          'lavfi',
          '-i',
          spec.filter,
          '-c:a',
          'libmp3lame',
          '-b:a',
          '128k',
          outPath,
        ]);
      } catch {
        // Non-fatal if lavfi fails in minimal ffmpeg build
      }
    }
  }
}
