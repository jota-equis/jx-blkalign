import type { OptimizerConfig, PartitionSpec, SsdHardwareProfile } from '../types/nvme';
import { DEFAULT_TUNING_CONFIG } from './filesystemTuning';

export interface NvmePreset {
  id: string;
  label: string;
  subtitle: string;
  modelQuery: string;
  nominalCapacityGB: string;
  lbaSize: 4096 | 512;
  profile: SsdHardwareProfile;
}

export const DEFAULT_PARTITIONS: PartitionSpec[] = [
  {
    id: 'p-efi',
    name: 'EFI',
    mountPoint: '/boot/efi',
    sizeValue: 512,
    unit: 'MiB',
    isEfi: true,
  },
  {
    id: 'p-root',
    name: 'root',
    mountPoint: '/',
    sizeValue: 64,
    unit: 'GiB',
    isEfi: false,
  },
  {
    id: 'p-var',
    name: 'var',
    mountPoint: '/var',
    sizeValue: 128,
    unit: 'GiB',
    isEfi: false,
  },
  {
    id: 'p-data',
    name: 'data',
    mountPoint: '/srv/data',
    sizeValue: 0,
    unit: 'remaining',
    isEfi: false,
  },
];

export const DEFAULT_CONFIG: OptimizerConfig = {
  modelQuery: 'Samsung 990 PRO 2TB',
  devicePath: '/dev/nvme0n1',
  nominalCapacityGB: '2000',
  exactTotalSectors: '',
  exactSectorsLbaUnit: 512,
  lbaSize: 512,
  optimalIoSizeBytes: '',
  npwgSectors: '',
  npwaSectors: '',
  stack: {
    gptPure: true,
    lvm: false,
    luks2: false,
    raidMdadm: false,
  },
  raidLevel: '1',
  raidDevices: 2,
  filesystem: 'xfs',
  opPercent: 10,
  partitions: DEFAULT_PARTITIONS,
  tuning: {
    ...DEFAULT_TUNING_CONFIG,
    enabledParams: {},
    paramValues: {},
  },
};

