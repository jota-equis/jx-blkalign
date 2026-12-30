import type {
  CalculatedPartition,
  GeometryCalculationResult,
  LayerParameters,
  NandBoundaryCheckSummary,
  NandBoundaryViolation,
  NandValidationReport,
  NandValidationStatus,
  OptimizerConfig,
  PartitionNandAudit,
  SsdHardwareProfile,
} from '../types/nvme';
import {
  buildMkfsCommandForPartition,
  buildXtuneBundle,
  getFilesystemParameterCatalog,
  getParamValue,
  isParamEnabled,
  resolveTuningConfig,
} from './filesystemTuning';
import {
  getPartitionNode,
  sanitizeLinuxDevicePath,
  sanitizeMountPoint,
  sanitizeSafeIdentifier,
  sanitizeShellComment,
} from './sanitize';

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const MIB_BIG = 1048576n;
const MAX_POW2 = 0x40000000; // 1 GiB safe cap against unbounded loops

function nextPowerOfTwo(n: number): number {
  if (!Number.isFinite(n) || n <= 1) return 1;
  if (n >= MAX_POW2) return MAX_POW2;
  let p = 1;
  while (p < n && p < MAX_POW2) p *= 2;
  return p;
}

function parsePositiveInt(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^\d]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function parsePositiveBigInt(raw: string): bigint | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^\d]/g, '');
  if (!cleaned || cleaned.length > 24) return null;
  try {
    const b = BigInt(cleaned);
    return b > 0n ? b : null;
  } catch {
    return null;
  }
}

/**
 * IDEMA LBA1-03 standard formula for 512-byte sectors from decimal GB.
 */
export function idemaSectors512(gb: number): bigint {
  const safeGb = Number.isFinite(gb) ? Math.max(64, Math.min(100000, Math.round(gb))) : 1000;
  return 97696368n + 1953504n * BigInt(safeGb - 50);
}

function gcd(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function lcm(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    return Math.max(Number.isFinite(a) ? a : 1, Number.isFinite(b) ? b : 1, 1);
  }
  return Math.round((a / gcd(a, b)) * b);
}

function getSgdiskTypeCode(isEfi: boolean, config: OptimizerConfig): string {
  if (isEfi) return 'EF00';
  if (config.stack.raidMdadm) return 'FD00';
  const order = config.tuning?.stackOrder ?? 'raid-lvm-luks-fs';
  if (order === 'raid-lvm-luks-fs') {
    if (config.stack.lvm) return '8E00';
    if (config.stack.luks2) return '8309';
  } else {
    if (config.stack.luks2) return '8309';
    if (config.stack.lvm) return '8E00';
  }
  if (config.filesystem === 'zfs') return 'BF00';
  return '8300';
}

/**
 * Computes Master Alignment Unit (A), Over-Provisioning upper bound,
 * exact GPT partition start/end sectors, intermediate layer flags,
 * and a reproducible Linux Bash script.
 */
