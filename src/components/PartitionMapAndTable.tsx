import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  FlaskConical,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type {
  CalculatedPartition,
  GeometryCalculationResult,
  NandValidationStatus,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import { formatNumber } from '../lib/geometryEngine';

interface PartitionMapAndTableProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  onChangeConfig: (next: OptimizerConfig) => void;
}

const SEGMENT_COLORS = [
  { bg: 'bg-sky-600 dark:bg-sky-500', text: 'text-white', legend: 'bg-sky-600 dark:bg-sky-500' },
  { bg: 'bg-[#0057FF] dark:bg-blue-500', text: 'text-white', legend: 'bg-[#0057FF] dark:bg-blue-500' },
  { bg: 'bg-indigo-600 dark:bg-indigo-500', text: 'text-white', legend: 'bg-indigo-600 dark:bg-indigo-500' },
  { bg: 'bg-teal-600 dark:bg-teal-500', text: 'text-white', legend: 'bg-teal-600 dark:bg-teal-500' },
  { bg: 'bg-slate-600 dark:bg-slate-500', text: 'text-white', legend: 'bg-slate-600 dark:bg-slate-500' },
  { bg: 'bg-cyan-700 dark:bg-cyan-600', text: 'text-white', legend: 'bg-cyan-700 dark:bg-cyan-600' },
];

interface InspectedSegment {
  id: string;
  label: string;
  mount: string;
  startSector: string;
  endSector: string;
  offsetMiB: number;
  sizeText: string;
  detail: string;
  partition?: CalculatedPartition;
}

