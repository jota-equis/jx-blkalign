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

export interface ParsedNvmeIdNs {
  nsze?: string;
  lbaSize?: 4096 | 512;
  npwg?: string;
  npwa?: string;
  optimalIoSize?: string;
  detectedFields: string[];
}

/**
 * Parses raw output from `nvme id-ns /dev/nvme0n1` (or `-H`) and Linux sysfs queue values.
 */
export function parseNvmeIdNsOutput(rawText: string): ParsedNvmeIdNs {
  const result: ParsedNvmeIdNs = { detectedFields: [] };
  if (!rawText.trim()) return result;

  // 1. Parse nsze (hex like 0x1d1c1116 or decimal like 488378646)
  const nszeMatch = rawText.match(/\bnsze\s*[:=]\s*(0x[0-9a-fA-F]+|\d[\d,_]*)/i);
  if (nszeMatch) {
    const rawVal = nszeMatch[1].replace(/[,_]/g, '');
    try {
      const val = rawVal.toLowerCase().startsWith('0x') ? BigInt(rawVal) : BigInt(rawVal);
      if (val > 0n) {
        result.nsze = val.toString();
        result.detectedFields.push(`nsze = ${val.toString()} sectores`);
      }
    } catch {
      // ignore parse failure
    }
  }

  // 2. Parse active LBA format: line containing "(in use)" with "ds:12" or "ds:9" or "Data Size: 4096"
  const inUseLine = rawText
    .split('\n')
    .find((line) => /\(in use\)/i.test(line));
  if (inUseLine) {
    const dsMatch = inUseLine.match(/\bds\s*:\s*(\d+)/i);
    const dataSizeMatch = inUseLine.match(/Data Size:\s*(\d+)/i);
    if (dsMatch) {
      const ds = Number(dsMatch[1]);
      if (ds === 12) {
        result.lbaSize = 4096;
        result.detectedFields.push('LBA activo = 4096 B (ds:12)');
      } else if (ds === 9) {
        result.lbaSize = 512;
        result.detectedFields.push('LBA activo = 512 B (ds:9)');
      }
    } else if (dataSizeMatch) {
      const bytes = Number(dataSizeMatch[1]);
      if (bytes === 4096 || bytes === 512) {
        result.lbaSize = bytes;
        result.detectedFields.push(`LBA activo = ${bytes} B`);
      }
    }
  }

  // 3. Parse npwg (Namespace Preferred Write Granularity — NVMe spec stores 0-based value, or users report sectors)
  const npwgMatch = rawText.match(/\bnpwg\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  if (npwgMatch) {
    const rawVal = npwgMatch[1];
    const parsed = rawVal.toLowerCase().startsWith('0x') ? parseInt(rawVal, 16) : parseInt(rawVal, 10);
    if (!Number.isNaN(parsed) && parsed > 0) {
      result.npwg = String(parsed);
      result.detectedFields.push(`npwg = ${parsed}`);
    }
  }

  // 4. Parse npwa (Namespace Preferred Write Alignment)
  const npwaMatch = rawText.match(/\bnpwa\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/i);
  if (npwaMatch) {
    const rawVal = npwaMatch[1];
    const parsed = rawVal.toLowerCase().startsWith('0x') ? parseInt(rawVal, 16) : parseInt(rawVal, 10);
    if (!Number.isNaN(parsed) && parsed > 0) {
      result.npwa = String(parsed);
      result.detectedFields.push(`npwa = ${parsed}`);
    }
  }

  // 5. Parse sysfs optimal_io_size
  const optIoMatch = rawText.match(/\boptimal_io_size\s*[:=]?\s*(\d+)/i);
  if (optIoMatch) {
    const parsed = parseInt(optIoMatch[1], 10);
    if (!Number.isNaN(parsed) && parsed > 0) {
      result.optimalIoSize = String(parsed);
      result.detectedFields.push(`optimal_io_size = ${parsed} B`);
    }
  }

  return result;
}