export const NVME_PRESETS: NvmePreset[] = [
  {
    id: 'samsung-990-pro-2tb',
    label: 'Samsung 990 PRO 2TB',
    subtitle: 'Pascale 8-ch · 236L TLC · DRAM 2 GB',
    modelQuery: 'Samsung 990 PRO 2TB',
    nominalCapacityGB: '2000',
    lbaSize: 512,
    profile: {
      modelName: 'Samsung 990 PRO 2TB (MZ-V9P2T0BW)',
      controller: { value: 'Samsung Pascal (S4LV008)', status: 'verified', note: 'ARM Cortex-R8, 8 nm' },
      nandChannels: { value: 8, status: 'verified', note: 'TechPowerUp SSD Specs' },
      nandType: { value: 'TLC', status: 'verified', note: '3 bits/celda V-NAND v8' },
      nandVendor: { value: 'Samsung', status: 'verified' },
      nandLayers: { value: '236-layer 3D V-NAND v8', status: 'verified', note: 'TechPowerUp SSD Specs' },
      dieDensityGb: { value: 1024, status: 'verified', note: '1 Tb por die' },
      supports4Kn: {
        value: false,
        status: 'verified',
        note: 'Firmware comercial Samsung 990 PRO solo expone LBAF 0 (512 B); verificar con nvme id-ns',
      },
      pageSizeKiB: { value: 16, status: 'estimated', note: 'Heurística V-NAND v8 TLC (16 KiB)' },
      planesPerDie: { value: 4, status: 'estimated', note: '4 planos por die en 1 Tb V-NAND v8' },
      eraseBlockMiB: { value: 8, status: 'estimated', note: 'Superblock conservador para 8 canales × 4 planos' },
      hasDram: { value: true, status: 'verified' },
      dramSizeMB: { value: '2048 MB LPDDR4', status: 'verified', note: 'TechPowerUp SSD Specs' },
      tbw: { value: 1200, status: 'verified', note: 'Datasheet oficial Samsung' },
      nominalCapacityGB: { value: 2000, status: 'verified' },
      defaultTotalSectors512: { value: '3907029168', status: 'verified', note: 'Estándar IDEMA 2 TB (512 B)' },
      interfaceSpec: { value: 'PCIe 4.0 x4, NVMe 2.0', status: 'verified' },
      optimalIoSizeBytes: {
        value: 65536,
        status: 'estimated',
        note: 'Unidad multi-plano V-NAND v8 (4 planos × 16 KiB = 64 KiB; verificar en sysfs/nvme id-ns)',
      },
      npwgSectors: {
        value: 128,
        status: 'estimated',
        note: '64 KiB en LBAs de 512 B (16 LBAs si 4Kn)',
      },
      npwaSectors: {
        value: 128,
        status: 'estimated',
        note: 'Alineación de escritura multi-plano (64 KiB)',
      },
      wafExpectation:
        'WAF bajo (~1.1x–1.3x) gracias a caché DRAM dedicada de 2 GB y V-NAND TLC. Alinear a 8 MiB y reservar 10% OP reduce drásticamente la recolección de basura en cargas de servidor.',
      warnings: [
        {
          severity: 'warning',
          title: 'Sin soporte nativo 4Kn en firmware comercial',
          detail:
            'El Samsung 990 PRO normalmente solo ofrece LBAF de 512 B (512e). Aunque la interfaz lógica sea 512 B, alinear particiones a 8 MiB y usar bloques de 4 KiB en XFS/Ext4 evita escrituras Read-Modify-Write.',
        },
        {
          severity: 'info',
          title: 'Geometría interna NAND parcialmente estimada',
          detail:
            'El tamaño de página (16 KiB) y Superblock (8 MiB) son heurísticas conservadoras basadas en arquitectura V-NAND v8 de 8 canales.',
        },
      ],
      sources: [
        { title: 'TechPowerUp SSD Specs — Samsung 990 PRO 2 TB', uri: 'https://www.techpowerup.com/ssd-specs/samsung-990-pro-2-tb.d862' },
        { title: 'Samsung Semiconductor — 990 PRO Datasheet', uri: 'https://semiconductor.samsung.com/consumer-storage/internal-ssd/990-pro/' },
      ],
      lookedUpAt: new Date().toISOString(),
    },
  },
  {
    id: 'wd-sn850x-1tb',
    label: 'WD Black SN850X 1TB',
    subtitle: 'WD Triton MP16 · BiCS5 TLC · 4Kn',
    modelQuery: 'WD Black SN850X 1TB',
    nominalCapacityGB: '1000',
    lbaSize: 4096,
    profile: {
      modelName: 'WD Black SN850X 1TB (WDS100T2X0E)',
      controller: { value: 'SanDisk / WD Triton MP16+ (20-82-20035-B2)', status: 'verified', note: '8 canales PCIe 4.0' },
      nandChannels: { value: 8, status: 'verified', note: 'TechPowerUp SSD Specs' },
      nandType: { value: 'TLC', status: 'verified', note: 'BiCS5 3D TLC' },
      nandVendor: { value: 'SanDisk / Kioxia', status: 'verified' },
      nandLayers: { value: '112-layer BiCS5 3D TLC', status: 'verified', note: 'TechPowerUp SSD Specs' },
      dieDensityGb: { value: 512, status: 'verified', note: '512 Gb por die' },
      supports4Kn: {
        value: true,
        status: 'verified',
        note: 'Soporta LBAF 1 (4096 B, Relative Performance: Best) mediante nvme format',
      },
      pageSizeKiB: { value: 16, status: 'estimated', note: 'Heurística BiCS5 TLC (16 KiB)' },
      planesPerDie: { value: 4, status: 'estimated', note: '4 planos por die BiCS5 512 Gb' },
      eraseBlockMiB: { value: 8, status: 'estimated', note: 'Superblock conservador 8 MiB' },
      hasDram: { value: true, status: 'verified' },
      dramSizeMB: { value: '1024 MB DDR4-3200', status: 'verified', note: 'TechPowerUp SSD Specs' },
      tbw: { value: 600, status: 'verified', note: 'Datasheet Western Digital' },
      nominalCapacityGB: { value: 1000, status: 'verified' },
      defaultTotalSectors512: { value: '1953525168', status: 'verified', note: 'Estándar IDEMA 1 TB (512 B)' },
      interfaceSpec: { value: 'PCIe 4.0 x4, NVMe 1.4', status: 'verified' },
      optimalIoSizeBytes: {
        value: 65536,
        status: 'estimated',
        note: '4 planos × 16 KiB BiCS5 (64 KiB; validar npwg/optimal_io_size en Linux)',
      },
      npwgSectors: {
        value: 16,
        status: 'estimated',
        note: '16 LBAs @ 4Kn (64 KiB)',
      },
      npwaSectors: {
        value: 16,
        status: 'estimated',
        note: '16 LBAs @ 4Kn (64 KiB)',
      },
      wafExpectation:
        'Excelente comportamiento en Linux al conmutar a 4Kn nativo (lbaf=1). Con DRAM dedicada y 10% OP, el WAF esperado se mantiene cerca de ~1.1x–1.25x.',
      warnings: [
        {
          severity: 'info',
          title: 'Geometría interna NAND parcialmente estimada',
          detail:
            'Tamaño de página y Superblock estimados en 16 KiB / 8 MiB según arquitectura BiCS5 de 8 canales y 4 planos.',
        },
      ],
      sources: [
        { title: 'TechPowerUp SSD Specs — WD Black SN850X 1 TB', uri: 'https://www.techpowerup.com/ssd-specs/western-digital-black-sn850x-1-tb.d861' },
      ],
      lookedUpAt: new Date().toISOString(),
    },
  },
  {
    id: 'kioxia-exceria-pro-1tb',
    label: 'Kioxia Exceria Pro 1TB',
    subtitle: 'Phison E18 · BiCS5 TLC · 4Kn',
    modelQuery: 'Kioxia Exceria Pro 1TB',
    nominalCapacityGB: '1000',
    lbaSize: 4096,
    profile: {
      modelName: 'Kioxia Exceria Pro 1TB (LSE10Z001TG8)',
      controller: { value: 'Phison PS5018-E18 (Kioxia custom)', status: 'verified', note: '8 canales, Triple Cortex-R5' },
      nandChannels: { value: 8, status: 'verified', note: 'TechPowerUp SSD Specs' },
      nandType: { value: 'TLC', status: 'verified' },
      nandVendor: { value: 'Kioxia', status: 'verified' },
      nandLayers: { value: '112-layer BiCS5 3D TLC', status: 'verified' },
      dieDensityGb: { value: 512, status: 'verified' },
      supports4Kn: {
        value: true,
        status: 'verified',
        note: 'Controladora Phison E18 soporta formato 4Kn (verificar índice lbaf con nvme id-ns)',
      },
      pageSizeKiB: { value: 16, status: 'estimated', note: 'Página NAND 16 KiB BiCS5' },
      planesPerDie: { value: 4, status: 'estimated', note: '4 planos por die' },
      eraseBlockMiB: { value: 8, status: 'estimated', note: 'Superblock 8 MiB' },
      hasDram: { value: true, status: 'verified' },
      dramSizeMB: { value: '1024 MB DDR4', status: 'verified' },
      tbw: { value: 400, status: 'verified', note: 'Datasheet Kioxia (400 TBW)' },
      nominalCapacityGB: { value: 1000, status: 'verified' },
      defaultTotalSectors512: { value: '1953525168', status: 'verified', note: 'IDEMA 1 TB' },
      interfaceSpec: { value: 'PCIe 4.0 x4, NVMe 1.4', status: 'verified' },
      optimalIoSizeBytes: {
        value: 131072,
        status: 'estimated',
        note: 'Phison E18 + BiCS5 (128 KiB típicos en escrituras paralelas; verificar con nvme id-ns)',
      },
      npwgSectors: {
        value: 32,
        status: 'estimated',
        note: '32 LBAs @ 4Kn (128 KiB)',
      },
      npwaSectors: {
        value: 32,
        status: 'estimated',
        note: '32 LBAs @ 4Kn (128 KiB)',
      },
      wafExpectation:
        'Resistencia nominal moderada (400 TBW), por lo que reducir WAF mediante 4Kn, alineación de 8 MiB y OP estático del 10%–15% aporta un beneficio directo en durabilidad.',
      warnings: [
        {
          severity: 'info',
          title: 'Resistencia nominal de 400 TBW',
          detail:
            'Para cargas de servidor con escritura continua, considera incrementar el Over-Provisioning al 12%–15% y utilizar fstrim semanal en lugar de discard síncrono.',
        },
      ],
      sources: [
        { title: 'TechPowerUp SSD Specs — Kioxia Exceria Pro 1 TB', uri: 'https://www.techpowerup.com/ssd-specs/kioxia-exceria-pro-1-tb.d667' },
      ],
      lookedUpAt: new Date().toISOString(),
    },
  },
  {
    id: 'solidigm-p44-pro-2tb',
    label: 'Solidigm P44 Pro 2TB',
    subtitle: 'Aries 8-ch · 176L SK hynix TLC · 4Kn',
    modelQuery: 'Solidigm P44 Pro 2TB',
    nominalCapacityGB: '2000',
    lbaSize: 4096,
    profile: {
      modelName: 'Solidigm P44 Pro 2TB (SSDPFKKW020X7X1)',
      controller: { value: 'SK hynix Aries (ACNS075 PHC633.00S-2)', status: 'verified', note: '8 canales PCIe 4.0' },
      nandChannels: { value: 8, status: 'verified' },
      nandType: { value: 'TLC', status: 'verified' },
      nandVendor: { value: 'SK hynix', status: 'verified' },
      nandLayers: { value: '176-layer 4D V7 TLC', status: 'verified' },
      dieDensityGb: { value: 512, status: 'verified' },
      supports4Kn: { value: true, status: 'verified', note: 'Soporta LBAF 4096 B nativo' },
      pageSizeKiB: { value: 16, status: 'estimated', note: '16 KiB page size 176L TLC' },
      planesPerDie: { value: 4, status: 'estimated', note: '4 planos por die' },
      eraseBlockMiB: { value: 16, status: 'estimated', note: 'Superblock amplio 16 MiB para 8 canales × 4 planos' },
      hasDram: { value: true, status: 'verified' },
      dramSizeMB: { value: '2048 MB LPDDR4', status: 'verified' },
      tbw: { value: 1200, status: 'verified' },
      nominalCapacityGB: { value: 2000, status: 'verified' },
      defaultTotalSectors512: { value: '3907029168', status: 'verified', note: 'IDEMA 2 TB' },
      interfaceSpec: { value: 'PCIe 4.0 x4, NVMe 1.4', status: 'verified' },
      optimalIoSizeBytes: {
        value: 131072,
        status: 'estimated',
        note: 'SK hynix Aries 8-ch / 4D V7 (128 KiB recomendados; verificar con nvme id-ns)',
      },
      npwgSectors: {
        value: 32,
        status: 'estimated',
        note: '32 LBAs @ 4Kn (128 KiB)',
      },
      npwaSectors: {
        value: 32,
        status: 'estimated',
        note: '32 LBAs @ 4Kn (128 KiB)',
      },
      wafExpectation:
        'Alta eficiencia sostenida con DRAM de 2 GB y soporte 4Kn. Alinear a 16 MiB optimiza escrituras secuenciales y striping en XFS/ZFS.',
      warnings: [
        {
          severity: 'info',
          title: 'Geometría interna NAND parcialmente estimada',
          detail:
            'Tamaño de página (16 KiB) y Superblock (16 MiB) estimados según arquitectura SK hynix 176L de 8 canales.',
        },
      ],
      sources: [
        { title: 'TechPowerUp SSD Specs — Solidigm P44 Pro 2 TB', uri: 'https://www.techpowerup.com/ssd-specs/solidigm-p44-pro-2-tb.d1123' },
      ],
      lookedUpAt: new Date().toISOString(),
    },
  },
];