export function calculateNvmeGeometry(
  config: OptimizerConfig,
  profile: SsdHardwareProfile
): GeometryCalculationResult {
  const lbaSize = config.lbaSize;
  const lbaBig = BigInt(lbaSize);

  // 1. Determine Total Sectors in target LBA format
  let totalSectors: bigint;
  let sectorSource: 'exact_input' | 'nominal_capacity' | 'hardware_profile';

  const userExact = parsePositiveBigInt(config.exactTotalSectors);
  const userCapacityGb = parsePositiveInt(config.nominalCapacityGB);

  if (userExact !== null) {
    // Convert if exact sector input was entered in a different LBA unit than target
    if (config.exactSectorsLbaUnit === lbaSize) {
      totalSectors = userExact;
    } else if (config.exactSectorsLbaUnit === 512 && lbaSize === 4096) {
      totalSectors = userExact / 8n;
    } else {
      totalSectors = userExact * 8n;
    }
    sectorSource = 'exact_input';
  } else if (userCapacityGb !== null) {
    const s512 = idemaSectors512(userCapacityGb);
    totalSectors = lbaSize === 4096 ? s512 / 8n : s512;
    sectorSource = 'nominal_capacity';
  } else {
    const profileS512 =
      parsePositiveBigInt(profile.defaultTotalSectors512.value) ??
      idemaSectors512(profile.nominalCapacityGB.value || 1000);
    totalSectors = lbaSize === 4096 ? profileS512 / 8n : profileS512;
    sectorSource = 'hardware_profile';
  }

  // 2. Calculate Master Alignment Unit (A) in bytes and sectors
  // Physical page stripe = pageSizeKiB * planesPerDie * nandChannels
  const pageSizeBytes = Math.max(4, profile.pageSizeKiB.value || 16) * 1024;
  const planes = Math.max(1, profile.planesPerDie.value || 4);
  const channels = Math.max(2, profile.nandChannels.value || 8);
  const physicalFullStripeBytes = pageSizeBytes * planes * channels; // e.g., 16K * 4 * 8 = 512 KiB
  const eraseBlockBytes = Math.max(1, profile.eraseBlockMiB.value || 8) * MIB;

  const userOptIo = parsePositiveInt(config.optimalIoSizeBytes);
  const userNpwg = parsePositiveInt(config.npwgSectors);
  const userNpwa = parsePositiveInt(config.npwaSectors);

  const npwgBytes = userNpwg ? userNpwg * lbaSize : 0;
  const npwaBytes = userNpwa ? userNpwa * lbaSize : 0;

  // Base Master Alignment A: largest safe power of 2 covering erase block / superblock and kernel hints
  // Minimum 1 MiB, typically 4 MiB, 8 MiB, or 16 MiB according to channels/planes/erase block
  let baselineMiB = profile.eraseBlockMiB.value || 8;
  if (baselineMiB < 4) {
    baselineMiB = channels >= 8 && planes >= 4 ? 8 : 4;
  }
  const requiredBytes = Math.max(
    1 * MIB,
    baselineMiB * MIB,
    eraseBlockBytes,
    physicalFullStripeBytes,
    userOptIo ?? 0,
    npwgBytes,
    npwaBytes
  );
  const masterAlignmentMiB = Math.min(64, Math.max(1, nextPowerOfTwo(Math.ceil(requiredBytes / MIB))));
  const masterAlignmentBytes = masterAlignmentMiB * MIB;
  const masterAlignmentSectors = BigInt(masterAlignmentBytes) / lbaBig;

  const rationaleParts: string[] = [
    `Superblock/Erase Block ${profile.eraseBlockMiB.value} MiB (${channels} ch × ${planes} planos × ${profile.pageSizeKiB.value} KiB pág.)`,
  ];
  if (userOptIo) rationaleParts.push(`optimal_io_size=${userOptIo} B`);
  if (userNpwg) rationaleParts.push(`npwg=${userNpwg} LBAs`);
  if (userNpwa) rationaleParts.push(`npwa=${userNpwa} LBAs`);
  const alignmentRationale = `${masterAlignmentMiB} MiB (${masterAlignmentSectors.toString()} sectores de ${lbaSize} B) — potencia de 2 segura que cubre ${rationaleParts.join(' + ')}.`;

  // 3. Over-Provisioning (OP) and Upper Usable Sector Bound
  // Formula: Sectores_Útiles = floor((Sectores_Totales * (1 - OP)) / A_sectores) * A_sectores
  const clampedOp = Math.min(20, Math.max(0, config.opPercent));
  const keepRatioBasisPoints = BigInt(Math.round((100 - clampedOp) * 100)); // e.g., 90% -> 9000 / 10000
  const rawUsableTarget = (totalSectors * keepRatioBasisPoints) / 10000n;
  let usableSectors = (rawUsableTarget / masterAlignmentSectors) * masterAlignmentSectors;

  // Ensure backup GPT header (33 sectors @ 512B or 6 sectors @ 4Kn) is never overwritten even at 0% OP
  const gptBackupReserve = lbaSize === 4096 ? 6n : 33n;
  const sectorsBeforeBackup = totalSectors > gptBackupReserve ? totalSectors - gptBackupReserve : 0n;
  const maxSafeUsable = (sectorsBeforeBackup / masterAlignmentSectors) * masterAlignmentSectors;
  if (usableSectors > maxSafeUsable) {
    usableSectors = maxSafeUsable;
  }
  const minDesiredUsable = masterAlignmentSectors * 2n;
  if (usableSectors < minDesiredUsable) {
    usableSectors = maxSafeUsable >= minDesiredUsable ? minDesiredUsable : maxSafeUsable;
  }

  const opReservedSectors = totalSectors > usableSectors ? totalSectors - usableSectors : 0n;
  const totalCapacityBytes = totalSectors * lbaBig;
  const totalCapacityGiB = Number(totalCapacityBytes) / GIB;
  const usableCapacityGiB = Number(usableSectors * lbaBig) / GIB;
  const opReservedGiB = Number(opReservedSectors * lbaBig) / GIB;
  const opActualPercent =
    totalSectors > 0n ? (Number(opReservedSectors) / Number(totalSectors)) * 100 : clampedOp;

  // 4. Intermediate Layers Pre-Calculation (needed to audit stacked payload offsets per partition)
  const inferredOptIo = nextPowerOfTwo(
    Math.min(1024 * 1024, Math.max(64 * 1024, pageSizeBytes * planes))
  );
  const rawOptIo = userOptIo || npwaBytes || npwgBytes || inferredOptIo;
  const effectiveOptimalIoBytes = Math.min(
    masterAlignmentBytes,
    Math.max(4096, nextPowerOfTwo(rawOptIo))
  );

  const raidChunkKiB = Math.max(128, Math.min(1024, Math.round(effectiveOptimalIoBytes / 1024)));
  const raidDataDisks =
    !config.stack.raidMdadm
      ? 1
      : config.raidLevel === '1'
        ? 1
        : config.raidLevel === '10'
          ? Math.max(1, Math.floor(config.raidDevices / 2))
          : config.raidLevel === '5'
            ? Math.max(1, config.raidDevices - 1)
            : Math.max(1, config.raidDevices);

  const raidStripeBytes = config.stack.raidMdadm ? raidChunkKiB * 1024 * raidDataDisks : masterAlignmentBytes;
  const stackedAlignmentBytes = Math.min(64 * MIB, Math.max(masterAlignmentBytes, lcm(masterAlignmentBytes, raidStripeBytes)));
  const stackedAlignmentMiB = Math.max(1, Math.round(stackedAlignmentBytes / MIB));

  const luksAlignBytes = Math.max(stackedAlignmentBytes, effectiveOptimalIoBytes);
  const luksPayloadAlignSectors512 = Math.round(luksAlignBytes / 512);
  const lvmDataAlignmentKiB = Math.max(1024, Math.round(stackedAlignmentBytes / 1024));
  const lvmPhysicalExtentMiB = Math.min(64, Math.max(4, nextPowerOfTwo(stackedAlignmentMiB)));

  // Resolve user-customized stacked layer offsets (from FilesystemTuningStudio) to detect hidden payload drift
  const tuning = resolveTuningConfig(config);
  const effectiveRaidDataOffsetBytes = config.stack.raidMdadm
    ? BigInt(
        parsePositiveInt(tuning.paramValues?.raid_data_offset ?? '') ?? masterAlignmentMiB
      ) * MIB_BIG
    : 0n;
  const effectiveLvmDataAlignBytes = config.stack.lvm
    ? BigInt(
        parsePositiveInt(tuning.paramValues?.lvm_dataalignment ?? '') ?? lvmDataAlignmentKiB
      ) * 1024n
    : 0n;
  const effectiveLuksPayloadBytes = config.stack.luks2
    ? BigInt(
        parsePositiveInt(tuning.paramValues?.luks_align_payload ?? '') ?? luksPayloadAlignSectors512
      ) * 512n
    : 0n;
  const stackedLayerHeaderOffsetBytes =
    effectiveRaidDataOffsetBytes + effectiveLvmDataAlignBytes + effectiveLuksPayloadBytes;

  // 5. Exact Partition Table Calculation + Automatic NAND Boundary Validator
  const gptHeaderReservedSectors = masterAlignmentSectors;
  const gptHeaderReservedMiB = masterAlignmentMiB;
  const gptPrimaryMinSector = lbaSize === 4096 ? 6n : 34n;

  const cell4kBytesBig = 4096n;
  const pageSizeBytesBig = BigInt(pageSizeBytes);
  const multiPlaneBytes = pageSizeBytes * planes;
  const multiPlaneBytesBig = BigInt(multiPlaneBytes);
  const eraseBlockBytesBig = BigInt(eraseBlockBytes);
  const stackedAlignmentBytesBig = BigInt(stackedAlignmentBytes);

  let cursor = gptHeaderReservedSectors;
  let prevEndSector: bigint | null = null;
  const calculatedPartitions: CalculatedPartition[] = [];
  const allViolations: NandBoundaryViolation[] = [];
  let overflowError: string | null =
    usableSectors < masterAlignmentSectors * 2n
      ? `El tamaño total indicado (${totalSectors.toString()} sectores) es demasiado pequeño para crear particiones alineadas a A = ${masterAlignmentMiB} MiB.`
      : null;
  let hasCustomOffsets = false;

  const partitions = config.partitions;
  const remainingIndex = partitions.findIndex((p) => p.unit === 'remaining');

  let fixedSectorsAfterRemaining = 0n;
  if (remainingIndex !== -1) {
    for (let i = remainingIndex + 1; i < partitions.length; i++) {
      const p = partitions[i];
      const reqBytes =
        p.unit === 'GiB'
          ? BigInt(Math.max(1, Math.round(p.sizeValue * 1024))) * MIB_BIG
          : BigInt(Math.max(1, Math.round(p.sizeValue))) * MIB_BIG;
      const reqSectors = (reqBytes + lbaBig - 1n) / lbaBig;
      const alignedCount =
        ((reqSectors + masterAlignmentSectors - 1n) / masterAlignmentSectors) * masterAlignmentSectors;
      fixedSectorsAfterRemaining += alignedCount > 0n ? alignedCount : masterAlignmentSectors;
    }
  }

  for (let i = 0; i < partitions.length; i++) {
    const p = partitions[i];
    const customStart = p.customStartSector ? parsePositiveBigInt(p.customStartSector) : null;
    const hasCustomStart = customStart !== null;
    if (hasCustomStart) {
      hasCustomOffsets = true;
    }

    const startSector = customStart !== null ? customStart : cursor;
    let sectorCount: bigint;
    let wasAutoPaddedFromMiB: number | undefined;

    if (p.unit === 'remaining') {
      const available = usableSectors - startSector - fixedSectorsAfterRemaining;
      if (available < masterAlignmentSectors) {
        overflowError = `Sin espacio útil suficiente para la partición "${p.name || `#${i + 1}`}". Reduce el tamaño de las particiones fijas o el porcentaje de OP.`;
        sectorCount = 0n;
      } else if (hasCustomStart) {
        // Keep exact span up to usableSectors boundary when auditing custom start
        sectorCount = available > 0n ? available : 0n;
      } else {
        sectorCount = (available / masterAlignmentSectors) * masterAlignmentSectors;
      }
    } else {
      const sizeMiBReq =
        p.unit === 'GiB' ? Math.max(1, p.sizeValue * 1024) : Math.max(1, p.sizeValue);
      const reqBytes = BigInt(Math.round(sizeMiBReq)) * MIB_BIG;
      const reqSectors = (reqBytes + lbaBig - 1n) / lbaBig;
      if (hasCustomStart) {
        // When user specifies a custom start sector, preserve exact requested sector count so end-boundary breaks are honestly audited
        sectorCount = reqSectors > 0n ? reqSectors : 1n;
      } else {
        const alignedCount =
          ((reqSectors + masterAlignmentSectors - 1n) / masterAlignmentSectors) * masterAlignmentSectors;
        sectorCount = alignedCount >= masterAlignmentSectors ? alignedCount : masterAlignmentSectors;
        const actualMiB = Number((sectorCount * lbaBig) / MIB_BIG);
        if (actualMiB !== Math.round(sizeMiBReq)) {
          wasAutoPaddedFromMiB = Math.round(sizeMiBReq);
        }
      }
    }

    const endSector = sectorCount > 0n ? startSector + sectorCount - 1n : startSector;
    const endExclusiveSector = startSector + sectorCount;

    if (sectorCount > 0n && endExclusiveSector > usableSectors) {
      overflowError = `Las particiones superan el límite superior útil (${usableSectors.toString()} sectores tras ${clampedOp}% OP). Ajusta los tamaños o reduce el OP.`;
    }

    const offsetMiB = Number((startSector * lbaBig) / MIB_BIG);
    const sizeMiB = Number((sectorCount * lbaBig) / MIB_BIG);
    const sizeGiB = sizeMiB / 1024;
    const alignmentUnits = Number(sectorCount / masterAlignmentSectors);
    const isEfi = Boolean(p.isEfi || p.mountPoint.trim() === '/boot/efi');
    const partName = p.name.trim() || `part${i + 1}`;
    const partLabel = `#${i + 1} ${partName}`;

    // --- Automatic NAND Cell, Page, Multi-Plane & Erase Block Boundary Audit ---
    const startByte = startSector * lbaBig;
    const endExclusiveByte = endExclusiveSector * lbaBig;
    const effectivePayloadStartByte = isEfi ? startByte : startByte + stackedLayerHeaderOffsetBytes;

    const aligned4KCell = startByte % cell4kBytesBig === 0n && endExclusiveByte % cell4kBytesBig === 0n;
    const alignedNandPage = startByte % pageSizeBytesBig === 0n && endExclusiveByte % pageSizeBytesBig === 0n;
    const alignedMultiPlane = startByte % multiPlaneBytesBig === 0n && endExclusiveByte % multiPlaneBytesBig === 0n;
    const alignedEraseBlockStart = startByte % eraseBlockBytesBig === 0n;
    const alignedEraseBlockEnd = endExclusiveByte % eraseBlockBytesBig === 0n;
    const alignedStackedPayload =
      isEfi ||
      (effectivePayloadStartByte % eraseBlockBytesBig === 0n &&
        effectivePayloadStartByte % stackedAlignmentBytesBig === 0n);

    const startByteOffsetInEraseBlock = Number(startByte % eraseBlockBytesBig);
    const endByteOffsetInEraseBlock = Number(endExclusiveByte % eraseBlockBytesBig);
    const eraseBlockIndexStart = Number(startByte / eraseBlockBytesBig);
    const driftBytesToNextEraseBlock =
      startByteOffsetInEraseBlock === 0 ? 0 : eraseBlockBytes - startByteOffsetInEraseBlock;
    const driftKiBToNextEraseBlock = Math.round(driftBytesToNextEraseBlock / 1024);

    // Compute clean suggested start sector >= max(gptHeaderReservedSectors, prevEndSector+1, startSector) aligned to A
    const minCleanBase =
      prevEndSector !== null && prevEndSector + 1n > gptHeaderReservedSectors
        ? prevEndSector + 1n
        : gptHeaderReservedSectors;
    const targetMin = startSector > minCleanBase ? startSector : minCleanBase;
    const suggestedStartSectorBig =
      ((targetMin + masterAlignmentSectors - 1n) / masterAlignmentSectors) * masterAlignmentSectors;
    const suggestedStartSector = suggestedStartSectorBig.toString();

    const partIssues: NandBoundaryViolation[] = [];

    if (startSector < gptPrimaryMinSector) {
      partIssues.push({
        id: `${p.id}-gpt-primary`,
        severity: 'critical',
        scope: 'partition',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'gpt_overlap',
        title: `${partLabel}: invasión de tabla GPT primaria`,
        detail: `El sector de inicio ${startSector.toString()} se solapa con la cabecera GPT primaria (requiere >= sector ${gptPrimaryMinSector.toString()}).`,
        offendingSector: startSector.toString(),
        suggestedStartSector,
      });
    }

    if (prevEndSector !== null && startSector <= prevEndSector) {
      partIssues.push({
        id: `${p.id}-overlap`,
        severity: 'critical',
        scope: 'partition',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'gpt_overlap',
        title: `${partLabel}: solapamiento de sectores con la partición anterior`,
        detail: `Inicia en sector ${startSector.toString()}, pero la partición anterior termina en ${prevEndSector.toString()}.`,
        offendingSector: startSector.toString(),
        suggestedStartSector,
      });
    }

    if (!aligned4KCell) {
      partIssues.push({
        id: `${p.id}-cell-4k`,
        severity: 'critical',
        scope: 'partition',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'cell_4k',
        title: `${partLabel}: interrupción de celda física 4 KiB`,
        detail: `Offset ${startByte.toString()} B (sector ${startSector.toString()}) no es múltiplo de 4096 B. Provoca Read-Modify-Write doble en cada escritura de 4 KiB y dispara el WAF.`,
        offendingSector: startSector.toString(),
        offsetIntoEraseBlockKiB: Math.round(startByteOffsetInEraseBlock / 1024),
        suggestedStartSector,
      });
    } else if (!alignedNandPage) {
      partIssues.push({
        id: `${p.id}-nand-page`,
        severity: 'critical',
        scope: 'partition',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'nand_page',
        title: `${partLabel}: corte en página física NAND (${profile.pageSizeKiB.value} KiB)`,
        detail: `El offset cae a +${Math.round(Number(startByte % pageSizeBytesBig) / 1024)} KiB dentro de una página NAND de ${profile.pageSizeKiB.value} KiB, obligando a la controladora a programar dos páginas físicas.`,
        offendingSector: startSector.toString(),
        offsetIntoEraseBlockKiB: Math.round(startByteOffsetInEraseBlock / 1024),
        suggestedStartSector,
      });
    } else if (!alignedMultiPlane) {
      partIssues.push({
        id: `${p.id}-multi-plane`,
        severity: 'critical',
        scope: 'partition',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'multi_plane',
        title: `${partLabel}: frontera Multi-Plane (${Math.round(multiPlaneBytes / 1024)} KiB) interrumpida`,
        detail: `El inicio o fin desalinea el paralelismo de ${planes} planos × ${profile.pageSizeKiB.value} KiB, degradando IOPS concurrentes.`,
        offendingSector: startSector.toString(),
        offsetIntoEraseBlockKiB: Math.round(startByteOffsetInEraseBlock / 1024),
        suggestedStartSector,
      });
    }

    if (!alignedEraseBlockStart || !alignedEraseBlockEnd) {
      const offsetMiBInEB = (startByteOffsetInEraseBlock / MIB).toFixed(2);
      const endMiBInEB = (endByteOffsetInEraseBlock / MIB).toFixed(2);
      const whichBoundary =
        !alignedEraseBlockStart && !alignedEraseBlockEnd
          ? `inicio (+${offsetMiBInEB} MiB en EB #${eraseBlockIndexStart}) y fin (+${endMiBInEB} MiB)`
          : !alignedEraseBlockStart
            ? `inicio (+${offsetMiBInEB} MiB dentro del Erase Block #${eraseBlockIndexStart})`
            : `sector final (+${endMiBInEB} MiB dentro de un Erase Block de ${profile.eraseBlockMiB.value} MiB)`;
      partIssues.push({
        id: `${p.id}-erase-block`,
        severity: 'critical',
        scope: 'partition',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'erase_block',
        title: `${partLabel}: interrupción de Erase Block crítico (${profile.eraseBlockMiB.value} MiB)`,
        detail: `Corte en ${whichBoundary}. El recolector de basura (GC) deberá relocalizar bloques compartidos entre particiones, aumentando WAF y latencia p99. Faltan ${driftKiBToNextEraseBlock} KiB para la siguiente frontera limpia (sector ${suggestedStartSector}).`,
        offendingSector: !alignedEraseBlockStart ? startSector.toString() : endSector.toString(),
        offsetIntoEraseBlockKiB: Math.round(
          (!alignedEraseBlockStart ? startByteOffsetInEraseBlock : endByteOffsetInEraseBlock) / 1024
        ),
        suggestedStartSector,
      });
    }

    if (!alignedStackedPayload && stackedLayerHeaderOffsetBytes > 0n) {
      const payloadDriftKiB = Math.round(
        Number(effectivePayloadStartByte % eraseBlockBytesBig) / 1024
      );
      partIssues.push({
        id: `${p.id}-stacked-offset`,
        severity: 'critical',
        scope: 'stack',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'stacked_layer',
        title: `${partLabel}: desplazamiento acumulado del stack rompe el Erase Block`,
        detail: `El offset acumulado de cabeceras (${Math.round(Number(stackedLayerHeaderOffsetBytes) / 1024)} KiB entre RAID/LVM/LUKS2) desplaza los datos del filesystem +${payloadDriftKiB} KiB dentro de un Erase Block de ${profile.eraseBlockMiB.value} MiB. Ajusta --dataalignment / --align-payload / --data-offset a múltiplos de ${stackedAlignmentMiB} MiB.`,
        offendingSector: startSector.toString(),
        offsetIntoEraseBlockKiB: payloadDriftKiB,
      });
    }

    if (sectorCount > 0n && endExclusiveSector > usableSectors) {
      partIssues.push({
        id: `${p.id}-op-intrusion`,
        severity: 'critical',
        scope: 'partition',
        partitionId: p.id,
        partitionLabel: partLabel,
        boundaryType: 'op_intrusion',
        title: `${partLabel}: invasión de reserva OP / GPT secundaria`,
        detail: `El sector final ${endSector.toString()} invade la zona reservada de Over-Provisioning (límite útil: ${(usableSectors - 1n).toString()}).`,
        offendingSector: endSector.toString(),
      });
    }

    const partStatus: NandValidationStatus = partIssues.some((v) => v.severity === 'critical')
      ? 'critical'
      : partIssues.some((v) => v.severity === 'warning')
        ? 'warning'
        : 'ok';

    allViolations.push(...partIssues);

    const nandAudit: PartitionNandAudit = {
      status: partStatus,
      aligned4KCell,
      alignedNandPage,
      alignedMultiPlane,
      alignedEraseBlockStart,
      alignedEraseBlockEnd,
      alignedStackedPayload,
      startByteOffsetInEraseBlock,
      endByteOffsetInEraseBlock,
      eraseBlockIndexStart,
      driftKiBToNextEraseBlock,
      suggestedStartSector,
      wasAutoPaddedFromMiB,
      hasCustomStart,
      issues: partIssues,
    };

    calculatedPartitions.push({
      id: p.id,
      index: i + 1,
      name: partName,
      mountPoint: p.mountPoint.trim() || `/mnt/part${i + 1}`,
      isEfi,
      startSector: startSector.toString(),
      endSector: endSector.toString(),
      sectorCount: sectorCount.toString(),
      offsetMiB,
      sizeMiB,
      sizeGiB,
      alignmentUnits,
      alignedToA:
        startSector % masterAlignmentSectors === 0n &&
        sectorCount % masterAlignmentSectors === 0n &&
        partStatus !== 'critical',
      typeCode: getSgdiskTypeCode(isEfi, config),
      deviceNodeSuffix: getPartitionNode(config.devicePath, i + 1),
      nandAudit,
    });

    prevEndSector = endSector;
    // Advance cursor cleanly to next multiple of A after endExclusiveSector
    cursor =
      endExclusiveSector % masterAlignmentSectors === 0n
        ? endExclusiveSector
        : ((endExclusiveSector + masterAlignmentSectors - 1n) / masterAlignmentSectors) *
          masterAlignmentSectors;
  }

  // Disk-level NAND cell / LBA format & QLC OP advisories
  if (lbaSize === 512 && profile.supports4Kn.value) {
    allViolations.push({
      id: 'disk-512e-warning',
      severity: 'warning',
      scope: 'disk',
      boundaryType: 'cell_4k',
      title: 'Modo 512e activo en SSD con soporte 4Kn nativo',
      detail: `${profile.modelName} soporta formato nativo 4096 B. Operar en 512e introduce emulación LBA en el FTL y eleva el riesgo de escrituras parciales sobre celdas físicas de 4 KiB.`,
    });
  }

  if (profile.nandType.value === 'QLC' && clampedOp < 10) {
    allViolations.push({
      id: 'disk-qlc-low-op',
      severity: 'warning',
      scope: 'disk',
      boundaryType: 'erase_block',
      title: 'Over-Provisioning insuficiente para celdas QLC',
      detail: `Con solo ${clampedOp}% OP en NAND QLC (4 bits/celda), el desgaste de Erase Blocks y la latencia de garbage collection aumentan notablemente. Sube el OP al 12%–20%.`,
    });
  }

  const criticalCount = allViolations.filter((v) => v.severity === 'critical').length;
  const warningCount = allViolations.filter((v) => v.severity === 'warning').length;
  const overallStatus: NandValidationStatus =
    criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'ok';

  const anyBad4K = calculatedPartitions.some((p) => !p.nandAudit.aligned4KCell);
  const anyBadPage = calculatedPartitions.some((p) => !p.nandAudit.alignedNandPage);
  const anyBadPlane = calculatedPartitions.some((p) => !p.nandAudit.alignedMultiPlane);
  const anyBadEB = calculatedPartitions.some(
    (p) => !p.nandAudit.alignedEraseBlockStart || !p.nandAudit.alignedEraseBlockEnd
  );
  const anyBadStack = calculatedPartitions.some((p) => !p.nandAudit.alignedStackedPayload);
  const anyBadGptOrOp = allViolations.some(
    (v) => v.boundaryType === 'gpt_overlap' || v.boundaryType === 'op_intrusion'
  );

  const checkedBoundaries: NandBoundaryCheckSummary[] = [
    {
      id: 'cell_4k',
      label: 'Celda / Bloque 4K',
      sizeText: '4 KiB',
      status: anyBad4K ? 'critical' : lbaSize === 512 && profile.supports4Kn.value ? 'warning' : 'ok',
      detail: anyBad4K
        ? 'Offset rompe frontera física de 4 KiB'
        : lbaSize === 512 && profile.supports4Kn.value
          ? 'Alineado a 4 KiB pero en modo 512e'
          : '100% alineado a 4096 B',
    },
    {
      id: 'nand_page',
      label: 'Página NAND',
      sizeText: `${profile.pageSizeKiB.value} KiB`,
      status: anyBadPage ? 'critical' : 'ok',
      detail: anyBadPage
        ? `Corte detectado en página física de ${profile.pageSizeKiB.value} KiB`
        : `Sin cortes en páginas de ${profile.pageSizeKiB.value} KiB`,
    },
    {
      id: 'multi_plane',
      label: 'Stripe Multi-Plane',
      sizeText: `${Math.round(multiPlaneBytes / 1024)} KiB`,
      status: anyBadPlane ? 'critical' : 'ok',
      detail: anyBadPlane
        ? `Desalineado respecto a ${planes} planos concurrentes`
        : `Paralelismo de ${planes} planos intacto`,
    },
    {
      id: 'erase_block',
      label: 'Erase Block / Superblock',
      sizeText: `${profile.eraseBlockMiB.value} MiB`,
      status: anyBadEB ? 'critical' : profile.nandType.value === 'QLC' && clampedOp < 10 ? 'warning' : 'ok',
      detail: anyBadEB
        ? `Sector/offset interrumpe Erase Block de ${profile.eraseBlockMiB.value} MiB`
        : `Todas las fronteras caen en múltiplos exactos de ${profile.eraseBlockMiB.value} MiB`,
    },
    {
      id: 'stacked_layer',
      label: 'Stack Apilado',
      sizeText: `${stackedAlignmentMiB} MiB`,
      status: anyBadStack ? 'critical' : 'ok',
      detail: anyBadStack
        ? 'Desplazamiento acumulado RAID/LVM/LUKS2 desalinea payload'
        : stackedLayerHeaderOffsetBytes > 0n
          ? `Cabeceras (${Math.round(Number(stackedLayerHeaderOffsetBytes) / 1024)} KiB) alineadas a EB`
          : 'GPT directo sin desplazamiento de capas',
    },
    {
      id: 'gpt_op',
      label: 'GPT y Zona OP',
      sizeText: `${calcOpText(clampedOp)}`,
      status: anyBadGptOrOp ? 'critical' : 'ok',
      detail: anyBadGptOrOp
        ? 'Solapamiento GPT o invasión de reserva OP'
        : 'Tablas GPT y cola OP protegidas',
    },
  ];

  const nandValidation: NandValidationReport = {
    overallStatus,
    criticalCount,
    warningCount,
    eraseBlockBytes,
    pageSizeBytes,
    multiPlaneBytes,
    checkedBoundaries,
    violations: allViolations,
    hasCustomOffsets,
  };

  let lastEndExclusive = gptHeaderReservedSectors;
  for (const cp of calculatedPartitions) {
    const countBig = BigInt(cp.sectorCount);
    if (countBig > 0n) {
      const endExcl = BigInt(cp.startSector) + countBig;
      if (endExcl > lastEndExclusive) {
        lastEndExclusive = endExcl;
      }
    }
  }
  const unallocatedUsableSectors =
    usableSectors > lastEndExclusive ? usableSectors - lastEndExclusive : 0n;
  const unallocatedUsableGiB = Number(unallocatedUsableSectors * lbaBig) / GIB;

  // 6. Filesystem Alignment Parameters (using pre-calculated intermediate layer parameters)

  // Effective stripe unit for FS: mdadm chunk if RAID is active, otherwise effectiveOptimalIoBytes
  const fsStripeUnitBytes = config.stack.raidMdadm ? raidChunkKiB * 1024 : effectiveOptimalIoBytes;

  // Ext4: -b 4096 -E stride=(su / 4096),stripe_width=(superblock_or_stripe / 4096)
  const ext4BlockSize = 4096;
  const ext4Stride = Math.max(1, Math.round(fsStripeUnitBytes / ext4BlockSize));
  const ext4StripeWidth = config.stack.raidMdadm
    ? Math.max(ext4Stride, ext4Stride * raidDataDisks)
    : Math.max(ext4Stride, Math.round(masterAlignmentBytes / ext4BlockSize));

  // XFS: -b size=4096 -s size=LBA -d su=...,sw=...
  const xfsBlockSize = 4096;
  const xfsSectorSize = lbaSize;
  const xfsSuBytes = fsStripeUnitBytes;
  const xfsSw = config.stack.raidMdadm
    ? Math.max(1, raidDataDisks)
    : Math.max(1, Math.round(masterAlignmentBytes / xfsSuBytes));

  // ZFS: ashift=12 (4K) or ashift=13 (8K) when NAND page is 16K and QLC / WAF reduction prioritized
  const preferAshift13 =
    profile.pageSizeKiB.value >= 16 && (profile.nandType.value === 'QLC' || config.opPercent >= 12);
  const zfsAshift: 12 | 13 = preferAshift13 ? 13 : 12;
  const zfsAshiftReason = preferAshift13
    ? `ashift=13 (8 KiB) recomendado para páginas NAND de ${profile.pageSizeKiB.value} KiB (${profile.nandType.value}) priorizando menor WAF.`
    : `ashift=12 (4 KiB) óptimo para alineación 4Kn/512e con mínimo overhead de metadatos en ${profile.nandType.value} (usa ashift=13 si priorizas reducir WAF aún más en páginas de ${profile.pageSizeKiB.value} KiB).`;

  // Btrfs & F2FS
  const btrfsMountOptions = 'noatime,ssd,space_cache=v2,compress=zstd:1';
  const f2fsSegsPerSec = Math.max(1, Math.round(masterAlignmentMiB / 2)); // F2FS segment = 2 MiB
  const f2fsArgs = `-w 4096 -s ${f2fsSegsPerSec} -O extra_attr,inode_checksum,sb_checksum`;

  const layers: LayerParameters = {
    masterAlignmentBytes,
    masterAlignmentMiB,
    masterAlignmentSectors: masterAlignmentSectors.toString(),
    alignmentRationale,
    effectiveOptimalIoBytes,
    raidDataDisks,
    stackedAlignmentBytes,
    stackedAlignmentMiB,
    luksPayloadAlignSectors512,
    lvmDataAlignmentKiB,
    lvmPhysicalExtentMiB,
    raidChunkKiB,
    ext4BlockSize,
    ext4Stride,
    ext4StripeWidth,
    xfsBlockSize,
    xfsSectorSize,
    xfsSuBytes,
    xfsSw,
    zfsAshift,
    zfsAshiftReason,
    btrfsMountOptions,
    f2fsArgs,
    f2fsSegsPerSec,
  };

  // 6. Generate Reproducible Linux Bash Script & /etc/fstab lines
  const { bashScript, fstabLines } = buildBashScript(config, profile, layers, calculatedPartitions, {
    totalSectors,
    usableSectors,
    opReservedSectors,
    opActualPercent,
  });

  return {
    lbaSize,
    sectorSource,
    totalSectors: totalSectors.toString(),
    totalCapacityBytes: totalCapacityBytes.toString(),
    totalCapacityGiB,
    usableSectors: usableSectors.toString(),
    usableCapacityGiB,
    opReservedSectors: opReservedSectors.toString(),
    opReservedGiB,
    opActualPercent,
    gptHeaderReservedSectors: gptHeaderReservedSectors.toString(),
    gptHeaderReservedMiB,
    layers,
    partitions: calculatedPartitions,
    nandValidation,
    unallocatedUsableSectors: unallocatedUsableSectors.toString(),
    unallocatedUsableGiB,
    overflowError,
    bashScript,
    fstabLines,
  };
}

