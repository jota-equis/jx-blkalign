import type {
  CpuProfile,
  FilesystemTuningConfig,
  FilesystemType,
  LayerParameters,
  OptimizerConfig,
  SsdHardwareProfile,
  StackOrder,
  XtuneProfile,
} from '../types/nvme';
import {
  clampFiniteInt,
  getPartitionNode,
  sanitizeLinuxDevicePath,
  sanitizeMountPoint,
  sanitizeSafeIdentifier,
  sanitizeShellComment,
} from './sanitize';

export interface ParameterLegend {
  functionality: string;
  effect: string;
  range?: string;
  dependsOn?: string;
  tuningCriteria?: string;
}

export interface TuningParameterDef {
  id: string;
  scope: 'fs' | 'raid' | 'lvm' | 'luks2';
  flagLabel: string;
  title: string;
  recommended: boolean;
  inputType: 'boolean' | 'number' | 'select' | 'text';
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
  defaultValue: string;
  mutuallyExclusiveWith?: string[];
  legend: ParameterLegend;
  formatPreview: (val: string) => string;
}

export interface StackPipelineStep {
  id: 'gpt' | 'raid' | 'lvm' | 'luks2' | 'fs';
  orderIndex: number;
  label: string;
  deviceExample: string;
  alignmentKey: string;
  alignmentValue: string;
  relationNote: string;
}

export interface SibaritasItem {
  id: string;
  category: 'Chequeos e Intervalos' | 'CRCs y Hardware (CPU)' | 'Inodos y Estructura' | 'Metadatos Externos' | 'Auditoría Post-Creación';
  title: string;
  summary: string;
  hardwareNote: string;
  command: string;
  caution?: string;
}

export interface SysctlParamItem {
  key: string;
  value: string;
  shortDesc: string;
  hoverDetail: string;
  range: string;
}

export interface DaemonToolRecommendation {
  id: string;
  name: string;
  pkg: string;
  relevance: 'Esencial NVMe' | 'Recomendado servidor' | 'Solo SATA/SAS o híbrido';
  summary: string;
  nvmeNote: string;
  snippet: string;
}

export const DEFAULT_TUNING_CONFIG: FilesystemTuningConfig = {
  stackOrder: 'raid-lvm-luks-fs',
  cpuProfile: 'x86_modern',
  xtuneProfile: 'low_latency',
  enabledParams: {},
  paramValues: {},
  includeSibaritasInScript: false,
  includeXtuneInScript: false,
};

export function resolveTuningConfig(config: OptimizerConfig): FilesystemTuningConfig {
  return {
    ...DEFAULT_TUNING_CONFIG,
    ...(config.tuning ?? {}),
    enabledParams: { ...(config.tuning?.enabledParams ?? {}) },
    paramValues: { ...(config.tuning?.paramValues ?? {}) },
  };
}

/**
 * Generates the full catalog of recommended (default ON) and optional (default OFF)
 * parameters for the selected filesystem, plus active RAID / LVM / LUKS2 layer parameters.
 */
