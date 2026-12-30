import type {
  GeometryCalculationResult,
  OptimizerConfig,
  SsdHardwareProfile,
} from '../types/nvme';
import { throwGoogleWorkspaceApiError } from './workspaceHttp';
import { sanitizeLinuxDevicePath, stripControlChars } from './sanitize';

const TASKS_API_BASE = 'https://tasks.googleapis.com/tasks/v1';
const APP_TASKLISTS_STORAGE_KEY = 'nvme_opt_app_tasklists_v1';

export function getAppOwnedTaskListIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(APP_TASKLISTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function registerAppOwnedTaskList(taskListId: string): void {
  if (!taskListId) return;
  try {
    const ids = getAppOwnedTaskListIds();
    ids.add(taskListId);
    window.localStorage.setItem(APP_TASKLISTS_STORAGE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore storage errors
  }
}

export function isAppOwnedTaskList(taskListId: string, title?: string): boolean {
  if (!taskListId) return false;
  if (getAppOwnedTaskListIds().has(taskListId)) return true;
  if (!title) return false;
  return /^(Despliegue NVMe|Aprovisionamiento NVMe|NVMe)/i.test(title.trim());
}

export interface GoogleTaskList {
  id: string;
  title: string;
  updated?: string;
  createdByApp?: boolean;
}

export interface GoogleTaskItem {
  id: string;
  title: string;
  notes?: string;
  status: 'needsAction' | 'completed';
  due?: string;
  completed?: string;
  updated?: string;
  position?: string;
}

export interface CreateTaskInput {
  title: string;
  notes?: string;
  dueDate?: string; // YYYY-MM-DD
}

export interface NvmeChecklistDraftItem {
  id: string;
  category: 'Verificación' | 'Hardware' | 'Particionado' | 'Stack' | 'Filesystem' | 'Mantenimiento';
  title: string;
  notes: string;
  selected: boolean;
}

async function handleTasksApiError(res: Response, context: string): Promise<never> {
  return throwGoogleWorkspaceApiError(res, 'Google Tasks', context);
}

function toRfc3339DueDate(dateStr?: string): string | undefined {
  if (!dateStr) return undefined;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return undefined;
  return `${trimmed}T00:00:00.000Z`;
}

export async function listTaskLists(accessToken: string): Promise<GoogleTaskList[]> {
  const res = await fetch(`${TASKS_API_BASE}/users/@me/lists?maxResults=100`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    await handleTasksApiError(res, 'Error al cargar las listas de Google Tasks');
  }

  const data = await res.json();
  const items = Array.isArray(data?.items) ? data.items : [];
  return items.map((item: any) => {
    const id = String(item.id ?? '');
    const title = stripControlChars(item.title || 'Sin título', 120);
    return {
      id,
      title,
      updated: typeof item.updated === 'string' ? item.updated : undefined,
      createdByApp: isAppOwnedTaskList(id, title),
    };
  });
}

export async function createTaskList(
  accessToken: string,
  title: string
): Promise<GoogleTaskList> {
  const cleanTitle = stripControlChars(title, 120);
  if (!cleanTitle) {
    throw new Error('El nombre de la lista no puede estar vacío.');
  }

  const res = await fetch(`${TASKS_API_BASE}/users/@me/lists`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title: cleanTitle }),
  });

  if (!res.ok) {
    await handleTasksApiError(res, 'Error al crear la lista en Google Tasks');
  }

  const item = await res.json();
  const id = String(item.id ?? '');
  registerAppOwnedTaskList(id);
  return {
    id,
    title: stripControlChars(item.title || cleanTitle, 120),
    updated: typeof item.updated === 'string' ? item.updated : undefined,
    createdByApp: true,
  };
}

export async function listTasks(
  accessToken: string,
  taskListId: string
): Promise<GoogleTaskItem[]> {
  const safeListId = encodeURIComponent(taskListId);
  const res = await fetch(
    `${TASKS_API_BASE}/lists/${safeListId}/tasks?showCompleted=true&showHidden=true&maxResults=100`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!res.ok) {
    await handleTasksApiError(res, 'Error al cargar las tareas de Google Tasks');
  }

  const data = await res.json();
  const items = Array.isArray(data?.items) ? data.items : [];

  return items
    .filter((item: any) => !item?.deleted)
    .map((item: any) => ({
      id: String(item.id ?? ''),
      title: stripControlChars(item.title || '(Sin título)', 256),
      notes: typeof item.notes === 'string' ? item.notes : undefined,
      status: item.status === 'completed' ? 'completed' : 'needsAction',
      due: typeof item.due === 'string' ? item.due : undefined,
      completed: typeof item.completed === 'string' ? item.completed : undefined,
      updated: typeof item.updated === 'string' ? item.updated : undefined,
      position: typeof item.position === 'string' ? item.position : undefined,
    }));
}