export function PartitionMapAndTable({
  config,
  profile,
  calc,
  onChangeConfig,
}: PartitionMapAndTableProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const totalNum = Math.max(1, Number(calc.totalSectors));
  const validation = calc.nandValidation;
  const eraseBlockMiB = Math.max(1, Math.round(validation.eraseBlockBytes / (1024 * 1024)));

  const handleAutoAlignAll = () => {
    const cleanedPartitions = config.partitions.map((p) => ({
      ...p,
      customStartSector: '',
    }));

    // Also reset stacked layer offset overrides if stacked payload misalignment was detected
    const hasStackIssue = validation.violations.some((v) => v.boundaryType === 'stacked_layer');
    const nextTuning =
      hasStackIssue && config.tuning
        ? {
            ...config.tuning,
            paramValues: {
              ...config.tuning.paramValues,
              raid_data_offset: String(calc.layers.masterAlignmentMiB),
              lvm_dataalignment: String(calc.layers.lvmDataAlignmentKiB),
              luks_align_payload: String(calc.layers.luksPayloadAlignSectors512),
            },
          }
        : config.tuning;

    onChangeConfig({
      ...config,
      partitions: cleanedPartitions,
      tuning: nextTuning,
    });
  };

  const handleFixSinglePartition = (partitionId: string) => {
    onChangeConfig({
      ...config,
      partitions: config.partitions.map((p) =>
        p.id === partitionId ? { ...p, customStartSector: '' } : p
      ),
    });
  };

  const handleSimulateMisalignment = () => {
    if (config.partitions.length === 0) return;
    // Classic real-world fdisk/parted 1 MiB offset (2048 sectors @ 512 B or 256 sectors @ 4Kn) + 1 sector offset on p2 if present
    // On a 4/8/16 MiB Erase Block SSD, 1 MiB slices right through Erase Block #0!
    const misalignSector = config.lbaSize === 4096 ? '257' : '2049'; // 1 MiB + 1 LBA -> cuts 4K cell, NAND page AND Erase Block!
    const firstId = config.partitions[0].id;
    onChangeConfig({
      ...config,
      partitions: config.partitions.map((p) =>
        p.id === firstId ? { ...p, customStartSector: misalignSector } : p
      ),
    });
    setSelectedId(firstId);
  };

  // Build proportional visual segments memoized against calc so hovering never rebuilds BigInt maps
  const { gptEnd, opStart, opEnd, opOffsetMiB, segmentDetails } = useMemo(() => {
    const gptStart = '0';
    const computedGptEnd = (BigInt(calc.gptHeaderReservedSectors) - 1n).toString();
    const computedOpStart = calc.usableSectors;
    const computedOpEnd = (BigInt(calc.totalSectors) - 1n).toString();
    const computedOpOffsetMiB = Math.round((Number(calc.usableSectors) * calc.lbaSize) / (1024 * 1024));

    const map = new Map<string, InspectedSegment>();
    map.set('gpt-header', {
      id: 'gpt-header',
      label: 'Cabecera GPT + Relleno de Alineación',
      mount: 'Reservado sistema',
      startSector: gptStart,
      endSector: computedGptEnd,
      offsetMiB: 0,
      sizeText: `${calc.gptHeaderReservedMiB} MiB`,
      detail: `1 × A (${formatNumber(calc.gptHeaderReservedSectors)} sectores). Garantiza que la partición #1 comience exactamente en el límite físico A.`,
    });

    let maxEndExclusive = BigInt(calc.gptHeaderReservedSectors);
    for (const p of calc.partitions) {
      const countBig = BigInt(p.sectorCount);
      if (countBig > 0n) {
        const endExcl = BigInt(p.startSector) + countBig;
        if (endExcl > maxEndExclusive) maxEndExclusive = endExcl;
      }
      map.set(p.id, {
        id: p.id,
        label: `#${p.index} ${p.name}`,
        mount: p.mountPoint,
        startSector: p.startSector,
        endSector: p.endSector,
        offsetMiB: p.offsetMiB,
        sizeText:
          p.sizeGiB >= 1
            ? `${p.sizeGiB.toFixed(2)} GiB (${formatNumber(p.sizeMiB)} MiB)`
            : `${formatNumber(p.sizeMiB)} MiB`,
        detail:
          p.nandAudit.status === 'critical'
            ? `ALERTA NAND: ${p.nandAudit.issues[0]?.title || 'Frontera crítica interrumpida'} · Nodo ${p.deviceNodeSuffix}`
            : `${formatNumber(p.alignmentUnits)} × A exactos · Código GPT ${p.typeCode} · Nodo ${p.deviceNodeSuffix}`,
        partition: p,
      });
    }

    if (BigInt(calc.unallocatedUsableSectors) > 0n) {
      const freeStart = maxEndExclusive.toString();
      const freeEnd = (BigInt(calc.usableSectors) - 1n).toString();
      const freeOffsetMiB = Math.round((Number(freeStart) * calc.lbaSize) / (1024 * 1024));
      map.set('unallocated-usable', {
        id: 'unallocated-usable',
        label: 'Espacio útil sin asignar',
        mount: 'Libre dentro de límite útil',
        startSector: freeStart,
        endSector: freeEnd,
        offsetMiB: freeOffsetMiB,
        sizeText: `${calc.unallocatedUsableGiB.toFixed(2)} GiB`,
        detail: 'Puedes asignarlo marcando una partición como «Resto útil».',
      });
    }

    map.set('op-reserve', {
      id: 'op-reserve',
      label: 'Over-Provisioning (OP) Estático',
      mount: 'Sin particionar (FTL / Wear Leveling)',
      startSector: computedOpStart,
      endSector: computedOpEnd,
      offsetMiB: computedOpOffsetMiB,
      sizeText: `${calc.opReservedGiB.toFixed(2)} GiB (${calc.opActualPercent.toFixed(2)}%)`,
      detail: `${formatNumber(calc.opReservedSectors)} sectores libres al final del disco + tabla GPT secundaria. Reduce WAF y estabiliza IOPS sostenidos.`,
    });

    return {
      gptEnd: computedGptEnd,
      opStart: computedOpStart,
      opEnd: computedOpEnd,
      opOffsetMiB: computedOpOffsetMiB,
      segmentDetails: map,
    };
  }, [calc]);

  const activeInspection =
    (selectedId && segmentDetails.get(selectedId)) ||
    (calc.partitions[0] ? segmentDetails.get(calc.partitions[0].id) : segmentDetails.get('op-reserve'));

  const statusTone = (status: NandValidationStatus) => {
    if (status === 'critical') {
      return {
        box: 'border-rose-300 dark:border-rose-900 bg-rose-50/80 dark:bg-rose-950/35',
        text: 'text-rose-800 dark:text-rose-200',
        sub: 'text-rose-700/90 dark:text-rose-300/90',
        label: 'Corte crítico',
      };
    }
    if (status === 'warning') {
      return {
        box: 'border-amber-300 dark:border-amber-900 bg-amber-50/75 dark:bg-amber-950/30',
        text: 'text-amber-900 dark:text-amber-200',
        sub: 'text-amber-800/90 dark:text-amber-300/90',
        label: 'Aviso',
      };
    }
    return {
      box: 'border-emerald-200 dark:border-emerald-900/80 bg-emerald-50/60 dark:bg-emerald-950/25',
      text: 'text-emerald-800 dark:text-emerald-200',
      sub: 'text-emerald-700/90 dark:text-emerald-300/85',
      label: 'OK',
    };
  };

  const bannerTone = statusTone(validation.overallStatus);

  return (
    <section
      id="partition-map"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Bloque 2 · Mapa visual de alineación, validador automático NAND y tabla exacta
            </p>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
              Geometría LBA ({calc.lbaSize} B) y Fronteras de Superblock
            </h2>
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Total: {formatNumber(calc.totalSectors)} sect. ({calc.totalCapacityGiB.toFixed(2)} GiB)
          </div>
        </div>

        {/* Automatic NAND Boundary & Erase Block Validator Panel */}
        <div
          role={validation.overallStatus === 'critical' ? 'alert' : 'status'}
          className={`mt-4 rounded-md border p-3.5 space-y-3 ${bannerTone.box}`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              {validation.overallStatus === 'critical' ? (
                <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              ) : validation.overallStatus === 'warning' ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className={`text-xs font-semibold ${bannerTone.text}`}>
                  {validation.overallStatus === 'critical'
                    ? `Validador NAND: ${validation.criticalCount} interrupción(es) crítica(s) de celda o Erase Block detectada(s)`
                    : validation.overallStatus === 'warning'
                      ? `Validador NAND: Sin cortes físicos, ${validation.warningCount} advertencia(s) de eficiencia`
                      : `Validador NAND: Geometría íntegra — 0 cortes en celdas (${profile.pageSizeKiB.value} KiB) ni Erase Blocks (${eraseBlockMiB} MiB)`}
                </div>
                <p className={`text-[11px] mt-0.5 ${bannerTone.sub}`}>
                  Auditoría automática en tiempo real de inicio/fin de cada partición y offsets acumulados del stack frente a la física NAND de {profile.modelName}.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {validation.criticalCount > 0 || validation.hasCustomOffsets ? (
                <button
                  type="button"
                  onClick={handleAutoAlignAll}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>Auto-alinear a {calc.layers.masterAlignmentMiB} MiB</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSimulateMisalignment}
                  title="Prueba el validador inyectando un sector típico desalineado (1 MiB + 1 LBA) en la partición #1"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1215] text-slate-700 dark:text-slate-200 hover:border-blue-500 hover:text-[#0057FF] dark:hover:text-blue-400 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>Probar corte de Erase Block</span>
                </button>
              )}
            </div>
          </div>

          {/* 6-Boundary Live Audit Matrix */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {validation.checkedBoundaries.map((chk) => {
              const t = statusTone(chk.status);
              return (
                <div
                  key={chk.id}
                  title={chk.detail}
                  className="rounded border border-slate-200/80 dark:border-slate-800/90 bg-white/85 dark:bg-[#0B1215]/90 px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300 truncate">
                      {chk.label}
                    </span>
                    <span className={`text-[10px] font-mono font-semibold shrink-0 ${t.text}`}>
                      {chk.status === 'ok' ? 'OK' : chk.status === 'warning' ? 'Aviso' : 'Corte'}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {chk.sizeText}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Explicit Violation Alerts with 1-Click Fix */}
          {validation.violations.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-slate-200/70 dark:border-slate-800/80">
              {validation.violations.map((v) => {
                const isCrit = v.severity === 'critical';
                return (
                  <div
                    key={v.id}
                    className={`rounded-md px-3 py-2 flex flex-wrap items-start justify-between gap-2 text-xs border ${
                      isCrit
                        ? 'bg-white dark:bg-[#0B1215] border-rose-200 dark:border-rose-900/80 text-rose-900 dark:text-rose-200'
                        : 'bg-white dark:bg-[#0B1215] border-amber-200 dark:border-amber-900/80 text-amber-900 dark:text-amber-200'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                        {isCrit ? (
                          <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                        )}
                        <span>{v.title}</span>
                        {v.offendingSector && (
                          <span className="font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                            · sector {formatNumber(v.offendingSector)}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                        {v.detail}
                      </p>
                    </div>

                    {v.partitionId && v.scope === 'partition' && v.suggestedStartSector && (
                      <button
                        type="button"
                        onClick={() => handleFixSinglePartition(v.partitionId!)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-300 dark:border-rose-800 text-[11px] font-mono font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Corregir → {formatNumber(v.suggestedStartSector)}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {calc.overflowError && (
          <div
            role="alert"
            className="mt-3 p-3 rounded-md border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-200"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{calc.overflowError}</span>
          </div>
        )}

        {/* Interactive Visual Disk Alignment Map */}
        <div className="mt-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Mapa físico del espacio LBA (haz clic o pasa el cursor sobre cada bloque)</span>
            <span className="font-mono tabular-nums">
              0 → {formatNumber((BigInt(calc.totalSectors) - 1n).toString())}
            </span>
          </div>

          <div
            className="w-full h-12 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-[#101720] flex overflow-hidden select-none"
            role="list"
            aria-label="Mapa visual de particiones y Over-Provisioning"
          >
            {/* Primary GPT Header */}
            <button
              type="button"
              onMouseEnter={() => setSelectedId('gpt-header')}
              onClick={() => setSelectedId('gpt-header')}
              style={{ flexBasis: '3.5%', minWidth: '28px' }}
              className={`h-full bg-slate-400 dark:bg-slate-600 text-white text-[10px] font-mono font-medium flex items-center justify-center border-r border-white/40 dark:border-slate-900/60 transition-opacity cursor-pointer ${
                selectedId === 'gpt-header' ? 'ring-2 ring-inset ring-blue-300' : 'hover:opacity-90'
              }`}
              title={`Cabecera GPT (${calc.gptHeaderReservedMiB} MiB)`}
            >
              GPT
            </button>

            {/* User Partitions */}
            {calc.partitions.map((p, idx) => {
              const rawPct = (Number(p.sectorCount) / totalNum) * 100;
              if (rawPct <= 0) return null;
              const palette = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
              const isSelected = selectedId === p.id;
              const isCritical = p.nandAudit.status === 'critical';
              return (
                <button
                  key={p.id}
                  type="button"
                  onMouseEnter={() => setSelectedId(p.id)}
                  onClick={() => setSelectedId(p.id)}
                  style={{
                    flexGrow: Math.max(2, rawPct),
                    minWidth: '38px',
                    ...(isCritical
                      ? {
                          backgroundImage:
                            'repeating-linear-gradient(-45deg, rgba(159, 18, 57, 0.92), rgba(159, 18, 57, 0.92) 6px, rgba(225, 29, 72, 0.92) 6px, rgba(225, 29, 72, 0.92) 12px)',
                        }
                      : {}),
                  }}
                  className={`h-full ${isCritical ? 'bg-rose-600 text-white' : `${palette.bg} ${palette.text}`} px-1.5 flex flex-col items-center justify-center border-r border-white/30 dark:border-slate-900/50 transition-opacity overflow-hidden cursor-pointer ${
                    isSelected
                      ? 'ring-2 ring-inset ring-white dark:ring-slate-950'
                      : isCritical
                        ? 'ring-2 ring-inset ring-rose-200/80'
                        : 'hover:opacity-90'
                  }`}
                  title={
                    isCritical
                      ? `ALERTA NAND — #${p.index} ${p.name}: ${p.nandAudit.issues[0]?.title}`
                      : `#${p.index} ${p.name} (${p.mountPoint}) — ${p.sizeGiB.toFixed(2)} GiB`
                  }
                >
                  <span className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold truncate max-w-full">
                    {isCritical && <AlertTriangle className="w-3 h-3 shrink-0" />}
                    <span className="truncate">{p.name}</span>
                  </span>
                  <span className="text-[10px] font-mono opacity-90 truncate max-w-full tabular-nums">
                    {isCritical
                      ? 'Corte EB'
                      : p.sizeGiB >= 1
                        ? `${p.sizeGiB.toFixed(0)}G`
                        : `${p.sizeMiB}M`}
                  </span>
                </button>
              );
            })}

            {/* Unallocated usable slack if present */}
            {BigInt(calc.unallocatedUsableSectors) > 0n && (
              <button
                type="button"
                onMouseEnter={() => setSelectedId('unallocated-usable')}
                onClick={() => setSelectedId('unallocated-usable')}
                style={{
                  flexGrow: Math.max(3, (Number(calc.unallocatedUsableSectors) / totalNum) * 100),
                  minWidth: '38px',
                }}
                className={`h-full bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-1.5 flex items-center justify-center border-r border-slate-300 dark:border-slate-700 text-[10px] font-mono cursor-pointer ${
                  selectedId === 'unallocated-usable' ? 'ring-2 ring-inset ring-blue-500' : ''
                }`}
              >
                Libre
              </button>
            )}

            {/* Trailing OP Reserve */}
            <button
              type="button"
              onMouseEnter={() => setSelectedId('op-reserve')}
              onClick={() => setSelectedId('op-reserve')}
              style={{
                flexGrow: Math.max(6, calc.opActualPercent),
                minWidth: '58px',
                backgroundImage:
                  'repeating-linear-gradient(-45deg, rgba(217, 119, 6, 0.22), rgba(217, 119, 6, 0.22) 6px, rgba(217, 119, 6, 0.08) 6px, rgba(217, 119, 6, 0.08) 12px)',
              }}
              className={`h-full bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 px-2 flex flex-col items-center justify-center cursor-pointer ${
                selectedId === 'op-reserve' ? 'ring-2 ring-inset ring-amber-500' : 'hover:opacity-90'
              }`}
              title={`Reserva OP Estático: ${calc.opReservedGiB.toFixed(2)} GiB (${calc.opActualPercent.toFixed(2)}%)`}
            >
              <span className="text-[11px] font-mono font-semibold whitespace-nowrap">
                OP {calc.opActualPercent.toFixed(1)}%
              </span>
              <span className="text-[10px] font-mono opacity-85 whitespace-nowrap tabular-nums">
                {calc.opReservedGiB.toFixed(0)}G
              </span>
            </button>
          </div>

          {/* Interactive Segment Inspector Bar + Erase Block Cross-Section Strip */}
          {activeInspection && (
            <div className="p-3 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {activeInspection.label}
                  </span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="font-mono text-slate-600 dark:text-slate-400">
                    {activeInspection.mount}
                  </span>
                  <div
                    className={`text-[11px] mt-0.5 ${
                      activeInspection.partition?.nandAudit.status === 'critical'
                        ? 'text-rose-600 dark:text-rose-400 font-medium'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {activeInspection.detail}
                  </div>
                </div>
                <div className="font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                  <div>
                    Sectores:{' '}
                    <span className="font-semibold">
                      {formatNumber(activeInspection.startSector)}
                    </span>{' '}
                    →{' '}
                    <span className="font-semibold">
                      {formatNumber(activeInspection.endSector)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Offset: {formatNumber(activeInspection.offsetMiB)} MiB · Tamaño:{' '}
                    {activeInspection.sizeText}
                  </div>
                </div>
              </div>

              {/* Visual Erase Block Boundary Cross-Section for Selected Partition */}
              {activeInspection.partition && (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-slate-600 dark:text-slate-400">
                      Posición del inicio dentro del Erase Block #{formatNumber(activeInspection.partition.nandAudit.eraseBlockIndexStart)} ({eraseBlockMiB} MiB):
                    </span>
                    <span
                      className={`font-mono tabular-nums font-medium ${
                        activeInspection.partition.nandAudit.alignedEraseBlockStart
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {activeInspection.partition.nandAudit.alignedEraseBlockStart
                        ? '0 KiB (frontera exacta)'
                        : `+${formatNumber(Math.round(activeInspection.partition.nandAudit.startByteOffsetInEraseBlock / 1024))} KiB dentro del EB (faltan ${formatNumber(activeInspection.partition.nandAudit.driftKiBToNextEraseBlock)} KiB)`}
                    </span>
                  </div>

                  <div className="relative h-3 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    {activeInspection.partition.nandAudit.alignedEraseBlockStart ? (
                      <div className="h-full w-full bg-emerald-500/30 dark:bg-emerald-500/25 flex items-center">
                        <div className="h-full w-1 bg-emerald-600 dark:bg-emerald-400" />
                      </div>
                    ) : (
                      <>
                        <div
                          className="h-full bg-rose-500/35 dark:bg-rose-500/40"
                          style={{
                            width: `${Math.max(
                              2,
                              Math.min(
                                98,
                                (activeInspection.partition.nandAudit.startByteOffsetInEraseBlock /
                                  validation.eraseBlockBytes) *
                                  100
                              )
                            )}%`,
                          }}
                        />
                        <div
                          className="absolute top-0 bottom-0 w-1 bg-rose-600 dark:bg-rose-400"
                          style={{
                            left: `${Math.max(
                              1,
                              Math.min(
                                98,
                                (activeInspection.partition.nandAudit.startByteOffsetInEraseBlock /
                                  validation.eraseBlockBytes) *
                                  100
                              )
                            )}%`,
                          }}
                        />
                      </>
                    )}
                  </div>
                  <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-400">
                    <span>0 MiB (inicio EB)</span>
                    <span>{(eraseBlockMiB / 2).toFixed(1)} MiB</span>
                    <span>{eraseBlockMiB} MiB (fin EB)</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Exact Partitioning Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="py-2.5 px-4">Partición</th>
              <th className="py-2.5 px-3">Montaje</th>
              <th className="py-2.5 px-3 text-right">Offset (MiB)</th>
              <th className="py-2.5 px-3 text-right">Tamaño</th>
              <th className="py-2.5 px-3 text-right">Sector Inicio</th>
              <th className="py-2.5 px-3 text-right">Sector Fin</th>
              <th className="py-2.5 px-4 text-right">Auditoría NAND / A</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80 text-xs">
            {/* GPT Header row */}
            <tr
              onClick={() => setSelectedId('gpt-header')}
              className={`cursor-pointer transition-colors ${
                selectedId === 'gpt-header'
                  ? 'bg-blue-50/70 dark:bg-blue-950/30'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
              }`}
            >
              <td className="py-2.5 px-4 font-mono">GPT + Padding</td>
              <td className="py-2.5 px-3 font-mono">—</td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums">0</td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                {calc.gptHeaderReservedMiB} MiB
              </td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums">0</td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                {formatNumber(gptEnd)}
              </td>
              <td className="py-2.5 px-4 text-right font-mono">1 × A</td>
            </tr>

            {/* Calculated Partitions */}
            {calc.partitions.map((p, idx) => {
              const palette = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
              const isSelected = selectedId === p.id;
              const isCritical = p.nandAudit.status === 'critical';
              const criticalLabel = !p.nandAudit.aligned4KCell
                ? 'Corte Celda 4K'
                : !p.nandAudit.alignedNandPage
                  ? 'Corte Página NAND'
                  : !p.nandAudit.alignedEraseBlockStart || !p.nandAudit.alignedEraseBlockEnd
                    ? 'Corte Erase Block'
                    : !p.nandAudit.alignedStackedPayload
                      ? 'Desfase Stack'
                      : 'Solapamiento';

              return (
                <tr
                  key={p.id}
                  onClick={() => setSelectedId(p.id)}
                  className={`cursor-pointer transition-colors ${
                    isCritical
                      ? isSelected
                        ? 'bg-rose-100/80 dark:bg-rose-950/50'
                        : 'bg-rose-50/60 dark:bg-rose-950/25 hover:bg-rose-100/60 dark:hover:bg-rose-950/40'
                      : isSelected
                        ? 'bg-blue-50/80 dark:bg-blue-950/40'
                        : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/30'
                  }`}
                >
                  <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    <span className="inline-flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-xs shrink-0 ${
                          isCritical ? 'bg-rose-600 dark:bg-rose-500' : palette.legend
                        }`}
                        aria-hidden="true"
                      />
                      <span className="font-mono">
                        #{p.index} {p.name}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">{p.typeCode}</span>
                    </span>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                    {p.mountPoint}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {formatNumber(p.offsetMiB)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {p.sizeGiB >= 1
                      ? `${p.sizeGiB.toFixed(2)} GiB`
                      : `${formatNumber(p.sizeMiB)} MiB`}
                    <span className="block text-[10px] text-slate-400">
                      {formatNumber(p.sizeMiB)} MiB
                      {p.nandAudit.wasAutoPaddedFromMiB
                        ? ` (auto ↑ de ${p.nandAudit.wasAutoPaddedFromMiB})`
                        : ''}
                    </span>
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                      isCritical && !p.nandAudit.alignedEraseBlockStart
                        ? 'text-rose-700 dark:text-rose-400 font-semibold'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {formatNumber(p.startSector)}
                    {p.nandAudit.hasCustomStart && (
                      <span className="block text-[10px] text-slate-400 font-normal">manual</span>
                    )}
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                      isCritical && !p.nandAudit.alignedEraseBlockEnd
                        ? 'text-rose-700 dark:text-rose-400 font-semibold'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {formatNumber(p.endSector)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                    {!isCritical && p.alignedToA ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                        <Check className="w-3.5 h-3.5" />
                        <span>{formatNumber(p.alignmentUnits)} × A</span>
                      </span>
                    ) : (
                      <div className="inline-flex flex-col items-end gap-0.5">
                        <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-semibold">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>{criticalLabel}</span>
                        </span>
                        {p.nandAudit.hasCustomStart && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFixSinglePartition(p.id);
                            }}
                            className="text-[10px] text-[#0057FF] dark:text-blue-400 hover:underline font-sans font-medium cursor-pointer"
                          >
                            Alinear a {formatNumber(p.nandAudit.suggestedStartSector)}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}

            {/* Unallocated usable slack row if non-zero */}
            {BigInt(calc.unallocatedUsableSectors) > 0n && (
              <tr
                onClick={() => setSelectedId('unallocated-usable')}
                className={`cursor-pointer transition-colors ${
                  selectedId === 'unallocated-usable'
                    ? 'bg-blue-50/70 dark:bg-blue-950/30'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                }`}
              >
                <td className="py-2.5 px-4 font-mono">Espacio útil libre</td>
                <td className="py-2.5 px-3 font-mono">—</td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatNumber(segmentDetails.get('unallocated-usable')?.offsetMiB ?? 0)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {calc.unallocatedUsableGiB.toFixed(2)} GiB
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatNumber(segmentDetails.get('unallocated-usable')?.startSector ?? '0')}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatNumber(segmentDetails.get('unallocated-usable')?.endSector ?? '0')}
                </td>
                <td className="py-2.5 px-4 text-right font-mono">Sin asignar</td>
              </tr>
            )}

            {/* Over-Provisioning Unpartitioned Tail Reserve */}
            <tr
              onClick={() => setSelectedId('op-reserve')}
              className={`cursor-pointer transition-colors ${
                selectedId === 'op-reserve'
                  ? 'bg-amber-50 dark:bg-amber-950/40'
                  : 'bg-amber-50/40 dark:bg-amber-950/20 hover:bg-amber-50/80 dark:hover:bg-amber-950/30'
              }`}
            >
              <td className="py-2.5 px-4 font-mono font-semibold text-amber-900 dark:text-amber-300">
                Reserva OP ({calc.opActualPercent.toFixed(2)}%)
              </td>
              <td className="py-2.5 px-3 font-mono text-amber-800 dark:text-amber-400">
                Sin particionar
              </td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-900 dark:text-amber-300">
                {formatNumber(opOffsetMiB)}
              </td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-900 dark:text-amber-300">
                {calc.opReservedGiB.toFixed(2)} GiB
              </td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-900 dark:text-amber-300">
                {formatNumber(opStart)}
              </td>
              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-900 dark:text-amber-300">
                {formatNumber(opEnd)}
              </td>
              <td className="py-2.5 px-4 text-right font-mono text-amber-800 dark:text-amber-400">
                FTL / GC
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Intermediate Layers & Filesystem Alignment Summary */}
      <div className="p-5 border-t border-[#E2DFD7] dark:border-slate-800 bg-slate-50/60 dark:bg-[#101720]">
        <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-3">
          Parámetros calculados de capas intermedias y sistemas de archivos (opt_io = {Math.round(calc.layers.effectiveOptimalIoBytes / 1024)} KiB · A = {calc.layers.masterAlignmentMiB} MiB)
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 text-xs">
          <div className="flex items-baseline justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800">
            <span className="text-slate-600 dark:text-slate-400">
              LUKS2 {config.stack.luks2 ? '(Activo)' : ''}
            </span>
            <code className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              --align-payload={calc.layers.luksPayloadAlignSectors512}
            </code>
          </div>

          <div className="flex items-baseline justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800">
            <span className="text-slate-600 dark:text-slate-400">
              LVM {config.stack.lvm ? '(Activo)' : ''}
            </span>
            <code className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              pvcreate --dataalignment {calc.layers.lvmDataAlignmentKiB}k
            </code>
          </div>

          <div className="flex items-baseline justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800">
            <span className="text-slate-600 dark:text-slate-400">
              Ext4 {config.filesystem === 'ext4' ? '(Activo)' : ''}
            </span>
            <code className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              -b 4096 -E stride={calc.layers.ext4Stride},stripe_width={calc.layers.ext4StripeWidth}
            </code>
          </div>

          <div className="flex items-baseline justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800">
            <span className="text-slate-600 dark:text-slate-400">
              XFS {config.filesystem === 'xfs' ? '(Activo)' : ''}
            </span>
            <code className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              -b size=4096 -s size={calc.layers.xfsSectorSize} -d su={calc.layers.xfsSuBytes},sw={calc.layers.xfsSw}
            </code>
          </div>

          <div className="flex items-baseline justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800 md:col-span-2">
            <span className="text-slate-600 dark:text-slate-400">
              ZFS {config.filesystem === 'zfs' ? '(Activo)' : ''}
            </span>
            <span className="text-right">
              <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                ashift={calc.layers.zfsAshift}
              </code>
              <span className="text-slate-500 dark:text-slate-400 ml-2">
                — {calc.layers.zfsAshiftReason}
              </span>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
