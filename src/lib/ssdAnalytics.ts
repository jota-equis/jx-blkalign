import type { NandCellType, SsdHardwareProfile } from '../types/nvme';
import { NVME_PRESETS } from './nvmePresets';
import { slugifySsdId, type CloudSsdCatalogEntry } from './firebaseClient';
import { idemaSectors512 } from './geometryEngine';

const ANON_COUNTS_KEY = 'nvme_opt_anon_analysis_counts_v1';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ANON_ENTRIES = 200;
const MAX_ANON_COUNT = 100_000;

export interface AnalyzedSsdMetrics {
  id: string;
  modelName: string;
  shortName: string;
  analysisCount: number;
  nandType: NandCellType;
  pcieGen: number;
  nandChannels: number;
  hasDram: boolean;
  supports4Kn: boolean;
  tbw: number;
  nominalCapacityGB: number;
  tbwPerTb: number;
  speedIndex: number;
  durabilityIndex: number;
  linuxArchIndex: number;
  compositeScore: number;
  specSummary: string;
  source: 'catalog' | 'reference' | 'current';
  profile?: SsdHardwareProfile;
}

export interface CurrentUnitPercentiles {
  speed: number;
  durability: number;
  rarity: number;
  linuxArch: number;
  overall: number;
  speedBasis: string;
  durabilityBasis: string;
  rarityBasis: string;
  linuxArchBasis: string;
  rarityLabel: string;
}

export interface AnonymousSsdStats {
  totalAnalyses: number;
  uniqueModels: number;
  cloudModelsCount: number;
  currentUnit: AnalyzedSsdMetrics;
  percentiles: CurrentUnitPercentiles;
  top3Best: AnalyzedSsdMetrics[];
  top3Lowest: AnalyzedSsdMetrics[];
  radarData: Array<{
    axis: string;
    actual: number;
    mediana: number;
    basis: string;
  }>;
  rankingChartData: Array<{
    name: string;
    fullName: string;
    score: number;
    tier: 'best' | 'lowest';
  }>;
}

interface ReferenceDriveSeed {
  modelName: string;
  controller: string;
  nandChannels: number;
  nandType: NandCellType;
  nandVendor: string;
  nandLayers: string;
  supports4Kn: boolean;
  hasDram: boolean;
  dramSizeMB: string;
  tbw: number;
  nominalCapacityGB: number;
  interfaceSpec: string;
  eraseBlockMiB: number;
  pageSizeKiB: number;
  planesPerDie: number;
  baselineAnalyses: number;
}

