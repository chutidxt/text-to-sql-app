import type { DatabaseId } from "./schemas";
import type { NlToSqlResult } from "./nl-to-sql";
import { extractDateRange } from "./nl-patterns.ts";

// ============================================================================
// GENERALIZED CONDITIONAL AGGREGATION (SUM(CASE WHEN ...)) & PIVOT COMPILER
// Handles grouped & ungrouped conditional counts/sums across University & Sakila,
// including inline column specs like:
//   a_count (เกรดขึ้นต้นด้วย A), b_count (ขึ้นต้นด้วย B), no_grade (ยังไม่มีเกรด)
// and structured prompt headers/footers like [University] / -- ผลลัพธ์: ...
// ============================================================================

export interface PromptMeta {
  cleanText: string;
  taggedDb: DatabaseId | null;
  outputCols: string[];
}

export function parsePromptMeta(raw: string): PromptMeta {
  let text = raw.trim();
  let taggedDb: DatabaseId | null = null;

  const tagMatch = text.match(/^\[\s*(university|sakila)\s*\]\s*/i);
  if (tagMatch) {
    taggedDb = tagMatch[1].toLowerCase() as DatabaseId;
    text = text.slice(tagMatch[0].length).trim();
  }

  const outputCols: string[] = [];
  const outLineRe = /(?:^|\n)\s*(?:--\s*)?(?:ผลลัพธ์|output|columns|คอลัมน์ผลลัพธ์)\s*[:：]\s*([^\n]+)/gi;
  text = text
    .replace(outLineRe, (_m, colsStr: string) => {
      const cols = colsStr
        .split(/[,|]+/)
        .map((c) => c.trim().replace(/^['"`]|['"`]$/g, ""))
        .filter((c) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(c));
      outputCols.push(...cols);
      return "";
    })
    .trim();

  return { cleanText: text, taggedDb, outputCols };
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

export interface InlineCaseSpec {
  alias: string;
  desc: string;
}

const IGNORED_FUNC_AND_TABLES = new Set([
  "count", "sum", "avg", "min", "max", "concat", "coalesce", "nullif", "ifnull",
  "round", "substr", "substring", "datediff", "date_format", "upper", "lower",
  "case", "when", "if", "char_length", "length", "cast", "year", "month", "day",
  "takes", "student", "instructor", "course", "department", "section", "teaches",
  "classroom", "advisor", "prereq", "film", "customer", "rental", "payment",
  "inventory", "actor", "category", "store", "staff", "address", "city", "country",
]);

/**
 * Extracts inline column definitions like:
 *   a_count (เกรดขึ้นต้นด้วย A), b_count (ขึ้นต้นด้วย B) และ no_grade (ยังไม่มีเกรด)
 */
export function extractInlineCaseSpecs(text: string): InlineCaseSpec[] {
  const specs: InlineCaseSpec[] = [];
  const seen = new Set<string>();
  const re = /\b([a-zA-Z_][a-zA-Z0-9_]{1,35})\s*\(([^()]{1,90})\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const alias = m[1];
    const desc = m[2].trim();
    const aliasLower = alias.toLowerCase();
    if (IGNORED_FUNC_AND_TABLES.has(aliasLower)) continue;
    if (seen.has(aliasLower)) continue;
    seen.add(aliasLower);
    specs.push({ alias, desc });
  }
  return specs;
}

type CondColType = "grade" | "semester" | "rating" | "number" | "return_date" | "active" | "date";

interface ConditionContext {
  col: string;
  colType: CondColType;
  joinGuardCol?: string;
}

function compileCaseCondition(spec: InlineCaseSpec, ctx: ConditionContext): string | null {
  const desc = spec.desc.trim();
  const dLower = desc.toLowerCase();
  const aLower = spec.alias.toLowerCase();

  // 1. NULL / Missing checks
  if (
    hasKw(dLower, [
      "ยังไม่มีเกรด",
      "ไม่มีเกรด",
      "ยังไม่คืน",
      "ยังไม่ได้คืน",
      "เป็น null",
      "is null",
      "no grade",
      "not returned",
      "unreturned",
      "missing",
      "null",
      "ไม่มีค่า",
      "ว่าง",
    ]) ||
    (!desc && hasKw(aLower, ["no_grade", "null_grade", "not_returned", "unreturned"]))
  ) {
    if (ctx.joinGuardCol) {
      return `${ctx.joinGuardCol} IS NOT NULL AND ${ctx.col} IS NULL`;
    }
    return `${ctx.col} IS NULL`;
  }

  // 2. NOT NULL / Present checks (returned, has grade)
  if (
    hasKw(dLower, ["คืนแล้ว", "มีเกรด", "ไม่เป็น null", "is not null", "returned", "has grade"]) &&
    !hasKw(dLower, ["ยังไม่คืน", "ยังไม่มี", "not returned", "unreturned"])
  ) {
    return `${ctx.col} IS NOT NULL`;
  }

  // 3. Prefix / Suffix / Contains LIKE checks (e.g. "เกรดขึ้นต้นด้วย A", "ขึ้นต้นด้วย B", "starts with A")
  const prefixM = desc.match(
    /(?:ขึ้นต้นด้วย|starts?\s*with|begin(?:s)?\s*with|prefix)\s*['"]?([A-Za-z0-9_+-]+)['"]?/i
  );
  if (prefixM) {
    const val = ctx.colType === "grade" ? prefixM[1].toUpperCase() : prefixM[1];
    return `${ctx.col} LIKE '${val}%'`;
  }
  const suffixM = desc.match(/(?:ลงท้ายด้วย|ends?\s*with)\s*['"]?([A-Za-z0-9_+-]+)['"]?/i);
  if (suffixM) {
    return `${ctx.col} LIKE '%${suffixM[1]}'`;
  }
  const containsM = desc.match(/(?:มีคำว่า|มีตัวอักษร|contains?)\s*['"]?([A-Za-z0-9_+-]+)['"]?/i);
  if (containsM) {
    return `${ctx.col} LIKE '%${containsM[1]}%'`;
  }

  // 4. Domain-specific checks
  if (ctx.colType === "grade") {
    if (hasKw(dLower, ["ผ่าน", "pass"]) && !hasKw(dLower, ["ไม่ผ่าน", "fail"])) {
      return `${ctx.col} IS NOT NULL AND ${ctx.col} NOT LIKE 'F%'`;
    }
    if (hasKw(dLower, ["ไม่ผ่าน", "ตก", "fail"])) {
      return `${ctx.col} LIKE 'F%'`;
    }
    const exactPlusMinus = desc.match(/(?:เกรด|grade)?\s*(?:=|is|เป็น)?\s*['"]?([ABCDF][+-])['"]?/i);
    if (exactPlusMinus) {
      return `${ctx.col} = '${exactPlusMinus[1].toUpperCase()}'`;
    }
    const singleLetter =
      desc.match(/(?:เกรด|grade)\s*(?:=|is|เป็น)?\s*['"]?([ABCDF])['"]?(?![a-zA-Z+-])/i) ||
      desc.match(/^['"]?([ABCDF])['"]?$/i);
    if (singleLetter) {
      const g = singleLetter[1].toUpperCase();
      return hasKw(dLower, ["เท่ากับ", "=", "ตรงตัว", "exact"])
        ? `${ctx.col} = '${g}'`
        : `${ctx.col} LIKE '${g}%'`;
    }
    const aliasGrade = aLower.match(/^([abcdf])_(?:count|cnt|grade|grades)$/);
    if (aliasGrade) return `${ctx.col} LIKE '${aliasGrade[1].toUpperCase()}%'`;
  }

  if (ctx.colType === "rating") {
    const ratings = [...new Set([...desc.matchAll(/\b(PG-13|NC-17|PG|G|R)\b/gi)].map((x) => x[1].toUpperCase()))];
    if (ratings.length === 1) return `${ctx.col} = '${ratings[0]}'`;
    if (ratings.length >= 2) return `${ctx.col} IN (${ratings.map((r) => `'${r}'`).join(", ")})`;
    if (aLower.includes("pg_13") || aLower.includes("pg13")) return `${ctx.col} = 'PG-13'`;
    if (aLower.includes("nc_17") || aLower.includes("nc17")) return `${ctx.col} = 'NC-17'`;
    if (/^pg(?:_|$)/.test(aLower)) return `${ctx.col} = 'PG'`;
    if (/^g(?:_|$)/.test(aLower)) return `${ctx.col} = 'G'`;
    if (/^r(?:_|$)/.test(aLower)) return `${ctx.col} = 'R'`;
  }

  if (ctx.colType === "semester") {
    const semM = desc.match(/\b(fall|spring|summer|winter)\b/i) || aLower.match(/(fall|spring|summer|winter)/i);
    if (semM) {
      const sem = semM[1][0].toUpperCase() + semM[1].slice(1).toLowerCase();
      return `${ctx.col} = '${sem}'`;
    }
  }

  if (ctx.colType === "active") {
    if (hasKw(dLower, ["ไม่ใช้งาน", "inactive", "ปิดใช้งาน", "= 0", "0"]) || aLower.includes("inactive")) {
      return `${ctx.col} = 0`;
    }
    if (hasKw(dLower, ["ใช้งาน", "active", "= 1", "1"]) || aLower.includes("active")) {
      return `${ctx.col} = 1`;
    }
  }

  if (ctx.colType === "date") {
    const dr = extractDateRange(desc);
    if (dr) {
      return `${ctx.col} >= '${dr.start}' AND ${ctx.col} ${dr.endOp} '${dr.end}'`;
    }
  }

  // 5. Numeric range / comparison checks
  // Range: "60 ถึง 120", "2 แต่ไม่ถึง 5", "between 2 and 5", "60-120", ">= 2 and < 5"
  const exprRange = desc.match(/(>=|>)\s*(\d+(?:\.\d+)?)\s*(?:and|และ|&)\s*(<=|<)\s*(\d+(?:\.\d+)?)/i);
  if (exprRange) {
    return `${ctx.col} ${exprRange[1]} ${exprRange[2]} AND ${ctx.col} ${exprRange[3]} ${exprRange[4]}`;
  }
  const rangeM = desc.match(
    /(?:ระหว่าง|ตั้งแต่|between|from)?\s*(\d+(?:\.\d+)?)\s*(?:นาที|บาท|ดอลลาร์|หน่วยกิต|ที่นั่ง)?\s*(?:แต่ไม่ถึง|ไม่ถึง|ถึง|-|to|and)\s*(\d+(?:\.\d+)?)/i
  );
  if (rangeM) {
    const exclusiveUpper = dLower.includes("แต่ไม่ถึง") || dLower.includes("ไม่ถึง");
    return exclusiveUpper
      ? `${ctx.col} >= ${rangeM[1]} AND ${ctx.col} < ${rangeM[2]}`
      : `${ctx.col} BETWEEN ${rangeM[1]} AND ${rangeM[2]}`;
  }

  const gteM = desc.match(/(?:>=|ตั้งแต่|อย่างน้อย|มากกว่าหรือเท่ากับ|at least)\s*(\d+(?:\.\d+)?)/i) ||
    desc.match(/(\d+(?:\.\d+)?)\s*(?:นาที|บาท|ดอลลาร์|หน่วยกิต|ที่นั่ง)?\s*(?:ขึ้นไป|or more)/i);
  if (gteM) return `${ctx.col} >= ${gteM[1]}`;

  const lteM = desc.match(/(?:<=|ไม่เกิน|น้อยกว่าหรือเท่ากับ|at most)\s*(\d+(?:\.\d+)?)/i);
  if (lteM) return `${ctx.col} <= ${lteM[1]}`;

  const gtM = desc.match(/(?:>|มากกว่า|เกิน|สูงกว่า|over|more than|greater than|above)\s*(\d+(?:\.\d+)?)/i);
  if (gtM) return `${ctx.col} > ${gtM[1]}`;

  const ltM = desc.match(/(?:<|น้อยกว่า|ต่ำกว่า|under|less than|below)\s*(\d+(?:\.\d+)?)/i);
  if (ltM) return `${ctx.col} < ${ltM[1]}`;

  const eqM = desc.match(/(?:=|เท่ากับ|equals?)\s*(\d+(?:\.\d+)?)/i);
  if (eqM) return `${ctx.col} = ${eqM[1]}`;

  return null;
}

function buildCaseAggExpr(
  cond: string,
  alias: string,
  sumValueExpr?: string
): string {
  if (sumValueExpr) {
    return `ROUND(SUM(CASE WHEN ${cond} THEN ${sumValueExpr} ELSE 0 END), 2) AS ${alias}`;
  }
  return `SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END) AS ${alias}`;
}

export function tryConditionalAggregation(
  dbId: DatabaseId,
  rawQuestion: string,
  lang: "th" | "en"
): NlToSqlResult | null {
  const meta = parsePromptMeta(rawQuestion);
  const text = meta.cleanText;
  const lower = text.toLowerCase();
  const inlineSpecs = extractInlineCaseSpecs(text);

  // Guard: Only trigger when prompt clearly asks for Conditional Aggregation / Pivot Columns
  const explicitPivotCue = hasKw(lower, [
    "แยกเป็นคอลัมน์",
    "แยกคอลัมน์",
    "เป็นคอลัมน์",
    "split into columns",
    "separate columns",
    "conditional aggregation",
    "pivot",
    "case when",
    "sum(case",
  ]);
  const hasMultipleInlineSpecs = inlineSpecs.length >= 2;
  const hasImplicitMultiBucket =
    (hasKw(lower, ["เกรด a", "ขึ้นต้นด้วย a"]) && hasKw(lower, ["เกรด b", "ขึ้นต้นด้วย b", "ยังไม่มีเกรด", "no_grade"])) ||
    (hasKw(lower, ["คืนแล้ว", "returned"]) && hasKw(lower, ["ยังไม่คืน", "not returned", "unreturned"])) ||
    (hasKw(lower, ["ใช้งานอยู่", "active"]) && hasKw(lower, ["ไม่ใช้งาน", "inactive"]) && hasKw(lower, ["จำนวน", "นับ", "count"]));

  if (!explicitPivotCue && !hasMultipleInlineSpecs && !hasImplicitMultiBucket) {
    return null;
  }

  // Avoid stealing Lab 8 single-row payment pivot or single-row rating pivot if user didn't ask for grouping AND matches exact Lab 8 wording
  const hasGroupingCue = hasKw(lower, [
    "แต่ละ",
    "แยกตาม",
    "ต่อ",
    "ราย",
    "ของทุก",
    "per ",
    "each ",
    "by ",
    "group by",
  ]);

  const warnings: string[] = [];
  if (meta.taggedDb && meta.taggedDb !== dbId) {
    warnings.push(
      lang === "th"
        ? `คำถามระบุ [${meta.taggedDb === "university" ? "University" : "Sakila"}] แต่ตอนนี้เลือกฐานข้อมูล ${dbId} อยู่ — แนะนำสลับฐานข้อมูลด้านบนให้ตรงกัน`
        : `Prompt specifies [${meta.taggedDb}] while current database is ${dbId}.`
    );
  }

  // Helper to check if user requested an extra total column via -- ผลลัพธ์:
  const totalOutCol = meta.outputCols.find((c) =>
    /^(total|total_takes|total_enrollments|total_count|total_films|total_rentals|total_payments|total_customers|total_students|total_instructors)$/i.test(
      c
    )
  );

  // ==========================================================================
  // 1. UNIVERSITY CONDITIONAL AGGREGATION (SUM(CASE WHEN ...))
  // ==========================================================================
  if (dbId === "university") {
    // 1A. TAKES — Grade or Semester Breakdown (grouped by student.dept_name / course.dept_name / student / course / semester / overall)
    if (
      hasKw(lower, ["takes", "การลงทะเบียน", "ลงทะเบียน", "เกรด", "grade", "no_grade", "a_count", "b_count"]) ||
      inlineSpecs.some((s) => hasKw(s.desc.toLowerCase() + " " + s.alias.toLowerCase(), ["เกรด", "grade", "no_grade", "a_count", "b_count"]))
    ) {
      const isSemesterPivot =
        !hasKw(lower, ["เกรด", "grade", "no_grade", "a_count", "b_count"]) &&
        hasKw(lower, ["เทอม", "ภาคเรียน", "semester", "fall", "spring"]);
      const targetCol = isSemesterPivot ? "t.semester" : "t.grade";
      const colType: CondColType = isSemesterPivot ? "semester" : "grade";

      // Determine grouping entity
      const wantAllDepts = hasKw(lower, ["ทุกภาควิชา", "แม้ไม่มี", "all departments", "left join"]);
      let groupMode: "student_dept" | "course_dept" | "student" | "course" | "semester" | "none" = "none";

      if (hasGroupingCue || meta.outputCols.some((c) => c.toLowerCase() === "dept_name")) {
        if (hasKw(lower, ["dept_name ของวิชา", "ภาควิชาของวิชา", "ภาควิชาของรายวิชา", "course.dept_name"])) {
          groupMode = "course_dept";
        } else if (
          hasKw(lower, ["dept_name", "ภาควิชา", "department"]) ||
          meta.outputCols.some((c) => c.toLowerCase() === "dept_name")
        ) {
          groupMode = "student_dept";
        } else if (hasKw(lower, ["นักศึกษาแต่ละคน", "แต่ละนักศึกษา", "each student", "per student", "by student"])) {
          groupMode = "student";
        } else if (hasKw(lower, ["แต่ละวิชา", "แต่ละรายวิชา", "each course", "per course", "by course"])) {
          groupMode = "course";
        } else if (hasKw(lower, ["แต่ละเทอม", "แต่ละปี", "by semester", "per semester", "by year"])) {
          groupMode = "semester";
        }
      }

      const useLeftJoin = wantAllDepts || groupMode === "student" || groupMode === "course";
      const ctx: ConditionContext = {
        col: targetCol,
        colType,
        joinGuardCol: useLeftJoin ? "t.course_id" : undefined,
      };

      const caseCols: string[] = [];
      const compiledLabels: string[] = [];

      if (inlineSpecs.length > 0) {
        for (const spec of inlineSpecs) {
          const cond = compileCaseCondition(spec, ctx);
          if (cond) {
            caseCols.push(buildCaseAggExpr(cond, spec.alias));
            compiledLabels.push(`${spec.alias}: ${cond}`);
          }
        }
      }

      // Smart defaults if user wrote natural Thai/English without parentheses
      if (caseCols.length === 0) {
        if (isSemesterPivot) {
          caseCols.push(
            buildCaseAggExpr("t.semester = 'Fall'", "fall_count"),
            buildCaseAggExpr("t.semester = 'Spring'", "spring_count"),
            buildCaseAggExpr("t.semester = 'Summer'", "summer_count")
          );
          compiledLabels.push("fall_count", "spring_count", "summer_count");
        } else {
          caseCols.push(
            buildCaseAggExpr("t.grade LIKE 'A%'", "a_count"),
            buildCaseAggExpr("t.grade LIKE 'B%'", "b_count"),
            buildCaseAggExpr(
              useLeftJoin ? "t.course_id IS NOT NULL AND t.grade IS NULL" : "t.grade IS NULL",
              "no_grade"
            )
          );
          compiledLabels.push("a_count: t.grade LIKE 'A%'", "b_count: t.grade LIKE 'B%'", "no_grade: t.grade IS NULL");
        }
      }

      if (totalOutCol) {
        caseCols.push(`COUNT(${useLeftJoin ? "t.course_id" : "*"}) AS ${totalOutCol}`);
      }

      let fromClause = "FROM takes AS t";
      let groupSelect: string[] = [];
      let groupByCols: string[] = [];
      let orderByCols: string[] = [];
      let tablesUsed: string[] = ["takes"];

      if (groupMode === "student_dept") {
        if (wantAllDepts) {
          fromClause =
            "FROM department AS d\nLEFT JOIN student AS s\n  ON d.dept_name = s.dept_name\nLEFT JOIN takes AS t\n  ON s.ID = t.ID";
          groupSelect = ["d.dept_name"];
          groupByCols = ["d.dept_name"];
          orderByCols = ["d.dept_name ASC"];
          tablesUsed = ["department", "student", "takes"];
        } else {
          fromClause = "FROM student AS s\nINNER JOIN takes AS t\n  ON s.ID = t.ID";
          groupSelect = ["s.dept_name"];
          groupByCols = ["s.dept_name"];
          orderByCols = ["s.dept_name ASC"];
          tablesUsed = ["student", "takes"];
        }
      } else if (groupMode === "course_dept") {
        fromClause = "FROM course AS c\nINNER JOIN takes AS t\n  ON c.course_id = t.course_id";
        groupSelect = ["c.dept_name"];
        groupByCols = ["c.dept_name"];
        orderByCols = ["c.dept_name ASC"];
        tablesUsed = ["course", "takes"];
      } else if (groupMode === "student") {
        fromClause = "FROM student AS s\nLEFT JOIN takes AS t\n  ON s.ID = t.ID";
        groupSelect = ["s.ID", "s.name", "s.dept_name"];
        groupByCols = ["s.ID", "s.name", "s.dept_name"];
        orderByCols = ["s.name ASC"];
        tablesUsed = ["student", "takes"];
      } else if (groupMode === "course") {
        fromClause = "FROM course AS c\nLEFT JOIN takes AS t\n  ON c.course_id = t.course_id";
        groupSelect = ["c.course_id", "c.title"];
        groupByCols = ["c.course_id", "c.title"];
        orderByCols = ["c.course_id ASC"];
        tablesUsed = ["course", "takes"];
      } else if (groupMode === "semester") {
        groupSelect = ["t.year", "t.semester"];
        groupByCols = ["t.year", "t.semester"];
        orderByCols = ["t.year ASC", "t.semester ASC"];
      }

      const yearM = text.match(/\b(200\d|201\d)\b/);
      const whereClause = yearM ? `\nWHERE t.year = ${yearM[1]}` : "";
      const selectCols = [...groupSelect, ...caseCols];
      const groupByClause = groupByCols.length ? `\nGROUP BY ${groupByCols.join(", ")}` : "";
      const orderByClause = orderByCols.length ? `\nORDER BY ${orderByCols.join(", ")}` : "";

      const sql = `SELECT\n  ${selectCols.join(",\n  ")}\n${fromClause}${whereClause}${groupByClause}${orderByClause};`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ Conditional Aggregation ด้วย SUM(CASE WHEN ... THEN 1 ELSE 0 END) แยกนับแต่ละเงื่อนไขเป็นคอลัมน์ (${compiledLabels.join(", ")})${
                groupByCols.length ? ` จัดกลุ่มตาม ${groupByCols.join(", ")}` : ""
              }`
            : `Uses Conditional Aggregation with SUM(CASE WHEN ... THEN 1 ELSE 0 END) to pivot counts into columns${
                groupByCols.length ? ` grouped by ${groupByCols.join(", ")}` : ""
              }.`,
        tablesUsed,
        warnings,
        parseTrace: {
          language: lang,
          intent: groupByCols.length
            ? "Conditional Aggregation (GROUP BY + SUM CASE)"
            : "Conditional Aggregation (SUM CASE Pivot)",
          matchedEntities: [...tablesUsed, ...compiledLabels],
          joinPath: tablesUsed,
          filters: yearM ? [`t.year = ${yearM[1]}`] : [],
          aggregations: caseCols.map((c) => c.split(" AS ").pop() || c),
          groupBy: groupByCols,
          orderBy: orderByCols,
          limit: null,
        },
      };
    }

    // 1B. SECTION — Semester Pivot by dept_name / building / year
    if (hasKw(lower, ["section", "sections", "เซคชั่น", "เปิดสอน"]) && hasKw(lower, ["fall", "spring", "summer", "winter", "เทอม", "ภาคเรียน", "semester"])) {
      const ctx: ConditionContext = { col: "sec.semester", colType: "semester" };
      const caseCols = inlineSpecs
        .map((s) => {
          const cond = compileCaseCondition(s, ctx);
          return cond ? buildCaseAggExpr(cond, s.alias) : null;
        })
        .filter((x): x is string => Boolean(x));

      if (caseCols.length === 0) {
        caseCols.push(
          buildCaseAggExpr("sec.semester = 'Fall'", "fall_count"),
          buildCaseAggExpr("sec.semester = 'Spring'", "spring_count"),
          buildCaseAggExpr("sec.semester = 'Summer'", "summer_count")
        );
      }

      const byBuilding = hasKw(lower, ["อาคาร", "ตึก", "building"]);
      const byYear = hasKw(lower, ["แต่ละปี", "แยกตามปี", "by year", "per year"]);
      const fromClause = byBuilding || byYear
        ? "FROM section AS sec"
        : "FROM course AS c\nINNER JOIN section AS sec\n  ON c.course_id = sec.course_id";
      const groupCol = byBuilding ? "sec.building" : byYear ? "sec.year" : "c.dept_name";
      const tablesUsed = byBuilding || byYear ? ["section"] : ["course", "section"];

      const sql = `SELECT\n  ${groupCol},\n  ${caseCols.join(",\n  ")}\n${fromClause}\nGROUP BY ${groupCol}\nORDER BY ${groupCol} ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ SUM(CASE WHEN sec.semester = ... THEN 1 ELSE 0 END) แยกนับจำนวนเซคชั่นแต่ละเทอมเป็นคอลัมน์ตาม ${groupCol}`
            : `Pivots section counts per semester into columns grouped by ${groupCol} using SUM(CASE WHEN ...).`,
        tablesUsed,
        warnings,
        parseTrace: {
          language: lang,
          intent: "Conditional Aggregation (GROUP BY + SUM CASE)",
          matchedEntities: tablesUsed,
          joinPath: tablesUsed,
          filters: [],
          aggregations: caseCols,
          groupBy: [groupCol],
          orderBy: [`${groupCol} ASC`],
          limit: null,
        },
      };
    }

    // 1C. INSTRUCTOR (Salary Tiers) or STUDENT (Credit Tiers) or CLASSROOM (Capacity Tiers)
    if (hasKw(lower, ["อาจารย์", "instructor", "instructors", "เงินเดือน", "salary"])) {
      const ctx: ConditionContext = { col: "i.salary", colType: "number" };
      const caseCols = inlineSpecs
        .map((s) => {
          const cond = compileCaseCondition(s, ctx);
          return cond ? buildCaseAggExpr(cond, s.alias) : null;
        })
        .filter((x): x is string => Boolean(x));

      if (caseCols.length === 0) {
        caseCols.push(
          buildCaseAggExpr("i.salary >= 80000", "high_salary"),
          buildCaseAggExpr("i.salary >= 60000 AND i.salary < 80000", "mid_salary"),
          buildCaseAggExpr("i.salary < 60000", "low_salary")
        );
      }
      const groupByDept = hasGroupingCue && hasKw(lower, ["ภาควิชา", "dept_name", "department"]);
      const selectCols = [...(groupByDept ? ["i.dept_name"] : []), ...caseCols];
      const sql = `SELECT\n  ${selectCols.join(",\n  ")}\nFROM instructor AS i${
        groupByDept ? "\nGROUP BY i.dept_name\nORDER BY i.dept_name ASC" : ""
      };`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ SUM(CASE WHEN i.salary ... THEN 1 ELSE 0 END) แยกนับจำนวนอาจารย์ตามช่วงเงินเดือนเป็นคอลัมน์${groupByDept ? " แยกตามภาควิชา" : ""}`
            : `Uses conditional aggregation on instructor.salary to count instructors per salary bracket.`,
        tablesUsed: ["instructor"],
        warnings,
        parseTrace: {
          language: lang,
          intent: "Conditional Aggregation (SUM CASE)",
          matchedEntities: ["instructor.salary"],
          joinPath: ["instructor"],
          filters: [],
          aggregations: caseCols,
          groupBy: groupByDept ? ["i.dept_name"] : [],
          orderBy: groupByDept ? ["i.dept_name ASC"] : [],
          limit: null,
        },
      };
    }

    if (hasKw(lower, ["นักศึกษา", "student", "students", "หน่วยกิต", "tot_cred"])) {
      const ctx: ConditionContext = { col: "s.tot_cred", colType: "number" };
      const caseCols = inlineSpecs
        .map((s) => {
          const cond = compileCaseCondition(s, ctx);
          return cond ? buildCaseAggExpr(cond, s.alias) : null;
        })
        .filter((x): x is string => Boolean(x));

      if (caseCols.length === 0) {
        caseCols.push(
          buildCaseAggExpr("s.tot_cred >= 90", "senior_count"),
          buildCaseAggExpr("s.tot_cred >= 50 AND s.tot_cred < 90", "junior_count"),
          buildCaseAggExpr("s.tot_cred < 50", "freshman_count")
        );
      }
      const groupByDept = hasGroupingCue && hasKw(lower, ["ภาควิชา", "dept_name", "department"]);
      const selectCols = [...(groupByDept ? ["s.dept_name"] : []), ...caseCols];
      const sql = `SELECT\n  ${selectCols.join(",\n  ")}\nFROM student AS s${
        groupByDept ? "\nGROUP BY s.dept_name\nORDER BY s.dept_name ASC" : ""
      };`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ SUM(CASE WHEN s.tot_cred ... THEN 1 ELSE 0 END) แยกนับจำนวนนักศึกษาตามช่วงหน่วยกิตสะสมเป็นคอลัมน์${groupByDept ? " แยกตามภาควิชา" : ""}`
            : `Uses conditional aggregation on student.tot_cred to count students per credit bracket.`,
        tablesUsed: ["student"],
        warnings,
        parseTrace: {
          language: lang,
          intent: "Conditional Aggregation (SUM CASE)",
          matchedEntities: ["student.tot_cred"],
          joinPath: ["student"],
          filters: [],
          aggregations: caseCols,
          groupBy: groupByDept ? ["s.dept_name"] : [],
          orderBy: groupByDept ? ["s.dept_name ASC"] : [],
          limit: null,
        },
      };
    }
  }

  // ==========================================================================
  // 2. SAKILA CONDITIONAL AGGREGATION (SUM(CASE WHEN ...))
  // ==========================================================================
  if (dbId === "sakila") {
    // 2A. RENTAL — Return Status (returned vs unreturned) or Quarter/Month Pivot
    if (
      hasKw(lower, ["เช่า", "rental", "rentals"]) &&
      (hasKw(lower, ["คืนแล้ว", "ยังไม่คืน", "return_date", "returned", "unreturned", "not returned"]) ||
        inlineSpecs.some((s) => hasKw(s.desc.toLowerCase() + " " + s.alias.toLowerCase(), ["คืน", "return", "q1", "q2", "q3", "q4", "ไตรมาส"])))
    ) {
      const isDatePivot = inlineSpecs.some((s) => hasKw(s.desc.toLowerCase(), ["q1", "q2", "q3", "q4", "ไตรมาส", "2005", "2006"]));
      const ctx: ConditionContext = isDatePivot
        ? { col: "r.rental_date", colType: "date" }
        : { col: "r.return_date", colType: "return_date" };

      const caseCols = inlineSpecs
        .map((s) => {
          const cond = compileCaseCondition(s, ctx);
          return cond ? buildCaseAggExpr(cond, s.alias) : null;
        })
        .filter((x): x is string => Boolean(x));

      if (caseCols.length === 0) {
        caseCols.push(
          buildCaseAggExpr("r.return_date IS NOT NULL", "returned_count"),
          buildCaseAggExpr("r.return_date IS NULL", "unreturned_count")
        );
      }
      if (totalOutCol) caseCols.push(`COUNT(r.rental_id) AS ${totalOutCol}`);

      let fromClause = "FROM rental AS r";
      let groupSelect: string[] = [];
      let groupByCols: string[] = [];
      let orderByCols: string[] = [];
      let tablesUsed: string[] = ["rental"];

      if (hasGroupingCue) {
        if (hasKw(lower, ["สาขา", "store"])) {
          fromClause = "FROM rental AS r\nINNER JOIN inventory AS i\n  ON r.inventory_id = i.inventory_id";
          groupSelect = ["i.store_id"];
          groupByCols = ["i.store_id"];
          orderByCols = ["i.store_id ASC"];
          tablesUsed = ["rental", "inventory"];
        } else if (hasKw(lower, ["หมวดหมู่", "ประเภท", "category"])) {
          fromClause =
            "FROM rental AS r\nINNER JOIN inventory AS i\n  ON r.inventory_id = i.inventory_id\nINNER JOIN film_category AS fc\n  ON i.film_id = fc.film_id\nINNER JOIN category AS c\n  ON fc.category_id = c.category_id";
          groupSelect = ["c.name AS category"];
          groupByCols = ["c.category_id", "c.name"];
          orderByCols = ["c.name ASC"];
          tablesUsed = ["rental", "inventory", "film_category", "category"];
        } else if (hasKw(lower, ["พนักงาน", "staff"])) {
          fromClause = "FROM rental AS r\nINNER JOIN staff AS s\n  ON r.staff_id = s.staff_id";
          groupSelect = ["s.staff_id", "CONCAT(s.first_name, ' ', s.last_name) AS staff_name"];
          groupByCols = ["s.staff_id", "s.first_name", "s.last_name"];
          orderByCols = ["s.staff_id ASC"];
          tablesUsed = ["rental", "staff"];
        } else if (hasKw(lower, ["ลูกค้า", "customer"])) {
          fromClause = "FROM rental AS r\nINNER JOIN customer AS c\n  ON r.customer_id = c.customer_id";
          groupSelect = ["c.customer_id", "CONCAT(c.first_name, ' ', c.last_name) AS full_name"];
          groupByCols = ["c.customer_id", "c.first_name", "c.last_name"];
          orderByCols = ["c.customer_id ASC"];
          tablesUsed = ["rental", "customer"];
        }
      }

      const selectCols = [...groupSelect, ...caseCols];
      const sql = `SELECT\n  ${selectCols.join(",\n  ")}\n${fromClause}${
        groupByCols.length ? `\nGROUP BY ${groupByCols.join(", ")}` : ""
      }${orderByCols.length ? `\nORDER BY ${orderByCols.join(", ")}` : ""};`;

      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ Conditional Aggregation ด้วย SUM(CASE WHEN ... THEN 1 ELSE 0 END) แยกนับรายการเช่าเป็นคอลัมน์${
                groupByCols.length ? ` จัดกลุ่มตาม ${groupByCols.join(", ")}` : ""
              }`
            : `Pivots rental counts into columns using SUM(CASE WHEN ... THEN 1 ELSE 0 END).`,
        tablesUsed,
        warnings,
        parseTrace: {
          language: lang,
          intent: groupByCols.length
            ? "Conditional Aggregation (GROUP BY + SUM CASE)"
            : "Conditional Aggregation (SUM CASE)",
          matchedEntities: tablesUsed,
          joinPath: tablesUsed,
          filters: [],
          aggregations: caseCols,
          groupBy: groupByCols,
          orderBy: orderByCols,
          limit: null,
        },
      };
    }

    // 2B. CUSTOMER — Active vs Inactive Pivot (grouped by store_id / country / overall)
    if (
      hasKw(lower, ["ลูกค้า", "customer", "customers"]) &&
      hasKw(lower, ["active", "inactive", "ใช้งานอยู่", "ไม่ใช้งาน"])
    ) {
      const ctx: ConditionContext = { col: "c.active", colType: "active" };
      const caseCols = inlineSpecs
        .map((s) => {
          const cond = compileCaseCondition(s, ctx);
          return cond ? buildCaseAggExpr(cond, s.alias) : null;
        })
        .filter((x): x is string => Boolean(x));

      if (caseCols.length === 0) {
        caseCols.push(
          buildCaseAggExpr("c.active = 1", "active_count"),
          buildCaseAggExpr("c.active = 0", "inactive_count")
        );
      }
      if (totalOutCol) caseCols.push(`COUNT(c.customer_id) AS ${totalOutCol}`);

      const byCountry = hasGroupingCue && hasKw(lower, ["ประเทศ", "country"]);
      const byStore = hasGroupingCue && hasKw(lower, ["สาขา", "store"]);
      let fromClause = "FROM customer AS c";
      let groupSelect: string[] = [];
      let groupByCols: string[] = [];
      let orderByCols: string[] = [];
      let tablesUsed: string[] = ["customer"];

      if (byCountry) {
        fromClause =
          "FROM customer AS c\nINNER JOIN address AS a ON c.address_id = a.address_id\nINNER JOIN city AS ci ON a.city_id = ci.city_id\nINNER JOIN country AS co ON ci.country_id = co.country_id";
        groupSelect = ["co.country"];
        groupByCols = ["co.country"];
        orderByCols = ["co.country ASC"];
        tablesUsed = ["customer", "address", "city", "country"];
      } else if (byStore) {
        groupSelect = ["c.store_id"];
        groupByCols = ["c.store_id"];
        orderByCols = ["c.store_id ASC"];
      }

      const selectCols = [...groupSelect, ...caseCols];
      const sql = `SELECT\n  ${selectCols.join(",\n  ")}\n${fromClause}${
        groupByCols.length ? `\nGROUP BY ${groupByCols.join(", ")}` : ""
      }${orderByCols.length ? `\nORDER BY ${orderByCols.join(", ")}` : ""};`;

      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ SUM(CASE WHEN c.active = ... THEN 1 ELSE 0 END) แยกนับลูกค้าที่ใช้งานและไม่ใช้งานเป็นคอลัมน์${
                groupByCols.length ? ` ตาม ${groupByCols.join(", ")}` : ""
              }`
            : `Pivots active and inactive customer counts into columns using SUM(CASE WHEN ...).`,
        tablesUsed,
        warnings,
        parseTrace: {
          language: lang,
          intent: groupByCols.length
            ? "Conditional Aggregation (GROUP BY + SUM CASE)"
            : "Conditional Aggregation (SUM CASE)",
          matchedEntities: tablesUsed,
          joinPath: tablesUsed,
          filters: [],
          aggregations: caseCols,
          groupBy: groupByCols,
          orderBy: orderByCols,
          limit: null,
        },
      };
    }

    // 2C. FILM — Rating or Length or Rental Rate Pivot (grouped by category / language / rating / overall)
    if (
      hasKw(lower, ["ภาพยนตร์", "หนัง", "film", "films"]) &&
      (hasGroupingCue || inlineSpecs.length >= 2)
    ) {
      const isLength = hasKw(lower, ["ความยาว", "นาที", "length", "short", "medium", "long"]);
      const isRate = !isLength && hasKw(lower, ["ค่าเช่า", "ราคาเช่า", "rental_rate", "rate"]);
      const col = isLength ? "f.length" : isRate ? "f.rental_rate" : "f.rating";
      const colType: CondColType = isLength || isRate ? "number" : "rating";

      const caseCols = inlineSpecs
        .map((s) => {
          const cond = compileCaseCondition(s, { col, colType });
          return cond ? buildCaseAggExpr(cond, s.alias) : null;
        })
        .filter((x): x is string => Boolean(x));

      if (caseCols.length === 0) {
        if (isLength) {
          caseCols.push(
            buildCaseAggExpr("f.length < 60", "short_count"),
            buildCaseAggExpr("f.length >= 60 AND f.length <= 120", "medium_count"),
            buildCaseAggExpr("f.length > 120", "long_count")
          );
        } else {
          caseCols.push(
            buildCaseAggExpr("f.rating = 'G'", "G"),
            buildCaseAggExpr("f.rating = 'PG'", "PG"),
            buildCaseAggExpr("f.rating = 'PG-13'", "PG_13"),
            buildCaseAggExpr("f.rating = 'R'", "R"),
            buildCaseAggExpr("f.rating = 'NC-17'", "NC_17")
          );
        }
      }
      if (totalOutCol) caseCols.push(`COUNT(f.film_id) AS ${totalOutCol}`);

      const byCategory = hasGroupingCue && hasKw(lower, ["หมวดหมู่", "ประเภท", "category"]);
      const byRating = !byCategory && hasGroupingCue && isLength && hasKw(lower, ["เรท", "เรต", "rating"]);

      let fromClause = "FROM film AS f";
      let groupSelect: string[] = [];
      let groupByCols: string[] = [];
      let orderByCols: string[] = [];
      let tablesUsed: string[] = ["film"];

      if (byCategory) {
        fromClause =
          "FROM category AS c\nINNER JOIN film_category AS fc\n  ON c.category_id = fc.category_id\nINNER JOIN film AS f\n  ON fc.film_id = f.film_id";
        groupSelect = ["c.name AS category"];
        groupByCols = ["c.category_id", "c.name"];
        orderByCols = ["c.name ASC"];
        tablesUsed = ["category", "film_category", "film"];
      } else if (byRating) {
        groupSelect = ["f.rating"];
        groupByCols = ["f.rating"];
        orderByCols = ["f.rating ASC"];
      }

      const selectCols = [...groupSelect, ...caseCols];
      const sql = `SELECT\n  ${selectCols.join(",\n  ")}\n${fromClause}${
        groupByCols.length ? `\nGROUP BY ${groupByCols.join(", ")}` : ""
      }${orderByCols.length ? `\nORDER BY ${orderByCols.join(", ")}` : ""};`;

      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ Conditional Aggregation ด้วย SUM(CASE WHEN ${col} ... THEN 1 ELSE 0 END) แยกนับภาพยนตร์เป็นคอลัมน์${
                groupByCols.length ? ` จัดกลุ่มตาม ${groupByCols.join(", ")}` : ""
              }`
            : `Pivots film counts into columns using SUM(CASE WHEN ${col} ... THEN 1 ELSE 0 END).`,
        tablesUsed,
        warnings,
        parseTrace: {
          language: lang,
          intent: groupByCols.length
            ? "Conditional Aggregation (GROUP BY + SUM CASE)"
            : "Conditional Aggregation (SUM CASE)",
          matchedEntities: tablesUsed,
          joinPath: tablesUsed,
          filters: [],
          aggregations: caseCols,
          groupBy: groupByCols,
          orderBy: orderByCols,
          limit: null,
        },
      };
    }

    // 2D. PAYMENT — Amount Buckets or Date/Quarter Pivot (grouped by staff / store / customer / overall)
    if (
      hasKw(lower, ["ชำระเงิน", "payment", "payments", "ยอดเงิน", "amount", "รายได้", "revenue"]) &&
      (hasGroupingCue || inlineSpecs.length >= 2)
    ) {
      const isDatePivot = inlineSpecs.some((s) => hasKw(s.desc.toLowerCase(), ["q1", "q2", "q3", "q4", "ไตรมาส", "2005", "2006"]));
      const sumMoney = hasKw(lower, ["ยอดรวม", "รายได้รวม", "ยอดขาย", "sum", "revenue", "total amount"]);
      const ctx: ConditionContext = isDatePivot
        ? { col: "p.payment_date", colType: "date" }
        : { col: "p.amount", colType: "number" };

      const caseCols = inlineSpecs
        .map((s) => {
          const cond = compileCaseCondition(s, ctx);
          return cond ? buildCaseAggExpr(cond, s.alias, sumMoney ? "p.amount" : undefined) : null;
        })
        .filter((x): x is string => Boolean(x));

      if (caseCols.length === 0) {
        caseCols.push(
          buildCaseAggExpr("p.amount < 2.00", "under_2"),
          buildCaseAggExpr("p.amount >= 2.00 AND p.amount < 5.00", "from_2_to_5"),
          buildCaseAggExpr("p.amount >= 5.00 AND p.amount < 8.00", "from_5_to_8"),
          buildCaseAggExpr("p.amount >= 8.00", "over_8")
        );
      }

      let fromClause = "FROM payment AS p";
      let groupSelect: string[] = [];
      let groupByCols: string[] = [];
      let orderByCols: string[] = [];
      let tablesUsed: string[] = ["payment"];

      if (hasGroupingCue) {
        if (hasKw(lower, ["พนักงาน", "staff"])) {
          fromClause = "FROM payment AS p\nINNER JOIN staff AS s\n  ON p.staff_id = s.staff_id";
          groupSelect = ["s.staff_id", "CONCAT(s.first_name, ' ', s.last_name) AS staff_name"];
          groupByCols = ["s.staff_id", "s.first_name", "s.last_name"];
          orderByCols = ["s.staff_id ASC"];
          tablesUsed = ["payment", "staff"];
        } else if (hasKw(lower, ["สาขา", "store"])) {
          fromClause = "FROM payment AS p\nINNER JOIN staff AS s\n  ON p.staff_id = s.staff_id";
          groupSelect = ["s.store_id"];
          groupByCols = ["s.store_id"];
          orderByCols = ["s.store_id ASC"];
          tablesUsed = ["payment", "staff"];
        } else if (hasKw(lower, ["ลูกค้า", "customer"])) {
          fromClause = "FROM payment AS p\nINNER JOIN customer AS c\n  ON p.customer_id = c.customer_id";
          groupSelect = ["c.customer_id", "CONCAT(c.first_name, ' ', c.last_name) AS full_name"];
          groupByCols = ["c.customer_id", "c.first_name", "c.last_name"];
          orderByCols = ["c.customer_id ASC"];
          tablesUsed = ["payment", "customer"];
        }
      }

      const selectCols = [...groupSelect, ...caseCols];
      const sql = `SELECT\n  ${selectCols.join(",\n  ")}\n${fromClause}${
        groupByCols.length ? `\nGROUP BY ${groupByCols.join(", ")}` : ""
      }${orderByCols.length ? `\nORDER BY ${orderByCols.join(", ")}` : ""};`;

      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ใช้ Conditional Aggregation ด้วย SUM(CASE WHEN ... THEN ${sumMoney ? "p.amount" : "1"} ELSE 0 END) แยกสรุปยอดชำระเงินเป็นคอลัมน์${
                groupByCols.length ? ` ตาม ${groupByCols.join(", ")}` : ""
              }`
            : `Uses Conditional Aggregation with SUM(CASE WHEN ...) to pivot payment metrics into columns.`,
        tablesUsed,
        warnings,
        parseTrace: {
          language: lang,
          intent: groupByCols.length
            ? "Conditional Aggregation (GROUP BY + SUM CASE)"
            : "Conditional Aggregation (SUM CASE)",
          matchedEntities: tablesUsed,
          joinPath: tablesUsed,
          filters: [],
          aggregations: caseCols,
          groupBy: groupByCols,
          orderBy: orderByCols,
          limit: null,
        },
      };
    }
  }

  return null;
}
