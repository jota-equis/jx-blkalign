import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, Check, History, LogOut, MessageSquare, Minimize2, Moon, Sun } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { NandCellType, OptimizerConfig, SavedOptimization, SsdHardwareProfile } from './types/nvme';
import { DEFAULT_CONFIG, NVME_PRESETS, type NvmePreset } from './lib/nvmePresets';
import { DEFAULT_TUNING_CONFIG } from './lib/filesystemTuning';
import { calculateNvmeGeometry } from './lib/geometryEngine';
import {
  initGoogleDriveAuth,
  signInWithGoogleDrive,
  signOutGoogleDrive,
} from './lib/googleDriveAuth';
import {
  auth,
  deleteCloudOptimization,
  findSsdInSharedCatalogByModel,
  incrementCatalogAnalysisCount,
  loadSharedSsdCatalog,
  saveOptimizationToCloud,
  saveSsdToSharedCatalog,
  slugifySsdId,
  subscribeToCloudOptimizations,
  type CloudOptimizationRecord,
  type CloudSsdCatalogEntry,
} from './lib/firebaseClient';
import {
  clearAllHistory,
  deleteHistoryEntry,
  loadHistory,
  saveHistoryEntry,
} from './lib/localHistory';
import {
  buildAnonymousSsdStats,
  loadLocalAnonCounts,
  recordLocalAnonAnalysis,
} from './lib/ssdAnalytics';
import { useArchitectChat } from './hooks/useArchitectChat';
import { ConfigForm } from './components/ConfigForm';
import { HardwareSpecsCard } from './components/HardwareSpecsCard';
import { NandGeometryDiagram } from './components/NandGeometryDiagram';
import { PartitionMapAndTable } from './components/PartitionMapAndTable';
import { FilesystemTuningStudio } from './components/FilesystemTuningStudio';
import { BenchmarkSimulator } from './components/BenchmarkSimulator';
import { ScriptAndExportCard } from './components/ScriptAndExportCard';
import { GeminiArchitectChat } from './components/GeminiArchitectChat';
import { AnonymousStatsAside } from './components/AnonymousStatsAside';
import { HistoryDrawer } from './components/HistoryDrawer';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';

