import 'dotenv/config';
import http from 'http';
import zlib from 'zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import type {
  GroundingSource,
  NandCellType,
  SpecConfidence,
  SsdHardwareProfile,
  TechnicalWarning,
} from './src/types/nvme.ts';
import { clampFiniteInt, sanitizeHttpUrl, stripControlChars } from './src/lib/sanitize.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

// =============================================================================
// Strict Singleton: Gemini Client (one shared instance per active API key)
// =============================================================================
let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiKey = '';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY no está configurada en el entorno del servidor.');
  }
  if (!cachedGeminiClient || cachedGeminiKey !== apiKey) {
    cachedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedGeminiKey = apiKey;
  }
  return cachedGeminiClient;
}

// =============================================================================
// Strict Singleton: Sliding-Window Rate Limiter (KISS / Menor Potencia)
// =============================================================================
class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  isAllowed(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((t) => t > cutoff);

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.buckets.set(key, timestamps);
      return { allowed: false, retryAfterSec };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);

    // Opportunistic cleanup to keep memory bounded
    if (this.buckets.size > 500) {
      for (const [bucketKey, vals] of this.buckets) {
        if (vals.length === 0 || vals[vals.length - 1] <= cutoff) {
          this.buckets.delete(bucketKey);
        }
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }
}

const rateLimiter = new SlidingWindowRateLimiter();

// =============================================================================
// Security & Compression Middleware (Zero External Dependencies)
// =============================================================================
function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  // Keep Google OAuth signInWithPopup functional while isolating cross-origin windows
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  // Compatible with AI Studio preview iframe; optional strict standalone header via env
  res.setHeader(
    'Content-Security-Policy',
    "frame-ancestors 'self' https://*.google.com https://*.run.app https://aistudio.google.com"
  );

  if (process.env.STRICT_FRAME_OPTIONS === 'true') {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }

  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').toLowerCase();
  if (req.secure || forwardedProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  next();
}

function sameOriginAndCsrfGuard(req: Request, res: Response, next: NextFunction): void {
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';

  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (hostHeader && originHost !== hostHeader) {
        res.status(403).json({ error: 'Solicitud bloqueada por política CORS same-origin.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
    } catch {
      res.status(403).json({ error: 'Cabecera Origin inválida.' });
      return;
    }
  }

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
    res.status(204).end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
    const xRequestedWith = String(req.headers['x-requested-with'] ?? '').trim();
    if (secFetchSite === 'cross-site' && !xRequestedWith) {
      res.status(403).json({ error: 'Solicitud bloqueada por protección anti-CSRF.' });
      return;
    }
  }

  next();
}

function createRateLimitMiddleware(scope: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const check = rateLimiter.isAllowed(`${scope}:${clientIp}`, maxRequests, windowMs);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSec));
      res.status(429).json({
        error: `Demasiadas solicitudes consecutivas. Reintenta en ${check.retryAfterSec}s.`,
      });
      return;
    }
    next();
  };
}

function sendCompressedJson(req: Request, res: Response, payload: unknown, statusCode = 200): void {
  const jsonText = JSON.stringify(payload);
  const rawBuffer = Buffer.from(jsonText, 'utf8');
  res.status(statusCode);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Accept-Encoding, Origin');

  if (rawBuffer.byteLength < 512) {
    res.end(rawBuffer);
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] ?? '').toLowerCase();
  if (acceptEncoding.includes('br')) {
    zlib.brotliCompress(
      rawBuffer,
      { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
      (err, compressed) => {
        if (err) {
          res.end(rawBuffer);
          return;
        }
        res.setHeader('Content-Encoding', 'br');
        res.end(compressed);
      }
    );
    return;
  }

  if (acceptEncoding.includes('gzip')) {
    zlib.gzip(rawBuffer, { level: 6 }, (err, compressed) => {
      if (err) {
        res.end(rawBuffer);
        return;
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.end(compressed);
    });
    return;
  }

  res.end(rawBuffer);
}

// =============================================================================
// Resilient AI Retry Helper (Exponential Backoff for transient 429/5xx)
// =============================================================================
async function withExponentialBackoff<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= maxRetries) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const status = Number(err?.status || err?.code || 0);
      const isTransient = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 350 * Math.pow(2, attempt) + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      attempt += 1;
    }
  }
  throw lastError;
}

