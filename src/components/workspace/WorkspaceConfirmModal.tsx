import React, { useEffect } from 'react';
import { Loader2, X } from 'lucide-react';
import type { PendingWorkspaceAction } from './types';

interface WorkspaceConfirmModalProps {
  pendingAction: PendingWorkspaceAction | null;
  activeModelName: string;
  userEmail?: string | null;
  isExecuting: boolean;
  progressText: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function WorkspaceConfirmModal({
  pendingAction,
  activeModelName,
  userEmail,
  isExecuting,
  progressText,
  onCancel,
  onConfirm,
}: WorkspaceConfirmModalProps) {
  useEffect(() => {
    if (!pendingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExecuting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingAction, isExecuting, onCancel]);

  if (!pendingAction) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#020D19]/70 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-confirm-title"
      onClick={() => !isExecuting && onCancel()}
    >
      <div
        className="w-full max-w-md rounded-lg bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E2DFD7] dark:border-slate-800 flex items-center justify-between gap-2">
          <h3
            id="workspace-confirm-title"
            className="text-base font-semibold text-[#0B1215] dark:text-[#F8F7F4]"
          >
            {pendingAction.type === 'create-doc' && 'Confirmar exportación a Google Docs'}
            {pendingAction.type === 'create-sheet' && 'Confirmar creación de Google Sheet'}
            {pendingAction.type === 'append-sheet' && 'Confirmar escritura en Google Sheets'}
            {pendingAction.type === 'publish-checklist' && 'Confirmar publicación en Google Tasks'}
            {pendingAction.type === 'create-tasklist' && 'Confirmar nueva lista en Google Tasks'}
            {pendingAction.type === 'create-task' && 'Confirmar nueva tarea en Google Tasks'}
            {pendingAction.type === 'toggle-task' &&
              (pendingAction.nextCompleted
                ? 'Confirmar tarea completada'
                : 'Confirmar reapertura de tarea')}
            {pendingAction.type === 'delete-task' && 'Confirmar eliminación de tarea'}
          </h3>
          <button
            type="button"
            disabled={isExecuting}
            onClick={onCancel}
            aria-label="Cerrar diálogo"
            className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {pendingAction.type === 'create-doc' && (
            <>
              <p>
                Se creará un documento editable de Google Docs en tu Google Drive llamado{' '}
                <strong className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                  {pendingAction.title}
                </strong>
                .
              </p>
              <p className="font-mono text-slate-500 dark:text-slate-400">
                Contenido: Geometría NAND + Kernel · Auditoría de fronteras · Tabla GPT ({pendingAction.partitionCount} part.) · Benchmarks ({pendingAction.benchmarkCount}) · udev/sysctl/fstab · Script Bash + Verificación.
              </p>
            </>
          )}

          {pendingAction.type === 'create-sheet' && (
            <>
              <p>
                Se creará un nuevo libro en tu Google Drive llamado{' '}
                <strong className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                  {pendingAction.title}
                </strong>
                .
              </p>
              <p className="font-mono text-slate-500 dark:text-slate-400">
                Pestañas: Resumen SSD (1 fila) · Particiones ({pendingAction.partitionCount}) ·
                Benchmarks ({pendingAction.benchmarkCount})
              </p>
            </>
          )}

          {pendingAction.type === 'append-sheet' && (
            <>
              <p>
                Se añadirá una fila con los datos del SSD{' '}
                <strong className="text-[#0B1215] dark:text-[#F8F7F4]">{activeModelName}</strong> en
                el libro{' '}
                <strong className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                  {pendingAction.spreadsheetTitle}
                </strong>
                .
              </p>
              <p className="font-mono text-slate-500 dark:text-slate-400">
                Pestaña destino: {pendingAction.sheetTitle}
              </p>
            </>
          )}

          {pendingAction.type === 'publish-checklist' && (
            <>
              <p>
                Se {pendingAction.createNewList ? 'creará la lista y se ' : ''}añadirán{' '}
                <strong className="font-mono tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                  {pendingAction.items.length}
                </strong>{' '}
                tareas de aprovisionamiento NVMe en{' '}
                <strong className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                  {pendingAction.targetListTitle}
                </strong>
                .
              </p>
              {pendingAction.dueDate && (
                <p className="font-mono text-slate-500 dark:text-slate-400">
                  Fecha límite asignada: {pendingAction.dueDate}
                </p>
              )}
            </>
          )}

          {pendingAction.type === 'create-tasklist' && (
            <p>
              Se creará una nueva lista en Google Tasks llamada{' '}
              <strong className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                {pendingAction.title}
              </strong>
              .
            </p>
          )}

          {pendingAction.type === 'create-task' && (
            <>
              <p>
                Se añadirá la tarea{' '}
                <strong className="text-[#0B1215] dark:text-[#F8F7F4]">
                  {pendingAction.title}
                </strong>{' '}
                en la lista{' '}
                <strong className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                  {pendingAction.taskListTitle}
                </strong>
                .
              </p>
              {pendingAction.dueDate && (
                <p className="font-mono text-slate-500 dark:text-slate-400">
                  Vencimiento: {pendingAction.dueDate}
                </p>
              )}
            </>
          )}

          {pendingAction.type === 'toggle-task' && (
            <p>
              Se marcará como{' '}
              <strong className="text-[#0B1215] dark:text-[#F8F7F4]">
                {pendingAction.nextCompleted ? 'completada' : 'pendiente'}
              </strong>{' '}
              la tarea{' '}
              <strong className="text-[#0B1215] dark:text-[#F8F7F4]">
                «{pendingAction.task.title}»
              </strong>{' '}
              en la lista <span className="font-mono">{pendingAction.taskListTitle}</span>.
            </p>
          )}

          {pendingAction.type === 'delete-task' && (
            <p>
              Esta acción eliminará permanentemente la tarea{' '}
              <strong className="text-[#0B1215] dark:text-[#F8F7F4]">
                «{pendingAction.task.title}»
              </strong>{' '}
              de la lista <span className="font-mono">{pendingAction.taskListTitle}</span> en tu
              cuenta de Google Tasks.
            </p>
          )}

          {userEmail && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              Cuenta destino: <span className="font-mono">{userEmail}</span>
            </div>
          )}

          {progressText && (
            <div className="flex items-center gap-2 text-[#0057FF] dark:text-blue-400 font-medium pt-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>{progressText}</span>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 bg-[#F8F7F4] dark:bg-[#101720] border-t border-[#E2DFD7] dark:border-slate-800 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isExecuting}
            onClick={onCancel}
            className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={isExecuting}
            onClick={onConfirm}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-white text-xs font-medium transition-colors cursor-pointer ${
              pendingAction.type === 'delete-task'
                ? 'bg-[#9A0002] hover:bg-[#7F0002] disabled:opacity-50'
                : 'bg-[#0057FF] hover:bg-[#0046CC] disabled:opacity-50'
            }`}
          >
            {isExecuting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Procesando...</span>
              </>
            ) : (
              <span>
                {pendingAction.type === 'delete-task'
                  ? 'Confirmar eliminación'
                  : 'Confirmar y ejecutar'}
              </span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
