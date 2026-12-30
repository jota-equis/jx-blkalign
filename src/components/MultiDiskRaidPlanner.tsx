import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Layers,
  Server,
  ShieldCheck,
} from 'lucide-react';
import type {
  FilesystemType,
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import {
  calculateMultiDiskPlan,
  getTopologyMinDrives,
  type MultiDiskTopology,
} from '../lib/multiDiskPlanner';
import { formatNumber } from '../lib/geometryEngine';
import { copyToClipboard, downloadBlob } from '../lib/browserUtils';
import { slugifyModel } from '../lib/sanitize';

interface MultiDiskRaidPlannerProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
}

const TOPOLOGIES: Array<{ id: MultiDiskTopology; label: string }> = [
  { id: 'mdadm_raid10', label: 'mdadm RAID 10 (Striped Mirrors)' },
  { id: 'mdadm_raid5', label: 'mdadm RAID 5 (Paridad simple)' },
  { id: 'mdadm_raid6', label: 'mdadm RAID 6 (Doble paridad)' },
  { id: 'mdadm_raid1', label: 'mdadm RAID 1 (Espejo)' },
  { id: 'mdadm_raid0', label: 'mdadm RAID 0 (Striping)' },
  { id: 'zfs_mirror', label: 'ZFS Striped Mirrors' },
  { id: 'zfs_raidz1', label: 'ZFS RAIDZ1' },
  { id: 'zfs_raidz2', label: 'ZFS RAIDZ2' },
];

const CHUNK_OPTIONS = [64, 128, 256, 512, 1024];