// =============================================================================
// Model Normalizers & Domain Helpers (Pure Functions)
// =============================================================================
function normalizeStatus(status: unknown): SpecConfidence {
  return status === 'verified' ? 'verified' : 'estimated';
}

function normalizeNandType(raw: unknown): NandCellType {
  const str = String(raw || '').toUpperCase();
  if (str.includes('QLC')) return 'QLC';
  if (str.includes('TLC')) return 'TLC';
  if (str.includes('MLC')) return 'MLC';
  if (str.includes('SLC')) return 'SLC';
  return 'TLC';
}

function parseNumber(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').match(/\d+(\.\d+)?/);
    if (cleaned) {
      const parsed = Number(cleaned[0]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return fallback;
}

function computeIdemaSectors512(capacityGB: number): string {
  const gb = Math.max(64, Math.round(capacityGB));
  const sectors = 97696368n + 1953504n * BigInt(gb - 50);
  return sectors.toString();
}

function extractJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('INVALID_JSON_RESPONSE');
  }
  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('INVALID_JSON_RESPONSE');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error('INVALID_JSON_RESPONSE');
  }
}

function extractCitationSources(interaction: any): GroundingSource[] {
  const seenUris = new Set<string>();
  const sources: GroundingSource[] = [];

  const addSource = (rawUrl: unknown, rawTitle: unknown) => {
    const safeUri = sanitizeHttpUrl(rawUrl, 512);
    const safeTitle = stripControlChars(rawTitle, 180);
    if (safeUri && !seenUris.has(safeUri)) {
      seenUris.add(safeUri);
      sources.push({
        title: safeTitle || safeUri,
        uri: safeUri,
      });
    }
  };

  for (const step of interaction?.steps ?? []) {
    if (step?.type === 'model_output' && Array.isArray(step.content)) {
      for (const block of step.content) {
        if (block?.type === 'text' && Array.isArray(block.annotations)) {
          for (const ann of block.annotations) {
            if (ann?.type === 'url_citation' && ann?.url) {
              addSource(ann.url, ann.title);
              if (sources.length >= 12) return sources;
            }
          }
        }
      }
    } else if (step?.type === 'google_search_result' && Array.isArray(step.result)) {
      for (const item of step.result) {
        if (item?.url) {
          addSource(item.url, item.title);
          if (sources.length >= 12) return sources;
        }
      }
    }
  }

  return sources;
}

function buildDerivedWarnings(profile: Omit<SsdHardwareProfile, 'warnings'>): TechnicalWarning[] {
  const warnings: TechnicalWarning[] = [];

  if (profile.nandType.value === 'QLC') {
    warnings.push({
      severity: 'critical',
      title: 'Memoria QLC detectada (alto WAF potencial)',
      detail:
        'Las celdas QLC (4 bits/celda) presentan menor resistencia P/E y mayor latencia fuera de la caché pSLC. Se recomienda un Over-Provisioning mínimo del 15%–20%, evitar discard síncrono y alinear estrictamente al Superblock.',
    });
  }

  if (!profile.hasDram.value) {
    warnings.push({
      severity: 'warning',
      title: 'Arquitectura DRAM-less / HMB',
      detail:
        'Sin caché DRAM dedicada, las escrituras aleatorias intensivas generan más tráfico en la tabla FTL (Host Memory Buffer). Mantén OP >= 10% y asegúrate de que el kernel Linux tenga HMB habilitado.',
    });
  }

  if (!profile.supports4Kn.value) {
    warnings.push({
      severity: 'warning',
      title: 'Sin soporte confirmado de formato nativo 4Kn',
      detail:
        'Esta unidad puede no exponer un LBA Format (lbaf) de 4096 B en nvme id-ns. Verifica con "nvme id-ns -H" antes de ejecutar nvme format; incluso en 512e, mantener alineación a A y bloques de 4 KiB en el filesystem protege la NAND.',
    });
  }

  if (profile.eraseBlockMiB.status === 'estimated' || profile.pageSizeKiB.status === 'estimated') {
    warnings.push({
      severity: 'info',
      title: 'Geometría interna NAND parcialmente estimada',
      detail:
        'Los fabricantes rara vez publican el tamaño exacto de Superblock/Erase Block en la hoja comercial. El motor aplica una unidad de alineación Maestra (A) en potencia de 2 conservadora que cubre con seguridad los límites de página y bloque.',
    });
  }

  return warnings;
}

