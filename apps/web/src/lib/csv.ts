/** Spreadsheets run a cell that starts like a formula, so those get a quote in front. */
const cell = (s: string) => {
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const toCsv = (rows: string[][]) => rows.map((r) => r.map(cell).join(',')).join('\r\n');

export const downloadCsv = (name: string, text: string) => saveFile(new Blob(['\ufeff', text], { type: 'text/csv;charset=utf-8' }), name);

export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name.replace(/[/\\]/g, '-');
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
