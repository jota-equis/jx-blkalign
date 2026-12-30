import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type {
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import {
  auth,
  clearCloudChatMessages,
  loadCloudChatMessages,
  saveChatMessageToCloud,
} from '../lib/firebaseClient';

export interface ChatTurn {
  id: string;
  role: 'user' | 'model';
  text: string;
}

export interface ArchitectChatController {
  messages: ChatTurn[];
  fastMode: boolean;
  setFastMode: (fast: boolean) => void;
  isSending: boolean;
  error: string | null;
  justReset: boolean;
  sendMessage: (text: string) => Promise<void>;
  resetSession: () => Promise<void>;
}

function buildWelcomeTurn(
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult,
  config: OptimizerConfig,
  wasReset = false
): ChatTurn {
  return {
    id: wasReset ? `welcome-reset-${Date.now()}` : 'welcome',
    role: 'model',
    text: wasReset
      ? `Historial de la sesión reiniciado para ${profile.modelName} (A = ${calc.layers.masterAlignmentMiB} MiB, LBA ${calc.lbaSize} B, ${config.filesystem.toUpperCase()}). ¿Qué aspecto quieres revisar ahora?`
      : `Hola. Tengo cargada la geometría de ${profile.modelName} (A = ${calc.layers.masterAlignmentMiB} MiB, LBA ${calc.lbaSize} B, ${config.filesystem.toUpperCase()}, OP ${config.opPercent}%). Pregúntame sobre alineación NAND, flags de mkfs, LUKS2/LVM, ZFS ashift o validación con nvme-cli.`,
  };
}

export function useArchitectChat(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult,
  authUser: User | null
): ArchitectChatController {
  const [messages, setMessages] = useState<ChatTurn[]>(() => [
    buildWelcomeTurn(profile, calc, config, false),
  ]);
  const [fastMode, setFastMode] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justReset, setJustReset] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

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

  const buildContextSummary = useCallback(() => {
    const violationsSummary =
      calc.nandValidation.violations.length > 0
        ? ` | Hallazgos: ${calc.nandValidation.violations
            .slice(0, 4)
            .map((v) => `[${v.severity}] ${v.title}`)
            .join('; ')}`
        : '';

    return [
      `SSD: ${profile.modelName}`,
      `Controladora: ${profile.controller.value} (${profile.nandChannels.value} canales)`,
      `NAND: ${profile.nandVendor.value} ${profile.nandType.value} ${profile.nandLayers.value}, página ${profile.pageSizeKiB.value} KiB, ${profile.planesPerDie.value} planos, Erase Block ${profile.eraseBlockMiB.value} MiB`,
      `DRAM: ${profile.hasDram.value ? profile.dramSizeMB.value : 'DRAM-less/HMB'} · TBW: ${profile.tbw.value} · 4Kn soportado: ${profile.supports4Kn.value ? 'Sí' : 'No confirmado'}`,
      `Configuración actual: Dispositivo ${config.devicePath}, LBA ${calc.lbaSize} B, Alineación Maestra A=${calc.layers.masterAlignmentMiB} MiB (${calc.layers.masterAlignmentSectors} sectores), OP=${calc.opActualPercent.toFixed(2)}%`,
      `Parámetros kernel: optimal_io_size=${config.optimalIoSizeBytes || calc.layers.effectiveOptimalIoBytes} B, NPWG=${config.npwgSectors || 'auto'}, NPWA=${config.npwaSectors || 'auto'}`,
      `Validador NAND: estado=${calc.nandValidation.overallStatus}, críticos=${calc.nandValidation.criticalCount}, avisos=${calc.nandValidation.warningCount}${violationsSummary}`,
      `Filesystem: ${config.filesystem.toUpperCase()}, XFS su=${calc.layers.xfsSuBytes}/sw=${calc.layers.xfsSw}, Ext4 stride=${calc.layers.ext4Stride}/stripe_width=${calc.layers.ext4StripeWidth}, ZFS ashift=${calc.layers.zfsAshift}, LUKS2 --align-payload=${calc.layers.luksPayloadAlignSectors512}, LVM --dataalignment=${calc.layers.lvmDataAlignmentKiB}k`,
    ].join('\n');
  }, [config, profile, calc]);

  const sendMessage = useCallback(
    async (textToSend: string) => {
      const trimmed = textToSend.trim();
      if (!trimmed || isSending) return;

      const currentUser = auth.currentUser ?? authUser;
      if (!currentUser) {
        setError('Inicia sesión con Google en la barra superior para usar el Arquitecto Linux Chat.');
        return;
      }

      setError(null);
      const userTurn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', text: trimmed };
      const nextHistory = [
        ...messages.filter((m) => !m.id.startsWith('welcome')),
        userTurn,
      ];
      setMessages((prev) => [...prev, userTurn]);
      setIsSending(true);

      void saveChatMessageToCloud(currentUser, 'user', trimmed, profile.modelName).catch((err) => {
        console.error('Error guardando mensaje del usuario en Firestore:', err);
      });

      try {
        const payload = JSON.stringify({
          messages: nextHistory.map(({ role, text }) => ({ role, text })),
          contextSummary: buildContextSummary(),
          fastMode,
        });

        const sendChatRequest = async (forceRefresh: boolean) => {
          const idToken = await currentUser.getIdToken(forceRefresh);
          return fetch('/api/chat', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'NVMeOptimizer',
              Authorization: `Bearer ${idToken}`,
            },
            body: payload,
          });
        };

        let res = await sendChatRequest(false);
        if (res.status === 401) {
          res = await sendChatRequest(true);
        }

        const data = await res.json();
        if (!res.ok) {
          if (res.status === 401) {
            throw new Error('Tu sesión ha expirado. Inicia sesión con Google para continuar.');
          }
          throw new Error(data?.error || `Error del servidor (${res.status})`);
        }

        const modelTurn: ChatTurn = {
          id: `m-${Date.now()}`,
          role: 'model',
          text: data.reply,
        };
        setMessages((prev) => [...prev, modelTurn]);

        void saveChatMessageToCloud(currentUser, 'model', data.reply, profile.modelName).catch(
          (err) => {
            console.error('Error guardando respuesta del modelo en Firestore:', err);
          }
        );
      } catch (err: any) {
        setError(err?.message || 'No se pudo obtener respuesta del asistente.');
      } finally {
        setIsSending(false);
      }
    },
    [authUser, buildContextSummary, fastMode, isSending, messages, profile.modelName]
  );

  const resetSession = useCallback(async () => {
    setMessages([buildWelcomeTurn(profile, calc, config, true)]);
    setError(null);
    setJustReset(true);
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => setJustReset(false), 1600);
    if (authUser) {
      void clearCloudChatMessages(authUser.uid).catch((err) => {
        console.error('Error limpiando historial de chat en Firestore:', err);
      });
    }
  }, [authUser, calc, config, profile]);

  return {
    messages,
    fastMode,
    setFastMode,
    isSending,
    error,
    justReset,
    sendMessage,
    resetSession,
  };
}
