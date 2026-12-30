import type {
  FilesystemType,
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import {
  BENCHMARK_PRESETS,
  simulateBenchmark,
  type BenchmarkSimulationResult,
} from './benchmarkEngine';
import { throwGoogleWorkspaceApiError } from './workspaceHttp';
import {
  formatStackSummary,
  sanitizeHttpUrl,
  sanitizeLinuxDevicePath,
  stripControlChars,
} from './sanitize';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export interface DriveSpreadsheetFile {
  id: string;
  name: string;
  modifiedTime: string;
  webViewLink: string;
}

export interface SpreadsheetTabInfo {
  sheetId: number;
  title: string;
  index: number;
  rowCount: number;
  columnCount: number;
}

export interface SpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  spreadsheetUrl: string;
  sheets: SpreadsheetTabInfo[];
}

export interface SpreadsheetWriteResult {
  spreadsheetId: string;
  title: string;
  spreadsheetUrl: string;
  updatedTabs: string[];
  rowsWritten: number;
}

export interface ImportedSsdInventoryRow {
  rowNumber: number;
  modelQuery: string;
  devicePath?: string;
  nominalCapacityGB?: string;
  exactTotalSectors?: string;
  lbaSize?: 4096 | 512;
  opPercent?: number;
  filesystem?: FilesystemType;
  stackSummary?: string;
  optimalIoSizeBytes?: string;
  npwgSectors?: string;
  npwaSectors?: string;
  rawSummary: Record<string, string>;
}

export interface ParsedSheetInventoryResult {
  headers: string[];
  matchedColumns: string[];
  rows: ImportedSsdInventoryRow[];
}

async function handleGoogleApiError(res: Response, context: string): Promise<never> {
  return throwGoogleWorkspaceApiError(res, 'Google Sheets/Drive', context);
}

export function formatSheetRange(sheetTitle: string, a1Range: string): string {
  const escaped = sheetTitle.replace(/'/g, "''");
  return `'${escaped}'!${a1Range}`;
}

function cleanTextCell(value: unknown, maxLen = 200): string {
  return stripControlChars(String(value ?? ''), maxLen);
}

export async function listUserSpreadsheets(
  accessToken: string,
  searchQuery?: string
): Promise<DriveSpreadsheetFile[]> {
  let q = "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false";
  const trimmed = searchQuery?.trim();
  if (trimmed) {
    const escapedQuery = trimmed.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    q += ` and name contains '${escapedQuery}'`;
  }

  // With least-privilege scope `drive.file`, Drive API automatically returns ONLY
  // spreadsheets created by or explicitly authorized for this application.
  const params = new URLSearchParams({
    q,
    orderBy: 'modifiedTime desc',
    pageSize: '40',
    fields: 'files(id,name,modifiedTime,webViewLink)',
  });

  const res = await fetch(`${DRIVE_FILES_API}?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    await handleGoogleApiError(res, 'Error al listar hojas de Google Sheets');
  }

  const data = await res.json();
  const files = Array.isArray(data?.files) ? data.files : [];

  return files.map((file: any) => {
    const id = String(file.id ?? '');
    const fallbackUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit`;
    return {
      id,
      name: cleanTextCell(file.name || 'Sin título'),
      modifiedTime: typeof file.modifiedTime === 'string' ? file.modifiedTime : '',
      webViewLink: sanitizeHttpUrl(file.webViewLink) ?? fallbackUrl,
    };
  });
}