// Verified public hardware reference cohort spanning Enterprise, PCIe 5.0, PCIe 4.0 TLC, DRAM-less TLC & Budget QLC
// Used strictly as an anonymous technical baseline alongside live Firestore /ssdCatalog entries.
const REFERENCE_COHORT: ReferenceDriveSeed[] = [
  {
    modelName: 'Kioxia CM7-R 3.84TB (Enterprise)',
    controller: 'Kioxia Enterprise 16-ch',
    nandChannels: 16,
    nandType: 'TLC',
    nandVendor: 'Kioxia',
    nandLayers: '112-layer BiCS5 Enterprise TLC',
    supports4Kn: true,
    hasDram: true,
    dramSizeMB: '4096 MB ECC DDR4',
    tbw: 7008,
    nominalCapacityGB: 3840,
    interfaceSpec: 'PCIe 5.0 x4, NVMe 2.0',
    eraseBlockMiB: 16,
    pageSizeKiB: 16,
    planesPerDie: 4,
    baselineAnalyses: 4,
  },
  {
    modelName: 'Micron 7450 PRO 1.92TB (Datacenter)',
    controller: 'Micron 8-ch Enterprise',
    nandChannels: 8,
    nandType: 'TLC',
    nandVendor: 'Micron',
    nandLayers: '176-layer 3D TLC',
    supports4Kn: true,
    hasDram: true,
    dramSizeMB: '2048 MB ECC LPDDR4',
    tbw: 3500,
    nominalCapacityGB: 1920,
    interfaceSpec: 'PCIe 4.0 x4, NVMe 1.4',
    eraseBlockMiB: 8,
    pageSizeKiB: 16,
    planesPerDie: 4,
    baselineAnalyses: 6,
  },
  {
    modelName: 'Crucial T705 2TB',
    controller: 'Phison PS5026-E26',
    nandChannels: 8,
    nandType: 'TLC',
    nandVendor: 'Micron',
    nandLayers: '232-layer 3D TLC',
    supports4Kn: true,
    hasDram: true,
    dramSizeMB: '4096 MB LPDDR4',
    tbw: 1200,
    nominalCapacityGB: 2000,
    interfaceSpec: 'PCIe 5.0 x4, NVMe 2.0',
    eraseBlockMiB: 16,
    pageSizeKiB: 16,
    planesPerDie: 4,
    baselineAnalyses: 7,
  },
  {
    modelName: 'WD Blue SN580 1TB',
    controller: 'SanDisk Polaris 3 (4-ch)',
    nandChannels: 4,
    nandType: 'TLC',
    nandVendor: 'Kioxia / WD',
    nandLayers: '112-layer BiCS5 TLC',
    supports4Kn: false,
    hasDram: false,
    dramSizeMB: 'HMB (DRAM-less)',
    tbw: 600,
    nominalCapacityGB: 1000,
    interfaceSpec: 'PCIe 4.0 x4, NVMe 1.4',
    eraseBlockMiB: 4,
    pageSizeKiB: 16,
    planesPerDie: 2,
    baselineAnalyses: 11,
  },
  {
    modelName: 'Crucial P3 Plus 2TB',
    controller: 'Phison PS5021-E21T',
    nandChannels: 4,
    nandType: 'QLC',
    nandVendor: 'Micron',
    nandLayers: '176-layer 3D QLC',
    supports4Kn: false,
    hasDram: false,
    dramSizeMB: 'HMB (DRAM-less)',
    tbw: 440,
    nominalCapacityGB: 2000,
    interfaceSpec: 'PCIe 4.0 x4, NVMe 1.4',
    eraseBlockMiB: 8,
    pageSizeKiB: 16,
    planesPerDie: 4,
    baselineAnalyses: 14,
  },
  {
    modelName: 'Kingston NV2 1TB',
    controller: 'Phison E21T / SMI SM2267XT',
    nandChannels: 4,
    nandType: 'QLC',
    nandVendor: 'Variable (QLC)',
    nandLayers: '144-layer 3D QLC',
    supports4Kn: false,
    hasDram: false,
    dramSizeMB: 'HMB (DRAM-less)',
    tbw: 320,
    nominalCapacityGB: 1000,
    interfaceSpec: 'PCIe 4.0 x4, NVMe 1.4',
    eraseBlockMiB: 4,
    pageSizeKiB: 16,
    planesPerDie: 2,
    baselineAnalyses: 19,
  },
  {
    modelName: 'Intel 670p 1TB',
    controller: 'Silicon Motion SM2265',
    nandChannels: 4,
    nandType: 'QLC',
    nandVendor: 'Intel / Solidigm',
    nandLayers: '144-layer 3D QLC',
    supports4Kn: false,
    hasDram: true,
    dramSizeMB: '256 MB DDR3L',
    tbw: 370,
    nominalCapacityGB: 1000,
    interfaceSpec: 'PCIe 3.0 x4, NVMe 1.4',
    eraseBlockMiB: 4,
    pageSizeKiB: 16,
    planesPerDie: 2,
    baselineAnalyses: 9,
  },
];

