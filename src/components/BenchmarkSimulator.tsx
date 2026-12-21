import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, CloudUpload, Copy, Play, Trash2 } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
import {
  BENCHMARK_PRESETS,
  simulateBenchmark,
  type BenchmarkPreset,
  type BenchmarkTool,
} from '../lib/benchmarkEngine';
import { formatNumber } from '../lib/geometryEngine';
import {
  deleteCloudBenchmark,
  loadCloudBenchmarks,
  saveBenchmarkToCloud,
  type CloudBenchmarkRecord,
} from '../lib/firebaseClient';
import { copyToClipboard } from '../lib/browserUtils';

interface BenchmarkSimulatorProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  authUser: User | null;
}

type MetricView = 'iops' | 'throughput' | 'latency' | 'waf';

export function BenchmarkSimulator({
  config,
  profile,
  calc,
  authUser,
}: BenchmarkSimulatorProps) {
  const [toolFilter, setToolFilter] = useState<'all' | BenchmarkTool>('all');
  const [selectedPresetId, setSelectedPresetId] = useState<string>(BENCHMARK_PRESETS[0].id);
  const [alignedMode, setAlignedMode] = useState<boolean>(true);
  const [metricView, setMetricView] = useState<MetricView>('iops');
  const [isRunning, setIsRunning] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  // Firestore saved benchmarks
  const [savedRuns, setSavedRuns] = useState<CloudBenchmarkRecord[]>([]);
  const [isSavingRun, setIsSavingRun] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const runTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (runTimerRef.current !== null) window.clearTimeout(runTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const visiblePresets = useMemo(
    () =>
      toolFilter === 'all'
        ? BENCHMARK_PRESETS
        : BENCHMARK_PRESETS.filter((p) => p.tool === toolFilter),
    [toolFilter]
  );

  const activePreset: BenchmarkPreset = useMemo(
    () => BENCHMARK_PRESETS.find((p) => p.id === selectedPresetId) || BENCHMARK_PRESETS[0],
    [selectedPresetId]
  );

  const result = useMemo(
    () => simulateBenchmark(activePreset, config, profile, calc, alignedMode),
    [activePreset, config, profile, calc, alignedMode]
  );

  // Load saved cloud benchmark runs when authenticated
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid) {
      setSavedRuns([]);
      return;
    }
    let cancelled = false;
    void loadCloudBenchmarks(uid)
      .then((rows) => {
        if (!cancelled) setSavedRuns(rows);
      })
      .catch((err) => {
        console.error('Error cargando benchmarks en Firestore:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [authUser?.uid]);

  const handleRunSimulation = () => {
    setIsRunning(true);
    setSaveFeedback(null);
    if (runTimerRef.current !== null) window.clearTimeout(runTimerRef.current);
    runTimerRef.current = window.setTimeout(() => setIsRunning(false), 320);
  };

  const handleCopyCli = async () => {
    const text = `${result.cliCommand4Kn}\n\n${result.cliCommand512e}`;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedCli(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedCli(false), 1800);
    }
  };

  const handleSaveCloudBenchmark = async () => {
    if (!authUser) return;
    setIsSavingRun(true);
    setSaveFeedback(null);
    try {
      const payload = {
        modelName: profile.modelName,
        tool: activePreset.tool,
        profileId: activePreset.id,
        profileLabel: activePreset.shortLabel,
        iops4Kn: result.iops4Kn,
        iops512e: result.iops512e,
        throughput4KnMBs: result.throughput4KnMBs,
        throughput512eMBs: result.throughput512eMBs,
        latency4KnUs: result.p99Latency4KnUs,
        latency512eUs: result.p99Latency512eUs,
        waf4Kn: result.waf4Kn,
        waf512e: result.waf512e,
      };
      const newId = await saveBenchmarkToCloud(authUser, payload);
      const localRecord: CloudBenchmarkRecord = {
        id: newId,
        ownerId: authUser.uid,
        ...payload,
        createdAt: new Date().toISOString(),
      };
      setSavedRuns((prev) => [localRecord, ...prev].slice(0, 20));
      setSaveFeedback({ type: 'success', text: 'Resultado guardado en Firestore.' });
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = window.setTimeout(() => setSaveFeedback(null), 2500);
    } catch (err: any) {
      setSaveFeedback({
        type: 'error',
        text: err?.message || 'Error al guardar en Firestore.',
      });
    } finally {
      setIsSavingRun(false);
    }
  };

  const handleDeleteSavedRun = async (id: string) => {
    if (!authUser) return;
    try {
      await deleteCloudBenchmark(authUser.uid, id);
      setSavedRuns((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      console.error('Error eliminando benchmark:', err);
    }
  };

  const comparisonBarData = useMemo(() => {
    switch (metricView) {
      case 'iops':
        return [
          { metric: 'IOPS (k)', v4Kn: Number((result.iops4Kn / 1000).toFixed(1)), v512e: Number((result.iops512e / 1000).toFixed(1)) },
        ];
      case 'throughput':
        return [
          { metric: 'Ancho de banda (MB/s)', v4Kn: result.throughput4KnMBs, v512e: result.throughput512eMBs },
        ];
      case 'latency':
        return [
          { metric: 'Media (μs)', v4Kn: result.latency4KnUs, v512e: result.latency512eUs },
          { metric: 'Cola p99 (μs)', v4Kn: result.p99Latency4KnUs, v512e: result.p99Latency512eUs },
        ];
      case 'waf':
        return [
          { metric: 'WAF estimado (x)', v4Kn: result.waf4Kn, v512e: result.waf512e },
        ];
    }
  }, [metricView, result]);

  return (
    <section
      id="benchmarks"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Simulación analítica de E/S · 4Kn (4096 B) vs 512e (512 B)
            </p>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
              Simulador de Benchmarks (fio e iozone)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Tool filter */}
            <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800">
              {(['all', 'fio', 'iozone'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setToolFilter(t);
                    if (t !== 'all' && activePreset.tool !== t) {
                      const first = BENCHMARK_PRESETS.find((p) => p.tool === t);
                      if (first) setSelectedPresetId(first.id);
                    }
                  }}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    toolFilter === t
                      ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {t === 'all' ? 'Todos' : t}
                </button>
              ))}
            </div>

            {/* Alignment toggle */}
            <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setAlignedMode(true)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  alignedMode
                    ? 'bg-white dark:bg-[#111827] text-emerald-700 dark:text-emerald-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Alineado (A={calc.layers.masterAlignmentMiB}M)
              </button>
              <button
                type="button"
                onClick={() => setAlignedMode(false)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  !alignedMode
                    ? 'bg-white dark:bg-[#111827] text-rose-700 dark:text-rose-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Desalineado (+512B)
              </button>
            </div>

            <button
              type="button"
              onClick={handleRunSimulation}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{isRunning ? 'Simulando...' : 'Ejecutar perfil'}</span>
            </button>
          </div>
        </div>

        {/* Preset Selector Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
          {visiblePresets.map((preset) => {
            const active = preset.id === activePreset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setSelectedPresetId(preset.id);
                  handleRunSimulation();
                }}
                className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                  active
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {preset.shortLabel}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                    BS {preset.blockSizeKiB}K · QD{preset.queueDepth}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                  {preset.workloadType}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4-column Comparative Metrics Strip */}
      <div
        className={`p-5 border-b border-slate-200 dark:border-slate-800 transition-opacity duration-200 ${
          isRunning ? 'opacity-50' : 'opacity-100'
        }`}
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">IOPS (4Kn vs 512e)</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {formatNumber(result.iops4Kn)}
              <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1">IOPS</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums mt-0.5 flex items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400">512e: {formatNumber(result.iops512e)}</span>
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                +{result.iopsDeltaPct}%
              </span>
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Throughput (4Kn vs 512e)</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {formatNumber(result.throughput4KnMBs, 1)}
              <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1">MB/s</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
              512e: {formatNumber(result.throughput512eMBs, 1)} MB/s
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Latencia Cola p99</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {formatNumber(result.p99Latency4KnUs, 1)}
              <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1">μs</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums mt-0.5 flex items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400">512e: {formatNumber(result.p99Latency512eUs, 1)} μs</span>
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                -{result.latencyReductionPct}%
              </span>
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">WAF Estimado (Escritura)</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {result.waf4Kn.toFixed(2)}x
            </div>
            <div className="text-[11px] font-mono tabular-nums mt-0.5 flex items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400">512e: {result.waf512e.toFixed(2)}x</span>
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                -{result.wafReductionPct}% WAF
              </span>
            </div>
          </div>
        </div>

        <p className="mt-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {result.engineeringSummary}
        </p>

        {/* Dual Recharts Graphs: Metric Bar Comparison + Record Size Sweep */}
        <div className="mt-5 grid grid-cols-1 xl:grid-cols-2 gap-6">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Comparativa directa 4Kn vs 512e
              </span>
              <div className="flex items-center gap-1 text-[11px]">
                {(
                  [
                    ['iops', 'IOPS'],
                    ['throughput', 'MB/s'],
                    ['latency', 'Latencia'],
                    ['waf', 'WAF'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setMetricView(key)}
                    className={`px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                      metricView === key
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                        : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={comparisonBarData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
                  <XAxis
                    dataKey="metric"
                    tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      borderColor: '#334155',
                      color: '#F8FAFC',
                      fontSize: '12px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="v4Kn" name="4Kn (4096 B)" fill="#2563EB" radius={[4, 4, 0, 0]} barSize={42} />
                  <Bar dataKey="v512e" name="512e (512 B)" fill="#D97706" radius={[4, 4, 0, 0]} barSize={42} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Escalado de Throughput por tamaño de registro (4 KiB → 1 MiB)
              </span>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">MB/s</span>
            </div>

            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={result.sweep} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono, monospace' }}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      borderColor: '#334155',
                      color: '#F8FAFC',
                      fontSize: '12px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Line
                    type="monotone"
                    dataKey="throughput4KnMBs"
                    name="4Kn (MB/s)"
                    stroke="#2563EB"
                    strokeWidth={2.2}
                    dot={{ r: 3.5 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="throughput512eMBs"
                    name="512e (MB/s)"
                    stroke="#D97706"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    dot={{ r: 3 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </div>

      {/* Exact Linux CLI Commands & Save to Firestore */}
      <div className="p-5 space-y-3 bg-slate-50/70 dark:bg-[#0B101C]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Comandos reales reproducibles ({activePreset.tool})
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyCli}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              {copiedCli ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCli ? 'Copiado' : 'Copiar comandos'}</span>
            </button>

            {authUser && (
              <button
                type="button"
                disabled={isSavingRun}
                onClick={handleSaveCloudBenchmark}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:bg-slate-800 dark:hover:bg-white disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                <span>{isSavingRun ? 'Guardando...' : 'Guardar en Firestore'}</span>
              </button>
            )}
          </div>
        </div>

        {saveFeedback && (
          <div
            role={saveFeedback.type === 'error' ? 'alert' : 'status'}
            className={`text-xs font-medium ${
              saveFeedback.type === 'error'
                ? 'text-rose-700 dark:text-rose-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {saveFeedback.text}
          </div>
        )}

        <div className="bg-[#0B1120] text-slate-100 p-4 rounded-md overflow-x-auto">
          <pre className="text-xs font-mono leading-relaxed whitespace-pre">
            <code>{`${result.cliCommand4Kn}\n\n${result.cliCommand512e}`}</code>
          </pre>
        </div>

        {/* Cloud Saved Benchmark Runs (Firestore) */}
        {authUser && savedRuns.length > 0 && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Benchmarks guardados en tu cuenta Firestore ({savedRuns.length})
            </div>
            <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-[#0B101C] border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-3">Modelo / Perfil</th>
                    <th className="py-2 px-3 text-right">IOPS 4Kn / 512e</th>
                    <th className="py-2 px-3 text-right">MB/s 4Kn / 512e</th>
                    <th className="py-2 px-3 text-right">WAF 4Kn / 512e</th>
                    <th className="py-2 px-2 w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                  {savedRuns.map((run) => (
                    <tr key={run.id}>
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate max-w-[220px]">
                          {run.modelName}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {run.profileLabel}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {formatNumber(run.iops4Kn)} / {formatNumber(run.iops512e)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {run.throughput4KnMBs} / {run.throughput512eMBs}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {run.waf4Kn}x / {run.waf512e}x
                      </td>
                      <td className="py-2 px-2 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteSavedRun(run.id)}
                          aria-label="Eliminar benchmark guardado"
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
