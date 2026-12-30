import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  HelpCircle,
  RotateCcw,
  Sliders,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import type {
  CpuProfile,
  FilesystemTuningConfig,
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
  StackOrder,
  XtuneProfile,
} from '../types/nvme';
import {
  buildMkfsCommandForPartition,
  buildSibaritasGuide,
  buildStackPipeline,
  buildXtuneBundle,
  getFilesystemParameterCatalog,
  getParamValue,
  isParamEnabled,
  resolveTuningConfig,
  type TuningParameterDef,
} from '../lib/filesystemTuning';
import { copyToClipboard, downloadBlob } from '../lib/browserUtils';
import {
  getPartitionNode,
  sanitizeMountPoint,
  sanitizeSafeIdentifier,
} from '../lib/sanitize';

interface FilesystemTuningStudioProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  onChangeConfig: (next: OptimizerConfig) => void;
}

type StudioTab = 'mkfs' | 'sibaritas' | 'xtune';

function HoverLegendPopover({
  title,
  flagLabel,
  legend,
}: {
  title: string;
  flagLabel: string;
  legend: TuningParameterDef['legend'];
}) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="relative inline-flex items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        aria-label={`Ver leyenda técnica de ${title}`}
        className="p-1 rounded text-slate-400 hover:text-[#0057FF] dark:hover:text-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 cursor-help"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div
          role="tooltip"
          className="absolute left-0 sm:left-6 bottom-full mb-2 z-50 w-72 sm:w-96 p-3.5 rounded-md bg-slate-900 dark:bg-slate-950 text-slate-100 border border-slate-700 shadow-xl text-xs leading-relaxed pointer-events-none"
        >
          <div className="flex items-baseline justify-between gap-2 pb-1.5 mb-2 border-b border-slate-700/80">
            <span className="font-semibold text-white">{title}</span>
            <code className="font-mono text-[11px] text-sky-300 shrink-0">{flagLabel}</code>
          </div>
          <dl className="space-y-1.5">
            <div>
              <dt className="inline font-semibold text-slate-300">Funcionalidad: </dt>
              <dd className="inline text-slate-200">{legend.functionality}</dd>
            </div>
            <div>
              <dt className="inline font-semibold text-emerald-300">Efecto / mejora: </dt>
              <dd className="inline text-slate-200">{legend.effect}</dd>
            </div>
            {legend.range && (
              <div>
                <dt className="inline font-semibold text-amber-300">Horquilla mín–máx: </dt>
                <dd className="inline font-mono text-[11px] text-slate-200">{legend.range}</dd>
              </div>
            )}
            {legend.dependsOn && (
              <div>
                <dt className="inline font-semibold text-sky-300">Depende de: </dt>
                <dd className="inline text-slate-200">{legend.dependsOn}</dd>
              </div>
            )}
            {legend.tuningCriteria && (
              <div>
                <dt className="inline font-semibold text-slate-300">Criterio de ajuste: </dt>
                <dd className="inline text-slate-200">{legend.tuningCriteria}</dd>
              </div>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}

function SysctlHoverHint({ detail, range }: { detail: string; range: string }) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="relative inline-flex items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        aria-label="Ver detalles del parámetro sysctl"
        className="p-0.5 rounded text-slate-400 hover:text-[#0057FF] dark:hover:text-blue-400 cursor-help"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div
          role="tooltip"
          className="absolute left-0 sm:left-6 bottom-full mb-2 z-50 w-72 sm:w-80 p-3 rounded-md bg-slate-900 dark:bg-slate-950 text-slate-100 border border-slate-700 shadow-xl text-xs leading-relaxed pointer-events-none"
        >
          <p className="text-slate-200">{detail}</p>
          <p className="mt-1.5 pt-1.5 border-t border-slate-700/80 font-mono text-[11px] text-amber-300">
            Rango: {range}
          </p>
        </div>
      )}
    </div>
  );
}

