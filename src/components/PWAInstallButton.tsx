import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Monitor,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { copyToClipboard } from '../lib/browserUtils';

interface PWAInstallButtonProps {
  variant?: 'header' | 'toolbar';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'toolbar' }) => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isMacSafari,
    isFirefox,
    isInIframe,
    install,
  } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!showGuide) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowGuide(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showGuide]);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const outcome = await install();
      if (outcome === 'unavailable') {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  const handleCopyUrl = async () => {
    const ok = await copyToClipboard(window.location.href);
    setCopiedUrl(ok);
    if (ok) {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedUrl(false), 2000);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title="Instalar como aplicación PWA en navegador, móvil o escritorio"
        aria-label="Instalar aplicación como PWA o aplicación de escritorio"
        className={`inline-flex items-center justify-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
          variant === 'header' ? 'px-2.5 sm:px-3 py-2' : 'px-3 py-1.5'
        } ${
          isInstallable
            ? 'border-[#0057FF] bg-[#0057FF] text-white hover:bg-[#0046CC]'
            : 'border-[#E2DFD7] dark:border-slate-700 bg-white dark:bg-[#101720] text-[#0B1215] dark:text-[#F8F7F4] hover:border-[#0057FF] hover:text-[#0057FF] dark:hover:text-blue-400'
        }`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className={variant === 'header' ? 'hidden sm:inline' : ''}>
          {variant === 'header' ? 'Instalar' : 'Instalar app'}
        </span>
      </button>

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setShowGuide(false);
            }
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-[#E2DFD7] bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3.5 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="Icono de NVMe Opt"
                  className="h-10 w-10 rounded-lg border border-[#E2DFD7] dark:border-slate-700"
                />
                <div>
                  <h2
                    id="pwa-install-modal-title"
                    className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Instalar NVMe Opt
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Acceso directo en escritorio o móvil con caché sin conexión
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Cerrar ventana"
                className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              {isInIframe && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200">
                  <p className="font-medium">Vista previa embebida detectada</p>
                  <p className="mt-1 leading-relaxed text-amber-800 dark:text-amber-300/90">
                    Los navegadores bloquean el diálogo automático de instalación dentro de un marco embebido. Copia la dirección y ábrela en una pestaña independiente.
                  </p>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-900/50 dark:text-amber-100 dark:hover:bg-amber-900/80"
                  >
                    {copiedUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>URL copiada</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Copiar URL de la app</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {isIOS ? (
                <div className="rounded-lg border border-[#E2DFD7] bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/60">
                  <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                    <Smartphone className="h-4 w-4 text-[#0057FF] dark:text-blue-400" aria-hidden="true" />
                    <span>En iPhone o iPad (Safari)</span>
                  </div>
                  <ol className="mt-2 list-decimal space-y-1.5 pl-4 leading-relaxed">
                    <li>
                      Pulsa el botón <span className="inline-flex items-center gap-1 font-medium text-slate-900 dark:text-slate-100"><Share className="h-3 w-3" aria-hidden="true" /> Compartir</span> en la barra del navegador.
                    </li>
                    <li>
                      Desplázate y selecciona <strong>Añadir a pantalla de inicio</strong>.
                    </li>
                    <li>
                      Confirma pulsando <strong>Añadir</strong> en la esquina superior derecha.
                    </li>
                  </ol>
                </div>
              ) : isMacSafari ? (
                <div className="rounded-lg border border-[#E2DFD7] bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/60">
                  <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                    <Monitor className="h-4 w-4 text-[#0057FF] dark:text-blue-400" aria-hidden="true" />
                    <span>En macOS (Safari)</span>
                  </div>
                  <ol className="mt-2 list-decimal space-y-1.5 pl-4 leading-relaxed">
                    <li>
                      Abre el menú <strong>Archivo</strong> en la barra superior de Safari.
                    </li>
                    <li>
                      Elige <strong>Añadir al Dock…</strong> y confirma el nombre.
                    </li>
                  </ol>
                </div>
              ) : isFirefox ? (
                <div className="rounded-lg border border-[#E2DFD7] bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/60">
                  <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                    <Monitor className="h-4 w-4 text-[#0057FF] dark:text-blue-400" aria-hidden="true" />
                    <span>En Firefox</span>
                  </div>
                  <p className="mt-2 leading-relaxed">
                    Firefox de escritorio no incluye instalación directa de PWAs de forma nativa. Puedes usar Chrome, Edge o Brave para instalarla como ventana independiente, o guardar esta página en tus marcadores en escritorio. En Firefox para Android, abre el menú (⋮) y pulsa <strong>Instalar</strong>.
                  </p>
                </div>
              ) : (
                <div className="rounded-lg border border-[#E2DFD7] bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/60">
                  <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                    <Monitor className="h-4 w-4 text-[#0057FF] dark:text-blue-400" aria-hidden="true" />
                    <span>En escritorio (Chrome, Edge o Brave)</span>
                  </div>
                  <ol className="mt-2 list-decimal space-y-1.5 pl-4 leading-relaxed">
                    <li>
                      Pulsa el icono de instalación situado en el extremo derecho de la barra de direcciones.
                    </li>
                    <li>
                      O abre el menú del navegador (⋮ / ⋯) y elige <strong>Instalar aplicación</strong> / <strong>Guardar y compartir → Instalar NVMe Opt</strong>.
                    </li>
                    <li>
                      Confirma para abrir la utilidad en una ventana independiente de escritorio.
                    </li>
                  </ol>
                </div>
              )}

              {!isIOS && (
                <div className="rounded-lg border border-[#E2DFD7] bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/30">
                  <div className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                    <Smartphone className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                    <span>En móvil</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-500 dark:text-slate-400">
                    Android: menú del navegador → <strong>Instalar aplicación</strong>. iOS Safari: <strong>Compartir</strong> → <strong>Añadir a pantalla de inicio</strong>.
                  </p>
                </div>
              )}
            </div>

            <div className="mt-4 flex justify-end border-t border-slate-100 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
