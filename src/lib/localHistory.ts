import type { OptimizerConfig, SavedOptimization, SsdHardwareProfile } from '../types/nvme';

const STORAGE_KEY = 'nvme_align_optimizer_history_v1';
const MAX_ITEMS = 25;

const VALID_FS = new Set(['xfs', 'ext4', 'btrfs', 'f2fs', 'zfs']);

function isValidHistoryEntry(item: unknown): item is SavedOptimization {
  if (!item || typeof item !== 'object') return false;
  const e = item as Record<string, unknown>;
  if (typeof e.id !== 'string' || !e.id.trim() || typeof e.timestamp !== 'string') return false;

  const cfg = e.config as Record<string, unknown> | undefined;
  const prof = e.profile as Record<string, unknown> | undefined;
  if (!cfg || typeof cfg !== 'object' || !prof || typeof prof !== 'object') return false;

  if (
    typeof prof.modelName !== 'string' ||
    !prof.modelName.trim() ||
    !prof.controller ||
    typeof prof.controller !== 'object' ||
    !prof.nandType ||
    typeof prof.nandType !== 'object'
  ) {
    return false;
  }

  if (
    (cfg.lbaSize !== 4096 && cfg.lbaSize !== 512) ||
    typeof cfg.filesystem !== 'string' ||
    !VALID_FS.has(cfg.filesystem) ||
    !Array.isArray(cfg.partitions) ||
    !cfg.stack ||
    typeof cfg.stack !== 'object'
  ) {
    return false;
  }

  return true;
}

export function loadHistory(): SavedOptimization[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidHistoryEntry).slice(0, MAX_ITEMS);
  } catch {
    return [];
  }
}

export function saveHistoryEntry(
  config: OptimizerConfig,
  profile: SsdHardwareProfile
): SavedOptimization[] {
  const existing = loadHistory();
  const entry: SavedOptimization = {
    id: `opt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    config: structuredClone(config),
    profile: structuredClone(profile),
  };

  // Deduplicate exact same model + LBA + OP + filesystem if saved within the last minute
  const filtered = existing.filter((item) => {
    const sameModel = item.profile.modelName === profile.modelName;
    const sameKey =
      item.config.lbaSize === config.lbaSize &&
      item.config.opPercent === config.opPercent &&
      item.config.filesystem === config.filesystem &&
      item.config.exactTotalSectors === config.exactTotalSectors;
    const isVeryRecent =
      Date.now() - new Date(item.timestamp).getTime() < 60_000;
    return !(sameModel && sameKey && isVeryRecent);
  });

  const next = [entry, ...filtered].slice(0, MAX_ITEMS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
  return next;
}

export function deleteHistoryEntry(id: string): SavedOptimization[] {
  const next = loadHistory().filter((item) => item.id !== id);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
  return next;
}

export function clearAllHistory(): SavedOptimization[] {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  return [];
}