// =============================================================================
// Express Application Setup
// =============================================================================
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(securityHeadersMiddleware);
app.use(express.json({ limit: '512kb' }));
app.use('/api', sameOriginAndCsrfGuard);

// =============================================================================
// Controller 1: Web Grounded SSD Specification Lookup (Interactions API)
// =============================================================================
app.post('/api/ssd-lookup', createRateLimitMiddleware('ssd-lookup', 20, 60_000), async (req, res) => {
  try {
    const modelQuery = stripControlChars(req.body?.modelQuery, 160);
    const rawCap = req.body?.nominalCapacityGB;
    const parsedCap = rawCap !== undefined && rawCap !== null && rawCap !== '' ? Number(rawCap) : NaN;
    const userCapacityGB =
      Number.isFinite(parsedCap) && parsedCap > 0
        ? clampFiniteInt(parsedCap, 64, 100000, 1000)
        : undefined;

    if (!modelQuery || modelQuery.length < 2) {
      sendCompressedJson(
        req,
        res,
        { error: 'Introduce un modelo o SKU de SSD NVMe válido (entre 2 y 160 caracteres).' },
        400
      );
      return;
    }

    const ai = getGeminiClient();

    const systemInstruction = `Eres un ingeniero de almacenamiento NVMe especializado en arquitectura NAND flash y Linux storage stack.
Tu tarea es buscar en la web las especificaciones reales del modelo de SSD NVMe solicitado, priorizando SIEMPRE:
1. https://www.techpowerup.com/ssd-specs/ (base de datos SSD de TechPowerUp)
2. Hojas de datos oficiales (datasheets) del fabricante
3. Reseñas técnicas verificadas (AnandTech, Tom's Hardware, ServeTheHome, StorageReview, TechPowerUp reviews)

REGLA ESTRICTA DE TRANSPARENCIA:
- Marca "status": "verified" ÚNICAMENTE para los campos explícitamente documentados en las fuentes web encontradas.
- Marca "status": "estimated" para los campos deducidos mediante heurística de arquitectura NAND (por ejemplo: tamaño de página NAND habitual de 16 KiB, planos por die 2 o 4, tamaño de Erase Block / Superblock en MiB = 4, 8 o 16 MiB según canales y planos, o sectores exactos IDEMA si no aparecen literalmente).
- Incluye una nota breve en español en "note" explicando el origen o la heurística aplicada cuando ayude a auditar el dato.

Responde EXCLUSIVAMENTE con un único bloque JSON válido (sin texto antes ni después) con exactamente esta estructura:
{
  "modelName": "Nombre completo normalizado del SSD con capacidad",
  "controller": { "value": "Nombre exacto de controladora", "status": "verified|estimated", "note": "breve nota" },
  "nandChannels": { "value": 8, "status": "verified|estimated", "note": "número de canales NAND" },
  "nandType": { "value": "TLC|QLC|MLC|SLC", "status": "verified|estimated", "note": "tipo de celda" },
  "nandVendor": { "value": "Samsung|Kioxia|Micron|SK hynix|YMTC|WD/Kioxia", "status": "verified|estimated", "note": "" },
  "nandLayers": { "value": "ej. 236-layer 3D V-NAND", "status": "verified|estimated", "note": "" },
  "dieDensityGb": { "value": 1024, "status": "verified|estimated", "note": "Gb por die" },
  "supports4Kn": { "value": true, "status": "verified|estimated", "note": "si expone LBAF 4096 B en nvme id-ns" },
  "pageSizeKiB": { "value": 16, "status": "verified|estimated", "note": "tamaño de página NAND típico 16 KiB" },
  "planesPerDie": { "value": 4, "status": "verified|estimated", "note": "planos por die NAND" },
  "eraseBlockMiB": { "value": 8, "status": "verified|estimated", "note": "4, 8 o 16 MiB según geometría" },
  "hasDram": { "value": true, "status": "verified|estimated", "note": "" },
  "dramSizeMB": { "value": "ej. 2048 MB LPDDR4 o HMB (DRAM-less)", "status": "verified|estimated", "note": "" },
  "tbw": { "value": 1200, "status": "verified|estimated", "note": "TBW nominal" },
  "nominalCapacityGB": { "value": 2000, "status": "verified|estimated", "note": "GB decimales o GiB nominales" },
  "defaultTotalSectors512": { "value": "3907029168", "status": "verified|estimated", "note": "sectores LBA de 512 B (IDEMA o real)" },
  "interfaceSpec": { "value": "PCIe 4.0 x4, NVMe 2.0", "status": "verified|estimated", "note": "" },
  "optimalIoSizeBytes": { "value": 131072, "status": "verified|estimated", "note": "optimal_io_size / NOIOB / NOWS en bytes (o página NAND × planos si no consta en ficha)" },
  "npwgSectors": { "value": 32, "status": "verified|estimated", "note": "NPWG en LBAs (sobre 4096 B si soporta 4Kn, o sobre 512 B si 512e)" },
  "npwaSectors": { "value": 32, "status": "verified|estimated", "note": "NPWA en LBAs (sobre 4096 B si soporta 4Kn, o sobre 512 B si 512e)" },
  "wafExpectation": "Resumen técnico en 1-2 frases en español sobre el WAF esperado para esta arquitectura NAND y recomendaciones clave."
}`;

    const userPrompt = `Investiga las especificaciones técnicas reales del SSD NVMe: "${modelQuery}"${
      userCapacityGB ? ` (capacidad indicada por el usuario: ${userCapacityGB} GB)` : ''
    }.
Busca primero en techpowerup.com/ssd-specs, en el datasheet oficial del fabricante y en volcados técnicos de Linux (nvme id-ns / lsblk -t) para confirmar controladora, canales, NAND (tipo, fabricante, capas, densidad de die), DRAM, TBW, soporte LBA 4Kn (4096 B) y parámetros NVMe de E/S óptima (optimal_io_size, NPWG, NPWA, NOIOB/NOWS). Si optimal_io_size/NPWG/NPWA no están publicados literalmente, estímalos de forma conservadora según la geometría multi-plano (página × planos) marcándolos como "estimated". Devuelve únicamente el JSON estructurado.`;

    const interaction = await withExponentialBackoff(() =>
      ai.interactions.create({
        model: 'gemini-helium',
        input: userPrompt,
        system_instruction: systemInstruction,
        tools: [{ type: 'google_search' }],
        store: false,
      })
    );

    const rawText = interaction.output_text;
    if (!rawText) {
      sendCompressedJson(
        req,
        res,
        { error: 'El servicio de búsqueda no devolvió resultados para este modelo.' },
        502
      );
      return;
    }

    let parsed: Record<string, any>;
    try {
      parsed = extractJsonObject(rawText) as Record<string, any>;
    } catch {
      sendCompressedJson(
        req,
        res,
        {
          error:
            'La respuesta de búsqueda no contenía un formato estructurado válido. Inténtalo de nuevo.',
        },
        502
      );
      return;
    }

    const sources = extractCitationSources(interaction);

    const nominalCapacityGB = clampFiniteInt(
      parseNumber(
        parsed.nominalCapacityGB?.value,
        userCapacityGB && userCapacityGB > 0 ? userCapacityGB : 1000
      ),
      64,
      100000,
      userCapacityGB ?? 1000
    );

    const rawSectorsStr = String(parsed.defaultTotalSectors512?.value ?? '').replace(/[^\d]/g, '');
    const validSectors512 =
      rawSectorsStr.length >= 8 ? rawSectorsStr : computeIdemaSectors512(nominalCapacityGB);
    const sectorsStatus: SpecConfidence =
      rawSectorsStr.length >= 8
        ? normalizeStatus(parsed.defaultTotalSectors512?.status)
        : 'estimated';

    const eraseBlockCandidate = parseNumber(parsed.eraseBlockMiB?.value, 8);
    const eraseBlockMiB = eraseBlockCandidate <= 4 ? 4 : eraseBlockCandidate <= 8 ? 8 : 16;

    const resolvedPageSizeKiB = clampFiniteInt(parseNumber(parsed.pageSizeKiB?.value, 16), 4, 64, 16);
    const resolvedPlanesPerDie = Math.min(
      8,
      Math.max(1, Math.round(parseNumber(parsed.planesPerDie?.value, 4)))
    );
    const resolvedSupports4Kn = Boolean(parsed.supports4Kn?.value);
    const fallbackOptIoBytes = resolvedPageSizeKiB * 1024 * resolvedPlanesPerDie;
    const rawOptIo = parseNumber(parsed.optimalIoSizeBytes?.value, fallbackOptIoBytes);
    const resolvedOptIoBytes = clampFiniteInt(
      rawOptIo,
      4096,
      16 * 1024 * 1024,
      fallbackOptIoBytes
    );
    const nativeLbaBytes = resolvedSupports4Kn ? 4096 : 512;
    const fallbackNpwg = Math.max(1, Math.round(resolvedOptIoBytes / nativeLbaBytes));
    const resolvedNpwg = clampFiniteInt(
      parseNumber(parsed.npwgSectors?.value, fallbackNpwg),
      1,
      65536,
      fallbackNpwg
    );
    const resolvedNpwa = clampFiniteInt(
      parseNumber(parsed.npwaSectors?.value, resolvedNpwg),
      1,
      65536,
      resolvedNpwg
    );

    const baseProfile: Omit<SsdHardwareProfile, 'warnings'> = {
      modelName:
        typeof parsed.modelName === 'string' && parsed.modelName.trim()
          ? parsed.modelName.trim()
          : modelQuery,
      controller: {
        value: String(parsed.controller?.value || 'Controladora NVMe PCIe'),
        status: normalizeStatus(parsed.controller?.status),
        note: parsed.controller?.note ? String(parsed.controller.note) : undefined,
      },
      nandChannels: {
        value: Math.min(16, Math.max(2, Math.round(parseNumber(parsed.nandChannels?.value, 8)))),
        status: normalizeStatus(parsed.nandChannels?.status),
        note: parsed.nandChannels?.note ? String(parsed.nandChannels.note) : undefined,
      },
      nandType: {
        value: normalizeNandType(parsed.nandType?.value),
        status: normalizeStatus(parsed.nandType?.status),
        note: parsed.nandType?.note ? String(parsed.nandType.note) : undefined,
      },
      nandVendor: {
        value: String(parsed.nandVendor?.value || 'Fabricante NAND 3D'),
        status: normalizeStatus(parsed.nandVendor?.status),
        note: parsed.nandVendor?.note ? String(parsed.nandVendor.note) : undefined,
      },
      nandLayers: {
        value: String(parsed.nandLayers?.value || '176-layer 3D NAND'),
        status: normalizeStatus(parsed.nandLayers?.status),
        note: parsed.nandLayers?.note ? String(parsed.nandLayers.note) : undefined,
      },
      dieDensityGb: {
        value: parseNumber(parsed.dieDensityGb?.value, 512),
        status: normalizeStatus(parsed.dieDensityGb?.status),
        note: parsed.dieDensityGb?.note ? String(parsed.dieDensityGb.note) : undefined,
      },
      supports4Kn: {
        value: resolvedSupports4Kn,
        status: normalizeStatus(parsed.supports4Kn?.status),
        note: parsed.supports4Kn?.note ? String(parsed.supports4Kn.note) : undefined,
      },
      pageSizeKiB: {
        value: resolvedPageSizeKiB,
        status: normalizeStatus(parsed.pageSizeKiB?.status),
        note: parsed.pageSizeKiB?.note
          ? String(parsed.pageSizeKiB.note)
          : 'Heurística NAND moderna (16 KiB)',
      },
      planesPerDie: {
        value: resolvedPlanesPerDie,
        status: normalizeStatus(parsed.planesPerDie?.status),
        note: parsed.planesPerDie?.note ? String(parsed.planesPerDie.note) : undefined,
      },
      eraseBlockMiB: {
        value: eraseBlockMiB,
        status: normalizeStatus(parsed.eraseBlockMiB?.status),
        note: parsed.eraseBlockMiB?.note
          ? String(parsed.eraseBlockMiB.note)
          : 'Superblock alineado en potencia de 2',
      },
      hasDram: {
        value: Boolean(parsed.hasDram?.value),
        status: normalizeStatus(parsed.hasDram?.status),
        note: parsed.hasDram?.note ? String(parsed.hasDram.note) : undefined,
      },
      dramSizeMB: {
        value: String(
          parsed.dramSizeMB?.value || (parsed.hasDram?.value ? '1024 MB DDR4' : 'HMB (DRAM-less)')
        ),
        status: normalizeStatus(parsed.dramSizeMB?.status),
        note: parsed.dramSizeMB?.note ? String(parsed.dramSizeMB.note) : undefined,
      },
      tbw: {
        value: parseNumber(parsed.tbw?.value, Math.round(nominalCapacityGB * 0.6)),
        status: normalizeStatus(parsed.tbw?.status),
        note: parsed.tbw?.note ? String(parsed.tbw.note) : undefined,
      },
      nominalCapacityGB: {
        value: nominalCapacityGB,
        status: normalizeStatus(parsed.nominalCapacityGB?.status),
        note: parsed.nominalCapacityGB?.note ? String(parsed.nominalCapacityGB.note) : undefined,
      },
      defaultTotalSectors512: {
        value: validSectors512,
        status: sectorsStatus,
        note: parsed.defaultTotalSectors512?.note
          ? String(parsed.defaultTotalSectors512.note)
          : 'Fórmula estándar IDEMA LBA1-03 (512 B)',
      },
      interfaceSpec: {
        value: String(parsed.interfaceSpec?.value || 'PCIe 4.0 x4, NVMe 1.4+'),
        status: normalizeStatus(parsed.interfaceSpec?.status),
        note: parsed.interfaceSpec?.note ? String(parsed.interfaceSpec.note) : undefined,
      },
      optimalIoSizeBytes: {
        value: resolvedOptIoBytes,
        status: parsed.optimalIoSizeBytes?.value
          ? normalizeStatus(parsed.optimalIoSizeBytes?.status)
          : 'estimated',
        note: parsed.optimalIoSizeBytes?.note
          ? String(parsed.optimalIoSizeBytes.note)
          : `Derivado de geometría multi-plano (${resolvedPlanesPerDie} planos × ${resolvedPageSizeKiB} KiB = ${Math.round(fallbackOptIoBytes / 1024)} KiB)`,
      },
      npwgSectors: {
        value: resolvedNpwg,
        status: parsed.npwgSectors?.value
          ? normalizeStatus(parsed.npwgSectors?.status)
          : 'estimated',
        note: parsed.npwgSectors?.note
          ? String(parsed.npwgSectors.note)
          : `Basado en ${resolvedNpwg} LBAs @ ${nativeLbaBytes} B`,
      },
      npwaSectors: {
        value: resolvedNpwa,
        status: parsed.npwaSectors?.value
          ? normalizeStatus(parsed.npwaSectors?.status)
          : 'estimated',
        note: parsed.npwaSectors?.note
          ? String(parsed.npwaSectors.note)
          : `Alineación de escritura (${resolvedNpwa} LBAs @ ${nativeLbaBytes} B)`,
      },
      wafExpectation:
        typeof parsed.wafExpectation === 'string' && parsed.wafExpectation.trim()
          ? parsed.wafExpectation.trim()
          : 'WAF esperado ~1.1x–1.4x en cargas secuenciales/mixtas con alineación a Superblock y 10% de OP estático.',
      sources,
      lookedUpAt: new Date().toISOString(),
    };

    const fullProfile: SsdHardwareProfile = {
      ...baseProfile,
      warnings: buildDerivedWarnings(baseProfile),
    };

    sendCompressedJson(req, res, { profile: fullProfile });
  } catch (err: any) {
    console.error('Error en /api/ssd-lookup:', err);
    const status = err?.status || err?.code;
    if (status === 403 || status === 400 || String(err?.message).includes('API_KEY')) {
      sendCompressedJson(
        req,
        res,
        {
          error:
            'No se pudo autenticar con el servicio de búsqueda. Verifica la clave API en el panel Settings > Secrets.',
        },
        403
      );
      return;
    }
    if (status === 429) {
      sendCompressedJson(
        req,
        res,
        {
          error:
            'Límite de cuota alcanzado temporalmente al consultar especificaciones web. Inténtalo en unos segundos.',
        },
        429
      );
      return;
    }
    sendCompressedJson(
      req,
      res,
      { error: err?.message || 'Error interno al consultar especificaciones del SSD.' },
      500
    );
  }
});