export function FilesystemTuningStudio({
  config,
  profile,
  calc,
  onChangeConfig,
}: FilesystemTuningStudioProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>('mkfs');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const tuning = useMemo(() => resolveTuningConfig(config), [config]);

  const catalog = useMemo(
    () => getFilesystemParameterCatalog(config.filesystem, config, profile, calc.layers),
    [config, profile, calc.layers]
  );

  const fsParamMap = useMemo(
    () => new Map(catalog.filter((p) => p.scope === 'fs').map((p) => [p.id, p])),
    [catalog]
  );

  const fsRecommended = useMemo(
    () => catalog.filter((p) => p.scope === 'fs' && p.recommended),
    [catalog]
  );
  const fsOptional = useMemo(
    () => catalog.filter((p) => p.scope === 'fs' && !p.recommended),
    [catalog]
  );
  const layerParams = useMemo(() => catalog.filter((p) => p.scope !== 'fs'), [catalog]);

  const pipeline = useMemo(
    () => buildStackPipeline(config, calc.layers),
    [config, calc.layers]
  );

  const sibaritasItems = useMemo(
    () => buildSibaritasGuide(config, profile, calc.layers),
    [config, profile, calc.layers]
  );

  const xtuneBundle = useMemo(
    () => buildXtuneBundle(tuning.xtuneProfile, config, profile),
    [tuning.xtuneProfile, config, profile]
  );

  const updateTuning = (patch: Partial<FilesystemTuningConfig>) => {
    onChangeConfig({
      ...config,
      tuning: {
        ...tuning,
        ...patch,
      },
    });
  };

  const toggleParam = (param: TuningParameterDef) => {
    const currentlyOn = isParamEnabled(param, tuning);
    const nextEnabled = { ...tuning.enabledParams, [param.id]: !currentlyOn };
    // Enforce mutual exclusivity (e.g. XFS agcount vs agsize)
    if (!currentlyOn && param.mutuallyExclusiveWith) {
      for (const otherId of param.mutuallyExclusiveWith) {
        nextEnabled[otherId] = false;
      }
    }
    updateTuning({ enabledParams: nextEnabled });
  };

  const setParamVal = (param: TuningParameterDef, rawValue: string) => {
    const nextValues = { ...tuning.paramValues, [param.id]: rawValue };
    const nextEnabled = { ...tuning.enabledParams };
    // Automatically enable optional parameter when user actively edits its value
    if (!isParamEnabled(param, tuning)) {
      nextEnabled[param.id] = true;
      if (param.mutuallyExclusiveWith) {
        for (const otherId of param.mutuallyExclusiveWith) {
          nextEnabled[otherId] = false;
        }
      }
    }
    updateTuning({ paramValues: nextValues, enabledParams: nextEnabled });
  };

  const resetFsDefaults = () => {
    const nextEnabled = { ...tuning.enabledParams };
    const nextValues = { ...tuning.paramValues };
    for (const p of catalog) {
      delete nextEnabled[p.id];
      delete nextValues[p.id];
    }
    updateTuning({ enabledParams: nextEnabled, paramValues: nextValues });
  };

  const setStackOrder = (order: StackOrder) => {
    updateTuning({ stackOrder: order });
  };

  const activateFullStackDemo = () => {
    onChangeConfig({
      ...config,
      stack: {
        gptPure: false,
        raidMdadm: true,
        lvm: true,
        luks2: true,
      },
      raidLevel: config.raidLevel || '10',
      raidDevices: Math.max(2, config.raidDevices || 4),
      tuning: {
        ...tuning,
        stackOrder: 'raid-lvm-luks-fs',
      },
    });
  };

  const previewTarget = useMemo(() => {
    const firstData = calc.partitions.find((p) => !p.isEfi);
    const safeName = sanitizeSafeIdentifier(firstData?.name || 'data', 20, 'data');
    const mountPoint = sanitizeMountPoint(firstData?.mountPoint || '/srv/data', '/srv/data');
    let target = firstData?.deviceNodeSuffix || getPartitionNode(config.devicePath, 2);
    if (config.stack.raidMdadm) target = `/dev/md/${safeName}`;
    if (tuning.stackOrder === 'raid-lvm-luks-fs') {
      if (config.stack.lvm) target = `/dev/vg_${safeName}/lv_${safeName}`;
      if (config.stack.luks2) target = `/dev/mapper/crypt_${safeName}`;
    } else {
      if (config.stack.luks2) target = `/dev/mapper/crypt_${safeName}`;
      if (config.stack.lvm) target = `/dev/vg_${safeName}/lv_${safeName}`;
    }
    return { safeName, mountPoint, target };
  }, [calc.partitions, config.devicePath, config.stack, tuning.stackOrder]);

  const liveMkfsPreview = useMemo(
    () =>
      buildMkfsCommandForPartition(
        config,
        profile,
        calc.layers,
        previewTarget.safeName,
        previewTarget.mountPoint,
        previewTarget.target,
        { tuning, paramMap: fsParamMap }
      ),
    [config, profile, calc.layers, previewTarget, tuning, fsParamMap]
  );

  const copyText = async (id: string, text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(
        () => setCopiedId((curr) => (curr === id ? null : curr)),
        1800
      );
    }
  };

  const downloadTextFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, filename);
  };

  const renderParamRow = (param: TuningParameterDef) => {
    const checked = isParamEnabled(param, tuning);
    const value = getParamValue(param, tuning);
    const numVal = Number(value);
    const outOfRange =
      param.inputType === 'number' &&
      checked &&
      (!Number.isFinite(numVal) ||
        (param.min !== undefined && numVal < param.min) ||
        (param.max !== undefined && numVal > param.max));

    return (
      <div
        key={param.id}
        className={`py-2.5 px-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition-colors ${
          checked
            ? 'bg-blue-50/40 dark:bg-blue-950/20'
            : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/30'
        }`}
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <input
            id={`param-${param.id}`}
            type="checkbox"
            checked={checked}
            onChange={() => toggleParam(param)}
            className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-[#0057FF] focus:ring-[#0057FF] cursor-pointer shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <label
                htmlFor={`param-${param.id}`}
                className="text-xs font-medium text-slate-900 dark:text-slate-100 cursor-pointer"
              >
                {param.title}
              </label>
              <code className="text-[11px] font-mono text-[#0057FF] dark:text-blue-400">
                {param.flagLabel}
              </code>
              <HoverLegendPopover
                title={param.title}
                flagLabel={param.flagLabel}
                legend={param.legend}
              />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
              {param.legend.functionality}
              {param.legend.range ? ` · Rango: ${param.legend.range.split('(')[0].trim()}` : ''}
            </p>
            {outOfRange && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-0.5">
                Fuera de horquilla segura ({param.min}–{param.max} {param.unit || ''}).
              </p>
            )}
          </div>
        </div>

        {/* Right control: numeric input / select / active preview */}
        <div className="flex items-center gap-2 shrink-0 pl-6 sm:pl-0">
          {param.inputType === 'number' && (
            <div className="inline-flex items-center gap-1.5">
              <input
                type="number"
                aria-label={`Valor numérico para ${param.title}`}
                min={param.min}
                max={param.max}
                step={param.step ?? 1}
                value={value}
                onChange={(e) => setParamVal(param, e.target.value)}
                className={`w-24 rounded border px-2 py-1 text-xs font-mono tabular-nums text-right bg-white dark:bg-[#101720] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#0057FF] ${
                  outOfRange
                    ? 'border-rose-500 dark:border-rose-500'
                    : 'border-slate-300 dark:border-slate-700'
                }`}
              />
              {param.unit && (
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {param.unit}
                </span>
              )}
            </div>
          )}

          {param.inputType === 'select' && param.options && (
            <select
              aria-label={`Valor para ${param.title}`}
              value={value}
              onChange={(e) => setParamVal(param, e.target.value)}
              className="max-w-[230px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#0057FF]"
            >
              {param.options.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}

          {param.inputType === 'boolean' && (
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {checked ? 'Incluido' : 'Omitido'}
            </span>
          )}
        </div>
      </div>
    );
  };

  const hasBothLvmAndLuks = config.stack.lvm && config.stack.luks2;
  const activeMiddleLayersCount = [config.stack.raidMdadm, config.stack.lvm, config.stack.luks2].filter(Boolean).length;

  return (
    <section
      id="filesystem-studio"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-visible"
    >
      {/* Header + 3 Segmented Interactive Tabs */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Filesystem · Apilamiento de Capas · Para Sibaritas · xTune
            </p>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
              Ingeniería de Filesystem ({config.filesystem.toUpperCase()}), Stack y Kernel Linux
            </h2>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800">
            <button
              type="button"
              onClick={() => setActiveTab('mkfs')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'mkfs'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs border border-[#E2DFD7] dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>Parámetros mkfs y Stack</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('sibaritas')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'sibaritas'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs border border-[#E2DFD7] dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Para Sibaritas</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('xtune')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'xtune'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs border border-[#E2DFD7] dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Wrench className="w-3.5 h-3.5" />
              <span>xTune (sysctl y Demonios)</span>
            </button>
          </div>
        </div>
      </div>

      {/* TAB 1: MKFS PARAMETERS + MULTI-LAYER STACKING */}
      {activeTab === 'mkfs' && (
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {/* Sub-block A: Multi-layer stacking pipeline & alignment relation */}
          <div className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Relación y propagación de alineación al apilar capas
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {pipeline.multiLayerSummary}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {hasBothLvmAndLuks && (
                  <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setStackOrder('raid-lvm-luks-fs')}
                      className={`px-2.5 py-1 rounded text-[11px] font-mono transition-colors whitespace-nowrap cursor-pointer ${
                        tuning.stackOrder === 'raid-lvm-luks-fs'
                          ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 font-semibold shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      LVM → LUKS2
                    </button>
                    <button
                      type="button"
                      onClick={() => setStackOrder('raid-luks-lvm-fs')}
                      className={`px-2.5 py-1 rounded text-[11px] font-mono transition-colors whitespace-nowrap cursor-pointer ${
                        tuning.stackOrder === 'raid-luks-lvm-fs'
                          ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 font-semibold shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      LUKS2 → LVM
                    </button>
                  </div>
                )}

                {activeMiddleLayersCount < 2 && (
                  <button
                    type="button"
                    onClick={activateFullStackDemo}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Simular pila RAID → LVM → LUKS2 → FS
                  </button>
                )}
              </div>
            </div>

            {/* Visual horizontal layer chain */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-2.5">
              {pipeline.steps.map((step, idx) => (
                <div
                  key={step.id}
                  className="relative p-3 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 flex flex-col justify-between gap-2"
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                      <span>Capa {step.orderIndex}</span>
                      {idx < pipeline.steps.length - 1 && (
                        <ArrowRight className="w-3.5 h-3.5 text-blue-500 hidden xl:inline" />
                      )}
                    </div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                      {step.label}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {step.deviceExample}
                    </div>
                  </div>
                  <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800">
                    <div className="text-[11px] font-mono text-[#0057FF] dark:text-blue-400 tabular-nums">
                      {step.alignmentValue}
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-snug">
                      {step.relationNote}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Sub-block B: mkfs Optimal Recommended & Optional Parameter Matrix */}
          <div className="p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Parámetros `mkfs.{config.filesystem === 'zfs' ? 'zpool' : config.filesystem}` — Pasa el cursor sobre <HelpCircle className="w-3.5 h-3.5 inline -mt-0.5 text-[#0057FF] dark:text-blue-400" /> para ver funcionalidad, horquilla y dependencias
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Los parámetros recomendados vienen activos por defecto; marca o ajusta cualquier opción adicional para inyectarla en el comando final y el script Bash.
                </p>
              </div>
              <button
                type="button"
                onClick={resetFsDefaults}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restablecer óptimos</span>
              </button>
            </div>

            {/* Recommended (default ON) */}
            <div className="rounded-md border border-[#E2DFD7] dark:border-slate-800">
              <div className="px-3 py-2 bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Parámetros óptimos recomendados ({config.filesystem.toUpperCase()})
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  Activos por defecto · Derivados de A = {calc.layers.masterAlignmentMiB} MiB
                </span>
              </div>
              <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                {fsRecommended.map(renderParamRow)}
              </div>
            </div>

            {/* Optional (default OFF) */}
            <div className="rounded-md border border-[#E2DFD7] dark:border-slate-800">
              <div className="px-3 py-2 bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Parámetros opcionales avanzados ({config.filesystem.toUpperCase()})
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  Marcables según carga (BD, VMs, contenedores, inodos, AGs)
                </span>
              </div>
              <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                {fsOptional.map(renderParamRow)}
              </div>
            </div>

            {/* Active Intermediate Layer Parameters (RAID / LVM / LUKS2) */}
            {layerParams.length > 0 && (
              <div className="rounded-md border border-[#E2DFD7] dark:border-slate-800">
                <div className="px-3 py-2 bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Parámetros de capas intermedias activas ({[
                      config.stack.raidMdadm ? 'RAID mdadm' : null,
                      config.stack.lvm ? 'LVM' : null,
                      config.stack.luks2 ? 'LUKS2' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')})
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    Alineación apilada: {calc.layers.stackedAlignmentMiB} MiB
                  </span>
                </div>
                <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                  {layerParams.map(renderParamRow)}
                </div>
              </div>
            )}

            {/* Live Final mkfs Command Preview */}
            <div className="rounded-md border border-slate-800 bg-[#020D19] text-slate-100 overflow-hidden">
              <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-300 font-medium">
                  <Terminal className="w-3.5 h-3.5 text-sky-400" />
                  <span>Vista previa en vivo del comando mkfs final (partición ejemplo: {previewTarget.safeName})</span>
                </span>
                <button
                  type="button"
                  onClick={() => void copyText('mkfs-preview', liveMkfsPreview)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {copiedId === 'mkfs-preview' ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copiar comando</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="p-3.5 text-xs font-mono text-sky-200 overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">
                <code>{liveMkfsPreview}</code>
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PARA SIBARITAS */}
      {activeTab === 'sibaritas' && (
        <div className="p-5 space-y-5">
          {/* CPU Profile Selector & Script Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#E2DFD7] dark:border-slate-800">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Perfil de CPU del servidor (para valorar CRCs, checksums y cifrado)
              </span>
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800">
                {(
                  [
                    ['x86_modern', 'x86_64 Moderno (SSE4.2 / AES-NI / AVX2)'],
                    ['arm64_server', 'ARM64 Servidor (CRC32 / NEON)'],
                    ['low_power', 'CPU Modesta / Sin HW Crypto'],
                  ] as Array<[CpuProfile, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => updateTuning({ cpuProfile: key })}
                    className={`px-2.5 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      tuning.cpuProfile === key
                        ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs border border-[#E2DFD7] dark:border-slate-700'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="inline-flex items-center gap-2 px-3 py-2 rounded-md border border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={tuning.includeSibaritasInScript}
                onChange={(e) => updateTuning({ includeSibaritasInScript: e.target.checked })}
                className="rounded border-slate-300 text-[#0057FF] focus:ring-[#0057FF]"
              />
              <span>Incluir comandos post-ajuste en el Script Bash</span>
            </label>
          </div>

          {/* Sibaritas Items List */}
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-[#E2DFD7] dark:border-slate-800 rounded-md">
            {sibaritasItems.map((item) => (
              <div key={item.id} className="p-4 space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-[#0057FF] dark:text-blue-400">
                      {item.category}
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                      {item.title}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(item.id, item.command)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {copiedId === item.id ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span>Copiado</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copiar</span>
                      </>
                    )}
                  </button>
                </div>

                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                  {item.summary}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  <strong className="font-medium text-slate-700 dark:text-slate-300">Criterio hardware:</strong>{' '}
                  {item.hardwareNote}
                </p>

                {item.caution && (
                  <p className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/70 rounded px-3 py-2">
                    <strong className="font-semibold">Advertencia PLP / Integridad:</strong> {item.caution}
                  </p>
                )}

                <pre className="p-3 rounded bg-[#020D19] text-slate-100 text-xs font-mono overflow-x-auto whitespace-pre leading-relaxed">
                  <code>{item.command}</code>
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: XTUNE (/etc/sysctl.d/ + UDEV + DAEMONS) */}
      {activeTab === 'xtune' && (
        <div className="p-5 space-y-6">
          {/* Profile Selector & Script Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#E2DFD7] dark:border-slate-800">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Objetivo de afinación del kernel (`/etc/sysctl.d/99-nvme-xtune.conf` + colas `udev`)
              </span>
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800">
                {(
                  [
                    ['low_latency', 'Baja Latencia (BD / OLTP)'],
                    ['balanced', 'Equilibrado Servidor'],
                    ['high_throughput', 'Throughput Sostenido (Streaming / Backups)'],
                  ] as Array<[XtuneProfile, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => updateTuning({ xtuneProfile: key })}
                    className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      tuning.xtuneProfile === key
                        ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs border border-[#E2DFD7] dark:border-slate-700'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="inline-flex items-center gap-2 px-3 py-2 rounded-md border border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={tuning.includeXtuneInScript}
                onChange={(e) => updateTuning({ includeXtuneInScript: e.target.checked })}
                className="rounded border-slate-300 text-[#0057FF] focus:ring-[#0057FF]"
              />
              <span>Incluir xTune en el Script Bash final</span>
            </label>
          </div>

          {/* Interactive sysctl table with hover legends */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <div className="border border-[#E2DFD7] dark:border-slate-800 rounded-md">
              <div className="px-3.5 py-2.5 bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Parámetros clave de `/etc/sysctl.d/99-nvme-xtune.conf`
                </span>
                <span className="text-slate-500 dark:text-slate-400">Hover en ? para impacto</span>
              </div>
              <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                {xtuneBundle.sysctlParams.map((sp) => (
                  <div
                    key={sp.key}
                    className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <code className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          {sp.key}
                        </code>
                        <SysctlHoverHint detail={sp.hoverDetail} range={sp.range} />
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {sp.shortDesc}
                      </p>
                    </div>
                    <code className="font-mono font-semibold tabular-nums text-[#0057FF] dark:text-blue-400 shrink-0">
                      = {sp.value}
                    </code>
                  </div>
                ))}
              </div>
            </div>

            {/* Deployable sysctl + udev file previews */}
            <div className="space-y-4">
              <div className="rounded-md border border-slate-800 bg-[#020D19] text-slate-100 overflow-hidden">
                <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-slate-300">/etc/sysctl.d/99-nvme-xtune.conf</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText('sysctl-conf', xtuneBundle.sysctlFileContent)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
                    >
                      {copiedId === 'sysctl-conf' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedId === 'sysctl-conf' ? 'Copiado' : 'Copiar'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadTextFile('99-nvme-xtune.conf', xtuneBundle.sysctlFileContent)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>.conf</span>
                    </button>
                  </div>
                </div>
                <pre className="p-3.5 text-xs font-mono text-slate-200 overflow-x-auto whitespace-pre leading-relaxed">
                  <code>{xtuneBundle.sysctlFileContent}</code>
                </pre>
              </div>

              <div className="rounded-md border border-slate-800 bg-[#020D19] text-slate-100 overflow-hidden">
                <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-slate-300">/etc/udev/rules.d/60-nvme-xtune.rules</span>
                  <button
                    type="button"
                    onClick={() => void copyText('udev-rules', xtuneBundle.udevFileContent)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
                  >
                    {copiedId === 'udev-rules' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedId === 'udev-rules' ? 'Copiado' : 'Copiar'}</span>
                  </button>
                </div>
                <pre className="p-3.5 text-xs font-mono text-sky-200 overflow-x-auto whitespace-pre leading-relaxed">
                  <code>{xtuneBundle.udevFileContent}</code>
                </pre>
              </div>
            </div>
          </div>

          {/* Optional Tools & Daemons Catalog */}
          <div className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Herramientas y demonios opcionales recomendados (`smartd`, `nvme-cli`, `hdparm`/`sdparm`, `tuned`)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Ecosistema de mantenimiento, telemetría térmica y aclaración técnica sobre herramientas SATA/SAS frente a NVMe nativo.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {xtuneBundle.daemons.map((tool) => (
                <div
                  key={tool.id}
                  className="p-4 rounded-md border border-[#E2DFD7] dark:border-slate-800 bg-slate-50/60 dark:bg-[#101720] flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {tool.name}
                      </h4>
                      <span
                        className={`text-[11px] font-medium whitespace-nowrap ${
                          tool.relevance === 'Esencial NVMe'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : tool.relevance === 'Solo SATA/SAS o híbrido'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-[#0057FF] dark:text-blue-400'
                        }`}
                      >
                        {tool.relevance}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Paquete: {tool.pkg}
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      {tool.summary}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {tool.nvmeNote}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void copyText(`daemon-${tool.id}`, tool.snippet)}
                        className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-[#0057FF] dark:hover:text-blue-400 cursor-pointer"
                      >
                        {copiedId === `daemon-${tool.id}` ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-600" />
                            <span>Copiado</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copiar comando</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-2.5 rounded bg-[#020D19] text-slate-200 text-[11px] font-mono overflow-x-auto whitespace-pre leading-relaxed">
                      <code>{tool.snippet}</code>
                    </pre>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
