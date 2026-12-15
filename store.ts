import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const STORAGE_ROOT = path.resolve(process.cwd(), 'storage');
export const FULL_AUDIO_DIR = path.join(STORAGE_ROOT, 'full');
export const PREVIEW_AUDIO_DIR = path.join(STORAGE_ROOT, 'previews');
const LEDGER_PATH = path.join(STORAGE_ROOT, 'ledger.json');

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
function getSigningSecret(): string {
  return process.env.RECEIPT_SIGNING_SECRET || EPHEMERAL_SECRET;
}

export interface ServerSongRecord {
  id: string;
  userId: string;
  brandName: string;
  title: string;
  musicStyle: string;
  voiceType: string;
  fullFilename: string;
  previewFilename: string;
  fullVideoFilename?: string | null;
  previewVideoFilename?: string | null;
  fullDuration: number;
  previewDuration: number;
  videoPreviewDuration?: number;
  videoSource?: 'openrouter' | 'kie-mp4' | 'studio-render';
  videoModel?: string;
  videoFragmentsCount?: number;
  videoWarning?: string | null;
  isUnlocked: boolean;
  unlockedOrderId: string | null;
  unlockedAt: string | null;
  createdAt: string;
}

export interface ServerOrderRecord {
  id: string;
  buyOrder: string;
  userId: string;
  songId: string;
  brandName: string;
  songTitle: string;
  amount: number;
  discountApplied: number;
  promotionCode: string;
  status: 'pending' | 'paid' | 'failed' | 'cancelled';
  webpayToken: string;
  webpayUrl: string;
  authorizationCode: string | null;
  cardLast4: string | null;
  paymentTypeCode: string | null;
  receiptSignature: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServerSettings {
  priceClp: number;
  salesEnabled: boolean;
  discountPercent: number;
  previewDurationSeconds: number;
  unlockHeadline: string;
  unlockDescription: string;
  musicProvider: string;
  webpayEnvironment: 'integration' | 'production';
  updatedAt: string;
}

export interface ServerPromotion {
  id: string;
  code: string;
  description: string;
  discountPercent: number;
  active: boolean;
}

interface LedgerState {
  songs: Record<string, ServerSongRecord>;
  orders: Record<string, ServerOrderRecord>;
  settings: ServerSettings;
  promotions: Record<string, ServerPromotion>;
  adminEmails: string[];
}

const DEFAULT_SETTINGS: ServerSettings = {
  priceClp: 19900,
  salesEnabled: true,
  discountPercent: 0,
  previewDurationSeconds: 50,
  unlockHeadline: '¡Tu jingle está listo!',
  unlockDescription:
    'Ya puedes escuchar una parte de tu canción. Desbloquea la versión completa y haz que tu marca suene en todas partes.',
  musicProvider: 'Kie.ai ai-music-api/generate (V6)',
  webpayEnvironment: process.env.WEBPAY_ENV === 'production' ? 'production' : 'integration',
  updatedAt: new Date().toISOString(),
};

function ensureStorageDirs(): void {
  fs.mkdirSync(FULL_AUDIO_DIR, { recursive: true });
  fs.mkdirSync(PREVIEW_AUDIO_DIR, { recursive: true });
}

function readLedger(): LedgerState {
  ensureStorageDirs();
  if (!fs.existsSync(LEDGER_PATH)) {
    const initial: LedgerState = {
      songs: {},
      orders: {},
      settings: { ...DEFAULT_SETTINGS },
      promotions: {},
      adminEmails: [
        (process.env.ADMIN_EMAIL || 'javierapeoboste@gmail.com').toLowerCase(),
      ],
    };
    fs.writeFileSync(LEDGER_PATH, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  const raw = fs.readFileSync(LEDGER_PATH, 'utf8');
  const parsed = JSON.parse(raw) as Partial<LedgerState>;
  const mergedSettings = { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) };
  if (mergedSettings.musicProvider === 'Kie.ai Music API (V4_5)') {
    mergedSettings.musicProvider = DEFAULT_SETTINGS.musicProvider;
  }
  return {
    songs: parsed.songs ?? {},
    orders: parsed.orders ?? {},
    settings: mergedSettings,
    promotions: parsed.promotions ?? {},
    adminEmails: parsed.adminEmails ?? [
      (process.env.ADMIN_EMAIL || 'javierapeoboste@gmail.com').toLowerCase(),
    ],
  };
}

function writeLedger(state: LedgerState): void {
  ensureStorageDirs();
  const tempPath = `${LEDGER_PATH}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tempPath, LEDGER_PATH);
}

export function sanitizeId(id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new Error('Identificador inválido');
  }
  return id;
}

export function resolveSafeAudioPath(baseDir: string, filename: string): string {
  const safeName = path.basename(filename);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Ruta de archivo no permitida');
  }
  return resolved;
}

export function getSettings(): ServerSettings {
  return readLedger().settings;
}

export function updateSettings(partial: Partial<ServerSettings>): ServerSettings {
  const state = readLedger();
  const next: ServerSettings = {
    ...state.settings,
    ...partial,
    priceClp:
      typeof partial.priceClp === 'number' && Number.isFinite(partial.priceClp)
        ? Math.max(50, Math.min(10_000_000, Math.round(partial.priceClp)))
        : state.settings.priceClp,
    discountPercent:
      typeof partial.discountPercent === 'number' && Number.isFinite(partial.discountPercent)
        ? Math.max(0, Math.min(95, Math.round(partial.discountPercent)))
        : state.settings.discountPercent,
    previewDurationSeconds:
      typeof partial.previewDurationSeconds === 'number' &&
      Number.isFinite(partial.previewDurationSeconds)
        ? Math.max(10, Math.min(180, Math.round(partial.previewDurationSeconds)))
        : state.settings.previewDurationSeconds,
    updatedAt: new Date().toISOString(),
  };
  state.settings = next;
  writeLedger(state);
  return next;
}

export function syncPromotions(promos: ServerPromotion[]): void {
  const state = readLedger();
  const map: Record<string, ServerPromotion> = {};
  for (const p of promos) {
    if (p.id && p.code) {
      map[p.id] = p;
    }
  }
  state.promotions = map;
  writeLedger(state);
}

export function findActivePromotion(code: string): ServerPromotion | null {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
  const state = readLedger();
  for (const promo of Object.values(state.promotions)) {
    if (promo.active && promo.code.trim().toUpperCase() === normalized) {
      return promo;
    }
  }
  return null;
}

export function saveSongRecord(record: ServerSongRecord): void {
  const state = readLedger();
  state.songs[record.id] = record;
  writeLedger(state);
}

export function getSongRecord(songId: string): ServerSongRecord | null {
  const safeId = sanitizeId(songId);
  return readLedger().songs[safeId] ?? null;
}

export function listSongs(): ServerSongRecord[] {
  return Object.values(readLedger().songs).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function saveOrderRecord(order: ServerOrderRecord): void {
  const state = readLedger();
  state.orders[order.id] = order;
  writeLedger(state);
}

export function getOrderRecord(orderId: string): ServerOrderRecord | null {
  const safeId = sanitizeId(orderId);
  return readLedger().orders[safeId] ?? null;
}

export function findOrderByToken(token: string): ServerOrderRecord | null {
  const state = readLedger();
  return Object.values(state.orders).find((o) => o.webpayToken === token) ?? null;
}

export function findOrderByBuyOrder(buyOrder: string): ServerOrderRecord | null {
  const state = readLedger();
  return Object.values(state.orders).find((o) => o.buyOrder === buyOrder) ?? null;
}

export function listOrders(): ServerOrderRecord[] {
  return Object.values(readLedger().orders).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function signPaymentReceipt(payload: {
  orderId: string;
  songId: string;
  userId: string;
  buyOrder: string;
  amount: number;
  authorizationCode: string;
}): string {
  const serialized = `${payload.orderId}|${payload.songId}|${payload.userId}|${payload.buyOrder}|${payload.amount}|${payload.authorizationCode}`;
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(serialized)
    .digest('hex');
}

export function markOrderPaidAndUnlockSong(params: {
  orderId: string;
  authorizationCode: string;
  cardLast4: string;
  paymentTypeCode: string;
}): { order: ServerOrderRecord; song: ServerSongRecord | null } {
  const state = readLedger();
  const order = state.orders[params.orderId];
  if (!order) {
    throw new Error('Orden no encontrada en el servidor');
  }
  const now = new Date().toISOString();
  const receiptSignature = signPaymentReceipt({
    orderId: order.id,
    songId: order.songId,
    userId: order.userId,
    buyOrder: order.buyOrder,
    amount: order.amount,
    authorizationCode: params.authorizationCode,
  });

  order.status = 'paid';
  order.authorizationCode = params.authorizationCode;
  order.cardLast4 = params.cardLast4;
  order.paymentTypeCode = params.paymentTypeCode;
  order.receiptSignature = receiptSignature;
  order.updatedAt = now;

  const song = state.songs[order.songId] ?? null;
  if (song) {
    song.isUnlocked = true;
    song.unlockedOrderId = order.id;
    song.unlockedAt = now;
  }

  writeLedger(state);
  return { order, song };
}

export function markOrderStatus(
  orderId: string,
  status: 'failed' | 'cancelled',
): ServerOrderRecord | null {
  const state = readLedger();
  const order = state.orders[orderId];
  if (!order) return null;
  if (order.status === 'paid') return order;
  order.status = status;
  order.updatedAt = new Date().toISOString();
  writeLedger(state);
  return order;
}

export function getAdminEmails(): string[] {
  return readLedger().adminEmails;
}

export function addAdminEmail(email: string): void {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return;
  const state = readLedger();
  if (!state.adminEmails.includes(normalized)) {
    state.adminEmails.push(normalized);
    writeLedger(state);
  }
}

export function removeAdminEmail(email: string): void {
  const primary = (process.env.ADMIN_EMAIL || 'javierapeoboste@gmail.com').toLowerCase();
  const normalized = email.trim().toLowerCase();
  if (normalized === primary) return;
  const state = readLedger();
  state.adminEmails = state.adminEmails.filter((e) => e !== normalized);
  writeLedger(state);
}