export function getFilesystemParameterCatalog(
  fs: FilesystemType,
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  layers: LayerParameters
): TuningParameterDef[] {
  const tuning = resolveTuningConfig(config);
  const largestDataPartGiB = Math.max(
    16,
    ...config.partitions
      .filter((p) => !p.isEfi)
      .map((p) => (p.unit === 'GiB' ? p.sizeValue : p.unit === 'MiB' ? p.sizeValue / 1024 : 512))
  );
  const defaultAgCount = Math.max(4, Math.min(32, Math.round(largestDataPartGiB / 64) || 4));
  const defaultAgSizeMiB = Math.max(
    1024,
    Math.min(65536, Math.round((largestDataPartGiB * 1024) / defaultAgCount / layers.masterAlignmentMiB) * layers.masterAlignmentMiB)
  );
  const defaultSuKiB = Math.max(4, Math.round(layers.xfsSuBytes / 1024));
  const preferredCsum =
    tuning.cpuProfile === 'low_power' ? 'crc32c' : tuning.cpuProfile === 'arm64_server' ? 'crc32c' : 'xxhash';

  const fsParams: TuningParameterDef[] = [];

  if (fs === 'xfs') {
    fsParams.push(
      {
        id: 'xfs_bsize',
        scope: 'fs',
        flagLabel: '-b size=',
        title: 'Tamaño de bloque FS',
        recommended: true,
        inputType: 'select',
        options: [
          { value: '4096', label: '4096 B (4 KiB · Óptimo Linux)' },
          { value: '2048', label: '2048 B' },
          { value: '1024', label: '1024 B' },
        ],
        defaultValue: String(layers.xfsBlockSize),
        legend: {
          functionality: 'Define la unidad mínima de asignación de datos en XFS.',
          effect: 'Igualar el tamaño de página del kernel (4 KiB en x86_64/ARM64) maximiza eficiencia del Page Cache y evita ciclos Read-Modify-Write en 4Kn.',
          range: '512 B – 65536 B (en Linux x86_64/ARM64 el límite montable es ≤ PAGE_SIZE = 4096 B, salvo kernels 64K-page).',
          dependsOn: 'Tamaño de página de memoria de la arquitectura (getconf PAGE_SIZE) y formato LBA (4Kn exige ≥ 4096 B).',
          tuningCriteria: 'Mantén siempre 4096 B en NVMe; valores inferiores multiplican la fragmentación de extents y el WAF.',
        },
        formatPreview: (v) => `-b size=${v}`,
      },
      {
        id: 'xfs_ssize',
        scope: 'fs',
        flagLabel: '-s size=',
        title: 'Tamaño de sector lógico/físico',
        recommended: true,
        inputType: 'select',
        options: [
          { value: '4096', label: '4096 B (4Kn / LUKS 4K)' },
          { value: '512', label: '512 B (512e)' },
        ],
        defaultValue: String(layers.xfsSectorSize),
        legend: {
          functionality: 'Establece la unidad atómica de escritura para metadatos y journal de XFS.',
          effect: 'En 4Kn o LUKS2 --sector-size 4096 elimina emulación 512e en el journal y reduce amplificación de escritura en metadatos.',
          range: '512 B – 32768 B (potencia de 2; debe ser ≥ tamaño de sector físico/lógico expuesto por el dispositivo de bloque).',
          dependsOn: 'Formato LBA activo del NVMe (lbaf) y --sector-size de LUKS2 si hay cifrado debajo.',
          tuningCriteria: 'Usa 4096 si el NVMe está en 4Kn o sobre LUKS2 con sector 4096; solo baja a 512 si el dispositivo es 512n/512e estricto.',
        },
        formatPreview: (v) => `-s size=${v}`,
      },
      {
        id: 'xfs_su_sw',
        scope: 'fs',
        flagLabel: '-d su=,sw=',
        title: 'Stripe Unit (su) en KiB',
        recommended: true,
        inputType: 'number',
        unit: 'KiB',
        min: 4,
        max: 4096,
        step: 4,
        defaultValue: String(defaultSuKiB),
        legend: {
          functionality: 'Indica a XFS el tamaño de unidad de franja (Stripe Unit) para alinear extents, Allocation Groups y escrituras del journal.',
          effect: 'Hace coincidir las asignaciones secuenciales con optimal_io_size del NVMe o con el chunk de mdadm, reduciendo escrituras parciales en NAND.',
          range: '4 KiB – 4096 KiB (múltiplo exacto del tamaño de bloque 4 KiB; típico: 64–512 KiB en NVMe/RAID).',
          dependsOn: 'optimal_io_size del NVMe, planes × pageSize NAND y --chunk si existe RAID (mdadm) debajo.',
          tuningCriteria: 'Sin RAID usa optimal_io_size (ej. 128–256 KiB). Sobre RAID mdadm DEBE coincidir exactamente con --chunk.',
        },
        formatPreview: (v) => `-d su=${Number(v) * 1024}`,
      },
      {
        id: 'xfs_sw_mult',
        scope: 'fs',
        flagLabel: 'sw=',
        title: 'Stripe Width (sw) multiplicador',
        recommended: true,
        inputType: 'number',
        unit: '× su',
        min: 1,
        max: 128,
        step: 1,
        defaultValue: String(layers.xfsSw),
        legend: {
          functionality: 'Número de unidades su que componen una franja completa (Superblock NAND o stripe completo del RAID).',
          effect: 'Alinea el inicio de cada Allocation Group y los flushes del asignador con el ancho total de canales NAND y discos de datos del array.',
          range: '1 – 128 (entero positivo; su × sw no debe superar la frontera práctica de asignación del volumen).',
          dependsOn: 'su, Unidad Maestra A (Erase Block) y nº de discos de datos RAID (N_data: RAID1=1, RAID10=N/2, RAID5=N-1, RAID0=N).',
          tuningCriteria: 'Calculado como (A / su) × N_data. En RAID de NVMe evita exceder 32–64 si hay muchos archivos pequeños para no inflar colas.',
        },
        formatPreview: (v) => `sw=${v}`,
      },
      {
        id: 'xfs_meta_v5',
        scope: 'fs',
        flagLabel: '-m crc=1,finobt=1',
        title: 'Metadatos v5 (CRC32C + finobt)',
        recommended: true,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Activa metadatos XFS versión 5 con sumas de comprobación CRC32C y árbol B+ dedicado para inodos libres (finobt).',
          effect: 'Detecta corrupción silenciosa de metadatos al vuelo y acelera creación masiva de ficheros en discos llenos.',
          dependsOn: 'Instrucciones SSE4.2 (x86_64) o CRC32 (ARM64) para que el cálculo de CRC sea prácticamente gratuito en CPU.',
          tuningCriteria: 'Mantener siempre activo en servidores de producción; desactivar crc=0 impide usar finobt, reflink y bigtime.',
        },
        formatPreview: () => `-m crc=1,finobt=1`,
      },
      {
        id: 'xfs_agcount',
        scope: 'fs',
        flagLabel: '-d agcount=',
        title: 'Número de Allocation Groups (agcount)',
        recommended: false,
        inputType: 'number',
        unit: 'AGs',
        min: 1,
        max: 1024,
        step: 1,
        defaultValue: String(defaultAgCount),
        mutuallyExclusiveWith: ['xfs_agsize'],
        legend: {
          functionality: 'Divide el sistema de archivos en regiones independientes con sus propios bloqueos de asignación de inodos y bloques.',
          effect: 'Aumenta drásticamente el paralelismo de E/S multi-hilo en NVMe (múltiples colas PCIe simultáneas) al evitar contención en un solo AG.',
          range: '1 – 1024 AGs (óptimo en NVMe: 4 – 32 AGs; en volúmenes >4 TiB hasta 64 AGs).',
          dependsOn: 'Tamaño total de la partición (agsize = Tamaño / agcount), núcleos de CPU y paralelismo de colas NVMe.',
          tuningCriteria: 'Sube agcount en servidores con muchos hilos creando/borrando ficheros (contenedores, compilación, mail). Evita agcount exagerados (>64 en <1 TiB) porque fragmentan el espacio libre. Mutuamente excluyente con agsize.',
        },
        formatPreview: (v) => `agcount=${v}`,
      },
      {
        id: 'xfs_agsize',
        scope: 'fs',
        flagLabel: '-d agsize=',
        title: 'Tamaño por Allocation Group (agsize)',
        recommended: false,
        inputType: 'number',
        unit: 'MiB',
        min: 16,
        max: 1048576,
        step: layers.masterAlignmentMiB,
        defaultValue: String(defaultAgSizeMiB),
        mutuallyExclusiveWith: ['xfs_agcount'],
        legend: {
          functionality: 'Fija manualmente el tamaño exacto de cada Allocation Group en lugar de derivarlo de agcount.',
          effect: 'Útil al planificar crecimiento futuro con LVM/xfs_growfs para que los nuevos AGs mantengan geometría idéntica alineada a A.',
          range: '16 MiB – 1048576 MiB (1 TiB máx. por AG; debe ser múltiplo exacto de su × sw y de A).',
          dependsOn: 'Unidad de Alineación Maestra A, stripe completo (su × sw) y tamaño esperado tras futuras expansiones LVM.',
          tuningCriteria: 'Usa múltiplos de A (ej. 16384 MiB o 65536 MiB) si crecerás el volumen con LVM. No combinar con agcount.',
        },
        formatPreview: (v) => `agsize=${v}m`,
      },
      {
        id: 'xfs_isize',
        scope: 'fs',
        flagLabel: '-i size=',
        title: 'Tamaño de inodo (-i size)',
        recommended: false,
        inputType: 'select',
        options: [
          { value: '512', label: '512 B (Recomendado XFS v5 / SELinux)' },
          { value: '1024', label: '1024 B (xattrs/ACLs extensos)' },
          { value: '2048', label: '2048 B (Muchos atributos extendidos)' },
        ],
        defaultValue: '512',
        legend: {
          functionality: 'Define el espacio reservado por cada inodo para metadatos, extents locales y atributos extendidos (xattrs/SELinux/ACL).',
          effect: 'Un inodo de 512–1024 B guarda contextos SELinux, Samba/ACL y enlaces cortos inline sin asignar bloques externos adicionales (ahorra IOPS y WAF).',
          range: '512 B – 2048 B en XFS v5 (256 B solo existe en v4 obsoleto).',
          dependsOn: 'Densidad de ficheros pequeños, uso de SELinux/Ceph/Samba y tamaño de bloque (-b size).',
          tuningCriteria: '512 B es el estándar óptimo; sube a 1024 B solo en servidores Samba/Gluster/Ceph con múltiples xattrs grandes por archivo.',
        },
        formatPreview: (v) => `-i size=${v}`,
      },
      {
        id: 'xfs_lsize',
        scope: 'fs',
        flagLabel: '-l size=',
        title: 'Tamaño del journal interno (-l size)',
        recommended: false,
        inputType: 'select',
        options: [
          { value: '128m', label: '128 MiB (General)' },
          { value: '256m', label: '256 MiB (Alta tasa de metadatos)' },
          { value: '512m', label: '512 MiB (BD / Contenedores intensivos)' },
          { value: '1024m', label: '1024 MiB (Máximo rendimiento transaccional)' },
        ],
        defaultValue: '256m',
        legend: {
          functionality: 'Fija el tamaño del log circular de transacciones de metadatos de XFS.',
          effect: 'Un journal más amplio (256–512 MiB) permite absorber ráfagas intensas de creación/renombrado/fsync sin bloquear esperando checkpoints del log.',
          range: '16 MiB – 2048 MiB (2 GiB máximo absoluto en XFS; alineado automáticamente a su).',
          dependsOn: 'Tasa de operaciones de metadatos, RAM disponible (logbufs/logbsize) y velocidad sostenida del NVMe.',
          tuningCriteria: 'Sube a 256–512 MiB en servidores de correo, Docker/Kubernetes o bases de datos con mucho tráfico transaccional.',
        },
        formatPreview: (v) => `-l size=${v}`,
      },
      {
        id: 'xfs_reflink_rmap',
        scope: 'fs',
        flagLabel: '-m reflink=1,rmapbt=1',
        title: 'Reflink CoW + Reverse Mapping (rmapbt)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Habilita clones Copy-on-Write instantáneos (cp --reflink) y el árbol de mapeo inverso requerido para xfs_scrub online.',
          effect: 'Ahorra espacio y escrituras NAND al clonar imágenes VM/contenedores; permite verificación online de integridad.',
          dependsOn: 'Metadatos XFS v5 (crc=1) y kernel Linux ≥ 4.18 (rmapbt estable para scrub en ≥ 5.15).',
          tuningCriteria: 'Actívalo para KVM/libvirt, Podman/overlayfs o backups incrementales; evítalo solo en workloads OLTP puros ultra-sensibles a latencia de metadatos.',
        },
        formatPreview: () => `-m reflink=1,rmapbt=1`,
      },
      {
        id: 'xfs_bigtime',
        scope: 'fs',
        flagLabel: '-m bigtime=1,inobtcount=1',
        title: 'Bigtime (post-2038) + inobtcount',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Extiende timestamps hasta el año 2486 y almacena el conteo de bloques de inodos en el AGI.',
          effect: 'Acelera el tiempo de montaje en particiones con millones de archivos al evitar escaneos completos del árbol de inodos.',
          dependsOn: 'Kernel Linux ≥ 5.10 y xfsprogs ≥ 5.12.',
          tuningCriteria: 'Seguro y recomendable en cualquier distribución Linux moderna (Debian 12+, Ubuntu 22.04+, RHEL 9+).',
        },
        formatPreview: () => `-m bigtime=1,inobtcount=1`,
      },
      {
        id: 'xfs_nodiscard',
        scope: 'fs',
        flagLabel: '-K',
        title: 'Omitir DISCARD inicial (-K)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Impide que mkfs.xfs envíe comandos TRIM/Deallocate sobre todo el espacio libre al formatear.',
          effect: 'Reduce el tiempo de formateo de decenas de segundos a milisegundos.',
          dependsOn: 'Haber ejecutado previamente nvme format --ses=1 (User Data Erase) o blkdiscard.',
          tuningCriteria: 'Márcalo solo si acabas de sanear el NVMe con nvme format --ses=1; déjalo desmarcado si reutilizas un disco ya escrito.',
        },
        formatPreview: () => `-K`,
      }
    );
  } else if (fs === 'ext4') {
    fsParams.push(
      {
        id: 'ext4_bsize',
        scope: 'fs',
        flagLabel: '-b',
        title: 'Tamaño de bloque FS',
        recommended: true,
        inputType: 'select',
        options: [
          { value: '4096', label: '4096 B (4 KiB · Estándar NVMe)' },
          { value: '2048', label: '2048 B' },
          { value: '1024', label: '1024 B' },
        ],
        defaultValue: String(layers.ext4BlockSize),
        legend: {
          functionality: 'Unidad mínima de asignación de datos y metadatos en Ext4.',
          effect: 'Alineación 1:1 con sectores 4Kn y páginas de memoria del kernel; maximiza rendimiento y minimiza metadatos.',
          range: '1024 B – 4096 B en x86_64/ARM64 estándar.',
          dependsOn: 'Formato LBA del SSD (4Kn exige obligatoriamente 4096 B) y PAGE_SIZE.',
          tuningCriteria: 'Mantener siempre en 4096 B para SSD NVMe.',
        },
        formatPreview: (v) => `-b ${v}`,
      },
      {
        id: 'ext4_stride',
        scope: 'fs',
        flagLabel: '-E stride=',
        title: 'Stride (bloques FS por chunk/opt_io)',
        recommended: true,
        inputType: 'number',
        unit: 'bloques 4K',
        min: 1,
        max: 1024,
        step: 1,
        defaultValue: String(layers.ext4Stride),
        legend: {
          functionality: 'Número de bloques de 4 KiB que caben en una unidad óptima de escritura (optimal_io_size o chunk RAID).',
          effect: 'Distribuye los bitmaps de bloques e inodos de cada Block Group evitando que todos caigan en el mismo canal NAND o disco RAID.',
          range: '1 – 1024 bloques (ej. 16 = 64 KiB, 32 = 128 KiB, 64 = 256 KiB, 128 = 512 KiB).',
          dependsOn: 'optimal_io_size del NVMe, --chunk si hay RAID mdadm y tamaño de bloque (-b 4096). Fórmula: stride = opt_io_o_chunk / 4096.',
          tuningCriteria: 'Sin RAID refleja optimal_io_size; sobre RAID mdadm debe ser exactamente chunk_bytes / 4096.',
        },
        formatPreview: (v) => `stride=${v}`,
      },
      {
        id: 'ext4_stripe_width',
        scope: 'fs',
        flagLabel: 'stripe_width=',
        title: 'Stripe Width (bloques FS por franja)',
        recommended: true,
        inputType: 'number',
        unit: 'bloques 4K',
        min: 1,
        max: 16384,
        step: 1,
        defaultValue: String(layers.ext4StripeWidth),
        legend: {
          functionality: 'Número de bloques de 4 KiB en una franja completa (Superblock NAND A o stripe completo RAID = stride × N_data).',
          effect: 'Permite al asignador mballoc de Ext4 alinear escrituras secuenciales y reducir Read-Modify-Write en RAID5 y bloques de borrado NAND.',
          range: 'stride – 16384 bloques (ej. 1024 = 4 MiB, 2048 = 8 MiB, 4096 = 16 MiB).',
          dependsOn: 'stride, Unidad Maestra A (Erase Block) y discos de datos RAID (N_data). Fórmula: (A × N_data) / 4096.',
          tuningCriteria: 'Debe ser múltiplo exacto de stride. En RAID 5/6 es vital para evitar penalización de paridad parcial.',
        },
        formatPreview: (v) => `stripe_width=${v}`,
      },
      {
        id: 'ext4_base_features',
        scope: 'fs',
        flagLabel: '-O metadata_csum,64bit,extent,dir_index',
        title: 'Checksums + 64-bit + Extents + HTree',
        recommended: true,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Activa CRC32C en todos los metadatos (superbloque, inodos, bitmaps, journal), direccionamiento >16 TiB, extents contiguos y directorios indexados.',
          effect: 'Protege contra corrupción silenciosa y elimina la degradación O(n) en directorios con miles de ficheros.',
          dependsOn: 'Aceleración CRC32C en CPU (SSE4.2 / ARMv8 CRC) para latencia casi nula.',
          tuningCriteria: 'Imprescindible en cualquier servidor Linux moderno.',
        },
        formatPreview: () => `-O metadata_csum,64bit,extent,dir_index`,
      },
      {
        id: 'ext4_reserved_pct',
        scope: 'fs',
        flagLabel: '-m',
        title: 'Espacio reservado para root (-m %)',
        recommended: false,
        inputType: 'number',
        unit: '%',
        min: 0,
        max: 5,
        step: 1,
        defaultValue: '1',
        legend: {
          functionality: 'Reserva un porcentaje del volumen únicamente para procesos con UID 0 (root) y reducción de fragmentación.',
          effect: 'El 5% por defecto desperdicia 100 GiB en un NVMe de 2 TB; bajar a 1% (en /) o 0% (en /srv/data) recupera espacio útil porque ya dispones de OP estático en GPT.',
          range: '0% – 5% (0% recomendado para particiones puras de datos; 1% para / y /var).',
          dependsOn: 'Tamaño del volumen, punto de montaje (/ vs datos) y porcentaje de Over-Provisioning físico.',
          tuningCriteria: 'Nunca uses 0% en / si hay riesgo de llenar logs; en particiones de datos dedicadas 0% o 1% es óptimo. Ajustable luego con tune2fs -m.',
        },
        formatPreview: (v) => `-m ${v}`,
      },
      {
        id: 'ext4_inode_size',
        scope: 'fs',
        flagLabel: '-I',
        title: 'Tamaño de inodo (-I)',
        recommended: false,
        inputType: 'select',
        options: [
          { value: '256', label: '256 B (Estándar moderno)' },
          { value: '512', label: '512 B (SELinux / Samba / ACL intensivo)' },
          { value: '1024', label: '1024 B (xattrs muy grandes)' },
        ],
        defaultValue: '256',
        legend: {
          functionality: 'Bytes asignados a cada inodo en la tabla de inodos (irreversible tras mkfs).',
          effect: '256 B soporta timestamps de nanosegundos, año >2038 y xattrs básicos inline; 512 B evita bloques de xattr externos en entornos con muchas ACLs.',
          range: '128 B – 1024 B (128 B obsoleto: sufre problema del año 2038 y carece de espacio xattr).',
          dependsOn: 'Número total de inodos (-i) y uso de atributos extendidos (SELinux, Samba, Lustre, capacidades POSIX).',
          tuningCriteria: '256 B cubre el 95% de servidores; sube a 512 B si usas Samba/SELinux masivo con muchos ficheros.',
        },
        formatPreview: (v) => `-I ${v}`,
      },
      {
        id: 'ext4_bytes_per_inode',
        scope: 'fs',
        flagLabel: '-i',
        title: 'Ratio bytes por inodo (-i)',
        recommended: false,
        inputType: 'select',
        options: [
          { value: '8192', label: '8192 B (Muchos archivos pequeños · mail/caché)' },
          { value: '16384', label: '16384 B (Equilibrado por defecto)' },
          { value: '32768', label: '32768 B (Archivos medianos / BD)' },
          { value: '65536', label: '65536 B (Archivos grandes / VMs / backups)' },
        ],
        defaultValue: '16384',
        legend: {
          functionality: 'Controla cuántos inodos se pre-asignan al crear el sistema de archivos (1 inodo por cada N bytes de capacidad).',
          effect: 'Subir a 32768–65536 B ahorra varios GiB de tabla de inodos y acelera fsck en almacenes de VMs/vídeo/BD; bajar a 8192 B evita quedarse sin inodos en cachés o Maildir.',
          range: '4096 B – 1048576 B (irreversible tras mkfs).',
          dependsOn: 'Tamaño promedio de los archivos almacenados y tamaño de inodo (-I).',
          tuningCriteria: 'Estima el tamaño medio de archivo: si guardas imágenes qcow2 o tablas PostgreSQL (>1 MiB), usa 65536 B; para Docker/git/mail, usa 8192–16384 B.',
        },
        formatPreview: (v) => `-i ${v}`,
      },
      {
        id: 'ext4_journal_size',
        scope: 'fs',
        flagLabel: '-J size=',
        title: 'Tamaño del journal (-J size)',
        recommended: false,
        inputType: 'number',
        unit: 'MiB',
        min: 64,
        max: 1024,
        step: 64,
        defaultValue: '256',
        legend: {
          functionality: 'Fija el tamaño del journal JBD2 en MiB (por defecto suele oscilar entre 128–1024 MiB según capacidad).',
          effect: 'Un journal de 256–512 MiB reduce stalls en cargas con miles de fsync() o borrados masivos concurrentes.',
          range: '4 MiB – 1024 MiB (1024 MiB máximo práctico en bloques de 4 KiB).',
          dependsOn: 'Velocidad sostenida del NVMe, memoria RAM y valor de commit= en fstab.',
          tuningCriteria: '256–512 MiB para servidores con alta concurrencia de metadatos; 128 MiB basta para volúmenes estáticos.',
        },
        formatPreview: (v) => `-J size=${v}`,
      },
      {
        id: 'ext4_fast_commit',
        scope: 'fs',
        flagLabel: '-O fast_commit,orphan_file',
        title: 'Fast Commit + Orphan File',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'fast_commit registra solo deltas mínimos de metadatos en fsync(); orphan_file elimina el cuello de botella de la lista enlazada de huérfanos.',
          effect: 'Incrementa entre 20% y 100% el rendimiento de fsync() en cargas SQLite/PostgreSQL/mail y elimina contención al borrar ficheros abiertos en paralelo.',
          dependsOn: 'Kernel Linux ≥ 5.10 (fast_commit) y ≥ 5.15 (orphan_file), e2fsprogs ≥ 1.47.',
          tuningCriteria: 'Altamente recomendable en servidores Linux modernos con NVMe rápido.',
        },
        formatPreview: () => `-O fast_commit,orphan_file`,
      },
      {
        id: 'ext4_no_lazy',
        scope: 'fs',
        flagLabel: '-E lazy_itable_init=0,lazy_journal_init=0',
        title: 'Inicialización inmediata (sin lazyinit)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Obliga a inicializar todas las tablas de inodos y el journal durante mkfs en lugar de diferirlo al hilo de kernel ext4lazyinit tras montar.',
          effect: 'Garantiza rendimiento 100% estable desde el segundo cero (esencial antes de pasar fio/iozone o meter producción inmediata).',
          dependsOn: 'Capacidad total del volumen y ratio de inodos (-i).',
          tuningCriteria: 'Márcalo siempre antes de benchmarks o despliegues críticos en NVMe (tarda solo unos segundos en PCIe 4.0/5.0).',
        },
        formatPreview: () => `lazy_itable_init=0,lazy_journal_init=0`,
      },
      {
        id: 'ext4_nodiscard',
        scope: 'fs',
        flagLabel: '-E nodiscard',
        title: 'Omitir DISCARD inicial (nodiscard)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Evita que mkfs.ext4 ejecute TRIM bloque a bloque en todo el dispositivo.',
          effect: 'Formateo casi instantáneo cuando el namespace ya se limpió mediante nvme format --ses=1.',
          dependsOn: 'Estado previo de la unidad NVMe.',
          tuningCriteria: 'Úsalo solo si hiciste secure erase NVMe previo.',
        },
        formatPreview: () => `nodiscard`,
      }
    );
  } else if (fs === 'btrfs') {
    fsParams.push(
      {
        id: 'btrfs_sectorsize',
        scope: 'fs',
        flagLabel: '-s',
        title: 'Sectorsize (-s)',
        recommended: true,
        inputType: 'select',
        options: [
          { value: '4096', label: '4096 B (4 KiB · Óptimo Linux)' },
          { value: '16384', label: '16384 B (Solo kernels 16K-page)' },
        ],
        defaultValue: '4096',
        legend: {
          functionality: 'Unidad mínima de asignación de bloques de datos y cálculo de checksums por bloque.',
          effect: 'Coincide con 4Kn y páginas del kernel; evita lecturas/escrituras sub-bloque.',
          range: '4096 B – 65536 B (debe coincidir o ser sub-página soportada por el kernel).',
          dependsOn: 'PAGE_SIZE del kernel y formato LBA del NVMe.',
          tuningCriteria: 'Mantén 4096 B en sistemas x86_64/ARM64 estándar.',
        },
        formatPreview: (v) => `-s ${v}`,
      },
      {
        id: 'btrfs_nodesize',
        scope: 'fs',
        flagLabel: '-n',
        title: 'Tamaño de nodo B-tree (-n)',
        recommended: true,
        inputType: 'select',
        options: [
          { value: '16384', label: '16384 B (16 KiB · Coincide con página NAND)' },
          { value: '32768', label: '32768 B (32 KiB · Muchos metadatos/snapshots)' },
          { value: '4096', label: '4096 B (Mínimo)' },
        ],
        defaultValue: String(Math.max(16384, profile.pageSizeKiB.value * 1024 <= 32768 ? profile.pageSizeKiB.value * 1024 : 16384)),
        legend: {
          functionality: 'Tamaño de cada nodo/hoja en los árboles B de metadatos de Btrfs.',
          effect: '16 KiB coincide exactamente con la página NAND típica (16 KiB), reduce la profundidad del B-tree y disminuye IOPS de búsqueda.',
          range: '4096 B – 65536 B (múltiplo de sectorsize).',
          dependsOn: 'Tamaño de página NAND (16 KiB) y cantidad de snapshots/ficheros pequeños.',
          tuningCriteria: '16384 B es el punto dulce para NVMe; 32768 B puede ayudar en servidores con decenas de millones de archivos y poca escritura aleatoria pequeña.',
        },
        formatPreview: (v) => `-n ${v}`,
      },
      {
        id: 'btrfs_csum',
        scope: 'fs',
        flagLabel: '--csum',
        title: 'Algoritmo de Checksum (--csum)',
        recommended: true,
        inputType: 'select',
        options: [
          { value: 'crc32c', label: 'crc32c (HW SSE4.2/ARM · mínima latencia)' },
          { value: 'xxhash', label: 'xxhash (64-bit · muy rápido sin HW especial)' },
          { value: 'blake2', label: 'blake2b (Criptográfico rápido AVX2/NEON)' },
          { value: 'sha256', label: 'sha256 (Criptográfico · exige SHA-NI)' },
        ],
        defaultValue: preferredCsum,
        legend: {
          functionality: 'Selecciona el algoritmo de verificación de integridad para todos los datos y metadatos (irreversible tras mkfs).',
          effect: 'Detecta silenciosamente cualquier corrupción de bits (bit-rot) en NAND o RAM.',
          dependsOn: 'Capacidades de la CPU (SSE4.2, AVX2, SHA-NI, ARMv8 Crypto).',
          tuningCriteria: 'Usa crc32c para máxima velocidad y mínima latencia en bases de datos/NVMe; xxhash para menor probabilidad de colisión (64-bit); blake2/sha256 solo si necesitas garantía criptográfica y tu CPU tiene AVX2/SHA-NI.',
        },
        formatPreview: (v) => `--csum ${v}`,
      },
      {
        id: 'btrfs_modern_features',
        scope: 'fs',
        flagLabel: '-O block-group-tree,no-holes,free-space-tree',
        title: 'Block Group Tree + No-Holes + Space Cache v2',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Almacena block groups en un árbol dedicado, omite extents explícitos para huecos sparse y usa free-space-tree v2.',
          effect: 'Acelera notablemente el tiempo de montaje en volúmenes grandes y reduce amplificación de escritura en metadatos.',
          dependsOn: 'Kernel Linux ≥ 6.1 (block-group-tree) y btrfs-progs ≥ 6.0.',
          tuningCriteria: 'Muy recomendable en kernels 6.1+ para discos NVMe de ≥1 TB.',
        },
        formatPreview: () => `-O block-group-tree,no-holes,free-space-tree`,
      },
      {
        id: 'btrfs_meta_dup',
        scope: 'fs',
        flagLabel: '-m dup',
        title: 'Metadatos duplicados (-m dup)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Guarda dos copias independientes de los árboles de metadatos en un mismo dispositivo NVMe.',
          effect: 'Permite autorreparar errores de lectura silenciosos en metadatos durante un scrub, al coste de ~2x escrituras de metadatos.',
          dependsOn: 'Si ya usas RAID1/10 (mdadm) debajo, la redundancia ya existe y puedes dejar -m single.',
          tuningCriteria: 'Actívalo en NVMe único; desactívalo si ya vas sobre RAID1/10 mdadm para no cuadruplicar metadatos.',
        },
        formatPreview: () => `-m dup`,
      },
      {
        id: 'btrfs_nodiscard',
        scope: 'fs',
        flagLabel: '-K',
        title: 'Omitir DISCARD inicial (-K)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Omite el TRIM completo durante mkfs.btrfs.',
          effect: 'Evita pausas iniciales tras un nvme format --ses=1 limpio.',
          dependsOn: 'Limpieza previa del namespace NVMe.',
          tuningCriteria: 'Actívalo solo sobre dispositivos recién formateados con --ses=1.',
        },
        formatPreview: () => `-K`,
      }
    );
  } else if (fs === 'f2fs') {
    fsParams.push(
      {
        id: 'f2fs_wsize',
        scope: 'fs',
        flagLabel: '-w',
        title: 'Sector size (-w)',
        recommended: true,
        inputType: 'select',
        options: [
          { value: '4096', label: '4096 B (4 KiB)' },
          { value: '512', label: '512 B' },
        ],
        defaultValue: '4096',
        legend: {
          functionality: 'Tamaño de sector lógico sobre el que F2FS alinea segmentos y bloques.',
          effect: 'Evita escrituras sub-página y mantiene alineación exacta con 4Kn.',
          range: '512 B – 4096 B.',
          dependsOn: 'Formato LBA del dispositivo.',
          tuningCriteria: 'Mantén 4096 B en todo SSD NVMe.',
        },
        formatPreview: (v) => `-w ${v}`,
      },
      {
        id: 'f2fs_segs_per_sec',
        scope: 'fs',
        flagLabel: '-s',
        title: 'Segmentos de 2 MiB por sección (-s)',
        recommended: true,
        inputType: 'number',
        unit: 'seg (×2 MiB)',
        min: 1,
        max: 32,
        step: 1,
        defaultValue: String(layers.f2fsSegsPerSec),
        legend: {
          functionality: 'Agrupa N segmentos de 2 MiB en una sección F2FS (unidad de Garbage Collection del filesystem).',
          effect: 'Hace que el GC de F2FS limpie exactamente un Erase Block / Superblock físico completo (A), reduciendo drásticamente el WAF.',
          range: '1 – 32 segmentos (2 MiB – 64 MiB por sección; potencia de 2 recomendada).',
          dependsOn: 'Unidad de Alineación Maestra A (Erase Block MiB). Fórmula: s = A_MiB / 2.',
          tuningCriteria: '4 para A=8 MiB, 8 para A=16 MiB, 2 para A=4 MiB.',
        },
        formatPreview: (v) => `-s ${v}`,
      },
      {
        id: 'f2fs_base_o',
        scope: 'fs',
        flagLabel: '-O extra_attr,inode_checksum,sb_checksum',
        title: 'Atributos extendidos y Checksums',
        recommended: true,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Activa atributos extendidos de inodo y checksums CRC32 en inodos y superbloque.',
          effect: 'Protege los metadatos críticos de F2FS frente a cortes de luz y errores NAND.',
          dependsOn: 'Kernel Linux ≥ 4.16 y f2fs-tools modernos.',
          tuningCriteria: 'Mantener activo en todos los despliegues.',
        },
        formatPreview: () => `-O extra_attr,inode_checksum,sb_checksum`,
      },
      {
        id: 'f2fs_op',
        scope: 'fs',
        flagLabel: '-o',
        title: 'Over-Provisioning interno F2FS (-o %)',
        recommended: false,
        inputType: 'number',
        unit: '%',
        min: 1,
        max: 20,
        step: 1,
        defaultValue: String(config.opPercent >= 10 ? 3 : 5),
        legend: {
          functionality: 'Reserva espacio libre lógico interno para el Garbage Collector log-structured de F2FS.',
          effect: 'Mantiene alta velocidad de escritura aleatoria cuando la partición se acerca al 90% de uso.',
          range: '1% – 20% (por defecto F2FS calcula ~5% automático; se suma al OP estático de GPT).',
          dependsOn: 'Porcentaje de OP estático ya reservado al final del NVMe.',
          tuningCriteria: 'Si ya reservaste ≥10% OP en GPT, 3–5% en F2FS evita desperdiciar capacidad doble; si tu OP GPT es 0%, sube a 7–10%.',
        },
        formatPreview: (v) => `-o ${v}`,
      },
      {
        id: 'f2fs_zones',
        scope: 'fs',
        flagLabel: '-z',
        title: 'Secciones por zona (-z)',
        recommended: false,
        inputType: 'number',
        unit: 'secciones',
        min: 1,
        max: 16,
        step: 1,
        defaultValue: '1',
        legend: {
          functionality: 'Agrupa varias secciones en una zona para separar flujos de datos fríos y calientes.',
          effect: 'En SSDs multi-canal puede aislar escrituras secuenciales de metadatos frecuentes.',
          range: '1 – 16 (1 es estándar en NVMe modernos con FTL inteligente).',
          dependsOn: 'Número de canales NAND y parámetro -s.',
          tuningCriteria: 'Deja 1 salvo pruebas específicas en ZNS NVMe o cargas de streaming puro.',
        },
        formatPreview: (v) => `-z ${v}`,
      },
      {
        id: 'f2fs_compression',
        scope: 'fs',
        flagLabel: '-O compression,flexible_inline_xattr',
        title: 'Compresión nativa + Inline xattr',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Habilita soporte de compresión LZ4/ZSTD selectiva por directorio y xattrs inline flexibles.',
          effect: 'Reduce volumen escrito real en flash (menor WAF) en logs, textos y binarios comprimibles.',
          dependsOn: 'Kernel Linux ≥ 5.6 compilado con CONFIG_F2FS_FS_COMPRESSION.',
          tuningCriteria: 'Actívalo si piensas montar con compress_algorithm=zstd o lz4.',
        },
        formatPreview: () => `-O compression,flexible_inline_xattr`,
      },
      {
        id: 'f2fs_nodiscard',
        scope: 'fs',
        flagLabel: '-t 0',
        title: 'Omitir TRIM en formateo (-t 0)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Desactiva el envío de comandos TRIM durante mkfs.f2fs.',
          effect: 'Acelera creación tras nvme format --ses=1.',
          dependsOn: 'Saneado previo del disco.',
          tuningCriteria: 'Usar solo tras secure erase NVMe.',
        },
        formatPreview: () => `-t 0`,
      }
    );
  } else if (fs === 'zfs') {
    fsParams.push(
      {
        id: 'zfs_ashift',
        scope: 'fs',
        flagLabel: '-o ashift=',
        title: 'Ashift físico del vdev (-o ashift)',
        recommended: true,
        inputType: 'select',
        options: [
          { value: '12', label: '12 (4 KiB · Estándar 4Kn/512e)' },
          { value: '13', label: '13 (8 KiB · Menor WAF en páginas 16K/QLC)' },
          { value: '14', label: '14 (16 KiB · Coincidencia exacta página NAND)' },
        ],
        defaultValue: String(layers.zfsAshift),
        legend: {
          functionality: 'Fija la potencia de 2 del tamaño mínimo de sector físico que ZFS escribe en el vdev (2^ashift bytes). Irreversible tras crear el vdev.',
          effect: 'Un ashift inferior al sector físico destruye IOPS y dispara el WAF; ashift=13/14 reduce WAF en páginas de 16 KiB a cambio de mayor sobrecoste en bloques pequeños.',
          range: '9 (512 B, obsoleto) – 14 (16 KiB). En NVMe usar estrictamente 12 o 13 (14 solo en archivos grandes/QLC).',
          dependsOn: 'Tamaño de página NAND (16 KiB), tipo de celda (TLC vs QLC) y formato LBA (4Kn exige ≥ 12).',
          tuningCriteria: 'ashift=12 para propósito general/BD; ashift=13 si priorizas longevidad/WAF en QLC o cargas con recordsize ≥ 64K.',
        },
        formatPreview: (v) => `-o ashift=${v}`,
      },
      {
        id: 'zfs_autotrim',
        scope: 'fs',
        flagLabel: '-o autotrim=off',
        title: 'Autotrim desactivado (usar zpool trim periódico)',
        recommended: true,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Evita que ZFS envíe comandos TRIM continuos en tiempo real tras cada transacción TXG.',
          effect: 'Elimina picos de latencia p99 en NVMe consumer/prosumer y reduce desgaste de metadatos FTL.',
          dependsOn: 'Programar `zpool trim <pool>` semanalmente mediante systemd timer o cron.',
          tuningCriteria: 'Recomendado OFF en casi todos los NVMe; solo valorar ON en SSD enterprise con colas Deallocate dedicadas.',
        },
        formatPreview: () => `-o autotrim=off`,
      },
      {
        id: 'zfs_compression',
        scope: 'fs',
        flagLabel: '-O compression=',
        title: 'Compresión transparente (-O compression)',
        recommended: true,
        inputType: 'select',
        options: [
          { value: 'lz4', label: 'lz4 (Ultraligera · menor latencia)' },
          { value: 'zstd', label: 'zstd (Mayor ratio · menos escrituras NAND)' },
          { value: 'zstd-fast', label: 'zstd-fast (Equilibrio CPU/ratio)' },
          { value: 'off', label: 'off (Sin compresión)' },
        ],
        defaultValue: 'lz4',
        legend: {
          functionality: 'Comprime bloques en memoria antes de escribirlos a la NAND.',
          effect: 'Reduce drásticamente bytes escritos (menor WAF y mayor vida útil TBW) y suele acelerar I/O al transferir menos datos por PCIe.',
          dependsOn: 'Potencia de CPU y compresibilidad de los datos (alto impacto en BD, logs, VMs; bajo en vídeo cifrado).',
          tuningCriteria: 'lz4 es prácticamente gratis en cualquier CPU moderna; zstd merece la pena en CPUs rápidas con datos textuales o backups.',
        },
        formatPreview: (v) => `-O compression=${v}`,
      },
      {
        id: 'zfs_atime_xattr',
        scope: 'fs',
        flagLabel: '-O atime=off -O xattr=sa',
        title: 'Sin atime + xattr en System Attributes',
        recommended: true,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Desactiva la actualización de fecha de último acceso en lecturas y guarda xattrs dentro del dnode en vez de directorios ocultos.',
          effect: 'Elimina miles de escrituras fantasma en cargas de lectura y acelera operaciones stat()/SELinux hasta 5×.',
          dependsOn: 'Ninguna dependencia de hardware; estándar en OpenZFS Linux.',
          tuningCriteria: 'Mantener siempre activo en Linux.',
        },
        formatPreview: () => `-O atime=off -O xattr=sa`,
      },
      {
        id: 'zfs_recordsize',
        scope: 'fs',
        flagLabel: '-O recordsize=',
        title: 'Tamaño máximo de bloque (-O recordsize)',
        recommended: false,
        inputType: 'select',
        options: [
          { value: '8K', label: '8K (PostgreSQL OLTP)' },
          { value: '16K', label: '16K (MySQL/InnoDB · Página NAND)' },
          { value: '64K', label: '64K (Imágenes VM / volúmenes mixtos)' },
          { value: '128K', label: '128K (Defecto ZFS)' },
          { value: '1M', label: '1M (Secuencial / Backups / Media)' },
        ],
        defaultValue: '16K',
        legend: {
          functionality: 'Define el tamaño máximo de bloque lógico para ficheros en el dataset (ajustable por dataset posteriormente).',
          effect: 'Igualar recordsize al tamaño de página de tu BD (8K Postgres, 16K InnoDB) elimina Read-Modify-Write interno de ZFS y baja drásticamente el WAF.',
          range: '4 KiB – 16 MiB (potencias de 2; debe ser ≥ 2^ashift).',
          dependsOn: 'ashift y patrón de E/S de la aplicación alojada.',
          tuningCriteria: '8K para PostgreSQL, 16K para InnoDB/MariaDB, 64K para VMs, 1M para ficheros secuenciales grandes.',
        },
        formatPreview: (v) => `-O recordsize=${v}`,
      },
      {
        id: 'zfs_checksum',
        scope: 'fs',
        flagLabel: '-O checksum=',
        title: 'Algoritmo Checksum ZFS (-O checksum)',
        recommended: false,
        inputType: 'select',
        options: [
          { value: 'fletcher4', label: 'fletcher4 (Defecto · ultra rápido)' },
          { value: 'blake3', label: 'blake3 (Criptográfico SIMD AVX2/NEON)' },
          { value: 'sha256', label: 'sha256 (Criptográfico · usar con SHA-NI)' },
        ],
        defaultValue: tuning.cpuProfile === 'low_power' ? 'fletcher4' : 'blake3',
        legend: {
          functionality: 'Algoritmo usado por ZFS para verificar la integridad end-to-end de cada bloque leído.',
          effect: 'blake3 ofrece seguridad criptográfica (útil con deduplicación o cumplimiento) a velocidades cercanas a fletcher4 en CPUs con AVX2/NEON.',
          dependsOn: 'Extensiones SIMD de la CPU (AVX2 / AVX-512 / ARM NEON / SHA-NI).',
          tuningCriteria: 'fletcher4 es ideal para mínimo uso de CPU; elige blake3 (OpenZFS 2.2+) si quieres hash criptográfico rápido en CPU moderna.',
        },
        formatPreview: (v) => `-O checksum=${v}`,
      },
      {
        id: 'zfs_dnodesize',
        scope: 'fs',
        flagLabel: '-O dnodesize=auto',
        title: 'Dnode dinámico (-O dnodesize=auto)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Permite expandir el tamaño de dnode automáticamente (512 B → 1–4 KiB) cuando un archivo tiene muchos atributos extendidos.',
          effect: 'Complementa xattr=sa evitando bloques spill extra en sistemas con SELinux o ACLs complejas.',
          dependsOn: 'Feature flag large_dnode del zpool (OpenZFS 0.8+).',
          tuningCriteria: 'Actívalo en servidores de archivos Linux o hosts de contenedores.',
        },
        formatPreview: () => `-O dnodesize=auto`,
      },
      {
        id: 'zfs_logbias',
        scope: 'fs',
        flagLabel: '-O logbias=throughput',
        title: 'Logbias throughput (sin SLOG dedicado)',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Indica a ZFS cómo gestionar escrituras síncronas (O_SYNC/fsync): directo al pool (throughput) vs ZIL/SLOG (latency).',
          effect: 'En NVMe sin dispositivo SLOG separado, evita doble escritura (ZIL + TXG) en operaciones síncronas grandes, reduciendo WAF a la mitad.',
          dependsOn: 'Presencia o ausencia de un vdev SLOG dedicado con PLP.',
          tuningCriteria: 'Actívalo si NO tienes SLOG dedicado y priorizas menor WAF en escrituras síncronas secuenciales; déjalo en latency si tienes un Optane/SLOG dedicado.',
        },
        formatPreview: () => `-O logbias=throughput`,
      }
    );
  }

  // Layer-specific parameters when RAID, LVM, or LUKS2 are enabled
  const layerParams: TuningParameterDef[] = [];

  if (config.stack.raidMdadm) {
    layerParams.push(
      {
        id: 'raid_chunk',
        scope: 'raid',
        flagLabel: '--chunk=',
        title: 'Tamaño de Chunk RAID (mdadm)',
        recommended: true,
        inputType: 'number',
        unit: 'KiB',
        min: 64,
        max: 1024,
        step: 64,
        defaultValue: String(layers.raidChunkKiB),
        legend: {
          functionality: 'Bloque contiguo escrito en cada miembro RAID antes de pasar al siguiente disco del stripe.',
          effect: 'Propagado directamente al filesystem (XFS su, Ext4 stride) y a LVM (--dataalignment). Un chunk alineado a optimal_io_size evita partir peticiones entre discos.',
          range: '64 KiB – 1024 KiB (potencia de 2; óptimo NVMe: 128–512 KiB).',
          dependsOn: 'optimal_io_size del NVMe y tipo de carga (64–128 KiB para IOPS aleatorios 4K/16K; 256–512 KiB para throughput secuencial).',
          tuningCriteria: 'En RAID10/0/5 de NVMe usa 128–256 KiB para BD/VMs o 512 KiB para streaming. El tamaño de franja completa será chunk × N_data.',
        },
        formatPreview: (v) => `--chunk=${v}K`,
      },
      {
        id: 'raid_data_offset',
        scope: 'raid',
        flagLabel: '--data-offset=',
        title: 'Data Offset alineado a A',
        recommended: true,
        inputType: 'number',
        unit: 'MiB',
        min: 1,
        max: 64,
        step: 1,
        defaultValue: String(layers.masterAlignmentMiB),
        legend: {
          functionality: 'Fuerza el desplazamiento exacto del inicio de datos tras el superbloque mdadm 1.2.',
          effect: 'Sin este parámetro, mdadm podría iniciar los datos en un offset arbitrario desplazando TODAS las capas superiores (LVM, LUKS2, FS) fuera de la frontera física A.',
          range: '1 MiB – 64 MiB (debe ser múltiplo exacto de A).',
          dependsOn: 'Unidad de Alineación Maestra A (Erase Block MiB) y --metadata=1.2.',
          tuningCriteria: 'Fijar siempre igual a A (ej. 8 MiB o 16 MiB).',
        },
        formatPreview: (v) => `--data-offset=${v}M`,
      },
      {
        id: 'raid_bitmap',
        scope: 'raid',
        flagLabel: '--bitmap=internal',
        title: 'Write-Intent Bitmap interno',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Mantiene un mapa compacto de bloques modificados para resincronización incremental tras cortes de luz o desconexión temporal.',
          effect: 'Reduce reconstrucciones tras reinicio sucio de horas a segundos; coste muy bajo en NVMe rápidos (ligero overhead de metadatos en RAID1/10/5).',
          dependsOn: 'Nivel RAID (no aplica a RAID 0).',
          tuningCriteria: 'Recomendado en RAID 1, 10 y 5 en servidores de producción.',
        },
        formatPreview: () => `--bitmap=internal`,
      }
    );
  }

  if (config.stack.lvm) {
    layerParams.push(
      {
        id: 'lvm_dataalignment',
        scope: 'lvm',
        flagLabel: 'pvcreate --dataalignment',
        title: 'Alineación de datos PV (PE0)',
        recommended: true,
        inputType: 'number',
        unit: 'KiB',
        min: 1024,
        max: 65536,
        step: 1024,
        defaultValue: String(layers.lvmDataAlignmentKiB),
        legend: {
          functionality: 'Alinea el inicio del área de datos del Physical Volume (primer Physical Extent) tras la cabecera LVM2.',
          effect: 'Garantiza que todos los Logical Volumes hereden la alineación a A y al stripe completo del RAID.',
          range: '1024 KiB (1 MiB) – 65536 KiB (64 MiB); debe ser múltiplo de max(A, stripe_RAID).',
          dependsOn: 'Unidad Maestra A y, si LVM va sobre RAID, múltiplo exacto de chunk × N_data.',
          tuningCriteria: 'Usa el mínimo común múltiplo de A y el stripe RAID (calculado automáticamente).',
        },
        formatPreview: (v) => `--dataalignment ${v}k`,
      },
      {
        id: 'lvm_pesize',
        scope: 'lvm',
        flagLabel: 'vgcreate --physicalextentsize',
        title: 'Tamaño de Physical Extent (PE)',
        recommended: true,
        inputType: 'number',
        unit: 'MiB',
        min: 4,
        max: 64,
        step: 4,
        defaultValue: String(layers.lvmPhysicalExtentMiB),
        legend: {
          functionality: 'Define la granularidad con la que LVM asigna bloques a cada Logical Volume.',
          effect: 'Si el PE es múltiplo de A (ej. 8 MiB o 16 MiB), CUALQUIER LV nuevo o redimensionado empieza y termina exactamente en fronteras de Superblock NAND.',
          range: '4 MiB – 64 MiB (potencia de 2; defecto LVM es 4 MiB, insuficiente si A = 8 o 16 MiB).',
          dependsOn: 'Unidad Maestra A y tamaño de franja RAID.',
          tuningCriteria: 'Fija PE ≥ A (y múltiplo de stripe RAID). Esto protege la alineación cuando crees LVs adicionales o snapshots.',
        },
        formatPreview: (v) => `--physicalextentsize ${v}M`,
      },
      {
        id: 'lvm_zero',
        scope: 'lvm',
        flagLabel: '--dataalignmentoffset 0',
        title: 'Forzar offset 0 explícito',
        recommended: false,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Anula cualquier detección errónea de alignment_offset del kernel y fija desplazamiento adicional a 0.',
          effect: 'Útil cuando el kernel reporta offsets heredados sobre dispositivos virtualizados o adaptadores NVMe/RAID.',
          dependsOn: 'Partición GPT ya alineada exactamente a A.',
          tuningCriteria: 'Actívalo si `cat /sys/block/.../alignment_offset` devuelve valores anómalos.',
        },
        formatPreview: () => `--dataalignmentoffset 0`,
      }
    );
  }

  if (config.stack.luks2) {
    layerParams.push(
      {
        id: 'luks_align_payload',
        scope: 'luks2',
        flagLabel: '--align-payload=',
        title: 'Alineación del payload LUKS2',
        recommended: true,
        inputType: 'number',
        unit: 'sect. 512 B',
        min: 2048,
        max: 131072,
        step: 2048,
        defaultValue: String(layers.luksPayloadAlignSectors512),
        legend: {
          functionality: 'Desplaza el inicio de los datos cifrados tras la cabecera LUKS2 (normalmente 16 MiB) a un múltiplo exacto en unidades de 512 bytes.',
          effect: 'Impide que la cabecera LUKS2 desplace el filesystem (o el PV de LVM) fuera del Erase Block NAND o del stripe RAID.',
          range: '2048 (1 MiB) – 131072 (64 MiB) en sectores de 512 B (incluso en discos 4Kn, cryptsetup mide --align-payload en unidades de 512 B).',
          dependsOn: 'max(A, stripe_RAID). Fórmula: align_bytes / 512 (ej. 8 MiB = 16384; 16 MiB = 32768).',
          tuningCriteria: 'Nunca bajes de A_bytes / 512; si apilas RAID → LVM → LUKS2, asegúrate de que sea múltiplo del stripe RAID.',
        },
        formatPreview: (v) => `--align-payload=${v}`,
      },
      {
        id: 'luks_no_workqueue',
        scope: 'luks2',
        flagLabel: '--perf-no_read_workqueue --perf-no_write_workqueue',
        title: 'Bypass de colas kworker dm-crypt',
        recommended: true,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Desactiva las colas de trabajo internas de dm-crypt y ejecuta el cifrado en línea en el contexto de E/S del NVMe.',
          effect: 'En SSD NVMe rápidos puede duplicar los IOPS aleatorios 4K y reducir la latencia a la mitad (disponible desde Linux 5.9).',
          dependsOn: 'Kernel Linux ≥ 5.9 y CPU con AES-NI / ARMv8 Crypto.',
          tuningCriteria: 'Imprescindible en NVMe PCIe 3.0/4.0/5.0. Se persiste en la cabecera LUKS2 con --persistent.',
        },
        formatPreview: () => `--perf-no_read_workqueue --perf-no_write_workqueue`,
      },
      {
        id: 'luks_cipher',
        scope: 'luks2',
        flagLabel: '--cipher',
        title: 'Cifrado simétrico (--cipher)',
        recommended: false,
        inputType: 'select',
        options: [
          { value: 'aes-xts-plain64:512', label: 'aes-xts-plain64 · 512-bit (AES-NI / ARM Crypto)' },
          { value: 'aes-xts-plain64:256', label: 'aes-xts-plain64 · 256-bit (Menor sobrecoste)' },
          { value: 'xchacha20,aes-adiantum-plain64:256', label: 'Adiantum XChaCha20 (CPUs sin AES-NI)' },
        ],
        defaultValue:
          tuning.cpuProfile === 'low_power' ? 'xchacha20,aes-adiantum-plain64:256' : 'aes-xts-plain64:512',
        legend: {
          functionality: 'Define el algoritmo de cifrado de bloque y longitud de clave del volumen LUKS2.',
          effect: 'aes-xts-plain64 (512-bit = dos claves AES-256) alcanza varios GB/s con AES-NI; Adiantum evita cuellos de botella en CPUs ARM/embebidas sin aceleración AES.',
          dependsOn: 'Instrucciones de cifrado de la CPU (aes-ni / ARMv8 aes).',
          tuningCriteria: 'Usa aes-xts-plain64 con 512-bit en servidores x86_64/ARM64 modernos; cambia a Adiantum solo si tu CPU carece de AES por hardware.',
        },
        formatPreview: (v) => {
          const [cipher, keySize] = v.split(':');
          return `--cipher ${cipher} --key-size ${keySize}`;
        },
      },
      {
        id: 'luks_allow_discards',
        scope: 'luks2',
        flagLabel: '--allow-discards --persistent',
        title: 'Permitir paso de TRIM/Discard a NVMe',
        recommended: true,
        inputType: 'boolean',
        defaultValue: 'true',
        legend: {
          functionality: 'Autoriza que los comandos fstrim periódicos atraviesen la capa dm-crypt hasta el FTL del SSD NVMe.',
          effect: 'Sin esta opción, el SSD nunca recupera bloques borrados, el WAF se dispara y el rendimiento sostenido colapsa.',
          dependsOn: 'Modelo de amenaza: expone qué sectores están vacíos vs usados (aceptable en casi todos los servidores Linux; se combina con fstrim.timer).',
          tuningCriteria: 'Mantener activo salvo entornos de máxima seguridad forense donde prefieras sobreprovisionar al 20% sin TRIM.',
        },
        formatPreview: () => `--allow-discards --persistent`,
      }
    );
  }

  return [...fsParams, ...layerParams];
}