export async function createTask(
  accessToken: string,
  taskListId: string,
  input: CreateTaskInput
): Promise<GoogleTaskItem> {
  const cleanTitle = stripControlChars(input.title, 256);
  if (!cleanTitle) {
    throw new Error('El título de la tarea no puede estar vacío.');
  }

  const body: Record<string, string> = { title: cleanTitle };
  if (input.notes?.trim()) {
    body.notes = input.notes.trim().slice(0, 4096);
  }
  const due = toRfc3339DueDate(input.dueDate);
  if (due) {
    body.due = due;
  }

  const safeListId = encodeURIComponent(taskListId);
  const res = await fetch(`${TASKS_API_BASE}/lists/${safeListId}/tasks`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    await handleTasksApiError(res, 'Error al crear la tarea en Google Tasks');
  }

  const item = await res.json();
  return {
    id: String(item.id ?? ''),
    title: stripControlChars(item.title || cleanTitle, 256),
    notes: typeof item.notes === 'string' ? item.notes : undefined,
    status: item.status === 'completed' ? 'completed' : 'needsAction',
    due: typeof item.due === 'string' ? item.due : undefined,
    completed: typeof item.completed === 'string' ? item.completed : undefined,
    updated: typeof item.updated === 'string' ? item.updated : undefined,
    position: typeof item.position === 'string' ? item.position : undefined,
  };
}

export async function updateTaskStatus(
  accessToken: string,
  taskListId: string,
  taskId: string,
  completed: boolean
): Promise<GoogleTaskItem> {
  const safeListId = encodeURIComponent(taskListId);
  const safeTaskId = encodeURIComponent(taskId);

  const payload = completed
    ? { status: 'completed', completed: new Date().toISOString() }
    : { status: 'needsAction', completed: null };

  const res = await fetch(`${TASKS_API_BASE}/lists/${safeListId}/tasks/${safeTaskId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    await handleTasksApiError(res, 'Error al actualizar el estado de la tarea');
  }

  const item = await res.json();
  return {
    id: String(item.id ?? taskId),
    title: stripControlChars(item.title || '(Sin título)', 256),
    notes: typeof item.notes === 'string' ? item.notes : undefined,
    status: item.status === 'completed' ? 'completed' : 'needsAction',
    due: typeof item.due === 'string' ? item.due : undefined,
    completed: typeof item.completed === 'string' ? item.completed : undefined,
    updated: typeof item.updated === 'string' ? item.updated : undefined,
    position: typeof item.position === 'string' ? item.position : undefined,
  };
}

export async function deleteTask(
  accessToken: string,
  taskListId: string,
  taskId: string
): Promise<void> {
  const safeListId = encodeURIComponent(taskListId);
  const safeTaskId = encodeURIComponent(taskId);

  const res = await fetch(`${TASKS_API_BASE}/lists/${safeListId}/tasks/${safeTaskId}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    await handleTasksApiError(res, 'Error al eliminar la tarea de Google Tasks');
  }
}

