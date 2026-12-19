import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Database,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Terminal,
  Trash2,
  ArrowUp,
  ArrowDown,
  Loader2,
} from 'lucide-react';
import type { FilesystemType, OptimizerConfig, PartitionSpec } from '../types/nvme';
import { NVME_PRESETS, parseNvmeIdNsOutput, type NvmePreset } from '../lib/nvmePresets';
import { slugifySsdId, type CloudSsdCatalogEntry } from '../lib/firebaseClient';

interface ConfigFormProps {
  config: OptimizerConfig;
  onChange: (next: OptimizerConfig) => void;
  onLookup: (forceWebRefresh?: boolean) => void;
  onApplyPreset: (preset: NvmePreset) => void;
  sharedCatalog: CloudSsdCatalogEntry[];
  isLoadingCatalog: boolean;
  onSelectCatalogEntry: (entry: CloudSsdCatalogEntry) => void;
  onRefreshCatalog: () => void;
  catalogHitNotice: string | null;
  isLookingUp: boolean;
  lookupError: string | null;
  afterSection2Slot?: React.ReactNode;
}

const FILESYSTEMS: Array<{ value: FilesystemType; label: string; note: string }> = [
  { value: 'xfs', label: 'XFS', note: 'Servidor / BD' },
  { value: 'ext4', label: 'Ext4', note: 'General POSIX' },
  { value: 'btrfs', label: 'Btrfs', note: 'CoW / Snapshots' },
  { value: 'f2fs', label: 'F2FS', note: 'Flash-friendly' },
  { value: 'zfs', label: 'ZFS', note: 'ashift / Pool' },
];