export function isParamEnabled(param: TuningParameterDef, tuning: FilesystemTuningConfig): boolean {
  if (param.id in tuning.enabledParams) {
    return Boolean(tuning.enabledParams[param.id]);
  }
  return param.recommended;
}

/**
 * Valida estrictamente el valor de un parámetro del catálogo antes de interpolarlo
 * en comandos mkfs / mdadm / pvcreate / vgcreate / cryptsetup / zpool.
 */
export function sanitizeCatalogParamValue(param: TuningParameterDef, rawValue: unknown): string {
  const str = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue ?? '').trim();
  if (!str) return param.defaultValue;

  if (param.inputType === 'boolean') {
    return str === 'false' ? 'false' : 'true';
  }

  if (param.inputType === 'select') {
    const allowed = param.options?.map((o) => o.value) ?? [];
    if (allowed.length > 0) {
      return allowed.includes(str) ? str : param.defaultValue;
    }
    return /^[a-zA-Z0-9._:-]+$/.test(str) ? str : param.defaultValue;
  }

  if (param.inputType === 'number') {
    const parsed = Number(str);
    if (!Number.isFinite(parsed)) return param.defaultValue;
    const min = typeof param.min === 'number' ? param.min : 0;
    const max = typeof param.max === 'number' ? param.max : 1_000_000_000;
    return String(clampFiniteInt(parsed, min, max, Number(param.defaultValue) || min));
  }

  return /^[a-zA-Z0-9._:/-]+$/.test(str) ? str.slice(0, 64) : param.defaultValue;
}

