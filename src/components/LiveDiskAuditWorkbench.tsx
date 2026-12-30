import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  HardDrive,
  HeartPulse,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import { formatNumber } from '../lib/geometryEngine';
import {
  parseLsblkAndSgdiskOutput,
  parseNvmeSmartLog,
  parseRealFioOutput,
  SAMPLE_FIO_OUTPUT,
  SAMPLE_LSBLK_OUTPUT,
  SAMPLE_SMART_LOG_OUTPUT,
  type ParsedRealFioResult,
} from '../lib/liveAuditParser';

interface LiveDiskAuditWorkbenchProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  realFioResult: ParsedRealFioResult | null;
  onRealFioChange: (result: ParsedRealFioResult | null) => void;
  onJumpToBenchmarks?: () => void;
}

type AuditSubTab = 'lsblk' | 'smart' | 'fio';

function formatGiBFromBytes(bytes: bigint): string {
  const gib = Number(bytes) / (1024 ** 3);
  if (gib >= 1) return `${gib.toFixed(2)} GiB`;
  const mib = Number(bytes) / (1024 ** 2);
  return `${mib.toFixed(1)} MiB`;
}

export function LiveDiskAuditWorkbench({
  config,
  profile,
  calc,
  realFioResult,
  onRealFioChange,
  onJumpToBenchmarks,
}: LiveDiskAuditWorkbenchProps) {
  const [subTab, setSubTab] = useState<AuditSubTab>('lsblk');
  const [lsblkRaw, setLsblkRaw] = useState('');
  const [smartRaw, setSmartRaw] = useState('');
  const [fioRaw, setFioRaw] = useState('');

  const lsblkAudit = useMemo(
    () => parseLsblkAndSgdiskOutput(lsblkRaw, config, profile, calc),
    [lsblkRaw, config, profile, calc]
  );

  const smartAudit = useMemo(
    () => parseNvmeSmartLog(smartRaw, profile),
    [smartRaw, profile]
  );

  const parsedFioPreview = useMemo(() => parseRealFioOutput(fioRaw), [fioRaw]);

  const handleApplyFio = (raw: string) => {
    setFioRaw(raw);
    onRealFioChange(parseRealFioOutput(raw));
  };

  return (
    <section
      id="live-audit"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header & Sub-tabs */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Diagnóstico real sobre discos Linux en producción · lsblk, sgdisk, nvme smart-log y fio
            </p>
            <h2 className="text-xl font-bold text-[#0B1215] dark:text-[#F8F7F4] mt-0.5">
              Auditoría de Discos Reales, Desgaste TBW y Telemetría fio
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800">
            <button
              type="button"
              onClick={() => setSubTab('lsblk')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'lsblk'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span>Particiones (lsblk / sgdisk)</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('smart')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'smart'
                  ? 'bg-white dark:bg-[#0B1215] text-[#064E3B] dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <HeartPulse className="w-3.5 h-3.5" />
              <span>Salud y TBW (smart-log)</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('fio')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'fio'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Resultados fio reales</span>
            </button>
          </div>
        </div>
      </div>

      {/* TAB 1: lsblk / sgdisk Partition Alignment Auditor */}
      {subTab === 'lsblk' && (
        <div className="p-5 space-y-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="audit-lsblk-input"
                className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
              >
                <Terminal className="w-3.5 h-3.5 text-[#0057FF] dark:text-blue-400" />
                <span>
                  Pega la salida de{' '}
                  <code className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                    lsblk -b -o NAME,TYPE,START,SIZE,LOG-SEC,PHY-SEC,OPT-IO,MOUNTPOINT {config.devicePath}
                  </code>{' '}
                  o <code className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">sgdisk -p</code>
                </span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLsblkRaw(SAMPLE_LSBLK_OUTPUT)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] text-xs font-medium text-slate-700 dark:text-slate-300 hover:border-[#0057FF] hover:text-[#0057FF] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <ClipboardPaste className="w-3 h-3" />
                  <span>Cargar ejemplo real</span>
                </button>
                {lsblkRaw && (
                  <button
                    type="button"
                    onClick={() => setLsblkRaw('')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-500 hover:text-[#9A0002] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Limpiar</span>
                  </button>
                )}
              </div>
            </div>

            <textarea
              id="audit-lsblk-input"
              rows={5}
              value={lsblkRaw}
              onChange={(e) => setLsblkRaw(e.target.value)}
              placeholder="NAME TYPE START SIZE LOG-SEC PHY-SEC OPT-IO MOUNTPOINT..."
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-[#020D19] text-[#F8F7F4] p-3 text-xs font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            />
          </div>

          {!lsblkAudit ? (
            <div className="py-6 text-center border-t border-[#E2DFD7] dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              Pega la salida de <span className="font-mono">lsblk</span> o{' '}
              <span className="font-mono">sgdisk -p</span> de un servidor Linux para auditar cada
              partición contra página NAND ({profile.pageSizeKiB.value} KiB), Erase Block (
              {profile.eraseBlockMiB.value} MiB) y Alineación Maestra A={calc.layers.masterAlignmentMiB} MiB.
            </div>
          ) : (
            <div className="space-y-4 border-t border-[#E2DFD7] dark:border-slate-800 pt-4">
              {/* Summary Metrics Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Disco auditado</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                    /dev/{lsblkAudit.diskName}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {formatGiBFromBytes(lsblkAudit.diskSizeBytes)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Sector Lógico / Físico</div>
                  <div className="mt-1 font-mono text-base font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                    {lsblkAudit.logicalSectorSize} B / {lsblkAudit.physicalSectorSize} B
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lsblkAudit.logicalSectorSize === 4096 ? '4Kn nativo' : 'Modo 512e'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">OP libre al final</div>
                  <div className="mt-1 font-mono text-base font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                    {lsblkAudit.estimatedTailOpPercent.toFixed(1)}%
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {formatGiBFromBytes(lsblkAudit.unallocatedTailBytes)} sin asignar
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Veredicto NAND</div>
                  <div
                    className={`mt-1 text-base font-semibold flex items-center gap-1.5 ${
                      lsblkAudit.overallStatus === 'critical'
                        ? 'text-[#9A0002] dark:text-rose-400'
                        : lsblkAudit.overallStatus === 'warning'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-[#064E3B] dark:text-emerald-400'
                    }`}
                  >
                    {lsblkAudit.overallStatus === 'critical' ? (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    ) : lsblkAudit.overallStatus === 'warning' ? (
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>
                      {lsblkAudit.overallStatus === 'critical'
                        ? `${lsblkAudit.criticalCount} desalineación crítica`
                        : lsblkAudit.overallStatus === 'warning'
                          ? `${lsblkAudit.warningCount} avisos`
                          : '100% Alineado'}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {lsblkAudit.partitions.length} particiones analizadas
                  </div>
                </div>
              </div>

              {/* Per-Partition Audit Table */}
              <div className="overflow-x-auto border-t border-[#E2DFD7] dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2DFD7] dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pr-3 font-medium">Partición</th>
                      <th className="py-2.5 px-2 font-medium">Montaje</th>
                      <th className="py-2.5 px-2 font-medium text-right">Sector Inicio</th>
                      <th className="py-2.5 px-2 font-medium text-right">Tamaño</th>
                      <th className="py-2.5 px-2 font-medium">4K · Pág · EB · A</th>
                      <th className="py-2.5 px-2 font-medium">Diagnóstico</th>
                      <th className="py-2.5 pl-2 font-medium text-right">Inicio sugerido</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2DFD7] dark:divide-slate-800">
                    {lsblkAudit.partitions.map((p) => (
                      <tr key={`${p.name}-${p.startSector.toString()}`}>
                        <td className="py-2.5 pr-3 font-mono font-medium text-[#0B1215] dark:text-[#F8F7F4] whitespace-nowrap">
                          {p.name}
                        </td>
                        <td className="py-2.5 px-2 font-mono text-slate-600 dark:text-slate-400">
                          {p.mountPoint}
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                          {formatNumber(p.startSector)}
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {formatGiBFromBytes(p.sizeBytes)}
                        </td>
                        <td className="py-2.5 px-2 font-mono whitespace-nowrap">
                          <span className={p.aligned4K ? 'text-[#064E3B] dark:text-emerald-400' : 'text-[#9A0002] dark:text-rose-400 font-semibold'}>
                            {p.aligned4K ? '4K✓' : '4K✗'}
                          </span>
                          {' · '}
                          <span className={p.alignedNandPage ? 'text-[#064E3B] dark:text-emerald-400' : 'text-[#9A0002] dark:text-rose-400 font-semibold'}>
                            {p.alignedNandPage ? 'P✓' : 'P✗'}
                          </span>
                          {' · '}
                          <span className={p.alignedEraseBlock ? 'text-[#064E3B] dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400 font-semibold'}>
                            {p.alignedEraseBlock ? 'EB✓' : 'EB✗'}
                          </span>
                          {' · '}
                          <span className={p.alignedMasterA ? 'text-[#064E3B] dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400 font-semibold'}>
                            {p.alignedMasterA ? 'A✓' : 'A✗'}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-2 ${
                            p.status === 'critical'
                              ? 'text-[#9A0002] dark:text-rose-300 font-medium'
                              : p.status === 'warning'
                                ? 'text-amber-800 dark:text-amber-300'
                                : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {p.issueSummary}
                        </td>
                        <td className="py-2.5 pl-2 font-mono tabular-nums text-right text-[#0057FF] dark:text-blue-400 whitespace-nowrap">
                          {p.alignedMasterA ? 'Sin cambios' : formatNumber(p.recommendedStartSector)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Remediation Guidance */}
              <div className="p-3.5 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 space-y-1.5">
                <div className="text-xs font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                  Recomendaciones de remediación
                </div>
                <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300 list-disc pl-4">
                  {lsblkAudit.remediationNotes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: nvme smart-log Wear & TBW Parser */}
      {subTab === 'smart' && (
        <div className="p-5 space-y-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="audit-smart-input"
                className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
              >
                <Terminal className="w-3.5 h-3.5 text-[#064E3B] dark:text-emerald-400" />
                <span>
                  Pega la salida de{' '}
                  <code className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                    sudo nvme smart-log {config.devicePath}
                  </code>
                </span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSmartRaw(SAMPLE_SMART_LOG_OUTPUT)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] text-xs font-medium text-slate-700 dark:text-slate-300 hover:border-[#0057FF] hover:text-[#0057FF] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <ClipboardPaste className="w-3 h-3" />
                  <span>Cargar smart-log de ejemplo</span>
                </button>
                {smartRaw && (
                  <button
                    type="button"
                    onClick={() => setSmartRaw('')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-500 hover:text-[#9A0002] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Limpiar</span>
                  </button>
                )}
              </div>
            </div>

            <textarea
              id="audit-smart-input"
              rows={6}
              value={smartRaw}
              onChange={(e) => setSmartRaw(e.target.value)}
              placeholder="Smart Log for NVME device:nvme0n1..."
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-[#020D19] text-[#F8F7F4] p-3 text-xs font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            />
          </div>

          {!smartAudit ? (
            <div className="py-6 text-center border-t border-[#E2DFD7] dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              Pega la salida de <span className="font-mono">nvme smart-log</span> para calcular los
              TBW reales consumidos frente a los {formatNumber(profile.tbw.value)} TBW nominales de{' '}
              {profile.modelName}, DWPD medio y vida útil restante estimada.
            </div>
          ) : (
            <div className="space-y-5 border-t border-[#E2DFD7] dark:border-slate-800 pt-4">
              {/* TBW Consumption Progress Bar */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                    Desgaste TBW real frente a resistencia nominal ({formatNumber(smartAudit.ratedTbw)} TBW)
                  </span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {smartAudit.tbWritten !== null
                      ? `${smartAudit.tbWritten.toFixed(2)} TB escritos · ${
                          smartAudit.tbwRemaining !== null ? `${smartAudit.tbwRemaining.toFixed(1)} TB restantes` : ''
                        }`
                      : `Percentage Used: ${smartAudit.percentageUsed ?? 0}%`}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      (smartAudit.tbwUsedPctOfRated ?? 0) >= 80
                        ? 'bg-[#9A0002]'
                        : (smartAudit.tbwUsedPctOfRated ?? 0) >= 50
                          ? 'bg-amber-600'
                          : 'bg-[#0057FF]'
                    }`}
                    style={{
                      width: `${Math.min(100, Math.max(2, smartAudit.tbwUsedPctOfRated ?? 0))}%`,
                    }}
                  />
                </div>
              </div>

              {/* 4-Column SMART Telemetry KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">TB Escritos / Leídos</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                    {smartAudit.tbWritten !== null ? `${smartAudit.tbWritten.toFixed(1)} TB` : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    Leídos: {smartAudit.tbRead !== null ? `${smartAudit.tbRead.toFixed(1)} TB` : '—'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">DWPD y Vida Restante</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                    {smartAudit.projectedRemainingYears !== null
                      ? `~${smartAudit.projectedRemainingYears.toFixed(1)} años`
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {smartAudit.dwpd !== null ? `${smartAudit.dwpd.toFixed(3)} DWPD` : 'Horas insuficientes'}
                    {smartAudit.powerOnHours !== null ? ` · ${formatNumber(smartAudit.powerOnHours)} h` : ''}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Temperatura y Spare</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                    {smartAudit.temperatureC !== null ? `${smartAudit.temperatureC} °C` : '—'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    Spare: {smartAudit.availableSparePct !== null ? `${smartAudit.availableSparePct}%` : '—'} · Used:{' '}
                    {smartAudit.percentageUsed !== null ? `${smartAudit.percentageUsed}%` : '—'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">Integridad y Apagados</div>
                  <div
                    className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                      (smartAudit.mediaErrors ?? 0) > 0
                        ? 'text-[#9A0002] dark:text-rose-400'
                        : 'text-[#064E3B] dark:text-emerald-400'
                    }`}
                  >
                    {smartAudit.mediaErrors ?? 0} errores
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    Apagados abruptos: {smartAudit.unsafeShutdowns ?? '—'} · Ciclos: {smartAudit.powerCycles ?? '—'}
                  </div>
                </div>
              </div>

              {/* SMART Findings */}
              <div className="p-3.5 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 space-y-2">
                {smartAudit.findings.map((f, idx) => (
                  <div
                    key={idx}
                    className={`flex items-start gap-2 text-xs ${
                      f.severity === 'critical'
                        ? 'text-[#9A0002] dark:text-rose-300 font-medium'
                        : f.severity === 'warning'
                          ? 'text-amber-800 dark:text-amber-300'
                          : 'text-[#064E3B] dark:text-emerald-300'
                    }`}
                  >
                    {f.severity === 'critical' ? (
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : f.severity === 'warning' ? (
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{f.text}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Real fio Output Parser & Simulator Overlay */}
      {subTab === 'fio' && (
        <div className="p-5 space-y-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="audit-fio-input"
                className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
              >
                <Terminal className="w-3.5 h-3.5 text-[#0057FF] dark:text-blue-400" />
                <span>
                  Pega la salida real de <code className="font-mono">fio</code> (formato texto estándar o{' '}
                  <code className="font-mono">--output-format=json</code>)
                </span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleApplyFio(SAMPLE_FIO_OUTPUT)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] text-xs font-medium text-slate-700 dark:text-slate-300 hover:border-[#0057FF] hover:text-[#0057FF] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <ClipboardPaste className="w-3 h-3" />
                  <span>Cargar fio real de ejemplo</span>
                </button>
                {(fioRaw || realFioResult) && (
                  <button
                    type="button"
                    onClick={() => handleApplyFio('')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-500 hover:text-[#9A0002] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Limpiar</span>
                  </button>
                )}
              </div>
            </div>

            <textarea
              id="audit-fio-input"
              rows={6}
              value={fioRaw}
              onChange={(e) => handleApplyFio(e.target.value)}
              placeholder='Pega aquí la salida de fio (read: IOPS=..., BW=..., clat percentiles...) o JSON de fio --output-format=json...'
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-[#020D19] text-[#F8F7F4] p-3 text-xs font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
            />
          </div>

          {!parsedFioPreview && !realFioResult ? (
            <div className="py-6 text-center border-t border-[#E2DFD7] dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              Al pegar una medición real de <span className="font-mono">fio</span>, se extrae IOPS,
              MB/s y latencia p99 para superponerla directamente en el Simulador de Benchmarks.
            </div>
          ) : (
            (() => {
              const activeFio = parsedFioPreview ?? realFioResult!;
              return (
                <div className="space-y-4 border-t border-[#E2DFD7] dark:border-slate-800 pt-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">IOPS Totales Reales</div>
                      <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0057FF] dark:text-blue-400">
                        {formatNumber(activeFio.totalIops)}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        R: {formatNumber(activeFio.readIops)} · W: {formatNumber(activeFio.writeIops)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Throughput Real</div>
                      <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                        {formatNumber(activeFio.totalMBs, 1)} MB/s
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        R: {activeFio.readMBs} · W: {activeFio.writeMBs} MB/s
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Latencia Media / p99</div>
                      <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                        {formatNumber(activeFio.p99LatencyUs, 1)} μs
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        Media: {formatNumber(activeFio.avgLatencyUs, 1)} μs
                      </div>
                    </div>
                    <div className="flex items-center justify-end">
                      {onJumpToBenchmarks && (
                        <button
                          type="button"
                          onClick={onJumpToBenchmarks}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] text-white text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <span>Contrastar en simulador</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()
          )}
        </div>
      )}
    </section>
  );
}
