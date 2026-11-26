import type { DatabaseId } from "./schemas";
import { DATABASES } from "./schemas";

// sql.js types (loaded dynamically in browser)
type SqlJsDatabase = {
  exec: (sql: string) => Array<{ columns: string[]; values: unknown[][] }>;
  getRowsModified: () => number;
  create_function: (name: string, fn: (...args: unknown[]) => unknown) => void;
  close: () => void;
};

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function parseDateParts(input: unknown): Date | null {
  if (input == null) return null;
  const s = String(input).trim().replace(" ", "T");
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s.endsWith("Z") ? s : `${s}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Registers common MySQL 8 scalar functions (from CSS222 Labs) onto sql.js
 * so MySQL-style queries (CONCAT, CHAR_LENGTH, DATEDIFF, YEAR, MONTH, DATE_FORMAT, IF, etc.)
 * execute seamlessly in-browser without syntax errors.
 */
function registerMysqlCompatFunctions(db: SqlJsDatabase): void {
  db.create_function("CHAR_LENGTH", (s) => (s == null ? null : String(s).length));
  db.create_function("CHARACTER_LENGTH", (s) => (s == null ? null : String(s).length));
  db.create_function("UCASE", (s) => (s == null ? null : String(s).toUpperCase()));
  db.create_function("LCASE", (s) => (s == null ? null : String(s).toLowerCase()));
  db.create_function("LEFT", (s, n) => (s == null || n == null ? null : String(s).slice(0, Number(n))));
  db.create_function("RIGHT", (s, n) => (s == null || n == null ? null : String(s).slice(-Number(n))));
  db.create_function("MOD", (a, b) => (a == null || b == null || Number(b) === 0 ? null : Number(a) % Number(b)));
  db.create_function("TRUNCATE", (val, digits) => {
    if (val == null || digits == null) return null;
    const factor = Math.pow(10, Number(digits));
    return Math.trunc(Number(val) * factor) / factor;
  });
  db.create_function("IF", (cond, tVal, fVal) => (cond ? tVal : fVal));
  db.create_function("YEAR", (d) => {
    const dt = parseDateParts(d);
    return dt ? dt.getUTCFullYear() : null;
  });
  db.create_function("MONTH", (d) => {
    const dt = parseDateParts(d);
    return dt ? dt.getUTCMonth() + 1 : null;
  });
  db.create_function("DAYOFMONTH", (d) => {
    const dt = parseDateParts(d);
    return dt ? dt.getUTCDate() : null;
  });
  db.create_function("DAY", (d) => {
    const dt = parseDateParts(d);
    return dt ? dt.getUTCDate() : null;
  });
  db.create_function("DATEDIFF", (a, b) => {
    const da = parseDateParts(a);
    const db2 = parseDateParts(b);
    if (!da || !db2) return null;
    const utcA = Date.UTC(da.getUTCFullYear(), da.getUTCMonth(), da.getUTCDate());
    const utcB = Date.UTC(db2.getUTCFullYear(), db2.getUTCMonth(), db2.getUTCDate());
    return Math.round((utcA - utcB) / 86400000);
  });
  db.create_function("DATE_FORMAT", (d, fmt) => {
    const dt = parseDateParts(d);
    if (!dt || fmt == null) return null;
    const Y = String(dt.getUTCFullYear());
    const y = Y.slice(-2);
    const mNum = dt.getUTCMonth();
    const m = String(mNum + 1).padStart(2, "0");
    const dayNum = dt.getUTCDate();
    const day = String(dayNum).padStart(2, "0");
    const H = String(dt.getUTCHours()).padStart(2, "0");
    const min = String(dt.getUTCMinutes()).padStart(2, "0");
    const sec = String(dt.getUTCSeconds()).padStart(2, "0");
    const dow = dt.getUTCDay();
    const suffix = dayNum % 10 === 1 && dayNum !== 11 ? "st" : dayNum % 10 === 2 && dayNum !== 12 ? "nd" : dayNum % 10 === 3 && dayNum !== 13 ? "rd" : "th";
    return String(fmt)
      .replace(/%Y/g, Y)
      .replace(/%y/g, y)
      .replace(/%M/g, MONTH_FULL[mNum])
      .replace(/%b/g, MONTH_SHORT[mNum])
      .replace(/%m/g, m)
      .replace(/%c/g, String(mNum + 1))
      .replace(/%D/g, `${dayNum}${suffix}`)
      .replace(/%d/g, day)
      .replace(/%e/g, String(dayNum))
      .replace(/%W/g, DAY_FULL[dow])
      .replace(/%a/g, DAY_SHORT[dow])
      .replace(/%H/g, H)
      .replace(/%i/g, min)
      .replace(/%S/g, sec);
  });
  db.create_function("CURDATE", () => new Date().toISOString().slice(0, 10));
  db.create_function("NOW", () => new Date().toISOString().slice(0, 19).replace("T", " "));
}

type SqlJsStatic = {
  Database: new (data?: Uint8Array) => SqlJsDatabase;
};

export interface QueryExecutionResult {
  columns: string[];
  rows: unknown[][];
  totalRows: number;
  truncated: boolean;
  elapsedMs: number;
  rowsModified: number;
  isWriteQuery: boolean;
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;
const rawBufferCache = new Map<DatabaseId, Uint8Array>();
const activeDbMap = new Map<DatabaseId, SqlJsDatabase>();

async function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      const mod = await import("sql.js");
      const initSqlJs = mod.default ?? mod;
      return (await initSqlJs({
        locateFile: () => "/sql-wasm.wasm",
      })) as SqlJsStatic;
    })();
  }
  return sqlJsPromise;
}

export async function loadDatabase(
  dbId: DatabaseId,
  forceReset = false
): Promise<SqlJsDatabase> {
  if (!forceReset && activeDbMap.has(dbId)) {
    return activeDbMap.get(dbId)!;
  }

  const SQL = await getSqlJs();
  let buffer = rawBufferCache.get(dbId);

  if (!buffer) {
    const meta = DATABASES[dbId];
    const res = await fetch(meta.fileUrl);
    if (!res.ok) {
      throw new Error(`โหลดไฟล์ฐานข้อมูล ${meta.label} ไม่สำเร็จ (HTTP ${res.status})`);
    }
    const arrBuf = await res.arrayBuffer();
    buffer = new Uint8Array(arrBuf);
    rawBufferCache.set(dbId, buffer);
  }

  const existing = activeDbMap.get(dbId);
  if (existing) {
    try {
      existing.close();
    } catch {
      // ignore close errors
    }
  }

  // Pass a copy so resetting always starts clean from the original bytes
  const db = new SQL.Database(new Uint8Array(buffer));
  registerMysqlCompatFunctions(db);
  activeDbMap.set(dbId, db);
  return db;
}

function stripLeadingComments(sql: string): string {
  let s = sql.trim();
  while (true) {
    if (s.startsWith("--")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1).trim();
    } else if (s.startsWith("/*")) {
      const end = s.indexOf("*/");
      s = end === -1 ? "" : s.slice(end + 2).trim();
    } else {
      break;
    }
  }
  return s;
}

const READ_ONLY_PREFIXES = /^(SELECT|WITH|PRAGMA|EXPLAIN)\b/i;
const WRITE_KEYWORDS = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|VACUUM)\b/i;

export async function executeSql(
  dbId: DatabaseId,
  sql: string,
  options: { readOnly?: boolean; maxRows?: number } = {}
): Promise<QueryExecutionResult> {
  const { readOnly = true, maxRows = 500 } = options;
  const cleaned = stripLeadingComments(sql);
  if (!cleaned) {
    throw new Error("กรุณาใส่คำสั่ง SQL ก่อนรัน");
  }

  const startsReadOnly = READ_ONLY_PREFIXES.test(cleaned);
  const containsWrite = WRITE_KEYWORDS.test(cleaned);

  if (readOnly && (!startsReadOnly || containsWrite)) {
    throw new Error(
      "โหมด Read-Only เปิดอยู่ (อนุญาตเฉพาะคำสั่ง SELECT / WITH) — หากต้องการลองรันคำสั่งแก้ไขข้อมูล ให้สลับเป็นโหมด Write ด้านบน (ข้อมูลจำลองในเบราว์เซอร์เท่านั้น รีเซ็ตได้ตลอด)"
    );
  }

  const db = await loadDatabase(dbId);
  const start = performance.now();
  const results = db.exec(sql);
  const elapsedMs = Number((performance.now() - start).toFixed(2));
  const rowsModified = db.getRowsModified();

  if (!results || results.length === 0) {
    return {
      columns: [],
      rows: [],
      totalRows: 0,
      truncated: false,
      elapsedMs,
      rowsModified,
      isWriteQuery: !startsReadOnly,
    };
  }

  // Show the last result set (if multiple statements ran)
  const lastResult = results[results.length - 1];
  const totalRows = lastResult.values.length;
  const truncated = totalRows > maxRows;
  const sliced = truncated ? lastResult.values.slice(0, maxRows) : lastResult.values;

  const formattedRows = sliced.map((row) =>
    row.map((val) => {
      if (val instanceof Uint8Array) {
        return `<BLOB ${val.byteLength} bytes>`;
      }
      return val;
    })
  );

  return {
    columns: lastResult.columns,
    rows: formattedRows,
    totalRows,
    truncated,
    elapsedMs,
    rowsModified,
    isWriteQuery: false,
  };
}

export function exportResultsToCsv(
  columns: string[],
  rows: unknown[][],
  filename = "query-result.csv"
): void {
  const escapeCell = (val: unknown): string => {
    if (val === null || val === undefined) return "";
    const str = String(val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [
    columns.map(escapeCell).join(","),
    ...rows.map((row) => row.map(escapeCell).join(",")),
  ];

  // UTF-8 BOM for clean Thai display in Excel
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
