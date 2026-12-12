import type { OptimizerConfig, SavedOptimization, SsdHardwareProfile } from '../types/nvme';

const STORAGE_KEY = 'nvme_align_optimizer_history_v1';
const MAX_ITEMS = 25;

export function loadHistory(): SavedOptimization[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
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
