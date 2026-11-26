"use client";

import { useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Search,
  Table,
} from "lucide-react";
import {
  exportResultsToCsv,
  type QueryExecutionResult,
} from "@/lib/sql-engine";

interface ResultsTableProps {
  result: QueryExecutionResult | null;
  dbId: string;
}

export function ResultsTable({ result, dbId }: ResultsTableProps) {
  const [filter, setFilter] = useState("");
  const [copiedJson, setCopiedJson] = useState(false);

  const filteredRows = useMemo(() => {
    if (!result) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return result.rows;
    return result.rows.filter((row) =>
      row.some((cell) => String(cell ?? "").toLowerCase().includes(q))
    );
  }, [result, filter]);

  if (!result) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white/70 px-6 py-12 text-center">
        <Table className="h-9 w-9 text-slate-300" />
        <p className="mt-3 text-sm font-medium text-slate-600">
          ยังไม่มีผลลัพธ์การคิวรี
        </p>
        <p className="mt-1 text-xs text-slate-400">
          พิมพ์คำถามด้านบน เลือกตัวอย่าง หรือกดปุ่ม ▶ ข้างตารางด้านซ้ายเพื่อดูข้อมูลทันที
        </p>
      </div>
    );
  }

  if (result.isWriteQuery || result.columns.length === 0) {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
        <div className="flex items-center gap-2 text-emerald-800">
          <CheckCircle2 className="h-5 w-5 text-emerald-600" />
          <span className="text-sm font-semibold">รันคำสั่ง SQL สำเร็จ</span>
          <span className="ml-auto flex items-center gap-1 font-mono text-xs text-emerald-700">
            <Clock className="h-3.5 w-3.5" />
            {result.elapsedMs} ms
          </span>
        </div>
        <p className="mt-1 text-xs text-emerald-700">
          {result.rowsModified > 0
            ? `มีการเปลี่ยนแปลงข้อมูลจำนวน ${result.rowsModified.toLocaleString()} แถว (ในหน่วยความจำเบราว์เซอร์ สามารถกดรีเซ็ตฐานข้อมูลได้ตลอดเวลา)`
            : "ไม่พบแถวข้อมูลที่ส่งกลับมา (0 rows)"}
        </p>
      </div>
    );
  }

  const handleCopyJson = async () => {
    const objects = filteredRows.map((row) => {
      const obj: Record<string, unknown> = {};
      result.columns.forEach((col, idx) => {
        obj[col] = row[idx];
      });
      return obj;
    });
    await navigator.clipboard.writeText(JSON.stringify(objects, null, 2));
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1800);
  };

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/80 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-semibold text-slate-800">
            ผลลัพธ์ ({filteredRows.length.toLocaleString()}
            {filter ? ` / ${result.rows.length.toLocaleString()}` : ""} แถว
            {result.truncated
              ? ` จากทั้งหมด ${result.totalRows.toLocaleString()} แถว`
              : ""}
            )
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
            <Clock className="h-3 w-3" />
            {result.elapsedMs} ms
          </span>
          {result.truncated && (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-200">
              แสดงสูงสุด 500 แถว
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="กรองผลลัพธ์..."
              className="w-36 sm:w-44 rounded-lg border border-slate-200 bg-white py-1 pl-7 pr-2.5 text-xs text-slate-700 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={handleCopyJson}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            {copiedJson ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                คัดลอกแล้ว
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5 text-slate-500" />
                JSON
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() =>
              exportResultsToCsv(
                result.columns,
                filteredRows,
                `${dbId}-result.csv`
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            <Download className="h-3.5 w-3.5 text-slate-500" />
            CSV
          </button>
        </div>
      </div>

      <div className="max-h-[420px] overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-slate-100/95 backdrop-blur-xs">
            <tr>
              <th className="w-10 border-b border-r border-slate-200 px-3 py-2 text-center font-mono text-[11px] font-medium text-slate-400">
                #
              </th>
              {result.columns.map((col, idx) => (
                <th
                  key={`${col}-${idx}`}
                  className="whitespace-nowrap border-b border-r border-slate-200 px-3 py-2 font-mono text-[11px] font-semibold text-slate-700 last:border-r-0"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredRows.map((row, rIdx) => (
              <tr
                key={rIdx}
                className="transition-colors hover:bg-indigo-50/40"
              >
                <td className="border-r border-slate-100 px-3 py-2 text-center font-mono text-[11px] text-slate-400">
                  {rIdx + 1}
                </td>
                {row.map((cell, cIdx) => {
                  const isNull = cell === null || cell === undefined;
                  const isNum = typeof cell === "number";
                  return (
                    <td
                      key={cIdx}
                      className={`max-w-[320px] truncate border-r border-slate-100 px-3 py-2 last:border-r-0 ${
                        isNum
                          ? "text-right font-mono text-slate-800"
                          : "text-slate-700"
                      }`}
                      title={isNull ? "NULL" : String(cell)}
                    >
                      {isNull ? (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] italic text-slate-400">
                          NULL
                        </span>
                      ) : (
                        String(cell)
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
            {filteredRows.length === 0 && (
              <tr>
                <td
                  colSpan={result.columns.length + 1}
                  className="px-4 py-8 text-center text-xs text-slate-400"
                >
                  ไม่พบแถวข้อมูลที่ตรงกับเงื่อนไข
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