export function buildNvmeDeploymentChecklist(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
): NvmeChecklistDraftItem[] {
  const dev = sanitizeLinuxDevicePath(config.devicePath);
  const model = profile.modelName || config.modelQuery || 'NVMe SSD';
  const items: NvmeChecklistDraftItem[] = [];

  items.push({
    id: 'verify-nvme-id-ns',
    category: 'Verificación',
    title: `[${model}] Verificar geometría física y firmware con nvme id-ns -H ${dev}`,
    notes: `Confirmar NSZE (${calc.totalSectors} sectores), LBAF activo (${config.lbaSize} B), NPWG/NPWA y firmware actualizado antes de tocar particiones.`,
    selected: true,
  });

  items.push({
    id: 'backup-dry-run',
    category: 'Verificación',
    title: `[${model}] Ejecutar script en modo --dry-run y confirmar copia de seguridad`,
    notes: `Verificar que ${dev} no contiene volúmenes montados en producción y revisar comandos de sgdisk y mkfs con --dry-run.`,
    selected: true,
  });

  if (config.lbaSize === 4096 && profile.supports4Kn.value) {
    items.push({
      id: 'nvme-format-4kn',
      category: 'Hardware',
      title: `[${model}] Cambiar formato de sector lógico a 4Kn nativo (4096 B)`,
      notes: `Ejecutar "sudo nvme format ${dev} --lbaf=<idx_4kn> --ses=1" (destruye datos) y verificar con nvme id-ns que flbas apunta a 4096 B.`,
      selected: true,
    });
  }

  const partSummary = calc.partitions
    .map((p) => `#${p.index} ${p.name} (${p.mountPoint}): ${p.startSector}..${p.endSector} [${p.typeCode}]`)
    .join(' | ');

  items.push({
    id: 'sgdisk-aligned',
    category: 'Particionado',
    title: `[${model}] Crear tabla GPT y ${calc.partitions.length} particiones alineadas a A=${calc.layers.masterAlignmentMiB} MiB`,
    notes: `Reservar ${config.opPercent}% OP (${calc.opReservedGiB.toFixed(1)} GiB sin asignar al final). Sectores exactos: ${partSummary}`,
    selected: true,
  });

  if (config.stack.raidMdadm) {
    items.push({
      id: 'mdadm-raid',
      category: 'Stack',
      title: `[${model}] Crear array RAID${config.raidLevel} con mdadm (${config.raidDevices} discos · chunk ${calc.layers.raidChunkKiB} KiB)`,
      notes: `Usar metadata 1.2 y comprobar alineación del data-offset con mdadm --examine antes de crear capas superiores.`,
      selected: true,
    });
  }

  if (config.stack.luks2) {
    items.push({
      id: 'luks2-format',
      category: 'Stack',
      title: `[${model}] Inicializar cifrado LUKS2 con payload alineado (${calc.layers.luksPayloadAlignSectors512} sect.)`,
      notes: `Usar --sector-size ${config.lbaSize} y --align-payload=${calc.layers.luksPayloadAlignSectors512}. Evaluar --perf-no_read_workqueue y --perf-no_write_workqueue en NVMe.`,
      selected: true,
    });
  }

  if (config.stack.lvm) {
    items.push({
      id: 'lvm-setup',
      category: 'Stack',
      title: `[${model}] Configurar PV/VG LVM (dataalignment ${calc.layers.lvmDataAlignmentKiB}k · PE ${calc.layers.lvmPhysicalExtentMiB} MiB)`,
      notes: `Verificar con "pvs -o +pe_start" que el inicio de extents respeta el múltiplo de alineación maestra A=${calc.layers.masterAlignmentMiB} MiB.`,
      selected: true,
    });
  }

  items.push({
    id: 'mkfs-aligned',
    category: 'Filesystem',
    title: `[${model}] Formatear ${config.filesystem.toUpperCase()} alineado a página NAND (${profile.pageSizeKiB.value} KiB)`,
    notes: `Aplicar parámetros de stripe/block/ashift generados en Filesystem Studio y verificar con tune2fs/xfs_info/zpool get ashift.`,
    selected: true,
  });

  items.push({
    id: 'fstab-fstrim',
    category: 'Mantenimiento',
    title: `[${model}] Configurar /etc/fstab sin discard continuo y activar fstrim.timer`,
    notes: `Montar con noatime (sin discard síncrono) y ejecutar "sudo systemctl enable --now fstrim.timer" para TRIM periódico semanal.`,
    selected: true,
  });

  items.push({
    id: 'udev-sysctl-nvme',
    category: 'Hardware',
    title: `[${model}] Instalar reglas udev (scheduler=none) y sysctl NVMe persistentes`,
    notes: `Aplicar /etc/udev/rules.d/60-nvme-xtune.rules y /etc/sysctl.d/99-nvme-xtune.conf, luego ejecutar sysctl --system y udevadm control --reload-rules.`,
    selected: true,
  });

  items.push({
    id: 'post-deploy-verify',
    category: 'Verificación',
    title: `[${model}] Ejecutar verificación post-despliegue (lsblk, módulo A, fio y smart-log)`,
    notes: `Confirmar con lsblk que cada inicio de partición es múltiplo exacto de ${calc.layers.masterAlignmentSectors} sectores, contrastar fio real en el simulador y verificar 0 media_errors en nvme smart-log.`,
    selected: true,
  });

  return items;
}
