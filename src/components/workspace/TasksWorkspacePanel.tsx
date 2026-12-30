import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import type {
  GoogleTaskItem,
  GoogleTaskList,
  NvmeChecklistDraftItem,
} from '../../lib/googleTasksClient';
import type { PendingWorkspaceAction } from './types';

interface TasksWorkspacePanelProps {
  activeModelName: string;
  activeStackBadgeText: string;
  tasksMode: 'checklist' | 'manager';
  onTasksModeChange: (mode: 'checklist' | 'manager') => void;
  taskLists: GoogleTaskList[];
  isLoadingTaskLists: boolean;
  selectedTaskListId: string;
  onSelectTaskList: (listId: string) => void;
  tasks: GoogleTaskItem[];
  isLoadingTasks: boolean;
  tasksError: string | null;
  tasksSuccess: string | null;
  onDismissSuccess: () => void;
  onRefreshTasks: () => void;
  checklistDraft: NvmeChecklistDraftItem[];
  checklistNewListTitle: string;
  onChecklistNewListTitleChange: (title: string) => void;
  onToggleChecklistItem: (id: string) => void;
  onToggleAllChecklist: (selectAll: boolean) => void;
  onRequestAction: (action: PendingWorkspaceAction) => void;
  newListTitleInput: string;
  onNewListTitleInputChange: (val: string) => void;
  showNewListForm: boolean;
  onShowNewListFormChange: (show: boolean) => void;
  newTaskTitle: string;
  onNewTaskTitleChange: (val: string) => void;
  newTaskNotes: string;
  onNewTaskNotesChange: (val: string) => void;
  newTaskDueDate: string;
  onNewTaskDueDateChange: (val: string) => void;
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

function formatDueDateOnly(iso?: string): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

export function TasksWorkspacePanel({
  activeModelName,
  activeStackBadgeText,
  tasksMode,
  onTasksModeChange,
  taskLists,
  isLoadingTaskLists,
  selectedTaskListId,
  onSelectTaskList,
  tasks,
  isLoadingTasks,
  tasksError,
  tasksSuccess,
  onDismissSuccess,
  onRefreshTasks,
  checklistDraft,
  checklistNewListTitle,
  onChecklistNewListTitleChange,
  onToggleChecklistItem,
  onToggleAllChecklist,
  onRequestAction,
  newListTitleInput,
  onNewListTitleInputChange,
  showNewListForm,
  onShowNewListFormChange,
  newTaskTitle,
  onNewTaskTitleChange,
  newTaskNotes,
  onNewTaskNotesChange,
  newTaskDueDate,
  onNewTaskDueDateChange,
}: TasksWorkspacePanelProps) {
  const [checklistTargetMode, setChecklistTargetMode] = useState<'new' | 'existing'>('new');
  const [checklistDueDate, setChecklistDueDate] = useState('');
  const [taskFilterStatus, setTaskFilterStatus] = useState<'all' | 'pending' | 'completed'>('all');
  const [taskSearch, setTaskSearch] = useState('');

  const selectedChecklistItems = useMemo(
    () => checklistDraft.filter((i) => i.selected),
    [checklistDraft]
  );

  const activeTaskList = useMemo(
    () => taskLists.find((l) => l.id === selectedTaskListId) ?? null,
    [taskLists, selectedTaskListId]
  );

  const taskStats = useMemo(() => {
    let completed = 0;
    for (const t of tasks) {
      if (t.status === 'completed') completed += 1;
    }
    return {
      total: tasks.length,
      completed,
      pending: tasks.length - completed,
    };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    return tasks.filter((t) => {
      if (taskFilterStatus === 'pending' && t.status === 'completed') return false;
      if (taskFilterStatus === 'completed' && t.status !== 'completed') return false;
      if (q) {
        const hay = `${t.title} ${t.notes ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, taskFilterStatus, taskSearch]);

  return (
    <div>
      {/* Sub-navigation bar */}
      <div className="px-5 py-3 bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800/80">
          <button
            type="button"
            onClick={() => onTasksModeChange('checklist')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tasksMode === 'checklist'
                ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Checklist de despliegue NVMe
          </button>
          <button
            type="button"
            onClick={() => onTasksModeChange('manager')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tasksMode === 'manager'
                ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Gestor de listas y tareas
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-mono tabular-nums">
            {taskLists.length} {taskLists.length === 1 ? 'lista' : 'listas'} · {taskStats.pending}{' '}
            pendientes
          </span>
          <button
            type="button"
            disabled={isLoadingTaskLists || isLoadingTasks}
            onClick={onRefreshTasks}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1215] text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isLoadingTaskLists || isLoadingTasks ? 'animate-spin' : ''}`}
            />
            <span>Sincronizar</span>
          </button>
        </div>
      </div>

      <div className="p-5 space-y-5">
        {tasksSuccess && (
          <div className="p-3 rounded-md border border-[#064E3B]/30 dark:border-emerald-900 bg-emerald-50/80 dark:bg-emerald-950/30 flex items-center justify-between gap-2 text-xs text-[#064E3B] dark:text-emerald-200">
            <span className="inline-flex items-center gap-1.5">
              <Check className="w-4 h-4 shrink-0" />
              <span>{tasksSuccess}</span>
            </span>
            <button
              type="button"
              onClick={onDismissSuccess}
              className="hover:underline cursor-pointer"
            >
              Ocultar
            </button>
          </div>
        )}

        {tasksError && (
          <div
            role="alert"
            className="p-3 rounded-md border border-[#9A0002]/30 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-[#9A0002] dark:text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{tasksError}</span>
          </div>
        )}

        {tasksMode === 'checklist' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                  Checklist técnico generado para {activeModelName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Adaptado al stack activo ({activeStackBadgeText}). Selecciona los pasos que
                  quieres enviar a Google Tasks.
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => onToggleAllChecklist(true)}
                  className="text-[#0057FF] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Todas
                </button>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <button
                  type="button"
                  onClick={() => onToggleAllChecklist(false)}
                  className="text-slate-500 dark:text-slate-400 hover:underline cursor-pointer"
                >
                  Ninguna
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end border-t border-b border-[#E2DFD7] dark:border-slate-800 py-4">
              <div className="md:col-span-3 space-y-1">
                <label
                  htmlFor="ws-checklist-dest-mode"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Destino en Tasks
                </label>
                <select
                  id="ws-checklist-dest-mode"
                  value={checklistTargetMode}
                  onChange={(e) => setChecklistTargetMode(e.target.value as 'new' | 'existing')}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                >
                  <option value="new">Crear lista nueva</option>
                  <option value="existing" disabled={taskLists.length === 0}>
                    Usar lista existente ({taskLists.length})
                  </option>
                </select>
              </div>

              <div className="md:col-span-4 space-y-1">
                {checklistTargetMode === 'new' ? (
                  <>
                    <label
                      htmlFor="ws-checklist-new-list"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Nombre de la nueva lista
                    </label>
                    <input
                      id="ws-checklist-new-list"
                      type="text"
                      value={checklistNewListTitle}
                      onChange={(e) => onChecklistNewListTitleChange(e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                    />
                  </>
                ) : (
                  <>
                    <label
                      htmlFor="ws-checklist-existing-list"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Lista destino
                    </label>
                    <select
                      id="ws-checklist-existing-list"
                      value={selectedTaskListId}
                      onChange={(e) => onSelectTaskList(e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                    >
                      {taskLists.map((list) => (
                        <option key={list.id} value={list.id}>
                          {list.title}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </div>

              <div className="md:col-span-2 space-y-1">
                <label
                  htmlFor="ws-checklist-due"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Fecha límite (opc.)
                </label>
                <input
                  id="ws-checklist-due"
                  type="date"
                  value={checklistDueDate}
                  onChange={(e) => setChecklistDueDate(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-2.5 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                />
              </div>

              <div className="md:col-span-3">
                <button
                  type="button"
                  disabled={
                    selectedChecklistItems.length === 0 ||
                    (checklistTargetMode === 'new'
                      ? !checklistNewListTitle.trim()
                      : !selectedTaskListId)
                  }
                  onClick={() => {
                    const targetListTitle =
                      checklistTargetMode === 'new'
                        ? checklistNewListTitle.trim()
                        : activeTaskList?.title || 'Lista seleccionada';
                    onRequestAction({
                      type: 'publish-checklist',
                      createNewList: checklistTargetMode === 'new',
                      targetListId: selectedTaskListId,
                      targetListTitle,
                      dueDate: checklistDueDate,
                      items: selectedChecklistItems,
                    });
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Publicar ({selectedChecklistItems.length})</span>
                </button>
              </div>
            </div>

            <ul className="divide-y divide-[#E2DFD7] dark:divide-slate-800">
              {checklistDraft.map((item, idx) => (
                <li key={item.id} className="py-3 flex items-start gap-3">
                  <input
                    id={`chk-${item.id}`}
                    type="checkbox"
                    checked={item.selected}
                    onChange={() => onToggleChecklistItem(item.id)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-slate-600 text-[#0057FF] focus:ring-[#0057FF] cursor-pointer"
                  />
                  <label htmlFor={`chk-${item.id}`} className="flex-1 min-w-0 cursor-pointer">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="text-[11px] font-medium text-[#0057FF] dark:text-blue-400">
                        {item.category}
                      </span>
                      <span className="text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4]">
                        {item.title}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      {item.notes}
                    </p>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}

        {tasksMode === 'manager' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex-1 min-w-[220px] space-y-1">
                <label
                  htmlFor="ws-tasklist-select"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Lista de Google Tasks
                </label>
                <select
                  id="ws-tasklist-select"
                  disabled={isLoadingTaskLists || taskLists.length === 0}
                  value={selectedTaskListId}
                  onChange={(e) => onSelectTaskList(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                >
                  {taskLists.length === 0 ? (
                    <option value="">Sin listas en Google Tasks</option>
                  ) : (
                    taskLists.map((list) => (
                      <option key={list.id} value={list.id}>
                        {list.title}{list.createdByApp ? '' : ' (solo lectura)'}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <button
                type="button"
                onClick={() => onShowNewListFormChange(!showNewListForm)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>Nueva lista</span>
              </button>
            </div>

            {showNewListForm && (
              <div className="p-3.5 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={newListTitleInput}
                  onChange={(e) => onNewListTitleInputChange(e.target.value)}
                  placeholder="Nombre de la nueva lista (ej. Mantenimiento Servidores NVMe)"
                  className="flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!newListTitleInput.trim()}
                    onClick={() =>
                      onRequestAction({
                        type: 'create-tasklist',
                        title: newListTitleInput.trim(),
                      })
                    }
                    className="px-3.5 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Crear lista
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onShowNewListFormChange(false);
                      onNewListTitleInputChange('');
                    }}
                    className="px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-400 cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}

            {activeTaskList && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newTaskTitle.trim()) return;
                  onRequestAction({
                    type: 'create-task',
                    taskListId: activeTaskList.id,
                    taskListTitle: activeTaskList.title,
                    title: newTaskTitle.trim(),
                    notes: newTaskNotes.trim(),
                    dueDate: newTaskDueDate,
                  });
                }}
                className="border-t border-b border-[#E2DFD7] dark:border-slate-800 py-4 space-y-2.5"
              >
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                  <input
                    type="text"
                    value={newTaskTitle}
                    onChange={(e) => onNewTaskTitleChange(e.target.value)}
                    placeholder={`Añadir tarea en "${activeTaskList.title}"...`}
                    aria-label="Título de la nueva tarea"
                    className="md:col-span-7 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                  />
                  <input
                    type="date"
                    value={newTaskDueDate}
                    onChange={(e) => onNewTaskDueDateChange(e.target.value)}
                    aria-label="Fecha límite de la nueva tarea"
                    className="md:col-span-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] px-2.5 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                  />
                  <button
                    type="submit"
                    disabled={!newTaskTitle.trim()}
                    className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Añadir</span>
                  </button>
                </div>
                <input
                  type="text"
                  value={newTaskNotes}
                  onChange={(e) => onNewTaskNotesChange(e.target.value)}
                  placeholder="Notas técnicas opcionales (ej. comando nvme smart-log, servidor destino...)"
                  aria-label="Notas opcionales de la tarea"
                  className="w-full rounded-md border border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                />
              </form>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={taskSearch}
                  onChange={(e) => setTaskSearch(e.target.value)}
                  placeholder="Buscar tareas..."
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#020D19] pl-8 pr-3 py-1.5 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                />
              </div>

              <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-slate-800/80 text-xs">
                {(
                  [
                    { id: 'all', label: `Todas (${taskStats.total})` },
                    { id: 'pending', label: `Pendientes (${taskStats.pending})` },
                    { id: 'completed', label: `Completadas (${taskStats.completed})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setTaskFilterStatus(f.id)}
                    className={`px-2.5 py-1 rounded font-medium font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      taskFilterStatus === f.id
                        ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {activeTaskList && !activeTaskList.createdByApp && (
              <div className="p-2.5 rounded-md border border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] text-[11px] text-slate-600 dark:text-slate-400">
                Lista externa en modo <strong className="text-[#0B1215] dark:text-[#F8F7F4]">solo lectura</strong>: por seguridad, solo se permite modificar o eliminar tareas dentro de listas creadas por esta aplicación.
              </div>
            )}

            {isLoadingTaskLists || isLoadingTasks ? (
              <div className="space-y-2 py-2" aria-busy="true">
                <div className="h-11 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-11 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-11 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              </div>
            ) : filteredTasks.length === 0 ? (
              <div className="py-8 text-center border-t border-[#E2DFD7] dark:border-slate-800 space-y-1.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {tasks.length === 0
                    ? `La lista "${activeTaskList?.title || 'actual'}" no tiene tareas todavía.`
                    : 'Ninguna tarea coincide con el filtro actual.'}
                </p>
                {tasks.length === 0 && (
                  <button
                    type="button"
                    onClick={() => onTasksModeChange('checklist')}
                    className="text-xs font-medium text-[#0057FF] dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Generar checklist de despliegue NVMe para esta unidad
                  </button>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-[#E2DFD7] dark:divide-slate-800 border-t border-[#E2DFD7] dark:border-slate-800">
                {filteredTasks.map((task) => {
                  const isDone = task.status === 'completed';
                  const canMutate = Boolean(activeTaskList?.createdByApp);
                  return (
                    <li key={task.id} className="py-3 flex items-start justify-between gap-3 group">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <button
                          type="button"
                          disabled={!canMutate}
                          onClick={() => {
                            if (!activeTaskList || !canMutate) return;
                            onRequestAction({
                              type: 'toggle-task',
                              taskListId: activeTaskList.id,
                              taskListTitle: activeTaskList.title,
                              task,
                              nextCompleted: !isDone,
                            });
                          }}
                          aria-label={
                            isDone
                              ? `Marcar "${task.title}" como pendiente`
                              : `Marcar "${task.title}" como completada`
                          }
                          title={
                            canMutate
                              ? isDone
                                ? 'Marcar como pendiente'
                                : 'Marcar como completada'
                              : 'Solo lectura (lista externa)'
                          }
                          className="mt-0.5 text-slate-400 hover:text-[#0057FF] dark:hover:text-blue-400 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                        >
                          {isDone ? (
                            <CheckCircle2 className="w-4 h-4 text-[#064E3B] dark:text-emerald-400" />
                          ) : (
                            <Circle className="w-4 h-4" />
                          )}
                        </button>

                        <div className="min-w-0 flex-1">
                          <div
                            className={`text-xs font-medium break-words ${
                              isDone
                                ? 'line-through text-slate-400 dark:text-slate-500'
                                : 'text-[#0B1215] dark:text-[#F8F7F4]'
                            }`}
                          >
                            {task.title}
                          </div>
                          {task.notes && (
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 whitespace-pre-line break-words">
                              {task.notes}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] font-mono tabular-nums text-slate-400">
                            {task.due && <span>Vence: {formatDueDateOnly(task.due)}</span>}
                            {task.due && task.updated && <span aria-hidden="true">·</span>}
                            {task.updated && (
                              <span>Actualizada: {formatShortDate(task.updated)}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      {canMutate && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!activeTaskList) return;
                            onRequestAction({
                              type: 'delete-task',
                              taskListId: activeTaskList.id,
                              taskListTitle: activeTaskList.title,
                              task,
                            });
                          }}
                          aria-label={`Eliminar tarea "${task.title}"`}
                          className="p-1.5 rounded text-slate-400 hover:text-[#9A0002] dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
