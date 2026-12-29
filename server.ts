import 'dotenv/config';
import express from 'express';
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
import {
  createFirebaseAuthMiddleware,
  createFirebaseTokenVerifier,
  resolveFirebaseProjectId,
  type AuthenticatedRequest,
  type VerifiedFirebaseUser,
} from './server/auth.ts';
import {
  createRateLimitMiddleware,
  getClientIp,
  parsePositiveIntEnv,
} from './server/rateLimit.ts';
import {
  ARCHITECT_SYSTEM_INSTRUCTION,
  buildChatContents,
  sanitizeChatHistory,
} from './server/chatPrompt.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function resolvePort(rawPort = process.env.PORT): number {
  if (!rawPort) return 3000;
  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return 3000;
  }
  return parsed;
}

export function resolveHost(rawHost = process.env.HOST): string {
  const trimmed = rawHost?.trim();
  return trimmed ? trimmed : '127.0.0.1';
}

export interface CreateAppOptions {
  verifyIdToken?: (token: string) => Promise<VerifiedFirebaseUser>;
  getGeminiClient?: () => Pick<GoogleGenAI, 'models'>;
  rateLimits?: {
    ssdLookupWindowMs?: number;
    ssdLookupIpMax?: number;
    ssdLookupUserMax?: number;
    chatWindowMs?: number;
    chatIpMax?: number;
    chatUserMax?: number;
  };
}

