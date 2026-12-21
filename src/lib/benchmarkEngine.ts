import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
import { sanitizeLinuxDevicePath, sanitizeMountPoint } from './sanitize';

export type BenchmarkTool = 'fio' | 'iozone';

export interface BenchmarkPreset {
  id: string;
  tool: BenchmarkTool;
  name: string;
  shortLabel: string;
  workloadType: string;
  blockSizeKiB: number;
  queueDepth: number;
  rwMixReadPct: number; // 0 = 100% write, 70 = 70% read / 30% write, 100 = 100% read
  randomAccess: boolean;
  description: string;
}

export interface BenchmarkSweepPoint {
  label: string;
  recordKiB: number;
  throughput4KnMBs: number;
  throughput512eMBs: number;
  iops4KnK: number;
  iops512eK: number;
}

export interface BenchmarkSimulationResult {
  preset: BenchmarkPreset;
  aligned: boolean;
  iops4Kn: number;
  iops512e: number;
  throughput4KnMBs: number;
  throughput512eMBs: number;
  latency4KnUs: number;
  latency512eUs: number;
  p99Latency4KnUs: number;
  p99Latency512eUs: number;
  waf4Kn: number;
  waf512e: number;
  iopsDeltaPct: number;
  latencyReductionPct: number;
  wafReductionPct: number;
  sweep: BenchmarkSweepPoint[];
  cliCommand4Kn: string;
  cliCommand512e: string;
  engineeringSummary: string;
}

export const BENCHMARK_PRESETS: BenchmarkPreset[] = [
  {
    id: 'fio-oltp-4k-randrw',
    tool: 'fio',
    name: 'OLTP Base de Datos (4K RandRW 70/30 · QD32)',
    shortLabel: 'fio · OLTP 4K 70/30',
    workloadType: 'Random Read/Write 70/30 · libaio Direct I/O',
    blockSizeKiB: 4,
    queueDepth: 32,
    rwMixReadPct: 70,
    randomAccess: true,
    description:
      'Simula PostgreSQL/MySQL con páginas de 4–8 KiB. Evidencia la reducción de overhead FTL y latencia p99 de 4Kn frente a emulación 512e.',
  },
  {
    id: 'fio-4k-randwrite-sustained',
    tool: 'fio',
    name: 'Escritura Aleatoria Sostenida (4K RandWrite · QD64)',
    shortLabel: 'fio · 4K RandWrite',
    workloadType: '100% Random Write · Steady-State',
    blockSizeKiB: 4,
    queueDepth: 64,
    rwMixReadPct: 0,
    randomAccess: true,
    description:
      'Escenario más exigente para el recolector de basura NAND y WAF. Muestra el impacto combinado de 4Kn, DRAM dedicada y Over-Provisioning.',
  },
  {
    id: 'fio-128k-seq-write',
    tool: 'fio',
    name: 'Streaming / WAL Secuencial (128K SeqWrite · QD16)',
    shortLabel: 'fio · 128K SeqWrite',
    workloadType: '100% Sequential Write · Multi-plane Stripe',
    blockSizeKiB: 128,
    queueDepth: 16,
    rwMixReadPct: 0,
    randomAccess: false,
    description:
      'Evalúa ancho de banda sostenido alineado al stripe multi-plano de la NAND (ideal para journals, WAL y copias de seguridad).',
  },
  {
    id: 'fio-qd1-sync-latency',
    tool: 'fio',
    name: 'Latencia Crítica Cola Unitaria (4K Sync · QD1)',
    shortLabel: 'fio · 4K QD1 Latencia',
    workloadType: 'Random RW 50/50 · io_uring QD1 Sync',
    blockSizeKiB: 4,
    queueDepth: 1,
    rwMixReadPct: 50,
    randomAccess: true,
    description:
      'Mide latencia pura por operación (fsync/commit log). La eliminación de traducción 512e recorta microsegundos críticos en cola unitaria.',
  },
  {
    id: 'iozone-4k-record',
    tool: 'iozone',
    name: 'IOzone Record 4 KiB (Write / Re-write / Random)',
    shortLabel: 'iozone · 4K Record',
    workloadType: 'Filesystem Direct I/O (-I -i 0 -i 1 -i 2 -r 4k)',
    blockSizeKiB: 4,
    queueDepth: 16,
    rwMixReadPct: 35,
    randomAccess: true,
    description:
      'Evalúa el rendimiento a través del VFS y filesystem Linux seleccionado (XFS/Ext4/ZFS/Btrfs/F2FS) con registros de 4 KiB.',
  },
  {
    id: 'iozone-16k-nandpage',
    tool: 'iozone',
    name: 'IOzone Alineado a Página NAND (16 KiB Record)',
    shortLabel: 'iozone · 16K Página',
    workloadType: 'Filesystem Direct I/O (-I -r 16k -s 16g)',
    blockSizeKiB: 16,
    queueDepth: 16,
    rwMixReadPct: 50,
    randomAccess: true,
    description:
      'Empareja el tamaño de registro de IOzone exactamente con la página física NAND de 16 KiB para minimizar Read-Modify-Write.',
  },
  {
    id: 'iozone-multi-record-sweep',
    tool: 'iozone',
    name: 'IOzone Barrido Multi-Registro (4K → 1 MiB)',
    shortLabel: 'iozone · Barrido 4K–1M',
    workloadType: 'Auto Sweep (-a -n 4k -g 1m -I)',
    blockSizeKiB: 64,
    queueDepth: 32,
    rwMixReadPct: 50,
    randomAccess: false,
    description:
      'Curva completa de escalado desde 4 KiB hasta 1 MiB para detectar el punto de saturación de los canales NAND.',
  },
];

