/** Reads CSV and TSV files the way spreadsheets write them: quotes, commas and line breaks inside quotes, a byte order mark. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const comma = separatorOf(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.trim())) rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') cell += src[++i];
      else quoted = false;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === comma) endCell();
    else if (ch === '\n') endRow();
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) endRow();
  return rows;
}

/** The likeliest separator: the one the first line has most of. */
function separatorOf(src: string): string {
  const line = src.slice(0, src.search(/\n|$/)).replace(/"[^"]*"/g, '');
  const count = (s: string) => line.split(s).length;
  return [',', '\t', ';'].reduce((best, s) => (count(s) > count(best) ? s : best));
}

const size = (row: string[]) => new Blob([JSON.stringify(row)]).size + 1;

/** Rows in groups the server takes in one request. */
export function batches(rows: string[][], maxRows = 500, maxBytes = 200_000): { offset: number; rows: string[][] }[] {
  const out: { offset: number; rows: string[][] }[] = [];
  let bytes = 0;
  rows.forEach((row, i) => {
    const last = out.at(-1);
    const n = size(row);
    if (last && last.rows.length < maxRows && bytes + n <= maxBytes) {
      last.rows.push(row);
      bytes += n;
    } else {
      out.push({ offset: i, rows: [row] });
      bytes = n;
    }
  });
  return out;
}