export function MultiDiskRaidPlanner({
  config,
  profile,
  calc,
}: MultiDiskRaidPlannerProps) {
  const [topology, setTopology] = useState<MultiDiskTopology>('mdadm_raid10');
  const [driveCount, setDriveCount] = useState<number>(4);
  const [hotSpares, setHotSpares] = useState<number>(0);
  const [chunkKiB, setChunkKiB] = useState<number>(256);
  const [perDiskOpPercent, setPerDiskOpPercent] = useState<number>(Math.max(7, config.opPercent));
  const [filesystem, setFilesystem] = useState<FilesystemType>(
    config.filesystem === 'zfs' ? 'xfs' : config.filesystem
  );
  const [mountPoint, setMountPoint] = useState<string>('/srv/nvme_pool');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const plan = useMemo(
    () =>
      calculateMultiDiskPlan(
        {
          driveCount,
          hotSpares,
          topology,
          chunkKiB,
          perDiskOpPercent,
          filesystem,
          mountPoint,
        },
        config,
        profile,
        calc
      ),
    [driveCount, hotSpares, topology, chunkKiB, perDiskOpPercent, filesystem, mountPoint, config, profile, calc]
  );

  const minDrives = getTopologyMinDrives(topology);
  const usablePct = plan.rawTotalTiB > 0 ? (plan.usableNetTiB / plan.rawTotalTiB) * 100 : 0;
  const parityPct = plan.rawTotalTiB > 0 ? (plan.parityOverheadTiB / plan.rawTotalTiB) * 100 : 0;
  const opPct = plan.rawTotalTiB > 0 ? (plan.opReservedTotalTiB / plan.rawTotalTiB) * 100 : 0;

  const handleCopyScript = async () => {
    const ok = await copyToClipboard(plan.bashScript);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleDownloadScript = () => {
    const fname = `nvme-array-${slugifyModel(profile.modelName, 32)}-${topology}-${plan.totalDrives}x.sh`;
    downloadBlob(new Blob([plan.bashScript], { type: 'text/x-shellscript;charset=utf-8' }), fname);
  };

  return (
    <section
      id="multi-disk-planner"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Arquitectura multi-NVMe para servidores Linux · Capacidad neta, stripe alineado y despliegue por lote
            </p>
            <h2 className="text-xl font-bold text-[#0B1215] dark:text-[#F8F7F4] mt-0.5 flex items-center gap-2">
              <Server className="w-5 h-5 text-[#0057FF] dark:text-blue-400 shrink-0" />
              <span>Planificador Multi-Disco y Arrays RAID / ZFS</span>
            </h2>
          </div>

          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            Disco base: <span className="text-[#0B1215] dark:text-[#F8F7F4] font-semibold">{profile.modelName}</span> ·{' '}
            {calc.totalCapacityGiB.toFixed(0)} GiB · A={calc.layers.masterAlignmentMiB} MiB
          </div>
        </div>

        {/* Array Configuration Controls */}
        <div className="p-4 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div className="sm:col-span-2 space-y-1">
            <label
              htmlFor="md-topology"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Topología RAID / ZFS
            </label>
            <select
              id="md-topology"
              value={topology}
              onChange={(e) => {
                const next = e.target.value as MultiDiskTopology;
                setTopology(next);
                const nextMin = getTopologyMinDrives(next);
                if (driveCount < nextMin) setDriveCount(nextMin);
              }}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            >
              {TOPOLOGIES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="md-drives"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Discos activos: <span className="font-mono tabular-nums">{plan.activeDrives}</span>
            </label>
            <input
              id="md-drives"
              type="range"
              min={minDrives}
              max={16}
              step={topology === 'mdadm_raid10' || topology === 'zfs_mirror' ? 2 : 1}
              value={Math.max(minDrives, driveCount)}
              onChange={(e) => setDriveCount(Number(e.target.value))}
              className="w-full accent-[#0057FF] cursor-pointer"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="md-spares"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Hot Spares
            </label>
            <select
              id="md-spares"
              value={hotSpares}
              onChange={(e) => setHotSpares(Number(e.target.value))}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            >
              <option value={0}>0 spares</option>
              <option value={1}>1 spare</option>
              <option value={2}>2 spares</option>
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="md-chunk"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              {plan.engine === 'zfs' ? 'Recordsize' : 'Chunk Size'}
            </label>
            <select
              id="md-chunk"
              value={chunkKiB}
              onChange={(e) => setChunkKiB(Number(e.target.value))}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            >
              {CHUNK_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c} KiB
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="md-op"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              OP / disco: <span className="font-mono tabular-nums">{perDiskOpPercent}%</span>
            </label>
            <input
              id="md-op"
              type="range"
              min={0}
              max={25}
              step={1}
              value={perDiskOpPercent}
              onChange={(e) => setPerDiskOpPercent(Number(e.target.value))}
              className="w-full accent-[#0057FF] cursor-pointer"
            />
          </div>
        </div>

        {/* Mount point & FS (for mdadm) */}
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {plan.engine === 'mdadm' && (
            <div className="flex items-center gap-2">
              <label htmlFor="md-fs" className="text-slate-600 dark:text-slate-400 font-medium">
                Filesystem sobre mdadm:
              </label>
              <select
                id="md-fs"
                value={filesystem}
                onChange={(e) => setFilesystem(e.target.value as FilesystemType)}
                className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-2.5 py-1 text-xs font-mono uppercase text-[#0B1215] dark:text-[#F8F7F4]"
              >
                <option value="xfs">XFS</option>
                <option value="ext4">EXT4</option>
                <option value="btrfs">BTRFS</option>
              </select>
            </div>
          )}
          <div className="flex items-center gap-2">
            <label htmlFor="md-mount" className="text-slate-600 dark:text-slate-400 font-medium">
              Punto de montaje:
            </label>
            <input
              id="md-mount"
              type="text"
              value={mountPoint}
              onChange={(e) => setMountPoint(e.target.value)}
              className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-2.5 py-1 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] w-44"
            />
          </div>
        </div>
      </div>

      {/* Fleet Capacity Breakdown Bar + 4-Column KPI Strip */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
              Distribución de capacidad de la flota ({plan.totalDrives} NVMe · {plan.rawTotalTiB.toFixed(2)} TiB brutos)
            </span>
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
              Útil: {usablePct.toFixed(1)}% · Redundancia/Spares: {parityPct.toFixed(1)}% · OP: {opPct.toFixed(1)}%
            </span>
          </div>
          <div className="h-3 w-full rounded-md bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
            <div
              className="h-full bg-[#0057FF]"
              style={{ width: `${usablePct}%` }}
              title={`Útil: ${plan.usableNetTiB.toFixed(2)} TiB`}
            />
            <div
              className="h-full bg-amber-500"
              style={{ width: `${parityPct}%` }}
              title={`Paridad / Spares: ${plan.parityOverheadTiB.toFixed(2)} TiB`}
            />
            <div
              className="h-full bg-[#064E3B]"
              style={{ width: `${opPct}%` }}
              title={`Over-Provisioning: ${plan.opReservedTotalTiB.toFixed(2)} TiB`}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Capacidad Útil Neta</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
              {plan.usableNetTiB.toFixed(2)} <span className="text-xs font-normal text-slate-500">TiB</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Eficiencia {plan.efficiencyPercent.toFixed(1)}% · OP {plan.opReservedTotalTiB.toFixed(2)} TiB
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Tolerancia a Fallos</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#064E3B] dark:text-emerald-400 shrink-0" />
              <span>
                {plan.faultToleranceDrives} {plan.faultToleranceDrives === 1 ? 'disco' : 'discos'}
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Penalización escritura: {plan.writePenaltyFactor}x · Spares: {plan.hotSpares}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Stripe Alineado y FS</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4] flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-[#0057FF] dark:text-blue-400 shrink-0" />
              <span>{plan.fullStripeKiB} KiB</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {plan.engine === 'zfs'
                ? `ashift=${plan.zfsAshift} · recordsize=${plan.alignedChunkKiB}K`
                : `su=${plan.alignedChunkKiB}K · sw=${plan.xfsSw} · stride=${plan.ext4Stride}`}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Rendimiento y TBW Flota</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
              {plan.estimatedSeqReadGBs} / {plan.estimatedSeqWriteGBs}{' '}
              <span className="text-xs font-normal text-slate-500">GB/s</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {formatNumber(plan.estimatedRand4kReadKIOPS)}k R-IOPS · {plan.aggregateTbwPB} PBW flota
            </div>
          </div>
        </div>

        {plan.warnings.length > 0 && (
          <div className="p-3.5 rounded-md border border-amber-300/70 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-1.5">
            {plan.warnings.map((w, idx) => (
              <div key={idx} className="flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Multi-Disk Bash Provisioning Script */}
      <div className="p-5 space-y-3 bg-[#F8F7F4] dark:bg-[#101720]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
            Script de despliegue multi-disco ({plan.totalDrives} unidades · modo seguro por defecto)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyScript}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1215] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#064E3B] dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copiado' : 'Copiar script'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadScript}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0057FF] hover:bg-[#0046CC] text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar .sh</span>
            </button>
          </div>
        </div>

        <div className="bg-[#020D19] text-[#F8F7F4] p-4 rounded-md overflow-x-auto border border-slate-800/80">
          <pre className="text-xs font-mono leading-relaxed whitespace-pre">
            <code>{plan.bashScript}</code>
          </pre>
        </div>
      </div>
    </section>
  );
}
