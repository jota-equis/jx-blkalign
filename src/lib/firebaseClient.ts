import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getToken,
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider,
  type AppCheck,
} from 'firebase/app-check';
import { getAuth, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
import { formatStackSummary, sanitizeHttpUrl, slugifyModel } from './sanitize';

export const firebaseApp =
  getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDatabaseId
  ? getFirestore(firebaseApp, firestoreDatabaseId)
  : getFirestore(firebaseApp);

export const auth = getAuth(firebaseApp);

const recaptchaSiteKey = (
  (import.meta.env?.VITE_RECAPTCHA_SITE_KEY as string | undefined) ||
  (firebaseConfig as { recaptchaSiteKey?: string }).recaptchaSiteKey ||
  ''
).trim();

const recaptchaProviderMode = (
  (import.meta.env?.VITE_RECAPTCHA_PROVIDER as string | undefined) || 'v3'
)
  .trim()
  .toLowerCase();

let appCheckInstance: AppCheck | null = null;
if (typeof window !== 'undefined' && recaptchaSiteKey) {
  try {
    const provider =
      recaptchaProviderMode === 'enterprise'
        ? new ReCaptchaEnterpriseProvider(recaptchaSiteKey)
        : new ReCaptchaV3Provider(recaptchaSiteKey);
    appCheckInstance = initializeAppCheck(firebaseApp, {
      provider,
      isTokenAutoRefreshEnabled: true,
    });
  } catch (error) {
    console.warn('No se pudo inicializar Firebase App Check (modo offline o clave inválida):', error);
    appCheckInstance = null;
  }
}

export const appCheck: AppCheck | null = appCheckInstance;

export async function getAppCheckToken(forceRefresh = false): Promise<string | null> {
  if (!appCheckInstance) return null;
  try {
    const result = await getToken(appCheckInstance, forceRefresh);
    return result?.token || null;
  } catch (error) {
    console.warn('No se pudo obtener el token de Firebase App Check:', error);
    return null;
  }
}

export async function getApiAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const appCheckToken = await getAppCheckToken(false);
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }

  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
    } catch (error) {
      console.warn('No se pudo obtener el ID token de Firebase Auth:', error);
    }
  }

  return headers;
}

// Startup connection validation required by Firebase integration guidelines
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function clampStr(val: string | null | undefined, maxLen: number, fallback = ''): string {
  const clean = (val ?? '').trim();
  const base = clean.length > 0 ? clean : fallback;
  return base.slice(0, maxLen);
}

function safeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
}

function toIsoDate(ts: unknown): string {
  if (ts && typeof ts === 'object' && 'toDate' in ts && typeof (ts as Timestamp).toDate === 'function') {
    return (ts as Timestamp).toDate().toISOString();
  }
  return new Date().toISOString();
}

export interface CloudOptimizationRecord {
  id: string;
  ownerId: string;
  modelName: string;
  devicePath: string;
  lbaSize: 512 | 4096;
  filesystem: 'xfs' | 'ext4' | 'btrfs' | 'f2fs' | 'zfs';
  opPercent: number;
  masterAlignmentMiB: number;
  nandType: string;
  controller: string;
  eraseBlockMiB: number;
  pageSizeKiB: number;
  nandChannels: number;
  planesPerDie: number;
  supports4Kn: boolean;
  hasDram: boolean;
  tbw: number;
  nominalCapacityGB: number;
  exactTotalSectors: string;
  stackSummary: string;
  partitionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CloudBenchmarkRecord {
  id: string;
  ownerId: string;
  modelName: string;
  tool: 'fio' | 'iozone';
  profileId: string;
  profileLabel: string;
  iops4Kn: number;
  iops512e: number;
  throughput4KnMBs: number;
  throughput512eMBs: number;
  latency4KnUs: number;
  latency512eUs: number;
  waf4Kn: number;
  waf512e: number;
  createdAt: string;
}

export interface CloudChatMessageRecord {
  id: string;
  ownerId: string;
  role: 'user' | 'model';
  text: string;
  modelContext: string;
  createdAt: string;
}

const inFlightProfileEnsures = new Map<string, Promise<void>>();
const syncedProfileSignatures = new Map<string, string>();

export function clearUserProfileSyncCache(uid?: string): void {
  if (uid) {
    syncedProfileSignatures.delete(uid);
    inFlightProfileEnsures.delete(uid);
  } else {
    syncedProfileSignatures.clear();
    inFlightProfileEnsures.clear();
  }
}

/**
 * Ensures the parent /users/{uid} profile document exists (Master Gate prerequisite).
 * Deduplicates concurrent calls and uses a transaction so parallel sign-in hooks never
 * race into a second setDoc() that would violate immutable createdAt on update.
 */
export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const displayName = clampStr(user.displayName, 120, user.email?.split('@')[0] || 'Usuario Linux');
  const email = clampStr(user.email, 160, 'usuario@example.com');
  const signature = `${user.uid}|${displayName}|${email}`;