export function loadLocalAnonCounts(): Record<string, number> {
  try {
    const raw = localStorage.getItem(ANON_COUNTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, number> = {};
    let countKeys = 0;
    for (const [k, v] of Object.entries(parsed)) {
      if (countKeys >= MAX_ANON_ENTRIES) break;
      if (typeof k !== 'string' || FORBIDDEN_KEYS.has(k)) continue;
      const safeKey = slugifySsdId(k);
      if (FORBIDDEN_KEYS.has(safeKey)) continue;
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) {
        clean[safeKey] = Math.min(MAX_ANON_COUNT, Math.round(n));
        countKeys += 1;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function recordLocalAnonAnalysis(modelName: string): Record<string, number> {
  const slug = slugifySsdId(modelName);
  const current = loadLocalAnonCounts();
  const next: Record<string, number> = {
    ...current,
    [slug]: Math.min(MAX_ANON_COUNT, (current[slug] ?? 0) + 1),
  };
  try {
    localStorage.setItem(ANON_COUNTS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota error
  }
  return next;
}

function parsePcieGen(interfaceSpec: string): number {
  const s = (interfaceSpec || '').toLowerCase();
  if (s.includes('5.0') || s.includes('gen5') || s.includes('gen 5')) return 5;
  if (s.includes('4.0') || s.includes('gen4') || s.includes('gen 4')) return 4;
  if (s.includes('3.0') || s.includes('gen3') || s.includes('gen 3')) return 3;
  return 4;
}

function shortenModelName(modelName: string): string {
  const clean = modelName.replace(/\([^)]*\)/g, '').trim();
  return clean.length > 24 ? `${clean.slice(0, 22).trim()}…` : clean;
}

const STATIC_REFERENCE_TIMESTAMP = '2026-01-01T00:00:00.000Z';

function seedToProfile(seed: ReferenceDriveSeed): SsdHardwareProfile {
  const totalSectors512 = idemaSectors512(seed.nominalCapacityGB).toString();
  return {
    modelName: seed.modelName,
    controller: { value: seed.controller, status: 'verified' },
    nandChannels: { value: seed.nandChannels, status: 'verified' },
    nandType: { value: seed.nandType, status: 'verified' },
    nandVendor: { value: seed.nandVendor, status: 'verified' },
    nandLayers: { value: seed.nandLayers, status: 'verified' },
    dieDensityGb: { value: 512, status: 'estimated' },
    supports4Kn: { value: seed.supports4Kn, status: 'verified' },
    pageSizeKiB: { value: seed.pageSizeKiB, status: 'estimated' },
    planesPerDie: { value: seed.planesPerDie, status: 'estimated' },
    eraseBlockMiB: { value: seed.eraseBlockMiB, status: 'estimated' },
    hasDram: { value: seed.hasDram, status: 'verified' },
    dramSizeMB: { value: seed.dramSizeMB, status: 'verified' },
    tbw: { value: seed.tbw, status: 'verified' },
    nominalCapacityGB: { value: seed.nominalCapacityGB, status: 'verified' },
    defaultTotalSectors512: { value: totalSectors512, status: 'estimated' },
    interfaceSpec: { value: seed.interfaceSpec, status: 'verified' },
    wafExpectation:
      seed.nandType === 'QLC'
        ? 'WAF elevado en escrituras sostenidas; aplicar OP >= 15% y alineación estricta al Superblock.'
        : 'WAF controlado con alineación a Superblock y 10% OP estático.',
    warnings: [],
    sources: [],
    lookedUpAt: STATIC_REFERENCE_TIMESTAMP,
  };
}

const PRECOMPUTED_REFERENCE_PROFILES: Array<{
  id: string;
  baselineAnalyses: number;
  profile: SsdHardwareProfile;
}> = REFERENCE_COHORT.map((seed) => {
  const profile = seedToProfile(seed);
  return {
    id: slugifySsdId(profile.modelName),
    baselineAnalyses: seed.baselineAnalyses,
    profile,
  };
});

const PRESET_BASELINES: Record<string, number> = {
  'samsung-990-pro-2tb': 24,
  'wd-sn850x-1tb': 16,
  'kioxia-exceria-pro-1tb': 10,
  'solidigm-p44-pro-2tb': 12,
};

const PRECOMPUTED_PRESET_ENTRIES: Array<{
  id: string;
  baselineAnalyses: number;
  profile: SsdHardwareProfile;
}> = NVME_PRESETS.map((preset) => ({
  id: slugifySsdId(preset.profile.modelName),
  baselineAnalyses: PRESET_BASELINES[preset.id] ?? 8,
  profile: preset.profile,
}));

export function scoreSsdProfile(
  profile: SsdHardwareProfile,
  analysisCount: number,
  source: AnalyzedSsdMetrics['source']
): AnalyzedSsdMetrics {
  const id = slugifySsdId(profile.modelName);
  const pcieGen = parsePcieGen(profile.interfaceSpec.value);
  const channels = Math.max(1, Number(profile.nandChannels.value) || 4);
  const nandType = profile.nandType.value;
  const hasDram = Boolean(profile.hasDram.value);
  const supports4Kn = Boolean(profile.supports4Kn.value);
  const planes = Math.max(1, Number(profile.planesPerDie.value) || 2);
  const eraseBlock = Math.max(1, Number(profile.eraseBlockMiB.value) || 8);
  const capacityGB = Math.max(120, Number(profile.nominalCapacityGB.value) || 1000);
  const tbw = Math.max(0, Number(profile.tbw.value) || 0);
  const tbwPerTb = Math.round(tbw / (capacityGB / 1000));

  // 1. Speed Index (0..100) based on PCIe gen, NAND channels, DRAM, cell type, planes
  const genScore = pcieGen >= 5 ? 44 : pcieGen === 4 ? 34 : 21;
  const channelScore = Math.min(26, Math.round((channels / 8) * 20 + (channels > 8 ? 6 : 0)));
  const dramSpeedScore = hasDram ? 16 : 5;
  const nandSpeedScore =
    nandType === 'SLC' ? 10 : nandType === 'MLC' ? 9 : nandType === 'TLC' ? 8 : 3;
  const planeScore = planes >= 4 ? 4 : 2;
  const speedIndex = Math.min(100, genScore + channelScore + dramSpeedScore + nandSpeedScore + planeScore);

  // 2. Durability Index (0..100) based on normalized TBW/TB + NAND cell endurance class
  // 200 TBW/TB -> ~24, 600 TBW/TB -> ~55, 1800+ TBW/TB -> ~74
  const tbwScore =
    tbwPerTb <= 0
      ? 25
      : Math.min(75, Math.round(22 * Math.log2(Math.max(1, tbwPerTb / 120)) + 16));
  const cellEnduranceScore =
    nandType === 'SLC' ? 25 : nandType === 'MLC' ? 22 : nandType === 'TLC' ? 16 : 4;
  const durabilityIndex = Math.min(100, Math.max(5, tbwScore + cellEnduranceScore));

  // 3. Linux / NVMe Architecture Index (0..100): 4Kn native, DRAM, channel parallelism, Superblock, low-WAF NAND
  const arch4Kn = supports4Kn ? 40 : 8;
  const archDram = hasDram ? 25 : 6;
  const archParallel = channels >= 8 ? 15 : 8;
  const archBlock = eraseBlock >= 8 && eraseBlock <= 16 ? 12 : 8;
  const archNand = nandType === 'QLC' ? 2 : 8;
  const linuxArchIndex = Math.min(100, arch4Kn + archDram + archParallel + archBlock + archNand);

  const compositeScore = Math.round(
    speedIndex * 0.38 + durabilityIndex * 0.37 + linuxArchIndex * 0.25
  );

  const specSummary = `PCIe ${pcieGen}.0 · ${nandType} · ${tbwPerTb} TBW/TB · ${hasDram ? 'DRAM' : 'HMB'}${supports4Kn ? ' · 4Kn' : ''}`;

  return {
    id,
    modelName: profile.modelName,
    shortName: shortenModelName(profile.modelName),
    analysisCount: Math.max(1, Math.round(analysisCount)),
    nandType,
    pcieGen,
    nandChannels: channels,
    hasDram,
    supports4Kn,
    tbw,
    nominalCapacityGB: capacityGB,
    tbwPerTb,
    speedIndex,
    durabilityIndex,
    linuxArchIndex,
    compositeScore,
    specSummary,
    source,
    profile,
  };
}

function computePercentile(value: number, allValues: number[], invert = false): number {
  if (allValues.length <= 1) return 50;
  let below = 0;
  let equal = 0;
  for (const v of allValues) {
    if (invert) {
      if (v > value) below += 1;
      else if (v === value) equal += 1;
    } else {
      if (v < value) below += 1;
      else if (v === value) equal += 1;
    }
  }
  const pct = Math.round(((below + 0.5 * equal) / allValues.length) * 100);
  return Math.min(99, Math.max(1, pct));
}

export function buildAnonymousSsdStats(
  currentProfile: SsdHardwareProfile,
  sharedCatalog: CloudSsdCatalogEntry[],
  localCounts: Record<string, number>
): AnonymousSsdStats {
  const byId = new Map<string, AnalyzedSsdMetrics>();
  const baselineById = new Map<string, number>();

  // 1. Seed anonymous reference cohort (precomputed once at module load)
  for (const item of PRECOMPUTED_REFERENCE_PROFILES) {
    baselineById.set(item.id, item.baselineAnalyses);
    const count = item.baselineAnalyses + (localCounts[item.id] ?? 0);
    byId.set(item.id, scoreSsdProfile(item.profile, count, 'reference'));
  }

  // 2. Merge built-in NVME_PRESETS (with realistic baseline counts + local counts)
  for (const item of PRECOMPUTED_PRESET_ENTRIES) {
    baselineById.set(item.id, item.baselineAnalyses);
    const count = item.baselineAnalyses + (localCounts[item.id] ?? 0);
    byId.set(item.id, scoreSsdProfile(item.profile, count, 'reference'));
  }

  // 3. Overlay live anonymous Firestore /ssdCatalog entries (highest priority, no double-counting of localCounts)
  for (const entry of sharedCatalog) {
    const baseRef = baselineById.get(entry.id) ?? 0;
    const mergedCount =
      Math.max(entry.analysisCount, 1) +
      (localCounts[entry.id] ?? 0) +
      baseRef;
    byId.set(entry.id, scoreSsdProfile(entry.profile, mergedCount, 'catalog'));
  }

  // 4. Ensure currently active SSD is represented in the cohort
  const currentId = slugifySsdId(currentProfile.modelName);
  const existingCurrent = byId.get(currentId);
  const currentCount = existingCurrent
    ? existingCurrent.analysisCount
    : Math.max(1, localCounts[currentId] ?? 1);
  const currentUnit = scoreSsdProfile(
    currentProfile,
    currentCount,
    existingCurrent ? existingCurrent.source : 'current'
  );
  byId.set(currentId, currentUnit);

  const allUnits = Array.from(byId.values());
  const totalAnalyses = allUnits.reduce((acc, u) => acc + u.analysisCount, 0);

  const speedPct = computePercentile(
    currentUnit.speedIndex,
    allUnits.map((u) => u.speedIndex)
  );
  const durabilityPct = computePercentile(
    currentUnit.durabilityIndex,
    allUnits.map((u) => u.durabilityIndex)
  );
  // Higher rarity percentile means FEWER analyses than peers
  const rarityPct = computePercentile(
    currentUnit.analysisCount,
    allUnits.map((u) => u.analysisCount),
    true
  );
  const linuxArchPct = computePercentile(
    currentUnit.linuxArchIndex,
    allUnits.map((u) => u.linuxArchIndex)
  );
  const overallPct = computePercentile(
    currentUnit.compositeScore,
    allUnits.map((u) => u.compositeScore)
  );

  const rarityLabel =
    rarityPct >= 75
      ? 'Muy poco frecuente'
      : rarityPct >= 45
        ? 'Frecuencia media'
        : 'Muy consultada';

  const percentiles: CurrentUnitPercentiles = {
    speed: speedPct,
    durability: durabilityPct,
    rarity: rarityPct,
    linuxArch: linuxArchPct,
    overall: overallPct,
    speedBasis: `PCIe ${currentUnit.pcieGen}.0 · ${currentUnit.nandChannels}ch · ${currentUnit.hasDram ? 'DRAM' : 'HMB'}`,
    durabilityBasis: `${currentUnit.tbwPerTb} TBW/TB · ${currentUnit.nandType}`,
    rarityBasis: `${currentUnit.analysisCount} análisis · ${rarityLabel}`,
    linuxArchBasis: `${currentUnit.supports4Kn ? '4Kn nativo' : '512e'} · ${currentUnit.hasDram ? 'DRAM' : 'HMB'}`,
    rarityLabel,
  };

  const sortedBest = [...allUnits].sort(
    (a, b) => b.compositeScore - a.compositeScore || b.durabilityIndex - a.durabilityIndex
  );
  const top3Best = sortedBest.slice(0, 3);
  const top3BestIds = new Set(top3Best.map((u) => u.id));

  const top3Lowest = [...allUnits]
    .filter((u) => !top3BestIds.has(u.id))
    .sort((a, b) => a.compositeScore - b.compositeScore || a.durabilityIndex - b.durabilityIndex)
    .slice(0, 3);

  const radarData = [
    { axis: 'Velocidad', actual: speedPct, mediana: 50, basis: percentiles.speedBasis },
    { axis: 'Durabilidad', actual: durabilityPct, mediana: 50, basis: percentiles.durabilityBasis },
    { axis: 'Rareza', actual: rarityPct, mediana: 50, basis: percentiles.rarityBasis },
    { axis: 'Arq. Linux', actual: linuxArchPct, mediana: 50, basis: percentiles.linuxArchBasis },
  ];

  const rankingChartData = [
    ...top3Best.map((u) => ({
      name: u.shortName.length > 16 ? `${u.shortName.slice(0, 15)}…` : u.shortName,
      fullName: u.modelName,
      score: u.compositeScore,
      tier: 'best' as const,
    })),
    ...top3Lowest.map((u) => ({
      name: u.shortName.length > 16 ? `${u.shortName.slice(0, 15)}…` : u.shortName,
      fullName: u.modelName,
      score: u.compositeScore,
      tier: 'lowest' as const,
    })),
  ];

  return {
    totalAnalyses,
    uniqueModels: allUnits.length,
    cloudModelsCount: sharedCatalog.length,
    currentUnit,
    percentiles,
    top3Best,
    top3Lowest,
    radarData,
    rankingChartData,
  };
}