export interface DerivedKernelParams {
  optimalIoSizeBytes: string;
  npwgSectors: string;
  npwaSectors: string;
  sourceLabel: string;
  isVerified: boolean;
}

/**
 * Derives recommended Linux kernel / NVMe optional I/O parameters from either
 * web-grounded datasheet fields on the profile or physical NAND geometry
 * (pageSizeKiB × planesPerDie), scaled to the requested LBA size.
 */
export function deriveRecommendedKernelParams(
  profile: SsdHardwareProfile,
  lbaSize: 4096 | 512
): DerivedKernelParams {
  const pageBytes = Math.max(4, profile.pageSizeKiB.value || 16) * 1024;
  const planes = Math.max(1, profile.planesPerDie.value || 4);
  const multiPlaneBytes = pageBytes * planes; // e.g. 16 KiB × 4 = 64 KiB

  const rawOptIo =
    profile.optimalIoSizeBytes?.value && profile.optimalIoSizeBytes.value >= 4096
      ? Math.round(profile.optimalIoSizeBytes.value)
      : multiPlaneBytes;

  // Profile npwg/npwa from web lookup or presets may be stored relative to native LBA (4Kn if supported, else 512B).
  const profileNativeLba = profile.supports4Kn.value ? 4096 : 512;
  const scaleFromProfileLba = (val: number): number => {
    if (profileNativeLba === lbaSize) return Math.max(1, Math.round(val));
    if (profileNativeLba === 4096 && lbaSize === 512) return Math.max(1, Math.round(val * 8));
    return Math.max(1, Math.round(val / 8));
  };

  const npwg =
    profile.npwgSectors?.value && profile.npwgSectors.value > 0
      ? scaleFromProfileLba(profile.npwgSectors.value)
      : Math.max(1, Math.round(rawOptIo / lbaSize));

  const npwa =
    profile.npwaSectors?.value && profile.npwaSectors.value > 0
      ? scaleFromProfileLba(profile.npwaSectors.value)
      : npwg;

  const isVerified =
    profile.optimalIoSizeBytes?.status === 'verified' ||
    profile.npwgSectors?.status === 'verified' ||
    profile.npwaSectors?.status === 'verified';

  const sourceLabel = isVerified
    ? 'Verificado en ficha técnica / nvme id-ns web'
    : profile.optimalIoSizeBytes
      ? `Estimado (${Math.round(rawOptIo / 1024)} KiB · ficha/arquitectura)`
      : `Derivado NAND (${profile.planesPerDie.value} planos × ${profile.pageSizeKiB.value} KiB = ${Math.round(multiPlaneBytes / 1024)} KiB)`;

  return {
    optimalIoSizeBytes: String(rawOptIo),
    npwgSectors: String(npwg),
    npwaSectors: String(npwa),
    sourceLabel,
    isVerified,
  };
}