export function getParamValue(param: TuningParameterDef, tuning: FilesystemTuningConfig): string {
  if (param.id in tuning.paramValues && tuning.paramValues[param.id] !== '') {
    return sanitizeCatalogParamValue(param, tuning.paramValues[param.id]);
  }
  return sanitizeCatalogParamValue(param, param.defaultValue);
}

/**
 * Builds the exact mkfs / zpool command arguments string for a given partition
 * honoring every checked optimal & optional parameter and customized numeric values.
 */
export function buildMkfsCommandForPartition(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  layers: LayerParameters,
  safeName: string,
  mountPoint: string,
  blockTarget: string,
  precomputed?: {
    tuning?: FilesystemTuningConfig;
    paramMap?: Map<string, TuningParameterDef>;
  }
): string {
  const tuning = precomputed?.tuning ?? resolveTuningConfig(config);
  const byId =
    precomputed?.paramMap ??
    new Map(
      getFilesystemParameterCatalog(config.filesystem, config, profile, layers)
        .filter((p) => p.scope === 'fs')
        .map((p) => [p.id, p])
    );
  const on = (id: string) => {
    const p = byId.get(id);
    return p ? isParamEnabled(p, tuning) : false;
  };
  const val = (id: string) => {
    const p = byId.get(id);
    return p ? getParamValue(p, tuning) : '';
  };

  const cleanLabel = sanitizeSafeIdentifier(safeName, 16, 'data');
  const cleanMount = sanitizeMountPoint(mountPoint, '/mnt/data');
  const cleanTarget = sanitizeLinuxDevicePath(blockTarget, '/dev/nvme0n1p2');

  if (config.filesystem === 'xfs') {
    const parts: string[] = ['mkfs.xfs -f'];
    if (on('xfs_bsize')) parts.push(`-b size=${val('xfs_bsize')}`);
    if (on('xfs_ssize')) parts.push(`-s size=${val('xfs_ssize')}`);

    const dOpts: string[] = [];
    if (on('xfs_su_sw')) dOpts.push(`su=${Math.max(4, Number(val('xfs_su_sw')) || 128) * 1024}`);
    if (on('xfs_sw_mult')) dOpts.push(`sw=${Math.max(1, Number(val('xfs_sw_mult')) || 1)}`);
    if (on('xfs_agcount')) {
      dOpts.push(`agcount=${Math.max(1, Number(val('xfs_agcount')) || 4)}`);
    } else if (on('xfs_agsize')) {
      dOpts.push(`agsize=${Math.max(16, Number(val('xfs_agsize')) || 1024)}m`);
    }
    if (dOpts.length > 0) parts.push(`-d ${dOpts.join(',')}`);

    const mOpts: string[] = [];
    if (on('xfs_meta_v5')) mOpts.push('crc=1,finobt=1');
    if (on('xfs_reflink_rmap')) mOpts.push('reflink=1,rmapbt=1');
    if (on('xfs_bigtime')) mOpts.push('bigtime=1,inobtcount=1');
    if (mOpts.length > 0) parts.push(`-m ${mOpts.join(',')}`);

    if (on('xfs_isize')) parts.push(`-i size=${val('xfs_isize')}`);
    if (on('xfs_lsize')) parts.push(`-l size=${val('xfs_lsize')}`);
    if (on('xfs_nodiscard')) parts.push('-K');

    parts.push(`-L "${cleanLabel.slice(0, 12)}"`);
    parts.push(`"${cleanTarget}"`);
    return parts.join(' ');
  }

  if (config.filesystem === 'ext4') {
    const parts: string[] = ['mkfs.ext4 -F'];
    if (on('ext4_bsize')) parts.push(`-b ${val('ext4_bsize')}`);
    if (on('ext4_reserved_pct')) parts.push(`-m ${val('ext4_reserved_pct')}`);
    if (on('ext4_inode_size')) parts.push(`-I ${val('ext4_inode_size')}`);
    if (on('ext4_bytes_per_inode')) parts.push(`-i ${val('ext4_bytes_per_inode')}`);
    if (on('ext4_journal_size')) parts.push(`-J size=${val('ext4_journal_size')}`);

    const eOpts: string[] = [];
    if (on('ext4_stride')) eOpts.push(`stride=${Math.max(1, Number(val('ext4_stride')) || 1)}`);
    if (on('ext4_stripe_width')) eOpts.push(`stripe_width=${Math.max(1, Number(val('ext4_stripe_width')) || 1)}`);
    if (on('ext4_no_lazy')) eOpts.push('lazy_itable_init=0,lazy_journal_init=0');
    if (on('ext4_nodiscard')) eOpts.push('nodiscard');
    if (eOpts.length > 0) parts.push(`-E ${eOpts.join(',')}`);

    const oOpts: string[] = [];
    if (on('ext4_base_features')) oOpts.push('metadata_csum,64bit,extent,dir_index');
    if (on('ext4_fast_commit')) oOpts.push('fast_commit,orphan_file');
    if (oOpts.length > 0) parts.push(`-O ${oOpts.join(',')}`);

    parts.push(`-L "${cleanLabel.slice(0, 16)}"`);
    parts.push(`"${cleanTarget}"`);
    return parts.join(' ');
  }

  if (config.filesystem === 'btrfs') {
    const parts: string[] = ['mkfs.btrfs -f'];
    if (on('btrfs_sectorsize')) parts.push(`-s ${val('btrfs_sectorsize')}`);
    if (on('btrfs_nodesize')) parts.push(`-n ${val('btrfs_nodesize')}`);
    if (on('btrfs_csum')) parts.push(`--csum ${val('btrfs_csum')}`);
    if (on('btrfs_meta_dup')) parts.push('-m dup');
    if (on('btrfs_modern_features')) parts.push('-O block-group-tree,no-holes,free-space-tree');
    if (on('btrfs_nodiscard')) parts.push('-K');
    parts.push(`-L "${cleanLabel.slice(0, 16)}"`);
    parts.push(`"${cleanTarget}"`);
    return parts.join(' ');
  }

  if (config.filesystem === 'f2fs') {
    const parts: string[] = ['mkfs.f2fs -f'];
    if (on('f2fs_wsize')) parts.push(`-w ${val('f2fs_wsize')}`);
    if (on('f2fs_segs_per_sec')) parts.push(`-s ${Math.max(1, Number(val('f2fs_segs_per_sec')) || 1)}`);
    if (on('f2fs_zones')) parts.push(`-z ${Math.max(1, Number(val('f2fs_zones')) || 1)}`);
    if (on('f2fs_op')) parts.push(`-o ${Math.max(1, Number(val('f2fs_op')) || 5)}`);

    const oOpts: string[] = [];
    if (on('f2fs_base_o')) oOpts.push('extra_attr,inode_checksum,sb_checksum');
    if (on('f2fs_compression')) oOpts.push('compression,flexible_inline_xattr');
    if (oOpts.length > 0) parts.push(`-O ${oOpts.join(',')}`);
    if (on('f2fs_nodiscard')) parts.push('-t 0');

    parts.push(`-l "${cleanLabel.slice(0, 16)}"`);
    parts.push(`"${cleanTarget}"`);
    return parts.join(' ');
  }

  // ZFS
  const poolName = `zpool_${cleanLabel}`;
  const parts: string[] = ['zpool create -f'];
  if (on('zfs_ashift')) parts.push(`-o ashift=${val('zfs_ashift')}`);
  if (on('zfs_autotrim')) parts.push('-o autotrim=off');
  if (on('zfs_compression')) parts.push(`-O compression=${val('zfs_compression')}`);
  if (on('zfs_atime_xattr')) parts.push('-O atime=off -O xattr=sa');
  if (on('zfs_recordsize')) parts.push(`-O recordsize=${val('zfs_recordsize')}`);
  if (on('zfs_checksum')) parts.push(`-O checksum=${val('zfs_checksum')}`);
  if (on('zfs_dnodesize')) parts.push('-O dnodesize=auto');
  if (on('zfs_logbias')) parts.push('-O logbias=throughput');
  parts.push(`-O mountpoint="${cleanMount}"`);
  parts.push(`"${poolName}" "${cleanTarget}"`);
  return parts.join(' ');
}

