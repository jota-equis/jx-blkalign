import { initializeApp, getApps, getApp } from 'firebase/app';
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
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';

export const firebaseApp =
  getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDatabaseId
  ? getFirestore(firebaseApp, firestoreDatabaseId)
  : getFirestore(firebaseApp);

export const auth = getAuth(firebaseApp);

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

/**
 * Ensures the parent /users/{uid} profile document exists (Master Gate prerequisite).
 */
export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const displayName = clampStr(user.displayName, 120, user.email?.split('@')[0] || 'Usuario Linux');
  const email = clampStr(user.email, 160, 'usuario@example.com');

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = snap.data();
      if (data.displayName !== displayName || data.email !== email) {
        await updateDoc(ref, {
          displayName,
          email,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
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
  const stackSummary =
    [
      config.stack.raidMdadm ? `RAID${config.raidLevel}` : null,
      config.stack.luks2 ? 'LUKS2' : null,
      config.stack.lvm ? 'LVM' : null,
    ]
      .filter(Boolean)
      .join('+') || 'GPT';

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
