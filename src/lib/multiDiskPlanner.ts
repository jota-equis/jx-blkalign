import type {
  FilesystemType,
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import { sanitizeShellComment } from './sanitize';

export type MultiDiskTopology =
  | 'mdadm_raid0'
  | 'mdadm_raid1'
  | 'mdadm_raid5'
  | 'mdadm_raid6'
  | 'mdadm_raid10'
  | 'zfs_mirror'
  | 'zfs_raidz1'
  | 'zfs_raidz2';

export interface MultiDiskPlanInput {
  driveCount: number;
  hotSpares: number;
  topology: MultiDiskTopology;
  chunkKiB: number;
  perDiskOpPercent: number;
  filesystem: FilesystemType;
  mountPoint: string;
}

export interface MultiDiskPlanResult {
  topologyLabel: string;
  engine: 'mdadm' | 'zfs';
  totalDrives: number;
  activeDrives: number;
  hotSpares: number;
  dataDrivesEquivalent: number;
  parityDrivesEquivalent: number;
  faultToleranceDrives: number;
  rawTotalTiB: number;
  opReservedTotalTiB: number;
  parityOverheadTiB: number;
  usableNetTiB: number;
  efficiencyPercent: number;
  alignedChunkKiB: number;
  fullStripeBytes: number;
  fullStripeKiB: number;
  ext4Stride: number;
  ext4StripeWidth: number;
  xfsSuBytes: number;
  xfsSw: number;
  zfsAshift: 12 | 13;
  estimatedSeqReadGBs: number;
  estimatedSeqWriteGBs: number;
  estimatedRand4kReadKIOPS: number;
  estimatedRand4kWriteKIOPS: number;
  aggregateTbwPB: number;
  writePenaltyFactor: number;
  warnings: string[];
  bashScript: string;
}

export function getTopologyMinDrives(topology: MultiDiskTopology): number {
  switch (topology) {
    case 'mdadm_raid0':
    case 'mdadm_raid1':
    case 'zfs_mirror':
      return 2;
    case 'mdadm_raid5':
    case 'zfs_raidz1':
      return 3;
    case 'mdadm_raid6':
    case 'mdadm_raid10':
    case 'zfs_raidz2':
      return 4;
  }
}

export function calculateMultiDiskPlan(
  input: MultiDiskPlanInput,
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
): MultiDiskPlanResult {
  const minActive = getTopologyMinDrives(input.topology);
  const hotSpares = Math.max(0, Math.min(2, Math.floor(input.hotSpares)));
  let activeDrives = Math.max(minActive, Math.min(24, Math.floor(input.driveCount)));
  if ((input.topology === 'mdadm_raid10' || input.topology === 'zfs_mirror') && activeDrives % 2 !== 0) {
    activeDrives += 1;
  }
  const totalDrives = activeDrives + hotSpares;

  const perDiskRawTiB = calc.totalCapacityGiB / 1024;
  const clampedOp = Math.max(0, Math.min(30, input.perDiskOpPercent));
  const perDiskUsableTiB = perDiskRawTiB * (1 - clampedOp / 100);

  let topologyLabel = '';
  let engine: 'mdadm' | 'zfs' = 'mdadm';
  let dataDrivesEquivalent = activeDrives;
  let faultToleranceDrives = 0;
  let writePenaltyFactor = 1;

  switch (input.topology) {
    case 'mdadm_raid0':
      topologyLabel = 'mdadm RAID 0 (Striping puro)';
      engine = 'mdadm';
      dataDrivesEquivalent = activeDrives;
      faultToleranceDrives = 0;
      writePenaltyFactor = 1.0;
      break;
    case 'mdadm_raid1':
      topologyLabel = 'mdadm RAID 1 (Espejo)';
      engine = 'mdadm';
      dataDrivesEquivalent = 1;
      faultToleranceDrives = activeDrives - 1;
      writePenaltyFactor = activeDrives;
      break;
    case 'mdadm_raid5':
      topologyLabel = 'mdadm RAID 5 (Paridad simple)';
      engine = 'mdadm';
      dataDrivesEquivalent = activeDrives - 1;
      faultToleranceDrives = 1;
      writePenaltyFactor = 4.0;
      break;
    case 'mdadm_raid6':
      topologyLabel = 'mdadm RAID 6 (Doble paridad)';
      engine = 'mdadm';
      dataDrivesEquivalent = activeDrives - 2;
      faultToleranceDrives = 2;
      writePenaltyFactor = 6.0;
      break;
    case 'mdadm_raid10':
      topologyLabel = 'mdadm RAID 10 (Striped Mirrors)';
      engine = 'mdadm';
      dataDrivesEquivalent = activeDrives / 2;
      faultToleranceDrives = 1; // guaranteed 1 per mirror pair
      writePenaltyFactor = 2.0;
      break;
    case 'zfs_mirror':
      topologyLabel = 'ZFS Striped Mirrors (vdevs de 2 discos)';
      engine = 'zfs';
      dataDrivesEquivalent = activeDrives / 2;
      faultToleranceDrives = 1;
      writePenaltyFactor = 2.0;
      break;
    case 'zfs_raidz1':
      topologyLabel = 'ZFS RAIDZ1 (Paridad simple CoW)';
      engine = 'zfs';
      dataDrivesEquivalent = activeDrives - 1;
      faultToleranceDrives = 1;
      writePenaltyFactor = 1.35;
      break;
    case 'zfs_raidz2':
      topologyLabel = 'ZFS RAIDZ2 (Doble paridad CoW)';
      engine = 'zfs';
      dataDrivesEquivalent = activeDrives - 2;
      faultToleranceDrives = 2;
      writePenaltyFactor = 1.6;
      break;
  }

  const parityDrivesEquivalent = activeDrives - dataDrivesEquivalent;
  const rawTotalTiB = perDiskRawTiB * totalDrives;
  const opReservedTotalTiB = perDiskRawTiB * (clampedOp / 100) * activeDrives;
  const spareCapacityTiB = perDiskRawTiB * hotSpares;
  const parityOverheadTiB = perDiskUsableTiB * parityDrivesEquivalent + spareCapacityTiB;
  const usableNetTiB = perDiskUsableTiB * dataDrivesEquivalent;
  const efficiencyPercent = rawTotalTiB > 0 ? (usableNetTiB / rawTotalTiB) * 100 : 0;

  // Align chunk to effectiveOptimalIoBytes (min 64 KiB, power of 2)
  const minChunkKiB = Math.max(64, Math.round(calc.layers.effectiveOptimalIoBytes / 1024));
  const alignedChunkKiB = Math.max(minChunkKiB, input.chunkKiB);
  const fullStripeKiB = alignedChunkKiB * Math.max(1, dataDrivesEquivalent);
  const fullStripeBytes = fullStripeKiB * 1024;

  const ext4Stride = Math.max(1, Math.round((alignedChunkKiB * 1024) / 4096));
  const ext4StripeWidth = ext4Stride * Math.max(1, dataDrivesEquivalent);
  const xfsSuBytes = alignedChunkKiB * 1024;
  const xfsSw = Math.max(1, dataDrivesEquivalent);
  const zfsAshift = calc.layers.zfsAshift;

  // Analytical throughput/IOPS scaling grounded in active SSD hardware profile
  const singleSeqReadGBs = profile.nandChannels.value >= 8 ? 6.8 : 4.2;
  const singleSeqWriteGBs = profile.nandChannels.value >= 8 ? 5.6 : 3.4;
  const singleRandReadKIOPS = profile.hasDram.value ? 820 : 540;
  const singleRandWriteKIOPS = profile.hasDram.value ? 620 : 340;
  const lbaBonus = config.lbaSize === 4096 ? 1.07 : 1.0;

  // Cap PCIe/CPU bus scaling gracefully for realistic enterprise projections
  const readScale = Math.min(activeDrives * 0.88, 12);
  const writeScale = Math.min((dataDrivesEquivalent / Math.max(1, Math.sqrt(writePenaltyFactor))) * 0.9, 9);

  const estimatedSeqReadGBs = Number((singleSeqReadGBs * Math.min(activeDrives * 0.82, 8)).toFixed(1));
  const estimatedSeqWriteGBs = Number(
    (singleSeqWriteGBs * Math.min(dataDrivesEquivalent * 0.78, 6.5) * (engine === 'mdadm' && writePenaltyFactor >= 4 ? 0.72 : 1)).toFixed(1)
  );
  const estimatedRand4kReadKIOPS = Math.round(singleRandReadKIOPS * readScale * lbaBonus);
  const estimatedRand4kWriteKIOPS = Math.round(singleRandWriteKIOPS * writeScale * lbaBonus);

  const aggregateTbwPB = Number(((Math.max(100, profile.tbw.value || 600) * activeDrives) / 1000).toFixed(2));

  const warnings: string[] = [];
  if (input.topology === 'mdadm_raid0') {
    warnings.push('RAID 0 carece de redundancia: el fallo de un único NVMe destruye todo el volumen.');
  }
  if ((input.topology === 'mdadm_raid5' || input.topology === 'mdadm_raid6') && profile.nandType.value === 'QLC') {
    warnings.push('RAID5/6 con paridad mdadm amplifica escrituras (WAF alto) sobre celdas QLC. Considera ZFS RAIDZ2 o RAID10.');
  }
  if (activeDrives >= 8 && (input.topology === 'mdadm_raid5' || input.topology === 'zfs_raidz1')) {
    warnings.push(`Con ${activeDrives} discos activos, paridad simple tiene mayor riesgo durante rebuild. Valora RAID6 o RAIDZ2.`);
  }
  if (clampedOp < 7) {
    warnings.push('Over-Provisioning por disco inferior al 7%: incrementa riesgo de latencia p99 durante reconstrucciones RAID.');
  }

  // Build multi-disk server Bash script
  const memberDevices = Array.from({ length: activeDrives }, (_, idx) => `/dev/nvme${idx}n1`);
  const spareDevices = Array.from({ length: hotSpares }, (_, idx) => `/dev/nvme${activeDrives + idx}n1`);
  const allDevices = [...memberDevices, ...spareDevices];
  const partSuffix = 'p1';
  const masterASectors = calc.layers.masterAlignmentSectors;
  const masterAMiB = calc.layers.masterAlignmentMiB;
  const usableEndSector = (BigInt(calc.usableSectors) - 1n).toString();
  const safeMount = input.mountPoint.startsWith('/') ? input.mountPoint : '/mnt/nvme_array';

  const lines: string[] = [
    '#!/usr/bin/env bash',
    '# ==============================================================================',
    `# NVMe Multi-Disk Server Planner — ${sanitizeShellComment(topologyLabel, 80)}`,
    `# Modelo base : ${sanitizeShellComment(profile.modelName, 80)} x ${totalDrives} (${activeDrives} activos + ${hotSpares} spares)`,
    `# Alineación A: ${masterAMiB} MiB (${masterASectors} sectores) · Chunk: ${alignedChunkKiB} KiB · OP/disco: ${clampedOp}%`,
    `# Capacidad   : ${usableNetTiB.toFixed(2)} TiB útiles de ${rawTotalTiB.toFixed(2)} TiB brutos (${efficiencyPercent.toFixed(1)}%)`,
    '# ==============================================================================',
    'set -euo pipefail',
    '',
    `ACTIVE_DISKS=(${memberDevices.map((d) => `"${d}"`).join(' ')})`,
    `SPARE_DISKS=(${spareDevices.map((d) => `"${d}"`).join(' ')})`,
    `ALL_DISKS=(${allDevices.map((d) => `"${d}"`).join(' ')})`,
    'DRY_RUN=1 # Cambia a 0 o pasa --apply tras verificar los nombres de dispositivo',
    '[[ "${1:-}" == "--apply" ]] && DRY_RUN=0',
    '',
    'run() { echo "+ $*"; [[ "$DRY_RUN" -eq 0 ]] && "$@"; }',
    '',
    '# 1. Preparar tabla GPT idéntica y alineada a A en todos los NVMe (reservando cola OP)',
    'for d in "${ALL_DISKS[@]}"; do',
    '  run wipefs -a "$d"',
    '  run sgdisk --zap-all "$d"',
    `  run sgdisk --set-alignment="${masterASectors}" "$d"`,
    `  run sgdisk -n "1:${masterASectors}:${usableEndSector}" -t "1:${engine === 'zfs' ? 'BF00' : 'FD00'}" -c "1:nvme_member" "$d"`,
    '  run partprobe "$d"',
    'done',
    'run udevadm settle',
    '',
  ];

  if (engine === 'mdadm') {
    const raidNum = input.topology.replace('mdadm_raid', '');
    const activeParts = memberDevices.map((d) => `"${d}${partSuffix}"`).join(' ');
    const spareFlag =
      spareDevices.length > 0
        ? ` --spare-devices=${spareDevices.length} ${spareDevices.map((d) => `"${d}${partSuffix}"`).join(' ')}`
        : '';
    const bitmap = raidNum !== '0' ? ' --bitmap=internal' : '';

    lines.push(`# 2. Crear array mdadm RAID${raidNum} con data-offset alineado a A=${masterAMiB} MiB`);
    lines.push(
      `run mdadm --create /dev/md/nvme_pool --level=${raidNum} --raid-devices=${activeDrives} --chunk=${alignedChunkKiB}K --data-offset=${masterAMiB}M --metadata=1.2${bitmap} ${activeParts}${spareFlag}`
    );
    lines.push('');
    lines.push(`# 3. Formatear sistema de archivos (${input.filesystem.toUpperCase()}) alineado al stripe del array`);
    if (input.filesystem === 'xfs') {
      lines.push(
        `run mkfs.xfs -f -b size=4096 -s size=${config.lbaSize} -d su=${xfsSuBytes},sw=${xfsSw} -L nvme_pool /dev/md/nvme_pool`
      );
    } else if (input.filesystem === 'ext4') {
      lines.push(
        `run mkfs.ext4 -F -b 4096 -E stride=${ext4Stride},stripe_width=${ext4StripeWidth},lazy_itable_init=0,lazy_journal_init=0 -L nvme_pool /dev/md/nvme_pool`
      );
    } else if (input.filesystem === 'btrfs') {
      lines.push('run mkfs.btrfs -f -L nvme_pool /dev/md/nvme_pool');
    } else {
      lines.push(`run mkfs.xfs -f -b size=4096 -s size=${config.lbaSize} -d su=${xfsSuBytes},sw=${xfsSw} -L nvme_pool /dev/md/nvme_pool`);
    }
    lines.push(`run mkdir -p "${safeMount}"`);
    lines.push('# Guarda la configuración de mdadm y verifica alineación:');
    lines.push('run mdadm --detail --scan');
    lines.push('cat /proc/mdstat');
  } else {
    lines.push(`# 2. Crear pool ZFS (${topologyLabel}) con ashift=${zfsAshift} y compresión LZ4`);
    let vdevSpec = '';
    if (input.topology === 'zfs_mirror') {
      const pairs: string[] = [];
      for (let i = 0; i < memberDevices.length; i += 2) {
        pairs.push(`mirror "${memberDevices[i]}${partSuffix}" "${memberDevices[i + 1]}${partSuffix}"`);
      }
      vdevSpec = pairs.join(' ');
    } else {
      const zMode = input.topology === 'zfs_raidz1' ? 'raidz1' : 'raidz2';
      vdevSpec = `${zMode} ${memberDevices.map((d) => `"${d}${partSuffix}"`).join(' ')}`;
    }
    const spareSpec =
      spareDevices.length > 0 ? ` spare ${spareDevices.map((d) => `"${d}${partSuffix}"`).join(' ')}` : '';
    lines.push(
      `run zpool create -f -o ashift=${zfsAshift} -o autotrim=off -O compression=lz4 -O atime=off -O xattr=sa -O recordsize=${alignedChunkKiB}K -m "${safeMount}" nvme_zpool ${vdevSpec}${spareSpec}`
    );
    lines.push('run zpool status -v nvme_zpool');
  }

  return {
    topologyLabel,
    engine,
    totalDrives,
    activeDrives,
    hotSpares,
    dataDrivesEquivalent,
    parityDrivesEquivalent,
    faultToleranceDrives,
    rawTotalTiB,
    opReservedTotalTiB,
    parityOverheadTiB,
    usableNetTiB,
    efficiencyPercent,
    alignedChunkKiB,
    fullStripeBytes,
    fullStripeKiB,
    ext4Stride,
    ext4StripeWidth,
    xfsSuBytes,
    xfsSw,
    zfsAshift,
    estimatedSeqReadGBs,
    estimatedSeqWriteGBs,
    estimatedRand4kReadKIOPS,
    estimatedRand4kWriteKIOPS,
    aggregateTbwPB,
    writePenaltyFactor,
    warnings,
    bashScript: lines.join('\n'),
  };
}