export interface ParsedNvmeIdNs {
  modelNumber?: string;
  nsze?: string;
  derivedCapacityGB?: string;
  lbaSize?: 4096 | 512;
  npwg?: string;
  npwa?: string;
  npdg?: string;
  npda?: string;
  nows?: string;
  noiob?: string;
  optimalIoSize?: string;
  optimalIoDerivedFrom?: string;
  detectedFields: string[];
}

function parseHexOrDecInt(raw: string): number | null {
  const cleaned = raw.trim().replace(/[,_]/g, '');
  if (!cleaned) return null;
  const val = cleaned.toLowerCase().startsWith('0x')
    ? Number.parseInt(cleaned, 16)
    : Number.parseInt(cleaned, 10);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

function isPowerOfTwoMinusOne(n: number): boolean {
  return n >= 3 && ((n + 1) & n) === 0;
}

/**
 * Parses raw output from `nvme id-ns` / `nvme id-ns -H`, `nvme id-ctrl`,
 * Linux sysfs `/sys/block/nvmeXnY/queue/*`, and `lsblk -t`.
 */
export function parseNvmeIdNsOutput(
  rawText: string,
  fallbackLbaSize: 4096 | 512 = 4096
): ParsedNvmeIdNs {
  const result: ParsedNvmeIdNs = { detectedFields: [] };
  if (!rawText.trim()) return result;

  // 0. Optional Model Number (`mn : ...` from `nvme id-ctrl`)
  const mnMatch = rawText.match(/^\s*mn\s*:\s*(.+)$/im);
  if (mnMatch) {
    const cleanedModel = mnMatch[1].trim().replace(/\s+/g, ' ');
    if (cleanedModel.length >= 3 && cleanedModel.length <= 120) {
      result.modelNumber = cleanedModel;
      result.detectedFields.push(`modelo (mn) = ${cleanedModel}`);
    }
  }

  // 1. Parse nsze (hex like 0x1d1c1116 or decimal like 488378646), fallback to ncap
  const nszeMatch =
    rawText.match(/\bnsze\s*[:=]\s*(0x[0-9a-fA-F]+|\d[\d,_]*)/i) ??
    rawText.match(/Namespace Size\s*\(nsze\)\s*[:=]\s*(0x[0-9a-fA-F]+|\d[\d,_]*)/i) ??
    rawText.match(/\bncap\s*[:=]\s*(0x[0-9a-fA-F]+|\d[\d,_]*)/i);
  if (nszeMatch) {
    const rawVal = nszeMatch[1].replace(/[,_]/g, '');
    try {
      const val = BigInt(rawVal);
      if (val > 0n) {
        result.nsze = val.toString();
        result.detectedFields.push(`nsze = ${val.toString()} sectores`);
      }
    } catch {
      // ignore parse failure
    }
  }

  // 2. Parse active LBA format:
  // Supports:
  // - `lbaf  1 : ms:0   lbads:12  rp:0x1 (in use)`
  // - `lbaf  1 : ms:0   ds:12     rp:0x1 (in use)`
  // - `LBA Format  1 : Metadata Size: 0   bytes - Data Size: 4096 bytes - Relative Performance: 0x1 Better (in use)`
  // - sysfs `logical_block_size: 4096` or lsblk `LOG-SEC`
  const lines = rawText.split(/\r?\n/);
  const inUseLine = lines.find((line) => /\(in use\)/i.test(line));
  if (inUseLine) {
    const dsMatch = inUseLine.match(/\b(?:lba)?ds\s*:\s*(\d+)/i);
    const dataSizeMatch = inUseLine.match(/\bData Size\s*:\s*(\d+)/i);
    if (dsMatch) {
      const ds = Number(dsMatch[1]);
      if (ds === 12) {
        result.lbaSize = 4096;
        result.detectedFields.push('LBA activo = 4096 B (lbads:12)');
      } else if (ds === 9) {
        result.lbaSize = 512;
        result.detectedFields.push('LBA activo = 512 B (lbads:9)');
      }
    } else if (dataSizeMatch) {
      const bytes = Number(dataSizeMatch[1]);
      if (bytes === 4096 || bytes === 512) {
        result.lbaSize = bytes;
        result.detectedFields.push(`LBA activo = ${bytes} B`);
      }
    }
  }

  // Fallback: check sysfs logical_block_size
  if (!result.lbaSize) {
    const logSecMatch = rawText.match(/\blogical_block_size\s*[:=]?\s*(512|4096)\b/i);
    if (logSecMatch) {
      result.lbaSize = Number(logSecMatch[1]) as 4096 | 512;
      result.detectedFields.push(`logical_block_size = ${result.lbaSize} B`);
    }
  }

  const effectiveLba = result.lbaSize ?? fallbackLbaSize;

  // Derive decimal nominal capacity GB from nsze × effectiveLba
  if (result.nsze && result.lbaSize) {
    try {
      const totalBytes = BigInt(result.nsze) * BigInt(result.lbaSize);
      const gbDecimal = Math.round(Number(totalBytes) / 1e9);
      if (Number.isFinite(gbDecimal) && gbDecimal >= 16 && gbDecimal <= 100000) {
        result.derivedCapacityGB = String(gbDecimal);
        result.detectedFields.push(`capacidad ≈ ${gbDecimal} GB`);
      }
    } catch {
      // ignore overflow
    }
  }

  // Detect NVMe nsfeat OPTPerf bit (bit 4 = 0x10) indicating 0-based NPWG/NPWA/NPDG/NPDA/NOWS
  const nsfeatMatch = rawText.match(/\bnsfeat\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const nsfeatVal = nsfeatMatch ? parseHexOrDecInt(nsfeatMatch[1]) : null;
  const hasOptPerfBit =
    (nsfeatVal !== null && (nsfeatVal & 0x10) !== 0) ||
    /NPWG,\s*NPWA.*supported/i.test(rawText);

  const normalizeZeroBasedLbaField = (
    rawVal: number,
    isHumanReadableLabel: boolean
  ): { sectors: number; adjustedFromZeroBased: boolean } => {
    if (rawVal <= 0) return { sectors: 0, adjustedFromZeroBased: false };
    // Raw `nvme id-ns` reports 0-based values (e.g. 31 => 32 LBAs, 7 => 8 LBAs, 15 => 16 LBAs).
    // Even if user pasted partial `nvme id-ns` without `nsfeat`, values like 3, 7, 15, 31, 63, 127, 255 are canonical 0-based NVMe values.
    if (!isHumanReadableLabel && (hasOptPerfBit || isPowerOfTwoMinusOne(rawVal))) {
      return { sectors: rawVal + 1, adjustedFromZeroBased: true };
    }
    return { sectors: rawVal, adjustedFromZeroBased: false };
  };

  // 3. Parse npwg (Namespace Preferred Write Granularity)
  const npwgHuman = rawText.match(
    /Namespace Preferred Write Granularity\s*(?:\(NPWG\))?\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i
  );
  const npwgShort = rawText.match(/\bnpwg\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const npwgRaw = npwgHuman ? parseHexOrDecInt(npwgHuman[1]) : npwgShort ? parseHexOrDecInt(npwgShort[1]) : null;
  if (npwgRaw !== null && npwgRaw > 0) {
    const { sectors, adjustedFromZeroBased } = normalizeZeroBasedLbaField(npwgRaw, Boolean(npwgHuman));
    result.npwg = String(sectors);
    result.detectedFields.push(
      adjustedFromZeroBased
        ? `npwg = ${sectors} LBAs (raw 0-based ${npwgRaw} + 1)`
        : `npwg = ${sectors} LBAs`
    );
  }

  // 4. Parse npwa (Namespace Preferred Write Alignment)
  const npwaHuman = rawText.match(
    /Namespace Preferred Write Alignment\s*(?:\(NPWA\))?\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i
  );
  const npwaShort = rawText.match(/\bnpwa\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const npwaRaw = npwaHuman ? parseHexOrDecInt(npwaHuman[1]) : npwaShort ? parseHexOrDecInt(npwaShort[1]) : null;
  if (npwaRaw !== null && npwaRaw > 0) {
    const { sectors, adjustedFromZeroBased } = normalizeZeroBasedLbaField(npwaRaw, Boolean(npwaHuman));
    result.npwa = String(sectors);
    result.detectedFields.push(
      adjustedFromZeroBased
        ? `npwa = ${sectors} LBAs (raw 0-based ${npwaRaw} + 1)`
        : `npwa = ${sectors} LBAs`
    );
  }

  // 5. Parse nows (Namespace Optimal Write Size) & noiob (Namespace Optimal I/O Boundary)
  const nowsHuman = rawText.match(
    /Namespace Optimal Write Size\s*(?:\(NOWS\))?\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i
  );
  const nowsShort = rawText.match(/\bnows\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const nowsRaw = nowsHuman ? parseHexOrDecInt(nowsHuman[1]) : nowsShort ? parseHexOrDecInt(nowsShort[1]) : null;
  if (nowsRaw !== null && nowsRaw > 0) {
    const { sectors } = normalizeZeroBasedLbaField(nowsRaw, Boolean(nowsHuman));
    result.nows = String(sectors);
    result.detectedFields.push(`nows = ${sectors} LBAs`);
  }

  const noiobHuman = rawText.match(
    /Namespace Optimal I\/O Boundary\s*(?:\(NOIOB\))?\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i
  );
  const noiobShort = rawText.match(/\bnoiob\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const noiobRaw = noiobHuman ? parseHexOrDecInt(noiobHuman[1]) : noiobShort ? parseHexOrDecInt(noiobShort[1]) : null;
  if (noiobRaw !== null && noiobRaw > 0) {
    // NOIOB in NVMe spec is 1-based (0 = not reported)
    result.noiob = String(noiobRaw);
    result.detectedFields.push(`noiob = ${noiobRaw} LBAs`);
  }

  // Optional deallocate hints (informational)
  const npdgMatch = rawText.match(/\bnpdg\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  if (npdgMatch) {
    const v = parseHexOrDecInt(npdgMatch[1]);
    if (v !== null && v > 0) {
      const { sectors } = normalizeZeroBasedLbaField(v, false);
      result.npdg = String(sectors);
    }
  }
  const npdaMatch = rawText.match(/\bnpda\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  if (npdaMatch) {
    const v = parseHexOrDecInt(npdaMatch[1]);
    if (v !== null && v > 0) {
      const { sectors } = normalizeZeroBasedLbaField(v, false);
      result.npda = String(sectors);
    }
  }

  // 6. Parse sysfs optimal_io_size or lsblk OPT-IO
  const optIoMatch = rawText.match(/\b(?:optimal_io_size|OPT-IO)\s*[:=]?\s*(\d+)/i);
  if (optIoMatch) {
    const parsed = parseInt(optIoMatch[1], 10);
    if (!Number.isNaN(parsed) && parsed > 0) {
      result.optimalIoSize = String(parsed);
      result.optimalIoDerivedFrom = 'sysfs / lsblk';
      result.detectedFields.push(`optimal_io_size = ${parsed} B`);
    }
  }

  // Fallback: parse minimum_io_size / MIN-IO if optimal_io_size wasn't present
  const minIoMatch = rawText.match(/\b(?:minimum_io_size|MIN-IO)\s*[:=]?\s*(\d+)/i);
  const minIoBytes = minIoMatch ? parseInt(minIoMatch[1], 10) : 0;

  // 7. If optimal_io_size wasn't explicitly pasted, compute it using Linux kernel NVMe driver precedence:
  //    nows -> noiob -> npwg -> npwa -> minimum_io_size (> 4096)
  if (!result.optimalIoSize) {
    if (result.nows) {
      const bytes = Number(result.nows) * effectiveLba;
      if (bytes >= 4096) {
        result.optimalIoSize = String(bytes);
        result.optimalIoDerivedFrom = `nows (${result.nows} × ${effectiveLba} B)`;
        result.detectedFields.push(`optimal_io_size ≈ ${bytes} B (desde nows)`);
      }
    } else if (result.noiob) {
      const bytes = Number(result.noiob) * effectiveLba;
      if (bytes >= 4096) {
        result.optimalIoSize = String(bytes);
        result.optimalIoDerivedFrom = `noiob (${result.noiob} × ${effectiveLba} B)`;
        result.detectedFields.push(`optimal_io_size ≈ ${bytes} B (desde noiob)`);
      }
    } else if (result.npwg) {
      const bytes = Number(result.npwg) * effectiveLba;
      if (bytes >= 4096) {
        result.optimalIoSize = String(bytes);
        result.optimalIoDerivedFrom = `npwg (${result.npwg} × ${effectiveLba} B)`;
        result.detectedFields.push(`optimal_io_size ≈ ${bytes} B (desde npwg)`);
      }
    } else if (result.npwa) {
      const bytes = Number(result.npwa) * effectiveLba;
      if (bytes >= 4096) {
        result.optimalIoSize = String(bytes);
        result.optimalIoDerivedFrom = `npwa (${result.npwa} × ${effectiveLba} B)`;
        result.detectedFields.push(`optimal_io_size ≈ ${bytes} B (desde npwa)`);
      }
    } else if (Number.isFinite(minIoBytes) && minIoBytes > 4096) {
      result.optimalIoSize = String(minIoBytes);
      result.optimalIoDerivedFrom = 'minimum_io_size';
      result.detectedFields.push(`optimal_io_size ≈ ${minIoBytes} B (desde minimum_io_size)`);
    }
  }

  // If noiob or nows was found and npwg was absent, suggest npwg from noiob/nows too
  if (!result.npwg && result.nows) {
    result.npwg = result.nows;
  } else if (!result.npwg && result.noiob) {
    result.npwg = result.noiob;
  }

  return result;
}
