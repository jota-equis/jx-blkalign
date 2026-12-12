import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { GeometryCalculationResult, OptimizerConfig, SsdHardwareProfile } from '../types/nvme';
import { formatNumber } from './geometryEngine';

function slugifyModel(model: string): string {
  return (
    model
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'nvme-ssd'
  );
}

export function getSuggestedBaseFilename(profile: SsdHardwareProfile, config: OptimizerConfig): string {
  const datePart = new Date().toISOString().slice(0, 10);
  return `nvme-cheatsheet-${slugifyModel(profile.modelName)}-${config.lbaSize === 4096 ? '4kn' : '512e'}-${datePart}`;
}

export function downloadBashScript(
  bashScript: string,
  profile: SsdHardwareProfile,
  config: OptimizerConfig
): void {
  const filename = `${slugifyModel(profile.modelName)}-${config.lbaSize === 4096 ? '4kn' : '512e'}-align.sh`;
  const blob = new Blob([bashScript], { type: 'text/x-shellscript;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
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
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates clean semantic HTML designed for lossless conversion into a native Google Doc
 * via Google Drive API (mimeType: application/vnd.google-apps.document).
 */
export function generateCheatSheetHtml(
  config: OptimizerConfig,
  profile: SsdHardwareProfile,
  calc: GeometryCalculationResult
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
  ];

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
    </tr>`
    )
    .join('\n');

  const sourcesHtml =
    profile.sources.length > 0
      ? `<ul>${profile.sources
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
  <title>NVMe Cheat Sheet — ${escapeHtml(profile.modelName)}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #0f172a; line-height: 1.5; }
    h1 { color: #0f172a; font-size: 20pt; margin-bottom: 4pt; }
    h2 { color: #1e3a8a; font-size: 13pt; margin-top: 18pt; border-bottom: 1px solid #cbd5e1; padding-bottom: 3pt; }
    table { width: 100%; border-collapse: collapse; margin-top: 8pt; font-size: 9.5pt; }
    th, td { border: 1px solid #cbd5e1; padding: 6pt 8pt; text-align: left; }
    th { background-color: #f1f5f9; font-weight: bold; }
    pre { background-color: #f8fafc; border: 1px solid #cbd5e1; padding: 10pt; font-family: 'Courier New', monospace; font-size: 8.5pt; white-space: pre-wrap; }
    .meta { color: #475569; font-size: 10pt; }
  </style>
</head>
<body>
  <h1>NVMe Alignment &amp; Geometry Cheat Sheet</h1>
  <p class="meta"><strong>Modelo:</strong> ${escapeHtml(profile.modelName)} · <strong>Dispositivo:</strong> ${escapeHtml(config.devicePath)} · <strong>LBA:</strong> ${calc.lbaSize} B (${calc.lbaSize === 4096 ? '4Kn' : '512e'}) · <strong>Alineación A:</strong> ${calc.layers.masterAlignmentMiB} MiB (${formatNumber(calc.layers.masterAlignmentSectors)} sectores)</p>

  <h2>1. Ficha Técnica y Geometría NAND</h2>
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
  <p><strong>WAF esperado:</strong> ${escapeHtml(profile.wafExpectation)}</p>

  <h2>2. Tabla de Particionamiento Exacto y Over-Provisioning (${calc.opActualPercent.toFixed(2)}%)</h2>
  <table>
    <thead>
      <tr><th>Partición</th><th>Montaje</th><th>Offset</th><th>Tamaño</th><th>Sector Inicio</th><th>Sector Fin</th><th>Tipo GPT</th></tr>
    </thead>
    <tbody>
      ${partitionRowsHtml}
      <tr>
        <td><strong>Reserva OP</strong></td>
        <td>Sin particionar</td>
        <td>${formatNumber(Math.round((Number(calc.usableSectors) * calc.lbaSize) / (1024 * 1024)))} MiB</td>
        <td>${calc.opReservedGiB.toFixed(2)} GiB</td>
        <td>${formatNumber(calc.usableSectors)}</td>
        <td>${formatNumber((BigInt(calc.totalSectors) - 1n).toString())}</td>
        <td>FTL OP</td>
      </tr>
    </tbody>
  </table>

  <h2>3. Parámetros de Capas Intermedias y Filesystem</h2>
  <ul>
    <li><strong>LUKS2:</strong> <code>--align-payload=${calc.layers.luksPayloadAlignSectors512}</code> (sectores de 512 B)</li>
    <li><strong>LVM:</strong> <code>pvcreate --dataalignment ${calc.layers.lvmDataAlignmentKiB}k</code></li>
    <li><strong>Ext4:</strong> <code>-b ${calc.layers.ext4BlockSize} -E stride=${calc.layers.ext4Stride},stripe_width=${calc.layers.ext4StripeWidth}</code></li>
    <li><strong>XFS:</strong> <code>-b size=4096 -s size=${calc.layers.xfsSectorSize} -d su=${calc.layers.xfsSuBytes},sw=${calc.layers.xfsSw}</code></li>
    <li><strong>ZFS:</strong> <code>ashift=${calc.layers.zfsAshift}</code> — ${escapeHtml(calc.layers.zfsAshiftReason)}</li>
  </ul>

  <h2>4. Script Bash Reproducible</h2>
  <pre>${escapeHtml(calc.bashScript)}</pre>

  <h2>5. Fuentes Consultadas</h2>
  ${sourcesHtml}
</body>
</html>`;
}
