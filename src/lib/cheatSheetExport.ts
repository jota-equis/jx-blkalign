import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
import { buildNvmeKernelTuningBundle, formatNumber } from './geometryEngine';
import {
  BENCHMARK_PRESETS,
  simulateBenchmark,
  type BenchmarkSimulationResult,
} from './benchmarkEngine';
import { escapeHtml, sanitizeHttpUrl, slugifyModel } from './sanitize';
import { downloadBlob } from './browserUtils';

export function getSuggestedBaseFilename(profile: SsdHardwareProfile, config: OptimizerConfig): string {
  const datePart = new Date().toISOString().slice(0, 10);
  return `nvme-cheatsheet-${slugifyModel(profile.modelName, 48)}-${config.lbaSize === 4096 ? '4kn' : '512e'}-${datePart}`;
}

export function downloadBashScript(
  bashScript: string,
  profile: SsdHardwareProfile,
  config: OptimizerConfig
): void {
  const filename = `${slugifyModel(profile.modelName, 48)}-${config.lbaSize === 4096 ? '4kn' : '512e'}-align.sh`;
  const blob = new Blob([bashScript], { type: 'text/x-shellscript;charset=utf-8' });
  downloadBlob(blob, filename);
}

/**
 * Generates a print-ready technical PDF Cheat Sheet and returns its Blob.
 */
