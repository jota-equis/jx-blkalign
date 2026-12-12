import React, { useState } from 'react';
import { AlertCircle, Check } from 'lucide-react';
import type { GeometryCalculationResult, OptimizerConfig } from '../types/nvme';
import { formatNumber } from '../lib/geometryEngine';

interface PartitionMapAndTableProps {
  config: OptimizerConfig;
  calc: GeometryCalculationResult;
}

const SEGMENT_COLORS = [
  { bg: 'bg-sky-600 dark:bg-sky-500', text: 'text-white', legend: 'bg-sky-600 dark:bg-sky-500' },
  { bg: 'bg-blue-600 dark:bg-blue-500', text: 'text-white', legend: 'bg-blue-600 dark:bg-blue-500' },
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
}

export function PartitionMapAndTable({ config, calc }: PartitionMapAndTableProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const totalNum = Math.max(1, Number(calc.totalSectors));

  // Build proportional visual segments with minimum readable width
  const gptStart = '0';
  const gptEnd = (BigInt(calc.gptHeaderReservedSectors) - 1n).toString();
  const opStart = calc.usableSectors;
  const opEnd = (BigInt(calc.totalSectors) - 1n).toString();
  const opOffsetMiB = Math.round((Number(calc.usableSectors) * calc.lbaSize) / (1024 * 1024));

  const segmentDetails = new Map<string, InspectedSegment>();
  segmentDetails.set('gpt-header', {
    id: 'gpt-header',
    label: 'Cabecera GPT + Relleno de Alineación',
    mount: 'Reservado sistema',
    startSector: gptStart,
    endSector: gptEnd,
    offsetMiB: 0,
    sizeText: `${calc.gptHeaderReservedMiB} MiB`,
    detail: `1 × A (${formatNumber(calc.gptHeaderReservedSectors)} sectores). Garantiza que la partición #1 comience exactamente en el límite físico A.`,
  });

  for (const p of calc.partitions) {
    segmentDetails.set(p.id, {
      id: p.id,
      label: `#${p.index} ${p.name}`,
      mount: p.mountPoint,
      startSector: p.startSector,
      endSector: p.endSector,
      offsetMiB: p.offsetMiB,
      sizeText: p.sizeGiB >= 1 ? `${p.sizeGiB.toFixed(2)} GiB (${formatNumber(p.sizeMiB)} MiB)` : `${formatNumber(p.sizeMiB)} MiB`,
      detail: `${formatNumber(p.alignmentUnits)} × A exactos · Código GPT ${p.typeCode} · Nodo ${p.deviceNodeSuffix}`,
    });
  }

  if (BigInt(calc.unallocatedUsableSectors) > 0n) {
    const lastPart = calc.partitions[calc.partitions.length - 1];
    const freeStart = lastPart
      ? (BigInt(lastPart.endSector) + 1n).toString()
      : calc.gptHeaderReservedSectors;
    const freeEnd = (BigInt(calc.usableSectors) - 1n).toString();
    const freeOffsetMiB = Math.round((Number(freeStart) * calc.lbaSize) / (1024 * 1024));
    segmentDetails.set('unallocated-usable', {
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

  segmentDetails.set('op-reserve', {
    id: 'op-reserve',
    label: 'Over-Provisioning (OP) Estático',
    mount: 'Sin particionar (FTL / Wear Leveling)',
    startSector: opStart,
    endSector: opEnd,
    offsetMiB: opOffsetMiB,
    sizeText: `${calc.opReservedGiB.toFixed(2)} GiB (${calc.opActualPercent.toFixed(2)}%)`,
    detail: `${formatNumber(calc.opReservedSectors)} sectores libres al final del disco + tabla GPT secundaria. Reduce WAF y estabiliza IOPS sostenidos.`,
  });

  const activeInspection =
    (selectedId && segmentDetails.get(selectedId)) ||
    (calc.partitions[0] ? segmentDetails.get(calc.partitions[0].id) : segmentDetails.get('op-reserve'));

  return (
    <section
      id="partition-map"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Bloque 2 · Mapa visual de alineación y tabla de particionamiento exacto
            </p>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
              Geometría LBA ({calc.lbaSize} B) y Fronteras de Superblock
            </h2>
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Total: {formatNumber(calc.totalSectors)} sect. ({calc.totalCapacityGiB.toFixed(2)} GiB)
          </div>
        </div>

        {calc.overflowError && (
          <div
            role="alert"
            className="mt-4 p-3 rounded-md border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-200"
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
            className="w-full h-12 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-[#090D16] flex overflow-hidden select-none"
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
              return (
                <button
                  key={p.id}
                  type="button"
                  onMouseEnter={() => setSelectedId(p.id)}
                  onClick={() => setSelectedId(p.id)}
                  style={{ flexGrow: Math.max(2, rawPct), minWidth: '34px' }}
                  className={`h-full ${palette.bg} ${palette.text} px-1.5 flex flex-col items-center justify-center border-r border-white/30 dark:border-slate-900/50 transition-opacity overflow-hidden cursor-pointer ${
                    isSelected ? 'ring-2 ring-inset ring-white dark:ring-slate-950' : 'hover:opacity-90'
                  }`}
                  title={`#${p.index} ${p.name} (${p.mountPoint}) — ${p.sizeGiB.toFixed(2)} GiB`}
                >
                  <span className="text-[11px] font-mono font-semibold truncate max-w-full">
                    {p.name}
                  </span>
                  <span className="text-[10px] font-mono opacity-85 truncate max-w-full tabular-nums">
                    {p.sizeGiB >= 1 ? `${p.sizeGiB.toFixed(0)}G` : `${p.sizeMiB}M`}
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

          {/* Interactive Segment Inspector Bar */}
          {activeInspection && (
            <div className="p-3 rounded-md bg-slate-50 dark:bg-[#0B101C] border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {activeInspection.label}
                </span>
                <span className="mx-2 text-slate-400">·</span>
                <span className="font-mono text-slate-600 dark:text-slate-400">
                  {activeInspection.mount}
                </span>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {activeInspection.detail}
                </div>
              </div>
              <div className="font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                <div>
                  Sectores: <span className="font-semibold">{formatNumber(activeInspection.startSector)}</span> →{' '}
                  <span className="font-semibold">{formatNumber(activeInspection.endSector)}</span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Offset: {formatNumber(activeInspection.offsetMiB)} MiB · Tamaño: {activeInspection.sizeText}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Exact Partitioning Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 dark:bg-[#0B101C] border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="py-2.5 px-4">Partición</th>
              <th className="py-2.5 px-3">Montaje</th>
              <th className="py-2.5 px-3 text-right">Offset (MiB)</th>
              <th className="py-2.5 px-3 text-right">Tamaño</th>
              <th className="py-2.5 px-3 text-right">Sector Inicio</th>
              <th className="py-2.5 px-3 text-right">Sector Fin</th>
              <th className="py-2.5 px-4 text-right">Alineación A</th>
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
              return (
                <tr
                  key={p.id}
                  onClick={() => setSelectedId(p.id)}
                  className={`cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-blue-50/80 dark:bg-blue-950/40'
                      : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/30'
                  }`}
                >
                  <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    <span className="inline-flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-xs shrink-0 ${palette.legend}`} aria-hidden="true" />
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
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatNumber(p.startSector)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatNumber(p.endSector)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                    {p.alignedToA ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                        <Check className="w-3.5 h-3.5" />
                        <span>{formatNumber(p.alignmentUnits)} × A</span>
                      </span>
                    ) : (
                      <span className="text-rose-600 dark:text-rose-400">Desalineado</span>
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
      <div className="p-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0B101C]">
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