  if (syncedProfileSignatures.get(user.uid) === signature) {
    return;
  }

  const existingPromise = inFlightProfileEnsures.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const ref = doc(db, 'users', user.uid);
  const promise = (async () => {
    let currentOp: OperationType = OperationType.GET;
    try {
      await runTransaction(db, async (tx) => {
        currentOp = OperationType.GET;
        const snap = await tx.get(ref);
        if (!snap.exists()) {
          currentOp = OperationType.CREATE;
          tx.set(ref, {
            uid: user.uid,
            displayName,
            email,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const data = snap.data();
          if (data.displayName !== displayName || data.email !== email) {
            currentOp = OperationType.UPDATE;
            tx.update(ref, {
              displayName,
              email,
              updatedAt: serverTimestamp(),
            });
          }
        }
      });
      syncedProfileSignatures.set(user.uid, signature);
    } catch (error) {
      syncedProfileSignatures.delete(user.uid);
      handleFirestoreError(error, currentOp, path);
    } finally {
      inFlightProfileEnsures.delete(user.uid);
    }
  })();

  inFlightProfileEnsures.set(user.uid, promise);
  return promise;
}

export async function saveOptimizationToCloud(
  user: User,
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
): Promise<string> {
  await ensureUserProfile(user);
  const optId = safeDocId('opt');
  const path = `users/${user.uid}/optimizations/${optId}`;
  const stackSummary = formatStackSummary({
    raid: config.stack.raidMdadm,
    raidLevel: config.raidLevel,
    luks2: config.stack.luks2,
    lvm: config.stack.lvm,
  });

  try {
    await setDoc(doc(db, 'users', user.uid, 'optimizations', optId), {
      ownerId: user.uid,
      modelName: clampStr(profile.modelName, 140, 'NVMe SSD'),
      devicePath: clampStr(config.devicePath, 64, '/dev/nvme0n1'),
      lbaSize: config.lbaSize === 512 ? 512 : 4096,
      filesystem: config.filesystem,
      opPercent: Math.min(20, Math.max(0, Number(config.opPercent) || 0)),
      masterAlignmentMiB: Math.min(64, Math.max(1, Number(calc.layers.masterAlignmentMiB) || 8)),
      nandType: clampStr(profile.nandType.value, 20, 'TLC'),
      controller: clampStr(profile.controller.value, 120, 'NVMe Controller'),
      eraseBlockMiB: Math.min(64, Math.max(1, Number(profile.eraseBlockMiB.value) || 8)),
      pageSizeKiB: Math.min(64, Math.max(4, Number(profile.pageSizeKiB.value) || 16)),
      nandChannels: Math.min(32, Math.max(1, Number(profile.nandChannels.value) || 8)),
      planesPerDie: Math.min(16, Math.max(1, Number(profile.planesPerDie.value) || 4)),
      supports4Kn: Boolean(profile.supports4Kn.value),
      hasDram: Boolean(profile.hasDram.value),
      tbw: Math.min(1000000, Math.max(0, Number(profile.tbw.value) || 600)),
      nominalCapacityGB: Math.min(
        100000,
        Math.max(1, Number(config.nominalCapacityGB || profile.nominalCapacityGB.value) || 1000)
      ),
      exactTotalSectors: clampStr(config.exactTotalSectors, 32, ''),
      stackSummary: clampStr(stackSummary, 64, 'GPT'),
      partitionCount: Math.min(32, Math.max(1, config.partitions.length)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return optId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToCloudOptimizations(
  uid: string,
  onData: (records: CloudOptimizationRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = `users/${uid}/optimizations`;
  const q = query(
    collection(db, 'users', uid, 'optimizations'),
    where('ownerId', '==', uid),
    limit(25)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list: CloudOptimizationRecord[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? uid),
          modelName: String(data.modelName ?? 'NVMe SSD'),
          devicePath: String(data.devicePath ?? '/dev/nvme0n1'),
          lbaSize: data.lbaSize === 512 ? 512 : 4096,
          filesystem: (data.filesystem ?? 'xfs') as CloudOptimizationRecord['filesystem'],
          opPercent: Number(data.opPercent ?? 10),
          masterAlignmentMiB: Number(data.masterAlignmentMiB ?? 8),
          nandType: String(data.nandType ?? 'TLC'),
          controller: String(data.controller ?? 'NVMe Controller'),
          eraseBlockMiB: Number(data.eraseBlockMiB ?? 8),
          pageSizeKiB: Number(data.pageSizeKiB ?? 16),
          nandChannels: Number(data.nandChannels ?? 8),
          planesPerDie: Number(data.planesPerDie ?? 4),
          supports4Kn: Boolean(data.supports4Kn),
          hasDram: Boolean(data.hasDram),
          tbw: Number(data.tbw ?? 600),
          nominalCapacityGB: Number(data.nominalCapacityGB ?? 1000),
          exactTotalSectors: String(data.exactTotalSectors ?? ''),
          stackSummary: String(data.stackSummary ?? 'GPT'),
          partitionCount: Number(data.partitionCount ?? 4),
          createdAt: toIsoDate(data.createdAt),
          updatedAt: toIsoDate(data.updatedAt),
        };
      });
      list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export async function deleteCloudOptimization(uid: string, optId: string): Promise<void> {
  const path = `users/${uid}/optimizations/${optId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'optimizations', optId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveBenchmarkToCloud(
  user: User,
  payload: Omit<CloudBenchmarkRecord, 'id' | 'ownerId' | 'createdAt'>
): Promise<string> {
  await ensureUserProfile(user);
  const benchId = safeDocId('bench');
  const path = `users/${user.uid}/benchmarks/${benchId}`;

  try {
    await setDoc(doc(db, 'users', user.uid, 'benchmarks', benchId), {
      ownerId: user.uid,
      modelName: clampStr(payload.modelName, 140, 'NVMe SSD'),
      tool: payload.tool === 'iozone' ? 'iozone' : 'fio',
      profileId: clampStr(payload.profileId.replace(/[^a-zA-Z0-9_-]/g, '_'), 48, 'default'),
      profileLabel: clampStr(payload.profileLabel, 100, 'Benchmark'),
      iops4Kn: Math.max(0, Math.round(payload.iops4Kn)),
      iops512e: Math.max(0, Math.round(payload.iops512e)),
      throughput4KnMBs: Math.max(0, Number(payload.throughput4KnMBs.toFixed(1))),
      throughput512eMBs: Math.max(0, Number(payload.throughput512eMBs.toFixed(1))),
      latency4KnUs: Math.max(0, Number(payload.latency4KnUs.toFixed(1))),
      latency512eUs: Math.max(0, Number(payload.latency512eUs.toFixed(1))),
      waf4Kn: Math.max(1, Number(payload.waf4Kn.toFixed(2))),
      waf512e: Math.max(1, Number(payload.waf512e.toFixed(2))),
      createdAt: serverTimestamp(),
    });
    return benchId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadCloudBenchmarks(uid: string): Promise<CloudBenchmarkRecord[]> {
  const path = `users/${uid}/benchmarks`;
  try {
    const q = query(
      collection(db, 'users', uid, 'benchmarks'),
      where('ownerId', '==', uid),
      limit(20)
    );
    const snap = await getDocs(q);
    const list: CloudBenchmarkRecord[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        modelName: String(data.modelName ?? 'NVMe SSD'),
        tool: data.tool === 'iozone' ? 'iozone' : 'fio',
        profileId: String(data.profileId ?? 'default'),
        profileLabel: String(data.profileLabel ?? 'Benchmark'),
        iops4Kn: Number(data.iops4Kn ?? 0),
        iops512e: Number(data.iops512e ?? 0),
        throughput4KnMBs: Number(data.throughput4KnMBs ?? 0),
        throughput512eMBs: Number(data.throughput512eMBs ?? 0),
        latency4KnUs: Number(data.latency4KnUs ?? 0),
        latency512eUs: Number(data.latency512eUs ?? 0),
        waf4Kn: Number(data.waf4Kn ?? 1),
        waf512e: Number(data.waf512e ?? 1),
        createdAt: toIsoDate(data.createdAt),
      };
    });
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteCloudBenchmark(uid: string, benchId: string): Promise<void> {
  const path = `users/${uid}/benchmarks/${benchId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'benchmarks', benchId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveChatMessageToCloud(
  user: User,
  role: 'user' | 'model',
  text: string,
  modelContext: string
): Promise<string> {
  await ensureUserProfile(user);
  const messageId = safeDocId('msg');
  const path = `users/${user.uid}/chatMessages/${messageId}`;
  try {
    await setDoc(doc(db, 'users', user.uid, 'chatMessages', messageId), {
      ownerId: user.uid,
      role,
      text: clampStr(text, 8000, '.'),
      modelContext: clampStr(modelContext, 140, ''),
      createdAt: serverTimestamp(),
    });
    return messageId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadCloudChatMessages(uid: string): Promise<CloudChatMessageRecord[]> {
  const path = `users/${uid}/chatMessages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'chatMessages'),
      where('ownerId', '==', uid),
      limit(40)
    );
    const snap = await getDocs(q);
    const list: CloudChatMessageRecord[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? uid),
        role: data.role === 'model' ? 'model' : 'user',
        text: String(data.text ?? ''),
        modelContext: String(data.modelContext ?? ''),
        createdAt: toIsoDate(data.createdAt),
      };
    });
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function clearCloudChatMessages(uid: string): Promise<void> {
  const path = `users/${uid}/chatMessages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'chatMessages'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    await Promise.all(
      snap.docs.map((d) => deleteDoc(doc(db, 'users', uid, 'chatMessages', d.id)))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// -----------------------------------------------------------------------------
// Shared Public SSD Catalog (/ssdCatalog/{ssdId}) — Cross-User Autocomplete
// -----------------------------------------------------------------------------
export interface CloudSsdCatalogEntry {
  id: string;
  modelName: string;
  searchName: string;
  analysisCount: number;
  updatedAt: string;
  profile: SsdHardwareProfile;
}

export function slugifySsdId(raw: string): string {
  const slug = slugifyModel(raw, 120);
  return slug.length >= 2 ? slug : 'nvme-ssd';
}

function normalizeCatalogNandType(raw: unknown): SsdHardwareProfile['nandType']['value'] {
  const s = String(raw || '').toUpperCase();
  if (s === 'SLC' || s === 'MLC' || s === 'TLC' || s === 'QLC') return s;
  return 'TLC';
}

function buildWarningsFromProfileData(
  nandType: SsdHardwareProfile['nandType']['value'],
  hasDram: boolean,
  supports4Kn: boolean
): SsdHardwareProfile['warnings'] {
  const warnings: SsdHardwareProfile['warnings'] = [];
  if (nandType === 'QLC') {
    warnings.push({
      severity: 'critical',
      title: 'Memoria QLC detectada (alto WAF potencial)',
      detail:
        'Las celdas QLC (4 bits/celda) presentan menor resistencia P/E y mayor latencia fuera de la caché pSLC. Se recomienda un Over-Provisioning mínimo del 15%–20%, evitar discard síncrono y alinear estrictamente al Superblock.',
    });
  }
  if (!hasDram) {
    warnings.push({
      severity: 'warning',
      title: 'Arquitectura DRAM-less / HMB',
      detail:
        'Sin caché DRAM dedicada, las escrituras aleatorias intensivas generan más tráfico en la tabla FTL (Host Memory Buffer). Mantén OP >= 10% y asegúrate de que el kernel Linux tenga HMB habilitado.',
    });
  }
  if (!supports4Kn) {
    warnings.push({
      severity: 'warning',
      title: 'Sin soporte confirmado de formato nativo 4Kn',
      detail:
        'Esta unidad puede no exponer un LBA Format (lbaf) de 4096 B en nvme id-ns. Verifica con "nvme id-ns -H" antes de ejecutar nvme format.',
    });
  }
  warnings.push({
    severity: 'info',
    title: 'Perfil cargado desde la BBDD compartida',
    detail:
      'Datos recuperados de una consulta previa verificada en la base de datos compartida (sin nueva búsqueda web). Puedes pulsar "Actualizar desde la web" si deseas volver a consultar las especificaciones.',
  });
  return warnings;
}

function docDataToCatalogEntry(id: string, data: Record<string, any>): CloudSsdCatalogEntry {
  const nandType = normalizeCatalogNandType(data.nandType);
  const hasDram = Boolean(data.hasDram);
  const supports4Kn = Boolean(data.supports4Kn);
  const updatedAt = toIsoDate(data.updatedAt);
  const sourceTitle = String(data.sourceTitle ?? '').trim();
  const safeSourceUri = sanitizeHttpUrl(data.sourceUri, 300);
  const sources = safeSourceUri
    ? [{ title: sourceTitle || safeSourceUri, uri: safeSourceUri }]
    : [];

  const profile: SsdHardwareProfile = {
    modelName: String(data.modelName ?? id),
    controller: {
      value: String(data.controller ?? 'Controladora NVMe'),
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
      note: 'Recuperado de BBDD compartida',
    },
    nandChannels: {
      value: Math.min(32, Math.max(1, Number(data.nandChannels ?? 8))),
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    nandType: {
      value: nandType,
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    nandVendor: {
      value: String(data.nandVendor ?? 'Fabricante NAND 3D'),
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    nandLayers: {
      value: String(data.nandLayers ?? '176-layer 3D NAND'),
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    dieDensityGb: {
      value: Math.max(1, Number(data.dieDensityGb ?? 512)),
      status: 'estimated',
    },
    supports4Kn: {
      value: supports4Kn,
      status: data.supports4KnStatus === 'verified' ? 'verified' : 'estimated',
    },
    pageSizeKiB: {
      value: Math.min(64, Math.max(4, Number(data.pageSizeKiB ?? 16))),
      status: 'estimated',
    },
    planesPerDie: {
      value: Math.min(16, Math.max(1, Number(data.planesPerDie ?? 4))),
      status: 'estimated',
    },
    eraseBlockMiB: {
      value: Math.min(64, Math.max(1, Number(data.eraseBlockMiB ?? 8))),
      status: 'estimated',
    },
    hasDram: {
      value: hasDram,
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    dramSizeMB: {
      value: String(data.dramSizeMB ?? (hasDram ? '1024 MB DDR4' : 'HMB (DRAM-less)')),
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    tbw: {
      value: Math.max(0, Number(data.tbw ?? 600)),
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    nominalCapacityGB: {
      value: Math.max(1, Number(data.nominalCapacityGB ?? 1000)),
      status: 'verified',
    },
    defaultTotalSectors512: {
      value: String(data.defaultTotalSectors512 ?? '1953525168'),
      status: 'estimated',
    },
    interfaceSpec: {
      value: String(data.interfaceSpec ?? 'PCIe 4.0 x4, NVMe'),
      status: data.controllerStatus === 'verified' ? 'verified' : 'estimated',
    },
    wafExpectation: String(
      data.wafExpectation ??
        'WAF esperado ~1.1x–1.4x con alineación a Superblock y 10% OP estático.'
    ),
    warnings: buildWarningsFromProfileData(nandType, hasDram, supports4Kn),
    sources,
    lookedUpAt: updatedAt,
  };

  return {
    id,
    modelName: profile.modelName,
    searchName: String(data.searchName ?? profile.modelName.toLowerCase()),
    analysisCount: Math.max(1, Math.round(Number(data.analysisCount ?? 1))),
    updatedAt,
    profile,
  };
}

export async function loadSharedSsdCatalog(): Promise<CloudSsdCatalogEntry[]> {
  try {
    const q = query(
      collection(db, 'ssdCatalog'),
      where('visibility', '==', 'public'),
      limit(60)
    );
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => docDataToCatalogEntry(d.id, d.data()));
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list;
  } catch (error) {
    console.warn('No se pudo cargar el catálogo compartido de SSDs:', error);
    return [];
  }
}

export async function findSsdInSharedCatalogByModel(
  modelQuery: string
): Promise<CloudSsdCatalogEntry | null> {
  const ssdId = slugifySsdId(modelQuery);
  try {
    const snap = await getDoc(doc(db, 'ssdCatalog', ssdId));
    if (!snap.exists()) return null;
    return docDataToCatalogEntry(snap.id, snap.data());
  } catch {
    return null;
  }
}

export async function saveSsdToSharedCatalog(
  user: User,
  profile: SsdHardwareProfile
): Promise<CloudSsdCatalogEntry | null> {
  await ensureUserProfile(user);
  const modelName = clampStr(profile.modelName, 140, 'NVMe SSD');
  if (modelName.length < 2) return null;

  const ssdId = slugifySsdId(modelName);
  const path = `ssdCatalog/${ssdId}`;
  const ref = doc(db, 'ssdCatalog', ssdId);

  const firstSource = profile.sources?.[0];
  const basePayload = {
    modelName,
    searchName: clampStr(modelName.toLowerCase(), 140, 'nvme ssd'),
    controller: clampStr(profile.controller.value, 120, 'Controladora NVMe'),
    controllerStatus: profile.controller.status === 'verified' ? 'verified' : 'estimated',
    nandChannels: Math.min(32, Math.max(1, Math.round(Number(profile.nandChannels.value) || 8))),
    nandType: normalizeCatalogNandType(profile.nandType.value),
    nandVendor: clampStr(profile.nandVendor.value, 64, 'Fabricante NAND'),
    nandLayers: clampStr(profile.nandLayers.value, 80, '3D NAND'),
    dieDensityGb: Math.min(32768, Math.max(1, Math.round(Number(profile.dieDensityGb.value) || 512))),
    supports4Kn: Boolean(profile.supports4Kn.value),
    supports4KnStatus: profile.supports4Kn.status === 'verified' ? 'verified' : 'estimated',
    pageSizeKiB: Math.min(64, Math.max(4, Math.round(Number(profile.pageSizeKiB.value) || 16))),
    planesPerDie: Math.min(16, Math.max(1, Math.round(Number(profile.planesPerDie.value) || 4))),
    eraseBlockMiB: Math.min(64, Math.max(1, Math.round(Number(profile.eraseBlockMiB.value) || 8))),
    hasDram: Boolean(profile.hasDram.value),
    dramSizeMB: clampStr(profile.dramSizeMB.value, 64, profile.hasDram.value ? '1024 MB' : 'HMB (DRAM-less)'),
    tbw: Math.min(1000000, Math.max(0, Math.round(Number(profile.tbw.value) || 600))),
    nominalCapacityGB: Math.min(
      100000,
      Math.max(1, Math.round(Number(profile.nominalCapacityGB.value) || 1000))
    ),
    defaultTotalSectors512: clampStr(profile.defaultTotalSectors512.value, 32, '1953525168'),
    interfaceSpec: clampStr(profile.interfaceSpec.value, 80, 'PCIe 4.0 x4, NVMe'),
    wafExpectation: clampStr(
      profile.wafExpectation,
      500,
      'WAF esperado ~1.1x–1.4x con alineación a Superblock y 10% OP estático.'
    ),
    sourceTitle: clampStr(firstSource?.title, 160, ''),
    sourceUri: clampStr(sanitizeHttpUrl(firstSource?.uri, 300), 300, ''),
  };

  let currentOp: OperationType = OperationType.GET;
  try {
    let nextCount = 1;
    await runTransaction(db, async (tx) => {
      currentOp = OperationType.GET;
      const existingSnap = await tx.get(ref);
      if (!existingSnap.exists()) {
        currentOp = OperationType.CREATE;
        nextCount = 1;
        tx.set(ref, {
          visibility: 'public',
          contributedByUid: user.uid,
          ...basePayload,
          analysisCount: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const existingData = existingSnap.data();
        const prevCount =
          typeof existingData?.analysisCount === 'number' ? existingData.analysisCount : null;
        currentOp = OperationType.UPDATE;
        if (existingData?.contributedByUid === user.uid) {
          nextCount = prevCount !== null ? prevCount + 1 : 1;
          tx.update(ref, {
            ...basePayload,
            analysisCount: nextCount,
            updatedAt: serverTimestamp(),
          });
        } else {
          // Action 2: Increment only the anonymous analysis counter by +1
          nextCount = prevCount !== null ? prevCount + 1 : 2;
          tx.update(ref, {
            analysisCount: nextCount,
            updatedAt: serverTimestamp(),
          });
        }
      }
    });
    return {
      id: ssdId,
      modelName,
      searchName: basePayload.searchName,
      analysisCount: nextCount,
      updatedAt: new Date().toISOString(),
      profile,
    };
  } catch (error) {
    handleFirestoreError(error, currentOp, path);
  }
}

export async function incrementCatalogAnalysisCount(
  user: User,
  ssdId: string
): Promise<number | null> {
  await ensureUserProfile(user);
  const safeId = slugifySsdId(ssdId);
  const ref = doc(db, 'ssdCatalog', safeId);
  try {
    let nextCount: number | null = null;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        nextCount = null;
        return;
      }
      const data = snap.data();
      const prevCount = typeof data?.analysisCount === 'number' ? data.analysisCount : null;
      nextCount = prevCount !== null ? prevCount + 1 : 2;
      tx.update(ref, {
        analysisCount: nextCount,
        updatedAt: serverTimestamp(),
      });
    });
    return nextCount;
  } catch {
    return null;
  }
}