function calcOpText(opPct: number): string {
  return `${opPct}% OP`;
}

function buildBashScript(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  layers: LayerParameters,
  partitions: CalculatedPartition[],
  totals: {
    totalSectors: bigint;
    usableSectors: bigint;
    opReservedSectors: bigint;
    opActualPercent: number;
  }
): { bashScript: string; fstabLines: string[] } {
  const dev = sanitizeLinuxDevicePath(config.devicePath);
  const lines: string[] = [];
  const fstabLines: string[] = [];

  lines.push('#!/usr/bin/env bash');
  lines.push('# ==============================================================================');
  lines.push(`# NVMe Alignment & Geometry Optimizer — Script de aprovisionamiento Linux`);
  lines.push(`# Modelo SSD       : ${sanitizeShellComment(profile.modelName, 120)}`);
  lines.push(
    `# Controladora/NAND: ${sanitizeShellComment(profile.controller.value, 80)} · ${sanitizeShellComment(profile.nandVendor.value, 40)} ${profile.nandType.value} (${sanitizeShellComment(profile.nandLayers.value, 60)})`
  );
  lines.push(`# Formato LBA      : ${config.lbaSize} B (${config.lbaSize === 4096 ? '4Kn' : '512e'})`);
  lines.push(`# Alineación A     : ${layers.masterAlignmentMiB} MiB (${layers.masterAlignmentSectors} sectores)`);
  lines.push(`# Over-Provisioning: ${totals.opActualPercent.toFixed(2)}% sin particionar al final del disco (${totals.opReservedSectors.toString()} sectores)`);
  const tuning = resolveTuningConfig(config);
  const stackChainLabels = ['GPT'];
  if (config.stack.raidMdadm) stackChainLabels.push(`RAID${config.raidLevel}(mdadm)`);
  if (tuning.stackOrder === 'raid-lvm-luks-fs') {
    if (config.stack.lvm) stackChainLabels.push('LVM');
    if (config.stack.luks2) stackChainLabels.push('LUKS2');
  } else {
    if (config.stack.luks2) stackChainLabels.push('LUKS2');
    if (config.stack.lvm) stackChainLabels.push('LVM');
  }
  stackChainLabels.push(config.filesystem.toUpperCase());

  lines.push(`# Stack            : ${stackChainLabels.join(' => ')} (Alineación apilada: ${layers.stackedAlignmentMiB} MiB)`);
  lines.push('# Uso              : sudo bash nvme-align.sh [--dry-run] [--yes]');
  lines.push('# ==============================================================================');
  lines.push('set -euo pipefail');
  lines.push('');
  lines.push(`DEV="${dev}"`);
  lines.push('DRY_RUN=0');
  lines.push('ASSUME_YES=0');
  lines.push('');
  lines.push('for arg in "$@"; do');
  lines.push('  case "$arg" in');
  lines.push('    --dry-run) DRY_RUN=1 ;;');
  lines.push('    --yes) ASSUME_YES=1 ;;');
  lines.push('    *) echo "Opción desconocida: $arg" >&2; exit 1 ;;');
  lines.push('  esac');
  lines.push('done');
  lines.push('');
  lines.push('run() {');
  lines.push('  echo "+ $*"');
  lines.push('  if [[ "$DRY_RUN" -eq 0 ]]; then');
  lines.push('    "$@"');
  lines.push('  fi');
  lines.push('}');
  lines.push('');
  lines.push('if [[ "$EUID" -ne 0 && "$DRY_RUN" -eq 0 ]]; then');
  lines.push('  echo "Error: ejecuta este script como root (sudo) o usa --dry-run." >&2');
  lines.push('  exit 1');
  lines.push('fi');
  lines.push('');
  lines.push('echo "Dispositivo objetivo: $DEV"');
  lines.push('lsblk -o NAME,MODEL,SIZE,LOG-SEC,PHY-SEC,MOUNTPOINT "$DEV" || true');
  lines.push('if [[ "$DRY_RUN" -eq 0 && "$ASSUME_YES" -eq 0 ]]; then');
  lines.push('  read -r -p "ADVERTENCIA: Todos los datos en $DEV serán destruidos. Escribe YES para continuar: " CONFIRM');
  lines.push('  [[ "$CONFIRM" == "YES" ]] || { echo "Operación cancelada."; exit 1; }');
  lines.push('fi');
  lines.push('');

  // Step 1: NVMe 4Kn Format if requested
  if (config.lbaSize === 4096) {
    lines.push('# ------------------------------------------------------------------------------');
    lines.push('# 1. Verificar formato LBA 4Kn (4096 B) y formatear namespace NVMe');
    lines.push('# ------------------------------------------------------------------------------');
    if (profile.supports4Kn.value) {
      lines.push('# Confirma el índice exacto de LBAF con ds:12 (4096 B) en la salida de nvme id-ns:');
      lines.push('nvme id-ns -H "$DEV" | grep -E "LBA Format|lbaf|nsze" || true');
      lines.push('LBAF_4K=$(nvme id-ns "$DEV" | awk \'/ds:12/{sub(/^lbaf[[:space:]]+/, ""); print $1; exit}\')');
      lines.push('if [[ -n "${LBAF_4K:-}" ]]; then');
      lines.push('  run nvme format "$DEV" --lbaf="$LBAF_4K" --ses=1 --force');
      lines.push('  run udevadm settle');
      lines.push('else');
      lines.push('  echo "AVISO: No se detectó LBAF 4096 B (ds:12) en $DEV. Revisa nvme id-ns -H." >&2');
      lines.push('fi');
    } else {
      lines.push('# AVISO: Según especificaciones consultadas, este modelo podría NO soportar 4Kn nativo.');
      lines.push('# Verifica manualmente antes de intentar cambiar el LBA Format:');
      lines.push('nvme id-ns -H "$DEV" | grep -E "LBA Format|lbaf" || true');
      lines.push('# Si aparece un lbaf con Data Size 4096, descomenta la siguiente línea con su índice:');
      lines.push('# run nvme format "$DEV" --lbaf=1 --ses=1 --force');
    }
    lines.push('');
  } else {
    lines.push('# ------------------------------------------------------------------------------');
    lines.push('# 1. Comprobación de namespace NVMe (modo 512 B / 512e seleccionado)');
    lines.push('# ------------------------------------------------------------------------------');
    lines.push('nvme id-ns -H "$DEV" | grep -E "LBA Format|nsze|npwg|npwa" || true');
    lines.push('');
  }

  // Step 2: GPT Partitioning with sgdisk
  lines.push('# ------------------------------------------------------------------------------');
  lines.push(`# 2. Tabla GPT alineada estrictamente a A = ${layers.masterAlignmentMiB} MiB (${layers.masterAlignmentSectors} sectores)`);
  lines.push(`#    Límite superior útil: sector ${(totals.usableSectors - 1n).toString()} (OP final sin particionar)`);
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('run wipefs -a "$DEV"');
  lines.push('run sgdisk --zap-all "$DEV"');
  lines.push(`run sgdisk --set-alignment="${layers.masterAlignmentSectors}" "$DEV"`);

  for (const p of partitions) {
    if (BigInt(p.sectorCount) <= 0n) continue;
    const safeLabel = sanitizeSafeIdentifier(p.name, 24, `part${p.index}`);
    lines.push(
      `run sgdisk -n "${p.index}:${p.startSector}:${p.endSector}" -t "${p.index}:${p.typeCode}" -c "${p.index}:${safeLabel}" "$DEV"`
    );
  }
  lines.push('run partprobe "$DEV"');
  lines.push('run udevadm settle');
  lines.push('');

  // Step 3: Intermediate storage stack & Filesystem formatting
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('# 3. Capas de almacenamiento y formateo alineado a geometría NAND');
  lines.push('# ------------------------------------------------------------------------------');

  const efiParts = partitions.filter((p) => p.isEfi && BigInt(p.sectorCount) > 0n);
  const dataParts = partitions.filter((p) => !p.isEfi && BigInt(p.sectorCount) > 0n);

  for (const efi of efiParts) {
    const safeEfiName = sanitizeSafeIdentifier(efi.name, 16, `EFI${efi.index}`);
    const safeEfiMount = sanitizeMountPoint(efi.mountPoint, '/boot/efi');
    lines.push(`# Partición EFI/ESP (${sanitizeShellComment(efi.name, 40)})`);
    lines.push(`run mkfs.fat -F 32 -n "EFI" "${efi.deviceNodeSuffix}"`);
    fstabLines.push(
      `# ${safeEfiName} (${efi.deviceNodeSuffix}) — EFI System Partition\nUUID=<UUID_${safeEfiName.toUpperCase()}>  ${safeEfiMount}  vfat  umask=0077,noatime  0  2`
    );
  }
  if (efiParts.length > 0) lines.push('');

  // Determine how data partitions are wrapped by RAID / LVM / LUKS2 according to stackOrder
  const fsMountOpts = getMountOptions(config.filesystem, layers);
  const allParams = getFilesystemParameterCatalog(config.filesystem, config, profile, layers);
  const paramMap = new Map(allParams.map((p) => [p.id, p]));
  const fsParamMap = new Map(allParams.filter((p) => p.scope === 'fs').map((p) => [p.id, p]));
  const isLayerParamOn = (id: string) => {
    const p = paramMap.get(id);
    return p ? isParamEnabled(p, tuning) : false;
  };
  const layerParamVal = (id: string, fallback: string) => {
    const p = paramMap.get(id);
    return p ? getParamValue(p, tuning) : fallback;
  };

  const usedSafeNames = new Set<string>();
  const formattedBlockTargets: Array<{ safeName: string; mountPoint: string; blockTarget: string }> = [];

  for (const part of dataParts) {
    const baseSafe = sanitizeSafeIdentifier(part.name, 20, `part${part.index}`);
    let safeName = baseSafe;
    if (usedSafeNames.has(safeName)) {
      safeName = `${baseSafe.slice(0, 16)}_${part.index}`;
    }
    usedSafeNames.add(safeName);

    const safeMount = sanitizeMountPoint(part.mountPoint, `/mnt/part${part.index}`);
    let blockTarget = part.deviceNodeSuffix;

    lines.push(
      `# --- Partición #${part.index}: ${sanitizeShellComment(part.name, 40)} (${safeMount}, ${part.sizeGiB.toFixed(2)} GiB) ---`
    );

    if (config.stack.raidMdadm) {
      const mdDev = `/dev/md/${safeName}`;
      const chunkKiB = layerParamVal('raid_chunk', String(layers.raidChunkKiB));
      const dataOffsetMiB = layerParamVal('raid_data_offset', String(layers.masterAlignmentMiB));
      const bitmapFlag = isLayerParamOn('raid_bitmap') && config.raidLevel !== '0' ? ' --bitmap=internal' : '';
      lines.push(`# RAID${config.raidLevel} (mdadm) — sustituye <MIEMBROS_ADICIONALES> por las particiones hermanas alineadas a A`);
      lines.push(
        `# run mdadm --create "${mdDev}" --level=${config.raidLevel} --raid-devices=${config.raidDevices} --chunk=${chunkKiB}K --data-offset=${dataOffsetMiB}M --metadata=1.2${bitmapFlag} "${blockTarget}" <MIEMBROS_ADICIONALES>`
      );
      blockTarget = mdDev;
    }

    const emitLvm = () => {
      const vgName = `vg_${safeName}`;
      const lvName = `lv_${safeName}`;
      const pvAlign = layerParamVal('lvm_dataalignment', String(layers.lvmDataAlignmentKiB));
      const peSize = layerParamVal('lvm_pesize', String(layers.lvmPhysicalExtentMiB));
      const zeroOffsetFlag = isLayerParamOn('lvm_zero') ? ' --dataalignmentoffset 0' : '';
      lines.push(
        `run pvcreate --dataalignment ${pvAlign}k${zeroOffsetFlag} "${blockTarget}"`
      );
      lines.push(`run vgcreate --physicalextentsize ${peSize}M "${vgName}" "${blockTarget}"`);
      lines.push(`run lvcreate -l 100%FREE -n "${lvName}" "${vgName}"`);
      blockTarget = `/dev/${vgName}/${lvName}`;
    };

    const emitLuks = () => {
      const mapperName = `crypt_${safeName}`;
      const alignPayload = layerParamVal('luks_align_payload', String(layers.luksPayloadAlignSectors512));
      const noWqFlags = isLayerParamOn('luks_no_workqueue')
        ? ' --perf-no_read_workqueue --perf-no_write_workqueue'
        : '';
      const cipherFlags = isLayerParamOn('luks_cipher')
        ? (() => {
            const [cipher, keySize] = layerParamVal('luks_cipher', 'aes-xts-plain64:512').split(':');
            return ` --cipher ${cipher} --key-size ${keySize}`;
          })()
        : '';
      const discardsFlags = isLayerParamOn('luks_allow_discards') ? ' --allow-discards --persistent' : '';
      lines.push(
        `run cryptsetup luksFormat --type luks2 --sector-size ${config.lbaSize} --align-payload=${alignPayload}${cipherFlags}${noWqFlags} "${blockTarget}"`
      );
      lines.push(
        `run cryptsetup open${discardsFlags} "${blockTarget}" "${mapperName}"`
      );
      blockTarget = `/dev/mapper/${mapperName}`;
    };

    if (tuning.stackOrder === 'raid-lvm-luks-fs') {
      if (config.stack.lvm) emitLvm();
      if (config.stack.luks2) emitLuks();
    } else {
      if (config.stack.luks2) emitLuks();
      if (config.stack.lvm) emitLvm();
    }

    // Filesystem creation honoring all recommended + selected optional mkfs flags (reusing precomputed catalog)
    const mkfsCmd = buildMkfsCommandForPartition(
      config,
      profile,
      layers,
      safeName,
      safeMount,
      blockTarget,
      { tuning, paramMap: fsParamMap }
    );
    lines.push(`run ${mkfsCmd}`);

    formattedBlockTargets.push({ safeName, mountPoint: safeMount, blockTarget });

    if (config.filesystem === 'xfs') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${safeMount}  xfs  ${fsMountOpts}  0  0`);
    } else if (config.filesystem === 'ext4') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${safeMount}  ext4  ${fsMountOpts}  0  1`);
    } else if (config.filesystem === 'btrfs') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${safeMount}  btrfs  ${fsMountOpts}  0  0`);
    } else if (config.filesystem === 'f2fs') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${safeMount}  f2fs  ${fsMountOpts}  0  0`);
    } else if (config.filesystem === 'zfs') {
      fstabLines.push(
        `# ZFS gestiona el montaje automáticamente (zpool_${safeName} -> ${safeMount}); programa zpool trim periódico`
      );
    }
    lines.push('');
  }

  // Optional Section: Para Sibaritas post-tuning commands
  if (tuning.includeSibaritasInScript && formattedBlockTargets.length > 0) {
    lines.push('# ------------------------------------------------------------------------------');
    lines.push('# 3B. Ajustes avanzados "Para sibaritas" (post-formateo y mantenimiento)');
    lines.push('# ------------------------------------------------------------------------------');
    if (config.filesystem === 'ext4') {
      for (const t of formattedBlockTargets) {
        const reservePct = t.mountPoint === '/' ? 1 : 0;
        lines.push(`run tune2fs -c 0 -i 0 -m ${reservePct} -e remount-ro "${t.blockTarget}"`);
      }
      if (config.stack.lvm) {
        lines.push('run systemctl enable --now e2scrub_all.timer');
      }
    } else if (config.filesystem === 'xfs') {
      lines.push('run systemctl enable --now xfs_scrub_all.timer || true');
    } else if (config.filesystem === 'zfs') {
      for (const t of formattedBlockTargets) {
        lines.push(`run systemctl enable --now "zfs-scrub-monthly@zpool_${t.safeName}.timer" || true`);
      }
    } else if (config.filesystem === 'btrfs') {
      lines.push('# Programa scrub mensual en Btrfs (ej. systemd timer btrfs-scrub@.timer)');
    }
    if (config.stack.lvm) {
      lines.push('# Recuerda habilitar issue_discards = 1 en /etc/lvm/lvm.conf para propagar fstrim');
    }
    lines.push('');
  }

  // Step 4: fstab & periodic fstrim
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('# 4. Opciones de montaje /etc/fstab recomendadas (SIN discard continuo)');
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('cat <<\'EOF\'');
  lines.push('# Añade a /etc/fstab sustituyendo <UUID_*> por los valores de `blkid`:');
  for (const entry of fstabLines) {
    lines.push(entry);
  }
  lines.push('EOF');
  lines.push('');
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('# 5. Habilitar TRIM periódico semanal (evita picos de latencia y reduce WAF)');
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('run systemctl enable --now fstrim.timer');
  if (config.filesystem === 'zfs') {
    lines.push('# Para ZFS, programa `zpool trim <pool>` semanalmente vía cron o systemd timer.');
  }

  // Section 6: Persistent udev rules & sysctl NVMe kernel tuning (always generated for production readiness)
  const xtune = buildXtuneBundle(tuning.xtuneProfile, config, profile);
  lines.push('');
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('# 6. Reglas udev (/etc/udev/rules.d/) y parámetros sysctl NVMe (/etc/sysctl.d/)');
  lines.push('# ------------------------------------------------------------------------------');
  lines.push('if [[ "$DRY_RUN" -eq 0 ]]; then');
  lines.push('  cat <<\'EOF\' > /etc/sysctl.d/99-nvme-xtune.conf');
  lines.push(xtune.sysctlFileContent);
  lines.push('EOF');
  lines.push('  cat <<\'EOF\' > /etc/udev/rules.d/60-nvme-xtune.rules');
  lines.push(xtune.udevFileContent);
  lines.push('EOF');
  lines.push('else');
  lines.push('  echo "+ [dry-run] Escribiría /etc/sysctl.d/99-nvme-xtune.conf y /etc/udev/rules.d/60-nvme-xtune.rules"');
  lines.push('fi');
  lines.push('run sysctl --system');
  lines.push('run udevadm control --reload-rules');
  lines.push('run udevadm trigger --subsystem-match=block');

  // Section 7: Automated Post-Deployment Verification Suite
  lines.push('');
  lines.push(buildPostDeployVerificationScript(config, profile, layers));
  lines.push('echo "Aprovisionamiento NVMe y verificación post-despliegue completados."');

  return {
    bashScript: lines.join('\n'),
    fstabLines,
  };
}

