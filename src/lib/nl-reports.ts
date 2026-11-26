import type { DatabaseId } from "./schemas";
import type { NlToSqlResult } from "./nl-to-sql";
import { extractDateRange, type DateRangeFilter } from "./nl-patterns.ts";

// ============================================================================
// LONG-PROSE & MULTI-ENTITY COMPOSITIONAL ANALYTICAL REPORT COMPILER
// Supports full Thai & English narrative/case-study prompts across both
// Sakila (customer, actor, category, store, staff) and
// University (department, student, instructor, course)
// with Anti-Fanout CTEs, LEFT JOIN + COALESCE(..., 0), Dynamic CASE tiers,
// Multi-Value IN(...) filters, and Multi-Key Tie-Breaker ORDER BY.
// ============================================================================

function hasKw(lower: string, kws: string[]): boolean {
  return kws.some((k) => {
    if (/^[a-z0-9_.\-\s]+$/.test(k)) {
      const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, "i").test(lower);
    }
    return lower.includes(k);
  });
}

function buildDatePred(col: string, dr: DateRangeFilter): string {
  return `${col} >= '${dr.start}' AND ${col} ${dr.endOp} '${dr.end}'`;
}

/**
 * Extracts the core requirement zone from long narrative/case-study text,
 * stripping background intro fluff like "บริษัท Sakila ซึ่งดำเนินธุรกิจ... เพื่อประกอบการตัดสินใจ..."
 */
export function extractFocusZone(raw: string): string {
  const markers = [
    "ต้องการรายงานแสดง",
    "ต้องการรายงาน",
    "รายงานแสดง",
    "แสดงรายงาน",
    "จงเขียน sql",
    "จงเขียนคำสั่ง",
    "โดยมีเงื่อนไข",
    "แสดงข้อมูล",
    "write a query",
    "write an sql",
    "generate a report",
    "create a report",
    "display a report",
  ];
  const lower = raw.toLowerCase();
  let bestIdx = -1;
  for (const m of markers) {
    const idx = lower.indexOf(m);
    if (idx !== -1 && idx < raw.length * 0.65) {
      if (bestIdx === -1 || idx < bestIdx) bestIdx = idx;
    }
  }
  return bestIdx > 20 ? raw.slice(bestIdx) : raw;
}

