import type {
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';

export interface AuditedLivePartition {
  name: string;
  mountPoint: string;
  startSector: bigint;
  sizeBytes: bigint;
  logicalSectorSize: number;
  physicalSectorSize: number;
  optimalIoSize: number;
  offsetBytes: bigint;
  aligned4K: boolean;
  alignedNandPage: boolean;
  alignedEraseBlock: boolean;
  alignedMasterA: boolean;
  status: 'ok' | 'warning' | 'critical';
  issueSummary: string;
  recommendedStartSector: bigint;
}

export interface LiveLsblkAuditResult {
  diskName: string;
  diskSizeBytes: bigint;
  logicalSectorSize: number;
  physicalSectorSize: number;
  optimalIoSize: number;
  partitions: AuditedLivePartition[];
  unallocatedTailBytes: bigint;
  estimatedTailOpPercent: number;
  criticalCount: number;
  warningCount: number;
  overallStatus: 'ok' | 'warning' | 'critical';
  remediationNotes: string[];
}

export interface ParsedSmartLogResult {
  criticalWarning: number;
  temperatureC: number | null;
  availableSparePct: number | null;
  availableSpareThresholdPct: number | null;
  percentageUsed: number | null;
  dataUnitsRead: number | null;
  dataUnitsWritten: number | null;
  tbRead: number | null;
  tbWritten: number | null;
  powerCycles: number | null;
  powerOnHours: number | null;
  unsafeShutdowns: number | null;
  mediaErrors: number | null;
  errorLogEntries: number | null;
  warningTempTimeMin: number | null;
  ratedTbw: number;
  tbwUsedPctOfRated: number | null;
  tbwRemaining: number | null;
  dwpd: number | null;
  projectedRemainingYears: number | null;
  healthStatus: 'ok' | 'warning' | 'critical';
  findings: Array<{ severity: 'ok' | 'warning' | 'critical'; text: string }>;
}

export interface ParsedRealFioResult {
  sourceFormat: 'json' | 'text';
  jobName: string;
  readIops: number;
  writeIops: number;
  totalIops: number;
  readMBs: number;
  writeMBs: number;
  totalMBs: number;
  avgLatencyUs: number;
  p99LatencyUs: number;
  blockSizeLabel?: string;
  queueDepth?: number;
}

export const SAMPLE_LSBLK_OUTPUT = `NAME        TYPE     START           SIZE LOG-SEC PHY-SEC OPT-IO MOUNTPOINT
nvme0n1     disk         0  2000398934016     512     512      0
nvme0n1p1   part      2048      536870912     512     512      0 /boot/efi
nvme0n1p2   part   1050624   107374182400     512     512      0 /
nvme0n1p3   part 210765825  1800000000000     512     512      0 /var/lib/postgresql`;

export const SAMPLE_SMART_LOG_OUTPUT = `Smart Log for NVME device:nvme0n1 namespace-id:ffffffff
critical_warning                        : 0
temperature                             : 44 C (317 Kelvin)
available_spare                         : 100%
available_spare_threshold               : 10%
percentage_used                         : 9%
data_units_read                         : 48,921,340
data_units_written                      : 186,420,115
host_read_commands                      : 512,844,210
host_write_commands                     : 1,420,889,102
controller_busy_time                    : 18,412
power_cycles                            : 64
power_on_hours                          : 6,840
unsafe_shutdowns                        : 3
media_errors                            : 0
num_err_log_entries                     : 0
Warning Temperature Time                : 0
Critical Composite Temperature Time     : 0`;

export const SAMPLE_FIO_OUTPUT = `randrw_4k_qd32: (groupid=0, jobs=4): err= 0: pid=18422
  read: IOPS=248.4k, BW=970MiB/s (1017MB/s)(58.2GiB/60001msec)
    clat (usec): min=28, max=2940, avg=312.40, stdev=94.12
    clat percentiles (usec):
     | 50.00th=[  296], 90.00th=[  412], 95.00th=[  478], 99.00th=[  644]
  write: IOPS=106.2k, BW=415MiB/s (435MB/s)(24.9GiB/60001msec)
    clat (usec): min=19, max=1820, avg=198.60, stdev=61.05
    clat percentiles (usec):
     | 50.00th=[  188], 90.00th=[  265], 95.00th=[  310], 99.00th=[  428]`;

function parseIntLoose(raw: string): number | null {
  const cleaned = raw.replace(/[,_\s]/g, '');
  const match = cleaned.match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

function parseBigIntLoose(raw: string): bigint | null {
  const cleaned = raw.replace(/[^\d]/g, '');
  if (!cleaned) return null;
  try {
    return BigInt(cleaned);
  } catch {
    return null;
  }
}

function alignUpBigInt(value: bigint, boundary: bigint): bigint {
  if (boundary <= 1n) return value;
  const rem = value % boundary;
  return rem === 0n ? value : value + (boundary - rem);
}

/**
 * Parses real Linux `lsblk -b -o NAME,TYPE,START,SIZE,LOG-SEC,PHY-SEC,OPT-IO,MOUNTPOINT`
 * or `sgdisk -p /dev/nvmeXnY` output and audits every partition against NAND boundaries.
 */
export function parseLsblkAndSgdiskOutput(
  rawText: string,
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
): LiveLsblkAuditResult | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const pageBytes = BigInt(Math.max(4, profile.pageSizeKiB.value || 16) * 1024);
  const eraseBlockBytes = BigInt(Math.max(1, profile.eraseBlockMiB.value || 8) * 1024 * 1024);
  const masterABytes = BigInt(Math.max(1, calc.layers.masterAlignmentMiB) * 1024 * 1024);

  // Detect sgdisk -p output format
  const isSgdisk = lines.some(
    (l) => /Disk\s+\/dev\/.*:\s*\d+\s+sectors/i.test(l) || /^Number\s+Start\s+\(sector\)/i.test(l)
  );

  let diskName = config.devicePath.replace(/^\/dev\//, '');
  let diskSizeBytes = 0n;
  let diskLogSec: number = config.lbaSize;
  let diskPhySec: number = config.lbaSize;
  let diskOptIo = 0;

  interface RawPart {
    name: string;
    mountPoint: string;
    startSector: bigint;
    sizeBytes: bigint;
    logSec: number;
    phySec: number;
    optIo: number;
  }
  const rawParts: RawPart[] = [];

  if (isSgdisk) {
    let totalSectors = 0n;
    for (const line of lines) {
      const diskMatch = line.match(/Disk\s+(\/dev\/[^\s:]+):\s*(\d+)\s+sectors/i);
      if (diskMatch) {
        diskName = diskMatch[1].replace(/^\/dev\//, '');
        totalSectors = parseBigIntLoose(diskMatch[2]) ?? 0n;
      }
      const secMatch = line.match(/Sector size \(logical(?:\/physical)?\):\s*(\d+)(?:\/(\d+))?\s*bytes/i);
      if (secMatch) {
        diskLogSec = Number(secMatch[1]) || 512;
        diskPhySec = Number(secMatch[2] || secMatch[1]) || diskLogSec;
      }
      // Partition row: "   1            2048         1050623   512.0 MiB   EF00  EFI"
      const partMatch = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+[\d.]+\s+\w+\s+[0-9A-Fa-f]{4}\s*(.*)$/);
      if (partMatch) {
        const idx = partMatch[1];
        const start = parseBigIntLoose(partMatch[2]) ?? 0n;
        const end = parseBigIntLoose(partMatch[3]) ?? start;
        const label = partMatch[4]?.trim() || `p${idx}`;
        const sectors = end >= start ? end - start + 1n : 0n;
        rawParts.push({
          name: `${diskName}p${idx}`,
          mountPoint: label,
          startSector: start,
          sizeBytes: sectors * BigInt(diskLogSec),
          logSec: diskLogSec,
          phySec: diskPhySec,
          optIo: 0,
        });
      }
    }
    if (totalSectors > 0n) {
      diskSizeBytes = totalSectors * BigInt(diskLogSec);
    }
  } else {
    // Parse lsblk table output (supports custom column orders via header detection)
    let colIdx = {
      name: 0,
      type: 1,
      start: 2,
      size: 3,
      logSec: 4,
      phySec: 5,
      optIo: 6,
      mount: 7,
    };
    let startLineIndex = 0;

    const headerUpper = lines[0].toUpperCase();
    if (headerUpper.includes('NAME') && (headerUpper.includes('START') || headerUpper.includes('SIZE'))) {
      const cols = lines[0].split(/\s+/).map((c) => c.toUpperCase());
      const findCol = (names: string[]) => cols.findIndex((c) => names.includes(c));
      colIdx = {
        name: Math.max(0, findCol(['NAME', 'KNAME'])),
        type: findCol(['TYPE']),
        start: findCol(['START']),
        size: findCol(['SIZE']),
        logSec: findCol(['LOG-SEC', 'LOGICAL-SECTOR-SIZE']),
        phySec: findCol(['PHY-SEC', 'PHYSICAL-SECTOR-SIZE']),
        optIo: findCol(['OPT-IO', 'OPT-IO-SIZE']),
        mount: findCol(['MOUNTPOINT', 'MOUNTPOINTS']),
      };
      startLineIndex = 1;
    }

    for (let i = startLineIndex; i < lines.length; i++) {
      const cleanedLine = lines[i].replace(/^[├└│─\s]+/, '');
      const tokens = cleanedLine.split(/\s+/);
      if (tokens.length < 3) continue;

      const name = tokens[colIdx.name] || '';
      const type = colIdx.type >= 0 ? (tokens[colIdx.type] || '').toLowerCase() : '';
      const startVal = colIdx.start >= 0 ? parseBigIntLoose(tokens[colIdx.start] || '') : null;
      const sizeVal = colIdx.size >= 0 ? parseBigIntLoose(tokens[colIdx.size] || '') : null;
      const logSec = colIdx.logSec >= 0 ? Number(tokens[colIdx.logSec]) || 512 : 512;
      const phySec = colIdx.phySec >= 0 ? Number(tokens[colIdx.phySec]) || logSec : logSec;
      const optIo = colIdx.optIo >= 0 ? Number(tokens[colIdx.optIo]) || 0 : 0;
      const mountPoint =
        colIdx.mount >= 0 && tokens[colIdx.mount] ? tokens.slice(colIdx.mount).join(' ') : '—';

      const isDisk = type === 'disk' || (!type && !/p\d+$/.test(name) && !/\d+$/.test(name));
      if (isDisk) {
        diskName = name;
        if (sizeVal) diskSizeBytes = sizeVal;
        diskLogSec = logSec;
        diskPhySec = phySec;
        diskOptIo = optIo;
      } else if (type === 'part' || /p\d+$/.test(name)) {
        rawParts.push({
          name,
          mountPoint,
          startSector: startVal ?? 0n,
          sizeBytes: sizeVal ?? 0n,
          logSec,
          phySec,
          optIo,
        });
      }
    }
  }

  if (rawParts.length === 0 && diskSizeBytes === 0n) {
    return null;
  }

  let maxEndBytes = 0n;
  const audited: AuditedLivePartition[] = rawParts.map((rp) => {
    const secBig = BigInt(Math.max(512, rp.logSec));
    const offsetBytes = rp.startSector * secBig;
    const endBytes = offsetBytes + rp.sizeBytes;
    if (endBytes > maxEndBytes) maxEndBytes = endBytes;

    const aligned4K = offsetBytes % 4096n === 0n;
    const alignedNandPage = offsetBytes % pageBytes === 0n;
    const alignedEraseBlock = offsetBytes % eraseBlockBytes === 0n;
    const alignedMasterA = offsetBytes % masterABytes === 0n;

    const masterASectors = masterABytes / secBig;
    const recommendedStartSector = alignUpBigInt(
      rp.startSector > 0n ? rp.startSector : masterASectors,
      masterASectors
    );

    let status: 'ok' | 'warning' | 'critical' = 'ok';
    let issueSummary = `Alineada a A=${calc.layers.masterAlignmentMiB} MiB y Erase Block (${profile.eraseBlockMiB.value} MiB).`;

    if (!aligned4K) {
      status = 'critical';
      issueSummary = `CRÍTICO: Offset ${offsetBytes.toString()} B rompe frontera 4 KiB (Read-Modify-Write constante).`;
    } else if (!alignedNandPage) {
      status = 'critical';
      issueSummary = `CRÍTICO: Desalineada respecto a página NAND (${profile.pageSizeKiB.value} KiB).`;
    } else if (!alignedEraseBlock) {
      status = 'warning';
      issueSummary = `AVISO: Cruza frontera de Erase Block (${profile.eraseBlockMiB.value} MiB). Ajustar inicio a sector ${recommendedStartSector.toString()}.`;
    } else if (!alignedMasterA) {
      status = 'warning';
      issueSummary = `AVISO: No es múltiplo exacto de A=${calc.layers.masterAlignmentMiB} MiB.`;
    }

    return {
      name: rp.name,
      mountPoint: rp.mountPoint,
      startSector: rp.startSector,
      sizeBytes: rp.sizeBytes,
      logicalSectorSize: rp.logSec,
      physicalSectorSize: rp.phySec,
      optimalIoSize: rp.optIo,
      offsetBytes,
      aligned4K,
      alignedNandPage,
      alignedEraseBlock,
      alignedMasterA,
      status,
      issueSummary,
      recommendedStartSector,
    };
  });

  if (diskSizeBytes === 0n && maxEndBytes > 0n) {
    diskSizeBytes = maxEndBytes;
  }

  const unallocatedTailBytes = diskSizeBytes > maxEndBytes ? diskSizeBytes - maxEndBytes : 0n;
  const estimatedTailOpPercent =
    diskSizeBytes > 0n ? (Number(unallocatedTailBytes) / Number(diskSizeBytes)) * 100 : 0;

  const criticalCount = audited.filter((p) => p.status === 'critical').length;
  const warningCount = audited.filter((p) => p.status === 'warning').length;
  const overallStatus: 'ok' | 'warning' | 'critical' =
    criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'ok';

  const remediationNotes: string[] = [];
  if (diskLogSec === 512 && profile.supports4Kn.value) {
    remediationNotes.push(
      `El disco real reporta LOG-SEC=512 B (512e), pero ${profile.modelName} soporta 4Kn nativo (4096 B). Reformatear el namespace con nvme format --lbaf=<4K> elimina sobrecarga de traducción.`
    );
  }
  if (criticalCount > 0) {
    remediationNotes.push(
      `Se detectaron ${criticalCount} particiones con desalineación crítica de página/4K. Requieren respaldo y recreación con sgdisk --set-alignment=${calc.layers.masterAlignmentSectors}.`
    );
  }
  if (estimatedTailOpPercent < 5 && diskSizeBytes > 0n) {
    remediationNotes.push(
      `Over-Provisioning libre al final del disco muy bajo (${estimatedTailOpPercent.toFixed(1)}%). Recomendado dejar al menos 7%–10% sin particionar tras el último sector.`
    );
  }
  if (remediationNotes.length === 0) {
    remediationNotes.push(
      `Topología real saludable: todas las particiones respetan página NAND (${profile.pageSizeKiB.value} KiB) y reserva OP final (${estimatedTailOpPercent.toFixed(1)}%).`
    );
  }

  return {
    diskName,
    diskSizeBytes,
    logicalSectorSize: diskLogSec,
    physicalSectorSize: diskPhySec,
    optimalIoSize: diskOptIo,
    partitions: audited,
    unallocatedTailBytes,
    estimatedTailOpPercent,
    criticalCount,
    warningCount,
    overallStatus,
    remediationNotes,
  };
}

/**
 * Parses `nvme smart-log /dev/nvmeXnY` output and computes real TBW, DWPD,
 * and remaining wear estimates against the active SSD profile.
 */
export function parseNvmeSmartLog(
  rawText: string,
  profile: SsdHardwareProfile
): ParsedSmartLogResult | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const extractMetric = (regex: RegExp): number | null => {
    const m = trimmed.match(regex);
    if (!m || !m[1]) return null;
    return parseIntLoose(m[1]);
  };

  const criticalWarning = extractMetric(/critical_warning\s*:\s*(0x[0-9a-f]+|\d+)/i) ?? 0;
  const temperatureC = extractMetric(/temperature\s*:\s*(\d+)\s*C/i);
  const availableSparePct = extractMetric(/available_spare\s*:\s*(\d+)%?/i);
  const availableSpareThresholdPct = extractMetric(/available_spare_threshold\s*:\s*(\d+)%?/i);
  const percentageUsed = extractMetric(/percentage_used\s*:\s*(\d+)%?/i);
  const dataUnitsRead = extractMetric(/data_units_read\s*:\s*([\d,]+)/i);
  const dataUnitsWritten = extractMetric(/data_units_written\s*:\s*([\d,]+)/i);
  const powerCycles = extractMetric(/power_cycles\s*:\s*([\d,]+)/i);
  const powerOnHours = extractMetric(/power_on_hours\s*:\s*([\d,]+)/i);
  const unsafeShutdowns = extractMetric(/unsafe_shutdowns\s*:\s*([\d,]+)/i);
  const mediaErrors = extractMetric(/media_errors\s*:\s*([\d,]+)/i);
  const errorLogEntries = extractMetric(/num_err_log_entries\s*:\s*([\d,]+)/i);
  const warningTempTimeMin = extractMetric(/Warning Temperature Time\s*:\s*([\d,]+)/i);

  const hasAnySignal =
    temperatureC !== null ||
    percentageUsed !== null ||
    dataUnitsWritten !== null ||
    availableSparePct !== null ||
    powerOnHours !== null;

  if (!hasAnySignal) return null;

  // NVMe spec: 1 Data Unit = 1000 * 512 bytes = 512,000 bytes
  const tbRead = dataUnitsRead !== null ? (dataUnitsRead * 512000) / 1e12 : null;
  const tbWritten = dataUnitsWritten !== null ? (dataUnitsWritten * 512000) / 1e12 : null;

  const ratedTbw = Math.max(100, profile.tbw.value || 600);
  const nominalGB = Math.max(120, profile.nominalCapacityGB.value || 1000);

  const tbwUsedPctOfRated = tbWritten !== null ? (tbWritten / ratedTbw) * 100 : percentageUsed;
  const tbwRemaining = tbWritten !== null ? Math.max(0, ratedTbw - tbWritten) : null;

  // DWPD = (TB written * 1000 GB/TB) / (nominalGB * powerOnDays)
  const powerOnDays = powerOnHours !== null && powerOnHours > 0 ? powerOnHours / 24 : null;
  const dwpd =
    tbWritten !== null && powerOnDays !== null && powerOnDays >= 0.5
      ? (tbWritten * 1000) / (nominalGB * powerOnDays)
      : null;

  let projectedRemainingYears: number | null = null;
  if (tbWritten !== null && tbWritten > 0.1 && powerOnDays !== null && powerOnDays >= 1) {
    const tbPerYear = (tbWritten / powerOnDays) * 365;
    if (tbPerYear > 0 && tbwRemaining !== null) {
      projectedRemainingYears = Math.min(25, tbwRemaining / tbPerYear);
    }
  } else if (percentageUsed !== null && percentageUsed > 0 && powerOnDays !== null && powerOnDays >= 1) {
    const pctPerYear = (percentageUsed / powerOnDays) * 365;
    if (pctPerYear > 0) {
      projectedRemainingYears = Math.min(25, Math.max(0, 100 - percentageUsed) / pctPerYear);
    }
  }

  const findings: Array<{ severity: 'ok' | 'warning' | 'critical'; text: string }> = [];

  if (criticalWarning > 0) {
    findings.push({
      severity: 'critical',
      text: `critical_warning=${criticalWarning}: La controladora reporta alerta crítica de hardware. Realiza copia inmediata.`,
    });
  }
  if (mediaErrors !== null && mediaErrors > 0) {
    findings.push({
      severity: 'critical',
      text: `${mediaErrors} errores de integridad de medio (media_errors > 0). Posible degradación de celdas NAND.`,
    });
  }
  if (
    availableSparePct !== null &&
    availableSpareThresholdPct !== null &&
    availableSparePct <= availableSpareThresholdPct + 5
  ) {
    findings.push({
      severity: 'critical',
      text: `Bloques de reserva bajos: ${availableSparePct}% (umbral crítico ${availableSpareThresholdPct}%).`,
    });
  }
  if (temperatureC !== null && temperatureC >= 70) {
    findings.push({
      severity: 'warning',
      text: `Temperatura elevada (${temperatureC} °C). Riesgo de thermal throttling; mejora disipador/flujo de aire.`,
    });
  }
  if (percentageUsed !== null && percentageUsed >= 80) {
    findings.push({
      severity: 'warning',
      text: `Desgaste reportado alto (${percentageUsed}% del ciclo nominal). Planifica ventana de sustitución.`,
    });
  }
  if (unsafeShutdowns !== null && unsafeShutdowns >= 20) {
    findings.push({
      severity: 'warning',
      text: `${unsafeShutdowns} apagados abruptos registrados. Revisa protección UPS / PLP en servidor.`,
    });
  }

  if (findings.length === 0) {
    findings.push({
      severity: 'ok',
      text: 'Telemetría SMART nominal: cero media_errors, reserva de bloques saludable y temperatura en rango seguro.',
    });
  }

  const healthStatus: 'ok' | 'warning' | 'critical' = findings.some((f) => f.severity === 'critical')
    ? 'critical'
    : findings.some((f) => f.severity === 'warning')
      ? 'warning'
      : 'ok';

  return {
    criticalWarning,
    temperatureC,
    availableSparePct,
    availableSpareThresholdPct,
    percentageUsed,
    dataUnitsRead,
    dataUnitsWritten,
    tbRead,
    tbWritten,
    powerCycles,
    powerOnHours,
    unsafeShutdowns,
    mediaErrors,
    errorLogEntries,
    warningTempTimeMin,
    ratedTbw,
    tbwUsedPctOfRated,
    tbwRemaining,
    dwpd,
    projectedRemainingYears,
    healthStatus,
    findings,
  };
}

function parseKiloMultiplier(numStr: string, suffix?: string): number {
  const base = Number(numStr);
  if (!Number.isFinite(base)) return 0;
  const s = (suffix || '').toLowerCase();
  if (s === 'k') return base * 1000;
  if (s === 'm') return base * 1_000_000;
  return base;
}

function convertBwToMBs(value: number, unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'gib/s') return value * 1073.741824;
  if (u === 'gb/s') return value * 1000;
  if (u === 'mib/s') return value * 1.048576;
  if (u === 'mb/s') return value;
  if (u === 'kib/s') return (value * 1.024) / 1000;
  if (u === 'kb/s') return value / 1000;
  return value;
}

