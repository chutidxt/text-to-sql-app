"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  Code2,
  Copy,
  Cpu,
  Database,
  GitBranch,
  History,
  Info,
  Loader2,
  Lock,
  PanelLeft,
  Play,
  RotateCcw,
  Trash2,
  Unlock,
  Wand2,
  X,
} from "lucide-react";
import {
  DATABASES,
  EXAMPLE_PROMPTS,
  type DatabaseId,
} from "@/lib/schemas";
import { convertNlToSql, type NlToSqlResult } from "@/lib/nl-to-sql";
import {
  executeSql,
  loadDatabase,
  type QueryExecutionResult,
} from "@/lib/sql-engine";
import { SchemaExplorer } from "./SchemaExplorer";
import { ResultsTable } from "./ResultsTable";
import { SyntaxGuideModal } from "./SyntaxGuideModal";

interface HistoryItem {
  id: string;
  dbId: DatabaseId;
  question: string;
  sql: string;
  mysqlSql: string;
  explanation: string;
  tablesUsed: string[];
  createdAt: string;
}

const STORAGE_HISTORY_KEY = "sqlcraft_rule_history_v1";

export function SqlWorkbench() {
  const [dbId, setDbId] = useState<DatabaseId>("sakila");
  const [dbState, setDbState] = useState<"loading" | "ready" | "error">("loading");
  const [dbLoadError, setDbLoadError] = useState<string | null>(null);

  const [question, setQuestion] = useState("");
  const [sql, setSql] = useState(
    "-- พิมพ์คำถามภาษาไทยหรืออังกฤษด้านบน แล้วกด 'แปลงเป็น SQL & รันทันที'\n-- หรือเขียนคำสั่ง SQL ตรงนี้แล้วกด Ctrl+Enter เพื่อรันได้เลย\nSELECT film_id, title, release_year, rating, length, rental_rate\nFROM film\nORDER BY length DESC\nLIMIT 10;"
  );
  const [mysqlSql, setMysqlSql] = useState("");
  const [dialectTab, setDialectTab] = useState<"sqlite" | "mysql">("sqlite");
  const [explanation, setExplanation] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [tablesUsed, setTablesUsed] = useState<string[]>(["film"]);
  const [parseTrace, setParseTrace] = useState<NlToSqlResult["parseTrace"] | null>(
    null
  );

  const [isRunning, setIsRunning] = useState(false);
  const [readOnly, setReadOnly] = useState(true);
  const [result, setResult] = useState<QueryExecutionResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);

  const activeDb = DATABASES[dbId];

  // Hydrate local query history
  useEffect(() => {
    try {
      const savedHistory = localStorage.getItem(STORAGE_HISTORY_KEY);
      if (savedHistory) {
        setHistory(JSON.parse(savedHistory));
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  // Preload active SQLite WASM database whenever dbId changes
  useEffect(() => {
    let cancelled = false;
    setDbState("loading");
    setDbLoadError(null);

    loadDatabase(dbId)
      .then(() => {
        if (!cancelled) setDbState("ready");
      })
      .catch((err) => {
        if (!cancelled) {
          setDbState("error");
          setDbLoadError(
            err instanceof Error ? err.message : "โหลดฐานข้อมูลไม่สำเร็จ"
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dbId]);

  const runQuery = useCallback(
    async (
      sqlToRun: string,
      targetDbId: DatabaseId = dbId,
      forceWriteMode = false
    ) => {
      setIsRunning(true);
      setErrorMsg(null);
      try {
        const res = await executeSql(targetDbId, sqlToRun, {
          readOnly: forceWriteMode ? false : readOnly,
        });
        setResult(res);
        return true;
      } catch (err) {
        setResult(null);
        setErrorMsg(
          err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการรัน SQL"
        );
        return false;
      } finally {
        setIsRunning(false);
      }
    },
    [dbId, readOnly]
  );

  const handleSwitchDatabase = (nextDb: DatabaseId) => {
    if (nextDb === dbId) return;
    setDbId(nextDb);
    setResult(null);
    setErrorMsg(null);
    setExplanation("");
    setWarnings([]);
    setMysqlSql("");
    setParseTrace(null);
    setDialectTab("sqlite");
    if (nextDb === "sakila") {
      setSql(
        "SELECT film_id, title, release_year, rating, length, rental_rate\nFROM film\nORDER BY length DESC\nLIMIT 10;"
      );
      setTablesUsed(["film"]);
    } else {
      setSql(
        "SELECT ID, name, dept_name, salary\nFROM instructor\nORDER BY salary DESC;"
      );
      setTablesUsed(["instructor"]);
    }
  };

  const handleResetDatabase = async () => {
    setDbState("loading");
    try {
      await loadDatabase(dbId, true);
      setDbState("ready");
      setErrorMsg(null);
    } catch (err) {
      setDbState("error");
      setDbLoadError(
        err instanceof Error ? err.message : "รีเซ็ตฐานข้อมูลไม่สำเร็จ"
      );
    }
  };

  const handlePreviewTable = async (tableName: string) => {
    const previewSql = `SELECT * FROM "${tableName}" LIMIT 20;`;
    setSql(previewSql);
    setMysqlSql("");
    setDialectTab("sqlite");
    setExplanation(`แสดงข้อมูลตัวอย่าง 20 แถวแรกจากตาราง ${tableName}`);
    setWarnings([]);
    setParseTrace(null);
    setTablesUsed([tableName]);
    setSidebarOpen(false);
    await runQuery(previewSql);
  };

  const pushHistory = (entry: Omit<HistoryItem, "id" | "createdAt">) => {
    const nextItem: HistoryItem = {
      ...entry,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
    };
    setHistory((prev) => {
      const updated = [nextItem, ...prev].slice(0, 30);
      try {
        localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(updated));
      } catch {
        // ignore
      }
      return updated;
    });
  };

  const handleConvertAndRun = async (overrideQuestion?: string) => {
    const q = (overrideQuestion ?? question).trim();
    if (!q) {
      setErrorMsg("กรุณาพิมพ์คำถามภาษาไทยหรือภาษาอังกฤษก่อนครับ");
      return;
    }

    if (overrideQuestion !== undefined) {
      setQuestion(overrideQuestion);
    }

    // Auto-detect explicit [University] or [Sakila] prefix tag in pasted exam prompts
    let targetDb: DatabaseId = dbId;
    const tagMatch = q.match(/^\[\s*(university|sakila)\s*\]/i);
    if (tagMatch) {
      const detected = tagMatch[1].toLowerCase() as DatabaseId;
      if (detected !== dbId) {
        targetDb = detected;
        setDbId(detected);
      }
    }

    setErrorMsg(null);
    const converted = convertNlToSql(targetDb, q);

    setSql(converted.sql);
    setMysqlSql(converted.mysqlSql);
    setDialectTab("sqlite");
    setExplanation(converted.explanation);
    setWarnings(converted.warnings);
    setTablesUsed(converted.tablesUsed);
    setParseTrace(converted.parseTrace);

    pushHistory({
      dbId: targetDb,
      question: q,
      sql: converted.sql,
      mysqlSql: converted.mysqlSql,
      explanation: converted.explanation,
      tablesUsed: converted.tablesUsed,
    });

    await runQuery(converted.sql, targetDb);
  };

  const activeSqlDisplay =
    dialectTab === "mysql" && mysqlSql ? mysqlSql : sql;
  const hasDialectDifference =
    Boolean(mysqlSql) &&
    mysqlSql.replace(/\s+/g, " ").trim() !== sql.replace(/\s+/g, " ").trim();

  const dbHistory = history.filter((h) => h.dbId === dbId);

  const handleCopySql = async () => {
    await navigator.clipboard.writeText(activeSqlDisplay);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 1600);
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          {/* Brand + Mobile sidebar toggle */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="เปิดโครงสร้างฐานข้อมูล"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold tracking-tight text-slate-900 sm:text-base">
                  SQLCraft{" "}
                  <span className="font-mono text-xs font-semibold text-indigo-600">
                    TH / EN
                  </span>
                </h1>
                <span className="hidden rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200 sm:inline-flex">
                  Rule-Based Engine
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-500 sm:block">
                แปลงคำสั่งภาษาไทย/อังกฤษเป็น SQL พร้อมรันฐานข้อมูลจริงในเบราว์เซอร์
              </p>
            </div>
          </div>

          {/* Database Switcher Pill */}
          <div className="flex items-center rounded-xl border border-slate-200 bg-slate-100/80 p-1">
            {(["sakila", "university"] as DatabaseId[]).map((id) => {
              const meta = DATABASES[id];
              const active = dbId === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSwitchDatabase(id)}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "bg-white text-indigo-700 shadow-xs ring-1 ring-slate-200/80"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Database className="h-3.5 w-3.5" />
                  <span>{id === "sakila" ? "Sakila" : "University"}</span>
                  <span className="hidden rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-500 sm:inline">
                    {meta.tables.length} ตาราง
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-2">
            {/* DB engine status */}
            <div className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 xl:flex">
              {dbState === "loading" ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                  กำลังโหลด DB...
                </>
              ) : dbState === "ready" ? (
                <>
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  SQLite พร้อมรัน
                </>
              ) : (
                <>
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  โหลด DB พลาด
                </>
              )}
            </div>

            <button
              type="button"
              onClick={handleResetDatabase}
              title="รีเซ็ตข้อมูลในฐานข้อมูลกลับเป็นค่าเริ่มต้น"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">รีเซ็ต DB</span>
            </button>

            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                historyOpen
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">ประวัติ</span>
              {dbHistory.length > 0 && (
                <span className="rounded-full bg-slate-200/80 px-1.5 text-[10px] font-semibold text-slate-700">
                  {dbHistory.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>คู่มือคำสั่ง</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="mx-auto flex w-full max-w-[1600px] flex-1">
        {/* Desktop Sidebar */}
        <aside className="hidden w-72 shrink-0 border-r border-slate-200 bg-white lg:block xl:w-80">
          <div className="sticky top-[57px] h-[calc(100vh-57px)]">
            <SchemaExplorer
              database={activeDb}
              highlightedTables={tablesUsed}
              onPreviewTable={handlePreviewTable}
            />
          </div>
        </aside>

        {/* Mobile Sidebar Drawer */}
        {sidebarOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <div
              className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
              onClick={() => setSidebarOpen(false)}
            />
            <div className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col bg-white shadow-2xl">
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
              <SchemaExplorer
                database={activeDb}
                highlightedTables={tablesUsed}
                onPreviewTable={handlePreviewTable}
              />
            </div>
          </div>
        )}

        {/* Workspace Column */}
        <main className="min-w-0 flex-1 space-y-5 p-4 sm:p-6">
          {dbLoadError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{dbLoadError}</span>
            </div>
          )}

          {/* Optional History Bar */}
          {historyOpen && (
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <History className="h-4 w-4 text-indigo-600" />
                  ประวัติคำถามล่าสุด ({activeDb.label})
                </div>
                {dbHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const remaining = history.filter((h) => h.dbId !== dbId);
                      setHistory(remaining);
                      localStorage.setItem(
                        STORAGE_HISTORY_KEY,
                        JSON.stringify(remaining)
                      );
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-rose-600 hover:underline"
                  >
                    <Trash2 className="h-3 w-3" />
                    ล้างประวัติ
                  </button>
                )}
              </div>
              {dbHistory.length === 0 ? (
                <p className="py-3 text-center text-xs text-slate-400">
                  ยังไม่มีประวัติคำถามในฐานข้อมูลนี้
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {dbHistory.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setQuestion(item.question);
                        setSql(item.sql);
                        setMysqlSql(item.mysqlSql);
                        setDialectTab("sqlite");
                        setExplanation(item.explanation);
                        setTablesUsed(item.tablesUsed);
                        setHistoryOpen(false);
                        runQuery(item.sql);
                      }}
                      className="rounded-xl border border-slate-200 p-3 text-left transition hover:border-indigo-300 hover:bg-indigo-50/40"
                    >
                      <p className="line-clamp-1 text-xs font-medium text-slate-800">
                        {item.question}
                      </p>
                      <p className="mt-1 line-clamp-1 font-mono text-[11px] text-slate-500">
                        {item.sql}
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Step 1: Natural Language Input Card */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="nl-question"
                className="flex items-center gap-2 text-sm font-semibold text-slate-900"
              >
                <Wand2 className="h-4 w-4 text-indigo-600" />
                พิมพ์คำถามภาษาไทย หรือ ภาษาอังกฤษ
              </label>
              <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700">
                กำลังใช้ฐานข้อมูล: {activeDb.label}
              </span>
            </div>

            <div className="mt-3">
              <textarea
                id="nl-question"
                rows={3}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleConvertAndRun();
                  }
                }}
                placeholder={
                  dbId === "sakila"
                    ? 'เช่น "แสดงชื่อลูกค้าที่จ่ายเงินเช่าหนังรวมมากที่สุด 10 คนแรก" หรือ "Top 10 actors by film count"'
                    : 'เช่น "หานักศึกษาทุกคนที่เรียนวิชาในภาควิชา Comp. Sci. พร้อมเกรด" หรือ "Instructors earning above department average"'
                }
                className="w-full resize-none rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            {/* Action row */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <span>กด</span>
                <kbd className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                  Ctrl + Enter
                </kbd>
                <span>เพื่อแปลงและรันทันที</span>
              </div>

              <button
                type="button"
                disabled={dbState !== "ready"}
                onClick={() => handleConvertAndRun()}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Wand2 className="h-4 w-4" />
                แปลงเป็น SQL & รันทันที
              </button>
            </div>

            {/* Example Prompt Chips */}
            <div className="mt-4 border-t border-slate-100 pt-3">
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                <BookOpen className="h-3.5 w-3.5 text-slate-400" />
                ตัวอย่างคำถาม (กดเพื่อแปลงและรันทันที):
              </div>
              <div className="flex flex-wrap gap-1.5">
                {EXAMPLE_PROMPTS[dbId].map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    disabled={dbState !== "ready"}
                    onClick={() => handleConvertAndRun(ex.question)}
                    className="group inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-1 text-xs text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-800 disabled:opacity-50"
                  >
                    <span
                      className={`rounded px-1 py-0.2 font-mono text-[9px] font-semibold ${
                        ex.lang === "TH"
                          ? "bg-indigo-100 text-indigo-700"
                          : "bg-teal-100 text-teal-700"
                      }`}
                    >
                      {ex.lang}
                    </span>
                    <span>{ex.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Step 2: SQL Editor & Rule-Based Parse Trace */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/80 px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Code2 className="h-4 w-4 text-indigo-600" />
                  <span>คำสั่ง SQL</span>
                </div>

                {hasDialectDifference && (
                  <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setDialectTab("sqlite")}
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
                        dialectTab === "sqlite"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      SQLite (รันในเว็บ)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDialectTab("mysql")}
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
                        dialectTab === "mysql"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      MySQL 8 (สำหรับส่งงาน)
                    </button>
                  </div>
                )}

                {parseTrace && (
                  <span className="hidden rounded-full bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-medium text-indigo-700 ring-1 ring-indigo-200 sm:inline">
                    {parseTrace.intent}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReadOnly((v) => !v)}
                  title={
                    readOnly
                      ? "โหมดปลอดภัย: อนุญาตเฉพาะ SELECT"
                      : "โหมดแก้ไข: รัน INSERT/UPDATE/DELETE ได้ในเบราว์เซอร์"
                  }
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                    readOnly
                      ? "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                      : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  }`}
                >
                  {readOnly ? (
                    <>
                      <Lock className="h-3 w-3 text-slate-500" />
                      Read-Only
                    </>
                  ) : (
                    <>
                      <Unlock className="h-3 w-3 text-amber-600" />
                      Write Mode
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCopySql}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
                >
                  {copiedSql ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      คัดลอกแล้ว
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-slate-500" />
                      คัดลอก SQL
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isRunning || dbState !== "ready"}
                  onClick={() => runQuery(sql)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  {isRunning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  )}
                  รัน SQL
                </button>
              </div>
            </div>

            {/* Dark SQL Code Area */}
            <div className="bg-slate-950 p-3 sm:p-4">
              <textarea
                value={activeSqlDisplay}
                readOnly={dialectTab === "mysql"}
                onChange={(e) => {
                  if (dialectTab === "sqlite") setSql(e.target.value);
                }}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    runQuery(sql);
                  }
                }}
                spellCheck={false}
                rows={6}
                className="w-full resize-y bg-transparent font-mono text-xs leading-relaxed text-emerald-300 placeholder:text-slate-500 focus:outline-none sm:text-[13px]"
              />
            </div>

            {/* Rule-Based Parse Trace & Explanation */}
            {(explanation || parseTrace || warnings.length > 0) && (
              <div className="space-y-2.5 border-t border-slate-200 bg-indigo-50/40 px-4 py-3">
                {explanation && (
                  <div className="flex items-start gap-2 text-xs text-slate-700 leading-relaxed">
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                    <p>{explanation}</p>
                  </div>
                )}

                {parseTrace && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                    {parseTrace.joinPath.length > 0 && (
                      <div className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 ring-1 ring-slate-200">
                        <GitBranch className="h-3 w-3 text-indigo-600" />
                        <span className="font-medium text-slate-500">FK Path:</span>
                        <span className="font-mono font-semibold text-indigo-700">
                          {parseTrace.joinPath.join(" → ")}
                        </span>
                      </div>
                    )}
                    {parseTrace.filters.map((f, i) => (
                      <span
                        key={`f-${i}`}
                        className="rounded-lg bg-amber-50 px-2 py-1 font-mono text-amber-800 ring-1 ring-amber-200"
                      >
                        WHERE: {f}
                      </span>
                    ))}
                    {parseTrace.aggregations.map((a, i) => (
                      <span
                        key={`a-${i}`}
                        className="rounded-lg bg-emerald-50 px-2 py-1 font-mono text-emerald-800 ring-1 ring-emerald-200"
                      >
                        AGG: {a}
                      </span>
                    ))}
                  </div>
                )}

                {warnings.map((w, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Error Banner */}
            {errorMsg && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  <span className="font-mono">{errorMsg}</span>
                </div>
                {readOnly && errorMsg.includes("Read-Only") && (
                  <button
                    type="button"
                    onClick={() => {
                      setReadOnly(false);
                      runQuery(sql, dbId, true);
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700"
                  >
                    <Unlock className="h-3.5 w-3.5" />
                    เปิด Write Mode แล้วรัน
                  </button>
                )}
              </div>
            )}
          </section>

          {/* Step 3: Live Query Results */}
          <section>
            <ResultsTable result={result} dbId={dbId} />
          </section>
        </main>
      </div>

      {/* Syntax Guide Modal */}
      {guideOpen && (
        <SyntaxGuideModal
          open={guideOpen}
          onClose={() => setGuideOpen(false)}
          dbId={dbId}
        />
      )}
    </div>
  );
}
