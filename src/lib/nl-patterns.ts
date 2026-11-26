import type { DatabaseId } from "./schemas";
import type { NlToSqlResult } from "./nl-to-sql";

// ============================================================================
// DATE & MONTH HELPERS (Index-friendly range syntax — works in SQLite & MySQL!)
// ============================================================================

const MONTHS: Array<[string, number, string[]]> = [
  ["01", 1, ["january", "jan", "มกราคม", "ม.ค."]],
  ["02", 2, ["february", "feb", "กุมภาพันธ์", "ก.พ."]],
  ["03", 3, ["march", "mar", "มีนาคม", "มี.ค."]],
  ["04", 4, ["april", "apr", "เมษายน", "เม.ย."]],
  ["05", 5, ["may", "พฤษภาคม", "พ.ค."]],
  ["06", 6, ["june", "jun", "มิถุนายน", "มิ.ย."]],
  ["07", 7, ["july", "jul", "กรกฎาคม", "ก.ค."]],
  ["08", 8, ["august", "aug", "สิงหาคม", "ส.ค."]],
  ["09", 9, ["september", "sep", "sept", "กันยายน", "ก.ย."]],
  ["10", 10, ["october", "oct", "ตุลาคม", "ต.ค."]],
  ["11", 11, ["november", "nov", "พฤศจิกายน", "พ.ย."]],
  ["12", 12, ["december", "dec", "ธันวาคม", "ธ.ค."]],
];

export interface DateRangeFilter {
  start: string;
  end: string;
  endOp: "<" | "<=";
  label: string;
  year?: number;
}

export function extractDateRange(raw: string): DateRangeFilter | null {
  const lower = raw.toLowerCase();

  // 1. Explicit ISO date range: from 2005-06-15 up to (not including) 2005-06-21 / between 2005-05-25 and 2005-05-26
  const isoRange = raw.match(
    /(?:from|between|ระหว่าง|ตั้งแต่)\s*['"]?(\d{4}-\d{2}-\d{2})['"]?\s*(?:up to(?:\s*\(but not including\))?|to before|to|and|ถึง|จนถึง|-)\s*['"]?(\d{4}-\d{2}-\d{2})['"]?/i
  );
  if (isoRange) {
    const exclusive =
      lower.includes("not including") ||
      lower.includes("before") ||
      lower.includes("ก่อน");
    return {
      start: isoRange[1],
      end: isoRange[2],
      endOp: exclusive ? "<" : "<=",
      label: `${isoRange[1]} .. ${isoRange[2]}`,
    };
  }

  // 2. Quarter: Q1/Q2/Q3/Q4 2005 or ไตรมาส 2 ปี 2005
  const qMatch = raw.match(/(?:q([1-4])|ไตรมาส\s*([1-4]))\s*(?:ปี\s*)?(20\d{2}|19\d{2})/i);
  if (qMatch) {
    const q = parseInt(qMatch[1] || qMatch[2], 10);
    const y = parseInt(qMatch[3], 10);
    const startMonth = String((q - 1) * 3 + 1).padStart(2, "0");
    const endYear = q === 4 ? y + 1 : y;
    const endMonth = q === 4 ? "01" : String(q * 3 + 1).padStart(2, "0");
    return {
      start: `${y}-${startMonth}-01`,
      end: `${endYear}-${endMonth}-01`,
      endOp: "<",
      label: `Q${q} ${y}`,
      year: y,
    };
  }

  // 3. Specific day + time (e.g. "from 10 pm of May 26, 2005 to Midnight")
  if (lower.includes("10 pm") && lower.includes("may 26") && lower.includes("2005")) {
    return {
      start: "2005-05-26 22:00:00",
      end: "2005-05-27 00:00:00",
      endOp: "<=",
      label: "2005-05-26 22:00..24:00",
      year: 2005,
    };
  }

  // 4. Month + Year (e.g. "July 2005", "กรกฎาคม 2005", "August 2005")
  const yearMatch = raw.match(/\b(20\d{2}|19\d{2})\b/);
  if (yearMatch) {
    const y = parseInt(yearMatch[1], 10);
    for (const [mm, mNum, syns] of MONTHS) {
      if (
        syns.some((s) =>
          /^[a-z.]+$/.test(s)
            ? new RegExp(`(?<![a-z])${s.replace(/\./g, "\\.")}(?![a-z])`, "i").test(lower)
            : lower.includes(s)
        )
      ) {
        const nextY = mNum === 12 ? y + 1 : y;
        const nextM = mNum === 12 ? "01" : String(mNum + 1).padStart(2, "0");
        return {
          start: `${y}-${mm}-01`,
          end: `${nextY}-${nextM}-01`,
          endOp: "<",
          label: `${y}-${mm}`,
          year: y,
        };
      }
    }

    // 5. Year only (e.g. "ในปี 2005", "in 2005", "(2005 only)")
    if (
      lower.includes("ปี") ||
      lower.includes("year") ||
      lower.includes("in " + y) ||
      lower.includes(String(y) + " only") ||
      lower.includes("during " + y)
    ) {
      return {
        start: `${y}-01-01`,
        end: `${y + 1}-01-01`,
        endOp: "<",
        label: `ปี ${y}`,
        year: y,
      };
    }
  }

  return null;
}

function buildDatePred(col: string, dr: DateRangeFilter): string {
  return `${col} >= '${dr.start}' AND ${col} ${dr.endOp} '${dr.end}'`;
}

function hasKw(lower: string, kws: string[]): boolean {
  return kws.some((k) => {
    if (/^[a-z0-9_.\-\s]+$/.test(k)) {
      const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, "i").test(lower);
    }
    return lower.includes(k);
  });
}

