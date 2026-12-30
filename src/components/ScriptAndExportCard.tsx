import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileDown,
  FileSpreadsheet,
  FileText,
  HardDriveUpload,
  ListChecks,
  Loader2,
  LogOut,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
import {
  buildNvmeKernelTuningBundle,
  buildPostDeployVerificationScript,
} from '../lib/geometryEngine';
import {
  downloadBashScript,
  downloadCheatSheetPdf,
  generateCheatSheetHtml,
  generateCheatSheetPdfBlob,
  getSuggestedBaseFilename,
} from '../lib/cheatSheetExport';
import {
  createGoogleDocCheatSheet,
  getCachedDriveToken,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  uploadPdfToGoogleDrive,
  type DriveUploadResult,
} from '../lib/googleDriveAuth';
import {
  buildNvmeDeploymentChecklist,
  createTask,
  createTaskList,
  listTaskLists,
  type GoogleTaskList,
} from '../lib/googleTasksClient';
import { computeWorkerClient } from '../lib/computeWorkerClient';
import { copyToClipboard } from '../lib/browserUtils';
import { sanitizeHttpUrl } from '../lib/sanitize';
import { GoogleSignInButton } from './GoogleSignInButton';
import type { WorkspaceHubTab } from './workspace/types';

interface ScriptAndExportCardProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  googleUser: User | null;
  hasDriveToken: boolean;
  onAuthChange: (user: User | null, hasToken: boolean) => void;
  onOpenWorkspaceTab?: (tab: WorkspaceHubTab) => void;
}

type ExportTarget = 'drive-pdf' | 'google-doc' | 'tasks-sync';
type ScriptCodeTab = 'bash' | 'kernel' | 'fstab';