export function generateCheatSheetPdfBlob(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
): Blob {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  let y = 16;

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text('NVMe Alignment & Geometry Cheat Sheet', margin, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  y += 6;
  doc.text(
    `Modelo: ${profile.modelName}   |   Dispositivo: ${config.devicePath}   |   Fecha: ${new Date().toLocaleDateString('es-ES')}`,
    margin,
    y
  );

  // Subtle rule
  y += 3;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.line(margin, y, pageWidth - margin, y);
  y += 7;

  // Section 1: Summary Metrics
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('1. Geometría Maestra y Over-Provisioning', margin, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2.2, textColor: [15, 23, 42] },
    headStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold' },
    head: [['Parámetro', 'Valor Calculado', 'Detalle Técnico']],
    body: [
      [
        'Unidad de Alineación Maestra (A)',
        `${calc.layers.masterAlignmentMiB} MiB (${formatNumber(calc.layers.masterAlignmentSectors)} sect.)`,
        `LBA ${calc.lbaSize} B (${calc.lbaSize === 4096 ? '4Kn' : '512e'})`,
      ],
      [
        'Sectores Totales / Útiles',
        `${formatNumber(calc.totalSectors)} / ${formatNumber(calc.usableSectors)}`,
        `${calc.totalCapacityGiB.toFixed(2)} GiB totales · ${calc.usableCapacityGiB.toFixed(2)} GiB útiles`,
      ],
      [
        'Over-Provisioning (OP) Estático',
        `${calc.opActualPercent.toFixed(2)}% (${calc.opReservedGiB.toFixed(2)} GiB)`,
        `${formatNumber(calc.opReservedSectors)} sectores sin particionar al final`,
      ],
      [
        'Controladora y NAND',
        `${profile.controller.value} (${profile.nandChannels.value} ch)`,
        `${profile.nandVendor.value} ${profile.nandType.value} · ${profile.nandLayers.value} · ${profile.hasDram.value ? profile.dramSizeMB.value : 'DRAM-less'}`,
      ],
      [
        'Página / Planos / Erase Block',
        `${profile.pageSizeKiB.value} KiB / ${profile.planesPerDie.value} planos / ${profile.eraseBlockMiB.value} MiB`,
        `Soporte 4Kn: ${profile.supports4Kn.value ? 'Sí' : 'No confirmado'} · TBW: ${profile.tbw.value} TB`,
      ],
    ],
  });

  y = (doc as any).lastAutoTable.finalY + 7;

  // Section 2: Partition Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('2. Tabla de Particionamiento Exacto (GPT)', margin, y);
  y += 3;

  const partitionRows = calc.partitions.map((p) => [
    `#${p.index} ${p.name}`,
    p.mountPoint,
    `${formatNumber(p.offsetMiB)} MiB`,
    `${p.sizeGiB >= 1 ? `${p.sizeGiB.toFixed(2)} GiB` : `${formatNumber(p.sizeMiB)} MiB`}`,
    formatNumber(p.startSector),
    formatNumber(p.endSector),
    p.typeCode,
  ]);

  partitionRows.push([
    'OP Final',
    '(sin particionar)',
    `${formatNumber(Math.round((Number(calc.usableSectors) * calc.lbaSize) / (1024 * 1024)))} MiB`,
    `${calc.opReservedGiB.toFixed(2)} GiB`,
    formatNumber(calc.usableSectors),
    formatNumber((BigInt(calc.totalSectors) - 1n).toString()),
    'FTL OP',
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 2, font: 'courier', textColor: [15, 23, 42] },
    headStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold', font: 'helvetica' },
    head: [['Partición', 'Montaje', 'Offset', 'Tamaño', 'Sector Inicio', 'Sector Fin', 'Tipo']],
    body: partitionRows,
  });

  y = (doc as any).lastAutoTable.finalY + 7;

  // Section 3: Storage Stack & Filesystem Flags
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('3. Parámetros de Capas Intermedias y Sistema de Archivos', margin, y);
  y += 3;

  const layerRows: string[][] = [
    ['LUKS2 (--align-payload)', `${calc.layers.luksPayloadAlignSectors512} sectores (512 B)`, config.stack.luks2 ? 'Activo en script' : 'Referencia'],
    ['LVM (pvcreate --dataalignment)', `${calc.layers.lvmDataAlignmentKiB}k`, config.stack.lvm ? 'Activo en script' : 'Referencia'],
    ['Ext4 (-b / stride / stripe_width)', `-b ${calc.layers.ext4BlockSize} -E stride=${calc.layers.ext4Stride},stripe_width=${calc.layers.ext4StripeWidth}`, config.filesystem === 'ext4' ? 'Seleccionado' : 'Referencia'],
    ['XFS (-b / -s / -d su,sw)', `-b size=4096 -s size=${calc.layers.xfsSectorSize} -d su=${calc.layers.xfsSuBytes},sw=${calc.layers.xfsSw}`, config.filesystem === 'xfs' ? 'Seleccionado' : 'Referencia'],
    ['ZFS (ashift)', `ashift=${calc.layers.zfsAshift}`, calc.layers.zfsAshiftReason],
  ];

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 2, textColor: [15, 23, 42] },
    headStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold' },
    head: [['Capa / Filesystem', 'Parámetro Exacto', 'Estado / Nota']],
    body: layerRows,
  });

  y = (doc as any).lastAutoTable.finalY + 7;

  // Section 4: Key Commands (New page if tight)
  if (y > 225) {
    doc.addPage();
    y = 16;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('4. Script Bash Reproducible y Montaje (fstrim.timer)', margin, y);
  y += 5;

  doc.setFont('courier', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(30, 41, 59);

  const scriptLines = doc.splitTextToSize(calc.bashScript, pageWidth - margin * 2);
  const lineHeight = 3.2;

  for (const line of scriptLines) {
    if (y > 282) {
      doc.addPage();
      y = 16;
    }
    doc.text(line, margin, y);
    y += lineHeight;
  }

  return doc.output('blob');
}

export function downloadCheatSheetPdf(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
): void {
  const blob = generateCheatSheetPdfBlob(config, profile, calc);
  const filename = `${getSuggestedBaseFilename(profile, config)}.pdf`;
  downloadBlob(blob, filename);
}

/**
 * Generates clean semantic HTML designed for lossless conversion into a native Google Doc
 * via Google Drive API (mimeType: application/vnd.google-apps.document).
 */
export function generateCheatSheetHtml(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult,
  precomputedBenchmarks?: BenchmarkSimulationResult[]
): string {
  const specRows = [
    ['Controladora', profile.controller.value, profile.controller.status],
    ['Canales NAND', `${profile.nandChannels.value} canales`, profile.nandChannels.status],
    ['Memoria NAND', `${profile.nandVendor.value} ${profile.nandType.value} (${profile.nandLayers.value})`, profile.nandType.status],
    ['Densidad por die', `${profile.dieDensityGb.value} Gb`, profile.dieDensityGb.status],
    ['Soporte 4Kn (4096 B)', profile.supports4Kn.value ? 'Sí (verificado/soportado)' : 'No confirmado', profile.supports4Kn.status],
    ['Página / Planos / Erase Block', `${profile.pageSizeKiB.value} KiB / ${profile.planesPerDie.value} planos / ${profile.eraseBlockMiB.value} MiB`, profile.eraseBlockMiB.status],
    ['Caché DRAM', profile.hasDram.value ? profile.dramSizeMB.value : 'Sin DRAM dedicada (HMB)', profile.hasDram.status],
    ['Resistencia (TBW)', `${formatNumber(profile.tbw.value)} TBW`, profile.tbw.status],
    [
      'Parámetros Kernel NVMe',
      `optimal_io_size=${config.optimalIoSizeBytes || calc.layers.effectiveOptimalIoBytes} B · NPWG=${config.npwgSectors || 'auto'} · NPWA=${config.npwaSectors || 'auto'}`,
      'verified',
    ],
  ];

  const boundaryRowsHtml = calc.nandValidation.checkedBoundaries
    .map(
      (b) => `<tr>
      <td>${escapeHtml(b.label)}</td>
      <td>${escapeHtml(b.sizeText)}</td>
      <td><strong>${b.status === 'ok' ? 'OK' : b.status === 'warning' ? 'AVISO' : 'CRÍTICO'}</strong></td>
      <td>${escapeHtml(b.detail)}</td>
    </tr>`
    )
    .join('\n');

  const partitionRowsHtml = calc.partitions
    .map(
      (p) => `<tr>
      <td>#${p.index} ${escapeHtml(p.name)}</td>
      <td>${escapeHtml(p.mountPoint)}</td>
      <td>${formatNumber(p.offsetMiB)} MiB</td>
      <td>${p.sizeGiB >= 1 ? `${p.sizeGiB.toFixed(2)} GiB` : `${formatNumber(p.sizeMiB)} MiB`}</td>
      <td>${formatNumber(p.startSector)}</td>
      <td>${formatNumber(p.endSector)}</td>
      <td>${escapeHtml(p.typeCode)}</td>
      <td>${p.nandAudit.status === 'ok' ? 'OK' : p.nandAudit.status === 'warning' ? 'AVISO' : 'CRÍTICO'}</td>
    </tr>`
    )
    .join('\n');

  const benchmarks =
    precomputedBenchmarks && precomputedBenchmarks.length > 0
      ? precomputedBenchmarks
      : BENCHMARK_PRESETS.map((preset) => simulateBenchmark(preset, config, profile, calc, true));

  const benchmarkRowsHtml = benchmarks
    .map(
      (b) => `<tr>
      <td>${escapeHtml(b.preset.tool.toUpperCase())} · ${escapeHtml(b.preset.shortLabel)}</td>
      <td>${formatNumber(b.iops4Kn)} / ${formatNumber(b.iops512e)} (+${b.iopsDeltaPct}%)</td>
      <td>${formatNumber(b.throughput4KnMBs, 1)} / ${formatNumber(b.throughput512eMBs, 1)} MB/s</td>
      <td>${formatNumber(b.p99Latency4KnUs, 1)} / ${formatNumber(b.p99Latency512eUs, 1)} μs</td>
      <td>${b.waf4Kn.toFixed(2)}x / ${b.waf512e.toFixed(2)}x</td>
    </tr>`
    )
    .join('\n');

  const kernelBundle = buildNvmeKernelTuningBundle(config, profile);

  const safeSources = profile.sources
    .map((s) => ({ title: s.title, uri: sanitizeHttpUrl(s.uri) }))
    .filter((s): s is { title: string; uri: string } => Boolean(s.uri));

  const sourcesHtml =
    safeSources.length > 0
      ? `<ul>${safeSources
          .map(
            (s) =>
              `<li><a href="${escapeHtml(s.uri)}">${escapeHtml(s.title)}</a></li>`
          )
          .join('')}</ul>`
      : '<p>Sin fuentes externas adicionales.</p>';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>Resumen Completo de Alineación NVMe — ${escapeHtml(profile.modelName)}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #0b1215; line-height: 1.5; }
    h1 { color: #0b1215; font-size: 20pt; margin-bottom: 4pt; }
    h2 { color: #0057ff; font-size: 13pt; margin-top: 18pt; border-bottom: 1px solid #cbd5e1; padding-bottom: 3pt; }
    table { width: 100%; border-collapse: collapse; margin-top: 8pt; font-size: 9pt; }
    th, td { border: 1px solid #cbd5e1; padding: 5pt 7pt; text-align: left; }
    th { background-color: #f8f7f4; font-weight: bold; }
    pre { background-color: #f8f7f4; border: 1px solid #cbd5e1; padding: 10pt; font-family: 'Courier New', monospace; font-size: 8pt; white-space: pre-wrap; }
    .meta { color: #475569; font-size: 10pt; }
  </style>
</head>
<body>
  <h1>Resumen Completo de Alineación NVMe y Geometría NAND</h1>
  <p class="meta"><strong>Modelo:</strong> ${escapeHtml(profile.modelName)} · <strong>Dispositivo:</strong> ${escapeHtml(config.devicePath)} · <strong>LBA:</strong> ${calc.lbaSize} B (${calc.lbaSize === 4096 ? '4Kn' : '512e'}) · <strong>Alineación Maestra A:</strong> ${calc.layers.masterAlignmentMiB} MiB (${formatNumber(calc.layers.masterAlignmentSectors)} sectores) · <strong>OP:</strong> ${calc.opActualPercent.toFixed(2)}%</p>

  <h2>1. Ficha Técnica, Geometría NAND y Parámetros Kernel</h2>
  <table>
    <thead><tr><th>Especificación</th><th>Valor</th><th>Origen</th></tr></thead>
    <tbody>
      ${specRows
        .map(
          ([k, v, st]) =>
            `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td><td>${st === 'verified' ? 'Verificado' : 'Estimado'}</td></tr>`
        )
        .join('\n')}
    </tbody>
  </table>
  <p><strong>Justificación de Alineación A:</strong> ${escapeHtml(calc.layers.alignmentRationale)}</p>
  <p><strong>WAF esperado:</strong> ${escapeHtml(profile.wafExpectation)}</p>

  <h2>2. Auditoría de Fronteras Físicas NAND (${calc.nandValidation.overallStatus.toUpperCase()})</h2>
  <table>
    <thead><tr><th>Frontera Física</th><th>Tamaño</th><th>Estado</th><th>Diagnóstico</th></tr></thead>
    <tbody>${boundaryRowsHtml}</tbody>
  </table>

  <h2>3. Tabla de Particionamiento Exacto (GPT) y Over-Provisioning (${calc.opActualPercent.toFixed(2)}%)</h2>
  <table>
    <thead>
      <tr><th>Partición</th><th>Montaje</th><th>Offset</th><th>Tamaño</th><th>Sector Inicio</th><th>Sector Fin</th><th>Tipo GPT</th><th>Auditoría</th></tr>
    </thead>
    <tbody>
      ${partitionRowsHtml}
      <tr>
        <td><strong>Reserva OP Final</strong></td>
        <td>Sin particionar</td>
        <td>${formatNumber(Math.round((Number(calc.usableSectors) * calc.lbaSize) / (1024 * 1024)))} MiB</td>
        <td>${calc.opReservedGiB.toFixed(2)} GiB</td>
        <td>${formatNumber(calc.usableSectors)}</td>
        <td>${formatNumber((BigInt(calc.totalSectors) - 1n).toString())}</td>
        <td>FTL OP</td>
        <td>OK</td>
      </tr>
    </tbody>
  </table>

  <h2>4. Capas Intermedias y Sistema de Archivos (${escapeHtml(config.filesystem.toUpperCase())})</h2>
  <ul>
    <li><strong>LUKS2:</strong> <code>--align-payload=${calc.layers.luksPayloadAlignSectors512}</code> (sectores de 512 B)</li>
    <li><strong>LVM:</strong> <code>pvcreate --dataalignment ${calc.layers.lvmDataAlignmentKiB}k</code> · PE <code>${calc.layers.lvmPhysicalExtentMiB} MiB</code></li>
    <li><strong>Ext4:</strong> <code>-b ${calc.layers.ext4BlockSize} -E stride=${calc.layers.ext4Stride},stripe_width=${calc.layers.ext4StripeWidth}</code></li>
    <li><strong>XFS:</strong> <code>-b size=4096 -s size=${calc.layers.xfsSectorSize} -d su=${calc.layers.xfsSuBytes},sw=${calc.layers.xfsSw}</code></li>
    <li><strong>ZFS:</strong> <code>ashift=${calc.layers.zfsAshift}</code> — ${escapeHtml(calc.layers.zfsAshiftReason)}</li>
  </ul>

  <h2>5. Matriz de Benchmarks Analíticos (4Kn vs 512e)</h2>
  <table>
    <thead><tr><th>Perfil (fio / iozone)</th><th>IOPS (4Kn / 512e)</th><th>Throughput</th><th>Latencia p99</th><th>WAF</th></tr></thead>
    <tbody>${benchmarkRowsHtml}</tbody>
  </table>

  <h2>6. Reglas udev, sysctl NVMe y /etc/fstab</h2>
  <pre>${escapeHtml(kernelBundle.udevFileContent)}\n\n${escapeHtml(kernelBundle.sysctlFileContent)}\n\n# /etc/fstab recomendado (sin discard continuo):\n${escapeHtml(calc.fstabLines.join('\n'))}</pre>

  <h2>7. Script Bash Reproducible y Verificación Post-Despliegue</h2>
  <pre>${escapeHtml(calc.bashScript)}</pre>

  <h2>8. Fuentes Consultadas</h2>
  ${sourcesHtml}
</body>
</html>`;
}