export async function getSpreadsheetMetadata(
  accessToken: string,
  spreadsheetId: string
): Promise<SpreadsheetMetadata> {
  const safeId = encodeURIComponent(spreadsheetId);
  const fields = encodeURIComponent(
    'spreadsheetId,properties.title,spreadsheetUrl,sheets.properties(sheetId,title,index,gridProperties)'
  );
  const res = await fetch(`${SHEETS_API_BASE}/${safeId}?fields=${fields}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    await handleGoogleApiError(res, 'Error al leer metadatos de Google Sheets');
  }

  const data = await res.json();
  const id = String(data?.spreadsheetId ?? spreadsheetId);
  const fallbackUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit`;
  const rawSheets = Array.isArray(data?.sheets) ? data.sheets : [];

  const sheets: SpreadsheetTabInfo[] = rawSheets
    .map((s: any, idx: number) => ({
      sheetId: Number(s?.properties?.sheetId ?? idx),
      title: String(s?.properties?.title ?? `Hoja ${idx + 1}`),
      index: Number(s?.properties?.index ?? idx),
      rowCount: Number(s?.properties?.gridProperties?.rowCount ?? 1000),
      columnCount: Number(s?.properties?.gridProperties?.columnCount ?? 26),
    }))
    .sort((a: SpreadsheetTabInfo, b: SpreadsheetTabInfo) => a.index - b.index);

  return {
    spreadsheetId: id,
    title: cleanTextCell(data?.properties?.title || 'Sin título'),
    spreadsheetUrl: sanitizeHttpUrl(data?.spreadsheetUrl) ?? fallbackUrl,
    sheets,
  };
}

export async function readSheetValues(
  accessToken: string,
  spreadsheetId: string,
  sheetTitle: string,
  a1Range = 'A1:Z200'
): Promise<string[][]> {
  const safeId = encodeURIComponent(spreadsheetId);
  const encodedRange = encodeURIComponent(formatSheetRange(sheetTitle, a1Range));
  const res = await fetch(
    `${SHEETS_API_BASE}/${safeId}/values/${encodedRange}?valueRenderOption=FORMATTED_VALUE`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!res.ok) {
    await handleGoogleApiError(res, `Error al leer datos de la pestaña "${sheetTitle}"`);
  }

  const data = await res.json();
  const values = Array.isArray(data?.values) ? data.values : [];
  return values.map((row: unknown) =>
    Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : []
  );
}

export interface NvmeSpreadsheetPayload {
  summaryHeaders: string[];
  summaryRow: (string | number)[];
  partitionHeaders: string[];
  partitionRows: (string | number)[][];
  benchmarkHeaders: string[];
  benchmarkRows: (string | number)[][];
}

export function buildNvmeSpreadsheetPayload(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult,
  precomputedBenchmarks?: BenchmarkSimulationResult[]
): NvmeSpreadsheetPayload {
  const exportedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const stackSummary = formatStackSummary({
    raid: config.stack.raidMdadm,
    raidLevel: config.raidLevel,
    luks2: config.stack.luks2,
    lvm: config.stack.lvm,
  });

  const nandStatusLabel =
    calc.nandValidation.overallStatus === 'ok'
      ? 'OK'
      : calc.nandValidation.overallStatus === 'warning'
        ? `Aviso (${calc.nandValidation.warningCount})`
        : `Crítico (${calc.nandValidation.criticalCount})`;

  const summaryHeaders = [
    'Fecha UTC',
    'Modelo SSD',
    'Dispositivo',
    'Controladora',
    'Canales NAND',
    'Tipo NAND',
    'DRAM',
    'TBW',
    'Capacidad Nominal (GB)',
    'Sectores Exactos',
    'LBA (B)',
    'Alineación Maestra A (MiB)',
    'OP (%)',
    'Stack',
    'Filesystem',
    'optimal_io_size (B)',
    'NPWG (sect)',
    'NPWA (sect)',
    'Estado NAND',
    'Particiones',
  ];

  const summaryRow: (string | number)[] = [
    exportedAt,
    cleanTextCell(profile.modelName || config.modelQuery),
    sanitizeLinuxDevicePath(config.devicePath),
    cleanTextCell(profile.controller.value),
    Number(profile.nandChannels.value) || 0,
    cleanTextCell(profile.nandType.value),
    profile.hasDram.value ? cleanTextCell(profile.dramSizeMB.value || 'Sí') : 'DRAM-less',
    Number(profile.tbw.value) || 0,
    Number(config.nominalCapacityGB || profile.nominalCapacityGB.value) || 0,
    cleanTextCell(calc.totalSectors),
    config.lbaSize,
    calc.layers.masterAlignmentMiB,
    config.opPercent,
    stackSummary,
    config.filesystem.toUpperCase(),
    cleanTextCell(config.optimalIoSizeBytes || String(calc.layers.effectiveOptimalIoBytes)),
    cleanTextCell(config.npwgSectors || ''),
    cleanTextCell(config.npwaSectors || ''),
    nandStatusLabel,
    calc.partitions.length,
  ];

  const partitionHeaders = [
    '#',
    'Etiqueta',
    'Punto de Montaje',
    'Tipo GPT',
    'Sector Inicio',
    'Sector Fin',
    'Total Sectores',
    'Offset (MiB)',
    'Tamaño (MiB)',
    'Tamaño (GiB)',
    'Alineado a A',
    'Estado NAND',
  ];

  const partitionRows = calc.partitions.map((p) => [
    p.index,
    cleanTextCell(p.name),
    cleanTextCell(p.mountPoint),
    cleanTextCell(p.typeCode),
    cleanTextCell(p.startSector),
    cleanTextCell(p.endSector),
    cleanTextCell(p.sectorCount),
    Number(p.offsetMiB.toFixed(2)),
    Number(p.sizeMiB.toFixed(2)),
    Number(p.sizeGiB.toFixed(2)),
    p.alignedToA ? 'Sí' : 'No',
    p.nandAudit.status === 'ok'
      ? 'OK'
      : p.nandAudit.status === 'warning'
        ? 'Aviso'
        : 'Crítico',
  ]);

  const benchmarkHeaders = [
    'Herramienta',
    'Perfil de Carga',
    'Bloque (KiB)',
    'Queue Depth',
    'IOPS 4Kn',
    'IOPS 512e',
    'Delta IOPS (%)',
    'MB/s 4Kn',
    'MB/s 512e',
    'Latencia p99 4Kn (us)',
    'Latencia p99 512e (us)',
    'WAF 4Kn',
    'WAF 512e',
  ];

  const benchmarkSims =
    precomputedBenchmarks && precomputedBenchmarks.length > 0
      ? precomputedBenchmarks
      : BENCHMARK_PRESETS.map((preset) => simulateBenchmark(preset, config, profile, calc, true));

  const benchmarkRows = benchmarkSims.map((sim) => [
    sim.preset.tool.toUpperCase(),
    cleanTextCell(sim.preset.name),
    sim.preset.blockSizeKiB,
    sim.preset.queueDepth,
    sim.iops4Kn,
    sim.iops512e,
    sim.iopsDeltaPct,
    sim.throughput4KnMBs,
    sim.throughput512eMBs,
    sim.p99Latency4KnUs,
    sim.p99Latency512eUs,
    sim.waf4Kn,
    sim.waf512e,
  ]);

  return {
    summaryHeaders,
    summaryRow,
    partitionHeaders,
    partitionRows,
    benchmarkHeaders,
    benchmarkRows,
  };
}

export async function createNvmeSpreadsheet(
  accessToken: string,
  title: string,
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult,
  precomputedBenchmarks?: BenchmarkSimulationResult[]
): Promise<SpreadsheetWriteResult> {
  const cleanTitle = cleanTextCell(title) || `Inventario NVMe — ${profile.modelName}`;
  const tabSummary = 'Resumen SSD';
  const tabPartitions = 'Particiones';
  const tabBenchmarks = 'Benchmarks';

  const createRes = await fetch(SHEETS_API_BASE, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title: cleanTitle },
      sheets: [
        { properties: { title: tabSummary, gridProperties: { frozenRowCount: 1 } } },
        { properties: { title: tabPartitions, gridProperties: { frozenRowCount: 1 } } },
        { properties: { title: tabBenchmarks, gridProperties: { frozenRowCount: 1 } } },
      ],
    }),
  });

  if (!createRes.ok) {
    await handleGoogleApiError(createRes, 'Error al crear el libro en Google Sheets');
  }

  const created = await createRes.json();
  const spreadsheetId = String(created?.spreadsheetId ?? '');
  const fallbackUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
  const spreadsheetUrl = sanitizeHttpUrl(created?.spreadsheetUrl) ?? fallbackUrl;

  const payload = buildNvmeSpreadsheetPayload(config, profile, calc, precomputedBenchmarks);

  const batchValuesRes = await fetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: [
          {
            range: formatSheetRange(tabSummary, 'A1'),
            values: [payload.summaryHeaders, payload.summaryRow],
          },
          {
            range: formatSheetRange(tabPartitions, 'A1'),
            values: [payload.partitionHeaders, ...payload.partitionRows],
          },
          {
            range: formatSheetRange(tabBenchmarks, 'A1'),
            values: [payload.benchmarkHeaders, ...payload.benchmarkRows],
          },
        ],
      }),
    }
  );

  if (!batchValuesRes.ok) {
    await handleGoogleApiError(batchValuesRes, 'Error al escribir datos en Google Sheets');
  }

  // Best-effort header formatting (bold row 1 + auto-resize)
  const createdSheets = Array.isArray(created?.sheets) ? created.sheets : [];
  if (createdSheets.length > 0) {
    const requests = createdSheets.flatMap((s: any) => {
      const sheetId = Number(s?.properties?.sheetId);
      if (!Number.isFinite(sheetId)) return [];
      return [
        {
          repeatCell: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: {
              userEnteredFormat: {
                textFormat: { bold: true },
                backgroundColor: { red: 0.94, green: 0.96, blue: 0.99 },
              },
            },
            fields: 'userEnteredFormat(textFormat,backgroundColor)',
          },
        },
      ];
    });

    if (requests.length > 0) {
      await fetch(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requests }),
      }).catch(() => {
        // Non-blocking cosmetic formatting
      });
    }
  }

  return {
    spreadsheetId,
    title: cleanTitle,
    spreadsheetUrl,
    updatedTabs: [tabSummary, tabPartitions, tabBenchmarks],
    rowsWritten: 1 + payload.partitionRows.length + payload.benchmarkRows.length,
  };
}

