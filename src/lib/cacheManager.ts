interface CacheEnvelope<T> {
  value: T;
  expiresAt: number;
  storedAt: number;
}

const STORAGE_PREFIX = 'nvme_cache_v1:';
const GZIP_TAG = 'gz1:';
const RAW_TAG = 'raw1:';
const MAX_L1_ENTRIES = 64;

function supportsCompressionStreams(): boolean {
  return (
    typeof CompressionStream === 'function' &&
    typeof DecompressionStream === 'function' &&
    typeof Response === 'function'
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function compressString(plain: string): Promise<string> {
  if (!supportsCompressionStreams() || plain.length < 256) {
    return `${RAW_TAG}${plain}`;
  }
  try {
    const inputStream = new Blob([plain]).stream();
    const compressedStream = inputStream.pipeThrough(new CompressionStream('gzip'));
    const buffer = await new Response(compressedStream).arrayBuffer();
    const encoded = `${GZIP_TAG}${bytesToBase64(new Uint8Array(buffer))}`;
    return encoded.length < plain.length + RAW_TAG.length ? encoded : `${RAW_TAG}${plain}`;
  } catch {
    return `${RAW_TAG}${plain}`;
  }
}

async function decompressString(stored: string): Promise<string | null> {
  if (stored.startsWith(RAW_TAG)) {
    return stored.slice(RAW_TAG.length);
  }
  if (stored.startsWith(GZIP_TAG)) {
    if (!supportsCompressionStreams()) return null;
    try {
      const bytes = base64ToBytes(stored.slice(GZIP_TAG.length));
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const decompressedStream = new Blob([copy.buffer])
        .stream()
        .pipeThrough(new DecompressionStream('gzip'));
      return await new Response(decompressedStream).text();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Strict Singleton multi-level cache:
 * - L1: In-memory LRU map with TTL (instant synchronous reads)
 * - L2: localStorage backed by native gzip CompressionStream (async read/write)
 */
class MultiLevelCacheManager {
  private static instance: MultiLevelCacheManager | null = null;
  private readonly l1 = new Map<string, CacheEnvelope<unknown>>();

  private constructor() {}

  static getInstance(): MultiLevelCacheManager {
    if (!MultiLevelCacheManager.instance) {
      MultiLevelCacheManager.instance = new MultiLevelCacheManager();
    }
    return MultiLevelCacheManager.instance;
  }

  getSyncL1<T>(key: string): T | null {
    const entry = this.l1.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.l1.delete(key);
      return null;
    }
    // Refresh LRU order
    this.l1.delete(key);
    this.l1.set(key, entry);
    return entry.value as T;
  }

  private setL1<T>(key: string, envelope: CacheEnvelope<T>): void {
    if (this.l1.has(key)) {
      this.l1.delete(key);
    } else if (this.l1.size >= MAX_L1_ENTRIES) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey !== undefined) {
        this.l1.delete(oldestKey);
      }
    }
    this.l1.set(key, envelope);
  }

  async get<T>(key: string): Promise<T | null> {
    const l1Hit = this.getSyncL1<T>(key);
    if (l1Hit !== null) return l1Hit;

    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
      if (!raw) return null;
      const jsonText = await decompressString(raw);
      if (!jsonText) {
        localStorage.removeItem(`${STORAGE_PREFIX}${key}`);
        return null;
      }
      const envelope = JSON.parse(jsonText) as CacheEnvelope<T>;
      if (!envelope || typeof envelope.expiresAt !== 'number' || Date.now() > envelope.expiresAt) {
        localStorage.removeItem(`${STORAGE_PREFIX}${key}`);
        return null;
      }
      this.setL1(key, envelope);
      return envelope.value;
    } catch {
      return null;
    }
  }

  async set<T>(key: string, value: T, ttlMs: number, persistL2 = true): Promise<void> {
    const now = Date.now();
    const envelope: CacheEnvelope<T> = {
      value,
      storedAt: now,
      expiresAt: now + Math.max(1000, ttlMs),
    };
    this.setL1(key, envelope);

    if (!persistL2 || typeof localStorage === 'undefined') return;
    try {
      const serialized = await compressString(JSON.stringify(envelope));
      localStorage.setItem(`${STORAGE_PREFIX}${key}`, serialized);
    } catch {
      // Evict stale cache entries on quota pressure and retry once
      this.evictOldestL2Entries(6);
      try {
        const serialized = await compressString(JSON.stringify(envelope));
        localStorage.setItem(`${STORAGE_PREFIX}${key}`, serialized);
      } catch {
        // Ignore storage quota refusal; L1 remains warm
      }
    }
  }

  delete(key: string): void {
    this.l1.delete(key);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(`${STORAGE_PREFIX}${key}`);
      } catch {
        // ignore
      }
    }
  }

  private evictOldestL2Entries(count: number): void {
    if (typeof localStorage === 'undefined') return;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) {
        keys.push(k);
      }
    }
    for (const k of keys.slice(0, count)) {
      try {
        localStorage.removeItem(k);
      } catch {
        // ignore
      }
    }
  }
}

export const appCache = MultiLevelCacheManager.getInstance();
