"use client";

import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  KeyRound,
  Link2,
  Play,
  Search,
  Table2,
} from "lucide-react";
import type { DatabaseMeta, TableMeta } from "@/lib/schemas";

interface SchemaExplorerProps {
  database: DatabaseMeta;
  highlightedTables: string[];
  onPreviewTable: (tableName: string) => void;
}

export function SchemaExplorer({
  database,
  highlightedTables,
  onPreviewTable,
}: SchemaExplorerProps) {
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const highlightSet = useMemo(
    () => new Set(highlightedTables.map((t) => t.toLowerCase())),
    [highlightedTables]
  );

  const filterList = (items: TableMeta[]) => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.columns.some((c) => c.name.toLowerCase().includes(q))
    );
  };

  const filteredTables = useMemo(
    () => filterList(database.tables),
    [database.tables, search]
  );
  const filteredViews = useMemo(
    () => filterList(database.views),
    [database.views, search]
  );

  const toggle = (name: string) => {
    setExpanded((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const renderItem = (item: TableMeta) => {
    const isHighlighted = highlightSet.has(item.name.toLowerCase());
    const isOpen = Boolean(expanded[item.name]) || (search.trim().length > 0);
    const fkMap = new Map(item.foreignKeys.map((fk) => [fk.from, fk]));

    return (
      <div
        key={item.name}
        className={`rounded-lg border transition-colors ${
          isHighlighted
            ? "border-indigo-300 bg-indigo-50/70"
            : "border-slate-200/80 bg-white hover:border-slate-300"
        }`}
      >
        <div className="flex items-center justify-between gap-1 px-2.5 py-2">
          <button
            type="button"
            onClick={() => toggle(item.name)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            {isOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            )}
            {item.type === "table" ? (
              <Table2
                className={`h-3.5 w-3.5 shrink-0 ${
                  isHighlighted ? "text-indigo-600" : "text-slate-500"
                }`}
              />
            ) : (
              <Eye className="h-3.5 w-3.5 shrink-0 text-teal-600" />
            )}
            <span
              className={`truncate font-mono text-xs font-medium ${
                isHighlighted ? "text-indigo-900" : "text-slate-800"
              }`}
            >
              {item.name}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
              {item.rowCount.toLocaleString()}
            </span>
            <button
              type="button"
              onClick={() => onPreviewTable(item.name)}
              title={`ดูข้อมูลตัวอย่างตาราง ${item.name}`}
              className="rounded p-1 text-slate-400 transition-colors hover:bg-indigo-100 hover:text-indigo-700"
            >
              <Play className="h-3 w-3 fill-current" />
            </button>
          </div>
        </div>

        {isOpen && (
          <div className="border-t border-slate-100 px-2.5 py-1.5 space-y-1">
            {item.columns.map((col) => {
              const fk = fkMap.get(col.name);
              return (
                <div
                  key={col.name}
                  className="flex items-center justify-between gap-2 py-0.5 text-[11px]"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {col.pk ? (
                      <KeyRound
                        className="h-3 w-3 shrink-0 text-amber-500"
                        aria-label="Primary Key"
                      />
                    ) : fk ? (
                      <Link2
                        className="h-3 w-3 shrink-0 text-indigo-500"
                        aria-label={`Foreign Key to ${fk.table}.${fk.to}`}
                      />
                    ) : (
                      <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300 ml-0.5 mr-1" />
                    )}
                    <span className="truncate font-mono text-slate-700">
                      {col.name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {fk && (
                      <span
                        title={`Foreign Key → ${fk.table}.${fk.to}`}
                        className="rounded bg-indigo-50 px-1 py-0.5 font-mono text-[9px] text-indigo-600"
                      >
                        → {fk.table}
                      </span>
                    )}
                    <span className="font-mono text-[10px] uppercase text-slate-400">
                      {col.type.replace(/\(.*\)/, "")}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200 p-3.5">
        <div className="flex items-center gap-2 text-slate-900">
          <Database className="h-4 w-4 text-indigo-600" />
          <h2 className="text-sm font-semibold">โครงสร้างฐานข้อมูล</h2>
        </div>
        <p className="mt-1 text-xs text-slate-500 leading-relaxed">
          {database.description}
        </p>
        <div className="relative mt-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาตารางหรือคอลัมน์..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        <div>
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Tables ({filteredTables.length})
            </span>
            <span className="text-[10px] text-slate-400">กด ▶ เพื่อดูตัวอย่าง</span>
          </div>
          <div className="space-y-1.5">
            {filteredTables.map(renderItem)}
            {filteredTables.length === 0 && (
              <p className="px-2 py-4 text-center text-xs text-slate-400">
                ไม่พบตารางที่ตรงกับคำค้นหา
              </p>
            )}
          </div>
        </div>

        {filteredViews.length > 0 && (
          <div>
            <div className="mb-2 px-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Views ({filteredViews.length})
              </span>
            </div>
            <div className="space-y-1.5">{filteredViews.map(renderItem)}</div>
          </div>
        )}
      </div>
    </div>
  );
}