// Shared standard Gemini client (server-side only)
function getDefaultGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY no está configurada en el entorno del servidor.');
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

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');

  const trustProxy = process.env.TRUST_PROXY?.trim();
  if (trustProxy === 'true') {
    app.set('trust proxy', 1);
  } else if (trustProxy && /^\d+$/.test(trustProxy)) {
    app.set('trust proxy', Number(trustProxy));
  }

  app.use(express.json({ limit: '1mb' }));

  const verifyIdToken =
    options.verifyIdToken ??
    createFirebaseTokenVerifier({
      projectId: resolveFirebaseProjectId(),
    });
  const requireFirebaseAuth = createFirebaseAuthMiddleware(verifyIdToken);
  const resolveGeminiClient = options.getGeminiClient ?? getDefaultGeminiClient;

  const ssdLookupWindowMs =
    options.rateLimits?.ssdLookupWindowMs ??
    parsePositiveIntEnv('RATE_LIMIT_SSD_LOOKUP_WINDOW_MS', 60_000);
  const ssdLookupIpMax =
    options.rateLimits?.ssdLookupIpMax ??
    parsePositiveIntEnv('RATE_LIMIT_SSD_LOOKUP_IP_MAX', 10);
  const ssdLookupUserMax =
    options.rateLimits?.ssdLookupUserMax ??
    parsePositiveIntEnv('RATE_LIMIT_SSD_LOOKUP_USER_MAX', 5);

  const chatWindowMs =
    options.rateLimits?.chatWindowMs ??
    parsePositiveIntEnv('RATE_LIMIT_CHAT_WINDOW_MS', 60_000);
  const chatIpMax =
    options.rateLimits?.chatIpMax ??
    parsePositiveIntEnv('RATE_LIMIT_CHAT_IP_MAX', 30);
  const chatUserMax =
    options.rateLimits?.chatUserMax ??
    parsePositiveIntEnv('RATE_LIMIT_CHAT_USER_MAX', 15);

  const ssdLookupIpLimiter = createRateLimitMiddleware({
    windowMs: ssdLookupWindowMs,
    max: ssdLookupIpMax,
    keyPrefix: 'ssd-lookup:ip',
    keyGenerator: (req) => getClientIp(req),
    message:
      'Demasiadas búsquedas de especificaciones SSD desde esta dirección IP. Espera unos segundos.',
  });
  const ssdLookupUserLimiter = createRateLimitMiddleware({
    windowMs: ssdLookupWindowMs,
    max: ssdLookupUserMax,
    keyPrefix: 'ssd-lookup:uid',
    keyGenerator: (req) => (req as AuthenticatedRequest).auth?.uid ?? getClientIp(req),
    message:
      'Has alcanzado el límite temporal de búsquedas web de SSD para tu cuenta. Inténtalo en unos segundos.',
  });

  const chatIpLimiter = createRateLimitMiddleware({
    windowMs: chatWindowMs,
    max: chatIpMax,
    keyPrefix: 'chat:ip',
    keyGenerator: (req) => getClientIp(req),
    message: 'Demasiadas consultas al asistente desde esta dirección IP. Espera unos segundos.',
  });
  const chatUserLimiter = createRateLimitMiddleware({
    windowMs: chatWindowMs,
    max: chatUserMax,
    keyPrefix: 'chat:uid',
    keyGenerator: (req) => (req as AuthenticatedRequest).auth?.uid ?? getClientIp(req),
    message:
      'Has alcanzado el límite temporal de mensajes en el asistente para tu cuenta. Inténtalo en unos segundos.',
  });

  // -----------------------------------------------------------------------------
  // 1. Endpoint: Web Grounded SSD Specification Lookup
  // -----------------------------------------------------------------------------
  app.post(
    '/api/ssd-lookup',
    requireFirebaseAuth,
    ssdLookupIpLimiter,
    ssdLookupUserLimiter,
    async (req, res) => {
      try {
        const modelQuery = stripControlChars(req.body?.modelQuery, 160);
        const rawCap = req.body?.nominalCapacityGB;
        const parsedCap = rawCap !== undefined && rawCap !== null && rawCap !== '' ? Number(rawCap) : NaN;
        const userCapacityGB = Number.isFinite(parsedCap) && parsedCap > 0
          ? clampFiniteInt(parsedCap, 64, 100000, 1000)
          : undefined;

        if (!modelQuery || modelQuery.length < 2) {
          return res.status(400).json({
            error: 'Introduce un modelo o SKU de SSD NVMe válido (entre 2 y 160 caracteres).',
          });
        }

        const ai = resolveGeminiClient();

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
  "wafExpectation": "Resumen técnico en 1-2 frases en español sobre el WAF esperado para esta arquitectura NAND y recomendaciones clave."
}`;

    const userPrompt = `Investiga las especificaciones técnicas reales del SSD NVMe: "${modelQuery}"${
      userCapacityGB ? ` (capacidad indicada por el usuario: ${userCapacityGB} GB)` : ''
    }.
Busca primero en techpowerup.com/ssd-specs y en el datasheet oficial del fabricante para confirmar controladora, canales, NAND (tipo, fabricante, capas, densidad de die), DRAM, TBW y soporte LBA 4Kn (4096 B). Devuelve únicamente el JSON estructurado.`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: userPrompt,
      config: {
        systemInstruction,
        tools: [{ googleSearch: {} }],
      },
    });

    const rawText = response.text;
    if (!rawText) {
      return res.status(502).json({
        error: 'El servicio de búsqueda no devolvió resultados para este modelo.',
      });
    }

    let parsed: Record<string, any>;
    try {
      parsed = extractJsonObject(rawText) as Record<string, any>;
    } catch {
      return res.status(502).json({
        error: 'La respuesta de búsqueda no contenía un formato estructurado válido. Inténtalo de nuevo.',
      });
    }

    const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
    const seenUris = new Set<string>();
    const sources: GroundingSource[] = [];
    for (const chunk of rawChunks) {
      const safeUri = sanitizeHttpUrl(chunk?.web?.uri, 512);
      const safeTitle = stripControlChars(chunk?.web?.title, 180);
      if (safeUri && !seenUris.has(safeUri)) {
        seenUris.add(safeUri);
        sources.push({
          title: safeTitle || safeUri,
          uri: safeUri,
        });
      }
      if (sources.length >= 12) break;
    }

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
      rawSectorsStr.length >= 8 ? normalizeStatus(parsed.defaultTotalSectors512?.status) : 'estimated';

    const eraseBlockCandidate = parseNumber(parsed.eraseBlockMiB?.value, 8);
    const eraseBlockMiB = eraseBlockCandidate <= 4 ? 4 : eraseBlockCandidate <= 8 ? 8 : 16;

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
        value: Boolean(parsed.supports4Kn?.value),
        status: normalizeStatus(parsed.supports4Kn?.status),
        note: parsed.supports4Kn?.note ? String(parsed.supports4Kn.note) : undefined,
      },
      pageSizeKiB: {
        value: parseNumber(parsed.pageSizeKiB?.value, 16),
        status: normalizeStatus(parsed.pageSizeKiB?.status),
        note: parsed.pageSizeKiB?.note
          ? String(parsed.pageSizeKiB.note)
          : 'Heurística NAND moderna (16 KiB)',
      },
      planesPerDie: {
        value: Math.min(8, Math.max(1, Math.round(parseNumber(parsed.planesPerDie?.value, 4)))),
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

    return res.json({ profile: fullProfile });
  } catch (err: any) {
    console.error('Error en /api/ssd-lookup:', err);
    const status = err?.status || err?.code;
    if (status === 403 || status === 400 || String(err?.message).includes('API_KEY')) {
      return res.status(503).json({
        error:
          'El servicio de búsqueda de especificaciones no está disponible temporalmente. Inténtalo más tarde.',
      });
    }
    if (status === 429) {
      return res.status(429).json({
        error:
          'Límite de cuota alcanzado temporalmente al consultar especificaciones web. Inténtalo en unos segundos.',
      });
    }
    return res.status(500).json({
      error: 'Error interno al consultar especificaciones del SSD.',
    });
  }
  });

  // -----------------------------------------------------------------------------
  // 2. Endpoint: Multi-Turn Gemini Linux Storage Architect Chatbot
  // -----------------------------------------------------------------------------
  app.post(
    '/api/chat',
    requireFirebaseAuth,
    chatIpLimiter,
    chatUserLimiter,
    async (req, res) => {
      try {
        const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
        const fastMode = Boolean(req.body?.fastMode);

        if (rawMessages.length === 0) {
          return res.status(400).json({ error: 'Se requiere al menos un mensaje en la conversación.' });
        }

        const sanitizedHistory = sanitizeChatHistory(rawMessages);
        if (sanitizedHistory.length === 0 || sanitizedHistory[sanitizedHistory.length - 1].role !== 'user') {
          return res.status(400).json({ error: 'El último mensaje debe ser del usuario.' });
        }

        const contents = buildChatContents(sanitizedHistory, req.body?.contextSummary);

        const ai = resolveGeminiClient();
        const modelName = fastMode ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';

        const response = await ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            systemInstruction: ARCHITECT_SYSTEM_INSTRUCTION,
          },
        });

        const reply = response.text?.trim();
        if (!reply) {
          return res.status(502).json({ error: 'El asistente no devolvió contenido.' });
        }

        return res.json({ reply, model: modelName });
      } catch (err: any) {
        console.error('Error en /api/chat:', err);
        const status = err?.status || err?.code;
        if (status === 403 || status === 400 || String(err?.message).includes('API_KEY')) {
          return res.status(503).json({
            error: 'El asistente de IA no está disponible temporalmente. Inténtalo más tarde.',
          });
        }
        if (status === 429) {
          return res.status(429).json({
            error: 'Cuota temporal alcanzada. Inténtalo de nuevo en unos segundos.',
          });
        }
        return res.status(500).json({
          error: 'Error interno al procesar la respuesta del chatbot.',
        });
      }
    }
  );

  return app;
}

export async function startServer() {
  const app = createApp();
  const port = resolvePort();
  const host = resolveHost();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app.listen(port, host, () => {
    console.log(`NVMe Alignment & Geometry Optimizer listening on http://${host}:${port}`);
  });
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  void startServer();
}
