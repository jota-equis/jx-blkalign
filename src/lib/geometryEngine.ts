import type {
  CalculatedPartition,
  GeometryCalculationResult,
  LayerParameters,
  OptimizerConfig,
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

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const MIB_BIG = 1048576n;

function nextPowerOfTwo(n: number): number {
  if (n <= 1) return 1;
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

function parsePositiveInt(raw: string): number | null {
  const cleaned = raw.replace(/[^\d]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function parsePositiveBigInt(raw: string): bigint | null {
  const cleaned = raw.replace(/[^\d]/g, '');
  if (!cleaned) return null;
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
function idemaSectors512(gb: number): bigint {
  const safeGb = Math.max(64, Math.round(gb));
  return 97696368n + 1953504n * BigInt(safeGb - 50);
}

/**
 * Determines the partition device path suffix for Linux NVMe devices vs standard sdX.
 * e.g. /dev/nvme0n1 -> /dev/nvme0n1p1
 */
function getPartitionNode(devicePath: string, index: number): string {
  const clean = devicePath.trim() || '/dev/nvme0n1';
  const endsWithDigit = /\d$/.test(clean);
  return `${clean}${endsWithDigit ? 'p' : ''}${index}`;
}

function gcd(a: number, b: number): number {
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
  if (a <= 0 || b <= 0) return Math.max(a, b, 1);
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
  const maxSafeUsable = ((totalSectors - gptBackupReserve) / masterAlignmentSectors) * masterAlignmentSectors;
  if (usableSectors > maxSafeUsable) {
    usableSectors = maxSafeUsable;
  }
  if (usableSectors < masterAlignmentSectors * 2n) {
    usableSectors = masterAlignmentSectors * 2n;
  }

  const opReservedSectors = totalSectors - usableSectors;
  const totalCapacityBytes = totalSectors * lbaBig;
  const totalCapacityGiB = Number(totalCapacityBytes) / GIB;
  const usableCapacityGiB = Number(usableSectors * lbaBig) / GIB;
  const opReservedGiB = Number(opReservedSectors * lbaBig) / GIB;
  const opActualPercent =
    totalSectors > 0n ? (Number(opReservedSectors) / Number(totalSectors)) * 100 : clampedOp;

  // 4. Exact Partition Table Calculation
  // Start partition 1 at exactly 1 * A_sectors (always >= 1 MiB, safely past primary GPT header)
  const gptHeaderReservedSectors = masterAlignmentSectors;
  const gptHeaderReservedMiB = masterAlignmentMiB;

  let cursor = gptHeaderReservedSectors;
  const calculatedPartitions: CalculatedPartition[] = [];
  let overflowError: string | null = null;

  // Pre-calculate fixed partition requirements to handle 'remaining' cleanly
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
    let sectorCount: bigint;

    if (p.unit === 'remaining') {
      const available = usableSectors - cursor - fixedSectorsAfterRemaining;
      if (available < masterAlignmentSectors) {
        overflowError = `Sin espacio útil suficiente para la partición "${p.name || `#${i + 1}`}". Reduce el tamaño de las particiones fijas o el porcentaje de OP.`;
        sectorCount = 0n;
      } else {
        // Already exact multiple of A_sectors because usableSectors, cursor, and fixedSectorsAfterRemaining are multiples of A
        sectorCount = (available / masterAlignmentSectors) * masterAlignmentSectors;
      }
    } else {
      const sizeMiB =
        p.unit === 'GiB' ? Math.max(1, p.sizeValue * 1024) : Math.max(1, p.sizeValue);
      const reqBytes = BigInt(Math.round(sizeMiB)) * MIB_BIG;
      const reqSectors = (reqBytes + lbaBig - 1n) / lbaBig;
      const alignedCount =
        ((reqSectors + masterAlignmentSectors - 1n) / masterAlignmentSectors) * masterAlignmentSectors;
      sectorCount = alignedCount >= masterAlignmentSectors ? alignedCount : masterAlignmentSectors;
    }

    const startSector = cursor;
    const endSector = sectorCount > 0n ? startSector + sectorCount - 1n : startSector;

    if (sectorCount > 0n && startSector + sectorCount > usableSectors) {
      overflowError = `Las particiones superan el límite superior útil (${usableSectors.toString()} sectores tras ${clampedOp}% OP). Ajusta los tamaños o reduce el OP.`;
    }

    const offsetMiB = Number((startSector * lbaBig) / MIB_BIG);
    const sizeMiB = Number((sectorCount * lbaBig) / MIB_BIG);
    const sizeGiB = sizeMiB / 1024;
    const alignmentUnits = Number(sectorCount / masterAlignmentSectors);
    const isEfi = Boolean(p.isEfi || p.mountPoint.trim() === '/boot/efi');

    calculatedPartitions.push({
      id: p.id,
      index: i + 1,
      name: p.name.trim() || `part${i + 1}`,
      mountPoint: p.mountPoint.trim() || `/mnt/part${i + 1}`,
      isEfi,
      startSector: startSector.toString(),
      endSector: endSector.toString(),
      sectorCount: sectorCount.toString(),
      offsetMiB,
      sizeMiB,
      sizeGiB,
      alignmentUnits,
      alignedToA: startSector % masterAlignmentSectors === 0n && sectorCount % masterAlignmentSectors === 0n,
      typeCode: getSgdiskTypeCode(isEfi, config),
      deviceNodeSuffix: getPartitionNode(config.devicePath, i + 1),
    });

    cursor += sectorCount;
  }

  const unallocatedUsableSectors = usableSectors > cursor ? usableSectors - cursor : 0n;
  const unallocatedUsableGiB = Number(unallocatedUsableSectors * lbaBig) / GIB;

  // 5. Intermediate Layers & Filesystem Alignment Parameters
  // Effective optimal_io_size: user override -> npwa/npwg -> physical multi-plane write stripe (clamped 64 KiB .. 1024 KiB)
  const inferredOptIo = nextPowerOfTwo(
    Math.min(1024 * 1024, Math.max(64 * 1024, pageSizeBytes * planes))
  );
  const rawOptIo = userOptIo || npwaBytes || npwgBytes || inferredOptIo;
  // Ensure effectiveOptimalIoBytes is at least 4096 B and power-of-2 aligned up to masterAlignmentBytes
  const effectiveOptimalIoBytes = Math.min(
    masterAlignmentBytes,
    Math.max(4096, nextPowerOfTwo(rawOptIo))
  );

  // RAID (mdadm): chunk size multiple of optimal_io_size (typically 128K - 512K)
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

  // Stacked alignment: LCM of Master Alignment A and full RAID stripe (chunk * N_data), capped at 64 MiB
  const raidStripeBytes = config.stack.raidMdadm ? raidChunkKiB * 1024 * raidDataDisks : masterAlignmentBytes;
  const stackedAlignmentBytes = Math.min(64 * MIB, Math.max(masterAlignmentBytes, lcm(masterAlignmentBytes, raidStripeBytes)));
  const stackedAlignmentMiB = Math.max(1, Math.round(stackedAlignmentBytes / MIB));

  // LUKS2: --align-payload in 512-byte sectors equivalent to stackedAlignment (or opt_io if larger)
  const luksAlignBytes = Math.max(stackedAlignmentBytes, effectiveOptimalIoBytes);
  const luksPayloadAlignSectors512 = Math.round(luksAlignBytes / 512);

  // LVM: pvcreate --dataalignment multiple of optimal_io_size, RAID stripe, and A (in KiB)
  const lvmDataAlignmentKiB = Math.max(1024, Math.round(stackedAlignmentBytes / 1024));
  const lvmPhysicalExtentMiB = Math.min(64, Math.max(4, nextPowerOfTwo(stackedAlignmentMiB)));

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
    unallocatedUsableSectors: unallocatedUsableSectors.toString(),
    unallocatedUsableGiB,
    overflowError,
    bashScript,
    fstabLines,
  };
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
  const dev = config.devicePath.trim() || '/dev/nvme0n1';
  const lines: string[] = [];
  const fstabLines: string[] = [];

  lines.push('#!/usr/bin/env bash');
  lines.push('# ==============================================================================');
  lines.push(`# NVMe Alignment & Geometry Optimizer — Script de aprovisionamiento Linux`);
  lines.push(`# Modelo SSD       : ${profile.modelName}`);
  lines.push(`# Controladora/NAND: ${profile.controller.value} · ${profile.nandVendor.value} ${profile.nandType.value} (${profile.nandLayers.value})`);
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
    const safeLabel = p.name.replace(/[^a-zA-Z0-9._-]/g, '_');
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
    lines.push(`# Partición EFI/ESP (${efi.name})`);
    lines.push(`run mkfs.fat -F 32 -n "EFI" "${efi.deviceNodeSuffix}"`);
    fstabLines.push(
      `# ${efi.name} (${efi.deviceNodeSuffix}) — EFI System Partition\nUUID=<UUID_${efi.name.toUpperCase()}>  ${efi.mountPoint}  vfat  umask=0077,noatime  0  2`
    );
  }
  if (efiParts.length > 0) lines.push('');

  // Determine how data partitions are wrapped by RAID / LVM / LUKS2 according to stackOrder
  const fsMountOpts = getMountOptions(config.filesystem, layers);
  const allParams = getFilesystemParameterCatalog(config.filesystem, config, profile, layers);
  const paramMap = new Map(allParams.map((p) => [p.id, p]));
  const isLayerParamOn = (id: string) => {
    const p = paramMap.get(id);
    return p ? isParamEnabled(p, tuning) : false;
  };
  const layerParamVal = (id: string, fallback: string) => {
    const p = paramMap.get(id);
    return p ? getParamValue(p, tuning) : fallback;
  };

  const formattedBlockTargets: Array<{ safeName: string; mountPoint: string; blockTarget: string }> = [];

  for (const part of dataParts) {
    const safeName = part.name.replace(/[^a-zA-Z0-9_]/g, '_');
    let blockTarget = part.deviceNodeSuffix;

    lines.push(`# --- Partición #${part.index}: ${part.name} (${part.mountPoint}, ${part.sizeGiB.toFixed(2)} GiB) ---`);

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

    // Filesystem creation honoring all recommended + selected optional mkfs flags
    const mkfsCmd = buildMkfsCommandForPartition(
      config,
      profile,
      layers,
      safeName,
      part.mountPoint,
      blockTarget
    );
    lines.push(`run ${mkfsCmd}`);

    formattedBlockTargets.push({ safeName, mountPoint: part.mountPoint, blockTarget });

    if (config.filesystem === 'xfs') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${part.mountPoint}  xfs  ${fsMountOpts}  0  0`);
    } else if (config.filesystem === 'ext4') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${part.mountPoint}  ext4  ${fsMountOpts}  0  1`);
    } else if (config.filesystem === 'btrfs') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${part.mountPoint}  btrfs  ${fsMountOpts}  0  0`);
    } else if (config.filesystem === 'f2fs') {
      fstabLines.push(`UUID=<UUID_${safeName.toUpperCase()}>  ${part.mountPoint}  f2fs  ${fsMountOpts}  0  0`);
    } else if (config.filesystem === 'zfs') {
      fstabLines.push(
        `# ZFS gestiona el montaje automáticamente (zpool_${safeName} -> ${part.mountPoint}); programa zpool trim periódico`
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

  // Optional Section: xTune /etc/sysctl.d/ + /etc/udev/rules.d/
  if (tuning.includeXtuneInScript) {
    const xtune = buildXtuneBundle(tuning.xtuneProfile, config, profile);
    lines.push('');
    lines.push('# ------------------------------------------------------------------------------');
    lines.push('# 6. xTune — Ajustes de kernel (/etc/sysctl.d/) y colas NVMe (udev)');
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
  }

  lines.push('echo "Aprovisionamiento NVMe completado."');

  return {
    bashScript: lines.join('\n'),
    fstabLines,
  };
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
