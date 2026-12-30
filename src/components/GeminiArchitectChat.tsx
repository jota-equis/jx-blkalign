import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import type { ArchitectChatController } from '../hooks/useArchitectChat';

interface GeminiArchitectChatProps {
  chat: ArchitectChatController;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onCloseToSidebar?: () => void;
  isAuthenticated?: boolean;
  isSigningIn?: boolean;
  onSignIn?: () => void;
}

const QUICK_PROMPTS = [
  '¿Por qué recomiendas esta Alineación Maestra (A)?',
  '¿Conviene ashift=13 en ZFS o mantener ashift=12?',
  '¿Cómo verifico con nvme-cli si está realmente en 4Kn?',
  '¿Qué impacto tiene subir el OP al 15% en OLTP?',
];

export function GeminiArchitectChat({
  chat,
  isMaximized,
  onToggleMaximize,
  onCloseToSidebar,
  isAuthenticated = true,
  isSigningIn = false,
  onSignIn,
}: GeminiArchitectChatProps) {
  const [input, setInput] = useState('');
  const threadRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [chat.messages, chat.isSending, isMaximized]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || chat.isSending) return;
    setInput('');
    void chat.sendMessage(trimmed);
  };

  const visiblePrompts = isMaximized ? QUICK_PROMPTS : QUICK_PROMPTS.slice(0, 2);

  return (
    <section
      id="architect-chat"
      aria-label="Arquitecto Linux NVMe Chat"
      className={`bg-white dark:bg-[#0B1215] border rounded-lg overflow-hidden flex flex-col ${
        isMaximized
          ? 'border-blue-500/60 dark:border-blue-500/50 shadow-sm'
          : 'border-[#E2DFD7] dark:border-slate-800'
      }`}
    >
      {/* Header with Quick Reset + Mode Toggle + Maximize / Minimize / Close */}
      <div
        className={`${
          isMaximized ? 'px-5 py-4' : 'px-4 py-3'
        } border-b border-[#E2DFD7] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5`}
      >
        <div className="min-w-0">
          {isMaximized && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Vista ampliada en zona principal · Contexto sincronizado con el SSD actual
            </p>
          )}
          <h2
            className={`${
              isMaximized ? 'text-lg mt-0.5' : 'text-sm'
            } font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2`}
          >
            <MessageSquare className="w-4 h-4 text-[#0057FF] dark:text-blue-400 shrink-0" />
            <span className="truncate">Arquitecto Linux Chat</span>
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {/* Standard / Fast toggle */}
          <div className="flex items-center gap-0.5 p-0.5 rounded-md bg-slate-100 dark:bg-[#101720] border border-[#E2DFD7] dark:border-slate-800 text-[11px]">
            <button
              type="button"
              onClick={() => chat.setFastMode(false)}
              className={`px-2 py-1 rounded font-medium transition-colors whitespace-nowrap cursor-pointer ${
                !chat.fastMode
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Estándar
            </button>
            <button
              type="button"
              onClick={() => chat.setFastMode(true)}
              className={`px-2 py-1 rounded font-medium transition-colors whitespace-nowrap cursor-pointer ${
                chat.fastMode
                  ? 'bg-white dark:bg-[#0B1215] text-[#0057FF] dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Rápido
            </button>
          </div>

          {/* Quick Session Reset Button */}
          <button
            type="button"
            onClick={() => void chat.resetSession()}
            title="Reinicio rápido: limpiar historial de mensajes de la sesión actual"
            aria-label="Reiniciar historial del chat"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#E2DFD7] dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {chat.justReset ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Reiniciado</span>
              </>
            ) : (
              <>
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reiniciar</span>
              </>
            )}
          </button>

          {/* Maximize / Minimize Button */}
          <button
            type="button"
            onClick={onToggleMaximize}
            title={
              isMaximized
                ? 'Minimizar y devolver al panel lateral'
                : 'Maximizar chat en la zona principal'
            }
            aria-label={isMaximized ? 'Minimizar chat al lateral' : 'Maximizar chat'}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#E2DFD7] dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500 hover:text-[#0057FF] dark:hover:text-blue-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isMaximized ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" />
                <span>Minimizar</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Maximizar</span>
              </>
            )}
          </button>

          {/* Close back to sidebar when maximized */}
          {isMaximized && (
            <button
              type="button"
              onClick={onCloseToSidebar ?? onToggleMaximize}
              title="Cerrar vista ampliada y volver al lateral"
              aria-label="Cerrar vista ampliada del chat"
              className="p-1.5 rounded-md border border-[#E2DFD7] dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Thread */}
      <div
        ref={threadRef}
        className={`${
          isMaximized ? 'p-5 h-[420px]' : 'p-3.5 h-[250px]'
        } space-y-3 overflow-y-auto bg-slate-50/50 dark:bg-[#101720]/60`}
      >
        {chat.messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
            >
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isUser ? 'Tú' : 'Arquitecto NVMe'}
              </span>
              <div
                className={`${
                  isMaximized ? 'max-w-[82%] px-3.5 py-2.5' : 'max-w-[94%] px-3 py-2'
                } rounded-lg text-xs leading-relaxed whitespace-pre-wrap ${
                  isUser
                    ? 'bg-[#0057FF] text-white'
                    : 'bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 text-slate-800 dark:text-slate-200'
                }`}
              >
                {msg.text}
              </div>
            </div>
          );
        })}

        {chat.isSending && (
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Analizando geometría NVMe...</span>
          </div>
        )}
      </div>

      {/* Quick Starters & Input Bar */}
      <div
        className={`${
          isMaximized ? 'p-4' : 'p-3'
        } border-t border-[#E2DFD7] dark:border-slate-800 space-y-2.5 bg-white dark:bg-[#0B1215]`}
      >
        <div className="flex flex-wrap gap-1.5">
          {visiblePrompts.map((q) => (
            <button
              key={q}
              type="button"
              disabled={chat.isSending}
              onClick={() => void chat.sendMessage(q)}
              className="text-left px-2 py-1 rounded border border-[#E2DFD7] dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 hover:border-blue-500/60 hover:text-[#0057FF] dark:hover:text-blue-400 transition-colors cursor-pointer"
            >
              {q}
            </button>
          ))}
        </div>

        {!isAuthenticated && (
          <div className="p-2.5 rounded-md border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-200">
            <span>Inicia sesión con Google para consultar al Arquitecto Linux Chat.</span>
            {onSignIn && (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={onSignIn}
                className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isSigningIn ? 'Conectando...' : 'Iniciar sesión'}
              </button>
            )}
          </div>
        )}

        {chat.error && (
          <div
            role="alert"
            className="p-2.5 rounded-md border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200"
          >
            {chat.error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              isMaximized
                ? 'Pregunta sobre alineación NAND, XFS, ZFS, LUKS2, fio, sysctl...'
                : 'Pregunta sobre alineación, XFS, ZFS...'
            }
            className="flex-1 min-w-0 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#101720] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0057FF]"
          />
          <button
            type="submit"
            disabled={chat.isSending || !input.trim()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] disabled:bg-blue-400 dark:disabled:bg-blue-900 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Enviar</span>
          </button>
        </form>
      </div>
    </section>
  );
}
