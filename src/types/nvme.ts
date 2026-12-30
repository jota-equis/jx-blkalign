export type SpecConfidence = 'verified' | 'estimated';

export interface SpecField<T> {
  value: T;
  status: SpecConfidence;
  note?: string;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface TechnicalWarning {
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
}

export type NandCellType = 'SLC' | 'MLC' | 'TLC' | 'QLC' | 'Desconocido';

export interface SsdHardwareProfile {
  modelName: string;
  controller: SpecField<string>;
  nandChannels: SpecField<number>;
  nandType: SpecField<NandCellType>;
  nandVendor: SpecField<string>;
  nandLayers: SpecField<string>;
  dieDensityGb: SpecField<number>;
  supports4Kn: SpecField<boolean>;
  pageSizeKiB: SpecField<number>;
  planesPerDie: SpecField<number>;
  eraseBlockMiB: SpecField<number>;
  hasDram: SpecField<boolean>;
  dramSizeMB: SpecField<string>;
  tbw: SpecField<number>;
  nominalCapacityGB: SpecField<number>;
  defaultTotalSectors512: SpecField<string>;
  interfaceSpec: SpecField<string>;
  optimalIoSizeBytes?: SpecField<number>;
  npwgSectors?: SpecField<number>;
  npwaSectors?: SpecField<number>;
  wafExpectation: string;
  warnings: TechnicalWarning[];
  sources: GroundingSource[];
  lookedUpAt: string;
}

export type FilesystemType = 'xfs' | 'ext4' | 'btrfs' | 'f2fs' | 'zfs';

export interface StorageStack {
  gptPure: boolean;
  lvm: boolean;
  luks2: boolean;
  raidMdadm: boolean;
}

export interface PartitionSpec {
  id: string;
  name: string;
  mountPoint: string;
  sizeValue: number;
  unit: 'MiB' | 'GiB' | 'remaining';
  isEfi?: boolean;
  /** Optional manual start sector override (in target LBA units) for auditing real-world or custom layouts */
  customStartSector?: string;
}

export type NandValidationStatus = 'ok' | 'warning' | 'critical';

export type NandBoundaryType =
  | 'cell_4k'
  | 'nand_page'
  | 'multi_plane'
  | 'erase_block'
  | 'stacked_layer'
  | 'gpt_overlap'
  | 'op_intrusion';

export interface NandBoundaryViolation {
  id: string;
  severity: 'critical' | 'warning';
  scope: 'partition' | 'stack' | 'disk';
  partitionId?: string;
  partitionLabel?: string;
  boundaryType: NandBoundaryType;
  title: string;
  detail: string;
  offendingSector?: string;
  offsetIntoEraseBlockKiB?: number;
  suggestedStartSector?: string;
}

export interface PartitionNandAudit {
  status: NandValidationStatus;
  aligned4KCell: boolean;
  alignedNandPage: boolean;
  alignedMultiPlane: boolean;
  alignedEraseBlockStart: boolean;
  alignedEraseBlockEnd: boolean;
  alignedStackedPayload: boolean;
  startByteOffsetInEraseBlock: number;
  endByteOffsetInEraseBlock: number;
  eraseBlockIndexStart: number;
  driftKiBToNextEraseBlock: number;
  suggestedStartSector: string;
  wasAutoPaddedFromMiB?: number;
  hasCustomStart: boolean;
  issues: NandBoundaryViolation[];
}

export interface NandBoundaryCheckSummary {
  id: string;
  label: string;
  sizeText: string;
  status: NandValidationStatus;
  detail: string;
}

export interface NandValidationReport {
  overallStatus: NandValidationStatus;
  criticalCount: number;
  warningCount: number;
  eraseBlockBytes: number;
  pageSizeBytes: number;
  multiPlaneBytes: number;
  checkedBoundaries: NandBoundaryCheckSummary[];
  violations: NandBoundaryViolation[];
  hasCustomOffsets: boolean;
}

export type StackOrder = 'raid-lvm-luks-fs' | 'raid-luks-lvm-fs';
export type CpuProfile = 'x86_modern' | 'arm64_server' | 'low_power';
export type XtuneProfile = 'low_latency' | 'balanced' | 'high_throughput';

export interface FilesystemTuningConfig {
  stackOrder: StackOrder;
  cpuProfile: CpuProfile;
  xtuneProfile: XtuneProfile;
  enabledParams: Record<string, boolean>;
  paramValues: Record<string, string>;
  includeSibaritasInScript: boolean;
  includeXtuneInScript: boolean;
}

export interface OptimizerConfig {
  modelQuery: string;
  devicePath: string;
  nominalCapacityGB: string;
  exactTotalSectors: string;
  exactSectorsLbaUnit: 4096 | 512;
  lbaSize: 4096 | 512;
  optimalIoSizeBytes: string;
  npwgSectors: string;
  npwaSectors: string;
  stack: StorageStack;
  raidLevel: '1' | '10' | '0' | '5';
  raidDevices: number;
  filesystem: FilesystemType;
  opPercent: number;
  partitions: PartitionSpec[];
  tuning?: FilesystemTuningConfig;
}

export interface CalculatedPartition {
  id: string;
  index: number;
  name: string;
  mountPoint: string;
  isEfi: boolean;
  startSector: string;
  endSector: string;
  sectorCount: string;
  offsetMiB: number;
  sizeMiB: number;
  sizeGiB: number;
  alignmentUnits: number;
  alignedToA: boolean;
  typeCode: string;
  deviceNodeSuffix: string;
  nandAudit: PartitionNandAudit;
}

export interface LayerParameters {
  masterAlignmentBytes: number;
  masterAlignmentMiB: number;
  masterAlignmentSectors: string;
  alignmentRationale: string;
  effectiveOptimalIoBytes: number;
  raidDataDisks: number;
  stackedAlignmentBytes: number;
  stackedAlignmentMiB: number;
  luksPayloadAlignSectors512: number;
  lvmDataAlignmentKiB: number;
  lvmPhysicalExtentMiB: number;
  raidChunkKiB: number;
  ext4BlockSize: number;
  ext4Stride: number;
  ext4StripeWidth: number;
  xfsBlockSize: number;
  xfsSectorSize: number;
  xfsSuBytes: number;
  xfsSw: number;
  zfsAshift: 12 | 13;
  zfsAshiftReason: string;
  btrfsMountOptions: string;
  f2fsArgs: string;
  f2fsSegsPerSec: number;
}

export interface GeometryCalculationResult {
  lbaSize: 4096 | 512;
  sectorSource: 'exact_input' | 'nominal_capacity' | 'hardware_profile';
  totalSectors: string;
  totalCapacityBytes: string;
  totalCapacityGiB: number;
  usableSectors: string;
  usableCapacityGiB: number;
  opReservedSectors: string;
  opReservedGiB: number;
  opActualPercent: number;
  gptHeaderReservedSectors: string;
  gptHeaderReservedMiB: number;
  layers: LayerParameters;
  partitions: CalculatedPartition[];
  nandValidation: NandValidationReport;
  unallocatedUsableSectors: string;
  unallocatedUsableGiB: number;
  overflowError: string | null;
  bashScript: string;
  fstabLines: string[];
}

export interface SavedOptimization {
  id: string;
  timestamp: string;
  config: OptimizerConfig;
  profile: SsdHardwareProfile;
}
