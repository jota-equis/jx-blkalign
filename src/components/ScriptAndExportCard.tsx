import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileDown,
  FileText,
  HardDriveUpload,
  Loader2,
  LogOut,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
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
import { copyToClipboard } from '../lib/browserUtils';
import { sanitizeHttpUrl } from '../lib/sanitize';

interface ScriptAndExportCardProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  googleUser: User | null;
  hasDriveToken: boolean;
  onAuthChange: (user: User | null, hasToken: boolean) => void;
}

type ExportTarget = 'drive-pdf' | 'google-doc';

export function ScriptAndExportCard({
  config,
  profile,
  calc,
  googleUser,
  hasDriveToken,
  onAuthChange,
}: ScriptAndExportCardProps) {
  const [activeTab, setActiveTab] = useState<'bash' | 'fstab'>('bash');
  const [copied, setCopied] = useState(false);

  // Google Drive Auth & Export modal state
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<ExportTarget | null>(null);
  const [customFileName, setCustomFileName] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [driveResult, setDriveResult] = useState<DriveUploadResult | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);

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
    const text = activeTab === 'bash' ? calc.bashScript : calc.fstabLines.join('\n');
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
  };

  const openUploadConfirm = (target: ExportTarget) => {
    setDriveError(null);
    const base = getSuggestedBaseFilename(profile, config);
    setCustomFileName(target === 'drive-pdf' ? `${base}.pdf` : `NVMe Cheat Sheet — ${profile.modelName}`);
    setConfirmTarget(target);
  };

  const executeDriveUpload = async () => {
    if (!confirmTarget) return;
    setIsUploading(true);
    setDriveError(null);
    setDriveResult(null);

    try {
      let token = getCachedDriveToken();
      if (!token) {
        const res = await signInWithGoogleDrive();
        token = res.accessToken;
        onAuthChange(res.user, true);
      }

      if (confirmTarget === 'drive-pdf') {
        const pdfBlob = generateCheatSheetPdfBlob(config, profile, calc);
        const uploaded = await uploadPdfToGoogleDrive(token, customFileName.trim(), pdfBlob);
        setDriveResult(uploaded);
      } else {
        const html = generateCheatSheetHtml(config, profile, calc);
        const created = await createGoogleDocCheatSheet(token, customFileName.trim(), html);
        setDriveResult(created);
      }
      setConfirmTarget(null);
    } catch (err: any) {
      setDriveError(err?.message || 'Error al guardar el documento en Google Drive.');
      if (String(err?.message).includes('expirado')) {
        onAuthChange(googleUser, false);
      }
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <section
      id="bash-script"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* Header & Local Export Actions */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Bloque 3 · Script Bash reproducible, fstab y exportación Cheat Sheet
            </p>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
              Aprovisionamiento Linux y Documentación
            </h2>
          </div>

          {/* Primary Local Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copiado' : 'Copiar código'}</span>
            </button>

            <button
              type="button"
              onClick={() => downloadBashScript(calc.bashScript, profile, config)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar .sh</span>
            </button>

            <button
              type="button"
              onClick={() => downloadCheatSheetPdf(config, profile, calc)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>PDF Local</span>
            </button>
          </div>
        </div>

        {/* Google Drive / Google Docs Cheat Sheet Toolbar */}
        <div className="p-3.5 rounded-md bg-slate-50 dark:bg-[#0B101C] border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Guardar PDF resumen / Cheat Sheet en Google Drive o Google Docs
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {hasDriveToken && googleUser ? (
                <span>
                  Conectado como <span className="font-mono text-slate-700 dark:text-slate-300">{googleUser.email}</span>
                </span>
              ) : (
                <span>
                  Inicia sesión con Google para exportar esta ficha directamente a tu Drive (solo archivos creados por la app).
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!hasDriveToken ? (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={handleGoogleSignIn}
                className="gsi-material-button"
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span>{isSigningIn ? 'Conectando...' : 'Sign in with Google'}</span>
                </div>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openUploadConfirm('drive-pdf')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <HardDriveUpload className="w-3.5 h-3.5" />
                  <span>Guardar PDF en Drive</span>
                </button>
                <button
                  type="button"
                  onClick={() => openUploadConfirm('google-doc')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-blue-600/40 dark:border-blue-500/40 bg-white dark:bg-[#111827] hover:bg-blue-50 dark:hover:bg-blue-950/40 text-blue-700 dark:text-blue-400 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Guardar como Google Doc</span>
                </button>
                <button
                  type="button"
                  onClick={handleGoogleSignOut}
                  title="Desconectar Google Drive"
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Salir</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Drive success or error notice */}
        {driveResult && (
          <div className="p-3 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/80 dark:bg-emerald-950/30 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900 dark:text-emerald-200">
            <span>
              Guardado correctamente en Google Drive: <strong className="font-mono">{driveResult.name}</strong>
            </span>
            {sanitizeHttpUrl(driveResult.webViewLink) && (
              <a
                href={sanitizeHttpUrl(driveResult.webViewLink) ?? '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold underline hover:no-underline whitespace-nowrap"
              >
                <span>Abrir en Google Drive</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {driveError && (
          <div
            role="alert"
            className="p-3 rounded-md border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200"
          >
            {driveError}
          </div>
        )}
      </div>

      {/* Tabs: Full Bash Script vs /etc/fstab + fstrim */}
      <div className="px-5 py-2.5 bg-slate-50 dark:bg-[#0B101C] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800/80">
          <button
            type="button"
            onClick={() => setActiveTab('bash')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'bash'
                ? 'bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Script Bash completo (.sh)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('fstab')}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'fstab'
                ? 'bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            /etc/fstab y fstrim.timer
          </button>
        </div>

        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 hidden sm:inline">
          Soporta --dry-run · Sin discard continuo
        </span>
      </div>

      {/* Code viewport */}
      <div className="bg-[#0B1120] text-slate-100 p-5 overflow-x-auto">
        {activeTab === 'bash' ? (
          <pre className="text-xs font-mono leading-relaxed whitespace-pre">
            <code>{calc.bashScript}</code>
          </pre>
        ) : (
          <div className="space-y-4">
            <pre className="text-xs font-mono leading-relaxed whitespace-pre">
              <code>{`# /etc/fstab — Opciones recomendadas para NVMe en servidor Linux\n# Nota: evita la opción de montaje "discard" síncrono para prevenir picos de latencia y WAF.\n\n${calc.fstabLines.join('\n')}\n\n# Habilitar TRIM periódico semanal vía systemd:\n# sudo systemctl enable --now fstrim.timer\n# sudo systemctl status fstrim.timer`}</code>
            </pre>
          </div>
        )}
      </div>

      {/* Mandatory Confirmation Modal before saving to Google Drive / Google Docs */}
      {confirmTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drive-confirm-title"
          onClick={() => !isUploading && setConfirmTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 id="drive-confirm-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {confirmTarget === 'drive-pdf'
                  ? 'Confirmar subida de PDF a Google Drive'
                  : 'Confirmar creación de Google Doc'}
              </h3>
              <button
                type="button"
                onClick={() => !isUploading && setConfirmTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-sm text-slate-600 dark:text-slate-300">
              <p>
                {confirmTarget === 'drive-pdf'
                  ? 'Se creará y subirá un nuevo archivo PDF resumen (cheat sheet) en tu cuenta de Google Drive.'
                  : 'Se creará un nuevo documento editable de Google Docs con la ficha NAND, tabla de sectores y script en tu Google Drive.'}
              </p>

              <div>
                <label
                  htmlFor="drive-filename"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Nombre del archivo en Google Drive
                </label>
                <input
                  id="drive-filename"
                  type="text"
                  value={customFileName}
                  onChange={(e) => setCustomFileName(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              {googleUser?.email && (
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Cuenta destino: <span className="font-mono">{googleUser.email}</span>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#0B101C] border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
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
                disabled={isUploading || !customFileName.trim()}
                onClick={executeDriveUpload}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                {isUploading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Guardando...</span>
                  </>
                ) : (
                  <span>Confirmar y guardar</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
