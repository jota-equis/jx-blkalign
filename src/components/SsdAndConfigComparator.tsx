import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowLeftRight, CheckCircle2 } from 'lucide-react';
import type {
  FilesystemType,
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import { NVME_PRESETS } from '../lib/nvmePresets';
import { calculateNvmeGeometry, formatNumber } from '../lib/geometryEngine';
import { BENCHMARK_PRESETS, simulateBenchmark } from '../lib/benchmarkEngine';
import type { CloudSsdCatalogEntry } from '../lib/firebaseClient';

interface SsdAndConfigComparatorProps {
  configA: OptimizerConfig;
  profileA: SsdHardwareProfile;
  calcA: GeometryCalculationResult;
  sharedCatalog: CloudSsdCatalogEntry[];
}

const FILESYSTEMS: FilesystemType[] = ['xfs', 'ext4', 'btrfs', 'f2fs', 'zfs'];

export function SsdAndConfigComparator({
  configA,
  profileA,
  calcA,
  sharedCatalog,
}: SsdAndConfigComparatorProps) {
  // Build candidate SSD list (Active SSD + Built-in Presets + Shared Catalog)
  const candidateProfiles = useMemo(() => {
    const map = new Map<string, { id: string; label: string; profile: SsdHardwareProfile }>();
    map.set('active', {
      id: 'active',
      label: `Mismo SSD (${profileA.modelName})`,
      profile: profileA,
    });
    for (const preset of NVME_PRESETS) {
      map.set(`preset:${preset.id}`, {
        id: `preset:${preset.id}`,
        label: preset.label,
        profile: preset.profile,
      });
    }
    for (const entry of sharedCatalog) {
      if (!map.has(`cat:${entry.id}`)) {
        map.set(`cat:${entry.id}`, {
          id: `cat:${entry.id}`,
          label: `${entry.modelName} (Catálogo)`,
          profile: entry.profile,
        });
      }
    }
    return Array.from(map.values());
  }, [profileA, sharedCatalog]);

  const defaultBId = candidateProfiles.find((c) => c.id !== 'active')?.id ?? 'active';

  const [slotBProfileId, setSlotBProfileId] = useState<string>(defaultBId);
  const [slotBLba, setSlotBLba] = useState<4096 | 512>(configA.lbaSize === 4096 ? 512 : 4096);
  const [slotBFilesystem, setSlotBFilesystem] = useState<FilesystemType>(
    configA.filesystem === 'xfs' ? 'ext4' : 'xfs'
  );
  const [slotBOpPercent, setSlotBOpPercent] = useState<number>(configA.opPercent);
  const [benchPresetId, setBenchPresetId] = useState<string>(BENCHMARK_PRESETS[0].id);

  const profileB = useMemo(() => {
    return candidateProfiles.find((c) => c.id === slotBProfileId)?.profile ?? profileA;
  }, [candidateProfiles, slotBProfileId, profileA]);

  const configB: OptimizerConfig = useMemo(
    () => ({
      ...configA,
      modelQuery: profileB.modelName,
      nominalCapacityGB: String(profileB.nominalCapacityGB.value || 1000),
      exactTotalSectors: '',
      lbaSize: slotBLba,
      filesystem: slotBFilesystem,
      opPercent: slotBOpPercent,
    }),
    [configA, profileB, slotBLba, slotBFilesystem, slotBOpPercent]
  );

  const calcB = useMemo(() => calculateNvmeGeometry(configB, profileB), [configB, profileB]);

  const activeBenchPreset = useMemo(
    () => BENCHMARK_PRESETS.find((b) => b.id === benchPresetId) ?? BENCHMARK_PRESETS[0],
    [benchPresetId]
  );

  const simA = useMemo(
    () => simulateBenchmark(activeBenchPreset, configA, profileA, calcA, true),
    [activeBenchPreset, configA, profileA, calcA]
  );
  const simB = useMemo(
    () => simulateBenchmark(activeBenchPreset, configB, profileB, calcB, true),
    [activeBenchPreset, configB, profileB, calcB]
  );

  const metricsA = useMemo(() => {
    const is4k = configA.lbaSize === 4096;
    return {
      iops: is4k ? simA.iops4Kn : simA.iops512e,
      throughput: is4k ? simA.throughput4KnMBs : simA.throughput512eMBs,
      p99: is4k ? simA.p99Latency4KnUs : simA.p99Latency512eUs,
      waf: is4k ? simA.waf4Kn : simA.waf512e,
    };
  }, [configA.lbaSize, simA]);

  const metricsB = useMemo(() => {
    const is4k = configB.lbaSize === 4096;
    return {
      iops: is4k ? simB.iops4Kn : simB.iops512e,
      throughput: is4k ? simB.throughput4KnMBs : simB.throughput512eMBs,
      p99: is4k ? simB.p99Latency4KnUs : simB.p99Latency512eUs,
      waf: is4k ? simB.waf4Kn : simB.waf512e,
    };
  }, [configB.lbaSize, simB]);

  const chartPerfData = useMemo(
    () => [
      {
        metric: 'IOPS (k)',
        A: Number((metricsA.iops / 1000).toFixed(1)),
        B: Number((metricsB.iops / 1000).toFixed(1)),
      },
      {
        metric: 'MB/s (÷10)',
        A: Number((metricsA.throughput / 10).toFixed(1)),
        B: Number((metricsB.throughput / 10).toFixed(1)),
      },
      {
        metric: 'p99 (μs)',
        A: Number(metricsA.p99.toFixed(1)),
        B: Number(metricsB.p99.toFixed(1)),
      },
    ],
    [metricsA, metricsB]
  );

  const iopsDeltaPct =
    metricsB.iops > 0 ? Math.round(((metricsA.iops - metricsB.iops) / metricsB.iops) * 100) : 0;
  const latDeltaPct =
    metricsB.p99 > 0 ? Math.round(((metricsB.p99 - metricsA.p99) / metricsB.p99) * 100) : 0;
  const wafDeltaPct =
    metricsB.waf > 0 ? Math.round(((metricsB.waf - metricsA.waf) / metricsB.waf) * 100) : 0;

  const applyQuickScenario = (mode: '512e' | 'zfs' | 'ext4') => {
    setSlotBProfileId('active');
    setSlotBOpPercent(configA.opPercent);
    if (mode === '512e') {
      setSlotBLba(configA.lbaSize === 4096 ? 512 : 4096);
      setSlotBFilesystem(configA.filesystem);
    } else if (mode === 'zfs') {
      setSlotBLba(configA.lbaSize);
      setSlotBFilesystem('zfs');
    } else {
      setSlotBLba(configA.lbaSize);
      setSlotBFilesystem(configA.filesystem === 'ext4' ? 'xfs' : 'ext4');
    }
  };

  return (
    <section
      id="ssd-comparator"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Comparativa directa lado a lado · Hardware NAND, LBA, Filesystem y rendimiento analítico
            </p>
            <h2 className="text-xl font-bold text-[#0B1215] dark:text-[#F8F7F4] mt-0.5 flex items-center gap-2">
              <ArrowLeftRight className="w-5 h-5 text-[#0057FF] dark:text-blue-400 shrink-0" />
              <span>Comparador de SSDs y Configuraciones (A vs B)</span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => applyQuickScenario('512e')}
              className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] hover:border-[#0057FF] hover:text-[#0057FF] text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap cursor-pointer"
            >
              Mismo SSD ({configA.lbaSize === 4096 ? '4Kn vs 512e' : '512e vs 4Kn'})
            </button>
            <button
              type="button"
              onClick={() => applyQuickScenario('ext4')}
              className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] hover:border-[#0057FF] hover:text-[#0057FF] text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap cursor-pointer"
            >
              {configA.filesystem.toUpperCase()} vs {configA.filesystem === 'ext4' ? 'XFS' : 'EXT4'}
            </button>
            <button
              type="button"
              onClick={() => applyQuickScenario('zfs')}
              className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] hover:border-[#0057FF] hover:text-[#0057FF] text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors whitespace-nowrap cursor-pointer"
            >
              Contrastar con ZFS
            </button>
          </div>
        </div>

        {/* Slot B Configuration Controls */}
        <div className="p-3.5 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3 items-end">
          <div className="sm:col-span-2 space-y-1">
            <label
              htmlFor="cmp-slot-b-model"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Configuración B — Modelo SSD
            </label>
            <select
              id="cmp-slot-b-model"
              value={slotBProfileId}
              onChange={(e) => setSlotBProfileId(e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            >
              {candidateProfiles.map((cand) => (
                <option key={cand.id} value={cand.id}>
                  {cand.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="cmp-slot-b-lba"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              LBA (B)
            </label>
            <select
              id="cmp-slot-b-lba"
              value={slotBLba}
              onChange={(e) => setSlotBLba(Number(e.target.value) as 4096 | 512)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            >
              <option value={4096}>4096 B (4Kn)</option>
              <option value={512}>512 B (512e)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="cmp-slot-b-fs"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Filesystem (B)
            </label>
            <select
              id="cmp-slot-b-fs"
              value={slotBFilesystem}
              onChange={(e) => setSlotBFilesystem(e.target.value as FilesystemType)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs font-mono uppercase text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            >
              {FILESYSTEMS.map((fs) => (
                <option key={fs} value={fs}>
                  {fs.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="cmp-slot-b-op"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              OP (B): <span className="font-mono tabular-nums">{slotBOpPercent}%</span>
            </label>
            <input
              id="cmp-slot-b-op"
              type="range"
              min={0}
              max={25}
              step={1}
              value={slotBOpPercent}
              onChange={(e) => setSlotBOpPercent(Number(e.target.value))}
              className="w-full accent-[#0057FF] cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* Visual Chart + KPI Delta Row */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
            Perfil de carga comparado
          </div>
          <select
            aria-label="Perfil de benchmark para comparativa"
            value={benchPresetId}
            onChange={(e) => setBenchPresetId(e.target.value)}
            className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-1.5 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
          >
            {BENCHMARK_PRESETS.map((bp) => (
              <option key={bp.id} value={bp.id}>
                {bp.tool.toUpperCase()} · {bp.shortLabel} (BS {bp.blockSizeKiB}K · QD{bp.queueDepth})
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-7 h-[230px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartPerfData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
                <XAxis
                  dataKey="metric"
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'Fira Code, monospace' }}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'Fira Code, monospace' }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#020D19',
                    borderColor: '#1E293B',
                    color: '#F8F7F4',
                    fontSize: '12px',
                    fontFamily: 'Fira Code, monospace',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar
                  dataKey="A"
                  name={`A: ${profileA.modelName} (${configA.lbaSize === 4096 ? '4Kn' : '512e'} · ${configA.filesystem.toUpperCase()})`}
                  fill="#0057FF"
                  radius={[4, 4, 0, 0]}
                  barSize={32}
                />
                <Bar
                  dataKey="B"
                  name={`B: ${profileB.modelName} (${configB.lbaSize === 4096 ? '4Kn' : '512e'} · ${configB.filesystem.toUpperCase()})`}
                  fill="#064E3B"
                  radius={[4, 4, 0, 0]}
                  barSize={32}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="lg:col-span-5 space-y-3">
            <div className="p-3.5 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 space-y-2.5 text-xs">
              <div className="font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                Ventaja analítica (A frente a B)
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums">
                <span className="text-slate-600 dark:text-slate-400">IOPS</span>
                <span
                  className={
                    iopsDeltaPct >= 0
                      ? 'text-[#064E3B] dark:text-emerald-400 font-semibold'
                      : 'text-[#9A0002] dark:text-rose-400 font-semibold'
                  }
                >
                  {formatNumber(metricsA.iops)} vs {formatNumber(metricsB.iops)} ({iopsDeltaPct >= 0 ? '+' : ''}
                  {iopsDeltaPct}%)
                </span>
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums">
                <span className="text-slate-600 dark:text-slate-400">Throughput</span>
                <span className="text-[#0B1215] dark:text-[#F8F7F4]">
                  {formatNumber(metricsA.throughput, 1)} vs {formatNumber(metricsB.throughput, 1)} MB/s
                </span>
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums">
                <span className="text-slate-600 dark:text-slate-400">Latencia p99</span>
                <span
                  className={
                    latDeltaPct >= 0
                      ? 'text-[#064E3B] dark:text-emerald-400 font-semibold'
                      : 'text-[#9A0002] dark:text-rose-400 font-semibold'
                  }
                >
                  {formatNumber(metricsA.p99, 1)} vs {formatNumber(metricsB.p99, 1)} μs (
                  {latDeltaPct >= 0 ? `-${latDeltaPct}%` : `+${Math.abs(latDeltaPct)}%`})
                </span>
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums">
                <span className="text-slate-600 dark:text-slate-400">WAF estimado</span>
                <span
                  className={
                    wafDeltaPct >= 0
                      ? 'text-[#064E3B] dark:text-emerald-400 font-semibold'
                      : 'text-[#9A0002] dark:text-rose-400 font-semibold'
                  }
                >
                  {metricsA.waf.toFixed(2)}x vs {metricsB.waf.toFixed(2)}x
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Technical Diff Matrix */}
      <div className="p-5 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#E2DFD7] dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <th className="py-2 pr-3 font-medium">Parámetro técnico</th>
              <th className="py-2 px-3 font-medium text-[#0057FF] dark:text-blue-400">
                Configuración A (Activa)
              </th>
              <th className="py-2 pl-3 font-medium text-[#064E3B] dark:text-emerald-400">
                Configuración B (Contraste)
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E2DFD7] dark:divide-slate-800 font-mono">
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">Modelo y Controladora</td>
              <td className="py-2 px-3 text-[#0B1215] dark:text-[#F8F7F4]">
                {profileA.modelName} · {profileA.controller.value} ({profileA.nandChannels.value}ch)
              </td>
              <td className="py-2 pl-3 text-[#0B1215] dark:text-[#F8F7F4]">
                {profileB.modelName} · {profileB.controller.value} ({profileB.nandChannels.value}ch)
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">NAND y Erase Block</td>
              <td className="py-2 px-3 text-slate-700 dark:text-slate-300">
                {profileA.nandType.value} · Pág {profileA.pageSizeKiB.value} KiB · EB {profileA.eraseBlockMiB.value} MiB
              </td>
              <td className="py-2 pl-3 text-slate-700 dark:text-slate-300">
                {profileB.nandType.value} · Pág {profileB.pageSizeKiB.value} KiB · EB {profileB.eraseBlockMiB.value} MiB
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">LBA · Alineación Maestra A</td>
              <td className="py-2 px-3 tabular-nums text-slate-700 dark:text-slate-300">
                {configA.lbaSize} B · A = {calcA.layers.masterAlignmentMiB} MiB
              </td>
              <td className="py-2 pl-3 tabular-nums text-slate-700 dark:text-slate-300">
                {configB.lbaSize} B · A = {calcB.layers.masterAlignmentMiB} MiB
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">Capacidad Útil / Reserva OP</td>
              <td className="py-2 px-3 tabular-nums text-slate-700 dark:text-slate-300">
                {calcA.usableCapacityGiB.toFixed(1)} GiB · OP {calcA.opActualPercent.toFixed(1)}% ({calcA.opReservedGiB.toFixed(1)} GiB)
              </td>
              <td className="py-2 pl-3 tabular-nums text-slate-700 dark:text-slate-300">
                {calcB.usableCapacityGiB.toFixed(1)} GiB · OP {calcB.opActualPercent.toFixed(1)}% ({calcB.opReservedGiB.toFixed(1)} GiB)
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">Resistencia (TBW) y DRAM</td>
              <td className="py-2 px-3 tabular-nums text-slate-700 dark:text-slate-300">
                <span className="inline-flex items-center gap-1">
                  {profileA.tbw.value > profileB.tbw.value && (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#064E3B] dark:text-emerald-400 shrink-0" />
                  )}
                  {formatNumber(profileA.tbw.value)} TBW · {profileA.hasDram.value ? profileA.dramSizeMB.value : 'DRAM-less'}
                </span>
              </td>
              <td className="py-2 pl-3 tabular-nums text-slate-700 dark:text-slate-300">
                <span className="inline-flex items-center gap-1">
                  {profileB.tbw.value > profileA.tbw.value && (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#064E3B] dark:text-emerald-400 shrink-0" />
                  )}
                  {formatNumber(profileB.tbw.value)} TBW · {profileB.hasDram.value ? profileB.dramSizeMB.value : 'DRAM-less'}
                </span>
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">Parámetros Filesystem</td>
              <td className="py-2 px-3 text-slate-700 dark:text-slate-300">
                {configA.filesystem.toUpperCase()}:{' '}
                {configA.filesystem === 'xfs'
                  ? `su=${calcA.layers.xfsSuBytes},sw=${calcA.layers.xfsSw}`
                  : configA.filesystem === 'ext4'
                    ? `stride=${calcA.layers.ext4Stride},sw=${calcA.layers.ext4StripeWidth}`
                    : configA.filesystem === 'zfs'
                      ? `ashift=${calcA.layers.zfsAshift}`
                      : configA.filesystem === 'f2fs'
                        ? `-s ${calcA.layers.f2fsSegsPerSec}`
                        : 'ssd,space_cache=v2'}
              </td>
              <td className="py-2 pl-3 text-slate-700 dark:text-slate-300">
                {configB.filesystem.toUpperCase()}:{' '}
                {configB.filesystem === 'xfs'
                  ? `su=${calcB.layers.xfsSuBytes},sw=${calcB.layers.xfsSw}`
                  : configB.filesystem === 'ext4'
                    ? `stride=${calcB.layers.ext4Stride},sw=${calcB.layers.ext4StripeWidth}`
                    : configB.filesystem === 'zfs'
                      ? `ashift=${calcB.layers.zfsAshift}`
                      : configB.filesystem === 'f2fs'
                        ? `-s ${calcB.layers.f2fsSegsPerSec}`
                        : 'ssd,space_cache=v2'}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