function extractCustomAlias(raw: string, fallback: string): string {
  const m =
    raw.match(/(?:ชื่อ|เป็น|as|named|alias)\s*['"`]?([a-zA-Z_][a-zA-Z0-9_]*)['"`]?/i);
  if (m) {
    const reserved = new Set(["select", "from", "where", "sql", "view", "index", "cte", "case", "table", "as", "is", "in", "or", "and", "null", "not", "by"]);
    if (!reserved.has(m[1].toLowerCase())) return m[1];
  }
  return fallback;
}

const PATTERN_SAKILA_CATEGORIES: Array<[string, string[]]> = [
  ["Action", ["action", "แอคชั่น", "แอ็คชั่น", "บู๊"]],
  ["Animation", ["animation", "แอนิเมชั่น", "การ์ตูน"]],
  ["Children", ["children", "เด็ก"]],
  ["Classics", ["classics", "classic", "คลาสสิก"]],
  ["Comedy", ["comedy", "ตลก", "คอมเมดี้"]],
  ["Documentary", ["documentary", "สารคดี"]],
  ["Drama", ["drama", "ดราม่า"]],
  ["Family", ["family", "ครอบครัว"]],
  ["Foreign", ["foreign", "ต่างประเทศ"]],
  ["Games", ["games", "เกม"]],
  ["Horror", ["horror", "สยองขวัญ", "ผี"]],
  ["Music", ["music", "ดนตรี", "เพลง"]],
  ["Sci-Fi", ["sci-fi", "scifi", "ไซไฟ", "วิทยาศาสตร์"]],
  ["Sports", ["sports", "sport", "กีฬา"]],
  ["Travel", ["travel", "ท่องเที่ยว"]],
];

function extractAllSakilaCategories(lower: string): string[] {
  const found: string[] = [];
  for (const [catName, syns] of PATTERN_SAKILA_CATEGORIES) {
    if (hasKw(lower, syns)) found.push(catName);
  }
  return found;
}

/**
 * Dynamically extracts CASE tiers for film demand/popularity from Thai or English text.
 * Supports arbitrary thresholds & labels (e.g. >=30 High Demand, >=15 Medium Demand, >0 Low Demand, else No Demand).
 */
function buildDemandCaseClause(raw: string, lower: string, countExpr: string): { clause: string; alias: string } | null {
  const wantsStatus = hasKw(lower, [
    "จำแนกสถานะ",
    "สถานะความนิยม",
    "ระดับความนิยม",
    "demand",
    "high demand",
    "medium demand",
    "low demand",
    "no demand",
    "popularity",
  ]);
  if (!wantsStatus) return null;

  // Extract thresholds & labels cleanly within the same clause (never crossing into earlier paragraphs)
  const highM = raw.match(/(?:ตั้งแต่|>=|at least)\s*(\d+)\s*(?:ครั้ง|rentals)?\s*(?:ขึ้นไป|or more)?[^\n]{0,45}?(?:สถานะ|as|label|is)\s*['"]?([A-Za-z][A-Za-z0-9 _-]{1,25})['"]?/i);
  const medM = raw.match(/(?:ตั้งแต่|between|from)\s*(\d+)\s*(?:ครั้ง)?\s*(?:แต่ไม่ถึง|ถึง|to|and|-)\s*(\d+)[^\n]{0,45}?(?:สถานะ|as|label|is)\s*['"]?([A-Za-z][A-Za-z0-9 _-]{1,25})['"]?/i);
  const lowM = raw.match(/(?:น้อยกว่า|less than|<)\s*(\d+)[^\n]{0,60}?(?:สถานะ|as|label|is)\s*['"]?([A-Za-z][A-Za-z0-9 _-]{1,25})['"]?/i);
  const zeroM = raw.match(/(?:ไม่เคยถูกเช่า|(?<!\d)0\s*(?:ครั้ง|rentals)|never rented)[^\n]{0,45}?(?:สถานะ|\bas\b|\blabel\b|\bis\b)\s*['"]?([A-Za-z][A-Za-z0-9 _-]{1,25})['"]?/i);

  const highThr = highM ? parseInt(highM[1], 10) : 30;
  const medThr = medM ? parseInt(medM[1], 10) : 15;
  const cleanLabel = (s: string | undefined, fallback: string) => {
    if (!s) return fallback;
    const trimmed = s.trim().replace(/\s+(?:ภาพยนตร์|หนัง|และ|หรือ|จากนั้น|โดย).*$/, "").trim();
    return trimmed.length >= 2 ? trimmed : fallback;
  };

  const highLabel = cleanLabel(highM?.[2], "High Demand");
  const medLabel = cleanLabel(medM?.[3], "Medium Demand");
  const lowLabel = cleanLabel(lowM?.[2], "Low Demand");
  const zeroLabel = cleanLabel(zeroM?.[1], "No Demand");

  const alias = hasKw(lower, ["demand"]) ? "demand_status" : "popularity_status";
  const clause = `CASE\n    WHEN ${countExpr} >= ${highThr} THEN '${highLabel}'\n    WHEN ${countExpr} >= ${medThr} THEN '${medLabel}'\n    WHEN ${countExpr} > 0 THEN '${lowLabel}'\n    ELSE '${zeroLabel}'\n  END AS ${alias}`;
  return { clause, alias };
}

// ============================================================================
// CSS222 LAB 2–11 COMPOSITIONAL PATTERN ENGINE (Rule-Based)
// ============================================================================

export function tryLabPatterns(
  dbId: DatabaseId,
  raw: string,
  lower: string,
  lang: "th" | "en"
): NlToSqlResult | null {
  // ==========================================================================
  // A. LAB 9: CREATE [UNIQUE] INDEX
  // ==========================================================================
  if (
    hasKw(lower, ["สร้าง index", "สร้างดัชนี", "create index", "create unique index", "composite index", "single-column index"])
  ) {
    const isUnique = hasKw(lower, ["unique", "ไม่ซ้ำ"]);
    const knownTables =
      dbId === "sakila"
        ? ["customer", "payment", "rental", "film", "actor", "address", "city", "country", "inventory", "staff", "store"]
        : ["student", "instructor", "course", "department", "section", "takes", "teaches", "classroom", "advisor", "prereq"];

    const onTableMatch = raw.match(/\b(?:on|บนตาราง|ตาราง)\s+([a-zA-Z_][a-zA-Z0-9_]*)/i);
    const table =
      (onTableMatch && knownTables.includes(onTableMatch[1].toLowerCase())
        ? onTableMatch[1].toLowerCase()
        : null) ||
      knownTables.find((t) => hasKw(lower, [t])) ||
      (dbId === "sakila" ? "payment" : "student");

    // Extract column names mentioned in prompt
    const colCandidates =
      dbId === "sakila"
        ? ["customer_id", "payment_date", "amount", "last_name", "first_name", "email", "rental_date", "title", "rating", "film_id", "store_id"]
        : ["dept_name", "salary", "name", "course_id", "semester", "year", "tot_cred", "building"];

    const cols = colCandidates.filter((c) => hasKw(lower, [c]));
    if (cols.length === 0) {
      if (table === "customer") cols.push("last_name");
      else if (table === "payment") cols.push("customer_id", "payment_date");
      else if (table === "actor") cols.push("first_name");
      else cols.push(dbId === "sakila" ? "title" : "dept_name");
    }

    const idxNameMatch = raw.match(/\b(idx_[a-zA-Z0-9_]+)\b/);
    const idxName = idxNameMatch ? idxNameMatch[1] : `idx_${table}_${cols.join("_")}`;
    const sql = `CREATE ${isUnique ? "UNIQUE " : ""}INDEX ${idxName}\nON ${table} (${cols.join(", ")});`;

    return {
      sql,
      mysqlSql: sql,
      explanation:
        lang === "th"
          ? `สร้าง ${isUnique ? "Unique " : ""}${cols.length > 1 ? "Composite " : ""}Index ชื่อ ${idxName} บนตาราง ${table} คอลัมน์ (${cols.join(", ")}) — เปิด Write Mode เพื่อรันทดสอบในเบราว์เซอร์`
          : `Creates a ${isUnique ? "unique " : ""}${cols.length > 1 ? "composite " : ""}index ${idxName} on ${table}(${cols.join(", ")}). Switch to Write Mode to execute in-browser.`,
      tablesUsed: [table],
      warnings: [
        lang === "th"
          ? "คำสั่ง CREATE INDEX เป็น DDL — กดปุ่ม 'Write Mode' (หรือปุ่มสลับโหมดด้านล่าง) เพื่อรันสร้างจริงใน SQLite"
          : "CREATE INDEX is a DDL statement — enable Write Mode to execute it in-browser.",
      ],
      parseTrace: {
        language: lang,
        intent: isUnique ? "DDL: CREATE UNIQUE INDEX" : "DDL: CREATE INDEX",
        matchedEntities: [`ตาราง → ${table}`, `คอลัมน์ → (${cols.join(", ")})`],
        joinPath: [table],
        filters: [],
        aggregations: [],
        groupBy: [],
        orderBy: [],
        limit: null,
      },
    };
  }

  // ==========================================================================
  // B. LAB 10: RECURSIVE CTEs (Numbers 1..N & Course Prerequisites)
  // ==========================================================================
  if (
    hasKw(lower, ["recursive", "รีเคอร์ซีฟ", "สร้างตัวเลข", "generate numbers"]) &&
    (hasKw(lower, ["ตัวเลข", "number", "numbers", "เลข", "1 to", "1 ถึง"]) || lower.includes("is_even"))
  ) {
    const rangeM = raw.match(/(\d+)\s*(?:to|ถึง|-)\s*(\d+)/i);
    const startN = rangeM ? parseInt(rangeM[1], 10) : 1;
    const endN = rangeM ? parseInt(rangeM[2], 10) : 20;
    const wantEven = hasKw(lower, ["is_even", "เลขคู่", "even"]);

    const selectPart = wantEven
      ? `SELECT\n  n,\n  CASE WHEN n % 2 = 0 THEN 1 ELSE 0 END AS is_even\nFROM numbers;`
      : `SELECT n\nFROM numbers;`;
    const sql = `WITH RECURSIVE numbers AS (\n  SELECT ${startN} AS n\n  UNION ALL\n  SELECT n + 1\n  FROM numbers\n  WHERE n < ${endN}\n)\n${selectPart}`;

    return {
      sql,
      mysqlSql: sql,
      explanation:
        lang === "th"
          ? `สร้าง Recursive CTE ชื่อ numbers เพื่อสร้างตัวเลขตั้งแต่ ${startN} ถึง ${endN}${wantEven ? " พร้อมคอลัมน์ is_even (1 = เลขคู่, 0 = เลขคี่)" : ""}`
          : `Uses a Recursive CTE to generate numbers from ${startN} to ${endN}${wantEven ? " with an is_even indicator column" : ""}.`,
      tablesUsed: [],
      warnings: [],
      parseTrace: {
        language: lang,
        intent: "Recursive CTE (Number Series)",
        matchedEntities: [`ช่วงตัวเลข → ${startN}..${endN}`, ...(wantEven ? ["is_even → n % 2 = 0"] : [])],
        joinPath: ["numbers (CTE)"],
        filters: [`n < ${endN}`],
        aggregations: [],
        groupBy: [],
        orderBy: [],
        limit: null,
      },
    };
  }

  if (
    dbId === "university" &&
    hasKw(lower, ["recursive", "รีเคอร์ซีฟ", "ทุกระดับ", "all prerequisites", "chain"]) &&
    hasKw(lower, ["prereq", "prerequisite", "prerequisites", "วิชาบังคับก่อน", "บังคับก่อน"])
  ) {
    const codeM = raw.match(/\b([A-Z]{2,4}-\d{3})\b/);
    const courseCode = codeM ? codeM[1] : "CS-315";
    const sql = `WITH RECURSIVE prereq_chain AS (\n  SELECT\n    prereq_id AS course_id,\n    1 AS lvl\n  FROM prereq\n  WHERE course_id = '${courseCode}'\n  UNION ALL\n  SELECT\n    p.prereq_id,\n    pc.lvl + 1\n  FROM prereq AS p\n  INNER JOIN prereq_chain AS pc\n    ON p.course_id = pc.course_id\n  WHERE pc.lvl < 10\n)\nSELECT\n  pc.course_id,\n  c.title,\n  pc.lvl\nFROM prereq_chain AS pc\nLEFT JOIN course AS c ON pc.course_id = c.course_id\nORDER BY pc.lvl ASC, pc.course_id ASC;`;

    return {
      sql,
      mysqlSql: sql,
      explanation:
        lang === "th"
          ? `ใช้ Recursive CTE (prereq_chain) ไล่หาวิชาบังคับก่อนทั้งหมดของ ${courseCode} ทุกระดับ (lvl = 1, 2, ...)`
          : `Uses a Recursive CTE (prereq_chain) to traverse all direct and indirect prerequisites of ${courseCode} with level depth.`,
      tablesUsed: ["prereq", "course"],
      warnings: [],
      parseTrace: {
        language: lang,
        intent: "Recursive CTE (Hierarchy Traversal)",
        matchedEntities: [`วิชาเป้าหมาย → ${courseCode}`, "Recursive → prereq_chain"],
        joinPath: ["prereq", "prereq_chain", "course"],
        filters: [`course_id = '${courseCode}'`, "pc.lvl < 10"],
        aggregations: [],
        groupBy: [],
        orderBy: ["pc.lvl ASC", "pc.course_id ASC"],
        limit: null,
      },
    };
  }

  // ==========================================================================
  // C. LAB 11: SPECIFIC HOMEWORK VIEWS (Privacy View, Film Report View)
  // ==========================================================================
  if (
    dbId === "sakila" &&
    hasKw(lower, ["view", "วิว"]) &&
    hasKw(lower, ["privacy", "ซ่อน", "obscure", "*****", "first 3", "3 ตัวแรก", "3 ตัวอักษร"])
  ) {
    const sqlSqlite = `CREATE VIEW customer_privacy_view AS\nSELECT\n  c.customer_id,\n  c.first_name,\n  c.last_name,\n  CONCAT(SUBSTRING(a.address, 1, 3), '*****') AS masked_address\nFROM customer AS c\nINNER JOIN address AS a ON c.address_id = a.address_id;`;
    const sqlMysql = `CREATE OR REPLACE VIEW customer_privacy_view AS\nSELECT\n  c.customer_id,\n  c.first_name,\n  c.last_name,\n  CONCAT(SUBSTRING(a.address, 1, 3), '*****') AS masked_address\nFROM customer AS c\nINNER JOIN address AS a ON c.address_id = a.address_id;`;
    return {
      sql: sqlSqlite,
      mysqlSql: sqlMysql,
      explanation:
        lang === "th"
          ? "สร้าง Privacy View (customer_privacy_view) ที่ซ่อนที่อยู่ลูกค้าโดยแสดงเฉพาะ 3 ตัวอักษรแรกแล้วต่อท้ายด้วย '*****' (เปิด Write Mode เพื่อสร้าง View แล้วลอง SELECT * FROM customer_privacy_view)"
          : "Creates customer_privacy_view obscuring customer addresses to the first 3 characters followed by '*****'.",
      tablesUsed: ["customer", "address"],
      warnings: [
        lang === "th"
          ? "คำสั่ง CREATE VIEW เป็น DDL — กดสลับเป็น 'Write Mode' เพื่อสร้าง View ในฐานข้อมูลจำลอง"
          : "CREATE VIEW requires Write Mode to run in-browser.",
      ],
      parseTrace: {
        language: lang,
        intent: "DDL: CREATE VIEW (Privacy Masking)",
        matchedEntities: ["ลูกค้า → customer", "ที่อยู่ → address", "ซ่อน 3 ตัวแรก → SUBSTR(...,1,3) || '*****'"],
        joinPath: ["customer", "address"],
        filters: [],
        aggregations: [],
        groupBy: [],
        orderBy: [],
        limit: null,
      },
    };
  }

  if (
    dbId === "sakila" &&
    hasKw(lower, ["view", "วิว"]) &&
    hasKw(lower, ["film report", "รายงานหนัง", "รายงานภาพยนตร์"]) ||
    (dbId === "sakila" &&
      hasKw(lower, ["number of actors", "จำนวนนักแสดง"]) &&
      hasKw(lower, ["inventory", "copies", "สำเนา"]) &&
      hasKw(lower, ["rentals", "การเช่า"]))
  ) {
    const isView = hasKw(lower, ["view", "วิว"]);
    const body = `SELECT\n  f.film_id,\n  f.title,\n  c.name AS category,\n  COUNT(DISTINCT fa.actor_id) AS actor_count,\n  COUNT(DISTINCT i.inventory_id) AS inventory_copies,\n  COUNT(DISTINCT r.rental_id) AS rental_count\nFROM film AS f\nLEFT JOIN film_category AS fc ON f.film_id = fc.film_id\nLEFT JOIN category AS c ON fc.category_id = c.category_id\nLEFT JOIN film_actor AS fa ON f.film_id = fa.film_id\nLEFT JOIN inventory AS i ON f.film_id = i.film_id\nLEFT JOIN rental AS r ON i.inventory_id = r.inventory_id\nGROUP BY f.film_id, f.title, c.name\nORDER BY rental_count DESC, f.title ASC;`;
    return {
      sql: isView ? `CREATE VIEW film_report_view AS\n${body}` : body,
      mysqlSql: isView ? `CREATE OR REPLACE VIEW film_report_view AS\n${body}` : body,
      explanation:
        lang === "th"
          ? `${isView ? "สร้าง View รายงานภาพยนตร์ (film_report_view) " : "สร้างรายงานภาพยนตร์ "}แสดงชื่อหนัง หมวดหมู่ จำนวนนักแสดง จำนวนสำเนาในคลัง และจำนวนครั้งที่ถูกเช่า โดยใช้ LEFT JOIN + COUNT(DISTINCT ...)`
          : `${isView ? "Creates film_report_view " : "Builds a film report "}showing title, category, actor count, inventory copies, and rental count via LEFT JOINs and COUNT(DISTINCT).`,
      tablesUsed: ["film", "film_category", "category", "film_actor", "inventory", "rental"],
      warnings: isView
        ? [lang === "th" ? "คำสั่ง CREATE VIEW เป็น DDL — กดสลับเป็น 'Write Mode' เพื่อสร้าง View" : "CREATE VIEW requires Write Mode."]
        : [],
      parseTrace: {
        language: lang,
        intent: isView ? "DDL: CREATE VIEW (Film Report)" : "Multi-Metric Film Report",
        matchedEntities: ["film", "category", "actor_count", "inventory_copies", "rental_count"],
        joinPath: ["film", "film_category", "category", "film_actor", "inventory", "rental"],
        filters: [],
        aggregations: ["COUNT(DISTINCT actor_id)", "COUNT(DISTINCT inventory_id)", "COUNT(DISTINCT rental_id)"],
        groupBy: ["f.film_id", "f.title", "c.name"],
        orderBy: ["rental_count DESC", "f.title ASC"],
        limit: null,
      },
    };
  }

  // ==========================================================================
  // C2. COMPOSITIONAL MULTI-CTE FILM ANALYTICAL REPORT (Fan-Out-Proof!)
  // Handles complex film reports combining inventory copies + rentals (+year) + payment revenue
  // + LEFT JOIN all films + COALESCE 0 + CASE demand classification + multi-category IN + tie-breaker sort
  // ==========================================================================
  if (
    dbId === "sakila" &&
    hasKw(lower, ["ภาพยนตร์", "หนัง", "film", "films"]) &&
    !hasKw(lower, ["แยกตามประเภท", "แยกตามหมวดหมู่", "แต่ละประเภท", "แต่ละหมวดหมู่", "by category", "each category", "per category", "รายงานประเภทภาพยนตร์", "category report"]) &&
    (hasKw(lower, ["จำนวนสำเนา", "สำเนา", "copies", "inventory"]) || hasKw(lower, ["ไม่นับ", "ซ้ำจากการเชื่อม", "double count"])) &&
    hasKw(lower, ["เช่า", "rental", "rentals"]) &&
    (hasKw(lower, ["รายได้", "ชำระเงิน", "payment", "revenue"]) || hasKw(lower, ["จำแนกสถานะ", "demand", "ความนิยม"]))
  ) {
    const dr = extractDateRange(raw);
    const categories = extractAllSakilaCategories(lower);
    const wantActors = hasKw(lower, ["นักแสดง", "actor", "actors"]);
    const wantRevenue = hasKw(lower, ["รายได้", "ชำระเงิน", "payment", "revenue", "sales"]);
    const wantCopies = hasKw(lower, ["สำเนา", "copies", "inventory", "ปริมาณ"]);

    const countAlias = dr?.year ? `rental_count_${dr.year}` : "rental_count";
    const countExpr = `COALESCE(rs.rental_count, 0)`;
    const demandCase = buildDemandCaseClause(raw, lower, countExpr);

    const ctes: string[] = [];
    const joins: string[] = [];
    const tablesUsed: string[] = ["film", "film_category", "category"];
    const aggs: string[] = [];

    if (wantCopies) {
      ctes.push(
        `inventory_counts AS (\n  SELECT\n    film_id,\n    COUNT(inventory_id) AS total_copies\n  FROM inventory\n  GROUP BY film_id\n)`
      );
      joins.push(`LEFT JOIN inventory_counts AS ic\n  ON f.film_id = ic.film_id`);
      tablesUsed.push("inventory");
      aggs.push("COUNT(inventory_id)");
    }

    if (wantActors) {
      ctes.push(
        `actor_counts AS (\n  SELECT\n    film_id,\n    COUNT(DISTINCT actor_id) AS actor_count\n  FROM film_actor\n  GROUP BY film_id\n)`
      );
      joins.push(`LEFT JOIN actor_counts AS ac\n  ON f.film_id = ac.film_id`);
      tablesUsed.push("film_actor");
      aggs.push("COUNT(DISTINCT actor_id)");
    }

    const rentalDateWhere = dr ? `\n  WHERE ${buildDatePred("r.rental_date", dr)}` : "";
    if (wantRevenue) {
      ctes.push(
        `rental_stats AS (\n  SELECT\n    i.film_id,\n    COUNT(DISTINCT r.rental_id) AS rental_count,\n    ROUND(COALESCE(SUM(p.amount), 0), 2) AS total_revenue\n  FROM inventory AS i\n  INNER JOIN rental AS r\n    ON i.inventory_id = r.inventory_id\n  LEFT JOIN payment AS p\n    ON r.rental_id = p.rental_id${rentalDateWhere}\n  GROUP BY i.film_id\n)`
      );
      tablesUsed.push("rental", "payment");
      aggs.push("COUNT(DISTINCT r.rental_id)", "SUM(p.amount)");
    } else {
      ctes.push(
        `rental_stats AS (\n  SELECT\n    i.film_id,\n    COUNT(DISTINCT r.rental_id) AS rental_count\n  FROM inventory AS i\n  INNER JOIN rental AS r\n    ON i.inventory_id = r.inventory_id${rentalDateWhere}\n  GROUP BY i.film_id\n)`
      );
      tablesUsed.push("rental");
      aggs.push("COUNT(DISTINCT r.rental_id)");
    }
    joins.push(`LEFT JOIN rental_stats AS rs\n  ON f.film_id = rs.film_id`);

    const selectCols: string[] = [
      "f.film_id",
      "f.title",
      "c.name AS category",
    ];
    if (wantActors) selectCols.push("COALESCE(ac.actor_count, 0) AS actor_count");
    if (wantCopies) selectCols.push("COALESCE(ic.total_copies, 0) AS total_copies");
    selectCols.push(`${countExpr} AS ${countAlias}`);
    if (wantRevenue) selectCols.push("COALESCE(rs.total_revenue, 0) AS total_revenue");
    if (demandCase) selectCols.push(demandCase.clause);

    const whereParts: string[] = [];
    const filterLabels: string[] = [];
    if (categories.length === 1) {
      whereParts.push(`c.name = '${categories[0]}'`);
      filterLabels.push(`category = '${categories[0]}'`);
    } else if (categories.length >= 2) {
      whereParts.push(`c.name IN (${categories.map((c) => `'${c}'`).join(", ")})`);
      filterLabels.push(`category IN (${categories.join(", ")})`);
    }
    if (dr) filterLabels.push(`r.rental_date (${dr.label})`);

    const orderBy: string[] = [];
    const sortByRevenue =
      wantRevenue &&
      (hasKw(lower, ["เรียงลำดับจากรายได้", "เรียงจากรายได้", "by total revenue", "by revenue"]) ||
        !hasKw(lower, ["เรียงจากจำนวนครั้ง", "by rental count"]));
    if (sortByRevenue) {
      orderBy.push("total_revenue DESC");
    } else {
      orderBy.push(`${countAlias} DESC`);
    }
    orderBy.push("f.title ASC");

    const whereClause = whereParts.length ? `\nWHERE ${whereParts.join("\n  AND ")}` : "";
    const sql = `WITH ${ctes.join(",\n")}\nSELECT\n  ${selectCols.join(",\n  ")}\nFROM film AS f\nINNER JOIN film_category AS fc\n  ON f.film_id = fc.film_id\nINNER JOIN category AS c\n  ON fc.category_id = c.category_id\n${joins.join("\n")}${whereClause}\nORDER BY ${orderBy.join(", ")};`;

    return {
      sql,
      mysqlSql: sql,
      explanation:
        lang === "th"
          ? `ใช้ Multiple CTEs แยกคำนวณจำนวนสำเนา (inventory_counts) และสถิติการเช่า${dr ? ` (${dr.label})` : ""}${
              wantRevenue ? " พร้อมรายได้รวมจาก payment ที่ผูกกับ rental นั้นๆ" : ""
            } (rental_stats) ก่อนนำมา LEFT JOIN กับ film เพื่อป้องกันการนับซ้ำ (Fan-out) แสดงหนังทุกเรื่องด้วย COALESCE(..., 0)${
              demandCase ? ` จำแนกสถานะความนิยมด้วย Searched CASE (${demandCase.alias})` : ""
            }${categories.length ? ` กรองเฉพาะประเภท ${categories.join(", ")}` : ""} และเรียงตาม ${orderBy.join(", ")}`
          : `Pre-aggregates inventory copies and ${dr ? `${dr.label} ` : ""}rental/payment metrics in separate CTEs before LEFT JOINing to film to prevent join fan-out / double-counting, filling missing values with COALESCE(..., 0) and sorting by ${orderBy.join(", ")}.`,
      tablesUsed: [...new Set(tablesUsed)],
      warnings: [],
      parseTrace: {
        language: lang,
        intent: "Multiple CTEs (Anti-Fanout) + LEFT JOIN + CASE",
        matchedEntities: [
          "film → category",
          ...(wantCopies ? ["CTE: inventory_counts"] : []),
          `CTE: rental_stats${dr ? ` (${dr.label})` : ""}`,
          ...(demandCase ? [`CASE → ${demandCase.alias}`] : []),
        ],
        joinPath: [...new Set(tablesUsed)],
        filters: filterLabels,
        aggregations: aggs,
        groupBy: ["film_id (pre-aggregated in CTEs)"],
        orderBy,
        limit: null,
      },
    };
  }

  // ==========================================================================
  // D. USER BENCHMARK & GENERAL CUSTOMER RENTAL REPORT (LEFT JOIN + YEAR IN ON + MIN/MAX + TIE-BREAKER!)
  // ==========================================================================
  if (
    dbId === "sakila" &&
    hasKw(lower, ["ลูกค้า", "customer", "customers"]) &&
    hasKw(lower, ["เช่า", "rental", "rentals", "rented"]) &&
    (hasKw(lower, ["payment_per_rental", "rental_usage", "nullif"]) ||
      (!hasKw(lower, ["ยอดชำระ", "รายได้", "จ่ายเงินรวม", "total_spent", "revenue", "spending", "จำแนก", "แบ่งระดับ", "vip", "tier", "ประเทศ", "country"]) &&
        hasKw(lower, ["ครั้งแรก", "ครั้งล่าสุด", "first", "latest", "last", "รายงานการเช่า", "ไม่เคยเช่า", "even if they have not", "ต้องแสดงด้วย", "ทุกคน"]) &&
        (hasKw(lower, ["ครั้งแรก", "ครั้งล่าสุด", "จำนวนครั้ง", "number of rentals", "rental_id", "rental ids"]) ||
          hasKw(lower, ["ไม่เคยเช่า", "not rented", "even if they have not", "ต้องแสดงด้วย"]))))
  ) {
    const dr = extractDateRange(raw);
    const includeZero = hasKw(lower, [
      "ทุกคน",
      "ไม่เคยเช่า",
      "ต้องแสดงด้วย",
      "even if",
      "not rented",
      "all customers",
      "0 rentals",
      "zero rentals",
      "left join",
    ]);
    const wantFirstDate = hasKw(lower, ["ครั้งแรก", "first rental", "earliest"]);
    const wantLastDate = hasKw(lower, ["ครั้งล่าสุด", "ล่าสุด", "last rental", "latest"]);
    const wantCount =
      hasKw(lower, ["จำนวนครั้ง", "จำนวน", "นับ", "count", "number of rentals", "how many"]) ||
      wantFirstDate ||
      wantLastDate;
    const wantPayments = hasKw(lower, ["payment_per_rental", "number of payments", "จำนวนการชำระเงิน", "nullif", "rental_usage"]);

    // Case D1: Lab 8 Safe Division + rental_usage CASE
    if (wantPayments) {
      const sqlSqlite = `SELECT\n  c.customer_id,\n  CONCAT(c.first_name, ' ', c.last_name) AS full_name,\n  COUNT(DISTINCT r.rental_id) AS rental_count,\n  COUNT(DISTINCT p.payment_id) AS payment_count,\n  ROUND(CAST(COUNT(DISTINCT p.payment_id) AS REAL) / NULLIF(COUNT(DISTINCT r.rental_id), 0), 2) AS payment_per_rental,\n  CASE\n    WHEN COUNT(DISTINCT r.rental_id) = 0 THEN 'No Activity'\n    WHEN COUNT(DISTINCT r.rental_id) <= 10 THEN 'Light'\n    WHEN COUNT(DISTINCT r.rental_id) <= 25 THEN 'Moderate'\n    ELSE 'Frequent'\n  END AS rental_usage\nFROM customer AS c\nLEFT JOIN rental AS r ON c.customer_id = r.customer_id\nLEFT JOIN payment AS p ON c.customer_id = p.customer_id\nGROUP BY c.customer_id, c.first_name, c.last_name\nORDER BY rental_count DESC, c.customer_id ASC;`;
      const sqlMysql = `SELECT\n  c.customer_id,\n  CONCAT(c.first_name, ' ', c.last_name) AS full_name,\n  COUNT(DISTINCT r.rental_id) AS rental_count,\n  COUNT(DISTINCT p.payment_id) AS payment_count,\n  ROUND(COUNT(DISTINCT p.payment_id) / NULLIF(COUNT(DISTINCT r.rental_id), 0), 2) AS payment_per_rental,\n  CASE\n    WHEN COUNT(DISTINCT r.rental_id) = 0 THEN 'No Activity'\n    WHEN COUNT(DISTINCT r.rental_id) <= 10 THEN 'Light'\n    WHEN COUNT(DISTINCT r.rental_id) <= 25 THEN 'Moderate'\n    ELSE 'Frequent'\n  END AS rental_usage\nFROM customer AS c\nLEFT JOIN rental AS r ON c.customer_id = r.customer_id\nLEFT JOIN payment AS p ON c.customer_id = p.customer_id\nGROUP BY c.customer_id, c.first_name, c.last_name\nORDER BY rental_count DESC, c.customer_id ASC;`;

      return {
        sql: sqlSqlite,
        mysqlSql: sqlMysql,
        explanation:
          lang === "th"
            ? "คำนวณจำนวนการเช่า จำนวนการชำระเงิน อัตรา payment_per_rental อย่างปลอดภัยด้วย NULLIF(..., 0) และจัดกลุ่มระดับการใช้งานด้วย Searched CASE (No Activity / Light / Moderate / Frequent)"
            : "Calculates rental count, payment count, safe payment_per_rental via NULLIF(..., 0), and classifies rental_usage using Searched CASE.",
        tablesUsed: ["customer", "rental", "payment"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "LEFT JOIN + Safe Division (NULLIF) + CASE",
          matchedEntities: ["ลูกค้า → customer", "การเช่า → rental", "ชำระเงิน → payment", "Safe Division → NULLIF"],
          joinPath: ["customer", "rental", "payment"],
          filters: [],
          aggregations: ["COUNT(DISTINCT r.rental_id)", "COUNT(DISTINCT p.payment_id)", "NULLIF(..., 0)"],
          groupBy: ["c.customer_id", "c.first_name", "c.last_name"],
          orderBy: ["rental_count DESC", "c.customer_id ASC"],
          limit: null,
        },
      };
    }

    // Case D2: Lab 4 "Show all customers and their rental IDs, even if they have not rented anything"
    if (!wantCount && hasKw(lower, ["rental id", "rental ids", "rental_id", "รหัสการเช่า"])) {
      const sql = `SELECT\n  c.customer_id,\n  CONCAT(c.first_name, ' ', c.last_name) AS full_name,\n  r.rental_id,\n  r.rental_date\nFROM customer AS c\nLEFT JOIN rental AS r\n  ON c.customer_id = r.customer_id\nORDER BY c.customer_id ASC, r.rental_id ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "ใช้ LEFT JOIN ระหว่าง customer และ rental เพื่อให้แสดงลูกค้าทุกคนรวมถึงลูกค้าที่ยังไม่มีรายการเช่า (rental_id จะเป็น NULL)"
            : "Uses LEFT JOIN between customer and rental so all customers appear even if they have no rentals.",
        tablesUsed: ["customer", "rental"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "LEFT OUTER JOIN",
          matchedEntities: ["ลูกค้าทุกคน → customer (LEFT)", "รหัสการเช่า → rental.rental_id"],
          joinPath: ["customer", "rental"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: ["c.customer_id ASC", "r.rental_id ASC"],
          limit: null,
        },
      };
    }

    // Case D3: Full Multi-Clause Customer Rental Report (USER'S EXACT BENCHMARK + ALL VARIATIONS!)
    const fullNameAlias =
      raw.match(/(?:ชื่อและนามสกุล|ชื่อ-นามสกุล|นามสกุล|full\s*name)\s*(?:เป็น|ชื่อ|as)\s*['"`]?([a-zA-Z_][a-zA-Z0-9_]*)['"`]?/i)?.[1] ||
      "full_name";
    const countAlias = dr?.year ? `rental_count_${dr.year}` : "rental_count";
    const joinType = includeZero ? "LEFT JOIN" : "INNER JOIN";
    const onConditions = ["c.customer_id = r.customer_id"];
    const whereConditions: string[] = [];

    if (dr) {
      if (includeZero) {
        // CRITICAL SQL RULE: Put right-table date filter in ON clause so LEFT JOIN preserves 0-rental customers!
        onConditions.push(buildDatePred("r.rental_date", dr));
      } else {
        whereConditions.push(buildDatePred("r.rental_date", dr));
      }
    }

    const selectSqlite = [
      "c.customer_id",
      `CONCAT(c.first_name, ' ', c.last_name) AS ${fullNameAlias}`,
      `COUNT(r.rental_id) AS ${countAlias}`,
    ];
    const selectMysql = [
      "c.customer_id",
      `CONCAT(c.first_name, ' ', c.last_name) AS ${fullNameAlias}`,
      `COUNT(r.rental_id) AS ${countAlias}`,
    ];
    const aggs = [`COUNT(r.rental_id)`];

    if (wantFirstDate) {
      selectSqlite.push("MIN(r.rental_date) AS first_rental_date");
      selectMysql.push("MIN(r.rental_date) AS first_rental_date");
      aggs.push("MIN(r.rental_date)");
    }
    if (wantLastDate) {
      selectSqlite.push("MAX(r.rental_date) AS last_rental_date");
      selectMysql.push("MAX(r.rental_date) AS last_rental_date");
      aggs.push("MAX(r.rental_date)");
    }

    // Order by & tie-breaker
    const countAsc = hasKw(lower, ["น้อยที่สุดไปมากที่สุด", "น้อยไปมาก", "ascending", "fewest"]);
    const orderBy: string[] = [`${countAlias} ${countAsc ? "ASC" : "DESC"}`];
    if (
      hasKw(lower, ["เท่ากัน", "break ties", "tie", "เรียงตามชื่อ", "then name", "alphabetically"])
    ) {
      orderBy.push(`${fullNameAlias} ASC`);
    } else {
      orderBy.push("c.customer_id ASC");
    }

    // Optional HAVING (e.g. at least 40 films)
    let havingClause = "";
    const havingMin = lower.match(/(?:อย่างน้อย|at least|>=)\s*(\d+)/i);
    const havingGt = lower.match(/(?:มากกว่า|เกิน|more than|>)\s*(\d+)\s*(?:ครั้ง|เรื่อง|films|rentals)/i);
    if (havingMin && !dr?.label.includes(havingMin[1])) {
      havingClause = `\nHAVING COUNT(r.rental_id) >= ${havingMin[1]}`;
    } else if (havingGt) {
      havingClause = `\nHAVING COUNT(r.rental_id) > ${havingGt[1]}`;
    }

    const limitM = raw.match(/(?:top|first|limit)\s+(\d+)|(\d+)\s*(?:อันดับแรก|คนแรก)/i);
    const limitVal = limitM ? parseInt(limitM[1] || limitM[2], 10) : null;
    const limitClause = limitVal ? `\nLIMIT ${limitVal}` : "";
    const whereClause = whereConditions.length ? `\nWHERE ${whereConditions.join("\n  AND ")}` : "";

    const buildSql = (cols: string[]) =>
      `SELECT\n  ${cols.join(",\n  ")}\nFROM customer AS c\n${joinType} rental AS r\n  ON ${onConditions.join("\n  AND ")}${whereClause}\nGROUP BY c.customer_id, c.first_name, c.last_name${havingClause}\nORDER BY ${orderBy.join(", ")}${limitClause};`;

    return {
      sql: buildSql(selectSqlite),
      mysqlSql: buildSql(selectMysql),
      explanation:
        lang === "th"
          ? `สร้างรายงานการเช่าของลูกค้าโดยใช้ ${joinType} ระหว่าง customer และ rental${
              dr && includeZero
                ? ` (ใส่เงื่อนไขช่วงเวลา ${dr.label} ไว้ในเงื่อนไข ON แทน WHERE เพื่อไม่ให้ลูกค้าที่เช่า 0 ครั้งถูกตัดออก)`
                : dr
                ? ` กรองช่วงเวลา ${dr.label}`
                : ""
            } รวมชื่อ-นามสกุลเป็น ${fullNameAlias} นับด้วย COUNT(r.rental_id)${
              wantFirstDate && wantLastDate ? " หาวันเช่าแรก (MIN) และล่าสุด (MAX)" : ""
            } และเรียงตาม ${orderBy.join(", ")}`
          : `Builds a customer rental report using ${joinType}${
              dr && includeZero
                ? ` with the ${dr.label} date filter placed inside the ON clause so zero-rental customers are preserved`
                : ""
            }, aggregating ${aggs.join(", ")} and sorting by ${orderBy.join(", ")}.`,
      tablesUsed: ["customer", "rental"],
      warnings: [],
      parseTrace: {
        language: lang,
        intent: `${joinType} + Multi-Aggregate Report`,
        matchedEntities: [
          `ลูกค้า → customer (${fullNameAlias})`,
          `การเช่า → rental (${joinType})`,
          ...(dr ? [`ช่วงเวลา → ${dr.label} (${includeZero ? "ใน ON" : "ใน WHERE"})`] : []),
        ],
        joinPath: ["customer", "rental"],
        filters: dr ? [`r.rental_date (${dr.label})`] : [],
        aggregations: aggs,
        groupBy: ["c.customer_id", "c.first_name", "c.last_name"],
        orderBy,
        limit: limitVal,
      },
    };
  }

  // ==========================================================================
  // E. LAB 8: CONDITIONAL LOGIC (CASE WHEN, Pivot Conditional Aggregation, COALESCE, CASE+EXISTS)
  // ==========================================================================
  if (dbId === "sakila") {
    // E1. Conditional Aggregation Pivot: one row with 4 payment buckets (under_2 | from_2_to_5 | from_5_to_8 | over_8)
    if (
      hasKw(lower, ["under_2", "from_2_to_5", "from_5_to_8", "over_8"]) ||
      (hasKw(lower, ["one row", "แถวเดียว", "conditional aggregation", "pivot"]) &&
        hasKw(lower, ["payment", "payments", "amount", "ชำระเงิน", "ยอดเงิน"]))
    ) {
      const sql = `SELECT\n  SUM(CASE WHEN amount < 2.00 THEN 1 ELSE 0 END) AS under_2,\n  SUM(CASE WHEN amount >= 2.00 AND amount < 5.00 THEN 1 ELSE 0 END) AS from_2_to_5,\n  SUM(CASE WHEN amount >= 5.00 AND amount < 8.00 THEN 1 ELSE 0 END) AS from_5_to_8,\n  SUM(CASE WHEN amount >= 8.00 THEN 1 ELSE 0 END) AS over_8\nFROM payment;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "ใช้ Conditional Aggregation ด้วย SUM(CASE WHEN ... THEN 1 ELSE 0 END) นับจำนวนการชำระเงินทั้ง 4 ช่วงราคาในผลลัพธ์แถวเดียว"
            : "Uses conditional aggregation with SUM(CASE WHEN ... THEN 1 ELSE 0 END) to count payments across all 4 amount buckets in a single row.",
        tablesUsed: ["payment"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Conditional Aggregation (Pivot Row)",
          matchedEntities: ["payment.amount → 4 buckets", "SUM(CASE WHEN ...)"],
          joinPath: ["payment"],
          filters: [],
          aggregations: ["SUM(CASE ...) x4"],
          groupBy: [],
          orderBy: [],
          limit: null,
        },
      };
    }

    // E2. Conditional Aggregation Pivot: film count by rating in one row
    if (
      hasKw(lower, ["one row", "แถวเดียว", "conditional aggregation", "pivot", "turning rows into columns"]) &&
      hasKw(lower, ["rating", "เรท", "เรต"])
    ) {
      const sql = `SELECT\n  SUM(CASE WHEN rating = 'G' THEN 1 ELSE 0 END) AS G,\n  SUM(CASE WHEN rating = 'PG' THEN 1 ELSE 0 END) AS PG,\n  SUM(CASE WHEN rating = 'PG-13' THEN 1 ELSE 0 END) AS PG_13,\n  SUM(CASE WHEN rating = 'R' THEN 1 ELSE 0 END) AS R,\n  SUM(CASE WHEN rating = 'NC-17' THEN 1 ELSE 0 END) AS NC_17\nFROM film;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "แปลงแถวเรทภาพยนตร์ (G, PG, PG-13, R, NC-17) เป็นคอลัมน์ในแถวเดียวด้วย SUM(CASE WHEN rating = ... THEN 1 ELSE 0 END)"
            : "Pivots film counts per rating into a single row using SUM(CASE WHEN rating = ... THEN 1 ELSE 0 END).",
        tablesUsed: ["film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Conditional Aggregation (Rating Pivot)",
          matchedEntities: ["film.rating → G, PG, PG-13, R, NC-17"],
          joinPath: ["film"],
          filters: [],
          aggregations: ["SUM(CASE ...) x5"],
          groupBy: [],
          orderBy: [],
          limit: null,
        },
      };
    }

    // E3. Searched CASE: Classify payment amount (payment_level)
    if (
      hasKw(lower, ["payment_level", "classify", "แบ่งระดับ", "จำแนก", "จัดระดับ", "searched case", "case"]) &&
      hasKw(lower, ["payment", "amount", "ชำระเงิน", "ยอดเงิน"]) &&
      !hasKw(lower, ["ลูกค้าทุกคน", "รหัสลูกค้า", "พฤติกรรมลูกค้า", "จำนวนครั้งที่เช่า", "รายงานลูกค้า", "customer report", "all customers", "ยอดชำระเงินรวม", "total_spent"])
    ) {
      const alias = extractCustomAlias(raw, "payment_level");
      const sql = `SELECT\n  payment_id,\n  customer_id,\n  amount,\n  CASE\n    WHEN amount < 2.00 THEN 'Low'\n    WHEN amount < 5.00 THEN 'Medium'\n    WHEN amount < 8.00 THEN 'High'\n    ELSE 'Very High'\n  END AS ${alias}\nFROM payment\nORDER BY payment_id ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ Searched CASE จำแนกระดับยอดชำระเงิน (amount) เป็น Low (<2), Medium (2–<5), High (5–<8), และ Very High (>=8) ในคอลัมน์ ${alias}`
            : `Classifies each payment amount into Low, Medium, High, or Very High using a Searched CASE expression (${alias}).`,
        tablesUsed: ["payment"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Searched CASE Classification",
          matchedEntities: ["payment.amount", `CASE → ${alias}`],
          joinPath: ["payment"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: ["payment_id ASC"],
          limit: null,
        },
      };
    }

    // E3.5. Lab 8: CASE with EXISTS (Has actor appeared in G-rated film?) — check BEFORE generic film CASE!
    if (
      hasKw(lower, ["actor", "actors", "นักแสดง"]) &&
      hasKw(lower, ["exists", "เคยเล่น", "appeared in at least one", "yes", "no"]) &&
      raw.match(/\b(PG-13|NC-17|PG|G|R)\b/)
    ) {
      const rating = raw.match(/\b(PG-13|NC-17|PG|G|R)\b/)![1];
      const sql = `SELECT\n  a.actor_id,\n  a.first_name,\n  a.last_name,\n  CASE\n    WHEN EXISTS (\n      SELECT 1\n      FROM film_actor AS fa\n      INNER JOIN film AS f ON f.film_id = fa.film_id\n      WHERE fa.actor_id = a.actor_id\n        AND f.rating = '${rating}'\n    ) THEN 'YES'\n    ELSE 'NO'\n  END AS appeared_in_${rating.toLowerCase().replace("-", "_")}_film\nFROM actor AS a\nORDER BY a.actor_id ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ CASE คู่กับ EXISTS ตรวจสอบว่านักแสดงแต่ละคนเคยแสดงภาพยนตร์เรท '${rating}' อย่างน้อย 1 เรื่องหรือไม่ (YES / NO)`
            : `Uses CASE with EXISTS to flag whether each actor has appeared in at least one '${rating}'-rated film (YES/NO).`,
        tablesUsed: ["actor", "film_actor", "film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "CASE + Correlated EXISTS",
          matchedEntities: ["actor", `EXISTS film.rating = '${rating}'`],
          joinPath: ["actor", "film_actor", "film"],
          filters: [`f.rating = '${rating}'`],
          aggregations: [],
          groupBy: [],
          orderBy: ["a.actor_id ASC"],
          limit: null,
        },
      };
    }

    // E4. Searched CASE: Film length category / audience group / inventory availability
    if (
      hasKw(lower, ["case", "แบ่งระดับ", "จำแนก", "จัดกลุ่มความยาว", "length_category", "audience_group", "availability", "out of stock"]) &&
      hasKw(lower, ["film", "หนัง", "ภาพยนตร์", "length", "rating", "inventory"]) &&
      hasKw(lower, ["ความยาว", "length", "short", "length_category", "audience", "family friendly", "เรท", "rating", "inventory", "availability", "out of stock", "scarce", "สต็อก", "สำเนา"])
    ) {
      if (hasKw(lower, ["inventory", "availability", "out of stock", "scarce", "สต็อก", "สำเนา"])) {
        const sql = `SELECT\n  f.film_id,\n  f.title,\n  COUNT(i.inventory_id) AS inventory_count,\n  CASE\n    WHEN COUNT(i.inventory_id) = 0 THEN 'Out of Stock'\n    WHEN COUNT(i.inventory_id) <= 2 THEN 'Scarce'\n    WHEN COUNT(i.inventory_id) <= 4 THEN 'Available'\n    ELSE 'Common'\n  END AS availability\nFROM film AS f\nLEFT JOIN inventory AS i ON f.film_id = i.film_id\nGROUP BY f.film_id, f.title\nORDER BY f.title ASC;`;
        return {
          sql,
          mysqlSql: sql,
          explanation:
            lang === "th"
              ? "นับจำนวนสำเนาหนังในคลัง (LEFT JOIN inventory) และจัดสถานะ Out of Stock / Scarce / Available / Common ด้วย Searched CASE"
              : "Counts inventory copies per film via LEFT JOIN and classifies availability with Searched CASE.",
          tablesUsed: ["film", "inventory"],
          warnings: [],
          parseTrace: {
            language: lang,
            intent: "LEFT JOIN + Searched CASE",
            matchedEntities: ["film", "inventory", "CASE → availability"],
            joinPath: ["film", "inventory"],
            filters: [],
            aggregations: ["COUNT(i.inventory_id)"],
            groupBy: ["f.film_id", "f.title"],
            orderBy: ["f.title ASC"],
            limit: null,
          },
        };
      }
      if (hasKw(lower, ["audience", "family friendly", "เรท", "rating"])) {
        const sql = `SELECT\n  f.title,\n  f.rating,\n  CASE\n    WHEN f.rating IN ('G', 'PG') THEN 'Family Friendly'\n    WHEN f.rating = 'PG-13' THEN 'Teen'\n    WHEN f.rating IN ('R', 'NC-17') THEN 'Adult'\n    ELSE 'Unclassified'\n  END AS audience_group\nFROM film AS f\nORDER BY f.title ASC;`;
        return {
          sql,
          mysqlSql: sql,
          explanation:
            lang === "th"
              ? "จัดกลุ่มผู้ชมภาพยนตร์ (audience_group) จากค่า rating ด้วย Searched CASE (Family Friendly / Teen / Adult)"
              : "Categorizes films into audience_group (Family Friendly, Teen, Adult) from rating using Searched CASE.",
          tablesUsed: ["film"],
          warnings: [],
          parseTrace: {
            language: lang,
            intent: "Searched CASE (Audience Group)",
            matchedEntities: ["film.rating → audience_group"],
            joinPath: ["film"],
            filters: [],
            aggregations: [],
            groupBy: [],
            orderBy: ["f.title ASC"],
            limit: null,
          },
        };
      }
      const sql = `SELECT\n  title,\n  length,\n  CASE\n    WHEN length < 60 THEN 'Short'\n    WHEN length < 120 THEN 'Medium'\n    ELSE 'Long'\n  END AS length_category\nFROM film\nORDER BY length ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "แบ่งหมวดหมู่ความยาวภาพยนตร์ด้วย Searched CASE (<60 = Short, <120 = Medium, อื่นๆ = Long)"
            : "Categorizes film length into Short (<60), Medium (<120), and Long using Searched CASE.",
        tablesUsed: ["film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Searched CASE (Length Category)",
          matchedEntities: ["film.length → length_category"],
          joinPath: ["film"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: ["length ASC"],
          limit: null,
        },
      };
    }

    // E5. Lab 8: Customer display_name handling NULLs with CASE / COALESCE
    if (hasKw(lower, ["display_name", "unknown customer"]) || (hasKw(lower, ["coalesce", "ifnull"]) && hasKw(lower, ["customer", "ลูกค้า", "address2"]))) {
      if (hasKw(lower, ["address2", "address", "ที่อยู่"])) {
        const sql = `SELECT\n  address_id,\n  address,\n  COALESCE(address2, 'Not provided') AS address2\nFROM address\nORDER BY address_id ASC;`;
        return {
          sql,
          mysqlSql: sql,
          explanation:
            lang === "th"
              ? "ใช้ COALESCE(address2, 'Not provided') แทนที่ค่า NULL ในคอลัมน์ address2"
              : "Uses COALESCE(address2, 'Not provided') to replace NULL values in address2.",
          tablesUsed: ["address"],
          warnings: [],
          parseTrace: {
            language: lang,
            intent: "NULL Handling (COALESCE)",
            matchedEntities: ["address.address2 → COALESCE"],
            joinPath: ["address"],
            filters: [],
            aggregations: [],
            groupBy: [],
            orderBy: ["address_id ASC"],
            limit: null,
          },
        };
      }
      const sql = `SELECT\n  customer_id,\n  first_name,\n  last_name,\n  CASE\n    WHEN first_name IS NOT NULL AND last_name IS NOT NULL THEN CONCAT(last_name, ', ', first_name)\n    WHEN last_name IS NULL AND first_name IS NOT NULL THEN first_name\n    WHEN first_name IS NULL AND last_name IS NOT NULL THEN last_name\n    ELSE 'Unknown Customer'\n  END AS display_name\nFROM customer\nORDER BY customer_id ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "สร้างคอลัมน์ display_name ด้วย CASE จัดการกรณีค่า NULL ทั้ง 4 เงื่อนไข (LAST_NAME, FIRST_NAME / เฉพาะชื่อ / เฉพาะนามสกุล / Unknown Customer)"
            : "Creates display_name using CASE to handle all 4 NULL combinations of first_name and last_name.",
        tablesUsed: ["customer"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Searched CASE (NULL Handling)",
          matchedEntities: ["customer → display_name"],
          joinPath: ["customer"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: ["customer_id ASC"],
          limit: null,
        },
      };
    }

    // E6. Lab 8: CASE with EXISTS (Has actor appeared in G-rated film?)
    if (
      hasKw(lower, ["actor", "actors", "นักแสดง"]) &&
      hasKw(lower, ["exists", "เคยเล่น", "appeared in at least one", "yes", "no"]) &&
      raw.match(/\b(PG-13|NC-17|PG|G|R)\b/)
    ) {
      const rating = raw.match(/\b(PG-13|NC-17|PG|G|R)\b/)![1];
      const sql = `SELECT\n  a.actor_id,\n  a.first_name,\n  a.last_name,\n  CASE\n    WHEN EXISTS (\n      SELECT 1\n      FROM film_actor AS fa\n      INNER JOIN film AS f ON f.film_id = fa.film_id\n      WHERE fa.actor_id = a.actor_id\n        AND f.rating = '${rating}'\n    ) THEN 'YES'\n    ELSE 'NO'\n  END AS appeared_in_${rating.toLowerCase().replace("-", "_")}_film\nFROM actor AS a\nORDER BY a.actor_id ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ CASE คู่กับ EXISTS ตรวจสอบว่านักแสดงแต่ละคนเคยแสดงภาพยนตร์เรท '${rating}' อย่างน้อย 1 เรื่องหรือไม่ (YES / NO)`
            : `Uses CASE with EXISTS to flag whether each actor has appeared in at least one '${rating}'-rated film (YES/NO).`,
        tablesUsed: ["actor", "film_actor", "film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "CASE + Correlated EXISTS",
          matchedEntities: ["actor", `EXISTS film.rating = '${rating}'`],
          joinPath: ["actor", "film_actor", "film"],
          filters: [`f.rating = '${rating}'`],
          aggregations: [],
          groupBy: [],
          orderBy: ["a.actor_id ASC"],
          limit: null,
        },
      };
    }

    // E7. Lab 8: Customer active status CASE + sort active first
    if (hasKw(lower, ["active", "inactive", "สถานะลูกค้า"]) && hasKw(lower, ["case", "status", "active customers first", "เรียงลูกค้าที่ใช้งานก่อน"])) {
      const sql = `SELECT\n  customer_id,\n  first_name,\n  last_name,\n  active,\n  CASE WHEN active = 1 THEN 'ACTIVE' ELSE 'INACTIVE' END AS status\nFROM customer\nORDER BY\n  CASE WHEN active = 1 THEN 1 ELSE 2 END,\n  last_name ASC,\n  first_name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "แปลงค่า active เป็น 'ACTIVE'/'INACTIVE' และจัดลำดับความสำคัญด้วย CASE ใน ORDER BY ให้ลูกค้า ACTIVE ขึ้นก่อน"
            : "Translates active flag to ACTIVE/INACTIVE and prioritizes active customers first using CASE in ORDER BY.",
        tablesUsed: ["customer"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "CASE in SELECT & ORDER BY",
          matchedEntities: ["customer.active → status"],
          joinPath: ["customer"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: ["CASE active", "last_name ASC", "first_name ASC"],
          limit: null,
        },
      };
    }
  }

  // ==========================================================================
  // F. LAB 10: MULTI-CTE CUSTOMER PAYMENTS ABOVE AVERAGE (2005)
  // ==========================================================================
  if (
    dbId === "sakila" &&
    hasKw(lower, ["ลูกค้า", "customer", "customers"]) &&
    hasKw(lower, ["จ่ายเงิน", "ชำระเงิน", "payment", "payments", "total payment"]) &&
    hasKw(lower, ["สูงกว่าค่าเฉลี่ย", "เกินค่าเฉลี่ย", "exceed the average", "above average", "above the average"])
  ) {
    const dr = extractDateRange(raw);
    const whereDate = dr ? `\n  WHERE ${buildDatePred("payment_date", dr)}` : "";
    const sql = `WITH customer_totals AS (\n  SELECT\n    customer_id,\n    ROUND(SUM(amount), 2) AS total_paid\n  FROM payment${whereDate}\n  GROUP BY customer_id\n),\naverage_payment AS (\n  SELECT ROUND(AVG(total_paid), 2) AS avg_paid\n  FROM customer_totals\n)\nSELECT\n  c.customer_id,\n  CONCAT(c.first_name, ' ', c.last_name) AS customer_name,\n  ct.total_paid,\n  ap.avg_paid\nFROM customer_totals AS ct\nINNER JOIN customer AS c ON c.customer_id = ct.customer_id\nCROSS JOIN average_payment AS ap\nWHERE ct.total_paid > ap.avg_paid\nORDER BY ct.total_paid DESC, c.customer_id ASC;`;
    return {
      sql,
      mysqlSql: sql,
      explanation:
        lang === "th"
          ? `ใช้ Multiple CTEs (customer_totals และ average_payment) หายอดจ่ายเงินรวมของลูกค้าแต่ละคน${dr ? ` ในช่วง ${dr.label}` : ""} แล้วคัดเฉพาะลูกค้าที่จ่ายสูงกว่าค่าเฉลี่ย`
          : `Uses two CTEs (customer_totals and average_payment) to find customers whose total payment${dr ? ` in ${dr.label}` : ""} exceeds the average.`,
      tablesUsed: ["payment", "customer"],
      warnings: [],
      parseTrace: {
        language: lang,
        intent: "Multiple CTEs (> AVG)",
        matchedEntities: ["customer_totals (CTE)", "average_payment (CTE)", "customer"],
        joinPath: ["payment", "customer"],
        filters: [...(dr ? [dr.label] : []), "ct.total_paid > ap.avg_paid"],
        aggregations: ["SUM(amount)", "AVG(total_paid)"],
        groupBy: ["customer_id"],
        orderBy: ["ct.total_paid DESC", "c.customer_id ASC"],
        limit: null,
      },
    };
  }

  // ==========================================================================
  // G. LAB 4: SET OPERATIONS (UNION / INTERSECT / EXCEPT) ON UNIVERSITY SECTIONS
  // ==========================================================================
  if (
    dbId === "university" &&
    hasKw(lower, ["course", "courses", "วิชา", "รายวิชา"]) &&
    raw.match(/\b(fall|spring|summer|winter)\s+(20\d{2}|19\d{2})\b/gi)?.length === 2
  ) {
    const matches = [...raw.matchAll(/\b(fall|spring|summer|winter)\s+(20\d{2}|19\d{2})\b/gi)];
    const s1 = matches[0][1][0].toUpperCase() + matches[0][1].slice(1).toLowerCase();
    const y1 = matches[0][2];
    const s2 = matches[1][1][0].toUpperCase() + matches[1][1].slice(1).toLowerCase();
    const y2 = matches[1][2];

    let op: "UNION" | "INTERSECT" | "EXCEPT" = "UNION";
    if (hasKw(lower, ["but not", "แต่ไม่", "ยกเว้น", "except"])) op = "EXCEPT";
    else if (hasKw(lower, ["both", "ทั้ง", "intersect", "และใน", "and in"])) op = "INTERSECT";

    const sql = `SELECT course_id\nFROM section\nWHERE semester = '${s1}' AND year = ${y1}\n${op}\nSELECT course_id\nFROM section\nWHERE semester = '${s2}' AND year = ${y2};`;
    return {
      sql,
      mysqlSql: sql,
      explanation:
        lang === "th"
          ? `ใช้ Set Operation (${op}) เปรียบเทียบรายวิชาที่เปิดสอนในเทอม ${s1} ${y1} กับ ${s2} ${y2}`
          : `Uses the ${op} set operation to compare courses offered in ${s1} ${y1} and ${s2} ${y2}.`,
      tablesUsed: ["section"],
      warnings: [],
      parseTrace: {
        language: lang,
        intent: `Set Operation (${op})`,
        matchedEntities: [`${s1} ${y1}`, op, `${s2} ${y2}`],
        joinPath: ["section"],
        filters: [`(${s1} ${y1}) ${op} (${s2} ${y2})`],
        aggregations: [],
        groupBy: [],
        orderBy: [],
        limit: null,
      },
    };
  }

  // ==========================================================================
  // H. LAB 3, 4, 5, 7 SPECIFIC HIGH-VALUE PATTERNS (Sakila & University)
  // ==========================================================================
  if (dbId === "sakila") {
    // H1. Lab 3: Multiple ratings with OR / IN (e.g., "Films rated 'PG' or 'G' with length at least 90 ... break ties by title ... top 10")
    const allRatings = [...new Set([...raw.matchAll(/\b(PG-13|NC-17|PG|G|R)\b/g)].map((m) => m[1]))];
    if (allRatings.length >= 2 && hasKw(lower, ["film", "films", "movie", "หนัง", "ภาพยนตร์"])) {
      const filters = [`rating IN (${allRatings.map((r) => `'${r}'`).join(", ")})`];
      const lenMin = lower.match(/(?:at least|อย่างน้อย|>=)\s*(\d+)/i);
      if (lenMin) filters.push(`length >= ${lenMin[1]}`);
      const limitM = raw.match(/(?:top|first|limit)\s+(\d+)|(\d+)\s*(?:อันดับแรก|เรื่องแรก)/i);
      const limitVal = limitM ? parseInt(limitM[1] || limitM[2], 10) : null;
      const orderBy: string[] = [];
      if (hasKw(lower, ["longest", "ยาวที่สุด", "desc"])) orderBy.push("length DESC");
      if (hasKw(lower, ["break ties by title", "เท่ากัน", "เรียงตามชื่อ", "title"])) orderBy.push("title ASC");
      if (orderBy.length === 0) orderBy.push("title ASC");

      const sql = `SELECT title, rating, length\nFROM film\nWHERE ${filters.join("\n  AND ")}\nORDER BY ${orderBy.join(", ")}${limitVal ? `\nLIMIT ${limitVal}` : ""};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหาภาพยนตร์ที่มีเรทอยู่ใน (${allRatings.join(", ")}) ด้วยตัวดำเนินการ IN พร้อมเงื่อนไขและจัดเรียงตาม ${orderBy.join(", ")}`
            : `Selects films with rating IN (${allRatings.join(", ")}) matching the conditions, ordered by ${orderBy.join(", ")}.`,
        tablesUsed: ["film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "SELECT + IN Operator + Multi-Sort",
          matchedEntities: ["film", `rating IN (${allRatings.join(", ")})`],
          joinPath: ["film"],
          filters,
          aggregations: [],
          groupBy: [],
          orderBy,
          limit: limitVal,
        },
      };
    }

    // H2. Lab 3: Film length OR condition (less than 60 or more than 100)
    const orNum = lower.match(/(?:less than|น้อยกว่า|<)\s*(\d+)\s*(?:or|หรือ)\s*(?:more than|greater than|มากกว่า|>)\s*(\d+)/i);
    if (orNum && hasKw(lower, ["film", "หนัง", "length", "ความยาว"])) {
      const sql = `SELECT title, length\nFROM film\nWHERE length < ${orNum[1]} OR length > ${orNum[2]}\nORDER BY length ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหาภาพยนตร์ที่มีความยาวน้อยกว่า ${orNum[1]} นาที หรือ มากกว่า ${orNum[2]} นาที ด้วยเงื่อนไข OR`
            : `Finds films with length < ${orNum[1]} OR length > ${orNum[2]}.`,
        tablesUsed: ["film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "SELECT + OR Predicate",
          matchedEntities: ["film.length"],
          joinPath: ["film"],
          filters: [`length < ${orNum[1]} OR length > ${orNum[2]}`],
          aggregations: [],
          groupBy: [],
          orderBy: ["length ASC"],
          limit: null,
        },
      };
    }

    // H3. Lab 3: Actors whose last_name is exactly N characters long
    const exactChars = lower.match(/(?:exactly|ยาว)\s*(\d+)\s*(?:characters|ตัวอักษร)/i);
    if (exactChars && hasKw(lower, ["actor", "actors", "นักแสดง", "last_name", "นามสกุล"])) {
      const n = parseInt(exactChars[1], 10);
      const sql = `SELECT actor_id, first_name, last_name\nFROM actor\nWHERE CHAR_LENGTH(last_name) = ${n}\nORDER BY last_name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหานักแสดงที่นามสกุลมีความยาวเท่ากับ ${n} ตัวอักษรพอดีด้วย CHAR_LENGTH(last_name) = ${n} (หรือใช้ LIKE '${"_".repeat(n)}' ก็ได้)`
            : `Finds actors whose last_name has exactly ${n} characters using CHAR_LENGTH(last_name) = ${n}.`,
        tablesUsed: ["actor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "String Length Filter",
          matchedEntities: ["actor.last_name", `length = ${n}`],
          joinPath: ["actor"],
          filters: [`LENGTH(last_name) = ${n}`],
          aggregations: [],
          groupBy: [],
          orderBy: ["last_name ASC"],
          limit: null,
        },
      };
    }

    // H4. Lab 3: Distinct combinations / unique column in film
    if (hasKw(lower, ["unique", "distinct", "ไม่ซ้ำ"]) && hasKw(lower, ["rental_duration", "rating"])) {
      const hasDur = hasKw(lower, ["rental_duration", "ระยะเวลาเช่า"]);
      const hasRat = hasKw(lower, ["rating", "เรท"]);
      const cols = hasRat && hasDur ? ["rating", "rental_duration"] : hasDur ? ["rental_duration"] : ["rating"];
      const sql = `SELECT DISTINCT ${cols.join(", ")}\nFROM film\nORDER BY ${cols.join(" ASC, ")} ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `แสดงค่าที่ไม่ซ้ำกันของคอลัมน์ ${cols.join(", ")} จากตาราง film ด้วย SELECT DISTINCT`
            : `Lists distinct values of ${cols.join(", ")} from film.`,
        tablesUsed: ["film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "SELECT DISTINCT",
          matchedEntities: ["film", ...cols],
          joinPath: ["film"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: cols.map((c) => `${c} ASC`),
          limit: null,
        },
      };
    }

    // H5. Lab 3: Actors with last_name IN ('WILLIAMS', 'DAVIS')
    const quotedPair = [...raw.matchAll(/['‘’"]([A-Za-z]+)['‘’"]\s*(?:or|หรือ)\s*['‘’"]([A-Za-z]+)['‘’"]/gi)];
    if (quotedPair.length > 0 && hasKw(lower, ["actor", "actors", "นักแสดง", "last_name", "last name", "นามสกุล"])) {
      const v1 = quotedPair[0][1].toUpperCase();
      const v2 = quotedPair[0][2].toUpperCase();
      const sql = `SELECT actor_id, first_name, last_name\nFROM actor\nWHERE UPPER(last_name) IN ('${v1}', '${v2}')\nORDER BY last_name ASC, first_name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหานักแสดงที่นามสกุลเป็น '${v1}' หรือ '${v2}' โดยใช้ตัวดำเนินการ IN`
            : `Finds actors whose last name is '${v1}' or '${v2}' using the IN operator.`,
        tablesUsed: ["actor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "SELECT + IN List",
          matchedEntities: ["actor.last_name", `IN ('${v1}', '${v2}')`],
          joinPath: ["actor"],
          filters: [`UPPER(last_name) IN ('${v1}', '${v2}')`],
          aggregations: [],
          groupBy: [],
          orderBy: ["last_name ASC", "first_name ASC"],
          limit: null,
        },
      };
    }

    // H6. Lab 3: City starts with X or contains Y
    const startOrContain = raw.match(/(?:start(?:s)? with|ขึ้นต้นด้วย)\s*['‘’"]?([A-Za-z])['‘’"]?\s*(?:or|หรือ)\s*(?:contain(?:s)?|มีตัวอักษร|มีคำว่า)\s*['‘’"]?([A-Za-z])['‘’"]?/i);
    if (startOrContain && hasKw(lower, ["city", "เมือง"])) {
      const c1 = startOrContain[1].toUpperCase();
      const c2 = startOrContain[2].toUpperCase();
      const sql = `SELECT city_id, city\nFROM city\nWHERE UPPER(city) LIKE '${c1}%'\n   OR UPPER(city) LIKE '%${c2}%'\nORDER BY city ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหาชื่อเมืองที่ขึ้นต้นด้วย '${c1}' หรือมีตัวอักษร '${c2}' อยู่ในชื่อด้วยตัวดำเนินการ LIKE และ OR`
            : `Finds cities starting with '${c1}' or containing '${c2}' using LIKE and OR.`,
        tablesUsed: ["city"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "LIKE + OR Pattern",
          matchedEntities: ["city", `LIKE '${c1}%' OR LIKE '%${c2}%'`],
          joinPath: ["city"],
          filters: [`UPPER(city) LIKE '${c1}%' OR UPPER(city) LIKE '%${c2}%'`],
          aggregations: [],
          groupBy: [],
          orderBy: ["city ASC"],
          limit: null,
        },
      };
    }

    // H7. Lab 3: address2 IS NULL / IS NOT NULL
    if (hasKw(lower, ["address2", "ที่อยู่บรรทัดที่ 2", "second address"])) {
      const isNotNull = hasKw(lower, ["is not null", "not null", "ไม่เป็น null", "มีค่า"]);
      const pred = isNotNull ? "address2 IS NOT NULL" : "address2 IS NULL";
      const sql = `SELECT address_id, address, address2, district, phone\nFROM address\nWHERE ${pred};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `กรองข้อมูลตาราง address ด้วยเงื่อนไข ${pred}`
            : `Filters the address table where ${pred}.`,
        tablesUsed: ["address"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "NULL Predicate",
          matchedEntities: ["address.address2", pred],
          joinPath: ["address"],
          filters: [pred],
          aggregations: [],
          groupBy: [],
          orderBy: [],
          limit: null,
        },
      };
    }

    // H8. Lab 4: Films rented by a specific customer (e.g. "Mary Smith")
    const namedCustomer = raw.match(/(?:named|ชื่อ)\s+['"]?([A-Za-z]+)\s+([A-Za-z]+)['"]?/i);
    if (namedCustomer && hasKw(lower, ["customer", "ลูกค้า"]) && hasKw(lower, ["film", "films", "movie", "หนัง", "ภาพยนตร์"])) {
      const fn = namedCustomer[1].toUpperCase();
      const ln = namedCustomer[2].toUpperCase();
      const sql = `SELECT DISTINCT\n  f.film_id,\n  f.title,\n  r.rental_date\nFROM customer AS c\nINNER JOIN rental AS r ON c.customer_id = r.customer_id\nINNER JOIN inventory AS i ON r.inventory_id = i.inventory_id\nINNER JOIN film AS f ON i.film_id = f.film_id\nWHERE UPPER(c.first_name) = '${fn}'\n  AND UPPER(c.last_name) = '${ln}'\nORDER BY r.rental_date DESC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหารายชื่อภาพยนตร์ที่ลูกค้าชื่อ ${fn} ${ln} เคยเช่า โดยเชื่อม customer → rental → inventory → film`
            : `Lists all films rented by customer ${fn} ${ln} across customer, rental, inventory, and film.`,
        tablesUsed: ["customer", "rental", "inventory", "film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multi-Table JOIN + Person Filter",
          matchedEntities: [`customer = '${fn} ${ln}'`, "rental", "inventory", "film"],
          joinPath: ["customer", "rental", "inventory", "film"],
          filters: [`UPPER(c.first_name) = '${fn}'`, `UPPER(c.last_name) = '${ln}'`],
          aggregations: [],
          groupBy: [],
          orderBy: ["r.rental_date DESC"],
          limit: null,
        },
      };
    }

    // H9. Lab 5: First movie rented from database
    if (hasKw(lower, ["first movie rented", "first film rented", "หนังเรื่องแรกที่ถูกเช่า", "ภาพยนตร์เรื่องแรกที่เช่า"])) {
      const sql = `SELECT\n  r.rental_id,\n  r.rental_date,\n  f.film_id,\n  f.title\nFROM rental AS r\nINNER JOIN inventory AS i ON r.inventory_id = i.inventory_id\nINNER JOIN film AS f ON i.film_id = f.film_id\nORDER BY r.rental_date ASC\nLIMIT 1;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "หาภาพยนตร์เรื่องแรกที่ถูกเช่าในระบบ โดยเชื่อม rental → inventory → film และเรียงตาม rental_date จากน้อยไปมากแล้ว LIMIT 1"
            : "Finds the earliest rented film by ordering rental_date ascending and taking the first row.",
        tablesUsed: ["rental", "inventory", "film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Earliest Record (ORDER BY ASC LIMIT 1)",
          matchedEntities: ["rental.rental_date ASC", "film.title"],
          joinPath: ["rental", "inventory", "film"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: ["r.rental_date ASC"],
          limit: 1,
        },
      };
    }

    // H10. Lab 5: Average rental duration in days for all rentals (DATEDIFF)
    if (hasKw(lower, ["average rental duration", "ระยะเวลาเช่าเฉลี่ย", "จำนวนวันเช่าเฉลี่ย"]) && hasKw(lower, ["days", "วัน", "rentals", "การเช่า"])) {
      const sql = `SELECT\n  ROUND(AVG(DATEDIFF(return_date, rental_date)), 2) AS avg_rental_days\nFROM rental\nWHERE return_date IS NOT NULL;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "คำนวณจำนวนวันเช่าเฉลี่ยของการเช่าที่คืนแล้วทั้งหมดด้วย DATEDIFF(return_date, rental_date)"
            : "Calculates the average rental duration in days across all returned rentals using DATEDIFF(return_date, rental_date).",
        tablesUsed: ["rental"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Date Arithmetic Aggregation",
          matchedEntities: ["rental.return_date - rental.rental_date"],
          joinPath: ["rental"],
          filters: ["return_date IS NOT NULL"],
          aggregations: ["AVG(return_date - rental_date)"],
          groupBy: [],
          orderBy: [],
          limit: null,
        },
      };
    }

    // H11. Lab 5: Grouped by month (e.g. "average amount paid by customers grouped by month (2005 only)")
    if (hasKw(lower, ["grouped by month", "by month", "per month", "แยกตามเดือน", "แต่ละเดือน", "รายเดือน"])) {
      const dr = extractDateRange(raw);
      const isPayment = hasKw(lower, ["payment", "paid", "amount", "ยอดเงิน", "ชำระเงิน", "รายได้"]);
      const table = isPayment ? "payment" : "rental";
      const dateCol = isPayment ? "payment_date" : "rental_date";
      const whereClause = dr ? `\nWHERE ${buildDatePred(dateCol, dr)}` : "";
      const metric = isPayment
        ? hasKw(lower, ["average", "avg", "เฉลี่ย"])
          ? "ROUND(AVG(amount), 2) AS avg_amount, ROUND(SUM(amount), 2) AS total_amount"
          : "ROUND(SUM(amount), 2) AS total_amount, COUNT(*) AS payment_count"
        : "COUNT(*) AS rental_count";

      const sql = `SELECT\n  DATE_FORMAT(${dateCol}, '%Y-%m') AS month,\n  ${metric}\nFROM ${table}${whereClause}\nGROUP BY DATE_FORMAT(${dateCol}, '%Y-%m')\nORDER BY month ASC;`;

      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `จัดกลุ่มข้อมูลจากตาราง ${table} รายเดือน${dr ? ` (${dr.label})` : ""} ด้วย DATE_FORMAT(${dateCol}, '%Y-%m')`
            : `Aggregates ${table} data by month${dr ? ` (${dr.label})` : ""} using DATE_FORMAT(${dateCol}, '%Y-%m').`,
        tablesUsed: [table],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Time-Series Monthly Grouping",
          matchedEntities: [table, "GROUP BY month", ...(dr ? [dr.label] : [])],
          joinPath: [table],
          filters: dr ? [dr.label] : [],
          aggregations: [metric],
          groupBy: ["month"],
          orderBy: ["month ASC"],
          limit: null,
        },
      };
    }

    // H12. Lab 5: Top N most rented films
    if (hasKw(lower, ["most rented film", "most rented films", "หนังที่ถูกเช่ามากที่สุด", "ภาพยนตร์ที่ถูกเช่ามากที่สุด"])) {
      const limitM = raw.match(/(?:top|first|limit)\s+(\d+)|(\d+)\s*(?:อันดับแรก|เรื่องแรก)/i);
      const limitVal = limitM ? parseInt(limitM[1] || limitM[2], 10) : 5;
      const sql = `SELECT\n  f.film_id,\n  f.title,\n  COUNT(r.rental_id) AS rental_count\nFROM film AS f\nINNER JOIN inventory AS i ON f.film_id = i.film_id\nINNER JOIN rental AS r ON i.inventory_id = r.inventory_id\nGROUP BY f.film_id, f.title\nORDER BY rental_count DESC, f.title ASC\nLIMIT ${limitVal};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `หาภาพยนตร์ที่ถูกเช่ามากที่สุด ${limitVal} อันดับแรก โดยเชื่อม film → inventory → rental และนับจำนวนการเช่า`
            : `Finds the top ${limitVal} most rented films by joining film, inventory, and rental.`,
        tablesUsed: ["film", "inventory", "rental"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: `Grouped Aggregation + TOP ${limitVal}`,
          matchedEntities: ["film", "inventory", "rental", "COUNT(rental_id)"],
          joinPath: ["film", "inventory", "rental"],
          filters: [],
          aggregations: ["COUNT(r.rental_id)"],
          groupBy: ["f.film_id", "f.title"],
          orderBy: ["rental_count DESC", "f.title ASC"],
          limit: limitVal,
        },
      };
    }
  }

  // ==========================================================================
  // I. UNIVERSITY LAB 4, 5, 7 SPECIFIC HIGH-VALUE PATTERNS
  // ==========================================================================
  if (dbId === "university") {
    // I1. Lab 7: All instructors earning the highest salary (with ties via scalar subquery)
    if (
      hasKw(lower, ["instructor", "instructors", "อาจารย์"]) &&
      hasKw(lower, ["highest salary", "maximum salary", "เงินเดือนสูงที่สุด", "เงินเดือนสูงสุด"]) &&
      !hasKw(lower, ["แต่ละภาควิชา", "each department", "per department"])
    ) {
      const sql = `SELECT ID, name, dept_name, salary\nFROM instructor\nWHERE salary = (SELECT MAX(salary) FROM instructor)\nORDER BY name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "หาอาจารย์ทุกคนที่ได้รับเงินเดือนสูงสุดด้วย Scalar Subquery (= SELECT MAX(salary)) เพื่อรองรับกรณีมีผู้ได้เงินเดือนสูงสุดเท่ากันหลายคน"
            : "Finds all instructors earning the maximum salary using a scalar subquery (= SELECT MAX(salary)) so ties are preserved.",
        tablesUsed: ["instructor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Scalar Subquery (= MAX)",
          matchedEntities: ["instructor", "salary = MAX(salary)"],
          joinPath: ["instructor"],
          filters: ["salary = (SELECT MAX(salary) FROM instructor)"],
          aggregations: ["MAX(salary)"],
          groupBy: [],
          orderBy: ["name ASC"],
          limit: null,
        },
      };
    }

    // I2. Lab 7: Students taught by a specific instructor (e.g. Einstein)
    const taughtBy = raw.match(/(?:taught by|สอนโดย|เรียนกับอาจารย์)\s+(?:an instructor named\s+|instructor\s+)?['"]?([A-Za-z]+)['"]?/i);
    if (taughtBy && hasKw(lower, ["student", "students", "นักศึกษา", "นิสิต"])) {
      const instrName = taughtBy[1];
      const sql = `SELECT DISTINCT\n  s.ID AS student_id,\n  s.name AS student_name,\n  s.dept_name\nFROM student AS s\nINNER JOIN takes AS t ON s.ID = t.ID\nINNER JOIN teaches AS te\n  ON t.course_id = te.course_id\n  AND t.sec_id = te.sec_id\n  AND t.semester = te.semester\n  AND t.year = te.year\nINNER JOIN instructor AS i ON te.ID = i.ID\nWHERE LOWER(i.name) = LOWER('${instrName}')\nORDER BY s.ID ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหานักศึกษาทุกคน (ไม่ซ้ำ) ที่เคยเรียนในเซคชั่นที่อาจารย์ ${instrName} เป็นผู้สอน โดยเชื่อม student → takes → teaches → instructor`
            : `Finds all distinct students who took a section taught by instructor ${instrName}.`,
        tablesUsed: ["student", "takes", "teaches", "instructor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Composite-Key Multi-JOIN (DISTINCT)",
          matchedEntities: ["student", "takes ⋈ teaches", `instructor.name = '${instrName}'`],
          joinPath: ["student", "takes", "teaches", "instructor"],
          filters: [`LOWER(i.name) = LOWER('${instrName}')`],
          aggregations: [],
          groupBy: [],
          orderBy: ["s.ID ASC"],
          limit: null,
        },
      };
    }

    // I3. Lab 4: All departments with instructor count (including departments with 0 instructors — LEFT JOIN)
    if (
      hasKw(lower, ["department", "departments", "ภาควิชา"]) &&
      hasKw(lower, ["instructor", "instructors", "อาจารย์"]) &&
      hasKw(lower, ["no instructors", "0", "ไม่มีอาจารย์", "all departments", "ทุกภาควิชา"]) &&
      hasKw(lower, ["จำนวน", "นับ", "count", "number of", "no instructors", "0", "ไม่มีอาจารย์"]) &&
      !hasKw(lower, ["เงินเดือน", "salary", "ค่าเฉลี่ย", "average", "นักศึกษา", "student", "students", "เซคชั่น", "section", "sections", "งบประมาณ", "budget", "รายวิชา", "course", "courses", "ภาระงาน", "workload", "ที่ปรึกษา", "advisor", "จำแนก", "แบ่งระดับ", "ภาพรวม", "overview"])
    ) {
      const sql = `SELECT\n  d.dept_name,\n  COUNT(i.ID) AS instructor_count\nFROM department AS d\nLEFT JOIN instructor AS i ON d.dept_name = i.dept_name\nGROUP BY d.dept_name\nORDER BY instructor_count DESC, d.dept_name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "ใช้ LEFT JOIN ระหว่าง department และ instructor พร้อมนับด้วย COUNT(i.ID) เพื่อให้ภาควิชาที่ไม่มีอาจารย์แสดงค่าเป็น 0 ด้วย"
            : "Uses LEFT JOIN between department and instructor with COUNT(i.ID) so departments with zero instructors show 0.",
        tablesUsed: ["department", "instructor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "LEFT JOIN + COUNT(col)",
          matchedEntities: ["department (ALL)", "LEFT JOIN instructor", "COUNT(i.ID)"],
          joinPath: ["department", "instructor"],
          filters: [],
          aggregations: ["COUNT(i.ID)"],
          groupBy: ["d.dept_name"],
          orderBy: ["instructor_count DESC", "d.dept_name ASC"],
          limit: null,
        },
      };
    }

    // I4. Lab 4: All instructors with number of sections taught (LEFT JOIN teaches)
    if (
      hasKw(lower, ["instructor", "instructors", "อาจารย์"]) &&
      hasKw(lower, ["section", "sections", "เซคชั่น", "กลุ่มเรียน"]) &&
      hasKw(lower, ["number of", "count", "จำนวน", "นับ"]) &&
      !hasKw(lower, ["ภาระงาน", "workload", "ที่ปรึกษา", "advisee", "advisor", "จำนวนนักศึกษา", "students taught", "จำแนก", "แบ่งระดับ", "แตกต่างกัน", "distinct"])
    ) {
      const sql = `SELECT\n  i.ID,\n  i.name,\n  COUNT(t.course_id) AS sections_taught\nFROM instructor AS i\nLEFT JOIN teaches AS t ON i.ID = t.ID\nGROUP BY i.ID, i.name\nORDER BY sections_taught DESC, i.name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "แสดงอาจารย์ทุกคนพร้อมจำนวนเซคชั่นที่เคยสอน โดยใช้ LEFT JOIN teaches และ COUNT(t.course_id) เพื่อรวมอาจารย์ที่สอน 0 เซคชั่นด้วย"
            : "Lists all instructors with the number of sections they have taught using LEFT JOIN so instructors with 0 sections are included.",
        tablesUsed: ["instructor", "teaches"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "LEFT JOIN + COUNT",
          matchedEntities: ["instructor (ALL)", "LEFT JOIN teaches"],
          joinPath: ["instructor", "teaches"],
          filters: [],
          aggregations: ["COUNT(t.course_id)"],
          groupBy: ["i.ID", "i.name"],
          orderBy: ["sections_taught DESC", "i.name ASC"],
          limit: null,
        },
      };
    }

    // I5. Lab 5: Instructors who taught more than N different courses in the same semester and year
    const taughtMore = lower.match(/(?:more than|มากกว่า|เกิน)\s*(\d+)\s*(?:different|distinct|วิชาที่ต่างกัน)?\s*(?:courses|วิชา)/i);
    if (taughtMore && hasKw(lower, ["instructor", "instructors", "อาจารย์"]) && hasKw(lower, ["same semester", "เทอมเดียวกัน", "semester and year"])) {
      const n = taughtMore[1];
      const sql = `SELECT\n  i.ID,\n  i.name,\n  t.semester,\n  t.year,\n  COUNT(DISTINCT t.course_id) AS distinct_courses\nFROM instructor AS i\nINNER JOIN teaches AS t ON i.ID = t.ID\nGROUP BY i.ID, i.name, t.semester, t.year\nHAVING COUNT(DISTINCT t.course_id) > ${n}\nORDER BY distinct_courses DESC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `หาอาจารย์ที่สอนรายวิชาแตกต่างกันมากกว่า ${n} วิชาในเทอมและปีเดียวกัน ด้วย GROUP BY (ID, semester, year) + HAVING COUNT(DISTINCT course_id) > ${n}`
            : `Finds instructors who taught more than ${n} distinct courses in the same semester and year using GROUP BY + HAVING.`,
        tablesUsed: ["instructor", "teaches"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "GROUP BY + HAVING COUNT(DISTINCT)",
          matchedEntities: ["instructor", "teaches", `HAVING > ${n}`],
          joinPath: ["instructor", "teaches"],
          filters: [`HAVING COUNT(DISTINCT t.course_id) > ${n}`],
          aggregations: ["COUNT(DISTINCT t.course_id)"],
          groupBy: ["i.ID", "i.name", "t.semester", "t.year"],
          orderBy: ["distinct_courses DESC"],
          limit: null,
        },
      };
    }

    // I6. Lab 5: Departments whose average salary > N (HAVING AVG(salary) > N)
    const avgSalHaving = lower.match(/(?:average salary|เงินเดือนเฉลี่ย).*?(?:greater than|more than|มากกว่า|สูงกว่า|>)\s*(\d+)/i);
    if (avgSalHaving && hasKw(lower, ["department", "departments", "ภาควิชา"])) {
      const val = avgSalHaving[1];
      const sql = `SELECT\n  dept_name,\n  ROUND(AVG(salary), 2) AS avg_salary\nFROM instructor\nGROUP BY dept_name\nHAVING AVG(salary) > ${val}\nORDER BY avg_salary DESC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `หาภาควิชาที่มีเงินเดือนเฉลี่ยของอาจารย์มากกว่า ${val} ด้วย GROUP BY dept_name และ HAVING AVG(salary) > ${val}`
            : `Finds departments whose average instructor salary exceeds ${val} using GROUP BY and HAVING.`,
        tablesUsed: ["instructor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "GROUP BY + HAVING AVG",
          matchedEntities: ["instructor.dept_name", `HAVING AVG(salary) > ${val}`],
          joinPath: ["instructor"],
          filters: [`HAVING AVG(salary) > ${val}`],
          aggregations: ["AVG(salary)"],
          groupBy: ["dept_name"],
          orderBy: ["avg_salary DESC"],
          limit: null,
        },
      };
    }

    // I7. Lab 7: Salary > ALL / > SOME Biology instructors
    if (hasKw(lower, ["instructor", "instructors", "อาจารย์"]) && hasKw(lower, ["biology", "ชีววิทยา"]) && hasKw(lower, ["at least one", "some", "อย่างน้อย 1 คน", "all", "ทุกคนในภาควิชา", "ทุกคน"])) {
      const isSome = hasKw(lower, ["at least one", "some", "อย่างน้อย"]);
      const isAll = !isSome;
      const sqlSqlite = `SELECT ID, name, dept_name, salary\nFROM instructor\nWHERE salary > (\n  SELECT ${isAll ? "MAX" : "MIN"}(salary)\n  FROM instructor\n  WHERE dept_name = 'Biology'\n)\nORDER BY salary DESC;`;
      const sqlMysql = `SELECT ID, name, dept_name, salary\nFROM instructor\nWHERE salary > ${isAll ? "ALL" : "SOME"} (\n  SELECT salary\n  FROM instructor\n  WHERE dept_name = 'Biology'\n)\nORDER BY salary DESC;`;
      return {
        sql: sqlSqlite,
        mysqlSql: sqlMysql,
        explanation:
          lang === "th"
            ? `หาอาจารย์ที่มีเงินเดือนมากกว่าอาจารย์${isAll ? "ทุกคน" : "อย่างน้อย 1 คน"}ในภาควิชา Biology (MySQL ใช้ > ${isAll ? "ALL" : "SOME"}, SQLite ใช้ > (${isAll ? "MAX" : "MIN"}) ซึ่งให้ผลลัพธ์เหมือนกัน)`
            : `Finds instructors earning more than ${isAll ? "all" : "at least one"} Biology instructor (> ${isAll ? "ALL" : "SOME"} in MySQL, equivalent ${isAll ? "MAX" : "MIN"} subquery in SQLite).`,
        tablesUsed: ["instructor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: `Set Comparison (> ${isAll ? "ALL" : "SOME"})`,
          matchedEntities: ["instructor.salary", `Biology (${isAll ? "ALL" : "SOME"})`],
          joinPath: ["instructor"],
          filters: [`salary > ${isAll ? "ALL" : "SOME"} (Biology)`],
          aggregations: [isAll ? "MAX(salary)" : "MIN(salary)"],
          groupBy: [],
          orderBy: ["salary DESC"],
          limit: null,
        },
      };
    }
  }

  return null;
}