export default function App() {
  const [config, setConfig] = useState<OptimizerConfig>(DEFAULT_CONFIG);
  const [profile, setProfile] = useState<SsdHardwareProfile>(NVME_PRESETS[0].profile);
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Theme state synced with <html class="dark">
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return document.documentElement.classList.contains('dark');
    } catch {
      return false;
    }
  });

  // Local & Cloud History state
  const [historyEntries, setHistoryEntries] = useState<SavedOptimization[]>(() => loadHistory());
  const [cloudEntries, setCloudEntries] = useState<CloudOptimizationRecord[]>([]);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [justSavedSnapshot, setJustSavedSnapshot] = useState(false);
  const snapshotTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (snapshotTimerRef.current !== null) window.clearTimeout(snapshotTimerRef.current);
    };
  }, []);

  // Shared SSD Catalog (cross-user Firestore autocomplete) & Anonymous Stats
  const [sharedCatalog, setSharedCatalog] = useState<CloudSsdCatalogEntry[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [catalogHitNotice, setCatalogHitNotice] = useState<string | null>(null);
  const [localAnonCounts, setLocalAnonCounts] = useState<Record<string, number>>(() =>
    loadLocalAnonCounts()
  );

  // Chat layout dock state (sidebar by default, can maximize into central main area)
  const [isChatMaximized, setIsChatMaximized] = useState(false);

  // Firebase Auth & Google Drive OAuth state
  const [authReady, setAuthReady] = useState(false);
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [hasDriveToken, setHasDriveToken] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshSharedCatalog = async () => {
    setIsLoadingCatalog(true);
    try {
      const entries = await loadSharedSsdCatalog();
      setSharedCatalog(entries);
    } finally {
      setIsLoadingCatalog(false);
    }
  };

  useEffect(() => {
    void refreshSharedCatalog();
  }, []);

  useEffect(() => {
    const unsubscribe = initGoogleDriveAuth((user, hasToken) => {
      setGoogleUser(user);
      setHasDriveToken(hasToken);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // Live Firestore subscription for user's cloud-synced optimizations (gated on authReady + uid)
  const uid = googleUser?.uid;
  useEffect(() => {
    if (!authReady || !uid) {
      setCloudEntries([]);
      return;
    }
    const unsubscribe = subscribeToCloudOptimizations(
      uid,
      (records) => setCloudEntries(records),
      (err) => console.error('Error sincronizando perfiles en Firestore:', err)
    );
    return () => unsubscribe();
  }, [authReady, uid]);

  const toggleTheme = () => {
    setIsDark((prev) => {
      const next = !prev;
      if (next) {
        document.documentElement.classList.add('dark');
        try {
          localStorage.setItem('nvme_opt_theme', 'dark');
        } catch {}
      } else {
        document.documentElement.classList.remove('dark');
        try {
          localStorage.setItem('nvme_opt_theme', 'light');
        } catch {}
      }
      return next;
    });
  };

  const calc = useMemo(() => calculateNvmeGeometry(config, profile), [config, profile]);
  const architectChat = useArchitectChat(config, profile, calc, googleUser);
  const anonymousStats = useMemo(
    () => buildAnonymousSsdStats(profile, sharedCatalog, localAnonCounts),
    [profile, sharedCatalog, localAnonCounts]
  );

  const handleToggleMaximizeChat = () => {
    setIsChatMaximized((prev) => {
      const next = !prev;
      if (next) {
        requestAnimationFrame(() => {
          document
            .getElementById('architect-chat')
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
      return next;
    });
  };

  const handleGlobalSignIn = async () => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const res = await signInWithGoogleDrive();
      setGoogleUser(res.user);
      setHasDriveToken(true);
    } catch (err: any) {
      setAuthError(
        err?.code === 'auth/popup-closed-by-user'
          ? 'Inicio de sesión cancelado.'
          : err?.message || 'Error al iniciar sesión con Google.'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleGlobalSignOut = async () => {
    await signOutGoogleDrive();
    setGoogleUser(null);
    setHasDriveToken(false);
    setCloudEntries([]);
  };

  const handleApplyPreset = (preset: NvmePreset) => {
    setLookupError(null);
    setCatalogHitNotice(null);
    const nextConfig: OptimizerConfig = {
      ...config,
      modelQuery: preset.modelQuery,
      nominalCapacityGB: preset.nominalCapacityGB,
      exactTotalSectors: '',
      lbaSize: preset.lbaSize,
    };
    setConfig(nextConfig);
    setProfile(preset.profile);
    setLocalAnonCounts(recordLocalAnonAnalysis(preset.profile.modelName));
  };

  const handleSelectProfileFromStats = (selectedProfile: SsdHardwareProfile) => {
    setLookupError(null);
    setCatalogHitNotice(null);
    const nextConfig: OptimizerConfig = {
      ...config,
      modelQuery: selectedProfile.modelName,
      nominalCapacityGB: String(selectedProfile.nominalCapacityGB.value),
      exactTotalSectors: '',
      lbaSize: selectedProfile.supports4Kn.value ? 4096 : 512,
    };
    setConfig(nextConfig);
    setProfile(selectedProfile);
    setLocalAnonCounts(recordLocalAnonAnalysis(selectedProfile.modelName));
  };

  const handleSelectCatalogEntry = (entry: CloudSsdCatalogEntry) => {
    setLookupError(null);
    const nextConfig: OptimizerConfig = {
      ...config,
      modelQuery: entry.modelName,
      nominalCapacityGB: String(entry.profile.nominalCapacityGB.value),
      exactTotalSectors: '',
      lbaSize: entry.profile.supports4Kn.value ? 4096 : 512,
    };
    setConfig(nextConfig);
    setProfile(entry.profile);
    setCatalogHitNotice('✓ Autocompletado desde la BBDD compartida (consulta previa)');
    setLocalAnonCounts(recordLocalAnonAnalysis(entry.modelName));

    if (googleUser) {
      void incrementCatalogAnalysisCount(googleUser, entry.id).then((nextCount) => {
        if (nextCount !== null) {
          setSharedCatalog((prev) =>
            prev.map((e) => (e.id === entry.id ? { ...e, analysisCount: nextCount } : e))
          );
        }
      });
    }
  };

  const handleLookup = async (forceWebRefresh = false) => {
    const query = config.modelQuery.trim();
    if (!query || isLookingUp) return;
    setIsLookingUp(true);
    setLookupError(null);
    setCatalogHitNotice(null);

    try {
      // Check shared Firestore catalog first unless user explicitly requested a fresh web lookup
      if (!forceWebRefresh) {
        const targetSlug = slugifySsdId(query);
        const memoryHit = sharedCatalog.find((e) => e.id === targetSlug);
        const dbHit = memoryHit ?? (await findSsdInSharedCatalogByModel(query));
        if (dbHit) {
          handleSelectCatalogEntry(dbHit);
          if (!memoryHit) {
            setSharedCatalog((prev) => [dbHit, ...prev.filter((e) => e.id !== dbHit.id)]);
          }
          setIsLookingUp(false);
          return;
        }
      }

      const currentUser = auth.currentUser ?? googleUser;
      if (!currentUser) {
        setLookupError(
          'Inicia sesión con Google para consultar nuevas especificaciones en la web con IA. Puedes seguir usando los presets y el catálogo compartido sin iniciar sesión.'
        );
        return;
      }

      const payload = JSON.stringify({
        modelQuery: query,
        nominalCapacityGB: config.nominalCapacityGB ? Number(config.nominalCapacityGB) : undefined,
      });

      const sendLookupRequest = async (forceRefresh: boolean) => {
        const idToken = await currentUser.getIdToken(forceRefresh);
        return fetch('/api/ssd-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: payload,
        });
      };

      let res = await sendLookupRequest(false);
      if (res.status === 401) {
        res = await sendLookupRequest(true);
      }

      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          throw new Error('Tu sesión ha expirado. Inicia sesión con Google para continuar.');
        }
        throw new Error(data?.error || `Error del servidor (${res.status})`);
      }

      const foundProfile = data.profile as SsdHardwareProfile;
      setProfile(foundProfile);

      const nextConfig: OptimizerConfig = {
        ...config,
        modelQuery: foundProfile.modelName || config.modelQuery,
        nominalCapacityGB: config.nominalCapacityGB || String(foundProfile.nominalCapacityGB.value),
        lbaSize: foundProfile.supports4Kn.value ? 4096 : config.lbaSize,
      };
      setConfig(nextConfig);
      setHistoryEntries(saveHistoryEntry(nextConfig, foundProfile));
      setLocalAnonCounts(recordLocalAnonAnalysis(foundProfile.modelName));

      // Publish newly discovered SSD specs to shared Firestore catalog if authenticated
      if (googleUser) {
        try {
          const savedEntry = await saveSsdToSharedCatalog(googleUser, foundProfile);
          if (savedEntry) {
            setSharedCatalog((prev) => [savedEntry, ...prev.filter((e) => e.id !== savedEntry.id)]);
            setCatalogHitNotice('✓ Guardado en la BBDD compartida para futuros usuarios');
          }
        } catch (err) {
          console.error('Error guardando SSD en el catálogo compartido:', err);
        }
      }
    } catch (err: any) {
      setLookupError(err?.message || 'No se pudieron consultar las especificaciones en la web.');
    } finally {
      setIsLookingUp(false);
    }
  };

  const handleSaveSnapshot = async () => {
    setHistoryEntries(saveHistoryEntry(config, profile));
    if (googleUser) {
      try {
        await saveOptimizationToCloud(googleUser, config, profile, calc);
      } catch (err) {
        console.error('Error guardando perfil en Firestore:', err);
      }
    }
    setJustSavedSnapshot(true);
    if (snapshotTimerRef.current !== null) window.clearTimeout(snapshotTimerRef.current);
    snapshotTimerRef.current = window.setTimeout(() => setJustSavedSnapshot(false), 1800);
  };

  const handleLoadCloudEntry = (entry: CloudOptimizationRecord) => {
    setLookupError(null);
    setCatalogHitNotice(null);
    const raidMatch = entry.stackSummary.match(/RAID(10|5|1|0)/);
    const parsedRaidLevel = (raidMatch ? raidMatch[1] : config.raidLevel) as OptimizerConfig['raidLevel'];
    const stackFlags = {
      gptPure: entry.stackSummary === 'GPT',
      raidMdadm: entry.stackSummary.includes('RAID'),
      luks2: entry.stackSummary.includes('LUKS2'),
      lvm: entry.stackSummary.includes('LVM'),
    };
    setConfig((prev) => ({
      ...prev,
      modelQuery: entry.modelName,
      devicePath: entry.devicePath,
      nominalCapacityGB: String(entry.nominalCapacityGB),
      exactTotalSectors: entry.exactTotalSectors,
      lbaSize: entry.lbaSize,
      filesystem: entry.filesystem,
      opPercent: entry.opPercent,
      stack: stackFlags,
      raidLevel: parsedRaidLevel,
    }));
    setProfile((prev) => ({
      ...prev,
      modelName: entry.modelName,
      controller: { value: entry.controller, status: 'verified' },
      nandChannels: { value: entry.nandChannels, status: 'verified' },
      nandType: { value: entry.nandType as NandCellType, status: 'verified' },
      supports4Kn: { value: entry.supports4Kn, status: 'verified' },
      pageSizeKiB: { value: entry.pageSizeKiB, status: 'estimated' },
      planesPerDie: { value: entry.planesPerDie, status: 'estimated' },
      eraseBlockMiB: { value: entry.eraseBlockMiB, status: 'estimated' },
      hasDram: { value: entry.hasDram, status: 'verified' },
      tbw: { value: entry.tbw, status: 'verified' },
      nominalCapacityGB: { value: entry.nominalCapacityGB, status: 'verified' },
    }));
  };

  const handleOverrideEraseBlock = (miB: number) => {
    setProfile((prev) => ({
      ...prev,
      eraseBlockMiB: {
        value: miB,
        status: 'estimated',
        note: `Ajuste manual del usuario (${miB} MiB)`,
      },
    }));
  };

  const handleOverridePageSize = (kiB: number) => {
    setProfile((prev) => ({
      ...prev,
      pageSizeKiB: {
        value: kiB,
        status: 'estimated',
        note: `Ajuste manual del usuario (${kiB} KiB)`,
      },
    }));
  };

  const totalHistoryCount = historyEntries.length + cloudEntries.length;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#0B101C]/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line brand title */}
          <a
            href="#top"
            className="text-base font-display font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            NVMe Alignment &amp; Geometry Optimizer
          </a>

          {/* Zone 2: 5 concise single-line navigation links */}
          <nav
            aria-label="Navegación principal"
            className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400"
          >
            <a
              href="#hardware-specs"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Ficha NAND
            </a>
            <a
              href="#filesystem-studio"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Filesystem
            </a>
            <a
              href="#benchmarks"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Benchmarks
            </a>
            <a
              href="#bash-script"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Script
            </a>
            <a
              href="#architect-chat"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Asistente
            </a>
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => void handleSaveSnapshot()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {justSavedSnapshot ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>{googleUser ? 'Guardado en nube' : 'Guardado'}</span>
                </>
              ) : (
                <>
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>Guardar perfil</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Workspace Utility Sub-Bar: Firebase Auth / Firestore Status, History & Theme */}
      <div id="top" className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            {googleUser ? (
              <>
                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                  ✓ Cuenta sincronizada (Firestore)
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-slate-800 dark:text-slate-200">{googleUser.email}</span>
                <button
                  type="button"
                  onClick={() => void handleGlobalSignOut()}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3 h-3" />
                  <span>Cerrar sesión</span>
                </button>
              </>
            ) : (
              <>
                <span>Inicia sesión con Google para sincronizar perfiles, benchmarks y chat en Firestore</span>
                {authError && <span className="text-rose-600 dark:text-rose-400">{authError}</span>}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!googleUser && (
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void handleGlobalSignIn()}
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
            )}

            <button
              type="button"
              onClick={() => setIsHistoryOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              <span>Historial ({totalHistoryCount})</span>
            </button>

            <PWAInstallButton />

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{isDark ? 'Modo claro' : 'Modo oscuro'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Asymmetric Split Console */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6">
        <div className="flex flex-col lg:flex-row items-start gap-6">
          {/* Left Control & Parameter Column */}
          <aside className="w-full lg:w-[400px] xl:w-[420px] shrink-0">
            <ConfigForm
              config={config}
              onChange={(next) => {
                if (next.modelQuery !== config.modelQuery) {
                  setCatalogHitNotice(null);
                }
                setConfig(next);
              }}
              onLookup={(forceWebRefresh) => void handleLookup(forceWebRefresh)}
              onApplyPreset={handleApplyPreset}
              sharedCatalog={sharedCatalog}
              isLoadingCatalog={isLoadingCatalog}
              onSelectCatalogEntry={handleSelectCatalogEntry}
              onRefreshCatalog={() => void refreshSharedCatalog()}
              catalogHitNotice={catalogHitNotice}
              isLookingUp={isLookingUp}
              lookupError={lookupError}
              afterSection2Slot={
                <div className="space-y-4">
                  {/* Arquitecto Linux Chat (docked in sidebar below Section 2, or dock notice when maximized) */}
                  {!isChatMaximized ? (
                    <GeminiArchitectChat
                      chat={architectChat}
                      isMaximized={false}
                      onToggleMaximize={handleToggleMaximizeChat}
                      isAuthenticated={Boolean(googleUser)}
                      isSigningIn={isSigningIn}
                      onSignIn={() => void handleGlobalSignIn()}
                    />
                  ) : (
                    <div className="bg-white dark:bg-[#111827] border border-blue-500/40 dark:border-blue-500/40 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <MessageSquare className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            Arquitecto Linux Chat
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            Ampliado en la zona principal
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setIsChatMaximized(false)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Minimize2 className="w-3.5 h-3.5" />
                        <span>Devolver</span>
                      </button>
                    </div>
                  )}

                  {/* Collapsible Anonymous Statistics Aside below Arquitecto Linux Chat */}
                  <AnonymousStatsAside
                    stats={anonymousStats}
                    onSelectProfile={handleSelectProfileFromStats}
                  />
                </div>
              }
            />
          </aside>

          {/* Main Results Viewport */}
          <div className="flex-1 min-w-0 w-full space-y-6">
            {isChatMaximized && (
              <GeminiArchitectChat
                chat={architectChat}
                isMaximized={true}
                onToggleMaximize={handleToggleMaximizeChat}
                onCloseToSidebar={() => setIsChatMaximized(false)}
                isAuthenticated={Boolean(googleUser)}
                isSigningIn={isSigningIn}
                onSignIn={() => void handleGlobalSignIn()}
              />
            )}

            <HardwareSpecsCard
              profile={profile}
              calc={calc}
              isLoading={isLookingUp}
              onOverrideEraseBlock={handleOverrideEraseBlock}
              onOverridePageSize={handleOverridePageSize}
            />

            <NandGeometryDiagram profile={profile} calc={calc} />

            <PartitionMapAndTable
              config={config}
              profile={profile}
              calc={calc}
              onChangeConfig={setConfig}
            />

            <FilesystemTuningStudio
              config={config}
              profile={profile}
              calc={calc}
              onChangeConfig={setConfig}
            />

            <BenchmarkSimulator
              config={config}
              profile={profile}
              calc={calc}
              authUser={googleUser}
            />

            <ScriptAndExportCard
              config={config}
              profile={profile}
              calc={calc}
              googleUser={googleUser}
              hasDriveToken={hasDriveToken}
              onAuthChange={(user, hasToken) => {
                setGoogleUser(user);
                setHasDriveToken(hasToken);
              }}
            />
          </div>
        </div>
      </main>

      {/* Quiet minimal footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B101C]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>NVMe Alignment &amp; Geometry Optimizer · Herramienta de ingeniería Linux</span>
          <span>Verifica siempre con nvme id-ns -H y --dry-run antes de formatear un disco en producción.</span>
        </div>
      </footer>

      {/* Unified Cloud + Local History Drawer */}
      <HistoryDrawer
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        localEntries={historyEntries}
        cloudEntries={cloudEntries}
        isSignedIn={Boolean(googleUser)}
        onLoadLocalEntry={(entry) => {
          setConfig({
            ...entry.config,
            tuning: entry.config.tuning ?? { ...DEFAULT_TUNING_CONFIG },
          });
          setProfile(entry.profile);
          setLookupError(null);
        }}
        onDeleteLocalEntry={(id) => setHistoryEntries(deleteHistoryEntry(id))}
        onClearLocalAll={() => setHistoryEntries(clearAllHistory())}
        onLoadCloudEntry={handleLoadCloudEntry}
        onDeleteCloudEntry={(id) => {
          if (googleUser) {
            void deleteCloudOptimization(googleUser.uid, id);
          }
        }}
      />
      <OfflineIndicator />
    </div>
  );
}
