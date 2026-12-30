import React, { useEffect, useState } from 'react';
import { Clock, Cloud, RotateCcw, Trash2, X } from 'lucide-react';
import type { SavedOptimization } from '../types/nvme';
import type { CloudOptimizationRecord } from '../lib/firebaseClient';
import { formatStackSummary } from '../lib/sanitize';

interface HistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  localEntries: SavedOptimization[];
  cloudEntries: CloudOptimizationRecord[];
  isSignedIn: boolean;
  onLoadLocalEntry: (entry: SavedOptimization) => void;
  onDeleteLocalEntry: (id: string) => void;
  onClearLocalAll: () => void;
  onLoadCloudEntry: (entry: CloudOptimizationRecord) => void;
  onDeleteCloudEntry: (id: string) => void;
}

export function HistoryDrawer({
  isOpen,
  onClose,
  localEntries,
  cloudEntries,
  isSignedIn,
  onLoadLocalEntry,
  onDeleteLocalEntry,
  onClearLocalAll,
  onLoadCloudEntry,
  onDeleteCloudEntry,
}: HistoryDrawerProps) {
  const [tab, setTab] = useState<'cloud' | 'local'>(isSignedIn ? 'cloud' : 'local');
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setTab(isSignedIn ? 'cloud' : 'local');
      setConfirmClear(false);
    }
  }, [isOpen, isSignedIn]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Historial de optimizaciones NVMe"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md h-full bg-white dark:bg-[#0B1215] border-l border-[#E2DFD7] dark:border-slate-800 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E2DFD7] dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Historial de perfiles NVMe
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sincronización en Firestore y caché local del navegador
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar historial"
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setTab('cloud')}
              className={`py-1.5 rounded font-medium transition-colors cursor-pointer ${
                tab === 'cloud'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Firestore ({cloudEntries.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('local')}
              className={`py-1.5 rounded font-medium transition-colors cursor-pointer ${
                tab === 'local'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Local ({localEntries.length})
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
          {tab === 'cloud' ? (
            !isSignedIn ? (
              <div className="p-8 text-center space-y-2">
                <Cloud className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
                <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Inicia sesión con Google
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Conecta tu cuenta Google para sincronizar perfiles NVMe, benchmarks y conversaciones en Firestore entre dispositivos.
                </p>
              </div>
            ) : cloudEntries.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Cloud className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
                <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Sin perfiles en Firestore todavía
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Pulsa «Guardar perfil» en la barra superior para persistir esta configuración en la nube.
                </p>
              </div>
            ) : (
              cloudEntries.map((entry) => {
                const dt = new Date(entry.createdAt);
                return (
                  <div
                    key={entry.id}
                    className="p-4 hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {entry.modelName}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                          {entry.lbaSize}B · A={entry.masterAlignmentMiB}M · OP {entry.opPercent}% · {entry.stackSummary} · {entry.filesystem.toUpperCase()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDeleteCloudEntry(entry.id)}
                        aria-label={`Eliminar ${entry.modelName}`}
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums">
                        {dt.toLocaleDateString('es-ES')} {dt.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          onLoadCloudEntry(entry);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0057FF] dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Cargar desde nube</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )
          ) : localEntries.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <Clock className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
              <div className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Sin configuraciones locales
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Cada búsqueda web o perfil guardado se conservará también localmente en este navegador.
              </p>
            </div>
          ) : (
            localEntries.map((entry) => {
              const dt = new Date(entry.timestamp);
              const stackSummary = formatStackSummary({
                raid: entry.config.stack.raidMdadm,
                raidLevel: entry.config.raidLevel,
                luks2: entry.config.stack.luks2,
                lvm: entry.config.stack.lvm,
              });
              return (
                <div
                  key={entry.id}
                  className="p-4 hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {entry.profile.modelName}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                        {entry.config.lbaSize}B · OP {entry.config.opPercent}% · {stackSummary} ·{' '}
                        {entry.config.filesystem.toUpperCase()}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteLocalEntry(entry.id)}
                      aria-label={`Eliminar ${entry.profile.modelName}`}
                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">
                      {dt.toLocaleDateString('es-ES')} {dt.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onLoadLocalEntry(entry);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0057FF] dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Cargar configuración</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {tab === 'local' && localEntries.length > 0 && (
          <div className="px-5 py-3.5 border-t border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] flex items-center justify-between">
            {confirmClear ? (
              <div className="flex items-center justify-between w-full gap-2 text-xs">
                <span className="text-rose-700 dark:text-rose-400 font-medium">
                  ¿Eliminar todo el historial local?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClearLocalAll();
                      setConfirmClear(false);
                    }}
                    className="px-2.5 py-1 rounded bg-rose-600 text-white font-medium cursor-pointer"
                  >
                    Vaciar
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="text-xs text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
              >
                Vaciar historial local
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
