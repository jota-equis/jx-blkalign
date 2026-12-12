import React, { useEffect, useRef, useState } from 'react';
import { Loader2, MessageSquare, Send, Trash2 } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
import {
  clearCloudChatMessages,
  loadCloudChatMessages,
  saveChatMessageToCloud,
} from '../lib/firebaseClient';

interface ChatTurn {
  id: string;
  role: 'user' | 'model';
  text: string;
}

interface GeminiArchitectChatProps {
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
  calc: GeometryCalculationResult;
  authUser: User | null;
}

const QUICK_PROMPTS = [
  '¿Por qué recomiendas este valor de Alineación Maestra (A) para este SSD?',
  '¿Conviene usar ashift=13 en ZFS o mantener ashift=12 en esta NAND?',
  '¿Cómo verifico con nvme-cli y sysfs si el SSD está realmente en 4Kn?',
  '¿Qué impacto tiene subir el Over-Provisioning al 15% en cargas OLTP?',
];

export function GeminiArchitectChat({
  config,
  profile,
  calc,
  authUser,
}: GeminiArchitectChatProps) {
  const [messages, setMessages] = useState<ChatTurn[]>([
    {
      id: 'welcome',
      role: 'model',
      text: `Hola. Tengo cargada la geometría de ${profile.modelName} (A = ${calc.layers.masterAlignmentMiB} MiB, LBA ${calc.lbaSize} B, ${config.filesystem.toUpperCase()}, OP ${config.opPercent}%). Pregúntame sobre alineación NAND, flags de mkfs, LUKS2/LVM, ZFS ashift o validación con nvme-cli.`,
    },
  ]);
  const [input, setInput] = useState('');
  const [fastMode, setFastMode] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);

  // Sync persisted conversation from Firestore on sign-in
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid) return;
    let cancelled = false;
    void loadCloudChatMessages(uid)
      .then((cloudMsgs) => {
        if (!cancelled && cloudMsgs.length > 0) {
          setMessages(
            cloudMsgs.map((m) => ({
              id: m.id,
              role: m.role,
              text: m.text,
            }))
          );
        }
      })
      .catch((err) => {
        console.error('Error cargando historial del chat en Firestore:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [authUser?.uid]);

  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [messages, isSending]);

  const buildContextSummary = () => {
    return [
      `SSD: ${profile.modelName}`,
      `Controladora: ${profile.controller.value} (${profile.nandChannels.value} canales)`,
      `NAND: ${profile.nandVendor.value} ${profile.nandType.value} ${profile.nandLayers.value}, página ${profile.pageSizeKiB.value} KiB, ${profile.planesPerDie.value} planos, Erase Block ${profile.eraseBlockMiB.value} MiB`,
      `DRAM: ${profile.hasDram.value ? profile.dramSizeMB.value : 'DRAM-less/HMB'} · TBW: ${profile.tbw.value} · 4Kn soportado: ${profile.supports4Kn.value ? 'Sí' : 'No confirmado'}`,
      `Configuración actual: Dispositivo ${config.devicePath}, LBA ${calc.lbaSize} B, Alineación Maestra A=${calc.layers.masterAlignmentMiB} MiB (${calc.layers.masterAlignmentSectors} sectores), OP=${calc.opActualPercent.toFixed(2)}%`,
      `Filesystem: ${config.filesystem.toUpperCase()}, XFS su=${calc.layers.xfsSuBytes}/sw=${calc.layers.xfsSw}, Ext4 stride=${calc.layers.ext4Stride}/stripe_width=${calc.layers.ext4StripeWidth}, ZFS ashift=${calc.layers.zfsAshift}, LUKS2 --align-payload=${calc.layers.luksPayloadAlignSectors512}, LVM --dataalignment=${calc.layers.lvmDataAlignmentKiB}k`,
    ].join('\n');
  };

  const sendMessage = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || isSending) return;

    setError(null);
    const userTurn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', text: trimmed };
    const nextHistory = [...messages.filter((m) => m.id !== 'welcome'), userTurn];
    setMessages((prev) => [...prev, userTurn]);
    setInput('');
    setIsSending(true);

    if (authUser) {
      void saveChatMessageToCloud(authUser, 'user', trimmed, profile.modelName).catch((err) => {
        console.error('Error guardando mensaje del usuario en Firestore:', err);
      });
    }

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: nextHistory.map(({ role, text }) => ({ role, text })),
          contextSummary: buildContextSummary(),
          fastMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Error del servidor (${res.status})`);
      }

      const modelTurn: ChatTurn = {
        id: `m-${Date.now()}`,
        role: 'model',
        text: data.reply,
      };
      setMessages((prev) => [...prev, modelTurn]);

      if (authUser) {
        void saveChatMessageToCloud(authUser, 'model', data.reply, profile.modelName).catch((err) => {
          console.error('Error guardando respuesta del modelo en Firestore:', err);
        });
      }
    } catch (err: any) {
      setError(err?.message || 'No se pudo obtener respuesta del asistente.');
    } finally {
      setIsSending(false);
    }
  };

  const handleClear = async () => {
    setMessages([
      {
        id: 'welcome',
        role: 'model',
        text: `Conversación reiniciada para ${profile.modelName}. ¿Qué aspecto de la alineación NAND o del stack Linux quieres auditar?`,
      },
    ]);
    setError(null);
    if (authUser) {
      void clearCloudChatMessages(authUser.uid).catch((err) => {
        console.error('Error limpiando historial de chat en Firestore:', err);
      });
    }
  };

  return (
    <section
      id="architect-chat"
      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden flex flex-col"
    >
      {/* Header */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Consultor multi-turno · Contexto sincronizado con el SSD actual
          </p>
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5 flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>Arquitecto Linux NVMe (Chat)</span>
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-[#090D16] border border-slate-200 dark:border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setFastMode(false)}
              className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap cursor-pointer ${
                !fastMode
                  ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Estándar
            </button>
            <button
              type="button"
              onClick={() => setFastMode(true)}
              className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap cursor-pointer ${
                fastMode
                  ? 'bg-white dark:bg-[#111827] text-blue-700 dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Rápido
            </button>
          </div>

          <button
            type="button"
            onClick={handleClear}
            title="Limpiar conversación"
            className="p-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Thread */}
      <div
        ref={threadRef}
        className="p-5 space-y-3.5 h-[360px] overflow-y-auto bg-slate-50/50 dark:bg-[#090D16]/60"
      >
        {messages.map((msg) => {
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
                className={`max-w-[88%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                  isUser
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                }`}
              >
                {msg.text}
              </div>
            </div>
          );
        })}

        {isSending && (
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Analizando geometría NVMe...</span>
          </div>
        )}
      </div>

      {/* Quick Starters & Input Bar */}
      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 bg-white dark:bg-[#111827]">
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={isSending}
              onClick={() => void sendMessage(q)}
              className="text-left px-2.5 py-1 rounded border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 hover:border-blue-500/60 hover:text-blue-700 dark:hover:text-blue-400 transition-colors cursor-pointer"
            >
              {q}
            </button>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            className="p-2.5 rounded-md border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(input);
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Pregunta sobre alineación NAND, XFS, ZFS, LUKS2, fio..."
            className="flex-1 min-w-0 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090D16] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <button
            type="submit"
            disabled={isSending || !input.trim()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 dark:disabled:bg-blue-900 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Enviar</span>
          </button>
        </form>
      </div>
    </section>
  );
}
