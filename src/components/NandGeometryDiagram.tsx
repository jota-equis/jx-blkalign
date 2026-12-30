import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { GeometryCalculationResult, SsdHardwareProfile } from '../types/nvme';
import { formatNumber } from '../lib/geometryEngine';

interface NandGeometryDiagramProps {
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
}

const PLANE_COLORS = ['#2563EB', '#0EA5E9', '#4F46E5', '#0D9488', '#6366F1', '#0284C7', '#14B8A6', '#3B82F6'];

export function NandGeometryDiagram({ profile, calc }: NandGeometryDiagramProps) {
  const [view, setView] = useState<'hierarchy' | 'channels'>('hierarchy');
  const [selectedTier, setSelectedTier] = useState<string>('eraseBlock');

  const pageKiB = Math.max(4, profile.pageSizeKiB.value || 16);
  const planes = Math.max(1, profile.planesPerDie.value || 4);
  const channels = Math.max(2, profile.nandChannels.value || 8);
  const eraseBlockMiB = Math.max(1, profile.eraseBlockMiB.value || 8);
  const masterAMiB = calc.layers.masterAlignmentMiB;

  const lba4KnKiB = 4;
  const lba512eKiB = 0.5;
  const planeStripeKiB = pageKiB * planes;
  const fullChannelStripeKiB = pageKiB * planes * channels;
  const eraseBlockKiB = eraseBlockMiB * 1024;
  const masterAKiB = masterAMiB * 1024;

  const pagesPerEraseBlock = Math.round(eraseBlockKiB / pageKiB);
  const lba4KnPerPage = Math.round(pageKiB / lba4KnKiB);
  const lba512ePerPage = Math.round(pageKiB / lba512eKiB);
  const lba4KnPerEraseBlock = Math.round(eraseBlockKiB / lba4KnKiB);
  const stripesPerSuperblock = Math.max(1, Math.round(masterAKiB / fullChannelStripeKiB));

  // Scale hierarchy data (using log2(KiB * 2) for clean visual readability while showing exact KiB in labels/tooltips)
  const hierarchyData = useMemo(
    () => [
      {
        id: 'lba512',
        name: 'Sector 512e',
        sizeKiB: lba512eKiB,
        logScale: Math.log2(lba512eKiB * 4),
        displaySize: '512 B',
        color: '#94A3B8',
        detail: `${lba512ePerPage} sectores lógicos de 512 B por cada página NAND de ${pageKiB} KiB.`,
      },
      {
        id: 'lba4k',
        name: 'Sector 4Kn',
        sizeKiB: lba4KnKiB,
        logScale: Math.log2(lba4KnKiB * 4),
        displaySize: '4 KiB',
        color: '#0EA5E9',
        detail: `${lba4KnPerPage} sectores nativos de 4 KiB por página NAND (8× menos metadatos FTL que 512e).`,
      },
      {
        id: 'page',
        name: 'Página NAND',
        sizeKiB: pageKiB,
        logScale: Math.log2(pageKiB * 4),
        displaySize: `${pageKiB} KiB`,
        color: '#2563EB',
        detail: `Unidad mínima física de lectura/escritura en flash ${profile.nandType.value}. Escribir menos provoca Read-Modify-Write.`,
      },
      {
        id: 'planeStripe',
        name: `Die (${planes} planos)`,
        sizeKiB: planeStripeKiB,
        logScale: Math.log2(planeStripeKiB * 4),
        displaySize: `${planeStripeKiB} KiB`,
        color: '#4F46E5',
        detail: `Operación multi-plano simultánea en un die (${planes} planos × ${pageKiB} KiB = ${planeStripeKiB} KiB).`,
      },
      {
        id: 'channelStripe',
        name: `Stripe (${channels} ch)`,
        sizeKiB: fullChannelStripeKiB,
        logScale: Math.log2(fullChannelStripeKiB * 4),
        displaySize: `${fullChannelStripeKiB >= 1024 ? `${(fullChannelStripeKiB / 1024).toFixed(1)} MiB` : `${fullChannelStripeKiB} KiB`}`,
        color: '#0D9488',
        detail: `Ancho paralelo completo de la controladora: ${channels} canales × ${planes} planos × ${pageKiB} KiB.`,
      },
      {
        id: 'eraseBlock',
        name: 'Erase Block',
        sizeKiB: eraseBlockKiB,
        logScale: Math.log2(eraseBlockKiB * 4),
        displaySize: `${eraseBlockMiB} MiB`,
        color: '#D97706',
        detail: `Unidad mínima de borrado físico: ${formatNumber(pagesPerEraseBlock)} páginas NAND (${formatNumber(lba4KnPerEraseBlock)} sectores 4Kn).`,
      },
      {
        id: 'masterA',
        name: 'Alineación A',
        sizeKiB: masterAKiB,
        logScale: Math.log2(masterAKiB * 4),
        displaySize: `${masterAMiB} MiB`,
        color: '#16A34A',
        detail: `Unidad de Alineación Maestra (${stripesPerSuperblock} stripes completos). Todas las particiones GPT y payloads LUKS2/LVM arrancan en múltiplos de A.`,
      },
    ],
    [
      channels,
      eraseBlockKiB,
      eraseBlockMiB,
      fullChannelStripeKiB,
      lba4KnPerEraseBlock,
      lba4KnPerPage,
      lba512ePerPage,
      masterAKiB,
      masterAMiB,
      pageKiB,
      pagesPerEraseBlock,
      planeStripeKiB,
      planes,
      profile.nandType.value,
      stripesPerSuperblock,
    ]
  );

  // Per-channel stacked breakdown of Erase Block across channels and planes
  const channelData = useMemo(() => {
    const perPlaneKiB = Math.round(eraseBlockKiB / (channels * planes));
    const pagesPerPlane = Math.max(1, Math.round(perPlaneKiB / pageKiB));
    return Array.from({ length: channels }, (_, chIdx) => {
      const row: Record<string, string | number> = {
        channel: `Ch ${chIdx}`,
        pagesPerPlane,
        channelTotalKiB: perPlaneKiB * planes,
      };
      for (let p = 0; p < planes; p++) {
        row[`plane_${p}`] = perPlaneKiB;
      }
      return row;
    });
  }, [channels, eraseBlockKiB, pageKiB, planes]);

  const activeTier = hierarchyData.find((d) => d.id === selectedTier) || hierarchyData[5];

  return (
    <section
      id="nand-diagram"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Visualización física NAND · Recharts
          </p>
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
            Desglose de Bloques de Borrado y Páginas Físicas
          </h2>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800">
          <button
            type="button"
            onClick={() => setView('hierarchy')}
            className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              view === 'hierarchy'
                ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs border border-[#E2DFD7] dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Escala LBA → Erase Block
          </button>
          <button
            type="button"
            onClick={() => setView('channels')}
            className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              view === 'channels'
                ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs border border-[#E2DFD7] dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Canales × Planos ({channels}×{planes})
          </button>
        </div>
      </div>

      {/* Quantitative ratio summary strip */}
      <div className="px-5 py-3.5 bg-slate-50/80 dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
        <div>
          <div className="text-slate-500 dark:text-slate-400">LBAs por Página ({pageKiB} KiB)</div>
          <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
            {lba4KnPerPage} (4Kn) · {lba512ePerPage} (512e)
          </div>
        </div>
        <div>
          <div className="text-slate-500 dark:text-slate-400">Páginas por Erase Block</div>
          <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
            {formatNumber(pagesPerEraseBlock)} páginas ({eraseBlockMiB} MiB)
          </div>
        </div>
        <div>
          <div className="text-slate-500 dark:text-slate-400">Stripe Paralelo Total</div>
          <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
            {fullChannelStripeKiB >= 1024
              ? `${(fullChannelStripeKiB / 1024).toFixed(2)} MiB`
              : `${fullChannelStripeKiB} KiB`}
          </div>
        </div>
        <div>
          <div className="text-slate-500 dark:text-slate-400">Stripes en Alineación A</div>
          <div className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
            {stripesPerSuperblock} × stripe = {masterAMiB} MiB
          </div>
        </div>
      </div>

      {/* Recharts Interactive Viewport */}
      <div className="p-5 space-y-4">
        <div className="h-[290px] w-full">
          {view === 'hierarchy' ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={hierarchyData}
                layout="vertical"
                margin={{ top: 4, right: 24, left: 16, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" horizontal={false} />
                <XAxis
                  type="number"
                  domain={[0, 18]}
                  tickFormatter={(v) => {
                    const kib = Math.pow(2, v) / 4;
                    if (kib < 1) return '512 B';
                    if (kib >= 1024) return `${Math.round(kib / 1024)} MiB`;
                    return `${Math.round(kib)} KiB`;
                  }}
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  axisLine={{ stroke: 'rgba(148,163,184,0.35)' }}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={118}
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  axisLine={{ stroke: 'rgba(148,163,184,0.35)' }}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(37, 99, 235, 0.08)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const item = payload[0].payload as (typeof hierarchyData)[number];
                    return (
                      <div className="rounded-md bg-white dark:bg-[#0F172A] border border-[#E2DFD7] dark:border-slate-700 p-3 shadow-lg text-xs max-w-xs">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {item.name} — <span className="font-mono">{item.displaySize}</span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                          {item.detail}
                        </p>
                      </div>
                    );
                  }}
                />
                <Bar
                  dataKey="logScale"
                  radius={[0, 4, 4, 0]}
                  barSize={22}
                  onClick={(entry) => {
                    if (entry?.id) setSelectedTier(String(entry.id));
                  }}
                  className="cursor-pointer"
                >
                  {hierarchyData.map((entry) => (
                    <Cell
                      key={entry.id}
                      fill={entry.color}
                      fillOpacity={selectedTier === entry.id ? 1 : 0.78}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={channelData} margin={{ top: 8, right: 20, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
                <XAxis
                  dataKey="channel"
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  axisLine={{ stroke: 'rgba(148,163,184,0.35)' }}
                />
                <YAxis
                  unit=" KiB"
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  axisLine={{ stroke: 'rgba(148,163,184,0.35)' }}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(37, 99, 235, 0.08)' }}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0].payload as Record<string, number | string>;
                    return (
                      <div className="rounded-md bg-white dark:bg-[#0F172A] border border-[#E2DFD7] dark:border-slate-700 p-3 shadow-lg text-xs">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono">
                          {label} · Total {formatNumber(Number(row.channelTotalKiB))} KiB
                        </div>
                        <div className="text-slate-600 dark:text-slate-300 mt-1 space-y-0.5 font-mono">
                          <div>{planes} planos × {formatNumber(Number(row.plane_0))} KiB/plano</div>
                          <div>{formatNumber(Number(row.pagesPerPlane))} páginas de {pageKiB} KiB por plano</div>
                        </div>
                      </div>
                    );
                  }}
                />
                {Array.from({ length: planes }, (_, pIdx) => (
                  <Bar
                    key={`plane_${pIdx}`}
                    dataKey={`plane_${pIdx}`}
                    stackId="planes"
                    name={`Plano ${pIdx}`}
                    fill={PLANE_COLORS[pIdx % PLANE_COLORS.length]}
                    radius={pIdx === planes - 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Interactive Tier Inspector Footer */}
        {view === 'hierarchy' ? (
          <div className="p-3 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {activeTier.name}
              </span>
              <span className="mx-2 text-slate-400">·</span>
              <span className="font-mono font-semibold text-[#0057FF] dark:text-blue-400">
                {activeTier.displaySize}
              </span>
              <p className="text-slate-600 dark:text-slate-400 mt-0.5">{activeTier.detail}</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {hierarchyData.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setSelectedTier(d.id)}
                  className={`px-2 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer ${
                    selectedTier === d.id
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {d.displaySize}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>
              Cada barra representa un canal NAND dividido en {planes} planos físicos paralelos para completar un Erase Block de {eraseBlockMiB} MiB.
            </span>
            <div className="flex items-center gap-3 font-mono">
              {Array.from({ length: planes }, (_, idx) => (
                <span key={idx} className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-xs"
                    style={{ backgroundColor: PLANE_COLORS[idx % PLANE_COLORS.length] }}
                  />
                  <span>P{idx}</span>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