function getInterfaceFactor(interfaceSpec: string): number {
  const s = interfaceSpec.toLowerCase();
  if (s.includes('5.0') || s.includes('gen5') || s.includes('gen 5')) return 1.48;
  if (s.includes('4.0') || s.includes('gen4') || s.includes('gen 4')) return 1.0;
  return 0.58; // PCIe 3.0
}

function getNandWriteFactor(nandType: string): number {
  switch (nandType) {
    case 'SLC':
      return 1.35;
    case 'MLC':
      return 1.12;
    case 'TLC':
      return 1.0;
    case 'QLC':
      return 0.62;
    default:
      return 0.9;
  }
}

function getStackOverheadFactor(config: OptimizerConfig): number {
  let factor = 1.0;
  if (config.stack.luks2) factor *= 0.91;
  if (config.stack.lvm) factor *= 0.985;
  if (config.stack.raidMdadm) {
    if (config.raidLevel === '0') factor *= 1.65;
    else if (config.raidLevel === '10') factor *= 1.45;
    else if (config.raidLevel === '5') factor *= 0.88;
    else factor *= 0.94; // RAID 1 write mirror slight overhead
  }
  return factor;
}

function getFsOverheadFactor(fs: OptimizerConfig['filesystem'], randomAccess: boolean): number {
  switch (fs) {
    case 'xfs':
      return randomAccess ? 1.02 : 1.04;
    case 'ext4':
      return 1.0;
    case 'f2fs':
      return randomAccess ? 1.06 : 0.98;
    case 'btrfs':
      return randomAccess ? 0.87 : 0.92;
    case 'zfs':
      return randomAccess ? 0.84 : 0.91;
  }
}

/**
 * Deterministic physics-based I/O benchmark simulator comparing 4Kn vs 512e
 * driven by the actual SSD controller channels, NAND type, DRAM, OP%, and partition alignment.
 */
