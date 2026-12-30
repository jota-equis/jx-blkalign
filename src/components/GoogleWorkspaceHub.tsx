import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, FileSpreadsheet, FileText, ListChecks, LogOut } from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import {
  createGoogleDocCheatSheet,
  getCachedWorkspaceToken,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  WorkspaceAuthExpiredError,
  type DriveUploadResult,
} from '../lib/googleDriveAuth';
import { generateCheatSheetHtml } from '../lib/cheatSheetExport';
import { sanitizeHttpUrl } from '../lib/sanitize';
import {
  appendNvmeSummaryToSheet,
  createNvmeSpreadsheet,
  getSpreadsheetMetadata,
  listUserSpreadsheets,
  parseInventoryRowsFromSheet,
  readSheetValues,
  type DriveSpreadsheetFile,
  type ImportedSsdInventoryRow,
  type ParsedSheetInventoryResult,
  type SpreadsheetMetadata,
  type SpreadsheetWriteResult,
} from '../lib/googleSheetsClient';
import {
  buildNvmeDeploymentChecklist,
  createTask,
  createTaskList,
  deleteTask,
  listTaskLists,
  listTasks,
  updateTaskStatus,
  type GoogleTaskItem,
  type GoogleTaskList,
  type NvmeChecklistDraftItem,
} from '../lib/googleTasksClient';
import { BENCHMARK_PRESETS } from '../lib/benchmarkEngine';
import { appCache } from '../lib/cacheManager';
import { computeWorkerClient } from '../lib/computeWorkerClient';
import { GoogleSignInButton } from './GoogleSignInButton';
import { SheetsWorkspacePanel } from './workspace/SheetsWorkspacePanel';
import { TasksWorkspacePanel } from './workspace/TasksWorkspacePanel';
import { WorkspaceConfirmModal } from './workspace/WorkspaceConfirmModal';
import type { PendingWorkspaceAction, WorkspaceHubTab } from './workspace/types';

export type { WorkspaceHubTab } from './workspace/types';

interface GoogleWorkspaceHubProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  googleUser: User | null;
  hasDriveToken: boolean;
  activeTab: WorkspaceHubTab;
  onActiveTabChange: (tab: WorkspaceHubTab) => void;
  onAuthChange: (user: User | null, hasToken: boolean) => void;
  onImportFromSheet: (row: ImportedSsdInventoryRow) => void;
}

const SHEET_META_TTL_MS = 2 * 60 * 1000;

function sheetMetaCacheKey(spreadsheetId: string): string {
  return `ws_sheet_meta:${spreadsheetId}`;
}