export async function appendNvmeSummaryToSheet(
  accessToken: string,
  spreadsheetId: string,
  spreadsheetTitle: string,
  spreadsheetUrl: string,
  sheetTitle: string,
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
): Promise<SpreadsheetWriteResult> {
  const payload = buildNvmeSpreadsheetPayload(config, profile, calc);

  // Inspect first row to determine whether headers already exist
  const existingHeaderRow = await readSheetValues(accessToken, spreadsheetId, sheetTitle, 'A1:T1');
  const hasHeader =
    existingHeaderRow.length > 0 &&
    existingHeaderRow[0].some((cell) => cell.trim().length > 0);

  const valuesToAppend = hasHeader
    ? [payload.summaryRow]
    : [payload.summaryHeaders, payload.summaryRow];

  const safeId = encodeURIComponent(spreadsheetId);
  const encodedRange = encodeURIComponent(formatSheetRange(sheetTitle, 'A1'));
  const appendRes = await fetch(
    `${SHEETS_API_BASE}/${safeId}/values/${encodedRange}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: valuesToAppend,
      }),
    }
  );

  if (!appendRes.ok) {
    await handleGoogleApiError(appendRes, `Error al añadir fila en "${sheetTitle}"`);
  }

  return {
    spreadsheetId,
    title: spreadsheetTitle,
    spreadsheetUrl,
    updatedTabs: [sheetTitle],
    rowsWritten: 1,
  };
}

function normalizeHeader(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseCapacityGB(raw: string): string | undefined {
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned) return undefined;
  const tbMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*tb/i);
  if (tbMatch) {
    const val = Math.round(Number(tbMatch[1]) * 1000);
    return Number.isFinite(val) && val > 0 ? String(val) : undefined;
  }
  const numMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (numMatch) {
    const val = Math.round(Number(numMatch[1]));
    return Number.isFinite(val) && val > 0 ? String(val) : undefined;
  }
  return undefined;
}

function parseDigitsOnly(raw: string): string | undefined {
  const digits = raw.replace(/[^\d]/g, '');
  return digits.length > 0 ? digits : undefined;
}

function parseLba(raw: string): 4096 | 512 | undefined {
  const lower = raw.toLowerCase();
  if (lower.includes('4096') || lower.includes('4k')) return 4096;
  if (lower.includes('512')) return 512;
  return undefined;
}

function parseFilesystem(raw: string): FilesystemType | undefined {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('xfs')) return 'xfs';
  if (lower.includes('ext4')) return 'ext4';
  if (lower.includes('btrfs')) return 'btrfs';
  if (lower.includes('f2fs')) return 'f2fs';
  if (lower.includes('zfs')) return 'zfs';
  return undefined;
}

export function parseInventoryRowsFromSheet(values: string[][]): ParsedSheetInventoryResult {
  if (!values || values.length === 0) {
    return { headers: [], matchedColumns: [], rows: [] };
  }

  const headers = values[0].map((h) => h.trim());
  const normalizedHeaders = headers.map(normalizeHeader);

  const findCol = (predicates: ((h: string) => boolean)[]): number => {
    for (const pred of predicates) {
      const idx = normalizedHeaders.findIndex(pred);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const colModel = findCol([
    (h) => h === 'modelo ssd' || h === 'modelo' || h === 'model' || h === 'ssd' || h === 'sku',
    (h) => h.includes('model') || h.includes('ssd') || h.includes('unidad') || h.includes('drive'),
  ]);
  const colDevice = findCol([
    (h) => h === 'dispositivo' || h === 'device' || h === 'dev',
    (h) => h.includes('dispositivo') || h.includes('device') || h.includes('ruta'),
  ]);
  const colCapacity = findCol([
    (h) => h.includes('capacidad') || h.includes('capacity'),
    (h) => h === 'gb' || h === 'tb',
  ]);
  const colSectors = findCol([
    (h) => h.includes('sectores exactos') || h.includes('total sectors') || h === 'nsze',
    (h) => h === 'sectores' || h === 'sectors',
  ]);
  const colLba = findCol([
    (h) => h === 'lba' || h.startsWith('lba '),
    (h) => h.includes('lba') || h.includes('sector size'),
  ]);
  const colOp = findCol([
    (h) => h === 'op' || h.startsWith('op ') || h.includes('over provisioning') || h.includes('overprovisioning'),
  ]);
  const colStack = findCol([
    (h) => h === 'stack' || h.includes('capas'),
  ]);
  const colFs = findCol([
    (h) => h === 'filesystem' || h === 'fs' || h.includes('sistema de archivos'),
  ]);
  const colOptIo = findCol([
    (h) => h.includes('optimal io') || h.includes('optimal_io'),
  ]);
  const colNpwg = findCol([(h) => h === 'npwg' || h.startsWith('npwg ')]);
  const colNpwa = findCol([(h) => h === 'npwa' || h.startsWith('npwa ')]);

  const matchedColumns: string[] = [];
  if (colModel !== -1) matchedColumns.push(headers[colModel]);
  if (colDevice !== -1) matchedColumns.push(headers[colDevice]);
  if (colCapacity !== -1) matchedColumns.push(headers[colCapacity]);
  if (colSectors !== -1) matchedColumns.push(headers[colSectors]);
  if (colLba !== -1) matchedColumns.push(headers[colLba]);
  if (colOp !== -1) matchedColumns.push(headers[colOp]);
  if (colStack !== -1) matchedColumns.push(headers[colStack]);
  if (colFs !== -1) matchedColumns.push(headers[colFs]);

  const rows: ImportedSsdInventoryRow[] = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (!row || row.every((c) => !c.trim())) continue;

    const getCell = (idx: number) => (idx >= 0 && idx < row.length ? row[idx].trim() : '');
    const rawModel = colModel !== -1 ? getCell(colModel) : '';
    const fallbackFirstNonEmpty = row.find((c) => c.trim().length > 0)?.trim() || '';
    const modelQuery = cleanTextCell(rawModel || fallbackFirstNonEmpty, 120);
    if (!modelQuery) continue;

    const rawDevice = getCell(colDevice);
    const devicePath = rawDevice ? sanitizeLinuxDevicePath(rawDevice) : undefined;
    const nominalCapacityGB = colCapacity !== -1 ? parseCapacityGB(getCell(colCapacity)) : undefined;
    const exactTotalSectors = colSectors !== -1 ? parseDigitsOnly(getCell(colSectors)) : undefined;
    const lbaSize = colLba !== -1 ? parseLba(getCell(colLba)) : undefined;

    let opPercent: number | undefined;
    if (colOp !== -1) {
      const n = Number(getCell(colOp).replace(/[^\d.]/g, ''));
      if (Number.isFinite(n) && n >= 0 && n <= 30) {
        opPercent = Math.round(n);
      }
    }

    const filesystem = colFs !== -1 ? parseFilesystem(getCell(colFs)) : undefined;
    const stackSummary = colStack !== -1 && getCell(colStack) ? getCell(colStack) : undefined;
    const optimalIoSizeBytes = colOptIo !== -1 ? parseDigitsOnly(getCell(colOptIo)) : undefined;
    const npwgSectors = colNpwg !== -1 ? parseDigitsOnly(getCell(colNpwg)) : undefined;
    const npwaSectors = colNpwa !== -1 ? parseDigitsOnly(getCell(colNpwa)) : undefined;

    const rawSummary: Record<string, string> = {};
    headers.forEach((h, colIdx) => {
      if (h && row[colIdx]?.trim()) {
        rawSummary[h] = row[colIdx].trim();
      }
    });

    rows.push({
      rowNumber: i + 1,
      modelQuery,
      devicePath,
      nominalCapacityGB,
      exactTotalSectors,
      lbaSize,
      opPercent,
      filesystem,
      stackSummary,
      optimalIoSizeBytes,
      npwgSectors,
      npwaSectors,
      rawSummary,
    });
  }

  return {
    headers,
    matchedColumns,
    rows,
  };
}