const REPORT_SAKILA_CATEGORIES: Array<[string, string[]]> = [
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

const REPORT_SAKILA_COUNTRIES: Array<[string, string[]]> = [
  ["Thailand", ["ประเทศไทย", "thailand"]],
  ["United States", ["สหรัฐอเมริกา", "อเมริกา", "united states", "usa"]],
  ["Japan", ["ประเทศญี่ปุ่น", "ญี่ปุ่น", "japan"]],
  ["India", ["อินเดีย", "india"]],
  ["China", ["ประเทศจีน", "จีน", "china"]],
  ["Canada", ["แคนาดา", "canada"]],
  ["United Kingdom", ["สหราชอาณาจักร", "united kingdom", "uk"]],
  ["France", ["ฝรั่งเศส", "france"]],
  ["Germany", ["เยอรมนี", "เยอรมัน", "germany"]],
  ["Brazil", ["บราซิล", "brazil"]],
  ["Mexico", ["เม็กซิโก", "mexico"]],
  ["Australia", ["ออสเตรเลีย", "australia"]],
];

const REPORT_UNI_DEPARTMENTS: Array<[string, string[]]> = [
  ["Comp. Sci.", ["comp. sci.", "comp sci", "computer science", "วิทยาการคอมพิวเตอร์", "คอมพิวเตอร์"]],
  ["Biology", ["biology", "ชีววิทยา", "ชีวะ"]],
  ["Elec. Eng.", ["elec. eng.", "elec eng", "electrical engineering", "วิศวกรรมไฟฟ้า", "ไฟฟ้า"]],
  ["Finance", ["finance", "การเงิน", "ไฟแนนซ์"]],
  ["History", ["history", "ประวัติศาสตร์"]],
  ["Music", ["music", "ดนตรี"]],
  ["Physics", ["physics", "ฟิสิกส์"]],
];

function extractList(lower: string, catalog: Array<[string, string[]]>): string[] {
  const out: string[] = [];
  for (const [val, syns] of catalog) {
    if (hasKw(lower, syns)) out.push(val);
  }
  return out;
}

function formatInFilter(col: string, values: string[]): string | null {
  if (values.length === 0) return null;
  if (values.length === 1) return `${col} = '${values[0]}'`;
  return `${col} IN (${values.map((v) => `'${v}'`).join(", ")})`;
}

function extractLimit(raw: string): number | null {
  const m =
    raw.match(/(?:top|first|limit)\s+(\d+)/i) ||
    raw.match(/(\d+)\s*(?:อันดับแรก|อันดับ|คนแรก|เรื่องแรก|รายการแรก|แถวแรก)/);
  if (m) {
    const n = parseInt(m[1], 10);
    if (n > 0 && n <= 1000) return n;
  }
  return null;
}

/**
 * Generic Dynamic CASE WHEN Tier Extractor for BOTH Thai & English prose!
 * Detects classification instructions and parses arbitrary numeric thresholds + labels.
 */
export function buildGenericCaseTier(
  raw: string,
  lower: string,
  metricExpr: string,
  defaultAlias: string,
  defaults: { highThr: number; highLabel: string; medThr: number; medLabel: string; lowLabel: string; zeroLabel?: string }
): { clause: string; alias: string } | null {
  const wantsCase = hasKw(lower, [
    "จำแนก",
    "แบ่งระดับ",
    "แบ่งกลุ่ม",
    "จัดกลุ่มสถานะ",
    "จัดระดับ",
    "กำหนดสถานะ",
    "สถานะความนิยม",
    "ระดับลูกค้า",
    "ระดับภาระงาน",
    "ระดับงบประมาณ",
    "classify",
    "categorize",
    "tier",
    "status",
    "level",
    "segment",
    "demand",
  ]);
  if (!wantsCase) return null;

  // Match English or Thai labels following สถานะ / ระดับ / เป็น / as / label / - / :
  const labelPattern = `['"]?([A-Za-z][A-Za-z0-9 _-]{1,24}|[\u0E00-\u0E7F]{2,20})['"]?`;

  const highRe = new RegExp(
    `(?:ตั้งแต่|มากกว่าหรือเท่ากับ|>=|at least)\\s*(\\d+(?:\\.\\d+)?)\\s*(?:ครั้ง|บาท|ดอลลาร์|หน่วยกิต|วิชา|เซคชั่น|เรื่อง|rentals|credits)?\\s*(?:ขึ้นไป|or more)?[^\\n]{0,45}?(?:สถานะ|ระดับ|เป็น|\\bas\\b|\\blabel\\b|[-:])\\s*${labelPattern}`,
    "i"
  );
  const medRe = new RegExp(
    `(?:ตั้งแต่|ระหว่าง|between|from)\\s*(\\d+(?:\\.\\d+)?)\\s*(?:ครั้ง|บาท|หน่วยกิต|วิชา|เซคชั่น|เรื่อง)?\\s*(?:แต่ไม่ถึง|ถึง|to|and|-)\\s*(\\d+(?:\\.\\d+)?)[^\\n]{0,45}?(?:สถานะ|ระดับ|เป็น|\\bas\\b|\\blabel\\b|[-:])\\s*${labelPattern}`,
    "i"
  );
  const lowRe = new RegExp(
    `(?:น้อยกว่า|ต่ำกว่า|less than|<)\\s*(\\d+(?:\\.\\d+)?)[^\\n]{0,60}?(?:สถานะ|ระดับ|เป็น|\\bas\\b|\\blabel\\b|[-:])\\s*${labelPattern}`,
    "i"
  );
  const zeroRe = new RegExp(
    `(?:ไม่เคยถูกเช่า|ไม่เคยเช่า|ไม่เคยลงทะเบียน|ไม่เคยสอน|ไม่ได้สอน|ไม่มีการเช่า|(?<!\\d)0\\s*(?:ครั้ง|วิชา|เซคชั่น|rentals|courses)|never rented|no activity)[^\\n]{0,45}?(?:สถานะ|ระดับ|เป็น|\\bas\\b|\\blabel\\b|[-:])\\s*${labelPattern}`,
    "i"
  );

  const highM = raw.match(highRe);
  const medM = raw.match(medRe);
  const lowM = raw.match(lowRe);
  const zeroM = raw.match(zeroRe);

  const cleanLabel = (s: string | undefined, fb: string) => {
    if (!s) return fb;
    const t = s.trim().replace(/\s+(?:ภาพยนตร์|หนัง|ลูกค้า|นักศึกษา|อาจารย์|ภาควิชา|และ|หรือ|จากนั้น|โดย).*$/, "").trim();
    const stopWords = new Set(["สถานะ", "ระดับ", "ค่า", "ข้อมูล", "รายการ"]);
    if (t.length < 2 || stopWords.has(t)) return fb;
    return t;
  };

  const highThr = highM ? Number(highM[1]) : defaults.highThr;
  const medThr = medM ? Number(medM[1]) : defaults.medThr;
  const highLabel = cleanLabel(highM?.[2], defaults.highLabel);
  const medLabel = cleanLabel(medM?.[3], defaults.medLabel);
  const lowLabel = cleanLabel(lowM?.[2], defaults.lowLabel);
  const zeroLabel = defaults.zeroLabel ? cleanLabel(zeroM?.[1], defaults.zeroLabel) : null;

  const aliasMatch = raw.match(/(?:คอลัมน์ชื่อ|ชื่อคอลัมน์|column named|as)\s*['"`]?([a-zA-Z_][a-zA-Z0-9_]*)['"`]?/i);
  const alias = aliasMatch && !["full_name", "customer_name"].includes(aliasMatch[1].toLowerCase())
    ? aliasMatch[1]
    : defaultAlias;

  const lines = [
    `CASE`,
    `    WHEN ${metricExpr} >= ${highThr} THEN '${highLabel}'`,
    `    WHEN ${metricExpr} >= ${medThr} THEN '${medLabel}'`,
  ];
  if (zeroLabel) {
    lines.push(`    WHEN ${metricExpr} > 0 THEN '${lowLabel}'`);
    lines.push(`    ELSE '${zeroLabel}'`);
  } else {
    lines.push(`    ELSE '${lowLabel}'`);
  }
  lines.push(`  END AS ${alias}`);

  return { clause: lines.join("\n"), alias };
}

/**
 * Determines which primary entity a long narrative / analytical report prompt is about.
 */
function detectReportSubject(dbId: DatabaseId, focusLower: string): string | null {
  const candidates: Array<[string, string[]]> =
    dbId === "sakila"
      ? [
          ["customer", ["รายงานลูกค้า", "พฤติกรรมลูกค้า", "รายงานการเช่าของลูกค้า", "รหัสลูกค้า", "ลูกค้าทุกคน", "วิเคราะห์ลูกค้า", "customer report", "each customer", "all customers"]],
          ["actor", ["รายงานนักแสดง", "ความนิยมของนักแสดง", "รหัสนักแสดง", "นักแสดงทุกคน", "วิเคราะห์นักแสดง", "actor report", "each actor", "all actors"]],
          ["category", ["แยกตามประเภทภาพยนตร์", "แยกตามประเภทหนัง", "แยกตามหมวดหมู่", "รายงานประเภทภาพยนตร์", "แต่ละประเภทภาพยนตร์", "category report", "each category", "by film category", "by category"]],
          ["store", ["ผลงานแต่ละสาขา", "รายงานแต่ละสาขา", "ยอดขายแต่ละสาขา", "ประเมินผลงานแต่ละสาขา", "store report", "each store", "per store"]],
          ["staff", ["ผลงานพนักงาน", "รายงานพนักงาน", "พนักงานทุกคน", "staff report", "each staff", "all staff"]],
        ]
      : [
          ["department", ["ภาพรวมแต่ละภาควิชา", "รายงานภาควิชา", "ชื่อภาควิชา", "แต่ละภาควิชา", "ทุกภาควิชา", "วิเคราะห์ภาควิชา", "department report", "department overview", "each department", "all departments"]],
          ["student", ["ผลการเรียนของนักศึกษา", "รายงานนักศึกษา", "รหัสนักศึกษา", "นักศึกษาทุกคน", "วิเคราะห์นักศึกษา", "student report", "each student", "all students"]],
          ["instructor", ["ภาระงานสอน", "รายงานอาจารย์", "รหัสอาจารย์", "อาจารย์ทุกคน", "วิเคราะห์อาจารย์", "instructor workload", "instructor report", "each instructor", "all instructors"]],
          ["course", ["รายงานรายวิชา", "ความนิยมรายวิชา", "รหัสวิชา", "รายวิชาทั้งหมด", "ทุกรายวิชา", "วิเคราะห์รายวิชา", "course report", "each course", "all courses"]],
        ];

  let bestEntity: string | null = null;
  let bestPos = Infinity;
  for (const [entity, cues] of candidates) {
    for (const c of cues) {
      const idx = focusLower.indexOf(c);
      if (idx !== -1 && idx < bestPos) {
        bestPos = idx;
        bestEntity = entity;
      }
    }
  }
  return bestEntity;
}

export function tryLongProseReport(
  dbId: DatabaseId,
  raw: string,
  lang: "th" | "en"
): NlToSqlResult | null {
  const focus = extractFocusZone(raw);
  const focusLower = focus.toLowerCase();
  const fullLower = raw.toLowerCase();

  // Only invoke the heavy multi-CTE analytical report builder when prompt is either:
  // - long prose (>= 110 chars), OR
  // - explicitly asks for a multi-metric report / classification / anti-fanout
  const isComplexProse =
    raw.length >= 110 ||
    hasKw(fullLower, ["รายงาน", "report", "วิเคราะห์", "analyze", "ภาระงาน", "ภาพรวม", "จำแนกสถานะ", "แบ่งระดับ", "ไม่นับซ้ำ"]);
  if (!isComplexProse) return null;

  const subject = detectReportSubject(dbId, focusLower);
  if (!subject) return null;

  const dr = extractDateRange(raw);
  const limitVal = extractLimit(raw);
  const limitClause = limitVal ? `\nLIMIT ${limitVal}` : "";

  // ==========================================================================
  // SAKILA MULTI-CTE ANALYTICAL REPORTS
  // ==========================================================================
  if (dbId === "sakila") {
    // 1. CUSTOMER ANALYTICAL REPORT (Rentals + Payments + Country/City + First/Last Date + CASE Tier)
    if (
      subject === "customer" &&
      (hasKw(focusLower, ["ยอดชำระ", "รายได้", "จ่ายเงิน", "payment", "revenue", "spending"]) ||
        hasKw(focusLower, ["จำแนก", "แบ่งระดับ", "vip", "tier", "status", "ประเทศ", "country"]))
    ) {
      const countries = extractList(fullLower, REPORT_SAKILA_COUNTRIES);
      const wantCountry = countries.length > 0 || hasKw(focusLower, ["ประเทศ", "country", "เมือง", "city"]);
      const wantEmail = hasKw(focusLower, ["อีเมล", "email"]);
      const wantFirst = hasKw(focusLower, ["ครั้งแรก", "first rental", "earliest"]);
      const wantLast = hasKw(focusLower, ["ล่าสุด", "ครั้งล่าสุด", "last rental", "latest"]);
      const wantRental = hasKw(focusLower, ["เช่า", "rental", "rentals"]) || wantFirst || wantLast;
      const wantPayment = hasKw(focusLower, ["ชำระเงิน", "จ่ายเงิน", "ยอดเงิน", "รายได้", "payment", "spending", "revenue", "amount"]);
      const countAlias = dr?.year ? `rental_count_${dr.year}` : "rental_count";
      const payAlias = dr?.year ? `total_spent_${dr.year}` : "total_spent";

      const ctes: string[] = [];
      const joins: string[] = [];
      const tablesUsed = ["customer"];
      const aggs: string[] = [];

      if (wantCountry) {
        joins.push(
          `INNER JOIN address AS a ON c.address_id = a.address_id`,
          `INNER JOIN city AS ci ON a.city_id = ci.city_id`,
          `INNER JOIN country AS co ON ci.country_id = co.country_id`
        );
        tablesUsed.push("address", "city", "country");
      }

      if (wantRental) {
        const w = dr ? `\n  WHERE ${buildDatePred("rental_date", dr)}` : "";
        const extraDates = [
          ...(wantFirst ? ["MIN(rental_date) AS first_rental_date"] : []),
          ...(wantLast ? ["MAX(rental_date) AS last_rental_date"] : []),
        ];
        ctes.push(
          `rental_summary AS (\n  SELECT\n    customer_id,\n    COUNT(rental_id) AS rental_count${extraDates.length ? `,\n    ${extraDates.join(",\n    ")}` : ""}\n  FROM rental${w}\n  GROUP BY customer_id\n)`
        );
        joins.push(`LEFT JOIN rental_summary AS rs ON c.customer_id = rs.customer_id`);
        tablesUsed.push("rental");
        aggs.push("COUNT(rental_id)");
      }

      if (wantPayment) {
        const w = dr ? `\n  WHERE ${buildDatePred("payment_date", dr)}` : "";
        ctes.push(
          `payment_summary AS (\n  SELECT\n    customer_id,\n    ROUND(SUM(amount), 2) AS total_spent\n  FROM payment${w}\n  GROUP BY customer_id\n)`
        );
        joins.push(`LEFT JOIN payment_summary AS ps ON c.customer_id = ps.customer_id`);
        tablesUsed.push("payment");
        aggs.push("SUM(amount)");
      }

      const metricForCase = wantPayment ? "COALESCE(ps.total_spent, 0)" : "COALESCE(rs.rental_count, 0)";
      const tierCase = buildGenericCaseTier(raw, fullLower, metricForCase, "customer_tier", {
        highThr: wantPayment ? 150 : 30,
        highLabel: "VIP",
        medThr: wantPayment ? 80 : 15,
        medLabel: "Regular",
        lowLabel: "Low",
        zeroLabel: "Inactive",
      });

      const selectCols = [
        "c.customer_id",
        "CONCAT(c.first_name, ' ', c.last_name) AS full_name",
      ];
      if (wantEmail) selectCols.push("c.email");
      if (wantCountry) selectCols.push("co.country");
      if (wantRental) selectCols.push(`COALESCE(rs.rental_count, 0) AS ${countAlias}`);
      if (wantFirst) selectCols.push("rs.first_rental_date");
      if (wantLast) selectCols.push("rs.last_rental_date");
      if (wantPayment) selectCols.push(`COALESCE(ps.total_spent, 0) AS ${payAlias}`);
      if (tierCase) selectCols.push(tierCase.clause);

      const whereParts: string[] = [];
      const countryCond = formatInFilter("co.country", countries);
      if (countryCond) whereParts.push(countryCond);
      if (hasKw(focusLower, ["active = 1", "ใช้งานอยู่", "active customers only"])) whereParts.push("c.active = 1");

      const sortByRent = wantRental && (!wantPayment || hasKw(focusLower, ["เรียงจากจำนวนครั้ง", "เรียงตามจำนวนครั้ง", "by rental count"]));
      const orderBy = [sortByRent ? `${countAlias} DESC` : `${payAlias} DESC`, "full_name ASC"];
      const whereClause = whereParts.length ? `\nWHERE ${whereParts.join("\n  AND ")}` : "";
      const withPrefix = ctes.length ? `WITH ${ctes.join(",\n")}\n` : "";

      const sql = `${withPrefix}SELECT\n  ${selectCols.join(",\n  ")}\nFROM customer AS c\n${joins.join("\n")}${whereClause}\nORDER BY ${orderBy.join(", ")}${limitClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `สร้างรายงานวิเคราะห์ลูกค้าด้วย Multiple CTEs (แยกคำนวณการเช่าและยอดชำระเงินเพื่อไม่ให้นับซ้ำ) เชื่อมด้วย LEFT JOIN + COALESCE(..., 0)${
                tierCase ? ` จำแนกระดับด้วย CASE (${tierCase.alias})` : ""
              } และเรียงตาม ${orderBy.join(", ")}`
            : `Builds an anti-fanout customer analytical report using separate CTEs for rentals and payments, LEFT JOINed with COALESCE(..., 0), ordered by ${orderBy.join(", ")}.`,
        tablesUsed,
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multiple CTEs (Customer Report)",
          matchedEntities: ["customer", ...ctes.map((c) => `CTE: ${c.split(" ")[0]}`)],
          joinPath: tablesUsed,
          filters: [...whereParts, ...(dr ? [dr.label] : [])],
          aggregations: aggs,
          groupBy: ["customer_id (in CTEs)"],
          orderBy,
          limit: limitVal,
        },
      };
    }

    // 2. ACTOR ANALYTICAL REPORT
    if (subject === "actor") {
      const categories = extractList(fullLower, REPORT_SAKILA_CATEGORIES);
      const wantRentals = hasKw(focusLower, ["เช่า", "rental", "rentals", "รายได้", "revenue", "payment"]);
      const wantRev = hasKw(focusLower, ["รายได้", "ชำระเงิน", "revenue", "payment", "sales"]);
      const catJoin = categories.length
        ? `\n  INNER JOIN film_category AS fc ON fa.film_id = fc.film_id\n  INNER JOIN category AS cat ON fc.category_id = cat.category_id`
        : "";
      const catWhere = categories.length ? `\n  WHERE ${formatInFilter("cat.name", categories)}` : "";

      const ctes = [
        `actor_films AS (\n  SELECT\n    fa.actor_id,\n    COUNT(DISTINCT fa.film_id) AS film_count\n  FROM film_actor AS fa${catJoin}${catWhere}\n  GROUP BY fa.actor_id\n)`,
      ];
      const joins = [`LEFT JOIN actor_films AS af ON a.actor_id = af.actor_id`];
      const tablesUsed = ["actor", "film_actor"];
      const aggs = ["COUNT(DISTINCT fa.film_id)"];

      if (wantRentals) {
        const w = dr ? `\n  WHERE ${buildDatePred("r.rental_date", dr)}` : "";
        ctes.push(
          `actor_rentals AS (\n  SELECT\n    fa.actor_id,\n    COUNT(DISTINCT r.rental_id) AS rental_count${
            wantRev ? `,\n    ROUND(COALESCE(SUM(p.amount), 0), 2) AS total_revenue` : ""
          }\n  FROM film_actor AS fa\n  INNER JOIN inventory AS i ON fa.film_id = i.film_id\n  INNER JOIN rental AS r ON i.inventory_id = r.inventory_id${
            wantRev ? `\n  LEFT JOIN payment AS p ON r.rental_id = p.rental_id` : ""
          }${w}\n  GROUP BY fa.actor_id\n)`
        );
        joins.push(`LEFT JOIN actor_rentals AS ar ON a.actor_id = ar.actor_id`);
        tablesUsed.push("inventory", "rental", ...(wantRev ? ["payment"] : []));
        aggs.push("COUNT(DISTINCT r.rental_id)", ...(wantRev ? ["SUM(p.amount)"] : []));
      }

      const tierCase = buildGenericCaseTier(
        raw,
        fullLower,
        wantRev ? "COALESCE(ar.total_revenue, 0)" : wantRentals ? "COALESCE(ar.rental_count, 0)" : "COALESCE(af.film_count, 0)",
        "actor_tier",
        { highThr: wantRev ? 2500 : wantRentals ? 600 : 30, highLabel: "Top Star", medThr: wantRev ? 1500 : wantRentals ? 350 : 20, medLabel: "Popular", lowLabel: "Regular", zeroLabel: "No Activity" }
      );

      const selectCols = [
        "a.actor_id",
        "CONCAT(a.first_name, ' ', a.last_name) AS actor_name",
        "COALESCE(af.film_count, 0) AS film_count",
      ];
      if (wantRentals) selectCols.push("COALESCE(ar.rental_count, 0) AS rental_count");
      if (wantRev) selectCols.push("COALESCE(ar.total_revenue, 0) AS total_revenue");
      if (tierCase) selectCols.push(tierCase.clause);

      const orderBy = [wantRev ? "total_revenue DESC" : wantRentals ? "rental_count DESC" : "film_count DESC", "actor_name ASC"];
      const sql = `WITH ${ctes.join(",\n")}\nSELECT\n  ${selectCols.join(",\n  ")}\nFROM actor AS a\n${joins.join("\n")}\nORDER BY ${orderBy.join(", ")}${limitClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `สร้างรายงานวิเคราะห์นักแสดงด้วย Multiple CTEs (แยกนับจำนวนหนังกับสถิติการเช่า/รายได้เพื่อไม่ให้นับซ้ำ) เชื่อมด้วย LEFT JOIN + COALESCE(..., 0) และเรียงตาม ${orderBy.join(", ")}`
            : `Builds an anti-fanout actor analytical report via CTEs + LEFT JOIN, ordered by ${orderBy.join(", ")}.`,
        tablesUsed,
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multiple CTEs (Actor Report)",
          matchedEntities: ["actor", ...ctes.map((c) => `CTE: ${c.split(" ")[0]}`)],
          joinPath: tablesUsed,
          filters: [...(categories.length ? [`category IN (${categories.join(", ")})`] : []), ...(dr ? [dr.label] : [])],
          aggregations: aggs,
          groupBy: ["actor_id (in CTEs)"],
          orderBy,
          limit: limitVal,
        },
      };
    }

    // 3. CATEGORY ANALYTICAL REPORT
    if (subject === "category") {
      const categories = extractList(fullLower, REPORT_SAKILA_CATEGORIES);
      const w = dr ? `\n  WHERE ${buildDatePred("r.rental_date", dr)}` : "";
      const ctes = [
        `category_films AS (\n  SELECT\n    fc.category_id,\n    COUNT(DISTINCT f.film_id) AS film_count,\n    ROUND(AVG(f.rental_rate), 2) AS avg_rental_rate\n  FROM film_category AS fc\n  INNER JOIN film AS f ON fc.film_id = f.film_id\n  GROUP BY fc.category_id\n)`,
        `category_sales AS (\n  SELECT\n    fc.category_id,\n    COUNT(DISTINCT r.rental_id) AS rental_count,\n    ROUND(COALESCE(SUM(p.amount), 0), 2) AS total_revenue\n  FROM film_category AS fc\n  INNER JOIN inventory AS i ON fc.film_id = i.film_id\n  INNER JOIN rental AS r ON i.inventory_id = r.inventory_id\n  LEFT JOIN payment AS p ON r.rental_id = p.rental_id${w}\n  GROUP BY fc.category_id\n)`,
      ];
      const whereClause = categories.length ? `\nWHERE ${formatInFilter("c.name", categories)}` : "";
      const tierCase = buildGenericCaseTier(raw, fullLower, "COALESCE(cs.total_revenue, 0)", "category_tier", {
        highThr: 4500,
        highLabel: "Top Category",
        medThr: 3500,
        medLabel: "Medium",
        lowLabel: "Low",
      });
      const selectCols = [
        "c.category_id",
        "c.name AS category",
        "COALESCE(cf.film_count, 0) AS film_count",
        "COALESCE(cf.avg_rental_rate, 0) AS avg_rental_rate",
        "COALESCE(cs.rental_count, 0) AS rental_count",
        "COALESCE(cs.total_revenue, 0) AS total_revenue",
        ...(tierCase ? [tierCase.clause] : []),
      ];
      const sql = `WITH ${ctes.join(",\n")}\nSELECT\n  ${selectCols.join(",\n  ")}\nFROM category AS c\nLEFT JOIN category_films AS cf ON c.category_id = cf.category_id\nLEFT JOIN category_sales AS cs ON c.category_id = cs.category_id${whereClause}\nORDER BY total_revenue DESC, c.name ASC${limitClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "สร้างรายงานสรุปประเภทภาพยนตร์ด้วย Multiple CTEs (แยกนับจำนวนหนังกับยอดเช่า/รายได้เพื่อป้องกันการนับซ้ำ) และเรียงจากรายได้รวมมากไปน้อย"
            : "Builds an anti-fanout category analytical report via CTEs showing film count, average rate, rentals, and total revenue.",
        tablesUsed: ["category", "film_category", "film", "inventory", "rental", "payment"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multiple CTEs (Category Report)",
          matchedEntities: ["category", "CTE: category_films", "CTE: category_sales"],
          joinPath: ["category", "film_category", "film", "inventory", "rental", "payment"],
          filters: [...(categories.length ? [`category IN (${categories.join(", ")})`] : []), ...(dr ? [dr.label] : [])],
          aggregations: ["COUNT(DISTINCT film_id)", "AVG(rental_rate)", "COUNT(DISTINCT rental_id)", "SUM(amount)"],
          groupBy: ["category_id (in CTEs)"],
          orderBy: ["total_revenue DESC", "c.name ASC"],
          limit: limitVal,
        },
      };
    }

    // 4. STORE / STAFF PERFORMANCE REPORT
    if (subject === "store" || subject === "staff") {
      const w = dr ? `\n  WHERE ${buildDatePred("r.rental_date", dr)}` : "";
      if (subject === "store") {
        const sql = `WITH store_rentals AS (\n  SELECT\n    i.store_id,\n    COUNT(DISTINCT r.rental_id) AS rental_count,\n    COUNT(DISTINCT r.customer_id) AS unique_customers,\n    ROUND(COALESCE(SUM(p.amount), 0), 2) AS total_revenue\n  FROM inventory AS i\n  INNER JOIN rental AS r ON i.inventory_id = r.inventory_id\n  LEFT JOIN payment AS p ON r.rental_id = p.rental_id${w}\n  GROUP BY i.store_id\n)\nSELECT\n  s.store_id,\n  CONCAT(ci.city, ', ', co.country) AS store_location,\n  CONCAT(st.first_name, ' ', st.last_name) AS manager_name,\n  COALESCE(sr.rental_count, 0) AS rental_count,\n  COALESCE(sr.unique_customers, 0) AS unique_customers,\n  COALESCE(sr.total_revenue, 0) AS total_revenue\nFROM store AS s\nINNER JOIN address AS a ON s.address_id = a.address_id\nINNER JOIN city AS ci ON a.city_id = ci.city_id\nINNER JOIN country AS co ON ci.country_id = co.country_id\nINNER JOIN staff AS st ON s.manager_staff_id = st.staff_id\nLEFT JOIN store_rentals AS sr ON s.store_id = sr.store_id\nORDER BY total_revenue DESC;`;
        return {
          sql,
          mysqlSql: sql,
          explanation:
            lang === "th"
              ? `สร้างรายงานผลการดำเนินงานของแต่ละสาขา (ที่ตั้ง ผู้จัดการ จำนวนการเช่า ลูกค้าที่ไม่ซ้ำ และรายได้รวม${dr ? ` ในช่วง ${dr.label}` : ""}) ด้วย CTE + LEFT JOIN`
              : "Builds a store performance report with location, manager, rental count, unique customers, and total revenue.",
          tablesUsed: ["store", "address", "city", "country", "staff", "inventory", "rental", "payment"],
          warnings: [],
          parseTrace: {
            language: lang,
            intent: "CTE (Store Performance Report)",
            matchedEntities: ["store", "staff (manager)", "CTE: store_rentals"],
            joinPath: ["store", "address", "city", "country", "staff", "inventory", "rental", "payment"],
            filters: dr ? [dr.label] : [],
            aggregations: ["COUNT(DISTINCT r.rental_id)", "COUNT(DISTINCT r.customer_id)", "SUM(p.amount)"],
            groupBy: ["i.store_id"],
            orderBy: ["total_revenue DESC"],
            limit: null,
          },
        };
      } else {
        const pw = dr ? `\n  WHERE ${buildDatePred("payment_date", dr)}` : "";
        const sql = `WITH staff_rentals AS (\n  SELECT staff_id, COUNT(rental_id) AS rental_count\n  FROM rental${dr ? `\n  WHERE ${buildDatePred("rental_date", dr)}` : ""}\n  GROUP BY staff_id\n),\nstaff_payments AS (\n  SELECT staff_id, COUNT(payment_id) AS payment_count, ROUND(SUM(amount), 2) AS total_collected\n  FROM payment${pw}\n  GROUP BY staff_id\n)\nSELECT\n  s.staff_id,\n  CONCAT(s.first_name, ' ', s.last_name) AS staff_name,\n  s.store_id,\n  COALESCE(sr.rental_count, 0) AS rental_count,\n  COALESCE(sp.payment_count, 0) AS payment_count,\n  COALESCE(sp.total_collected, 0) AS total_collected\nFROM staff AS s\nLEFT JOIN staff_rentals AS sr ON s.staff_id = sr.staff_id\nLEFT JOIN staff_payments AS sp ON s.staff_id = sp.staff_id\nORDER BY total_collected DESC, staff_name ASC;`;
        return {
          sql,
          mysqlSql: sql,
          explanation:
            lang === "th"
              ? "สร้างรายงานผลงานพนักงานด้วย Multiple CTEs (แยกนับจำนวนการเช่ากับยอดรับชำระเงินเพื่อไม่ให้นับซ้ำ) เชื่อมด้วย LEFT JOIN"
              : "Builds an anti-fanout staff performance report with separate rental and payment CTEs.",
          tablesUsed: ["staff", "rental", "payment"],
          warnings: [],
          parseTrace: {
            language: lang,
            intent: "Multiple CTEs (Staff Report)",
            matchedEntities: ["staff", "CTE: staff_rentals", "CTE: staff_payments"],
            joinPath: ["staff", "rental", "payment"],
            filters: dr ? [dr.label] : [],
            aggregations: ["COUNT(rental_id)", "COUNT(payment_id)", "SUM(amount)"],
            groupBy: ["staff_id (in CTEs)"],
            orderBy: ["total_collected DESC", "staff_name ASC"],
            limit: null,
          },
        };
      }
    }
  }

  // ==========================================================================
  // UNIVERSITY MULTI-CTE ANALYTICAL REPORTS
  // ==========================================================================
  if (dbId === "university") {
    const depts = extractList(fullLower, REPORT_UNI_DEPARTMENTS);
    const semMatch = raw.match(/\b(fall|spring|summer|winter)\b/i);
    const sem = semMatch ? semMatch[1][0].toUpperCase() + semMatch[1].slice(1).toLowerCase() : null;
    const yearMatch = raw.match(/\b(200\d|201\d)\b/);
    const yr = yearMatch ? yearMatch[1] : null;

    // 1. DEPARTMENT OVERVIEW REPORT (Instructors + Avg Salary + Students + Avg Credits + Courses + Budget Tier)
    if (subject === "department") {
      const ctes = [
        `dept_instructors AS (\n  SELECT\n    dept_name,\n    COUNT(ID) AS instructor_count,\n    ROUND(AVG(salary), 2) AS avg_salary\n  FROM instructor\n  GROUP BY dept_name\n)`,
        `dept_students AS (\n  SELECT\n    dept_name,\n    COUNT(ID) AS student_count,\n    ROUND(AVG(tot_cred), 2) AS avg_tot_cred\n  FROM student\n  GROUP BY dept_name\n)`,
        `dept_courses AS (\n  SELECT\n    dept_name,\n    COUNT(course_id) AS course_count\n  FROM course\n  GROUP BY dept_name\n)`,
      ];
      const tierCase = buildGenericCaseTier(raw, fullLower, "d.budget", "budget_tier", {
        highThr: 100000,
        highLabel: "High Budget",
        medThr: 70000,
        medLabel: "Medium Budget",
        lowLabel: "Low Budget",
      });
      const selectCols = [
        "d.dept_name",
        "d.building",
        "d.budget",
        "COALESCE(di.instructor_count, 0) AS instructor_count",
        "COALESCE(di.avg_salary, 0) AS avg_salary",
        "COALESCE(ds.student_count, 0) AS student_count",
        "COALESCE(ds.avg_tot_cred, 0) AS avg_tot_cred",
        "COALESCE(dc.course_count, 0) AS course_count",
        ...(tierCase ? [tierCase.clause] : []),
      ];
      const whereClause = depts.length ? `\nWHERE ${formatInFilter("d.dept_name", depts)}` : "";
      const orderBy = [
        hasKw(focusLower, ["เรียงตามจำนวนนักศึกษา", "by student"])
          ? "student_count DESC"
          : hasKw(focusLower, ["เรียงตามเงินเดือน", "by salary"])
          ? "avg_salary DESC"
          : "d.budget DESC",
        "d.dept_name ASC",
      ];
      const sql = `WITH ${ctes.join(",\n")}\nSELECT\n  ${selectCols.join(",\n  ")}\nFROM department AS d\nLEFT JOIN dept_instructors AS di ON d.dept_name = di.dept_name\nLEFT JOIN dept_students AS ds ON d.dept_name = ds.dept_name\nLEFT JOIN dept_courses AS dc ON d.dept_name = dc.dept_name${whereClause}\nORDER BY ${orderBy.join(", ")}${limitClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "สร้างรายงานภาพรวมแต่ละภาควิชาด้วย 3 CTEs (แยกสรุปอาจารย์ นักศึกษา และรายวิชาเพื่อป้องกันการนับซ้ำจาก Cartesian fan-out) เชื่อมด้วย LEFT JOIN + COALESCE(..., 0) เพื่อให้ภาควิชาที่ไม่มีข้อมูลแสดงค่าเป็น 0"
            : "Builds an anti-fanout department overview report via 3 pre-aggregated CTEs (instructors, students, courses) LEFT JOINed with COALESCE(..., 0).",
        tablesUsed: ["department", "instructor", "student", "course"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multiple CTEs (Department Overview)",
          matchedEntities: ["department", "CTE: dept_instructors", "CTE: dept_students", "CTE: dept_courses"],
          joinPath: ["department", "instructor", "student", "course"],
          filters: depts.length ? [`dept_name IN (${depts.join(", ")})`] : [],
          aggregations: ["COUNT(instructor)", "AVG(salary)", "COUNT(student)", "AVG(tot_cred)", "COUNT(course)"],
          groupBy: ["dept_name (in CTEs)"],
          orderBy,
          limit: limitVal,
        },
      };
    }

    // 2. STUDENT TRANSCRIPT / ANALYTICAL REPORT
    if (subject === "student") {
      const wantAdvisor = hasKw(focusLower, ["ที่ปรึกษา", "advisor"]);
      const wantGradeA = hasKw(focusLower, ["เกรด a", "grade a", "grade = 'a'"]);
      const takesFilterParts: string[] = [];
      if (sem) takesFilterParts.push(`semester = '${sem}'`);
      if (yr) takesFilterParts.push(`year = ${yr}`);
      const takesWhere = takesFilterParts.length ? `\n  WHERE ${takesFilterParts.join(" AND ")}` : "";

      const ctes = [
        `student_takes AS (\n  SELECT\n    ID,\n    COUNT(DISTINCT course_id) AS courses_taken,\n    COUNT(*) AS total_enrollments${
          wantGradeA ? `,\n    SUM(CASE WHEN grade = 'A' THEN 1 ELSE 0 END) AS grade_a_count` : ""
        }\n  FROM takes${takesWhere}\n  GROUP BY ID\n)`,
      ];
      const joins = [`LEFT JOIN student_takes AS st ON s.ID = st.ID`];
      const tablesUsed = ["student", "takes"];
      if (wantAdvisor) {
        joins.push(
          `LEFT JOIN advisor AS adv ON s.ID = adv.s_ID`,
          `LEFT JOIN instructor AS ins ON adv.i_ID = ins.ID`
        );
        tablesUsed.push("advisor", "instructor");
      }

      const metricForCase = hasKw(focusLower, ["หน่วยกิต", "tot_cred", "credit"])
        ? "s.tot_cred"
        : "COALESCE(st.courses_taken, 0)";
      const tierCase = buildGenericCaseTier(raw, fullLower, metricForCase, "student_status", {
        highThr: metricForCase === "s.tot_cred" ? 90 : 3,
        highLabel: metricForCase === "s.tot_cred" ? "Senior" : "Heavy Load",
        medThr: metricForCase === "s.tot_cred" ? 50 : 1,
        medLabel: metricForCase === "s.tot_cred" ? "Junior" : "Active",
        lowLabel: metricForCase === "s.tot_cred" ? "Freshman" : "Light",
        zeroLabel: metricForCase === "s.tot_cred" ? undefined : "Not Enrolled",
      });

      const selectCols = [
        "s.ID AS student_id",
        "s.name AS student_name",
        "s.dept_name",
        "s.tot_cred",
        ...(wantAdvisor ? ["COALESCE(ins.name, 'No Advisor') AS advisor_name"] : []),
        "COALESCE(st.courses_taken, 0) AS courses_taken",
        ...(wantGradeA ? ["COALESCE(st.grade_a_count, 0) AS grade_a_count"] : []),
        ...(tierCase ? [tierCase.clause] : []),
      ];
      const whereClause = depts.length ? `\nWHERE ${formatInFilter("s.dept_name", depts)}` : "";
      const orderBy = [
        hasKw(focusLower, ["หน่วยกิต", "tot_cred"]) && !hasKw(focusLower, ["เรียงตามจำนวนวิชา", "เรียงจากจำนวนวิชา"])
          ? "s.tot_cred DESC"
          : "courses_taken DESC",
        "s.name ASC",
      ];

      const sql = `WITH ${ctes.join(",\n")}\nSELECT\n  ${selectCols.join(",\n  ")}\nFROM student AS s\n${joins.join("\n")}${whereClause}\nORDER BY ${orderBy.join(", ")}${limitClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `สร้างรายงานวิเคราะห์นักศึกษาทุกคนด้วย CTE (student_takes) + LEFT JOIN เพื่อรวมนักศึกษาที่ยังไม่เคยลงทะเบียนเป็น 0${wantAdvisor ? " พร้อมชื่ออาจารย์ที่ปรึกษา" : ""}${tierCase ? ` และจำแนกสถานะด้วย CASE (${tierCase.alias})` : ""}`
            : "Builds a student analytical report via CTE + LEFT JOIN preserving un-enrolled students as 0.",
        tablesUsed,
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "CTE (Student Analytical Report)",
          matchedEntities: ["student", "CTE: student_takes", ...(wantAdvisor ? ["advisor → instructor"] : [])],
          joinPath: tablesUsed,
          filters: [...takesFilterParts, ...(depts.length ? [`dept_name IN (${depts.join(", ")})`] : [])],
          aggregations: ["COUNT(DISTINCT course_id)", ...(wantGradeA ? ["SUM(CASE grade='A')"] : [])],
          groupBy: ["ID (in CTE)"],
          orderBy,
          limit: limitVal,
        },
      };
    }

    // 3. INSTRUCTOR WORKLOAD REPORT
    if (subject === "instructor") {
      const wantAdvisees = hasKw(focusLower, ["ที่ปรึกษา", "advisee", "advisor"]);
      const wantStudentsTaught = hasKw(focusLower, ["จำนวนนักศึกษา", "students taught", "นักศึกษาที่สอน"]);
      const tFilterParts: string[] = [];
      if (sem) tFilterParts.push(`te.semester = '${sem}'`);
      if (yr) tFilterParts.push(`te.year = ${yr}`);
      const tWhere = tFilterParts.length ? `\n  WHERE ${tFilterParts.join(" AND ")}` : "";

      const ctes = [
        `teaching_load AS (\n  SELECT\n    te.ID,\n    COUNT(*) AS sections_taught,\n    COUNT(DISTINCT te.course_id) AS distinct_courses\n  FROM teaches AS te${tWhere}\n  GROUP BY te.ID\n)`,
      ];
      const joins = [`LEFT JOIN teaching_load AS tl ON i.ID = tl.ID`];
      const tablesUsed = ["instructor", "teaches"];
      const aggs = ["COUNT(*) sections", "COUNT(DISTINCT course_id)"];

      if (wantStudentsTaught) {
        ctes.push(
          `students_taught AS (\n  SELECT\n    te.ID,\n    COUNT(DISTINCT tk.ID) AS total_students\n  FROM teaches AS te\n  INNER JOIN takes AS tk\n    ON te.course_id = tk.course_id\n    AND te.sec_id = tk.sec_id\n    AND te.semester = tk.semester\n    AND te.year = tk.year${tWhere}\n  GROUP BY te.ID\n)`
        );
        joins.push(`LEFT JOIN students_taught AS st ON i.ID = st.ID`);
        tablesUsed.push("takes");
        aggs.push("COUNT(DISTINCT tk.ID)");
      }

      if (wantAdvisees) {
        ctes.push(
          `advisee_counts AS (\n  SELECT i_ID AS ID, COUNT(DISTINCT s_ID) AS advisee_count\n  FROM advisor\n  GROUP BY i_ID\n)`
        );
        joins.push(`LEFT JOIN advisee_counts AS ac ON i.ID = ac.ID`);
        tablesUsed.push("advisor");
        aggs.push("COUNT(DISTINCT s_ID)");
      }

      const tierCase = buildGenericCaseTier(raw, fullLower, "COALESCE(tl.sections_taught, 0)", "workload_status", {
        highThr: 3,
        highLabel: "Heavy",
        medThr: 2,
        medLabel: "Normal",
        lowLabel: "Light",
        zeroLabel: "None",
      });

      const selectCols = [
        "i.ID AS instructor_id",
        "i.name AS instructor_name",
        "i.dept_name",
        "i.salary",
        "COALESCE(tl.sections_taught, 0) AS sections_taught",
        "COALESCE(tl.distinct_courses, 0) AS distinct_courses",
        ...(wantStudentsTaught ? ["COALESCE(st.total_students, 0) AS total_students"] : []),
        ...(wantAdvisees ? ["COALESCE(ac.advisee_count, 0) AS advisee_count"] : []),
        ...(tierCase ? [tierCase.clause] : []),
      ];
      const whereClause = depts.length ? `\nWHERE ${formatInFilter("i.dept_name", depts)}` : "";
      const orderBy = [
        hasKw(focusLower, ["เรียงตามเงินเดือน", "by salary"]) ? "i.salary DESC" : "sections_taught DESC",
        "i.name ASC",
      ];
      const sql = `WITH ${ctes.join(",\n")}\nSELECT\n  ${selectCols.join(",\n  ")}\nFROM instructor AS i\n${joins.join("\n")}${whereClause}\nORDER BY ${orderBy.join(", ")}${limitClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "สร้างรายงานภาระงานสอนของอาจารย์ทุกคนด้วย Multiple CTEs (ป้องกันการนับซ้ำระหว่างเซคชั่น นักศึกษา และที่ปรึกษา) เชื่อมด้วย LEFT JOIN + COALESCE(..., 0)"
            : "Builds an anti-fanout instructor workload report via pre-aggregated CTEs + LEFT JOIN with COALESCE(..., 0).",
        tablesUsed,
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multiple CTEs (Instructor Workload)",
          matchedEntities: ["instructor", ...ctes.map((c) => `CTE: ${c.split(" ")[0]}`)],
          joinPath: tablesUsed,
          filters: [...tFilterParts, ...(depts.length ? [`dept_name IN (${depts.join(", ")})`] : [])],
          aggregations: aggs,
          groupBy: ["ID (in CTEs)"],
          orderBy,
          limit: limitVal,
        },
      };
    }

    // 4. COURSE ENROLLMENT REPORT
    if (subject === "course") {
      const fParts: string[] = [];
      if (sem) fParts.push(`semester = '${sem}'`);
      if (yr) fParts.push(`year = ${yr}`);
      const fWhere = fParts.length ? `\n  WHERE ${fParts.join(" AND ")}` : "";

      const ctes = [
        `course_sections AS (\n  SELECT course_id, COUNT(*) AS section_count\n  FROM section${fWhere}\n  GROUP BY course_id\n)`,
        `course_enrollments AS (\n  SELECT course_id, COUNT(DISTINCT ID) AS student_count\n  FROM takes${fWhere}\n  GROUP BY course_id\n)`,
        `course_prereqs AS (\n  SELECT course_id, COUNT(prereq_id) AS prereq_count\n  FROM prereq\n  GROUP BY course_id\n)`,
      ];
      const tierCase = buildGenericCaseTier(raw, fullLower, "COALESCE(ce.student_count, 0)", "enrollment_status", {
        highThr: 5,
        highLabel: "High Enrollment",
        medThr: 2,
        medLabel: "Medium",
        lowLabel: "Low",
        zeroLabel: "No Enrollment",
      });
      const selectCols = [
        "c.course_id",
        "c.title",
        "c.dept_name",
        "c.credits",
        "COALESCE(cs.section_count, 0) AS section_count",
        "COALESCE(ce.student_count, 0) AS student_count",
        "COALESCE(cp.prereq_count, 0) AS prereq_count",
        ...(tierCase ? [tierCase.clause] : []),
      ];
      const whereClause = depts.length ? `\nWHERE ${formatInFilter("c.dept_name", depts)}` : "";
      const sql = `WITH ${ctes.join(",\n")}\nSELECT\n  ${selectCols.join(",\n  ")}\nFROM course AS c\nLEFT JOIN course_sections AS cs ON c.course_id = cs.course_id\nLEFT JOIN course_enrollments AS ce ON c.course_id = ce.course_id\nLEFT JOIN course_prereqs AS cp ON c.course_id = cp.course_id${whereClause}\nORDER BY student_count DESC, c.course_id ASC${limitClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "สร้างรายงานรายวิชาด้วย 3 CTEs (แยกนับจำนวนเซคชั่น นักศึกษาที่ลงทะเบียน และวิชาบังคับก่อนเพื่อไม่ให้นับซ้ำ) เชื่อมด้วย LEFT JOIN + COALESCE(..., 0)"
            : "Builds an anti-fanout course enrollment report via 3 pre-aggregated CTEs + LEFT JOIN with COALESCE(..., 0).",
        tablesUsed: ["course", "section", "takes", "prereq"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multiple CTEs (Course Report)",
          matchedEntities: ["course", "CTE: course_sections", "CTE: course_enrollments", "CTE: course_prereqs"],
          joinPath: ["course", "section", "takes", "prereq"],
          filters: [...fParts, ...(depts.length ? [`dept_name IN (${depts.join(", ")})`] : [])],
          aggregations: ["COUNT(section)", "COUNT(DISTINCT student)", "COUNT(prereq)"],
          groupBy: ["course_id (in CTEs)"],
          orderBy: ["student_count DESC", "c.course_id ASC"],
          limit: limitVal,
        },
      };
    }
  }

  return null;
}
