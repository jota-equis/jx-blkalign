import 'dotenv/config';
import http from 'http';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, type WebSocket } from 'ws';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import type {
  GroundingSource,
  NandCellType,
  SpecConfidence,
  SsdHardwareProfile,
  TechnicalWarning,
} from './src/types/nvme.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '1mb' }));

const PORT = 3000;

// Shared standard Gemini client (server-side only)
function getGeminiClient(): GoogleGenAI {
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

// Dedicated module-scope v1beta Live API client (required for BidiGenerateContent in @google/genai 3.x)
const liveAi = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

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
    throw new Error('La respuesta de búsqueda no contenía un objeto JSON estructurado válido.');
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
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

// -----------------------------------------------------------------------------
// 1. Endpoint: Web Grounded SSD Specification Lookup
// -----------------------------------------------------------------------------
app.post('/api/ssd-lookup', async (req, res) => {
  try {
    const modelQuery = typeof req.body?.modelQuery === 'string' ? req.body.modelQuery.trim() : '';
    const userCapacityGB = req.body?.nominalCapacityGB ? Number(req.body.nominalCapacityGB) : undefined;

    if (!modelQuery || modelQuery.length < 2 || modelQuery.length > 160) {
      return res.status(400).json({
        error: 'Introduce un modelo o SKU de SSD NVMe válido (entre 2 y 160 caracteres).',
      });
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

    const parsed = extractJsonObject(rawText) as Record<string, any>;

    const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
    const seenUris = new Set<string>();
    const sources: GroundingSource[] = [];
    for (const chunk of rawChunks) {
      const uri = chunk?.web?.uri;
      const title = chunk?.web?.title;
      if (uri && !seenUris.has(uri)) {
        seenUris.add(uri);
        sources.push({
          title: title || uri,
          uri,
        });
      }
    }

    const nominalCapacityGB = parseNumber(
      parsed.nominalCapacityGB?.value,
      userCapacityGB && userCapacityGB > 0 ? userCapacityGB : 1000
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
      return res.status(403).json({
        error:
          'No se pudo autenticar con el servicio de búsqueda Gemini. Verifica la clave API en el panel Settings > Secrets.',
      });
    }
    if (status === 429) {
      return res.status(429).json({
        error:
          'Límite de cuota alcanzado temporalmente al consultar especificaciones web. Inténtalo en unos segundos.',
      });
    }
    return res.status(500).json({
      error: err?.message || 'Error interno al consultar especificaciones del SSD.',
    });
  }
});

// -----------------------------------------------------------------------------
// 2. Endpoint: Multi-Turn Gemini Linux Storage Architect Chatbot
// -----------------------------------------------------------------------------
app.post('/api/chat', async (req, res) => {
  try {
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const contextSummary =
      typeof req.body?.contextSummary === 'string' ? req.body.contextSummary.slice(0, 3000) : '';
    const fastMode = Boolean(req.body?.fastMode);

    if (messages.length === 0) {
      return res.status(400).json({ error: 'Se requiere al menos un mensaje en la conversación.' });
    }

    const sanitizedHistory = messages
      .slice(-24)
      .filter(
        (m: any) =>
          m &&
          (m.role === 'user' || m.role === 'model') &&
          typeof m.text === 'string' &&
          m.text.trim().length > 0
      )
      .map((m: any) => ({
        role: m.role as 'user' | 'model',
        parts: [{ text: m.text.trim().slice(0, 4000) }],
      }));

    if (sanitizedHistory.length === 0 || sanitizedHistory[sanitizedHistory.length - 1].role !== 'user') {
      return res.status(400).json({ error: 'El último mensaje debe ser del usuario.' });
    }

    const ai = getGeminiClient();
    const modelName = fastMode ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';

    const systemInstruction = `Eres un Arquitecto Senior de Almacenamiento Linux y Especialista en Hardware NVMe/NAND dentro de la aplicación "NVMe Alignment & Geometry Optimizer".
Tu rol:
- Resolver dudas técnicas sobre alineación física NAND (páginas, planos, Erase Blocks / Superblocks), formatos LBA 4Kn vs 512e, Over-Provisioning estático, WAF, LUKS2, LVM, mdadm RAID, XFS, Ext4, Btrfs, F2FS, ZFS (ashift), fio e iozone.
- Responde en el idioma en que te escriba el usuario (por defecto español), de forma directa, rigurosa, concisa y práctica, incluyendo comandos Linux exactos cuando aporten valor.
- Nunca inventes datos no verificados como hechos confirmados; indica siempre cómo comprobarlo con nvme-cli, lsblk o sysfs.

Contexto actual de la configuración abierta en la herramienta del usuario:
${contextSummary || 'Sin perfil cargado.'}`;

    const response = await ai.models.generateContent({
      model: modelName,
      contents: sanitizedHistory,
      config: {
        systemInstruction,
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
      return res.status(403).json({
        error: 'Clave API de Gemini no válida o sin permisos. Revísala en Settings > Secrets.',
      });
    }
    if (status === 429) {
      return res.status(429).json({
        error: 'Cuota temporal alcanzada. Inténtalo de nuevo en unos segundos.',
      });
    }
    return res.status(500).json({
      error: err?.message || 'Error al procesar la respuesta del chatbot.',
    });
  }
});

// -----------------------------------------------------------------------------
// 3. Real-Time Speech-to-Speech Translation WebSocket Bridge (gemini-4-live-translate)
// -----------------------------------------------------------------------------
const ALLOWED_LANGS = new Set(['es', 'en', 'de', 'fr', 'pt', 'it', 'ja', 'ko', 'zh']);
const ALLOWED_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

function setupLiveTranslationWs(server: http.Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname === '/ws/live-translate') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request, url);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs: WebSocket, _req: http.IncomingMessage, url: URL) => {
    const rawLang = url.searchParams.get('targetLang') || 'en';
    const targetLanguageCode = ALLOWED_LANGS.has(rawLang) ? rawLang : 'en';
    const rawVoice = url.searchParams.get('voiceName') || '';
    const voiceName = ALLOWED_VOICES.has(rawVoice) ? rawVoice : '';

    if (!liveAi) {
      clientWs.send(
        JSON.stringify({
          error: 'GEMINI_API_KEY no está configurada en el servidor para Live Translation.',
        })
      );
      clientWs.close();
      return;
    }

    let closed = false;
    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    try {
      const liveConfig: Record<string, any> = {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        translationConfig: {
          targetLanguageCode,
          echoTargetLanguage: false,
        },
      };

      if (voiceName) {
        liveConfig.speechConfig = {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        };
      }

      session = await liveAi.live.connect({
        model: 'gemini-4-live-translate',
        config: liveConfig,
        callbacks: {
          onopen: () => {
            if (!closed && clientWs.readyState === 1) {
              clientWs.send(JSON.stringify({ status: 'connected', targetLanguageCode }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (closed || clientWs.readyState !== 1) return;
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ inputTranscript: content.inputTranscription.text })
              );
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ outputTranscript: content.outputTranscription.text })
              );
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
          },
          onerror: (err: any) => {
            if (!closed && clientWs.readyState === 1) {
              clientWs.send(
                JSON.stringify({
                  error: err?.message || 'Error en la sesión de Gemini Live Translate.',
                })
              );
            }
          },
          onclose: () => {
            if (!closed && clientWs.readyState === 1) {
              clientWs.send(JSON.stringify({ status: 'closed' }));
              clientWs.close();
            }
          },
        },
      });
    } catch (err: any) {
      console.error('Error conectando a gemini-4-live-translate:', err);
      if (clientWs.readyState === 1) {
        clientWs.send(
          JSON.stringify({
            error:
              err?.message ||
              'No se pudo iniciar la sesión de traducción en tiempo real con Gemini Live API.',
          })
        );
        clientWs.close();
      }
      return;
    }

    clientWs.on('message', (rawData) => {
      if (closed || !session) return;
      try {
        const payload = JSON.parse(rawData.toString());
        if (typeof payload.audio === 'string' && payload.audio.length > 0) {
          session.sendRealtimeInput({
            audio: {
              data: payload.audio,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        }
      } catch {
        // ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      closed = true;
      try {
        session?.close();
      } catch {
        // ignore close errors
      }
    });
  });
}

async function startServer() {
  const server = http.createServer(app);
  setupLiveTranslationWs(server);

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

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`NVMe Alignment & Geometry Optimizer listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