export function simulateBenchmark(
  preset: BenchmarkPreset,
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult,
  alignedToMasterA: boolean
): BenchmarkSimulationResult {
  const channels = Math.max(2, profile.nandChannels.value || 8);
  const channelScale = channels / 8;
  const pcieScale = getInterfaceFactor(profile.interfaceSpec.value);
  const nandScale = getNandWriteFactor(profile.nandType.value);
  const dramScale = profile.hasDram.value ? 1.0 : preset.randomAccess ? 0.72 : 0.93;
  const opBonus = 1 + Math.min(20, Math.max(0, config.opPercent)) * (preset.rwMixReadPct < 80 ? 0.014 : 0.004);
  const stackScale = getStackOverheadFactor(config);
  const fsScale = getFsOverheadFactor(config.filesystem, preset.randomAccess);

  // Misalignment (+512 B offset crossing NAND page & Superblock boundary) severely penalizes 512e random writes!
  const misalignmentPenalty4Kn = alignedToMasterA ? 1.0 : 0.86;
  const misalignmentPenalty512e = alignedToMasterA
    ? 1.0
    : preset.randomAccess && preset.rwMixReadPct < 100
      ? 0.56
      : 0.74;

  // 4Kn advantage over 512e: eliminates 8:1 logical-to-physical LBA translation table pressure & RMW overhead
  const fourKnAdvantage =
    preset.randomAccess && preset.blockSizeKiB <= 16
      ? profile.hasDram.value
        ? 1.11
        : 1.19
      : 1.04;

  // Baseline QD scaling curve (diminishing returns past QD32)
  const qdScale =
    preset.queueDepth === 1
      ? 0.12
      : preset.queueDepth <= 16
        ? 0.68
        : preset.queueDepth <= 32
          ? 0.9
          : 1.0;

  let baseIops4Kn: number;
  if (preset.randomAccess) {
    const raw4kCap = 720_000 * channelScale * pcieScale * dramScale * opBonus * stackScale * fsScale;
    const writeWeight = (100 - preset.rwMixReadPct) / 100;
    const rwScale = 1 - writeWeight * (1 - 0.68 * nandScale);
    const bsScale = Math.pow(4 / Math.max(4, preset.blockSizeKiB), 0.72);
    baseIops4Kn = raw4kCap * rwScale * bsScale * qdScale * misalignmentPenalty4Kn;
  } else {
    // Sequential bandwidth capped by PCIe link (approx 6400 MB/s Gen4, 9800 MB/s Gen5, 3400 MB/s Gen3)
    const maxSeqMBs = 5900 * Math.min(1.15, channelScale) * pcieScale * (0.75 + 0.25 * nandScale) * opBonus * stackScale * fsScale * misalignmentPenalty4Kn;
    const cappedMBs = Math.min(12500, maxSeqMBs);
    baseIops4Kn = (cappedMBs * 1024) / preset.blockSizeKiB;
  }

  const iops4Kn = Math.max(2500, Math.round(baseIops4Kn));
  const iops512e = Math.max(
    1800,
    Math.round((baseIops4Kn / fourKnAdvantage) * (misalignmentPenalty512e / misalignmentPenalty4Kn))
  );

  const throughput4KnMBs = Number(((iops4Kn * preset.blockSizeKiB) / 1024).toFixed(1));
  const throughput512eMBs = Number(((iops512e * preset.blockSizeKiB) / 1024).toFixed(1));

  // Average latency via Little's Law: L = QD / IOPS (in microseconds), bounded realistically
  const rawLat4Kn = (Math.max(1, preset.queueDepth) / iops4Kn) * 1_000_000;
  const rawLat512e = (Math.max(1, preset.queueDepth) / iops512e) * 1_000_000;
  const latency4KnUs = Number(Math.max(14, rawLat4Kn).toFixed(1));
  const latency512eUs = Number(Math.max(18, rawLat512e).toFixed(1));

  // p99 tail latency (DRAM-less & 512e misalignment cause sharper GC tail spikes)
  const tailMult4Kn = (profile.hasDram.value ? 2.1 : 3.2) * (alignedToMasterA ? 1.0 : 1.35);
  const tailMult512e = (profile.hasDram.value ? 2.55 : 4.1) * (alignedToMasterA ? 1.0 : 1.95);
  const p99Latency4KnUs = Number((latency4KnUs * tailMult4Kn).toFixed(1));
  const p99Latency512eUs = Number((latency512eUs * tailMult512e).toFixed(1));

  // Write Amplification Factor (WAF) estimation
  const opWafBase = 1 + 1.15 / (1 + config.opPercent * 0.19);
  const nandWafMult = profile.nandType.value === 'QLC' ? 1.28 : profile.nandType.value === 'TLC' ? 1.0 : 0.88;
  const dramWafAdd = profile.hasDram.value ? 0 : 0.24;
  const randFactor = preset.randomAccess ? 1.0 : 0.35;
  const waf4Kn = Number(
    Math.max(
      1.04,
      1 + (opWafBase - 1) * nandWafMult * randFactor + dramWafAdd * randFactor + (alignedToMasterA ? 0 : 0.22)
    ).toFixed(2)
  );
  const waf512e = Number(
    Math.max(
      waf4Kn + 0.06,
      waf4Kn * (preset.randomAccess ? 1.16 : 1.05) + (alignedToMasterA ? 0 : 0.65)
    ).toFixed(2)
  );

  const iopsDeltaPct = Number((((iops4Kn - iops512e) / Math.max(1, iops512e)) * 100).toFixed(1));
  const latencyReductionPct = Number(
    (((p99Latency512eUs - p99Latency4KnUs) / Math.max(1, p99Latency512eUs)) * 100).toFixed(1)
  );
  const wafReductionPct = Number((((waf512e - waf4Kn) / Math.max(1, waf512e)) * 100).toFixed(1));

  // Build Record Size Sweep (4K -> 16K -> 64K -> 256K -> 1024K) for Recharts trend graph
  const recordSizes = [
    { label: '4 KiB', kiB: 4 },
    { label: '16 KiB', kiB: 16 },
    { label: '64 KiB', kiB: 64 },
    { label: '256 KiB', kiB: 256 },
    { label: '1 MiB', kiB: 1024 },
  ];

  const maxCeilingMBs = Math.min(12500, 6200 * Math.min(1.15, channelScale) * pcieScale * stackScale * fsScale);
  const sweep: BenchmarkSweepPoint[] = recordSizes.map(({ label, kiB }) => {
    const pageAlignBoost = kiB >= profile.pageSizeKiB.value ? 1.08 : 1.0;
    const saturation = 1 - Math.exp(-kiB / (preset.randomAccess ? 58 : 26));
    const t4k = Math.min(
      maxCeilingMBs,
      Math.max(
        throughput4KnMBs * 0.45,
        maxCeilingMBs * saturation * pageAlignBoost * (preset.randomAccess ? 0.76 : 0.98) * misalignmentPenalty4Kn
      )
    );
    const gap = kiB <= 16 ? fourKnAdvantage : kiB <= 64 ? 1.06 : 1.025;
    const t512 = t4k / gap * (alignedToMasterA ? 1 : 0.78);
    return {
      label,
      recordKiB: kiB,
      throughput4KnMBs: Number(t4k.toFixed(0)),
      throughput512eMBs: Number(t512.toFixed(0)),
      iops4KnK: Number(((t4k * 1024) / kiB / 1000).toFixed(1)),
      iops512eK: Number(((t512 * 1024) / kiB / 1000).toFixed(1)),
    };
  });

  // Exact reproducible CLI commands for fio or iozone (sanitized paths)
  const rawMount = calc.partitions.find((p) => !p.isEfi)?.mountPoint || '/srv/data';
  const targetMount = sanitizeMountPoint(rawMount, '/srv/data');
  const mountPrefix = targetMount === '/' ? '' : targetMount;
  const targetFile = `${mountPrefix}/bench_test.dat`;
  const devNode = sanitizeLinuxDevicePath(
    calc.partitions.find((p) => !p.isEfi)?.deviceNodeSuffix || config.devicePath
  );

  let cliCommand4Kn: string;
  let cliCommand512e: string;

  if (preset.tool === 'fio') {
    const rwFlag = preset.randomAccess
      ? preset.rwMixReadPct === 0
        ? 'randwrite'
        : preset.rwMixReadPct === 100
          ? 'randread'
          : `randrw --rwmixread=${preset.rwMixReadPct}`
      : 'write';
    const ioEngine = preset.queueDepth === 1 ? 'io_uring' : 'libaio';
    const alignOffset = alignedToMasterA ? `0` : `512`;
    cliCommand4Kn = `# 4Kn (4096 B nativo · ${alignedToMasterA ? `alineado a A=${calc.layers.masterAlignmentMiB} MiB` : 'desalineado +512 B'})\nfio --name=${preset.id}_4kn --filename="${targetFile}" --size=16G --bs=${preset.blockSizeKiB}k --ioengine=${ioEngine} --direct=1 --rw=${rwFlag} --iodepth=${preset.queueDepth} --numjobs=4 --offset=${alignOffset} --blockalign=4k --group_reporting --runtime=60 --time_based`;
    cliCommand512e = `# 512e (512 B emulado sobre ${devNode} · comparación)\nfio --name=${preset.id}_512e --filename="${targetFile}" --size=16G --bs=${preset.blockSizeKiB}k --ioengine=${ioEngine} --direct=1 --rw=${rwFlag} --iodepth=${preset.queueDepth} --numjobs=4 --offset=${alignOffset} --blockalign=512 --group_reporting --runtime=60 --time_based`;
  } else {
    const recFlag = preset.id === 'iozone-multi-record-sweep' ? '-a -n 4k -g 1m' : `-r ${preset.blockSizeKiB}k`;
    cliCommand4Kn = `# IOzone sobre partición 4Kn alineada (${config.filesystem.toUpperCase()} en ${targetMount})\niozone -I -e -+n -i 0 -i 1 -i 2 ${recFlag} -s 16g -t 4 -F "${mountPrefix}/ioz_1" "${mountPrefix}/ioz_2" "${mountPrefix}/ioz_3" "${mountPrefix}/ioz_4"`;
    cliCommand512e = `# IOzone referencia 512e (compara picos de latencia y throughput en registros <= ${profile.pageSizeKiB.value} KiB)\niozone -I -e -+n -i 0 -i 1 -i 2 ${recFlag} -s 16g -t 4 -f "${targetFile}"`;
  }

  const engineeringSummary = alignedToMasterA
    ? `Con alineación exacta a A=${calc.layers.masterAlignmentMiB} MiB y OP=${config.opPercent}%, 4Kn mejora +${iopsDeltaPct}% en IOPS, reduce la latencia p99 en ${latencyReductionPct}% y recorta el WAF (${waf4Kn}x vs ${waf512e}x) respecto a 512e.`
    : `En estado desalineado (+512 B), cada escritura de ${preset.blockSizeKiB} KiB cruza fronteras de página NAND (${profile.pageSizeKiB.value} KiB), disparando operaciones Read-Modify-Write y elevando el WAF hasta ${waf512e}x en 512e.`;

  return {
    preset,
    aligned: alignedToMasterA,
    iops4Kn,
    iops512e,
    throughput4KnMBs,
    throughput512eMBs,
    latency4KnUs,
    latency512eUs,
    p99Latency4KnUs,
    p99Latency512eUs,
    waf4Kn,
    waf512e,
    iopsDeltaPct,
    latencyReductionPct,
    wafReductionPct,
    sweep,
    cliCommand4Kn,
    cliCommand512e,
    engineeringSummary,
  };
}