export function GoogleWorkspaceHub({
  config,
  profile,
  calc,
  googleUser,
  hasDriveToken,
  activeTab,
  onActiveTabChange,
  onAuthChange,
  onImportFromSheet,
}: GoogleWorkspaceHubProps) {
  // Authentication state
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Google Sheets state
  const [sheetsMode, setSheetsMode] = useState<'export' | 'import'>('export');
  const [spreadsheets, setSpreadsheets] = useState<DriveSpreadsheetFile[]>([]);
  const [isLoadingSpreadsheets, setIsLoadingSpreadsheets] = useState(false);
  const [sheetSearch, setSheetSearch] = useState('');
  const [selectedSpreadsheetId, setSelectedSpreadsheetId] = useState('');
  const [selectedMeta, setSelectedMeta] = useState<SpreadsheetMetadata | null>(null);
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [selectedTabTitle, setSelectedTabTitle] = useState('');
  const [tabValues, setTabValues] = useState<string[][]>([]);
  const [isLoadingValues, setIsLoadingValues] = useState(false);
  const [newSheetTitle, setNewSheetTitle] = useState(
    () => `Inventario NVMe — ${profile.modelName || config.modelQuery}`
  );
  const [sheetsError, setSheetsError] = useState<string | null>(null);
  const [sheetsSuccess, setSheetsSuccess] = useState<SpreadsheetWriteResult | null>(null);
  const [importedRowNotice, setImportedRowNotice] = useState<string | null>(null);

  // Google Docs summary export state
  const [newDocTitle, setNewDocTitle] = useState(
    () => `Resumen NVMe y Geometría — ${profile.modelName || config.modelQuery}`
  );
  const [docsError, setDocsError] = useState<string | null>(null);
  const [docsSuccess, setDocsSuccess] = useState<DriveUploadResult | null>(null);

  // Google Tasks state
  const [tasksMode, setTasksMode] = useState<'checklist' | 'manager'>('checklist');
  const [taskLists, setTaskLists] = useState<GoogleTaskList[]>([]);
  const [isLoadingTaskLists, setIsLoadingTaskLists] = useState(false);
  const [selectedTaskListId, setSelectedTaskListId] = useState('');
  const [tasks, setTasks] = useState<GoogleTaskItem[]>([]);
  const [isLoadingTasks, setIsLoadingTasks] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [tasksSuccess, setTasksSuccess] = useState<string | null>(null);

  // Checklist draft & new task/list forms
  const [checklistDraft, setChecklistDraft] = useState<NvmeChecklistDraftItem[]>(() =>
    buildNvmeDeploymentChecklist(config, profile, calc)
  );
  const [checklistNewListTitle, setChecklistNewListTitle] = useState(
    () => `Despliegue NVMe — ${profile.modelName || config.modelQuery}`
  );
  const [newListTitleInput, setNewListTitleInput] = useState('');
  const [showNewListForm, setShowNewListForm] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskNotes, setNewTaskNotes] = useState('');
  const [newTaskDueDate, setNewTaskDueDate] = useState('');

  // Mandatory confirmation dialog for every external Workspace write/delete
  const [pendingAction, setPendingAction] = useState<PendingWorkspaceAction | null>(null);
  const [isExecutingAction, setIsExecutingAction] = useState(false);
  const [actionProgressText, setActionProgressText] = useState<string | null>(null);

  const activeModelName = profile.modelName || config.modelQuery || 'SSD NVMe';
  const activeStackBadgeText = useMemo(() => {
    const parts: string[] = [];
    if (config.stack.raidMdadm) parts.push(`RAID${config.raidLevel}`);
    if (config.stack.luks2) parts.push('LUKS2');
    if (config.stack.lvm) parts.push('LVM');
    parts.push(config.filesystem.toUpperCase());
    return `${parts.join(' · ')} · A=${calc.layers.masterAlignmentMiB} MiB`;
  }, [config.stack, config.raidLevel, config.filesystem, calc.layers.masterAlignmentMiB]);

  useEffect(() => {
    setNewDocTitle(`Resumen NVMe y Geometría — ${activeModelName}`);
    setNewSheetTitle(`Inventario NVMe — ${activeModelName}`);
    setChecklistNewListTitle(`Despliegue NVMe — ${activeModelName}`);
  }, [activeModelName]);

  useEffect(() => {
    setChecklistDraft((prev) => {
      const prevMap = new Map(prev.map((item) => [item.id, item.selected]));
      return buildNvmeDeploymentChecklist(config, profile, calc).map((item) => ({
        ...item,
        selected: prevMap.has(item.id) ? Boolean(prevMap.get(item.id)) : item.selected,
      }));
    });
  }, [config, profile, calc]);

  const parsedInventory: ParsedSheetInventoryResult = useMemo(
    () => parseInventoryRowsFromSheet(tabValues),
    [tabValues]
  );

  const handleWorkspaceError = useCallback(
    (err: unknown, setter: (msg: string) => void) => {
      if (err instanceof WorkspaceAuthExpiredError) {
        onAuthChange(googleUser, false);
        setter(err.message);
        return;
      }
      const msg = err instanceof Error ? err.message : 'Error de comunicación con Google Workspace.';
      setter(msg);
    },
    [googleUser, onAuthChange]
  );

  const fetchSpreadsheets = useCallback(
    async (preferId?: string) => {
      const token = getCachedWorkspaceToken();
      if (!token) return;
      setIsLoadingSpreadsheets(true);
      setSheetsError(null);
      try {
        const files = await listUserSpreadsheets(token);
        setSpreadsheets(files);
        setSelectedSpreadsheetId((curr) => {
          if (preferId && files.some((f) => f.id === preferId)) return preferId;
          if (curr && files.some((f) => f.id === curr)) return curr;
          return files[0]?.id ?? '';
        });
      } catch (err) {
        handleWorkspaceError(err, setSheetsError);
      } finally {
        setIsLoadingSpreadsheets(false);
      }
    },
    [handleWorkspaceError]
  );

  const fetchSpreadsheetMetaAndValues = useCallback(
    async (spreadsheetId: string, preferredTab?: string, forceBypassCache = false) => {
      const token = getCachedWorkspaceToken();
      if (!token || !spreadsheetId) {
        setSelectedMeta(null);
        setSelectedTabTitle('');
        setTabValues([]);
        return;
      }
      setIsLoadingMeta(true);
      setSheetsError(null);
      try {
        const cacheKey = sheetMetaCacheKey(spreadsheetId);
        let meta: SpreadsheetMetadata | null = forceBypassCache
          ? null
          : appCache.getSyncL1<SpreadsheetMetadata>(cacheKey);

        if (!meta) {
          meta = await getSpreadsheetMetadata(token, spreadsheetId);
          void appCache.set(cacheKey, meta, SHEET_META_TTL_MS, false);
        }

        setSelectedMeta(meta);
        const tabToRead =
          preferredTab && meta.sheets.some((s) => s.title === preferredTab)
            ? preferredTab
            : meta.sheets[0]?.title ?? '';
        setSelectedTabTitle(tabToRead);

        if (tabToRead) {
          setIsLoadingValues(true);
          try {
            const values = await readSheetValues(token, spreadsheetId, tabToRead);
            setTabValues(values);
          } finally {
            setIsLoadingValues(false);
          }
        } else {
          setTabValues([]);
        }
      } catch (err) {
        handleWorkspaceError(err, setSheetsError);
      } finally {
        setIsLoadingMeta(false);
      }
    },
    [handleWorkspaceError]
  );

  const fetchTabValuesOnly = useCallback(
    async (spreadsheetId: string, sheetTitle: string) => {
      const token = getCachedWorkspaceToken();
      if (!token || !spreadsheetId || !sheetTitle) {
        setTabValues([]);
        return;
      }
      setIsLoadingValues(true);
      setSheetsError(null);
      try {
        const values = await readSheetValues(token, spreadsheetId, sheetTitle);
        setTabValues(values);
      } catch (err) {
        handleWorkspaceError(err, setSheetsError);
      } finally {
        setIsLoadingValues(false);
      }
    },
    [handleWorkspaceError]
  );

  const fetchTaskListsData = useCallback(
    async (preferListId?: string) => {
      const token = getCachedWorkspaceToken();
      if (!token) return;
      setIsLoadingTaskLists(true);
      setTasksError(null);
      try {
        const lists = await listTaskLists(token);
        setTaskLists(lists);
        setSelectedTaskListId((curr) => {
          if (preferListId && lists.some((l) => l.id === preferListId)) return preferListId;
          if (curr && lists.some((l) => l.id === curr)) return curr;
          return lists[0]?.id ?? '';
        });
      } catch (err) {
        handleWorkspaceError(err, setTasksError);
      } finally {
        setIsLoadingTaskLists(false);
      }
    },
    [handleWorkspaceError]
  );

  const fetchTasksForList = useCallback(
    async (taskListId: string) => {
      const token = getCachedWorkspaceToken();
      if (!token || !taskListId) {
        setTasks([]);
        return;
      }
      setIsLoadingTasks(true);
      setTasksError(null);
      try {
        const items = await listTasks(token, taskListId);
        setTasks(items);
      } catch (err) {
        handleWorkspaceError(err, setTasksError);
      } finally {
        setIsLoadingTasks(false);
      }
    },
    [handleWorkspaceError]
  );

  useEffect(() => {
    if (!hasDriveToken) {
      setSpreadsheets([]);
      setSelectedSpreadsheetId('');
      setSelectedMeta(null);
      setSelectedTabTitle('');
      setTabValues([]);
      setTaskLists([]);
      setSelectedTaskListId('');
      setTasks([]);
      return;
    }
    void fetchSpreadsheets();
    void fetchTaskListsData();
  }, [hasDriveToken, fetchSpreadsheets, fetchTaskListsData]);

  useEffect(() => {
    if (!hasDriveToken || !selectedSpreadsheetId) return;
    void fetchSpreadsheetMetaAndValues(selectedSpreadsheetId);
  }, [hasDriveToken, selectedSpreadsheetId, fetchSpreadsheetMetaAndValues]);

  useEffect(() => {
    if (!hasDriveToken || !selectedTaskListId) return;
    void fetchTasksForList(selectedTaskListId);
  }, [hasDriveToken, selectedTaskListId, fetchTasksForList]);

  const handleWorkspaceSignIn = async () => {
    setIsSigningIn(true);
    setAuthError(null);
    setSheetsError(null);
    setTasksError(null);
    try {
      const res = await signInWithGoogleDrive();
      onAuthChange(res.user, true);
    } catch (err: any) {
      setAuthError(
        err?.code === 'auth/popup-closed-by-user'
          ? 'Se cerró la ventana de inicio de sesión antes de conceder acceso.'
          : err?.message || 'No se pudo conectar con Google Workspace.'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleWorkspaceSignOut = async () => {
    await signOutGoogleDrive();
    onAuthChange(null, false);
    setSheetsSuccess(null);
    setTasksSuccess(null);
  };

  const executePendingAction = async () => {
    if (!pendingAction) return;
    setIsExecutingAction(true);
    setActionProgressText(null);
    setDocsError(null);
    setSheetsError(null);
    setTasksError(null);

    try {
      let token = getCachedWorkspaceToken();
      if (!token) {
        const res = await signInWithGoogleDrive();
        token = res.accessToken;
        onAuthChange(res.user, true);
      }

      switch (pendingAction.type) {
        case 'create-doc': {
          setActionProgressText('Calculando benchmarks fio/iozone para el documento...');
          const workerBenchmarks = await computeWorkerClient.simulateAllBenchmarksAsync(
            config,
            profile,
            calc,
            true
          );
          setActionProgressText('Generando documento completo en Google Docs...');
          const html = generateCheatSheetHtml(config, profile, calc, workerBenchmarks);
          const createdDoc = await createGoogleDocCheatSheet(
            token,
            pendingAction.title,
            html
          );
          setDocsSuccess(createdDoc);
          setPendingAction(null);
          break;
        }
        case 'create-sheet': {
          setActionProgressText('Calculando benchmarks fio/iozone en segundo plano...');
          const workerBenchmarks = await computeWorkerClient.simulateAllBenchmarksAsync(
            config,
            profile,
            calc,
            true
          );
          setActionProgressText('Creando libro multi-pestaña en Google Sheets...');
          const created = await createNvmeSpreadsheet(
            token,
            pendingAction.title,
            config,
            profile,
            calc,
            workerBenchmarks
          );
          setSheetsSuccess(created);
          appCache.delete(sheetMetaCacheKey(created.spreadsheetId));
          setPendingAction(null);
          await fetchSpreadsheets(created.spreadsheetId);
          await fetchSpreadsheetMetaAndValues(created.spreadsheetId, 'Resumen SSD', true);
          break;
        }
        case 'append-sheet': {
          setActionProgressText(`Añadiendo fila a "${pendingAction.sheetTitle}"...`);
          const appended = await appendNvmeSummaryToSheet(
            token,
            pendingAction.spreadsheetId,
            pendingAction.spreadsheetTitle,
            pendingAction.spreadsheetUrl,
            pendingAction.sheetTitle,
            config,
            profile,
            calc
          );
          setSheetsSuccess(appended);
          appCache.delete(sheetMetaCacheKey(pendingAction.spreadsheetId));
          setPendingAction(null);
          await fetchTabValuesOnly(pendingAction.spreadsheetId, pendingAction.sheetTitle);
          break;
        }
        case 'publish-checklist': {
          let targetListId = pendingAction.targetListId;
          let targetListTitle = pendingAction.targetListTitle;

          if (pendingAction.createNewList) {
            setActionProgressText('Creando lista en Google Tasks...');
            const createdList = await createTaskList(token, targetListTitle);
            targetListId = createdList.id;
            targetListTitle = createdList.title;
          }

          for (let i = 0; i < pendingAction.items.length; i++) {
            const item = pendingAction.items[i];
            setActionProgressText(
              `Creando tarea ${i + 1} de ${pendingAction.items.length} en Google Tasks...`
            );
            await createTask(token, targetListId, {
              title: item.title,
              notes: item.notes,
              dueDate: pendingAction.dueDate || undefined,
            });
          }

          setTasksSuccess(
            `Checklist publicado: ${pendingAction.items.length} tareas añadidas a "${targetListTitle}".`
          );
          setPendingAction(null);
          await fetchTaskListsData(targetListId);
          await fetchTasksForList(targetListId);
          setTasksMode('manager');
          break;
        }
        case 'create-tasklist': {
          setActionProgressText('Creando nueva lista en Google Tasks...');
          const created = await createTaskList(token, pendingAction.title);
          setNewListTitleInput('');
          setShowNewListForm(false);
          setTasksSuccess(`Lista "${created.title}" creada en Google Tasks.`);
          setPendingAction(null);
          await fetchTaskListsData(created.id);
          break;
        }
        case 'create-task': {
          setActionProgressText('Creando tarea en Google Tasks...');
          await createTask(token, pendingAction.taskListId, {
            title: pendingAction.title,
            notes: pendingAction.notes || undefined,
            dueDate: pendingAction.dueDate || undefined,
          });
          setNewTaskTitle('');
          setNewTaskNotes('');
          setNewTaskDueDate('');
          setTasksSuccess(`Tarea "${pendingAction.title}" creada correctamente.`);
          setPendingAction(null);
          await fetchTasksForList(pendingAction.taskListId);
          break;
        }
        case 'toggle-task': {
          setActionProgressText(
            pendingAction.nextCompleted
              ? 'Marcando tarea como completada...'
              : 'Reabriendo tarea...'
          );
          await updateTaskStatus(
            token,
            pendingAction.taskListId,
            pendingAction.task.id,
            pendingAction.nextCompleted
          );
          setPendingAction(null);
          await fetchTasksForList(pendingAction.taskListId);
          break;
        }
        case 'delete-task': {
          setActionProgressText('Eliminando tarea de Google Tasks...');
          await deleteTask(token, pendingAction.taskListId, pendingAction.task.id);
          setTasksSuccess(`Tarea "${pendingAction.task.title}" eliminada.`);
          setPendingAction(null);
          await fetchTasksForList(pendingAction.taskListId);
          break;
        }
      }
    } catch (err) {
      if (pendingAction.type === 'create-doc') {
        handleWorkspaceError(err, setDocsError);
      } else {
        const isSheets =
          pendingAction.type === 'create-sheet' || pendingAction.type === 'append-sheet';
        handleWorkspaceError(err, isSheets ? setSheetsError : setTasksError);
      }
      setPendingAction(null);
    } finally {
      setIsExecutingAction(false);
      setActionProgressText(null);
    }
  };

  return (
    <section
      id="workspace-hub"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header & Workspace Primary Tabs */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Integración Google Workspace · Inventario SSD y despliegue Linux
            </p>
            <h2 className="text-xl font-bold text-[#0B1215] dark:text-[#F8F7F4] mt-0.5">
              Google Docs, Sheets y Tasks
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800">
            <button
              type="button"
              onClick={() => onActiveTabChange('docs')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'docs'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Google Docs</span>
            </button>
            <button
              type="button"
              onClick={() => onActiveTabChange('sheets')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'sheets'
                  ? 'bg-white dark:bg-[#0B1215] text-[#064E3B] dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Google Sheets</span>
            </button>
            <button
              type="button"
              onClick={() => onActiveTabChange('tasks')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'tasks'
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Google Tasks</span>
            </button>
          </div>
        </div>

        {/* Account connection status */}
        <div className="p-3.5 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600 dark:text-slate-400 space-y-0.5">
            {hasDriveToken && googleUser ? (
              <>
                <div>
                  Conectado a Google Workspace como{' '}
                  <span className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                    {googleUser.email}
                  </span>{' '}
                  · Permisos reducidos activos.
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  Drive/Docs/Sheets: <span className="text-[#064E3B] dark:text-emerald-400">drive.file</span> (solo archivos creados/abiertos por esta app) · Tasks: modificación limitada a listas propias.
                </div>
              </>
            ) : googleUser ? (
              <span>
                Sesión de Firebase activa ({googleUser.email}), pero el token con permisos reducidos
                de Drive/Sheets/Tasks requiere autorización. Pulsa «Sign in with Google» para habilitarlo.
              </span>
            ) : (
              <span>
                Conecta tu cuenta de Google con permisos mínimos (<code className="font-mono">drive.file</code> y <code className="font-mono">tasks</code>) para gestionar únicamente los archivos creados por esta app y checklists de despliegue.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!hasDriveToken ? (
              <GoogleSignInButton
                isLoading={isSigningIn}
                onClick={() => void handleWorkspaceSignIn()}
              />
            ) : (
              <button
                type="button"
                onClick={() => void handleWorkspaceSignOut()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-400 hover:text-[#9A0002] dark:hover:text-rose-400 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Desconectar</span>
              </button>
            )}
          </div>
        </div>

        {authError && (
          <div
            role="alert"
            className="p-3 rounded-md border border-[#9A0002]/30 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-[#9A0002] dark:text-rose-200"
          >
            {authError}
          </div>
        )}
      </div>

      {/* Disconnected Empty State */}
      {!hasDriveToken ? (
        <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="space-y-1.5">
            <div className="text-sm font-semibold text-[#0B1215] dark:text-[#F8F7F4] flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#0057FF] dark:text-blue-400" />
              <span>Google Docs · Resumen Completo</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Exporta un informe técnico editable con ficha NAND, auditoría de fronteras, tabla GPT,
              7 benchmarks fio/iozone, reglas udev/sysctl y script Bash completo.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="text-sm font-semibold text-[#0B1215] dark:text-[#F8F7F4] flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-[#064E3B] dark:text-emerald-400" />
              <span>Google Sheets · Inventario SSD</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Exporta geometría NAND, particiones y simulaciones a un libro multi-pestaña nuevo,
              añade filas a una hoja existente o importa un inventario SSD al optimizador.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="text-sm font-semibold text-[#0B1215] dark:text-[#F8F7F4] flex items-center gap-2">
              <ListChecks className="w-4 h-4 text-[#0057FF] dark:text-blue-400" />
              <span>Google Tasks · Checklists Linux</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Sincroniza los pasos de aprovisionamiento y particionamiento exactos (4Kn, sgdisk,
              RAID/LUKS2/LVM, udev/sysctl y verificación) y gestiona tus tareas en vivo.
            </p>
          </div>
        </div>
      ) : activeTab === 'docs' ? (
        <div className="p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
                Exportar resumen completo de alineación NVMe y geometría a Google Docs
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
                Crea un documento nativo y editable en tu Google Drive con toda la especificación del
                modelo activo ({activeModelName}), listo para documentación de infraestructura o
                auditoría de servidores.
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {activeStackBadgeText}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              `1. Ficha NAND & Kernel (${profile.pageSizeKiB.value} KiB pág. · ${profile.eraseBlockMiB.value} MiB EB · A=${calc.layers.masterAlignmentMiB} MiB)`,
              `2. Auditoría de fronteras NAND (4K, Página, Erase Block y Master A)`,
              `3. Tabla de particiones GPT (${calc.partitions.length} particiones + Over-Provisioning ${calc.opActualPercent.toFixed(2)}%)`,
              `4. Capas de almacenamiento y flags mkfs (${config.filesystem.toUpperCase()})`,
              `5. Matriz de ${BENCHMARK_PRESETS.length} benchmarks fio/iozone (alineado vs desalineado)`,
              `6. Reglas udev, parámetros sysctl NVMe y /etc/fstab (sin discard continuo)`,
              `7. Script Bash reproducible con --dry-run y verificación post-despliegue`,
              `8. Referencias técnicas y fuentes de especificaciones NAND`,
            ].map((section) => (
              <div
                key={section}
                className="px-3 py-2 rounded-md border border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] text-xs font-mono text-slate-700 dark:text-slate-300"
              >
                {section}
              </div>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-3 pt-1">
            <div className="flex-1">
              <label
                htmlFor="ws-gdoc-title"
                className="block text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] mb-1"
              >
                Título del Google Doc
              </label>
              <input
                id="ws-gdoc-title"
                type="text"
                value={newDocTitle}
                onChange={(e) => setNewDocTitle(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
              />
            </div>

            <button
              type="button"
              disabled={!newDocTitle.trim()}
              onClick={() =>
                setPendingAction({
                  type: 'create-doc',
                  title: newDocTitle.trim(),
                  partitionCount: calc.partitions.length,
                  benchmarkCount: BENCHMARK_PRESETS.length,
                })
              }
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Exportar a Google Docs</span>
            </button>
          </div>

          {docsSuccess && (
            <div className="p-3 rounded-md border border-[#064E3B]/30 dark:border-emerald-900 bg-emerald-50/80 dark:bg-emerald-950/30 flex flex-wrap items-center justify-between gap-2 text-xs text-[#064E3B] dark:text-emerald-200">
              <span>
                Google Doc creado correctamente:{' '}
                <strong className="font-mono">{docsSuccess.name}</strong>
              </span>
              {sanitizeHttpUrl(docsSuccess.webViewLink) && (
                <a
                  href={sanitizeHttpUrl(docsSuccess.webViewLink) ?? '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline hover:no-underline whitespace-nowrap"
                >
                  <span>Abrir en Google Docs</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          {docsError && (
            <div
              role="alert"
              className="p-3 rounded-md border border-[#9A0002]/30 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-[#9A0002] dark:text-rose-200"
            >
              {docsError}
            </div>
          )}
        </div>
      ) : activeTab === 'sheets' ? (
        <SheetsWorkspacePanel
          activeModelName={activeModelName}
          partitionCount={calc.partitions.length}
          benchmarkCount={BENCHMARK_PRESETS.length}
          sheetsMode={sheetsMode}
          onSheetsModeChange={setSheetsMode}
          spreadsheets={spreadsheets}
          isLoadingSpreadsheets={isLoadingSpreadsheets}
          sheetSearch={sheetSearch}
          onSheetSearchChange={setSheetSearch}
          selectedSpreadsheetId={selectedSpreadsheetId}
          onSelectSpreadsheet={setSelectedSpreadsheetId}
          selectedMeta={selectedMeta}
          isLoadingMeta={isLoadingMeta}
          selectedTabTitle={selectedTabTitle}
          onSelectTab={(tab) => {
            setSelectedTabTitle(tab);
            void fetchTabValuesOnly(selectedSpreadsheetId, tab);
          }}
          tabValues={tabValues}
          isLoadingValues={isLoadingValues}
          parsedInventory={parsedInventory}
          newSheetTitle={newSheetTitle}
          onNewSheetTitleChange={setNewSheetTitle}
          sheetsError={sheetsError}
          sheetsSuccess={sheetsSuccess}
          importedRowNotice={importedRowNotice}
          onDismissImportNotice={() => setImportedRowNotice(null)}
          onRefreshSpreadsheets={() => {
            if (selectedSpreadsheetId) {
              appCache.delete(sheetMetaCacheKey(selectedSpreadsheetId));
            }
            void fetchSpreadsheets(selectedSpreadsheetId);
            if (selectedSpreadsheetId) {
              void fetchSpreadsheetMetaAndValues(selectedSpreadsheetId, selectedTabTitle, true);
            }
          }}
          onRequestAction={setPendingAction}
          onImportRow={(row) => {
            onImportFromSheet(row);
            setImportedRowNotice(
              `Cargado desde Google Sheets: ${row.modelQuery}${row.devicePath ? ` (${row.devicePath})` : ''}.`
            );
          }}
        />
      ) : (
        <TasksWorkspacePanel
          activeModelName={activeModelName}
          activeStackBadgeText={activeStackBadgeText}
          tasksMode={tasksMode}
          onTasksModeChange={setTasksMode}
          taskLists={taskLists}
          isLoadingTaskLists={isLoadingTaskLists}
          selectedTaskListId={selectedTaskListId}
          onSelectTaskList={setSelectedTaskListId}
          tasks={tasks}
          isLoadingTasks={isLoadingTasks}
          tasksError={tasksError}
          tasksSuccess={tasksSuccess}
          onDismissSuccess={() => setTasksSuccess(null)}
          onRefreshTasks={() => {
            void fetchTaskListsData(selectedTaskListId);
            if (selectedTaskListId) void fetchTasksForList(selectedTaskListId);
          }}
          checklistDraft={checklistDraft}
          checklistNewListTitle={checklistNewListTitle}
          onChecklistNewListTitleChange={setChecklistNewListTitle}
          onToggleChecklistItem={(id) =>
            setChecklistDraft((prev) =>
              prev.map((x) => (x.id === id ? { ...x, selected: !x.selected } : x))
            )
          }
          onToggleAllChecklist={(selectAll) =>
            setChecklistDraft((prev) => prev.map((x) => ({ ...x, selected: selectAll })))
          }
          onRequestAction={setPendingAction}
          newListTitleInput={newListTitleInput}
          onNewListTitleInputChange={setNewListTitleInput}
          showNewListForm={showNewListForm}
          onShowNewListFormChange={setShowNewListForm}
          newTaskTitle={newTaskTitle}
          onNewTaskTitleChange={setNewTaskTitle}
          newTaskNotes={newTaskNotes}
          onNewTaskNotesChange={setNewTaskNotes}
          newTaskDueDate={newTaskDueDate}
          onNewTaskDueDateChange={setNewTaskDueDate}
        />
      )}

      <WorkspaceConfirmModal
        pendingAction={pendingAction}
        activeModelName={activeModelName}
        userEmail={googleUser?.email}
        isExecuting={isExecutingAction}
        progressText={actionProgressText}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => void executePendingAction()}
      />
    </section>
  );
}