/**
 * Computes the ordered layer pipeline (e.g. GPT -> RAID -> LVM -> LUKS2 -> FS
 * or GPT -> RAID -> LUKS2 -> LVM -> FS) explaining exact alignment propagation.
 */
export function buildStackPipeline(
  config: OptimizerConfig,
  layers: LayerParameters
): {
  steps: StackPipelineStep[];
  stackOrder: StackOrder;
  multiLayerSummary: string;
} {
  const tuning = resolveTuningConfig(config);
  const stackOrder = tuning.stackOrder;
  const steps: StackPipelineStep[] = [];
  const dev = sanitizeLinuxDevicePath(config.devicePath);
  const partNode = getPartitionNode(dev, 2);

  steps.push({
    id: 'gpt',
    orderIndex: 1,
    label: 'GPT (sgdisk)',
    deviceExample: partNode,
    alignmentKey: 'Inicio y tamaño',
    alignmentValue: `Múltiplo de A = ${layers.masterAlignmentMiB} MiB (${layers.masterAlignmentSectors} sect.)`,
    relationNote: 'Ancla la base física: toda capa superior hereda el desplazamiento cero respecto al Superblock NAND.',
  });

  let currentDev = partNode;
  const raidStripeKiB = layers.raidChunkKiB * layers.raidDataDisks;

  if (config.stack.raidMdadm) {
    currentDev = '/dev/md/data';
    steps.push({
      id: 'raid',
      orderIndex: steps.length + 1,
      label: `RAID${config.raidLevel} (mdadm ×${config.raidDevices})`,
      deviceExample: currentDev,
      alignmentKey: 'chunk / data-offset',
      alignmentValue: `${layers.raidChunkKiB} KiB · stripe ${raidStripeKiB} KiB · offset ${layers.masterAlignmentMiB} MiB`,
      relationNote: `Superbloque 1.2 con --data-offset=${layers.masterAlignmentMiB}M preserva A. Propaga su=${layers.raidChunkKiB} KiB y N_data=${layers.raidDataDisks} discos hacia arriba.`,
    });
  }

  const pushLvm = () => {
    currentDev = '/dev/vg_data/lv_data';
    steps.push({
      id: 'lvm',
      orderIndex: steps.length + 1,
      label: 'LVM2 (PV/VG/LV)',
      deviceExample: currentDev,
      alignmentKey: 'dataalignment / PE',
      alignmentValue: `${layers.lvmDataAlignmentKiB} KiB · PE ${layers.lvmPhysicalExtentMiB} MiB`,
      relationNote: config.stack.raidMdadm
        ? `Alinea PE0 a ${layers.lvmDataAlignmentKiB} KiB (múltiplo común de A=${layers.masterAlignmentMiB} MiB y stripe RAID ${raidStripeKiB} KiB). Cada LV inicia en frontera exacta.`
        : `PE de ${layers.lvmPhysicalExtentMiB} MiB asegura que al crear o extender volúmenes lógicos nunca se cruce un Erase Block NAND.`,
    });
  };

  const pushLuks = () => {
    currentDev = '/dev/mapper/crypt_data';
    steps.push({
      id: 'luks2',
      orderIndex: steps.length + 1,
      label: 'LUKS2 (dm-crypt)',
      deviceExample: currentDev,
      alignmentKey: 'align-payload / sector',
      alignmentValue: `${layers.luksPayloadAlignSectors512} × 512 B (${Math.round((layers.luksPayloadAlignSectors512 * 512) / (1024 * 1024))} MiB) · sector ${config.lbaSize} B`,
      relationNote:
        stackOrder === 'raid-lvm-luks-fs' && config.stack.lvm
          ? 'Sobre LVM: permite claves/cifrado independientes por LV; la cabecera LUKS2 se rellena hasta un múltiplo exacto de A antes del filesystem.'
          : 'Bajo LVM (o directo): una sola clave cifra todos los LVs y metadatos LVM; payload alineado a A + --perf-no_*_workqueue evita cuello de botella.',
    });
  };

  if (stackOrder === 'raid-lvm-luks-fs') {
    if (config.stack.lvm) pushLvm();
    if (config.stack.luks2) pushLuks();
  } else {
    if (config.stack.luks2) pushLuks();
    if (config.stack.lvm) pushLvm();
  }

  const fsAlignmentSummary =
    config.filesystem === 'xfs'
      ? `su=${Math.round(layers.xfsSuBytes / 1024)} KiB, sw=${layers.xfsSw} (${Math.round((layers.xfsSuBytes * layers.xfsSw) / 1024)} KiB)`
      : config.filesystem === 'ext4'
        ? `stride=${layers.ext4Stride}, stripe_width=${layers.ext4StripeWidth}`
        : config.filesystem === 'zfs'
          ? `ashift=${layers.zfsAshift} (${Math.pow(2, layers.zfsAshift) / 1024} KiB)`
          : config.filesystem === 'f2fs'
            ? `section=${layers.f2fsSegsPerSec * 2} MiB (-s ${layers.f2fsSegsPerSec})`
            : `sectorsize=4 KiB, nodesize=16 KiB`;

  steps.push({
    id: 'fs',
    orderIndex: steps.length + 1,
    label: `Filesystem (${config.filesystem.toUpperCase()})`,
    deviceExample: currentDev,
    alignmentKey: 'Geometría mkfs',
    alignmentValue: fsAlignmentSummary,
    relationNote:
      'Recibe el bloque lógico ya alineado a A en toda la pila y alinea sus Allocation Groups / Block Groups / secciones al ancho efectivo.',
  });

  const activeMiddleCount = [config.stack.raidMdadm, config.stack.lvm, config.stack.luks2].filter(Boolean).length;
  let multiLayerSummary: string;
  if (activeMiddleCount === 0) {
    multiLayerSummary = `Acceso directo GPT → ${config.filesystem.toUpperCase()}: cero cabeceras intermedias; latencia mínima y propagación directa de optimal_io_size y A (${layers.masterAlignmentMiB} MiB).`;
  } else if (activeMiddleCount === 1) {
    multiLayerSummary = `1 capa intermedia activa: su cabecera se acolcha a un múltiplo exacto de A (${layers.masterAlignmentMiB} MiB) para mantener invariante el desplazamiento físico NAND.`;
  } else {
    const chain = steps.map((s) => s.label.split(' ')[0]).join(' → ');
    multiLayerSummary =
      stackOrder === 'raid-lvm-luks-fs'
        ? `Pila compuesta (${chain}): regla de oro — cada capa debe alinear su inicio de datos al múltiplo común (${layers.stackedAlignmentMiB} MiB) y propagar discard/TRIM hasta el NVMe. En LVM → LUKS2 puedes aislar claves por volumen lógico, pero debes activar --allow-discards en cada contenedor LUKS2 y issue_discards = 1 en /etc/lvm/lvm.conf.`
        : `Pila compuesta (${chain}): regla de oro — en LUKS2 → LVM los metadatos LVM quedan cifrados y basta un único desbloqueo al arrancar; el PV dentro de /dev/mapper/ hereda --dataalignment=${layers.lvmDataAlignmentKiB}k y requiere --allow-discards en LUKS2 + issue_discards = 1 en lvm.conf.`;
  }

  return { steps, stackOrder, multiLayerSummary };
}

