import React, { useState } from 'react';
import {
  Bar,
  BarChart,
  Cell,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react';
import type { AnonymousSsdStats, AnalyzedSsdMetrics } from '../lib/ssdAnalytics';
import type { SsdHardwareProfile } from '../types/nvme';

interface AnonymousStatsAsideProps {
  stats: AnonymousSsdStats;
  onSelectProfile?: (profile: SsdHardwareProfile) => void;
}

export function AnonymousStatsAside({
  stats,
  onSelectProfile,
}: AnonymousStatsAsideProps) {
  const [isExpanded, setIsExpanded] = useState(true);
  const [rankingView, setRankingView] = useState<'lists' | 'chart'>('lists');

  const { percentiles, currentUnit } = stats;

  const overallStanding =
    percentiles.overall >= 80
      ? 'Gama alta (Top 20%)'
      : percentiles.overall >= 50
        ? 'Sobre la mediana'
        : percentiles.overall >= 25
          ? 'Gama media-baja'
          : 'Riesgo WAF / Entrada';

  const percentileRows = [
    {
      label: 'Velocidad',
      value: percentiles.speed,
      basis: percentiles.speedBasis,
      barColor: 'bg-[#0057FF] dark:bg-blue-500',
    },
    {
      label: 'Durabilidad',
      value: percentiles.durability,
      basis: percentiles.durabilityBasis,
      barColor: 'bg-emerald-600 dark:bg-emerald-500',
    },
    {
      label: 'Arq. Linux (4Kn/DRAM)',
      value: percentiles.linuxArch,
      basis: percentiles.linuxArchBasis,
      barColor: 'bg-indigo-600 dark:bg-indigo-500',
    },
    {
      label: 'Rareza histórica',
      value: percentiles.rarity,
      basis: percentiles.rarityBasis,
      barColor: 'bg-amber-600 dark:bg-amber-500',
    },
  ];

  const renderRankingRow = (item: AnalyzedSsdMetrics, idx: number, variant: 'best' | 'lowest') => {
    const isCurrent = item.id === currentUnit.id;
    const scoreTone =
      variant === 'best'
        ? 'text-emerald-700 dark:text-emerald-400'
        : 'text-amber-700 dark:text-amber-400';

    return (
      <button
        key={item.id}
        type="button"
        disabled={!item.profile || !onSelectProfile}
        onClick={() => item.profile && onSelectProfile?.(item.profile)}
        title={item.profile ? `Cargar perfil técnico de ${item.modelName}` : item.modelName}
        className={`w-full text-left px-2.5 py-2 rounded-md border transition-colors ${
          isCurrent
            ? 'border-blue-500/70 bg-blue-50/50 dark:bg-blue-950/30'
            : 'border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-slate-50/60 dark:bg-[#101720]/70'
        } ${item.profile && onSelectProfile ? 'cursor-pointer' : 'cursor-default'}`}
      >
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="text-[11px] font-mono font-semibold text-slate-400 tabular-nums shrink-0">
              #{idx + 1}
            </span>
            <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
              {item.shortName}
            </span>
          </div>
          <span className={`text-xs font-mono font-semibold tabular-nums shrink-0 ${scoreTone}`}>
            {item.compositeScore}/100
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
          <span className="truncate">{item.specSummary}</span>
          <span className="tabular-nums shrink-0">{item.analysisCount}×</span>
        </div>
      </button>
    );
  };

  return (
    <aside
      id="anonymous-stats"
      aria-label="Estadísticas anónimas del histórico de SSDs"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Collapsible Header */}
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded((v) => !v)}
        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#0057FF] dark:text-blue-400 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              Estadística anónima NVMe
            </h2>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
            {stats.totalAnalyses} análisis · {stats.uniqueModels} modelos · Unidad actual P{percentiles.overall}
          </p>
        </div>
        <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 shrink-0 whitespace-nowrap">
          <span>{isExpanded ? 'Plegar' : 'Desplegar'}</span>
          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </span>
      </button>

      {isExpanded && (
        <div className="border-t border-[#E2DFD7] dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50/60 dark:bg-[#101720]">
            <div className="p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Unidades analizadas
              </div>
              <div className="text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {stats.totalAnalyses}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                {stats.uniqueModels} modelos distintos
              </div>
            </div>

            <div className="p-3.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Percentil global actual
              </div>
              <div className="text-xl font-mono font-bold tabular-nums text-[#0057FF] dark:text-blue-400 mt-0.5">
                P{percentiles.overall}
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                {overallStanding}
              </div>
            </div>
          </div>

          {/* Radar Chart: Current SSD Percentiles vs Historical Median */}
          <div className="p-4 space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Percentiles vs. histórico
              </h3>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
                {currentUnit.shortName}
              </span>
            </div>

            <div className="h-[192px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <RadarChart cx="50%" cy="52%" outerRadius="70%" data={stats.radarData}>
                  <PolarGrid stroke="#64748b" strokeOpacity={0.25} />
                  <PolarAngleAxis
                    dataKey="axis"
                    tick={{ fill: '#94a3b8', fontSize: 10, fontWeight: 500 }}
                  />
                  <PolarRadiusAxis
                    angle={30}
                    domain={[0, 100]}
                    tick={false}
                    axisLine={false}
                  />
                  <Radar
                    name="Mediana (P50)"
                    dataKey="mediana"
                    stroke="#94a3b8"
                    strokeDasharray="3 3"
                    fill="#94a3b8"
                    fillOpacity={0.08}
                  />
                  <Radar
                    name={currentUnit.shortName}
                    dataKey="actual"
                    stroke="#2563eb"
                    strokeWidth={2}
                    fill="#3b82f6"
                    fillOpacity={0.28}
                  />
                  <Tooltip
                    formatter={(val: unknown, name: unknown) => [`P${Number(val ?? 0)}`, String(name ?? '')]}
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      border: '1px solid #334155',
                      borderRadius: '6px',
                      fontSize: '11px',
                      color: '#f8fafc',
                    }}
                  />
                </RadarChart>
              </ResponsiveContainer>
            </div>

            {/* Tabular Percentile Bars with Explicit Hardware Basis */}
            <div className="space-y-2.5 pt-1">
              {percentileRows.map((row) => (
                <div key={row.label} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {row.label}
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      P{row.value}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${row.barColor}`}
                      style={{ width: `${row.value}%` }}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    {row.basis}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Rankings: Top 3 Best & Top 3 Lowest */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Ranking histórico anónimo
              </h3>
              <div className="flex items-center gap-0.5 p-0.5 rounded bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 text-[11px]">
                <button
                  type="button"
                  onClick={() => setRankingView('lists')}
                  className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    rankingView === 'lists'
                      ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Top 3
                </button>
                <button
                  type="button"
                  onClick={() => setRankingView('chart')}
                  className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    rankingView === 'chart'
                      ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Gráfico
                </button>
              </div>
            </div>

            {rankingView === 'lists' ? (
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                      Top 3 mejores unidades
                    </span>
                    <span className="text-slate-400">Índice técnico</span>
                  </div>
                  <div className="space-y-1.5">
                    {stats.top3Best.map((item, idx) => renderRankingRow(item, idx, 'best'))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-amber-700 dark:text-amber-400">
                      Top 3 no mejores unidades
                    </span>
                    <span className="text-slate-400">Menor índice / +WAF</span>
                  </div>
                  <div className="space-y-1.5">
                    {stats.top3Lowest.map((item, idx) => renderRankingRow(item, idx, 'lowest'))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="h-[200px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={stats.rankingChartData}
                      layout="vertical"
                      margin={{ top: 4, right: 14, left: 4, bottom: 4 }}
                    >
                      <XAxis
                        type="number"
                        domain={[0, 100]}
                        tick={{ fill: '#94a3b8', fontSize: 10 }}
                        axisLine={{ stroke: '#334155', strokeOpacity: 0.4 }}
                        tickLine={false}
                      />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={116}
                        tick={{ fill: '#94a3b8', fontSize: 10 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        formatter={(val: unknown) => [`${Number(val ?? 0)} / 100`, 'Índice técnico']}
                        labelFormatter={(_label, payload) =>
                          payload?.[0]?.payload?.fullName ?? ''
                        }
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          border: '1px solid #334155',
                          borderRadius: '6px',
                          fontSize: '11px',
                          color: '#f8fafc',
                        }}
                      />
                      <Bar dataKey="score" radius={[0, 4, 4, 0]} barSize={14}>
                        {stats.rankingChartData.map((entry, idx) => (
                          <Cell
                            key={`${entry.name}-${idx}`}
                            fill={entry.tier === 'best' ? '#10b981' : '#d97706'}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                    Verde: Top 3 mejores
                  </span>
                  <span className="text-amber-700 dark:text-amber-400 font-medium">
                    Ámbar: Top 3 no mejores
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Privacy Guarantee Footer */}
          <div className="px-4 py-2.5 bg-slate-50/70 dark:bg-[#101720] flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Estadística 100% anónima sin datos personales. Índice calculado sobre PCIe, canales, DRAM, 4Kn y TBW/TB ({stats.cloudModelsCount} del catálogo compartido).
            </span>
          </div>
        </div>
      )}
    </aside>
  );
}