export function ConfigForm({
  config,
  onChange,
  onLookup,
  onApplyPreset,
  sharedCatalog,
  isLoadingCatalog,
  onSelectCatalogEntry,
  onRefreshCatalog,
  catalogHitNotice,
  isLookingUp,
  lookupError,
  afterSection2Slot,
}: ConfigFormProps) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showIdNsParser, setShowIdNsParser] = useState(false);
  const [rawIdNsText, setRawIdNsText] = useState('');
  const [parserMessage, setParserMessage] = useState<string | null>(null);

  // Autocomplete combobox state
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const comboboxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (comboboxRef.current && !comboboxRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  type SuggestionItem =
    | { kind: 'cloud'; key: string; label: string; subtitle: string; entry: CloudSsdCatalogEntry }
    | { kind: 'preset'; key: string; label: string; subtitle: string; preset: NvmePreset };

  const suggestions = useMemo<SuggestionItem[]>(() => {
    const q = config.modelQuery.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    const seenSlugs = new Set<string>();
    const items: SuggestionItem[] = [];

    for (const entry of sharedCatalog) {
      const haystack = `${entry.modelName} ${entry.profile.controller.value} ${entry.profile.nandVendor.value} ${entry.profile.nandType.value} ${entry.profile.nominalCapacityGB.value}GB`.toLowerCase();
      if (tokens.length === 0 || tokens.every((t) => haystack.includes(t))) {
        seenSlugs.add(entry.id);
        items.push({
          kind: 'cloud',
          key: `cloud-${entry.id}`,
          label: entry.modelName,
          subtitle: `${entry.profile.controller.value} · ${entry.profile.nandType.value} · ${entry.profile.supports4Kn.value ? '4Kn' : '512e'} · ${entry.profile.nominalCapacityGB.value} GB`,
          entry,
        });
      }
    }

    for (const preset of NVME_PRESETS) {
      const slug = slugifySsdId(preset.modelQuery);
      if (seenSlugs.has(slug)) continue;
      const haystack = `${preset.modelQuery} ${preset.label} ${preset.subtitle} ${preset.profile.controller.value} ${preset.profile.nandType.value}`.toLowerCase();
      if (tokens.length === 0 || tokens.every((t) => haystack.includes(t))) {
        items.push({
          kind: 'preset',
          key: `preset-${preset.id}`,
          label: preset.label,
          subtitle: preset.subtitle,
          preset,
        });
      }
    }

    return items.slice(0, 12);
  }, [config.modelQuery, sharedCatalog]);

  const handleSelectSuggestion = (item: SuggestionItem) => {
    if (item.kind === 'cloud') {
      onSelectCatalogEntry(item.entry);
    } else {
      onApplyPreset(item.preset);
    }
    setIsDropdownOpen(false);
    setHighlightedIdx(-1);
  };

  const update = <K extends keyof OptimizerConfig>(key: K, value: OptimizerConfig[K]) => {
    onChange({ ...config, [key]: value });
  };

  const handleParseIdNs = () => {
    const parsed = parseNvmeIdNsOutput(rawIdNsText);
    if (parsed.detectedFields.length === 0) {
      setParserMessage(
        'No se detectaron campos nsze, lbaf (in use), npwg, npwa ni optimal_io_size en el texto pegado.'
      );
      return;
    }

    const next: OptimizerConfig = { ...config };
    if (parsed.nsze) {
      next.exactTotalSectors = parsed.nsze;
      if (parsed.lbaSize) {
        next.exactSectorsLbaUnit = parsed.lbaSize;
      }
    }
    if (parsed.lbaSize) {
      next.lbaSize = parsed.lbaSize;
    }
    if (parsed.npwg) {
      next.npwgSectors = parsed.npwg;
      setShowAdvanced(true);
    }
    if (parsed.npwa) {
      next.npwaSectors = parsed.npwa;
      setShowAdvanced(true);
    }
    if (parsed.optimalIoSize) {
      next.optimalIoSizeBytes = parsed.optimalIoSize;
      setShowAdvanced(true);
    }

    onChange(next);
    setParserMessage(`Detectado y aplicado: ${parsed.detectedFields.join(' · ')}`);
  };

  const handleStackToggle = (key: keyof OptimizerConfig['stack']) => {
    const nextStack = { ...config.stack, [key]: !config.stack[key] };
    if (key === 'gptPure' && nextStack.gptPure) {
      nextStack.lvm = false;
      nextStack.luks2 = false;
      nextStack.raidMdadm = false;
    } else if (key !== 'gptPure' && nextStack[key]) {
      nextStack.gptPure = false;
    }
    // Keep at least GPT pure active if all unchecked
    if (!nextStack.gptPure && !nextStack.lvm && !nextStack.luks2 && !nextStack.raidMdadm) {
      nextStack.gptPure = true;
    }
    update('stack', nextStack);
  };

  const addPartition = () => {
    const nextPart: PartitionSpec = {
      id: `p-${Date.now()}`,
      name: `vol${config.partitions.length + 1}`,
      mountPoint: `/mnt/vol${config.partitions.length + 1}`,
      sizeValue: 64,
      unit: 'GiB',
      isEfi: false,
    };
    // Insert before any "remaining" partition so remaining stays at the end naturally
    const remIdx = config.partitions.findIndex((p) => p.unit === 'remaining');
    const next = [...config.partitions];
    if (remIdx >= 0) {
      next.splice(remIdx, 0, nextPart);
    } else {
      next.push(nextPart);
    }
    update('partitions', next);
  };

  const updatePartition = (id: string, patch: Partial<PartitionSpec>) => {
    const next = config.partitions.map((p) => {
      if (p.id !== id) {
        // Ensure only one partition uses 'remaining' at a time
        if (patch.unit === 'remaining' && p.unit === 'remaining') {
          return { ...p, unit: 'GiB' as const, sizeValue: p.sizeValue || 64 };
        }
        return p;
      }
      return { ...p, ...patch };
    });
    update('partitions', next);
  };

  const removePartition = (id: string) => {
    if (config.partitions.length <= 1) return;
    update(
      'partitions',
      config.partitions.filter((p) => p.id !== id)
    );
  };

  const movePartition = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= config.partitions.length) return;
    const next = [...config.partitions];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    update('partitions', next);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setIsDropdownOpen(false);
    onLookup(false);
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleSubmit}
        className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800"
      >
      {/* Section 1: Model & Web Grounding */}
      <div className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            1. Unidad NVMe y Geometría Base
          </h2>
          <button
            type="button"
            onClick={() => setShowIdNsParser((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>Pegar nvme id-ns</span>
          </button>
        </div>

        {/* Quick presets */}
        <div>
          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
            Presets de referencia rápida
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            {NVME_PRESETS.map((preset) => {
              const active =
                config.modelQuery.trim().toLowerCase() === preset.modelQuery.toLowerCase();
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onApplyPreset(preset)}
                  className={`text-left px-2.5 py-2 rounded-md border text-xs transition-colors cursor-pointer ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200 font-medium'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <div className="truncate font-medium">{preset.label}</div>
                  <div className="truncate text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {preset.subtitle}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Raw nvme id-ns parser collapsible */}
        {showIdNsParser && (
          <div className="p-3 rounded-md bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="text-xs text-slate-600 dark:text-slate-400">
              Pega la salida de <code className="font-mono text-slate-900 dark:text-slate-200">nvme id-ns /dev/nvme0n1</code> para detectar <code className="font-mono">nsze</code>, <code className="font-mono">lbaf</code> activo, <code className="font-mono">npwg</code> y <code className="font-mono">npwa</code>.
            </div>
            <textarea
              rows={4}
              value={rawIdNsText}
              onChange={(e) => setRawIdNsText(e.target.value)}
              placeholder={'nsze    : 0x1d1c1116\nnpwg    : 31\nnpwa    : 31\nlbaf  1 : ms:0   lbads:12  rp:0x1 (in use)'}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] px-2.5 py-2 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleParseIdNs}
                className="px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:bg-slate-800 dark:hover:bg-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Extraer parámetros
              </button>
              <button
                type="button"
                onClick={() => {
                  setRawIdNsText('');
                  setParserMessage(null);
                }}
                className="text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
              >
                Limpiar
              </button>
            </div>
            {parserMessage && (
              <p className="text-xs font-mono text-slate-700 dark:text-slate-300">{parserMessage}</p>
            )}
          </div>
        )}

        {/* Model SKU input with Shared DB Autocomplete Combobox */}
        <div ref={comboboxRef} className="relative">
          <div className="flex items-center justify-between gap-2 mb-1">
            <label
              htmlFor="ssd-model"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Modelo exacto del SSD / SKU
            </label>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {sharedCatalog.length > 0
                ? `${sharedCatalog.length} en BBDD compartida`
                : 'Autocompletado BBDD'}
            </span>
          </div>

          <div className="relative flex items-center">
            <input
              id="ssd-model"
              type="text"
              role="combobox"
              aria-expanded={isDropdownOpen}
              aria-controls="ssd-catalog-listbox"
              aria-autocomplete="list"
              autoComplete="off"
              required
              value={config.modelQuery}
              onFocus={() => setIsDropdownOpen(true)}
              onChange={(e) => {
                update('modelQuery', e.target.value);
                setIsDropdownOpen(true);
                setHighlightedIdx(-1);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setIsDropdownOpen(true);
                  setHighlightedIdx((prev) =>
                    suggestions.length === 0 ? -1 : (prev + 1) % suggestions.length
                  );
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setIsDropdownOpen(true);
                  setHighlightedIdx((prev) =>
                    suggestions.length === 0
                      ? -1
                      : prev <= 0
                        ? suggestions.length - 1
                        : prev - 1
                  );
                } else if (e.key === 'Enter' && isDropdownOpen && highlightedIdx >= 0 && suggestions[highlightedIdx]) {
                  e.preventDefault();
                  handleSelectSuggestion(suggestions[highlightedIdx]);
                } else if (e.key === 'Escape') {
                  setIsDropdownOpen(false);
                }
              }}
              placeholder="Busca o escribe modelo (ej. Samsung 990 PRO 2TB)..."
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] pl-3 pr-9 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <button
              type="button"
              aria-label={isDropdownOpen ? 'Cerrar lista de modelos' : 'Abrir buscador de modelos en BBDD'}
              onClick={() => setIsDropdownOpen((v) => !v)}
              className="absolute right-1.5 p-1.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              {isDropdownOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>

          {isDropdownOpen && (
            <div
              id="ssd-catalog-listbox"
              role="listbox"
              className="absolute left-0 right-0 top-full mt-1 z-40 rounded-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 shadow-lg overflow-hidden"
            >
              <div className="px-3 py-1.5 bg-slate-50 dark:bg-[#0B101C] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <Database className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                  <span>
                    {isLoadingCatalog
                      ? 'Consultando BBDD compartida...'
                      : 'Coincidencias en BBDD compartida y referencias'}
                  </span>
                </span>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onRefreshCatalog}
                  className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoadingCatalog ? 'animate-spin' : ''}`} />
                  <span>Actualizar</span>
                </button>
              </div>

              {suggestions.length === 0 ? (
                <div className="p-3 text-xs text-slate-500 dark:text-slate-400">
                  No existe aún en la BBDD compartida. Pulsa{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-200">
                    Buscar especificaciones y optimizar
                  </strong>{' '}
                  para consultarlo en TechPowerUp y añadirlo automáticamente.
                </div>
              ) : (
                <ul className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                  {suggestions.map((item, idx) => {
                    const isHighlighted = idx === highlightedIdx;
                    return (
                      <li
                        key={item.key}
                        role="option"
                        aria-selected={isHighlighted}
                        onMouseEnter={() => setHighlightedIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectSuggestion(item);
                        }}
                        className={`px-3 py-2 cursor-pointer transition-colors ${
                          isHighlighted
                            ? 'bg-blue-50 dark:bg-blue-950/50'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {item.label}
                          </span>
                          <span
                            className={`text-[10px] font-medium shrink-0 ${
                              item.kind === 'cloud'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {item.kind === 'cloud' ? 'BBDD compartida' : 'Referencia'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {item.subtitle}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {catalogHitNotice && (
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-700 dark:text-emerald-400">
              <span>{catalogHitNotice}</span>
              <button
                type="button"
                disabled={isLookingUp}
                onClick={() => onLookup(true)}
                className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer whitespace-nowrap"
              >
                Refrescar desde la web
              </button>
            </div>
          )}
        </div>

        {/* Device path & Nominal capacity */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="device-path"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Dispositivo Linux
            </label>
            <input
              id="device-path"
              type="text"
              value={config.devicePath}
              onChange={(e) => update('devicePath', e.target.value)}
              placeholder="/dev/nvme0n1"
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label
              htmlFor="nominal-gb"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Capacidad nominal (GB)
            </label>
            <input
              id="nominal-gb"
              type="number"
              min={64}
              max={65536}
              value={config.nominalCapacityGB}
              onChange={(e) => update('nominalCapacityGB', e.target.value)}
              placeholder="Opcional (ej. 2000)"
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-3 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        {/* Exact Total Sectors (priority override from nvme id-ns) */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label
              htmlFor="exact-sectors"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Sectores totales exactos (<code className="font-mono">nvme id-ns nsze</code>)
            </label>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Prioritario si se indica</span>
          </div>
          <div className="flex gap-2">
            <input
              id="exact-sectors"
              type="text"
              inputMode="numeric"
              value={config.exactTotalSectors}
              onChange={(e) => update('exactTotalSectors', e.target.value.replace(/[^\d]/g, ''))}
              placeholder="Ej. 488378646 (4Kn) o 3907029168 (512B)"
              className="flex-1 min-w-0 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-3 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <select
              aria-label="Unidad LBA de sectores introducidos"
              value={config.exactSectorsLbaUnit}
              onChange={(e) =>
                update('exactSectorsLbaUnit', Number(e.target.value) as 4096 | 512)
              }
              className="w-24 shrink-0 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-2 py-2 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value={4096}>@ 4096 B</option>
              <option value={512}>@ 512 B</option>
            </select>
          </div>
        </div>

        {/* Target LBA format */}
        <div>
          <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            Formato LBA objetivo
          </span>
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-md bg-slate-100 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => update('lbaSize', 4096)}
              className={`px-3 py-2 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                config.lbaSize === 4096
                  ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs border border-slate-200 dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              4096 B / 4Kn (Rec.)
            </button>
            <button
              type="button"
              onClick={() => update('lbaSize', 512)}
              className={`px-3 py-2 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                config.lbaSize === 512
                  ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs border border-slate-200 dark:border-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              512 B / 512e
            </button>
          </div>
        </div>

        {/* Advanced kernel/NVMe parameters */}
        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 py-1 cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Parámetros de kernel / NVMe (Opcionales)</span>
            </span>
            {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {showAdvanced && (
            <div className="mt-2.5 grid grid-cols-3 gap-2">
              <div>
                <label
                  htmlFor="opt-io"
                  className="block text-[11px] font-mono text-slate-600 dark:text-slate-400 mb-1"
                >
                  optimal_io_size (B)
                </label>
                <input
                  id="opt-io"
                  type="text"
                  inputMode="numeric"
                  value={config.optimalIoSizeBytes}
                  onChange={(e) => update('optimalIoSizeBytes', e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="Ej. 131072"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label
                  htmlFor="npwg"
                  className="block text-[11px] font-mono text-slate-600 dark:text-slate-400 mb-1"
                >
                  npwg (LBAs)
                </label>
                <input
                  id="npwg"
                  type="text"
                  inputMode="numeric"
                  value={config.npwgSectors}
                  onChange={(e) => update('npwgSectors', e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="Ej. 32"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label
                  htmlFor="npwa"
                  className="block text-[11px] font-mono text-slate-600 dark:text-slate-400 mb-1"
                >
                  npwa (LBAs)
                </label>
                <input
                  id="npwa"
                  type="text"
                  inputMode="numeric"
                  value={config.npwaSectors}
                  onChange={(e) => update('npwaSectors', e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="Ej. 32"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          )}
        </div>

        {/* Lookup Primary CTA */}
        <button
          type="submit"
          disabled={isLookingUp || !config.modelQuery.trim()}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 dark:disabled:bg-blue-900 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
        >
          {isLookingUp ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Consultando TechPowerUp y datasheets...</span>
            </>
          ) : (
            <>
              <Search className="w-4 h-4" />
              <span>Buscar especificaciones y optimizar</span>
            </>
          )}
        </button>

        {lookupError && (
          <div
            role="alert"
            className="p-3 rounded-md border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200"
          >
            {lookupError}
          </div>
        )}
      </div>

      {/* Section 2: Storage Stack, Filesystem & OP */}
      <div className="p-5 space-y-4">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          2. Stack, Filesystem y Over-Provisioning
        </h2>

        {/* Stack checkboxes */}
        <div>
          <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
            Stack de almacenamiento
          </span>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['gptPure', 'GPT puro'],
                ['lvm', 'LVM'],
                ['luks2', 'LUKS2'],
                ['raidMdadm', 'RAID (mdadm)'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  config.stack[key]
                    ? 'border-blue-600 bg-blue-50/60 dark:bg-blue-950/30 text-blue-900 dark:text-blue-200'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <input
                  type="checkbox"
                  checked={config.stack[key]}
                  onChange={() => handleStackToggle(key)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          {config.stack.raidMdadm && (
            <div className="mt-2.5 grid grid-cols-2 gap-2 p-2.5 rounded-md bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800">
              <div>
                <label
                  htmlFor="raid-level"
                  className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  Nivel RAID
                </label>
                <select
                  id="raid-level"
                  value={config.raidLevel}
                  onChange={(e) =>
                    update('raidLevel', e.target.value as OptimizerConfig['raidLevel'])
                  }
                  className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] px-2 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                >
                  <option value="1">RAID 1 (Mirror)</option>
                  <option value="10">RAID 10</option>
                  <option value="0">RAID 0 (Stripe)</option>
                  <option value="5">RAID 5</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="raid-devices"
                  className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  Nº dispositivos
                </label>
                <input
                  id="raid-devices"
                  type="number"
                  min={2}
                  max={16}
                  value={config.raidDevices}
                  onChange={(e) =>
                    update('raidDevices', Math.max(2, Math.min(16, Number(e.target.value) || 2)))
                  }
                  className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
          )}
          {config.stack.lvm && config.stack.luks2 && (
            <div className="mt-2.5 p-2.5 rounded-md bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800 space-y-1.5">
              <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Orden de apilamiento ({config.stack.raidMdadm ? 'RAID → ' : ''}capas → FS)
              </span>
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded bg-slate-200/70 dark:bg-slate-800/80">
                <button
                  type="button"
                  onClick={() =>
                    update('tuning', {
                      ...(config.tuning ?? {
                        stackOrder: 'raid-lvm-luks-fs',
                        cpuProfile: 'x86_modern',
                        xtuneProfile: 'low_latency',
                        enabledParams: {},
                        paramValues: {},
                        includeSibaritasInScript: false,
                        includeXtuneInScript: false,
                      }),
                      stackOrder: 'raid-lvm-luks-fs',
                    })
                  }
                  className={`py-1 px-1.5 rounded text-[11px] font-mono transition-colors whitespace-nowrap cursor-pointer ${
                    (config.tuning?.stackOrder ?? 'raid-lvm-luks-fs') === 'raid-lvm-luks-fs'
                      ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  LVM → LUKS2
                </button>
                <button
                  type="button"
                  onClick={() =>
                    update('tuning', {
                      ...(config.tuning ?? {
                        stackOrder: 'raid-lvm-luks-fs',
                        cpuProfile: 'x86_modern',
                        xtuneProfile: 'low_latency',
                        enabledParams: {},
                        paramValues: {},
                        includeSibaritasInScript: false,
                        includeXtuneInScript: false,
                      }),
                      stackOrder: 'raid-luks-lvm-fs',
                    })
                  }
                  className={`py-1 px-1.5 rounded text-[11px] font-mono transition-colors whitespace-nowrap cursor-pointer ${
                    config.tuning?.stackOrder === 'raid-luks-lvm-fs'
                      ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  LUKS2 → LVM
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Filesystem selector */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label
              htmlFor="fs-select"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Sistema de archivos
            </label>
            <a
              href="#filesystem-studio"
              className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              Opciones mkfs, Sibaritas y xTune ↓
            </a>
          </div>
          <div className="grid grid-cols-5 gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800">
            {FILESYSTEMS.map((fs) => {
              const active = config.filesystem === fs.value;
              return (
                <button
                  key={fs.value}
                  type="button"
                  onClick={() => update('filesystem', fs.value)}
                  className={`py-1.5 px-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs border border-slate-200 dark:border-slate-700'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {fs.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Over-Provisioning Slider */}
        <div>
          <div className="flex items-baseline justify-between mb-1.5">
            <label
              htmlFor="op-slider"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Over-Provisioning (OP) estático adicional
            </label>
            <span className="text-sm font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
              {config.opPercent}%
            </span>
          </div>
          <input
            id="op-slider"
            type="range"
            min={0}
            max={20}
            step={1}
            value={config.opPercent}
            onChange={(e) => update('opPercent', Number(e.target.value))}
            className="w-full accent-blue-600 cursor-pointer"
          />
          <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-400 mt-1">
            <span>0%</span>
            <span>5%</span>
            <span>10% (Rec.)</span>
            <span>15%</span>
            <span>20%</span>
          </div>
        </div>
      </div>
      </form>

      {afterSection2Slot}

      {/* Section 3: Dynamic Partition Scheme */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            3. Esquema de Particiones
          </h2>
          <button
            type="button"
            onClick={addPartition}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Añadir</span>
          </button>
        </div>

        <div className="space-y-2.5">
          {config.partitions.map((part, idx) => (
            <div
              key={part.id}
              className="p-3 rounded-md bg-slate-50 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800 space-y-2"
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-slate-400 w-5 shrink-0 tabular-nums">
                  #{idx + 1}
                </span>
                <input
                  type="text"
                  aria-label={`Nombre partición ${idx + 1}`}
                  value={part.name}
                  onChange={(e) => updatePartition(part.id, { name: e.target.value })}
                  placeholder="Etiqueta (ej. root)"
                  className="w-24 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
                <input
                  type="text"
                  aria-label={`Punto de montaje partición ${idx + 1}`}
                  value={part.mountPoint}
                  onChange={(e) =>
                    updatePartition(part.id, {
                      mountPoint: e.target.value,
                      isEfi: e.target.value.trim() === '/boot/efi' ? true : part.isEfi,
                    })
                  }
                  placeholder="/mnt/data"
                  className="flex-1 min-w-0 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    aria-label="Subir partición"
                    disabled={idx === 0}
                    onClick={() => movePartition(idx, -1)}
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Bajar partición"
                    disabled={idx === config.partitions.length - 1}
                    onClick={() => movePartition(idx, 1)}
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Eliminar partición"
                    disabled={config.partitions.length <= 1}
                    onClick={() => removePartition(part.id)}
                    className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 pl-7">
                {part.unit !== 'remaining' ? (
                  <input
                    type="number"
                    min={1}
                    aria-label={`Tamaño partición ${idx + 1}`}
                    value={part.sizeValue}
                    onChange={(e) =>
                      updatePartition(part.id, {
                        sizeValue: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-24 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] px-2 py-1 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-600"
                  />
                ) : (
                  <span className="text-xs text-slate-500 dark:text-slate-400 italic">
                    Todo el espacio útil restante
                  </span>
                )}

                <select
                  aria-label={`Unidad partición ${idx + 1}`}
                  value={part.unit}
                  onChange={(e) =>
                    updatePartition(part.id, {
                      unit: e.target.value as PartitionSpec['unit'],
                      sizeValue: e.target.value === 'remaining' ? 0 : part.sizeValue || 64,
                    })
                  }
                  className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] px-2 py-1 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
                >
                  <option value="MiB">MiB</option>
                  <option value="GiB">GiB</option>
                  <option value="remaining">Resto útil</option>
                </select>

                <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={Boolean(part.isEfi)}
                    onChange={(e) => updatePartition(part.id, { isEfi: e.target.checked })}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>EFI/ESP</span>
                </label>
              </div>

              {/* Optional manual start sector for NAND boundary audit */}
              <div className="flex items-center gap-2 pl-7 pt-0.5">
                <label
                  htmlFor={`custom-start-${part.id}`}
                  className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap"
                >
                  Sector inicio:
                </label>
                <input
                  id={`custom-start-${part.id}`}
                  type="text"
                  inputMode="numeric"
                  value={part.customStartSector ?? ''}
                  onChange={(e) =>
                    updatePartition(part.id, {
                      customStartSector: e.target.value.replace(/[^\d]/g, ''),
                    })
                  }
                  placeholder="Auto (alineado A)"
                  className="flex-1 min-w-0 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] px-2 py-1 text-[11px] font-mono tabular-nums text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-600"
                />
                {part.customStartSector && (
                  <button
                    type="button"
                    onClick={() => updatePartition(part.id, { customStartSector: '' })}
                    className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Auto
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
