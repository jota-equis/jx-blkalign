import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, Check, History, LogOut, MessageSquare, Minimize2, Moon, Sun } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { NandCellType, OptimizerConfig, SavedOptimization, SsdHardwareProfile } from './types/nvme';
import {
  DEFAULT_CONFIG,
  NVME_PRESETS,
  deriveRecommendedKernelParams,
  type NvmePreset,
} from './lib/nvmePresets';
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
import { GoogleWorkspaceHub, type WorkspaceHubTab } from './components/GoogleWorkspaceHub';
import { LiveDiskAuditWorkbench } from './components/LiveDiskAuditWorkbench';
import { SsdAndConfigComparator } from './components/SsdAndConfigComparator';
import { MultiDiskRaidPlanner } from './components/MultiDiskRaidPlanner';
import { GeminiArchitectChat } from './components/GeminiArchitectChat';
import { AnonymousStatsAside } from './components/AnonymousStatsAside';
import { HistoryDrawer } from './components/HistoryDrawer';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { appCache } from './lib/cacheManager';
import type { ImportedSsdInventoryRow } from './lib/googleSheetsClient';
import type { ParsedRealFioResult } from './lib/liveAuditParser';

export type KernelParamsOrigin = 'none' | 'nvme_cmd' | 'web_datasheet' | 'manual';
export type ConsoleView = 'geometry' | 'tuning' | 'audit' | 'raid' | 'provisioning';

const CONSOLE_VIEWS: Array<{ id: ConsoleView; navLabel: string; tabLabel: string; subtitle: string }> = [
  {
    id: 'geometry',
    navLabel: 'Geometría',
    tabLabel: 'Geometría y GPT',
    subtitle: 'Ficha NAND, bloques de borrado y tabla exacta de particiones',
  },
  {
    id: 'tuning',
    navLabel: 'Tuning',
    tabLabel: 'Tuning y Benchmarks',
    subtitle: 'Filesystem Linux, capas RAID/LUKS2/LVM y simulador fio/iozone',
  },
  {
    id: 'audit',
    navLabel: 'Auditoría',
    tabLabel: 'Auditoría y Comparador',
    subtitle: 'Análisis lsblk/smart-log/fio real y comparativa lado a lado',
  },
  {
    id: 'raid',
    navLabel: 'RAID',
    tabLabel: 'Multi-Disco RAID',
    subtitle: 'Planificador de servidores multi-NVMe para mdadm y ZFS',
  },
  {
    id: 'provisioning',
    navLabel: 'Script y Workspace',
    tabLabel: 'Script y Workspace',
    subtitle: 'Bash, udev/sysctl, verificación, Google Docs, Sheets y Tasks',
  },
];