function convertLatToUs(value: number, unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'nsec' || u === 'ns') return value / 1000;
  if (u === 'msec' || u === 'ms') return value * 1000;
  if (u === 'sec' || u === 's') return value * 1_000_000;
  return value; // usec
}

/**
 * Parses real `fio` output in either `--output-format=json` or standard CLI text format
 * so it can be directly contrasted against the simulated 4Kn / 512e curves.
 */
export function parseRealFioOutput(rawText: string): ParsedRealFioResult | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Try JSON format first (`fio --output-format=json`)
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed);
      const jobs = Array.isArray(json?.jobs) ? json.jobs : [];
      if (jobs.length > 0) {
        let readIops = 0;
        let writeIops = 0;
        let readMBs = 0;
        let writeMBs = 0;
        let latAvgWeighted = 0;
        let latP99Max = 0;
        let latCount = 0;

        for (const job of jobs) {
          const r = job.read || {};
          const w = job.write || {};
          readIops += Number(r.iops || 0);
          writeIops += Number(w.iops || 0);
          // fio JSON bw_bytes is bytes/sec; bw is KiB/sec
          readMBs += r.bw_bytes ? Number(r.bw_bytes) / 1e6 : (Number(r.bw || 0) * 1.024) / 1000;
          writeMBs += w.bw_bytes ? Number(w.bw_bytes) / 1e6 : (Number(w.bw || 0) * 1.024) / 1000;

          const rLatNs = Number(r.clat_ns?.mean || r.lat_ns?.mean || 0);
          const wLatNs = Number(w.clat_ns?.mean || w.lat_ns?.mean || 0);
          const rP99Ns = Number(r.clat_ns?.percentile?.['99.000000'] || 0);
          const wP99Ns = Number(w.clat_ns?.percentile?.['99.000000'] || 0);

          if (rLatNs > 0) {
            latAvgWeighted += rLatNs / 1000;
            latCount += 1;
          }
          if (wLatNs > 0) {
            latAvgWeighted += wLatNs / 1000;
            latCount += 1;
          }
          latP99Max = Math.max(latP99Max, rP99Ns / 1000, wP99Ns / 1000);
        }

        const totalIops = Math.round(readIops + writeIops);
        const totalMBs = Number((readMBs + writeMBs).toFixed(1));
        if (totalIops > 0 || totalMBs > 0) {
          return {
            sourceFormat: 'json',
            jobName: String(jobs[0]?.jobname || 'fio-json'),
            readIops: Math.round(readIops),
            writeIops: Math.round(writeIops),
            totalIops,
            readMBs: Number(readMBs.toFixed(1)),
            writeMBs: Number(writeMBs.toFixed(1)),
            totalMBs,
            avgLatencyUs: latCount > 0 ? Number((latAvgWeighted / latCount).toFixed(1)) : 0,
            p99LatencyUs: Number((latP99Max || (latCount > 0 ? (latAvgWeighted / latCount) * 1.8 : 0)).toFixed(1)),
            blockSizeLabel: json?.['global options']?.bs || jobs[0]?.['job options']?.bs,
            queueDepth: Number(json?.['global options']?.iodepth || jobs[0]?.['job options']?.iodepth) || undefined,
          };
        }
      }
    } catch {
      // Fall through to text parser
    }
  }

  // 2. Standard CLI human-readable fio output parser
  const jobMatch = trimmed.match(/^([A-Za-z0-9_.-]+):\s*\(groupid=/m);
  const jobName = jobMatch ? jobMatch[1] : 'fio-cli';

  const readMatch = trimmed.match(
    /read:\s*IOPS=([\d.]+)([kKmM]?),\s*BW=([\d.]+)\s*(GiB\/s|GB\/s|MiB\/s|MB\/s|KiB\/s|KB\/s)/i
  );
  const writeMatch = trimmed.match(
    /write:\s*IOPS=([\d.]+)([kKmM]?),\s*BW=([\d.]+)\s*(GiB\/s|GB\/s|MiB\/s|MB\/s|KiB\/s|KB\/s)/i
  );

  const readIops = readMatch ? Math.round(parseKiloMultiplier(readMatch[1], readMatch[2])) : 0;
  const writeIops = writeMatch ? Math.round(parseKiloMultiplier(writeMatch[1], writeMatch[2])) : 0;
  const readMBs = readMatch ? convertBwToMBs(Number(readMatch[3]), readMatch[4]) : 0;
  const writeMBs = writeMatch ? convertBwToMBs(Number(writeMatch[3]), writeMatch[4]) : 0;

  if (readIops === 0 && writeIops === 0 && readMBs === 0 && writeMBs === 0) {
    return null;
  }

  // Extract average latency and 99.00th percentile across read/write blocks
  const avgMatches = [...trimmed.matchAll(/\b(?:clat|lat)\s*\((nsec|usec|msec|sec)\):[^\n]*avg=\s*([\d.]+)/gi)];
  const avgLatValues = avgMatches.map((m) => convertLatToUs(Number(m[2]), m[1])).filter((v) => v > 0);
  const avgLatencyUs =
    avgLatValues.length > 0
      ? Number((avgLatValues.reduce((a, b) => a + b, 0) / avgLatValues.length).toFixed(1))
      : 0;

  // Match clat percentiles block unit + 99.00th=[value]
  let p99LatencyUs = 0;
  const pctBlocks = [...trimmed.matchAll(/clat percentiles\s*\((nsec|usec|msec|sec)\):[\s\S]{0,400}?99\.00th=\[\s*([\d.]+)\s*\]/gi)];
  for (const pb of pctBlocks) {
    p99LatencyUs = Math.max(p99LatencyUs, convertLatToUs(Number(pb[2]), pb[1]));
  }
  if (p99LatencyUs === 0 && avgLatencyUs > 0) {
    p99LatencyUs = Number((avgLatencyUs * 1.9).toFixed(1));
  }

  return {
    sourceFormat: 'text',
    jobName,
    readIops,
    writeIops,
    totalIops: readIops + writeIops,
    readMBs: Number(readMBs.toFixed(1)),
    writeMBs: Number(writeMBs.toFixed(1)),
    totalMBs: Number((readMBs + writeMBs).toFixed(1)),
    avgLatencyUs,
    p99LatencyUs: Number(p99LatencyUs.toFixed(1)),
  };
}
