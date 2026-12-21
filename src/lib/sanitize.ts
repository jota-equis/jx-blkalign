const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const SAFE_DEVICE_PATH_RE = /^\/dev\/[a-zA-Z0-9._/@-]+$/;
const SAFE_MOUNT_POINT_RE = /^\/[a-zA-Z0-9._/@-]*$/;

export function stripControlChars(raw: unknown, maxLen = 256): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLen);
}

/**
 * Normaliza un texto a un identificador URL/ID/archivo seguro (ASCII minúsculas y guiones).
 */
export function slugifyModel(raw: unknown, maxLen = 64): string {
  const cleaned = typeof raw === 'string' ? raw : '';
  const slug = cleaned
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return slug || 'ssd-generico';
}

/**
 * Sanitiza una ruta de dispositivo de bloque Linux para interpolarla de forma segura
 * en scripts Bash, comandos `mkfs`, `nvme`, `fio`, etc.
 */
export function sanitizeLinuxDevicePath(
  raw: unknown,
  fallback = '/dev/nvme0n1'
): string {
  const cleaned = stripControlChars(raw, 128).replace(/\s+/g, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('//')) {
    return fallback;
  }
  if (!SAFE_DEVICE_PATH_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

/**
 * Resuelve el nodo de partición estándar Linux (nvme0n1p1, mmcblk0p1, loop0p1 vs sda1).
 */
export function getPartitionNode(devicePath: string, index: number): string {
  const safeDev = sanitizeLinuxDevicePath(devicePath);
  const safeIndex = clampFiniteInt(index, 1, 128, 1);
  if (/(nvme\d+n\d+|mmcblk\d+|loop\d+)$/i.test(safeDev) || /\d$/.test(safeDev)) {
    return `${safeDev}p${safeIndex}`;
  }
  return `${safeDev}${safeIndex}`;
}

/**
 * Sanitiza un punto de montaje POSIX eliminando metacaracteres de shell, saltos de línea y traversal.
 */
export function sanitizeMountPoint(raw: unknown, fallback = '/mnt/nvme'): string {
  const cleaned = stripControlChars(raw, 128).replace(/\s+/g, '');
  if (!cleaned) return fallback;
  const normalized = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  const collapsed = normalized.replace(/\/{2,}/g, '/');
  if (collapsed.includes('..') || !SAFE_MOUNT_POINT_RE.test(collapsed)) {
    return fallback;
  }
  return collapsed.length > 1 && collapsed.endsWith('/')
    ? collapsed.slice(0, -1)
    : collapsed;
}

/**
 * Sanitiza nombres de etiquetas GPT/FS, VG, LV, zpool, mapper LUKS o arrays MD.
 */
export function sanitizeSafeIdentifier(
  raw: unknown,
  maxLen = 32,
  fallback = 'part'
): string {
  const cleaned = typeof raw === 'string' ? raw : '';
  const safe = cleaned
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
  return safe || fallback;
}

/**
 * Sanitiza texto destinado a comentarios `# ...` o bloques heredoc de Bash.
 * Impide inyección de saltos de línea o cierre prematuro de delimitadores EOF.
 */
export function sanitizeShellComment(raw: unknown, maxLen = 160): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/[`$]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Valida estrictamente URLs externas (solo `http:` y `https:`) bloqueando `javascript:`, `data:`, etc.
 */
export function sanitizeHttpUrl(raw: unknown, maxLen = 1024): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = stripControlChars(raw, maxLen);
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Escapa caracteres especiales HTML (incluyendo comilla simple) para exportación segura.
 */
export function escapeHtml(str: unknown): string {
  const s = typeof str === 'string' ? str : String(str ?? '');
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Convierte a entero finito acotado en `[min, max]`, devolviendo `fallback` ante NaN/Infinity.
 */
export function clampFiniteInt(
  raw: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Formatea un resumen legible del stack de capas activo (RAID / LUKS2 / LVM / GPT).
 */
export function formatStackSummary(stack: {
  raid: boolean;
  raidLevel?: string;
  luks2: boolean;
  lvm: boolean;
}): string {
  const layers: string[] = [];
  if (stack.raid) layers.push(`RAID${stack.raidLevel ?? '0'}`);
  if (stack.luks2) layers.push('LUKS2');
  if (stack.lvm) layers.push('LVM');
  return layers.length > 0 ? layers.join('+') : 'GPT';
}