export default function App() {
  const [config, setConfig] = useState<OptimizerConfig>(DEFAULT_CONFIG);
  const [profile, setProfile] = useState<SsdHardwareProfile>(NVME_PRESETS[0].profile);
  const [kernelParamsOrigin, setKernelParamsOrigin] = useState<KernelParamsOrigin>('none');
  const configRef = useRef(config);
  configRef.current = config;
  const kernelOriginRef = useRef(kernelParamsOrigin);
  kernelOriginRef.current = kernelParamsOrigin;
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

  // Themed Console Navigation View & Shared Real fio Import State
  const [activeView, setActiveView] = useState<ConsoleView>('geometry');
  const [realFioResult, setRealFioResult] = useState<ParsedRealFioResult | null>(null);

  // Google Workspace Hub active tab state
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceHubTab>('docs');

  // Firebase Auth & Google Workspace OAuth state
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

  const applyProfileToConfig = (
    prev: OptimizerConfig,
    targetProfile: SsdHardwareProfile,
    options: {
      modelQueryOverride?: string;
      nominalCapacityOverride?: string;
      lbaSizeOverride?: 4096 | 512;
      preserveManualGeometry: boolean;
      currentKernelOrigin: KernelParamsOrigin;
    }
  ): { nextConfig: OptimizerConfig; nextKernelOrigin: KernelParamsOrigin } => {
    const hasManualSectors = prev.exactTotalSectors.trim().length > 0;
    const keepGeometry = options.preserveManualGeometry && hasManualSectors;

    const nextLbaSize: 4096 | 512 = keepGeometry
      ? prev.lbaSize
      : (options.lbaSizeOverride ?? (targetProfile.supports4Kn.value ? 4096 : 512));

    const nextNominalGB = keepGeometry
      ? prev.nominalCapacityGB.trim() || String(targetProfile.nominalCapacityGB.value)
      : (options.nominalCapacityOverride ??
          (options.preserveManualGeometry && prev.nominalCapacityGB.trim()
            ? prev.nominalCapacityGB
            : String(targetProfile.nominalCapacityGB.value)));

    const hasUserKernelParams =
      (options.currentKernelOrigin === 'nvme_cmd' || options.currentKernelOrigin === 'manual') &&
      Boolean(
        prev.optimalIoSizeBytes.trim() || prev.npwgSectors.trim() || prev.npwaSectors.trim()
      );

    let nextOptIo = prev.optimalIoSizeBytes;
    let nextNpwg = prev.npwgSectors;
    let nextNpwa = prev.npwaSectors;
    let nextKernelOrigin: KernelParamsOrigin = options.currentKernelOrigin;

    if (!hasUserKernelParams) {
      const derived = deriveRecommendedKernelParams(targetProfile, nextLbaSize);
      nextOptIo = derived.optimalIoSizeBytes;
      nextNpwg = derived.npwgSectors;
      nextNpwa = derived.npwaSectors;
      nextKernelOrigin = 'web_datasheet';
    }

    return {
      nextConfig: {
        ...prev,
        modelQuery: options.modelQueryOverride ?? (targetProfile.modelName || prev.modelQuery),
        nominalCapacityGB: nextNominalGB,
        exactTotalSectors: keepGeometry ? prev.exactTotalSectors : prev.exactTotalSectors,
        lbaSize: nextLbaSize,
        optimalIoSizeBytes: nextOptIo,
        npwgSectors: nextNpwg,
        npwaSectors: nextNpwa,
      },
      nextKernelOrigin,
    };
  };

  const handleApplyPreset = (preset: NvmePreset, fromDropdown = false) => {
    setLookupError(null);
    setCatalogHitNotice(null);
    const prev = configRef.current;
    const hasManualSectors = prev.exactTotalSectors.trim().length > 0;
    const { nextConfig, nextKernelOrigin } = applyProfileToConfig(prev, preset.profile, {
      modelQueryOverride: preset.modelQuery,
      nominalCapacityOverride: hasManualSectors ? prev.nominalCapacityGB : preset.nominalCapacityGB,
      lbaSizeOverride: hasManualSectors ? prev.lbaSize : preset.lbaSize,
      preserveManualGeometry: fromDropdown || hasManualSectors,
      currentKernelOrigin: kernelOriginRef.current,
    });
    setConfig(nextConfig);
    setKernelParamsOrigin(nextKernelOrigin);
    setProfile(preset.profile);
    setLocalAnonCounts(recordLocalAnonAnalysis(preset.profile.modelName));
  };

  const handleSelectProfileFromStats = (selectedProfile: SsdHardwareProfile) => {
    setLookupError(null);
    setCatalogHitNotice(null);
    const prev = configRef.current;
    const { nextConfig, nextKernelOrigin } = applyProfileToConfig(prev, selectedProfile, {
      modelQueryOverride: selectedProfile.modelName,
      preserveManualGeometry: prev.exactTotalSectors.trim().length > 0,
      currentKernelOrigin: kernelOriginRef.current,
    });
    setConfig(nextConfig);
    setKernelParamsOrigin(nextKernelOrigin);
    setProfile(selectedProfile);
    setLocalAnonCounts(recordLocalAnonAnalysis(selectedProfile.modelName));
  };

  const handleSelectCatalogEntry = (entry: CloudSsdCatalogEntry) => {
    setLookupError(null);
    const prev = configRef.current;
    const { nextConfig, nextKernelOrigin } = applyProfileToConfig(prev, entry.profile, {
      modelQueryOverride: entry.modelName,
      preserveManualGeometry: true,
      currentKernelOrigin: kernelOriginRef.current,
    });
    setConfig(nextConfig);
    setKernelParamsOrigin(nextKernelOrigin);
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
      const targetSlug = slugifySsdId(query);
      const activeProfileSlug = slugifySsdId(profile.modelName);
      const isSameAsActiveProfile =
        targetSlug === activeProfileSlug ||
        activeProfileSlug.startsWith(targetSlug) ||
        targetSlug.startsWith(activeProfileSlug);

      const ssdCacheKey = `ssd_lookup:${targetSlug}`;

      // Check L1 RAM / L2 gzip-compressed localStorage cache first when switching models
      if (!forceWebRefresh && !isSameAsActiveProfile) {
        const cachedProfile = await appCache.get<SsdHardwareProfile>(ssdCacheKey);
        if (cachedProfile) {
          setProfile(cachedProfile);
          const latestConfig = configRef.current;
          const { nextConfig, nextKernelOrigin } = applyProfileToConfig(latestConfig, cachedProfile, {
            modelQueryOverride: cachedProfile.modelName || latestConfig.modelQuery,
            preserveManualGeometry: true,
            currentKernelOrigin: kernelOriginRef.current,
          });
          setConfig(nextConfig);
          setKernelParamsOrigin(nextKernelOrigin);
          setCatalogHitNotice('✓ Recuperado al instante desde caché local comprimida');
          setLocalAnonCounts(recordLocalAnonAnalysis(cachedProfile.modelName));
          setIsLookingUp(false);
          return;
        }

        const memoryHit = sharedCatalog.find((e) => e.id === targetSlug);
        const dbHit = memoryHit ?? (await findSsdInSharedCatalogByModel(query));
        if (dbHit) {
          void appCache.set(ssdCacheKey, dbHit.profile, 24 * 60 * 60 * 1000, true);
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

      // Compute best nominal capacity hint for web lookup (user input or derived from exact sectors)
      let capacityHint: number | undefined;
      if (config.nominalCapacityGB.trim()) {
        const n = Number(config.nominalCapacityGB);
        if (Number.isFinite(n) && n > 0) capacityHint = n;
      } else if (config.exactTotalSectors.trim()) {
        try {
          const totalBytes = BigInt(config.exactTotalSectors) * BigInt(config.exactSectorsLbaUnit);
          const derivedGb = Math.round(Number(totalBytes) / 1e9);
          if (Number.isFinite(derivedGb) && derivedGb > 0) capacityHint = derivedGb;
        } catch {
          // ignore
        }
      }

      const payload = JSON.stringify({
        modelQuery: query,
        nominalCapacityGB: capacityHint,
      });

      const sendLookupRequest = async (forceRefresh: boolean) => {
        const idToken = await currentUser.getIdToken(forceRefresh);
        return fetch('/api/ssd-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'NVMeOptimizer',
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

      // Persist fetched datasheet profile into L1 RAM + L2 gzip-compressed localStorage (24h TTL)
      void appCache.set(ssdCacheKey, foundProfile, 24 * 60 * 60 * 1000, true);
      if (foundProfile.modelName) {
        const normalizedKey = `ssd_lookup:${slugifySsdId(foundProfile.modelName)}`;
        if (normalizedKey !== ssdCacheKey) {
          void appCache.set(normalizedKey, foundProfile, 24 * 60 * 60 * 1000, true);
        }
      }

      const latestConfig = configRef.current;
      const { nextConfig, nextKernelOrigin } = applyProfileToConfig(latestConfig, foundProfile, {
        modelQueryOverride: foundProfile.modelName || latestConfig.modelQuery,
        preserveManualGeometry: true,
        currentKernelOrigin: kernelOriginRef.current,
      });
      setConfig(nextConfig);
      setKernelParamsOrigin(nextKernelOrigin);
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

  const handleSwitchView = (view: ConsoleView) => {
    setActiveView(view);
    requestAnimationFrame(() => {
      document
        .getElementById('console-viewport')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleOpenWorkspaceTab = (tab: WorkspaceHubTab) => {
    setActiveView('provisioning');
    setWorkspaceTab(tab);
    requestAnimationFrame(() => {
      document
        .getElementById('workspace-hub')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleImportFromSheet = (row: ImportedSsdInventoryRow) => {
    setLookupError(null);
    setCatalogHitNotice(null);

    const prev = configRef.current;
    const targetSlug = slugifySsdId(row.modelQuery);
    const catalogMatch = sharedCatalog.find((e) => e.id === targetSlug);
    const presetMatch = NVME_PRESETS.find(
      (p) =>
        slugifySsdId(p.profile.modelName) === targetSlug ||
        slugifySsdId(p.modelQuery) === targetSlug
    );
    const matchedProfile = catalogMatch?.profile ?? presetMatch?.profile ?? null;

    let nextStack = prev.stack;
    let nextRaidLevel = prev.raidLevel;
    if (row.stackSummary) {
      const upper = row.stackSummary.toUpperCase();
      const raidMatch = upper.match(/RAID(10|5|1|0)/);
      if (raidMatch) {
        nextRaidLevel = raidMatch[1] as OptimizerConfig['raidLevel'];
      }
      const hasRaid = upper.includes('RAID');
      const hasLuks = upper.includes('LUKS');
      const hasLvm = upper.includes('LVM');
      nextStack = {
        gptPure: !hasRaid && !hasLuks && !hasLvm,
        raidMdadm: hasRaid,
        luks2: hasLuks,
        lvm: hasLvm,
      };
    }

    const nextLba = row.lbaSize ?? prev.lbaSize;
    const hasImportedKernelParams = Boolean(
      row.optimalIoSizeBytes || row.npwgSectors || row.npwaSectors
    );

    const updatedConfig: OptimizerConfig = {
      ...prev,
      modelQuery: row.modelQuery,
      devicePath: row.devicePath ?? prev.devicePath,
      nominalCapacityGB:
        row.nominalCapacityGB ??
        (matchedProfile ? String(matchedProfile.nominalCapacityGB.value) : prev.nominalCapacityGB),
      exactTotalSectors: row.exactTotalSectors ?? '',
      exactSectorsLbaUnit: row.exactTotalSectors ? nextLba : prev.exactSectorsLbaUnit,
      lbaSize: nextLba,
      opPercent: row.opPercent ?? prev.opPercent,
      filesystem: row.filesystem ?? prev.filesystem,
      stack: nextStack,
      raidLevel: nextRaidLevel,
      optimalIoSizeBytes: row.optimalIoSizeBytes ?? prev.optimalIoSizeBytes,
      npwgSectors: row.npwgSectors ?? prev.npwgSectors,
      npwaSectors: row.npwaSectors ?? prev.npwaSectors,
    };

    if (matchedProfile) {
      setProfile(matchedProfile);
      if (!hasImportedKernelParams) {
        const derived = deriveRecommendedKernelParams(matchedProfile, nextLba);
        updatedConfig.optimalIoSizeBytes = derived.optimalIoSizeBytes;
        updatedConfig.npwgSectors = derived.npwgSectors;
        updatedConfig.npwaSectors = derived.npwaSectors;
        setKernelParamsOrigin('web_datasheet');
      } else {
        setKernelParamsOrigin('manual');
      }
      setLocalAnonCounts(recordLocalAnonAnalysis(matchedProfile.modelName));
    } else if (hasImportedKernelParams) {
      setKernelParamsOrigin('manual');
    }

    setConfig(updatedConfig);
  };

  const totalHistoryCount = historyEntries.length + cloudEntries.length;

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F7F4] dark:bg-[#020D19] text-[#0B1215] dark:text-[#F8F7F4]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#0B1215]/95 backdrop-blur-xs border-b border-[#E2DFD7] dark:border-slate-800">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3 sm:gap-6">
          {/* Zone 1: Single-line brand title */}
          <button
            type="button"
            onClick={() => handleSwitchView('geometry')}
            className="text-sm sm:text-base font-display font-bold tracking-tight text-[#0B1215] dark:text-[#F8F7F4] whitespace-nowrap truncate min-w-0 cursor-pointer"
          >
            NVMe Alignment &amp; Geometry Optimizer
          </button>

          {/* Zone 2: 5 concise single-line themed view switches */}
          <nav
            aria-label="Navegación principal"
            className="hidden lg:flex items-center gap-6 text-sm font-medium h-14"
          >
            {CONSOLE_VIEWS.map((view) => {
              const active = activeView === view.id;
              return (
                <button
                  key={view.id}
                  type="button"
                  onClick={() => handleSwitchView(view.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`h-full inline-flex items-center border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-[#0057FF] text-[#0057FF] dark:text-blue-400 font-semibold'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-[#0B1215] dark:hover:text-[#F8F7F4]'
                  }`}
                >
                  {view.navLabel}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Install PWA + Primary action */}
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton variant="header" />
            <button
              type="button"
              onClick={() => void handleSaveSnapshot()}
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-md bg-[#0057FF] hover:bg-[#0046CC] text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {justSavedSnapshot ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{googleUser ? 'Guardado en nube' : 'Guardado'}</span>
                </>
              ) : (
                <>
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Guardar perfil</span>
                  <span className="sm:hidden">Guardar</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Workspace Utility Sub-Bar: Firebase Auth / Firestore & Workspace Status, History & Theme */}
      <div id="top" className="border-b border-[#E2DFD7] dark:border-slate-800 bg-white dark:bg-[#0B1215]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            {googleUser ? (
              <>
                <span className="font-medium text-[#064E3B] dark:text-emerald-400">
                  {hasDriveToken
                    ? '✓ Cuenta sincronizada (Firestore · Docs · Drive · Sheets · Tasks)'
                    : '✓ Cuenta sincronizada (Firestore)'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[#0B1215] dark:text-[#F8F7F4]">{googleUser.email}</span>
                <button
                  type="button"
                  onClick={() => void handleGlobalSignOut()}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-[#9A0002] dark:hover:text-rose-400 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3 h-3" />
                  <span>Cerrar sesión</span>
                </button>
              </>
            ) : (
              <>
                <span>
                  Inicia sesión con Google para sincronizar perfiles en Firestore y usar Drive, Sheets y Tasks
                </span>
                {authError && <span className="text-[#9A0002] dark:text-rose-400">{authError}</span>}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!googleUser && (
              <GoogleSignInButton
                isLoading={isSigningIn}
                onClick={() => void handleGlobalSignIn()}
              />
            )}

            <button
              type="button"
              onClick={() => setIsHistoryOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-[#F8F7F4] dark:hover:bg-[#101720] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              <span>Historial ({totalHistoryCount})</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-[#F8F7F4] dark:hover:bg-[#101720] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{isDark ? 'Modo claro' : 'Modo oscuro'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Asymmetric Split Console (Golden Ratio φ: 38.2% sidebar / 61.8% results) */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6">
        <div className="flex flex-col lg:flex-row items-start phi-gap">
          {/* Left Control & Parameter Column */}
          <aside className="phi-sidebar">
            <ConfigForm
              config={config}
              profile={profile}
              kernelParamsOrigin={kernelParamsOrigin}
              onKernelParamsOriginChange={setKernelParamsOrigin}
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
                    <div className="bg-white dark:bg-[#0B1215] border border-[#0057FF]/40 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <MessageSquare className="w-4 h-4 text-[#0057FF] dark:text-blue-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#0B1215] dark:text-[#F8F7F4] truncate">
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
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#E2DFD7] dark:border-slate-700 text-[11px] font-medium text-[#0B1215] dark:text-[#F8F7F4] hover:border-[#0057FF] hover:text-[#0057FF] dark:hover:text-blue-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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

          {/* Main Results Viewport (Themed Tabbed Console to Reduce Scroll & Density) */}
          <div id="console-viewport" className="flex-1 min-w-0 w-full phi-stack scroll-mt-20">
            {/* Themed View Switcher Bar + Active SSD Telemetry Strip */}
            <div className="bg-white dark:bg-[#0B1215] border border-[#E2DFD7] dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#E2DFD7] dark:border-slate-800 bg-[#F8F7F4] dark:bg-[#101720] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-semibold text-[#0B1215] dark:text-[#F8F7F4] truncate">
                    {profile.modelName}
                  </span>
                  <span className="text-slate-400" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#0057FF] dark:text-blue-400">
                    A={calc.layers.masterAlignmentMiB} MiB
                  </span>
                  <span className="text-slate-400" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {config.lbaSize === 4096 ? '4Kn' : '512e'} · {config.filesystem.toUpperCase()} · OP {calc.opActualPercent.toFixed(1)}%
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {CONSOLE_VIEWS.find((v) => v.id === activeView)?.subtitle}
                </div>
              </div>

              <div
                role="tablist"
                aria-label="Vistas temáticas de la consola"
                className="flex items-stretch overflow-x-auto divide-x divide-[#E2DFD7] dark:divide-slate-800"
              >
                {CONSOLE_VIEWS.map((view) => {
                  const active = activeView === view.id;
                  return (
                    <button
                      key={view.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveView(view.id)}
                      className={`flex-1 min-w-[130px] px-3.5 py-2.5 text-left transition-colors border-b-2 cursor-pointer ${
                        active
                          ? 'border-[#0057FF] bg-blue-50/40 dark:bg-blue-950/20 text-[#0057FF] dark:text-blue-400'
                          : 'border-transparent text-slate-600 dark:text-slate-400 hover:bg-[#F8F7F4] dark:hover:bg-[#101720] hover:text-[#0B1215] dark:hover:text-[#F8F7F4]'
                      }`}
                    >
                      <div className="text-xs font-semibold whitespace-nowrap">{view.tabLabel}</div>
                    </button>
                  );
                })}
              </div>
            </div>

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

            {/* VIEW 1: Geometría y Particiones GPT */}
            {activeView === 'geometry' && (
              <>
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
              </>
            )}

            {/* VIEW 2: Tuning de Filesystem y Benchmarks fio/iozone */}
            {activeView === 'tuning' && (
              <>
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
                  realFioResult={realFioResult}
                  onRealFioChange={setRealFioResult}
                />
              </>
            )}

            {/* VIEW 3: Auditoría de Discos Reales (lsblk, smart-log, fio) y Comparador 2 SSDs */}
            {activeView === 'audit' && (
              <>
                <LiveDiskAuditWorkbench
                  config={config}
                  profile={profile}
                  calc={calc}
                  realFioResult={realFioResult}
                  onRealFioChange={setRealFioResult}
                  onJumpToBenchmarks={() => handleSwitchView('tuning')}
                />

                <SsdAndConfigComparator
                  configA={config}
                  profileA={profile}
                  calcA={calc}
                  sharedCatalog={sharedCatalog}
                />
              </>
            )}

            {/* VIEW 4: Planificador Multi-Disco para Servidores y Arrays RAID */}
            {activeView === 'raid' && (
              <MultiDiskRaidPlanner config={config} profile={profile} calc={calc} />
            )}

            {/* VIEW 5: Script Bash (udev/sysctl/verificación) y Google Workspace (Docs/Sheets/Tasks) */}
            {activeView === 'provisioning' && (
              <>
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
                  onOpenWorkspaceTab={handleOpenWorkspaceTab}
                />

                <GoogleWorkspaceHub
                  config={config}
                  profile={profile}
                  calc={calc}
                  googleUser={googleUser}
                  hasDriveToken={hasDriveToken}
                  activeTab={workspaceTab}
                  onActiveTabChange={setWorkspaceTab}
                  onAuthChange={(user, hasToken) => {
                    setGoogleUser(user);
                    setHasDriveToken(hasToken);
                  }}
                  onImportFromSheet={handleImportFromSheet}
                />
              </>
            )}
          </div>
        </div>
      </main>

      {/* Quiet minimal footer */}
      <footer className="border-t border-[#E2DFD7] dark:border-slate-800 bg-white dark:bg-[#0B1215]">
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