export function buildNvmeKernelTuningBundle(
  config: OptimizerConfig,
  profile: SsdHardwareProfile
) {
  const tuning = resolveTuningConfig(config);
  return buildXtuneBundle(tuning.xtuneProfile, config, profile);
}

export function buildPostDeployVerificationScript(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  layers: LayerParameters
): string {
  const dev = sanitizeLinuxDevicePath(config.devicePath);
  const devBase = dev.replace(/^\/dev\//, '');
  const masterASectors = layers.masterAlignmentSectors;
  const targetLba = config.lbaSize;

  return [
    '# ------------------------------------------------------------------------------',
    '# 7. Verificación post-despliegue (alineación A, scheduler NVMe, fstrim y SMART)',
    '# ------------------------------------------------------------------------------',
    'verify_post_deploy() {',
    '  echo ""',
    '  echo "=== AUDITORÍA POST-DESPLIEGUE NVMe ==="',
    '  lsblk -b -o NAME,TYPE,START,SIZE,LOG-SEC,PHY-SEC,OPT-IO,ALIGNMENT,MOUNTPOINT "$DEV" || true',
    '',
    '  # 7.1 Verificar sector lógico activo',
    '  ACTIVE_LBA=$(blockdev --getss "$DEV" 2>/dev/null || echo "0")',
    `  if [[ "$ACTIVE_LBA" -eq ${targetLba} ]]; then`,
    `    echo "[OK] Sector lógico activo coincide con objetivo (${targetLba} B)"`,
    '  else',
    `    echo "[AVISO] Sector lógico activo ($ACTIVE_LBA B) difiere del objetivo (${targetLba} B)"`,
    '  fi',
    '',
    `  # 7.2 Verificar que todas las particiones arrancan en múltiplo exacto de A=${layers.masterAlignmentMiB} MiB (${masterASectors} sect.)`,
    `  lsblk -nr -o NAME,TYPE,START "$DEV" | awk -v align="${masterASectors}" '`,
    '    $2 == "part" {',
    '      rem = $3 % align;',
    '      if (rem == 0) printf "[OK]   /dev/%s inicio=%s (múltiplo exacto de %s sectores)\\n", $1, $3, align;',
    '      else printf "[FAIL] /dev/%s inicio=%s DESALINEADA (resto=%s sectores)\\n", $1, $3, rem;',
    '    }',
    "  '",
    '',
    '  # 7.3 Verificar scheduler de cola NVMe (debe ser none en blk-mq)',
    `  SCHED_FILE="/sys/block/${devBase}/queue/scheduler"`,
    '  if [[ -r "$SCHED_FILE" ]]; then',
    '    echo "[INFO] I/O Scheduler NVMe: $(cat "$SCHED_FILE")"',
    '  fi',
    '',
    '  # 7.4 Verificar temporizador fstrim y errores SMART iniciales',
    '  systemctl is-active --quiet fstrim.timer && echo "[OK] fstrim.timer activo" || echo "[AVISO] fstrim.timer inactivo"',
    '  if command -v nvme >/dev/null 2>&1; then',
    '    nvme smart-log "$DEV" | grep -E "temperature|available_spare|percentage_used|media_errors" || true',
    '  fi',
    `  echo "=== Fin auditoría (${sanitizeShellComment(profile.modelName, 60)}) ==="`,
    '}',
    'if [[ "$DRY_RUN" -eq 0 ]]; then verify_post_deploy; else echo "+ [dry-run] Ejecutaría verify_post_deploy sobre $DEV"; fi',
  ].join('\n');
}

function getMountOptions(fs: OptimizerConfig['filesystem'], layers: LayerParameters): string {
  switch (fs) {
    case 'xfs':
      return 'defaults,noatime,nodiratime,logbufs=8,logbsize=256k';
    case 'ext4':
      return 'defaults,noatime,nodiratime,commit=30';
    case 'btrfs':
      return layers.btrfsMountOptions;
    case 'f2fs':
      return 'defaults,noatime,nodiratime,inline_xattr,inline_data';
    case 'zfs':
      return 'atime=off,compression=lz4,xattr=sa';
  }
}

export function formatNumber(n: number | bigint | string, decimals = 0): string {
  if (typeof n === 'bigint') {
    return n.toLocaleString('es-ES');
  }
  if (typeof n === 'string') {
    try {
      return BigInt(n).toLocaleString('es-ES');
    } catch {
      return n;
    }
  }
  return n.toLocaleString('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
