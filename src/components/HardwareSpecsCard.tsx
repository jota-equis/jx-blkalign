import React from 'react';
import { ExternalLink, AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import type { GeometryCalculationResult, SpecConfidence, SsdHardwareProfile } from '../types/nvme';
import { formatNumber } from '../lib/geometryEngine';
import { sanitizeHttpUrl } from '../lib/sanitize';

interface HardwareSpecsCardProps {
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  isLoading: boolean;
  onOverrideEraseBlock: (miB: number) => void;
  onOverridePageSize: (kiB: number) => void;
}

function StatusText({ status }: { status: SpecConfidence }) {
  if (status === 'verified') {
    return (
      <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        ✓ Verificado
      </span>
    );
  }
  return (
    <span className="text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
      ≈ Estimado
    </span>
  );
}

export function HardwareSpecsCard({
  profile,
  calc,
  isLoading,
  onOverrideEraseBlock,
  onOverridePageSize,
}: HardwareSpecsCardProps) {
  const rows: Array<{
    label: string;
    value: string;
    status: SpecConfidence;
    note?: string;
  }> = [
    {
      label: 'Controladora NVMe',
      value: profile.controller.value,
      status: profile.controller.status,
      note: profile.controller.note,
    },
    {
      label: 'Canales NAND',
      value: `${profile.nandChannels.value} canales`,
      status: profile.nandChannels.status,
      note: profile.nandChannels.note,
    },
    {
      label: 'Memoria NAND',
      value: `${profile.nandVendor.value} · ${profile.nandType.value} · ${profile.nandLayers.value}`,
      status: profile.nandType.status,
      note: `${profile.dieDensityGb.value} Gb por die`,
    },
    {
      label: 'Soporte LBA 4Kn (4096 B)',
      value: profile.supports4Kn.value ? 'Soportado (lbaf 4096 B)' : 'No confirmado / 512e por defecto',
      status: profile.supports4Kn.status,
      note: profile.supports4Kn.note,
    },
    {
      label: 'Página NAND / Planos por die',
      value: `${profile.pageSizeKiB.value} KiB / ${profile.planesPerDie.value} planos`,
      status:
        profile.pageSizeKiB.status === 'verified' && profile.planesPerDie.status === 'verified'
          ? 'verified'
          : 'estimated',
      note: profile.pageSizeKiB.note,
    },
    {
      label: 'Erase Block / Superblock',
      value: `${profile.eraseBlockMiB.value} MiB`,
      status: profile.eraseBlockMiB.status,
      note: profile.eraseBlockMiB.note,
    },
    {
      label: 'Caché DRAM',
      value: profile.hasDram.value ? `Sí · ${profile.dramSizeMB.value}` : `No · ${profile.dramSizeMB.value}`,
      status: profile.hasDram.status,
      note: profile.hasDram.note,
    },
    {
      label: 'Resistencia (TBW) e Interfaz',
      value: `${formatNumber(profile.tbw.value)} TBW · ${profile.interfaceSpec.value}`,
      status: profile.tbw.status,
      note: profile.tbw.note,
    },
  ];

  return (
    <section
      id="hardware-specs"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header & KPI Ribbon */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Bloque 1 · Ficha técnica y geometría física NAND
            </p>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
              {profile.modelName}
            </h2>
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
            <span className="text-emerald-700 dark:text-emerald-400 font-medium">✓ Verificado (specs)</span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-700 dark:text-amber-400 font-medium">≈ Estimado (heurística NAND)</span>
          </div>
        </div>

        {/* 4-column key geometry summary strip */}
        <div className="mt-4 pt-4 border-t border-[#E2DFD7] dark:border-slate-800 grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Alineación Maestra (A)</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-mono font-semibold tabular-nums text-[#0057FF] dark:text-blue-400">
                {calc.layers.masterAlignmentMiB}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">MiB</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
              {formatNumber(calc.layers.masterAlignmentSectors)} sect. @ {calc.lbaSize} B
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Espacio Útil (tras OP)</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {calc.usableCapacityGiB.toFixed(1)}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">GiB</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
              {formatNumber(calc.usableSectors)} sectores
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Reserva OP Final</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {calc.opActualPercent.toFixed(2)}%
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                ({calc.opReservedGiB.toFixed(1)} GiB)
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
              {formatNumber(calc.opReservedSectors)} sect. libres
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Tipo NAND / DRAM</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span
                className={`text-2xl font-mono font-semibold ${
                  profile.nandType.value === 'QLC'
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {profile.nandType.value}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {profile.hasDram.value ? 'DRAM' : 'HMB'}
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
              {profile.nandChannels.value} ch · {profile.planesPerDie.value} planos/die
            </div>
          </div>
        </div>
      </div>

      {/* Loading skeleton or table */}
      {isLoading ? (
        <div className="p-5 space-y-3" aria-busy="true">
          <div className="h-4 w-56 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
          {[...Array(6)].map((_, idx) => (
            <div
              key={idx}
              className="grid grid-cols-12 gap-4 py-2 border-b border-slate-100 dark:border-slate-800/70"
            >
              <div className="col-span-4 h-4 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
              <div className="col-span-6 h-4 bg-slate-100 dark:bg-slate-800/70 rounded animate-pulse" />
              <div className="col-span-2 h-4 bg-slate-100 dark:bg-slate-800/70 rounded animate-pulse" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {/* Specifications Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-5 w-56">Especificación</th>
                  <th className="py-2.5 px-4">Valor y detalle técnico</th>
                  <th className="py-2.5 px-5 text-right w-32">Confianza</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80 text-sm">
                {rows.map((row) => (
                  <tr
                    key={row.label}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-2.5 px-5 font-medium text-slate-700 dark:text-slate-300 align-top">
                      {row.label}
                    </td>
                    <td className="py-2.5 px-4 align-top">
                      <div className="font-mono text-[13px] text-slate-900 dark:text-slate-100 tabular-nums">
                        {row.value}
                      </div>
                      {row.note && (
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {row.note}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-5 text-right align-top">
                      <StatusText status={row.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Manual geometry fine-tuning bar */}
          <div className="px-5 py-3 bg-slate-50/80 dark:bg-[#101720] border-t border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="text-slate-600 dark:text-slate-400 font-medium">
              Ajuste fino de geometría NAND (recalcula A al instante):
            </span>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400">Superblock:</span>
                {[4, 8, 16].map((mib) => (
                  <button
                    key={mib}
                    type="button"
                    onClick={() => onOverrideEraseBlock(mib)}
                    className={`px-2 py-1 rounded font-mono tabular-nums cursor-pointer transition-colors ${
                      profile.eraseBlockMiB.value === mib
                        ? 'bg-[#0057FF] text-white font-medium'
                        : 'bg-white dark:bg-[#0B1215] border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-slate-400'
                    }`}
                  >
                    {mib} MiB
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400">Página:</span>
                {[8, 16, 32].map((kib) => (
                  <button
                    key={kib}
                    type="button"
                    onClick={() => onOverridePageSize(kib)}
                    className={`px-2 py-1 rounded font-mono tabular-nums cursor-pointer transition-colors ${
                      profile.pageSizeKiB.value === kib
                        ? 'bg-[#0057FF] text-white font-medium'
                        : 'bg-white dark:bg-[#0B1215] border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-slate-400'
                    }`}
                  >
                    {kib} KiB
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* WAF Expectation, Warnings & Sources */}
          <div className="p-5 border-t border-[#E2DFD7] dark:border-slate-800 space-y-4">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                WAF Esperado y Criterio de Alineación Maestra
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {profile.wafExpectation}
              </p>
              <p className="text-xs font-mono text-slate-500 dark:text-slate-400 pt-1">
                A = {calc.layers.alignmentRationale}
              </p>
            </div>

            {profile.warnings.length > 0 && (
              <div className="space-y-2">
                {profile.warnings.map((w, idx) => {
                  const style =
                    w.severity === 'critical'
                      ? 'border-rose-200 dark:border-rose-900/80 bg-rose-50/70 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200'
                      : w.severity === 'warning'
                        ? 'border-amber-200 dark:border-amber-900/80 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                        : 'border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] text-slate-700 dark:text-slate-300';
                  const Icon =
                    w.severity === 'critical'
                      ? ShieldAlert
                      : w.severity === 'warning'
                        ? AlertTriangle
                        : Info;
                  return (
                    <div
                      key={`${w.title}-${idx}`}
                      className={`p-3 rounded-md border flex items-start gap-2.5 text-xs ${style}`}
                    >
                      <Icon className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold">{w.title}</div>
                        <p className="mt-0.5 opacity-90 leading-relaxed">{w.detail}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Verified Web Grounding Sources */}
            {(() => {
              const safeSources = profile.sources
                .map((src) => ({ title: src.title, uri: sanitizeHttpUrl(src.uri) }))
                .filter((src): src is { title: string; uri: string } => Boolean(src.uri));
              return (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
                  <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                    Fuentes consultadas ({safeSources.length})
                  </div>
                  {safeSources.length > 0 ? (
                    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                      {safeSources.map((src) => (
                        <li key={src.uri}>
                          <a
                            href={src.uri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[#0057FF] dark:text-blue-400 hover:underline"
                          >
                            <span className="max-w-xs truncate">{src.title}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Perfil local cargado. Pulsa «Buscar especificaciones y optimizar» para consultar fuentes web en vivo.
                    </p>
                  )}
                </div>
              );
            })()}
          </div>
        </>
      )}
    </section>
  );
}
