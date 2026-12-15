function escapeCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[;"\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** CSV с UTF-8 BOM и „;“ — отваря се правилно в български Excel. */
export function rowsToCsv(headers, rows) {
  const lines = [headers.map(escapeCell).join(';')];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(';'));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function formatDateBg(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return new Intl.DateTimeFormat('bg-BG', {
    dateStyle: 'short',
    timeStyle: 'medium',
    timeZone: 'Europe/Sofia'
  }).format(date);
}