/**
 * Generates "Para sibaritas" post-format tuning recommendations tailored to FS, CPU, and stack.
 */
export function buildSibaritasGuide(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  layers: LayerParameters
): SibaritasItem[] {
  const tuning = resolveTuningConfig(config);
  const dev = sanitizeLinuxDevicePath(config.devicePath);
  const targetBlock = config.stack.luks2
    ? '/dev/mapper/crypt_data'
    : config.stack.lvm
      ? '/dev/vg_data/lv_data'
      : config.stack.raidMdadm
        ? '/dev/md/data'
        : getPartitionNode(dev, 2);

  const cpuCrcNote =
    tuning.cpuProfile === 'x86_modern'
      ? 'CPU x86_64 moderna (SSE4.2 / AES-NI / AVX2): CRC32C por hardware consume <0.5% CPU; xxHash64 y BLAKE3 aprovechan AVX2; AES-XTS-512 en LUKS2 supera 4 GB/s por núcleo.'
      : tuning.cpuProfile === 'arm64_server'
        ? 'CPU ARM64 servidor (ARMv8.1 CRC32 / Crypto / NEON): CRC32C es nativo en hardware; verifica `lscpu` para confirmar `aes` y `sha2` antes de elegir sha256; xxhash/blake3 escalan muy bien con NEON.'
        : 'CPU modesta / sin aceleración criptográfica HW: prioriza estrictamente `crc32c` o `fletcher4` (evita sha256/blake2 en Btrfs/ZFS) y valora `Adiantum` en LUKS2 o `lz4` frente a `zstd` para no saturar CPU.';

  const items: SibaritasItem[] = [];

  if (config.filesystem === 'ext4') {
    items.push(
      {
        id: 'sib-ext4-checks',
        category: 'Chequeos e Intervalos',
        title: 'Intervalo de chequeos (tune2fs -c / -i) y e2scrub online',
        summary:
          'Desactiva chequeos forzados bloqueantes al arranque (que causan caídas en reinicios) y delega la verificación a e2scrub o ventanas planificadas cada 180 días.',
        hardwareNote:
          'En NVMe con metadata_csum activo los errores se detectan al vuelo; si prefieres revisión periódica conservadora usa `-c 60 -i 180d` en lugar de `0`.',
        command: `sudo tune2fs -c 0 -i 0 "${targetBlock}"\n# Alternativa conservadora (cada 60 montajes o 180 días):\n# sudo tune2fs -c 60 -i 180d "${targetBlock}"\n${config.stack.lvm ? '# Sobre LVM puedes habilitar verificación online sin desmontar:\nsudo systemctl enable --now e2scrub_all.timer' : '# Programa revisión offline en mantenimiento con fsck.ext4 -f -n'}`,
      },
      {
        id: 'sib-ext4-inodes',
        category: 'Inodos y Estructura',
        title: 'Reserva root, errores y optimización de metadatos (tune2fs)',
        summary:
          'Ajusta la reserva root a 1% (0% en datos puros), fija política ante errores y activa fast_commit si no se pasó en mkfs.',
        hardwareNote: `Con ${config.opPercent}% de OP estático ya en GPT, mantener el 5% reservado de Ext4 desperdicia ~${Math.round(profile.nominalCapacityGB.value * 0.05)} GB.`,
        command: `sudo tune2fs -m 1 -e remount-ro -O fast_commit "${targetBlock}"\n# Para particiones de datos puras sin sistema operativo:\n# sudo tune2fs -m 0 "${targetBlock}"`,
      },
      {
        id: 'sib-ext4-crc',
        category: 'CRCs y Hardware (CPU)',
        title: 'Verificación de aceleración CRC32C en CPU y kernel',
        summary:
          'Confirma que el kernel usa el driver hardware `crc32c-intel` / `crc32c-arm64` para metadata_csum y JBD2.',
        hardwareNote: cpuCrcNote,
        command: `grep -m1 -oE 'sse4_2|crc32|aes|avx2|sha_ni' /proc/cpuinfo | sort -u\ngrep -A3 'name.*: crc32c' /proc/crypto`,
      },
      {
        id: 'sib-ext4-extjournal',
        category: 'Metadatos Externos',
        title: 'Journal JBD2 externo en dispositivo con PLP (opcional)',
        summary:
          'Separar el journal Ext4 a un NVMe enterprise de ultra-baja latencia (ej. Optane / SLC con PLP) desacopla el tráfico de metadatos fsync() de la NAND TLC/QLC principal.',
        hardwareNote:
          'Solo aporta ganancia real si el SSD principal es QLC o DRAM-less y el dispositivo del journal dispone de Power-Loss Protection (PLP) por hardware.',
        command: `# SOLO si dispones de partición dedicada /dev/nvme1n1p1 (ej. 1 GiB con PLP):\n# sudo mke2fs -O journal_dev -b 4096 /dev/nvme1n1p1\n# sudo tune2fs -O ^has_journal "${targetBlock}"\n# sudo tune2fs -J device=/dev/nvme1n1p1 "${targetBlock}"`,
        caution: 'Si el dispositivo del journal externo falla sin RAID1, el sistema de archivos queda inconsistente. Usa siempre espejo RAID1 o PLP hardware.',
      }
    );
  } else if (config.filesystem === 'xfs') {
    items.push(
      {
        id: 'sib-xfs-checks',
        category: 'Chequeos e Intervalos',
        title: 'Scrubbing online con xfs_scrub_all.timer',
        summary:
          'XFS no ejecuta fsck al arrancar (reproduce el log en milisegundos). Para detectar corrupción latente en frío, habilita el verificador online xfs_scrub.',
        hardwareNote:
          'Requiere XFS v5 (`crc=1`) y `rmapbt=1` (habilitable en los parámetros opcionales de arriba) en kernels Linux ≥ 5.15.',
        command: `sudo systemctl enable --now xfs_scrub_all.timer\n# Comprobación manual sin escritura:\nsudo xfs_scrub -n /srv/data`,
      },
      {
        id: 'sib-xfs-crc',
        category: 'CRCs y Hardware (CPU)',
        title: 'CRC32C por hardware y verificación de metadatos v5',
        summary:
          'XFS v5 calcula CRC32C en cada bloque de metadatos y cabecera de log; confirma aceleración hardware y latencia de logbufs.',
        hardwareNote: cpuCrcNote,
        command: `xfs_info /srv/data\ngrep -A3 'name.*: crc32c' /proc/crypto`,
      },
      {
        id: 'sib-xfs-inodes',
        category: 'Inodos y Estructura',
        title: 'Inodos 64-bit, factor de fragmentación y logbufs',
        summary:
          'Asegura montaje con `inode64` (defecto en kernels recientes), `logbufs=8,logbsize=256k` y audita fragmentación periódicamente con `xfs_db` / `xfs_fsr`.',
        hardwareNote:
          'En NVMe nunca ejecutes `xfs_fsr` agresivo a diario porque genera escrituras innecesarias (WAF); úsalo solo si la fragmentación supera el 15–20%.',
        command: `sudo xfs_db -r -c frag "${targetBlock}"\n# Ajuste de etiqueta/UUID sin reformatear:\n# sudo xfs_admin -L "DATA_NVME" "${targetBlock}"`,
      },
      {
        id: 'sib-xfs-extlog',
        category: 'Metadatos Externos',
        title: 'Journal externo XFS (-l logdev) + dispositivo Realtime',
        summary:
          'XFS permite separar el log de transacciones (`logdev`) a un NVMe SLC/Optane de baja latencia e incluso usar `-l sunit` alineado.',
        hardwareNote:
          'Especialmente efectivo en arrays RAID5/6 o NVMe QLC con cargas intensivas de NFS sync o PostgreSQL WAL.',
        command: `# Al formatear con log externo dedicado (/dev/nvme1n1p1):\n# sudo mkfs.xfs -f -l logdev=/dev/nvme1n1p1,size=512m -d su=${layers.xfsSuBytes},sw=${layers.xfsSw} "${targetBlock}"\n# En /etc/fstab añade la opción: logdev=/dev/nvme1n1p1`,
        caution: 'Requiere especificar `logdev=...` en cada montaje (/etc/fstab) y proteger el dispositivo de log con RAID1 + PLP.',
      }
    );
  } else if (config.filesystem === 'btrfs') {
    items.push(
      {
        id: 'sib-btrfs-scrub',
        category: 'Chequeos e Intervalos',
        title: 'Scrub mensual automatizado y balanceo selectivo',
        summary:
          'Programa `btrfs scrub` mensual para validar todos los checksums de datos/metadatos y evita `btrfs balance` completos sin filtro `-dusage` (matan el TBW).',
        hardwareNote:
          'Un balance sin filtro reescribe todo el disco NVMe disparando el WAF. Filtra siempre con `-dusage=25 -musage=25`.',
        command: `sudo btrfs scrub start -Bd /srv/data\n# Mantenimiento ligero solo de chunks casi vacíos:\nsudo btrfs balance start -dusage=25 -musage=25 /srv/data`,
      },
      {
        id: 'sib-btrfs-crc',
        category: 'CRCs y Hardware (CPU)',
        title: 'Selección de Checksum y compresión ZSTD según CPU',
        summary:
          'Evalúa el impacto en CPU del algoritmo `--csum` (crc32c vs xxhash vs blake2) y nivel de `compress=zstd:1..3`.',
        hardwareNote: cpuCrcNote,
        command: `sudo btrfs inspect-internal dump-super "${targetBlock}" | grep -E 'csum_type|nodesize|sectorsize'\n# Desactivar CoW únicamente en directorios de BD/VM si buscas máxima latencia:\n# sudo chattr +C /var/lib/postgresql`,
      },
      {
        id: 'sib-btrfs-meta',
        category: 'Metadatos Externos',
        title: 'Separación de subvolúmenes y nodatacow selectivo',
        summary:
          'Btrfs no usa journal externo, pero separar `@var_log`, `@db` y `@snapshots` en subvolúmenes independientes evita que los snapshots bloqueen la liberación de espacio y permite aplicar `chattr +C` solo donde toca.',
        hardwareNote: 'Recuerda que `chattr +C` (nodatacow) también desactiva checksums en esos ficheros; úsalo solo cuando la BD/hipervisor gestiona sus propios checksums.',
        command: `sudo btrfs subvolume create /srv/data/@app\nsudo btrfs subvolume create /srv/data/@snapshots`,
      }
    );
  } else if (config.filesystem === 'zfs') {
    items.push(
      {
        id: 'sib-zfs-scrub',
        category: 'Chequeos e Intervalos',
        title: 'Scrub mensual + zpool trim semanal (sin autotrim continuo)',
        summary:
          'Separa el `zpool scrub` (integridad de datos) del `zpool trim` (mantenimiento FTL NAND) en ventanas distintas para evitar contención de I/O.',
        hardwareNote: 'Configura los timers nativos de OpenZFS para mantener WAF bajo y detectar bit-rot proactivamente.',
        command: `sudo systemctl enable --now zfs-scrub-monthly@zpool_data.timer\n# TRIM semanal programado (cron / systemd):\n# 0 3 * * 0 /sbin/zpool trim zpool_data`,
      },
      {
        id: 'sib-zfs-crc',
        category: 'CRCs y Hardware (CPU)',
        title: 'Checksum, ARC máximo y compresión según CPU/RAM',
        summary:
          'Limita `zfs_arc_max` si el servidor comparte RAM con bases de datos/KVM y verifica la velocidad SIMD de checksums.',
        hardwareNote: cpuCrcNote,
        command: `cat /proc/spl/kstat/zfs/fletcher_4_bench 2>/dev/null || zfs get checksum,compression,recordsize,ashift zpool_data\n# Limitar ARC (ej. 8 GiB) en /etc/modprobe.d/zfs.conf:\n# options zfs zfs_arc_max=8589934592`,
      },
      {
        id: 'sib-zfs-special',
        category: 'Metadatos Externos',
        title: 'Special Allocation Vdev (metadatos) y SLOG con PLP',
        summary:
          'ZFS permite asignar un par RAID1 de NVMe enterprise como `special` vdev (almacena metadatos y `special_small_blocks`) y/o `log` (SLOG para NFS/BD sync).',
        hardwareNote:
          'El Special Vdev es crítico: si falla sin espejo pierdes el pool entero. Usa siempre al menos mirror de 2 discos enterprise con PLP.',
        command: `# Ejemplo conceptual (requiere 2 NVMe enterprise mirror con PLP):\n# sudo zpool add zpool_data special mirror /dev/disk/by-id/nvme-meta1 /dev/disk/by-id/nvme-meta2\n# sudo zfs set special_small_blocks=16K zpool_data`,
        caution: 'Nunca uses un único NVMe consumer sin PLP como Special Vdev o SLOG.',
      }
    );
  } else {
    // F2FS
    items.push(
      {
        id: 'sib-f2fs-gc',
        category: 'Chequeos e Intervalos',
        title: 'Ajuste del Garbage Collector y fsck.f2fs',
        summary:
          'Verifica el estado de segmentación F2FS y permite GC en segundo plano suave (`gc_merge`, `atgc` en kernels 5.10+).',
        hardwareNote: 'En NVMe con OP estático ≥10%, F2FS mantiene tasas sostenidas muy estables si las secciones coinciden con A.',
        command: `sudo dump.f2fs -d 1 "${targetBlock}" | grep -E 'segs_per_sec|overprov|feature'\n# Montaje avanzado con Age-Threshold GC:\n# mount -o remount,atgc,gc_merge /srv/data`,
      },
      {
        id: 'sib-f2fs-crc',
        category: 'CRCs y Hardware (CPU)',
        title: 'Checksums de inodo/superbloque y compresión selectiva',
        summary:
          'Activa `inode_checksum` y `sb_checksum` con CRC32C hardware y aplica compresión solo en rutas ricas en texto/logs.',
        hardwareNote: cpuCrcNote,
        command: `grep -A3 'name.*: crc32c' /proc/crypto\n# Activar compresión en un directorio concreto:\n# sudo chattr +c /srv/data/logs`,
      }
    );
  }

  // Common post-creation alignment audit for all filesystems & stacks
  items.push({
    id: 'sib-audit-alignment',
    category: 'Auditoría Post-Creación',
    title: 'Auditoría de alineación real de toda la pila',
    summary:
      'Verifica tras formatear que cada capa reporta `ALIGNMENT=0`, sectores lógicos/físicos exactos y offsets múltiplos de A.',
    hardwareNote:
      'Si `lsblk -t` muestra `ALIOFF > 0` o `PHY-SEC != LOG-SEC` inesperados, alguna capa intermedia ha perdido la alineación.',
    command: [
      `lsblk -t -o NAME,ALIGNMENT,MIN-IO,OPT-IO,PHY-SEC,LOG-SEC,DISC-GRAN "${dev}"`,
      config.stack.raidMdadm ? 'sudo mdadm --detail /dev/md/* | grep -E "Chunk Size|Data Offset|Layout"' : null,
      config.stack.lvm ? 'sudo pvs -o pv_name,pe_start,vg_extent_size --units k' : null,
      config.stack.luks2 ? `sudo cryptsetup luksDump "${config.stack.lvm && tuning.stackOrder === 'raid-lvm-luks-fs' ? '/dev/vg_data/lv_data' : dev}" | grep -E "offset:|sector size|Flags:"` : null,
    ]
      .filter(Boolean)
      .join('\n'),
  });

  return items;
}