// =============================================================================
// Controller 2: Multi-Turn Linux Storage Architect Chat (Interactions API)
// =============================================================================
app.post('/api/chat', createRateLimitMiddleware('chat', 30, 60_000), async (req, res) => {
  try {
    const messages = Array.isArray(req.body?.messages) ? req.body.messages.slice(-40) : [];
    const contextSummary = stripControlChars(req.body?.contextSummary, 3600);
    const fastMode = Boolean(req.body?.fastMode);

    if (messages.length === 0) {
      sendCompressedJson(
        req,
        res,
        { error: 'Se requiere al menos un mensaje en la conversación.' },
        400
      );
      return;
    }

    const sanitizedTurns: Array<{ role: 'user' | 'model'; text: string }> = (messages as unknown[])
      .slice(-24)
      .filter(
        (m: unknown): m is { role: 'user' | 'model'; text: string } =>
          Boolean(m) &&
          typeof m === 'object' &&
          ((m as { role?: unknown }).role === 'user' || (m as { role?: unknown }).role === 'model') &&
          typeof (m as { text?: unknown }).text === 'string' &&
          (m as { text: string }).text.trim().length > 0
      )
      .map((m: { role: 'user' | 'model'; text: string }) => ({
        role: m.role,
        text: m.text
          .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
          .trim()
          .slice(0, 4000),
      }))
      .filter((m: { role: 'user' | 'model'; text: string }) => m.text.length > 0);

    if (sanitizedTurns.length === 0 || sanitizedTurns[sanitizedTurns.length - 1].role !== 'user') {
      sendCompressedJson(req, res, { error: 'El último mensaje debe ser del usuario.' }, 400);
      return;
    }

    const ai = getGeminiClient();
    const modelName = fastMode ? 'gemini-3.5-flash-lite' : 'gemini-helium';

    const systemInstruction = `Eres un Arquitecto Senior de Almacenamiento Linux y Especialista en Hardware NVMe/NAND dentro de la aplicación "NVMe Alignment & Geometry Optimizer".
Tu rol:
- Resolver dudas técnicas sobre alineación física NAND (páginas, planos, Erase Blocks / Superblocks), formatos LBA 4Kn vs 512e, Over-Provisioning estático, WAF, LUKS2, LVM, mdadm RAID, XFS, Ext4, Btrfs, F2FS, ZFS (ashift), fio e iozone.
- Responde en el idioma en que te escriba el usuario (por defecto español), de forma directa, rigurosa, concisa y práctica, incluyendo comandos Linux exactos cuando aporten valor.
- Nunca inventes datos no verificados como hechos confirmados; indica siempre cómo comprobarlo con nvme-cli, lsblk o sysfs.

Contexto actual de la configuración abierta en la herramienta del usuario:
${contextSummary || 'Sin perfil cargado.'}`;

    const interactionInput = sanitizedTurns.map((turn) =>
      turn.role === 'user'
        ? {
            type: 'user_input' as const,
            content: [{ type: 'text' as const, text: turn.text }],
          }
        : {
            type: 'model_output' as const,
            content: [{ type: 'text' as const, text: turn.text }],
          }
    );

    const interaction = await withExponentialBackoff(() =>
      ai.interactions.create({
        model: modelName,
        input: interactionInput,
        system_instruction: systemInstruction,
        store: false,
      })
    );

    const reply = interaction.output_text?.trim();
    if (!reply) {
      sendCompressedJson(req, res, { error: 'El asistente no devolvió contenido.' }, 502);
      return;
    }

    sendCompressedJson(req, res, { reply, model: modelName });
  } catch (err: any) {
    console.error('Error en /api/chat:', err);
    const status = err?.status || err?.code;
    if (status === 403 || status === 400 || String(err?.message).includes('API_KEY')) {
      sendCompressedJson(
        req,
        res,
        { error: 'Clave API no válida o sin permisos. Revísala en Settings > Secrets.' },
        403
      );
      return;
    }
    if (status === 429) {
      sendCompressedJson(
        req,
        res,
        { error: 'Cuota temporal alcanzada. Inténtalo de nuevo en unos segundos.' },
        429
      );
      return;
    }
    sendCompressedJson(
      req,
      res,
      { error: err?.message || 'Error al procesar la respuesta del chatbot.' },
      500
    );
  }
});

// =============================================================================
// Server Bootstrap (Vite Dev Middleware + Production Static Cache)
// =============================================================================
async function startServer() {
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(express.static(distPath, { maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`NVMe Alignment & Geometry Optimizer listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