export function ScriptAndExportCard({
  config,
  profile,
  calc,
  googleUser,
  hasDriveToken,
  onAuthChange,
  onOpenWorkspaceTab,
}: ScriptAndExportCardProps) {
  const [activeTab, setActiveTab] = useState<ScriptCodeTab>('bash');
  const [copied, setCopied] = useState(false);

  // Google Workspace Auth & Export modal state
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<ExportTarget | null>(null);
  const [customFileName, setCustomFileName] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [driveResult, setDriveResult] = useState<DriveUploadResult | null>(null);
  const [tasksSyncSuccess, setTasksSyncSuccess] = useState<{
    listTitle: string;
    count: number;
  } | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);

  // Direct Google Tasks sync target selector
  const [taskLists, setTaskLists] = useState<GoogleTaskList[]>([]);
  const [isLoadingLists, setIsLoadingLists] = useState(false);
  const [tasksDestinationMode, setTasksDestinationMode] = useState<'new' | 'existing'>('new');
  const [selectedExistingListId, setSelectedExistingListId] = useState('');
  const [tasksDueDate, setTasksDueDate] = useState('');

  const copyTimerRef = useRef<number | null>(null);

  const kernelBundle = useMemo(
    () => buildNvmeKernelTuningBundle(config, profile),
    [config, profile]
  );

  const postDeployBlock = useMemo(
    () => buildPostDeployVerificationScript(config, profile, calc.layers),
    [config, profile, calc.layers]
  );

  const kernelAndVerifyCode = useMemo(() => {
    return [
      '# ==============================================================================',
      '# 1) /etc/sysctl.d/99-nvme-xtune.conf',
      '# ==============================================================================',
      kernelBundle.sysctlFileContent,
      '',
      '# ==============================================================================',
      '# 2) /etc/udev/rules.d/60-nvme-xtune.rules',
      '# ==============================================================================',
      kernelBundle.udevFileContent,
      '',
      '# Aplicar sin reiniciar:',
      '# sudo sysctl --system && sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=block',
      '',
      postDeployBlock,
    ].join('\n');
  }, [kernelBundle, postDeployBlock]);

  const fstabBlock = useMemo(() => {
    return `# /etc/fstab — Opciones recomendadas para NVMe en servidor Linux\n# Nota: evita la opción de montaje "discard" síncrono para prevenir picos de latencia y WAF.\n\n${calc.fstabLines.join('\n')}\n\n# Habilitar TRIM periódico semanal vía systemd:\n# sudo systemctl enable --now fstrim.timer\n# sudo systemctl status fstrim.timer`;
  }, [calc.fstabLines]);

  const deploymentSteps = useMemo(
    () => buildNvmeDeploymentChecklist(config, profile, calc),
    [config, profile, calc]
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!confirmTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isUploading) setConfirmTarget(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmTarget, isUploading]);

  const handleCopy = async () => {
    const text =
      activeTab === 'bash'
        ? calc.bashScript
        : activeTab === 'kernel'
          ? kernelAndVerifyCode
          : fstabBlock;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleGoogleSignIn = async () => {
    setIsSigningIn(true);
    setDriveError(null);
    try {
      const res = await signInWithGoogleDrive();
      onAuthChange(res.user, true);
    } catch (err: any) {
      setDriveError(
        err?.code === 'auth/popup-closed-by-user'
          ? 'Se cerró la ventana de inicio de sesión antes de completar la conexión.'
          : err?.message || 'No se pudo iniciar sesión con Google.'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleGoogleSignOut = async () => {
    await signOutGoogleDrive();
    onAuthChange(null, false);
    setDriveResult(null);
    setTasksSyncSuccess(null);
  };

  const openConfirmModal = async (target: ExportTarget) => {
    setDriveError(null);
    setProgressText(null);
    const base = getSuggestedBaseFilename(profile, config);

    if (target === 'drive-pdf') {
      setCustomFileName(`${base}.pdf`);
    } else if (target === 'google-doc') {
      setCustomFileName(`Resumen NVMe y Geometría — ${profile.modelName}`);
    } else {
      setCustomFileName(`Aprovisionamiento NVMe — ${profile.modelName}`);
      setTasksDestinationMode('new');
      setTasksDueDate('');
      const token = getCachedDriveToken();
      if (token) {
        setIsLoadingLists(true);
        try {
          const lists = await listTaskLists(token);
          setTaskLists(lists);
          if (lists.length > 0) {
            setSelectedExistingListId((prev) =>
              prev && lists.some((l) => l.id === prev) ? prev : lists[0].id
            );
          }
        } catch {
          setTaskLists([]);
        } finally {
          setIsLoadingLists(false);
        }
      } else {
        setTaskLists([]);
      }
    }

    setConfirmTarget(target);
  };

  const executeConfirmedAction = async () => {
    if (!confirmTarget) return;
    setIsUploading(true);
    setDriveError(null);
    setProgressText(null);

    try {
      let token = getCachedDriveToken();
      if (!token) {
        setProgressText('Solicitando autorización de Google Workspace...');
        const res = await signInWithGoogleDrive();
        token = res.accessToken;
        onAuthChange(res.user, true);
      }

      if (confirmTarget === 'drive-pdf') {
        setProgressText('Generando PDF y subiendo a Google Drive...');
        const pdfBlob = generateCheatSheetPdfBlob(config, profile, calc);
        const uploaded = await uploadPdfToGoogleDrive(token, customFileName.trim(), pdfBlob);
        setDriveResult(uploaded);
        setTasksSyncSuccess(null);
      } else if (confirmTarget === 'google-doc') {
        setProgressText('Calculando benchmarks fio/iozone para el documento...');
        const workerBenchmarks = await computeWorkerClient.simulateAllBenchmarksAsync(
          config,
          profile,
          calc,
          true
        );
        setProgressText('Creando documento completo en Google Docs...');
        const html = generateCheatSheetHtml(config, profile, calc, workerBenchmarks);
        const created = await createGoogleDocCheatSheet(token, customFileName.trim(), html);
        setDriveResult(created);
        setTasksSyncSuccess(null);
      } else if (confirmTarget === 'tasks-sync') {
        let targetListId = selectedExistingListId;
        let targetListTitle =
          taskLists.find((l) => l.id === selectedExistingListId)?.title || customFileName.trim();

        if (tasksDestinationMode === 'new' || !targetListId) {
          setProgressText('Creando lista en Google Tasks...');
          const createdList = await createTaskList(token, customFileName.trim());
          targetListId = createdList.id;
          targetListTitle = createdList.title;
        }

        for (let i = 0; i < deploymentSteps.length; i++) {
          const step = deploymentSteps[i];
          setProgressText(
            `Sincronizando paso ${i + 1} de ${deploymentSteps.length} en Google Tasks...`
          );
          await createTask(token, targetListId, {
            title: step.title,
            notes: step.notes,
            dueDate: tasksDueDate || undefined,
          });
        }

        setTasksSyncSuccess({
          listTitle: targetListTitle,
          count: deploymentSteps.length,
        });
        setDriveResult(null);
      }

      setConfirmTarget(null);
    } catch (err: any) {
      setDriveError(err?.message || 'Error al completar la operación en Google Workspace.');
      if (String(err?.message).includes('expirado')) {
        onAuthChange(googleUser, false);
      }
    } finally {
      setIsUploading(false);
      setProgressText(null);
    }
  };

  return (
    <section
      id="bash-script"
      className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header & Local Export Actions */}
      <div className="p-5 border-b border-[#E2DFD7] dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Script reproducible · Reglas udev, sysctl NVMe y verificación post-despliegue
            </p>
            <h2 className="text-xl font-bold text-[#0B1215] dark:text-[#F8F7F4] mt-0.5">
              Aprovisionamiento Linux y Documentación
            </h2>
          </div>

          {/* Primary Local Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] hover:bg-[#F8F7F4] dark:hover:bg-slate-800 text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-[#064E3B] dark:text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? 'Copiado' : 'Copiar vista'}</span>
            </button>

            <button
              type="button"
              onClick={() => downloadBashScript(calc.bashScript, profile, config)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#0B1215] dark:bg-[#F8F7F4] hover:bg-slate-800 dark:hover:bg-white text-white dark:text-[#0B1215] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar .sh</span>
            </button>

            <button
              type="button"
              onClick={() => downloadCheatSheetPdf(config, profile, calc)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] hover:bg-[#F8F7F4] dark:hover:bg-slate-800 text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>PDF Local</span>
            </button>
          </div>
        </div>

        {/* Google Workspace Direct Action Toolbar */}
        <div className="p-3.5 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-[#0B1215] dark:text-[#F8F7F4]">
              Google Workspace · Exportación directa a Docs, Tasks y Sheets
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {hasDriveToken && googleUser ? (
                <span>
                  Conectado como{' '}
                  <span className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">
                    {googleUser.email}
                  </span>
                </span>
              ) : (
                <span>
                  Exporta el resumen completo de alineación y geometría a Google Docs o sincroniza los{' '}
                  <strong className="font-mono tabular-nums">{deploymentSteps.length}</strong> pasos de
                  aprovisionamiento en Google Tasks.
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Direct Google Docs Export */}
            <button
              type="button"
              onClick={() => void openConfirmModal('google-doc')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Exportar resumen a Google Docs</span>
            </button>

            {/* Direct Google Tasks Provisioning Sync */}
            <button
              type="button"
              onClick={() => void openConfirmModal('tasks-sync')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[#0057FF]/50 dark:border-blue-500/50 bg-white dark:bg-[#0B1215] hover:bg-blue-50 dark:hover:bg-blue-950/30 text-[#0057FF] dark:text-blue-400 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Sincronizar pasos con Google Tasks</span>
            </button>

            {onOpenWorkspaceTab && (
              <button
                type="button"
                onClick={() => onOpenWorkspaceTab('sheets')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1215] hover:border-[#064E3B] hover:text-[#064E3B] dark:hover:text-emerald-400 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-[#064E3B] dark:text-emerald-400" />
                <span>Sheets</span>
              </button>
            )}

            {hasDriveToken ? (
              <>
                <button
                  type="button"
                  onClick={() => void openConfirmModal('drive-pdf')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1215] hover:bg-[#F8F7F4] dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <HardDriveUpload className="w-3.5 h-3.5" />
                  <span>PDF en Drive</span>
                </button>
                <button
                  type="button"
                  onClick={handleGoogleSignOut}
                  title="Desconectar Google Workspace"
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-400 hover:text-[#9A0002] dark:hover:text-rose-400 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Salir</span>
                </button>
              </>
            ) : (
              <GoogleSignInButton
                isLoading={isSigningIn}
                onClick={() => void handleGoogleSignIn()}
              />
            )}
          </div>
        </div>

        {/* Drive / Docs success notice */}
        {driveResult && (
          <div className="p-3 rounded-md border border-[#064E3B]/30 dark:border-emerald-900 bg-emerald-50/80 dark:bg-emerald-950/30 flex flex-wrap items-center justify-between gap-2 text-xs text-[#064E3B] dark:text-emerald-200">
            <span>
              Documento creado en Google Workspace:{' '}
              <strong className="font-mono">{driveResult.name}</strong>
            </span>
            {sanitizeHttpUrl(driveResult.webViewLink) && (
              <a
                href={sanitizeHttpUrl(driveResult.webViewLink) ?? '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold underline hover:no-underline whitespace-nowrap"
              >
                <span>Abrir documento</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {/* Tasks direct sync success notice */}
        {tasksSyncSuccess && (
          <div className="p-3 rounded-md border border-[#064E3B]/30 dark:border-emerald-900 bg-emerald-50/80 dark:bg-emerald-950/30 flex flex-wrap items-center justify-between gap-2 text-xs text-[#064E3B] dark:text-emerald-200">
            <span>
              Sincronizados{' '}
              <strong className="font-mono tabular-nums">{tasksSyncSuccess.count}</strong> pasos de
              aprovisionamiento y particionamiento en la lista de Google Tasks{' '}
              <strong className="font-mono">«{tasksSyncSuccess.listTitle}»</strong>.
            </span>
            {onOpenWorkspaceTab && (
              <button
                type="button"
                onClick={() => onOpenWorkspaceTab('tasks')}
                className="inline-flex items-center gap-1 font-semibold underline hover:no-underline whitespace-nowrap cursor-pointer"
              >
                <span>Ver en gestor de Tasks</span>
              </button>
            )}
          </div>
        )}

        {driveError && (
          <div
            role="alert"
            className="p-3 rounded-md border border-[#9A0002]/30 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-[#9A0002] dark:text-rose-200"
          >
            {driveError}
          </div>
        )}
      </div>

      {/* Tabs: Full Bash Script vs udev/sysctl/Verification vs /etc/fstab */}
      <div className="px-5 py-2.5 bg-[#F8F7F4] dark:bg-[#101720] border-b border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800/80">
          <button
            type="button"
            onClick={() => setActiveTab('bash')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'bash'
                ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Script Bash completo (.sh)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('kernel')}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'kernel'
                ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#0057FF] dark:text-blue-400" />
            <span>udev · sysctl · verificación</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('fstab')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'fstab'
                ? 'bg-white dark:bg-[#0B1215] text-[#0B1215] dark:text-[#F8F7F4] shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            /etc/fstab y fstrim.timer
          </button>
        </div>

        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 hidden sm:inline">
          Soporta --dry-run · udev + sysctl + verify_post_deploy()
        </span>
      </div>

      {/* Code viewport */}
      <div className="bg-[#020D19] text-[#F8F7F4] p-5 overflow-x-auto max-h-[540px] overflow-y-auto">
        {activeTab === 'bash' ? (
          <pre className="text-xs font-mono leading-relaxed whitespace-pre">
            <code>{calc.bashScript}</code>
          </pre>
        ) : activeTab === 'kernel' ? (
          <pre className="text-xs font-mono leading-relaxed whitespace-pre">
            <code>{kernelAndVerifyCode}</code>
          </pre>
        ) : (
          <pre className="text-xs font-mono leading-relaxed whitespace-pre">
            <code>{fstabBlock}</code>
          </pre>
        )}
      </div>

      {/* Mandatory Confirmation Modal before writing to Google Drive / Docs / Tasks */}
      {confirmTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#020D19]/70 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drive-confirm-title"
          onClick={() => !isUploading && setConfirmTarget(null)}
        >
          <div
            className="w-full max-w-lg rounded-lg bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#E2DFD7] dark:border-slate-800 flex items-center justify-between">
              <h3
                id="drive-confirm-title"
                className="text-base font-semibold text-[#0B1215] dark:text-[#F8F7F4]"
              >
                {confirmTarget === 'drive-pdf' && 'Confirmar subida de PDF a Google Drive'}
                {confirmTarget === 'google-doc' &&
                  'Confirmar exportación completa a Google Docs'}
                {confirmTarget === 'tasks-sync' &&
                  'Confirmar sincronización con Google Tasks'}
              </h3>
              <button
                type="button"
                disabled={isUploading}
                onClick={() => !isUploading && setConfirmTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {confirmTarget === 'drive-pdf' && (
                <>
                  <p>
                    Se creará y subirá un archivo PDF resumen (cheat sheet) en tu cuenta de Google
                    Drive.
                  </p>
                  <div>
                    <label
                      htmlFor="drive-filename"
                      className="block text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] mb-1"
                    >
                      Nombre del PDF en Google Drive
                    </label>
                    <input
                      id="drive-filename"
                      type="text"
                      value={customFileName}
                      onChange={(e) => setCustomFileName(e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                    />
                  </div>
                </>
              )}

              {confirmTarget === 'google-doc' && (
                <>
                  <p>
                    Se generará un documento editable nativo en{' '}
                    <strong className="text-[#0B1215] dark:text-[#F8F7F4]">Google Docs</strong> con
                    el resumen técnico completo de alineación NVMe y geometría:
                  </p>
                  <div className="p-3 rounded-md bg-[#F8F7F4] dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
                    <div>1. Ficha NAND, LBA, Unidad Maestra A ({calc.layers.masterAlignmentMiB} MiB) y kernel</div>
                    <div>2. Auditoría de fronteras NAND (4K · Página · Erase Block · Master A)</div>
                    <div>3. Tabla exacta de particiones GPT ({calc.partitions.length} part.) y Over-Provisioning</div>
                    <div>4. Capas RAID/LUKS2/LVM, flags mkfs y 7 benchmarks fio/iozone</div>
                    <div>5. Reglas udev, sysctl NVMe, /etc/fstab y script Bash con verificación</div>
                  </div>
                  <div>
                    <label
                      htmlFor="gdoc-filename"
                      className="block text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] mb-1"
                    >
                      Título del documento en Google Docs
                    </label>
                    <input
                      id="gdoc-filename"
                      type="text"
                      value={customFileName}
                      onChange={(e) => setCustomFileName(e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                    />
                  </div>
                </>
              )}

              {confirmTarget === 'tasks-sync' && (
                <>
                  <p>
                    Se crearán{' '}
                    <strong className="font-mono tabular-nums text-[#0B1215] dark:text-[#F8F7F4]">
                      {deploymentSteps.length}
                    </strong>{' '}
                    tareas paso a paso de aprovisionamiento, particionamiento exacto{' '}
                    <code className="font-mono">sgdisk</code>, reglas <code className="font-mono">udev/sysctl</code>{' '}
                    y verificación post-despliegue en tu cuenta de Google Tasks.
                  </p>

                  {/* Target List Choice */}
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setTasksDestinationMode('new')}
                        className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                          tasksDestinationMode === 'new'
                            ? 'border-[#0057FF] bg-blue-50 dark:bg-blue-950/30 text-[#0057FF] dark:text-blue-300'
                            : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Crear lista nueva
                      </button>
                      <button
                        type="button"
                        disabled={!hasDriveToken || taskLists.length === 0}
                        onClick={() => setTasksDestinationMode('existing')}
                        className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer disabled:opacity-45 ${
                          tasksDestinationMode === 'existing'
                            ? 'border-[#0057FF] bg-blue-50 dark:bg-blue-950/30 text-[#0057FF] dark:text-blue-300'
                            : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Lista existente {isLoadingLists ? '(...)' : `(${taskLists.length})`}
                      </button>
                    </div>

                    {tasksDestinationMode === 'new' ? (
                      <div>
                        <label
                          htmlFor="tasks-list-name"
                          className="block text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] mb-1"
                        >
                          Nombre de la nueva lista en Google Tasks
                        </label>
                        <input
                          id="tasks-list-name"
                          type="text"
                          value={customFileName}
                          onChange={(e) => setCustomFileName(e.target.value)}
                          className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-3 py-2 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                        />
                      </div>
                    ) : (
                      <div>
                        <label
                          htmlFor="tasks-existing-select"
                          className="block text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] mb-1"
                        >
                          Lista destino en Google Tasks
                        </label>
                        <select
                          id="tasks-existing-select"
                          value={selectedExistingListId}
                          onChange={(e) => setSelectedExistingListId(e.target.value)}
                          className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-3 py-2 text-xs text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                        >
                          {taskLists.map((list) => (
                            <option key={list.id} value={list.id}>
                              {list.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="tasks-due-date"
                        className="block text-xs font-medium text-[#0B1215] dark:text-[#F8F7F4] mb-1"
                      >
                        Fecha límite opcional (ventana de mantenimiento)
                      </label>
                      <input
                        id="tasks-due-date"
                        type="date"
                        value={tasksDueDate}
                        onChange={(e) => setTasksDueDate(e.target.value)}
                        className="w-full sm:w-48 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-3 py-1.5 text-xs font-mono text-[#0B1215] dark:text-[#F8F7F4] focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
                      />
                    </div>
                  </div>

                  {/* Step preview */}
                  <div className="max-h-36 overflow-y-auto rounded-md border border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] divide-y divide-[#E2DFD7] dark:divide-slate-800">
                    {deploymentSteps.map((step, idx) => (
                      <div key={step.id} className="px-3 py-1.5 text-[11px] flex items-center gap-2">
                        <span className="font-mono text-slate-400 tabular-nums w-4 shrink-0">
                          {idx + 1}.
                        </span>
                        <span className="text-[#0B1215] dark:text-[#F8F7F4] truncate">
                          {step.title}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {googleUser?.email ? (
                <div className="text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-[#E2DFD7] dark:border-slate-800">
                  Cuenta destino: <span className="font-mono">{googleUser.email}</span>
                </div>
              ) : (
                <div className="text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-[#E2DFD7] dark:border-slate-800">
                  Al confirmar se abrirá el selector de cuenta de Google Workspace para autorizar esta
                  operación.
                </div>
              )}

              {progressText && (
                <div className="flex items-center gap-2 text-[#0057FF] dark:text-blue-400 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{progressText}</span>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-[#F8F7F4] dark:bg-[#101720] border-t border-[#E2DFD7] dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isUploading}
                onClick={() => setConfirmTarget(null)}
                className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  isUploading ||
                  (confirmTarget !== 'tasks-sync' && !customFileName.trim()) ||
                  (confirmTarget === 'tasks-sync' &&
                    tasksDestinationMode === 'new' &&
                    !customFileName.trim())
                }
                onClick={() => void executeConfirmedAction()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                {isUploading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Procesando...</span>
                  </>
                ) : (
                  <span>
                    {confirmTarget === 'tasks-sync'
                      ? 'Confirmar y sincronizar'
                      : 'Confirmar y exportar'}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