/**
 * Generates xTune /etc/sysctl.d/99-nvme-xtune.conf + udev rules + optional daemon recommendations.
 */
export function buildXtuneBundle(
  profileMode: XtuneProfile,
  config: OptimizerConfig,
  profile: SsdHardwareProfile
): {
  sysctlParams: SysctlParamItem[];
  sysctlFileContent: string;
  udevFileContent: string;
  daemons: DaemonToolRecommendation[];
} {
  const isLowLatency = profileMode === 'low_latency';
  const isThroughput = profileMode === 'high_throughput';

  const readAheadKb = isLowLatency ? 128 : isThroughput ? 1024 : 256;
  const nrRequests = isLowLatency ? 128 : isThroughput ? 512 : 256;
  const nomerges = isLowLatency ? 2 : 0;

  const sysctlParams: SysctlParamItem[] = [
    {
      key: 'vm.dirty_background_ratio',
      value: isLowLatency ? '3' : isThroughput ? '10' : '5',
      shortDesc: 'Umbral (%) de RAM sucia que inicia flush asíncrono.',
      hoverDetail:
        'Evita acumular gigabytes en caché sucia que luego saturan la pseudo-SLC del NVMe provocando caídas bruscas de latencia. En servidores con ≥64 GB RAM puedes usar vm.dirty_background_bytes en su lugar.',
      range: '1 – 15% (menor = latencia más estable; mayor = más agrupación secuencial).',
    },
    {
      key: 'vm.dirty_ratio',
      value: isLowLatency ? '10' : isThroughput ? '25' : '15',
      shortDesc: 'Límite duro (%) de RAM sucia antes de bloquear escritores.',
      hoverDetail:
        'El 20–40% por defecto de Linux provoca congelaciones de varios segundos cuando la caché SLC del NVMe se llena. Bajarlo a 10% mantiene colas predecibles.',
      range: '5 – 30% (siempre ≥ 2× dirty_background_ratio).',
    },
    {
      key: 'vm.dirty_expire_centisecs',
      value: isLowLatency ? '500' : isThroughput ? '3000' : '1500',
      shortDesc: 'Edad máxima (centisegundos) de páginas sucias en RAM.',
      hoverDetail:
        '500 = 5 s (reduce ventana de pérdida de datos y suaviza flushes); 3000 = 30 s (permite fusionar escrituras repetidas en memoria reduciendo WAF en cargas temporales).',
      range: '300 – 3000 (3 s – 30 s).',
    },
    {
      key: 'vm.dirty_writeback_centisecs',
      value: isLowLatency ? '100' : isThroughput ? '500' : '250',
      shortDesc: 'Frecuencia de despertar de los hilos flusher (pdflush).',
      hoverDetail:
        'Despertar cada 1 s (100 cs) en modo baja latencia drena ráfagas suavemente hacia las colas NVMe; 500 cs agrupa lotes mayores para throughput.',
      range: '100 – 500 (1 s – 5 s).',
    },
    {
      key: 'vm.swappiness',
      value: isLowLatency ? '1' : isThroughput ? '10' : '5',
      shortDesc: 'Tendencia del kernel a paginar memoria anónima a swap.',
      hoverDetail:
        'Mantener en 1–5 protege el TBW del NVMe frente a escrituras de swap innecesarias sin desactivar la válvula de emergencia ante OOM.',
      range: '0 – 60 (en servidores con NVMe usar 1 – 10).',
    },
    {
      key: 'vm.vfs_cache_pressure',
      value: isLowLatency ? '50' : isThroughput ? '75' : '60',
      shortDesc: 'Agresividad al reclamar caché de inodos y dentries.',
      hoverDetail:
        'Valores por debajo de 100 retienen más metadatos (dentries/inodos) en RAM, evitando lecturas aleatorias de metadatos en NVMe.',
      range: '25 – 100 (50 favorece servidores con muchos archivos y árboles profundos).',
    },
    {
      key: 'kernel.io_uring_disabled',
      value: '0',
      shortDesc: 'Habilita io_uring para I/O asíncrono de mínima latencia.',
      hoverDetail:
        'Permite a motores modernos (PostgreSQL 18+, fio, QEMU/KVM, ScyllaDB) enviar colas NVMe sin sobrecoste de syscalls por bloque.',
      range: '0 (habilitado) | 1 (sin privilegios restringido) | 2 (deshabilitado).',
    },
  ];

  const profileTitle =
    isLowLatency
      ? 'Baja Latencia (OLTP / BD / Virtualización)'
      : isThroughput
        ? 'Throughput Sostenido (Streaming / Backups / Ingest)'
        : 'Equilibrado Servidor Linux';

  const safeDev = sanitizeLinuxDevicePath(config.devicePath);
  const safeModelComment = sanitizeShellComment(profile.modelName, 120);

  const sysctlFileContent = [
    `# /etc/sysctl.d/99-nvme-xtune.conf`,
    `# Perfil xTune: ${profileTitle}`,
    `# SSD: ${safeModelComment} (${profile.nandType.value}, ${profile.hasDram.value ? 'con DRAM' : 'DRAM-less'})`,
    `# Aplicar con: sudo sysctl --system`,
    ``,
    ...sysctlParams.map((p) => `# ${p.shortDesc} (rango: ${p.range})\n${p.key} = ${p.value}`),
  ].join('\n');

  const udevFileContent = [
    `# /etc/udev/rules.d/60-nvme-xtune.rules`,
    `# Perfil xTune: ${profileTitle}`,
    `# Aplicar con: sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=block`,
    ``,
    `# 1. Scheduler "none" para NVMe (blk-mq directo a colas PCIe, sin latencia de planificador)`,
    `ACTION=="add|change", KERNEL=="nvme[0-9]n[0-9]", ATTR{queue/scheduler}="none"`,
    ``,
    `# 2. Read-ahead (${readAheadKb} KiB), profundidad de cola (${nrRequests}) y afinidad CPU (rq_affinity=2)`,
    `ACTION=="add|change", KERNEL=="nvme[0-9]n[0-9]", ATTR{queue/read_ahead_kb}="${readAheadKb}", ATTR{queue/nr_requests}="${nrRequests}", ATTR{queue/rq_affinity}="2", ATTR{queue/nomerges}="${nomerges}", ATTR{queue/add_random}="0"`,
  ].join('\n');

  const daemons: DaemonToolRecommendation[] = [
    {
      id: 'smartd',
      name: 'smartd (smartmontools)',
      pkg: 'smartmontools',
      relevance: 'Esencial NVMe',
      summary:
        'Demonio de monitorización SMART continua para alertas de temperatura térmica, errores de integridad NAND y desgaste (Percentage Used / Available Spare).',
      nvmeNote:
        'Soporta nativamente NVMe (`-d nvme`). Configura umbrales de temperatura acorde al disipador M.2 (aviso 60 °C, crítico 70 °C) para detectar thermal throttling.',
      snippet: `# /etc/smartd.conf\nDEVICESCAN -a -o on -S on -n standby,q -W 4,60,70 -m root\n# Activar:\nsudo systemctl enable --now smartd`,
    },
    {
      id: 'nvme-cli',
      name: 'nvme-cli (Herramienta nativa NVMe)',
      pkg: 'nvme-cli',
      relevance: 'Esencial NVMe',
      summary:
        'Interfaz directa con el controlador PCIe NVMe: logs SMART detallados, gestión de LBAF 4Kn, estados de energía APST y caché volátil de escritura (VWC).',
      nvmeNote:
        'Reemplaza las funciones de mantenimiento de bajo nivel que antes cumplían hdparm/sdparm en discos SATA/SAS.',
      snippet: `sudo nvme smart-log "${safeDev}"\nsudo nvme error-log "${safeDev}" --log-entries=8\n# Consultar caché de escritura volátil (feature 0x06) y APST (0x0c):\nsudo nvme get-feature "${safeDev}" -f 0x06 -H\nsudo nvme get-feature "${safeDev}" -f 0x0c -H`,
    },
    {
      id: 'hdparm-sdparm',
      name: 'hdparm / sdparm (Nota NVMe vs SATA/SAS)',
      pkg: 'hdparm sdparm',
      relevance: 'Solo SATA/SAS o híbrido',
      summary:
        'Herramientas clásicas de ajuste ATA/SATA (`hdparm`) y SCSI/SAS (`sdparm`). NO hablan protocolo NVMe nativo.',
      nvmeNote:
        'Importante: en `/dev/nvmeXnY` no uses `hdparm -W` ni `sdparm` (devuelven error IOCTL). Usa `nvme-cli` para NVMe (`nvme set-feature -f 0x06` para Write Cache) y reserva `hdparm`/`sdparm` solo si el servidor tiene discos SATA/SAS secundarios o cabinas HBA.',
      snippet: `# En NVMe nativo (equivalente a hdparm -W1 / sdparm --set=WCE):\nsudo nvme set-feature "${safeDev}" -f 0x06 -v 1\n# Solo en discos SATA/SAS secundarios del mismo servidor:\n# sudo hdparm -W1 -A1 /dev/sda\n# sudo sdparm --set=WCE /dev/sdb`,
    },
    {
      id: 'tuned-irq',
      name: 'tuned + irqbalance',
      pkg: 'tuned irqbalance',
      relevance: 'Recomendado servidor',
      summary:
        'Balancea las interrupciones MSI-X de las colas NVMe entre núcleos NUMA y aplica perfiles de latencia de CPU (C-states) y energía.',
      nvmeNote:
        'En NVMe PCIe 4.0/5.0 con alta concurrencia, fijar `throughput-performance` o `latency-performance` evita penalizaciones de despertar de C-states profundos de la CPU.',
      snippet: `sudo systemctl enable --now irqbalance tuned\nsudo tuned-adm profile ${isLowLatency ? 'latency-performance' : 'throughput-performance'}`,
    },
    {
      id: 'fstrim-ras',
      name: 'fstrim.timer + rasdaemon' + (config.stack.raidMdadm ? ' + mdmonitor' : ''),
      pkg: config.stack.raidMdadm ? 'util-linux rasdaemon mdadm' : 'util-linux rasdaemon',
      relevance: 'Recomendado servidor',
      summary:
        'TRIM semanal automatizado + registro de errores PCIe AER / memoria ECC en kernel' +
        (config.stack.raidMdadm ? ' + alertas inmediatas de degradación RAID mdadm.' : '.'),
      nvmeNote:
        '`rasdaemon` detecta errores PCIe correctables/uncorrectables en el bus M.2/U.2 antes de que provoquen resets del namespace NVMe.',
      snippet: `sudo systemctl enable --now fstrim.timer rasdaemon${config.stack.raidMdadm ? ' mdmonitor' : ''}\n# Ver errores PCIe/HW registrados:\nsudo ras-mc-ctl --summary`,
    },
    {
      id: 'sysstat',
      name: 'sysstat (iostat) y blktrace',
      pkg: 'sysstat blktrace',
      relevance: 'Recomendado servidor',
      summary:
        'Telemetría real de colas blk-mq (`r_await`, `w_await`, `aqu-sz`, `rareq-sz`) para validar en producción el efecto de tu alineación y xTune.',
      nvmeNote:
        'Comprueba que `wareq-sz` se acerque a múltiplos de `optimal_io_size` y que `w_await` se mantenga bajo en picos de escritura.',
      snippet: `iostat -xz -d 1 "${safeDev}"`,
    },
  ];

  return { sysctlParams, sysctlFileContent, udevFileContent, daemons };
}
