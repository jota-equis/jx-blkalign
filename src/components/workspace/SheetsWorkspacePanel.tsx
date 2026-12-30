import React, { useMemo } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  ExternalLink,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  Table2,
} from 'lucide-react';
import type {
  DriveSpreadsheetFile,
  ImportedSsdInventoryRow,
  ParsedSheetInventoryResult,
  SpreadsheetMetadata,
  SpreadsheetWriteResult,
} from '../../lib/googleSheetsClient';
import { sanitizeHttpUrl } from '../../lib/sanitize';
import type { PendingWorkspaceAction } from './types';

interface SheetsWorkspacePanelProps {
  activeModelName: string;
  partitionCount: number;
  benchmarkCount: number;
  sheetsMode: 'export' | 'import';
  onSheetsModeChange: (mode: 'export' | 'import') => void;
  spreadsheets: DriveSpreadsheetFile[];
  isLoadingSpreadsheets: boolean;
  sheetSearch: string;
  onSheetSearchChange: (q: string) => void;
  selectedSpreadsheetId: string;
  onSelectSpreadsheet: (id: string) => void;
  selectedMeta: SpreadsheetMetadata | null;
  isLoadingMeta: boolean;
  selectedTabTitle: string;
  onSelectTab: (tabTitle: string) => void;
  tabValues: string[][];
  isLoadingValues: boolean;
  parsedInventory: ParsedSheetInventoryResult;
  newSheetTitle: string;
  onNewSheetTitleChange: (title: string) => void;
  sheetsError: string | null;
  sheetsSuccess: SpreadsheetWriteResult | null;
  importedRowNotice: string | null;
  onDismissImportNotice: () => void;
  onRefreshSpreadsheets: () => void;
  onRequestAction: (action: PendingWorkspaceAction) => void;
  onImportRow: (row: ImportedSsdInventoryRow) => void;
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function SheetsWorkspacePanel({
  activeModelName,
  partitionCount,
  benchmarkCount,
  sheetsMode,
  onSheetsModeChange,
  spreadsheets,
  isLoadingSpreadsheets,
  sheetSearch,
  onSheetSearchChange,
  selectedSpreadsheetId,
  onSelectSpreadsheet,
  selectedMeta,
  isLoadingMeta,
  selectedTabTitle,
  onSelectTab,
  tabValues,
  isLoadingValues,
  parsedInventory,
  newSheetTitle,
  onNewSheetTitleChange,
  sheetsError,
  sheetsSuccess,
  importedRowNotice,
  onDismissImportNotice,
  onRefreshSpreadsheets,
  onRequestAction,
  onImportRow,
}: SheetsWorkspacePanelProps) {
  const filteredSpreadsheets = useMemo(() => {
    const q = sheetSearch.trim().toLowerCase();
    if (!q) return spreadsheets;
    return spreadsheets.filter((f) => f.name.toLowerCase().includes(q));
  }, [spreadsheets, sheetSearch]);

  return (
    <div>
      {/* Sub-navigation bar */}
      <div className="px-5 py-3 bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800/80">
          <button
            type="button"
            onClick={() => onSheetsModeChange('export')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              sheetsMode === 'export'
                ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Exportar a Sheets
          </button>
          <button
            type="button"
            onClick={() => onSheetsModeChange('import')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              sheetsMode === 'import'
                ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Importar inventario SSD
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-mono tabular-nums">
            {spreadsheets.length} {spreadsheets.length === 1 ? 'libro' : 'libros'} en Drive
          </span>
          <button
            type="button"
            disabled={isLoadingSpreadsheets}
            onClick={onRefreshSpreadsheets}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1215] text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSpreadsheets ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      <div className="p-5 space-y-5">
        {sheetsSuccess && (
          <div className="p-3.5 rounded-md border border-[#064E3B]/30 dark:border-emerald-900 bg-emerald-50/80 dark:bg-emerald-950/30 flex flex-wrap items-center justify-between gap-3 text-xs text-[#064E3B] dark:text-emerald-200">
            <div>
              <span className="font-semibold">Exportación completada:</span>{' '}
              <span className="font-mono">{sheetsSuccess.title}</span> · Pestañas:{' '}
              <span className="font-mono">{sheetsSuccess.updatedTabs.join(', ')}</span> ·{' '}
              <span className="font-mono tabular-nums">{sheetsSuccess.rowsWritten}</span> filas
              escritas.
            </div>
            {sanitizeHttpUrl(sheetsSuccess.spreadsheetUrl) && (
              <a
                href={sanitizeHttpUrl(sheetsSuccess.spreadsheetUrl) ?? '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold underline hover:no-underline whitespace-nowrap shrink-0"
              >
                <span>Abrir en Google Sheets</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {importedRowNotice && (
          <div className="p-3 rounded-md border border-[#0057FF]/30 dark:border-blue-900 bg-blue-50/80 dark:bg-blue-950/30 flex items-center justify-between gap-2 text-xs text-[#0057FF] dark:text-blue-200">
            <span className="inline-flex items-center gap-1.5">
              <Check className="w-4 h-4 shrink-0" />
              <span>{importedRowNotice}</span>
            </span>
            <button
              type="button"
              onClick={onDismissImportNotice}
              className="hover:underline cursor-pointer"
            >
              Ocultar
            </button>
          </div>
        )}

        {sheetsError && (
          <div
            role="alert"
            className="p-3 rounded-md border border-[#9A0002]/30 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-[#9A0002] dark:text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{sheetsError}</span>
          </div>
        )}

        {sheetsMode === 'export' && (
          <div className="divide-y divide-[#E2DFD7] dark:divide-slate-800 space-y-6">
            {/* Create new multi-tab spreadsheet */}
            <div className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                  Crear nuevo libro multi-pestaña
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Genera 3 pestañas listas para auditoría: Resumen SSD (1 fila) · Particiones (
                  <span className="font-mono tabular-nums">{partitionCount}</span>) · Benchmarks
                  fio/iozone (<span className="font-mono tabular-nums">{benchmarkCount}</span>)
                </p>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={newSheetTitle}
                  onChange={(e) => onNewSheetTitleChange(e.target.value)}
                  placeholder="Nombre del nuevo libro de Google Sheets"
                  aria-label="Nombre del nuevo libro de Google Sheets"
                  className="flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                />
                <button
                  type="button"
                  disabled={!newSheetTitle.trim()}
                  onClick={() =>
                    onRequestAction({
                      type: 'create-sheet',
                      title: newSheetTitle.trim(),
                      partitionCount,
                      benchmarkCount,
                    })
                  }
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Crear libro multi-pestaña</span>
                </button>
              </div>
            </div>

            {/* Append to existing spreadsheet */}
            <div className="pt-6 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                  Añadir unidad actual a una hoja existente
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Selecciona cualquier hoja de tu Google Drive y la pestaña real donde añadir la
                  fila de resumen del SSD activo ({activeModelName}).
                </p>
              </div>

              {isLoadingSpreadsheets && spreadsheets.length === 0 ? (
                <div className="space-y-2" aria-busy="true">
                  <div className="h-9 rounded-md bg-slate-100 dark:bg-slate-800 animate-pulse" />
                  <div className="h-9 rounded-md bg-slate-100 dark:bg-slate-800 animate-pulse" />
                </div>
              ) : spreadsheets.length === 0 ? (
                <div className="py-6 text-center space-y-2 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No se encontraron libros de Google Sheets en tu cuenta todavía.
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Crea el primero con el botón superior para empezar tu inventario de unidades
                    NVMe.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-6 space-y-1">
                    <label
                      htmlFor="ws-sheet-select-export"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Libro de Google Sheets
                    </label>
                    <select
                      id="ws-sheet-select-export"
                      value={selectedSpreadsheetId}
                      onChange={(e) => onSelectSpreadsheet(e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                    >
                      {spreadsheets.map((file) => (
                        <option key={file.id} value={file.id}>
                          {file.name}
                          {file.modifiedTime ? ` (${formatShortDate(file.modifiedTime)})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-3 space-y-1">
                    <label
                      htmlFor="ws-tab-select-export"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Pestaña real
                    </label>
                    <select
                      id="ws-tab-select-export"
                      disabled={isLoadingMeta || !selectedMeta || selectedMeta.sheets.length === 0}
                      value={selectedTabTitle}
                      onChange={(e) => onSelectTab(e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF] disabled:opacity-60"
                    >
                      {isLoadingMeta ? (
                        <option value="">Leyendo pestañas...</option>
                      ) : selectedMeta && selectedMeta.sheets.length > 0 ? (
                        selectedMeta.sheets.map((tab) => (
                          <option key={tab.sheetId} value={tab.title}>
                            {tab.title}
                          </option>
                        ))
                      ) : (
                        <option value="">Sin pestañas</option>
                      )}
                    </select>
                  </div>

                  <div className="md:col-span-3">
                    <button
                      type="button"
                      disabled={!selectedMeta || !selectedTabTitle || isLoadingMeta}
                      onClick={() => {
                        if (!selectedMeta || !selectedTabTitle) return;
                        onRequestAction({
                          type: 'append-sheet',
                          spreadsheetId: selectedMeta.spreadsheetId,
                          spreadsheetTitle: selectedMeta.title,
                          spreadsheetUrl: selectedMeta.spreadsheetUrl,
                          sheetTitle: selectedTabTitle,
                        });
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md border border-[#0057FF]/40 dark:border-blue-500/40 bg-white dark:bg-[#020D19] hover:bg-blue-50 dark:hover:bg-blue-950/40 text-[#0057FF] dark:text-blue-400 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Añadir fila resumen</span>
                    </button>
                  </div>
                </div>
              )}

              {selectedMeta && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    Pestaña activa:{' '}
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {selectedTabTitle || '—'}
                    </span>{' '}
                    ·{' '}
                    <span className="font-mono tabular-nums">
                      {Math.max(0, tabValues.length - 1)}
                    </span>{' '}
                    filas de datos detectadas
                  </span>
                  {sanitizeHttpUrl(selectedMeta.spreadsheetUrl) && (
                    <a
                      href={sanitizeHttpUrl(selectedMeta.spreadsheetUrl) ?? '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#0057FF] dark:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      <span>Abrir libro</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {sheetsMode === 'import' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4 space-y-1">
                <label
                  htmlFor="ws-sheet-search"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Filtrar libros
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="ws-sheet-search"
                    type="text"
                    value={sheetSearch}
                    onChange={(e) => onSheetSearchChange(e.target.value)}
                    placeholder="Buscar por nombre..."
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] pl-8 pr-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                  />
                </div>
              </div>

              <div className="md:col-span-5 space-y-1">
                <label
                  htmlFor="ws-sheet-select-import"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Libro origen
                </label>
                <select
                  id="ws-sheet-select-import"
                  disabled={isLoadingSpreadsheets || filteredSpreadsheets.length === 0}
                  value={selectedSpreadsheetId}
                  onChange={(e) => onSelectSpreadsheet(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                >
                  {filteredSpreadsheets.length === 0 ? (
                    <option value="">Sin hojas coincidentes</option>
                  ) : (
                    filteredSpreadsheets.map((file) => (
                      <option key={file.id} value={file.id}>
                        {file.name}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div className="md:col-span-3 space-y-1">
                <label
                  htmlFor="ws-tab-select-import"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Pestaña
                </label>
                <select
                  id="ws-tab-select-import"
                  disabled={isLoadingMeta || !selectedMeta || selectedMeta.sheets.length === 0}
                  value={selectedTabTitle}
                  onChange={(e) => onSelectTab(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                >
                  {selectedMeta && selectedMeta.sheets.length > 0 ? (
                    selectedMeta.sheets.map((tab) => (
                      <option key={tab.sheetId} value={tab.title}>
                        {tab.title}
                      </option>
                    ))
                  ) : (
                    <option value="">Sin pestañas</option>
                  )}
                </select>
              </div>
            </div>

            {parsedInventory.headers.length > 0 && (
              <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                <Table2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>
                  Columnas mapeadas:{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-300">
                    {parsedInventory.matchedColumns.length > 0
                      ? parsedInventory.matchedColumns.join(' · ')
                      : 'Modo genérico (primera columna como Modelo)'}
                  </span>
                </span>
              </div>
            )}

            {isLoadingMeta || isLoadingValues ? (
              <div className="space-y-2 py-2" aria-busy="true">
                <div className="h-8 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-8 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-8 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              </div>
            ) : parsedInventory.rows.length === 0 ? (
              <div className="py-8 text-center border-t border-[#E2DFD7] dark:border-slate-800 space-y-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No se detectaron filas de inventario SSD en la pestaña{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-300">
                    {selectedTabTitle || 'actual'}
                  </span>
                  .
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Exporta primero un libro desde la pestaña «Exportar a Sheets» o selecciona otra
                  pestaña con columnas como Modelo, Capacidad, Sectores, LBA o Filesystem.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto border-t border-[#E2DFD7] dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2DFD7] dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pr-3 font-medium">Fila</th>
                      <th className="py-2.5 px-3 font-medium">Modelo SSD</th>
                      <th className="py-2.5 px-3 font-medium">Dispositivo</th>
                      <th className="py-2.5 px-3 font-medium text-right">Capacidad</th>
                      <th className="py-2.5 px-3 font-medium text-right">Sectores</th>
                      <th className="py-2.5 px-3 font-medium">LBA · FS · OP</th>
                      <th className="py-2.5 pl-3 font-medium text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2DFD7] dark:divide-slate-800">
                    {parsedInventory.rows.slice(0, 50).map((row) => (
                      <tr
                        key={row.rowNumber}
                        className="hover:bg-[#F8F7F4] dark:hover:bg-[#101720] transition-colors"
                      >
                        <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-400">
                          #{row.rowNumber}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-[#0B1215] dark:text-[#F8F7F4]">
                          {row.modelQuery}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-400">
                          {row.devicePath || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                          {row.nominalCapacityGB ? `${row.nominalCapacityGB} GB` : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-600 dark:text-slate-400">
                          {row.exactTotalSectors || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {[
                            row.lbaSize ? `${row.lbaSize}B` : null,
                            row.filesystem ? row.filesystem.toUpperCase() : null,
                            row.opPercent !== undefined ? `OP ${row.opPercent}%` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </td>
                        <td className="py-2.5 pl-3 text-right">
                          <button
                            type="button"
                            onClick={() => onImportRow(row)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] hover:border-[#0057FF] hover:text-[#0057FF] dark:hover:text-blue-400 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <ArrowDownToLine className="w-3 h-3" />
                            <span>Cargar</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
