import rawSchemas from "./database-schemas.generated.json";

export type DatabaseId = "sakila" | "university";

export interface ColumnMeta {
  name: string;
  type: string;
  notNull: boolean;
  pk: boolean;
  defaultValue: string | null;
}

export interface ForeignKeyMeta {
  from: string;
  table: string;
  to: string;
}

export interface TableMeta {
  name: string;
  type: "table" | "view";
  rowCount: number;
  columns: ColumnMeta[];
  foreignKeys: ForeignKeyMeta[];
  sampleRows: Record<string, unknown>[];
}

export interface DatabaseMeta {
  id: DatabaseId;
  label: string;
  description: string;
  fileUrl: string;
  sizeBytes: number;
  tables: TableMeta[];
  views: TableMeta[];
}

export const DATABASES: Record<DatabaseId, DatabaseMeta> =
  rawSchemas.databases as Record<DatabaseId, DatabaseMeta>;

export interface ExamplePrompt {
  label: string;
  question: string;
  lang: "TH" | "EN";
  level: "Basic" | "JOIN" | "Aggregate" | "Subquery";
}

export const EXAMPLE_PROMPTS: Record<DatabaseId, ExamplePrompt[]> = {
  sakila: [
    {
      label: "รายงานการเช่าปี 2005 (LEFT JOIN + แรก/ล่าสุด)",
      question:
        "จงเขียน SQL แสดงรายงานการเช่าภาพยนตร์ของลูกค้าทุกคน โดยมีเงื่อนไขดังนี้\n- รวมชื่อและนามสกุลเป็น full_name\n- แสดงจำนวนครั้งที่เช่าในปี 2005\n- แสดงวันที่เช่าครั้งแรกและครั้งล่าสุดในปีดังกล่าว\n- ลูกค้าที่ไม่เคยเช่าในปีดังกล่าวต้องแสดงด้วย\n- เรียงจากจำนวนครั้งที่เช่ามากที่สุดไปน้อยที่สุด\n- หากจำนวนเท่ากัน ให้เรียงตามชื่อ",
      lang: "TH",
      level: "Aggregate",
    },
    {
      label: "หมวดหมู่หนังที่ทำรายได้สูงสุด",
      question: "หาหมวดหมู่ภาพยนตร์ (category) ที่มียอดรายได้จากการเช่ามากที่สุด เรียงจากมากไปน้อย",
      lang: "TH",
      level: "JOIN",
    },
    {
      label: "Lab 8: แบ่งระดับยอดชำระเงิน (CASE)",
      question: "Write a query to display payment_id, customer_id, amount, and a new column named payment_level using searched CASE",
      lang: "EN",
      level: "Basic",
    },
    {
      label: "Lab 8: Pivot จำนวนชำระเงิน 4 ช่วงในแถวเดียว",
      question: "Write a query that returns one row with under_2 | from_2_to_5 | from_5_to_8 | over_8 using conditional aggregation",
      lang: "EN",
      level: "Aggregate",
    },
    {
      label: "Lab 10: Multiple CTE ลูกค้าจ่ายเกินค่าเฉลี่ยปี 2005",
      question: "Find customers whose total payments in 2005 exceed the average total payment in 2005",
      lang: "EN",
      level: "Subquery",
    },
    {
      label: "Lab 5: ลูกค้าที่เช่าอย่างน้อย 40 เรื่อง (HAVING)",
      question: "List the customers who have rented at least 40 films",
      lang: "EN",
      level: "Aggregate",
    },
  ],
  university: [
    {
      label: "Lab 7: อาจารย์เงินเดือนสูงสุด (Subquery)",
      question: "Find all instructors earning the highest salary",
      lang: "EN",
      level: "Subquery",
    },
    {
      label: "Lab 4: ทุกภาควิชาพร้อมจำนวนอาจารย์ (รวม 0)",
      question: "Display all departments with the total number of instructors in each department including departments with no instructors",
      lang: "EN",
      level: "JOIN",
    },
    {
      label: "Lab 4: Set Operation (Fall 2009 EXCEPT Spring 2010)",
      question: "Find courses that ran in Fall 2009 but not in Spring 2010",
      lang: "EN",
      level: "Subquery",
    },
    {
      label: "Lab 10: Recursive CTE วิชาบังคับก่อนของ CS-315",
      question: "Using Recursive CTE find all prerequisites of CS-315",
      lang: "EN",
      level: "Subquery",
    },
    {
      label: "Lab 7: นักศึกษาที่เรียนกับ Einstein",
      question: "Find the IDs of all students who were taught by an instructor named Einstein",
      lang: "EN",
      level: "JOIN",
    },
    {
      label: "Lab 5: ภาควิชาที่เงินเดือนเฉลี่ย > 42000 (HAVING)",
      question: "Find the names and average salaries of all departments whose average salary is greater than 42000",
      lang: "EN",
      level: "Aggregate",
    },
  ],
};

export function buildSchemaContextForPrompt(dbId: DatabaseId): string {
  const db = DATABASES[dbId];
  const lines: string[] = [];

  lines.push(`DATABASE: ${db.label} (${db.id})`);
  lines.push(`DESCRIPTION: ${db.description}`);
  lines.push("");
  lines.push("=== TABLES ===");

  for (const t of db.tables) {
    const colDefs = t.columns.map((c) => {
      const flags: string[] = [];
      if (c.pk) flags.push("PK");
      if (c.notNull && !c.pk) flags.push("NOT NULL");
      return `${c.name} ${c.type}${flags.length ? ` [${flags.join(", ")}]` : ""}`;
    });

    lines.push(`TABLE ${t.name} (${t.rowCount} rows): ${colDefs.join(", ")}`);
    if (t.foreignKeys.length > 0) {
      const fkList = t.foreignKeys
        .map((fk) => `${fk.from} -> ${fk.table}.${fk.to}`)
        .join("; ");
      lines.push(`  FK: ${fkList}`);
    }
    if (t.sampleRows.length > 0) {
      const sampleCompact = JSON.stringify(t.sampleRows.slice(0, 2));
      lines.push(`  SAMPLE: ${sampleCompact}`);
    }
  }

  if (db.views.length > 0) {
    lines.push("");
    lines.push("=== VIEWS ===");
    for (const v of db.views) {
      const colNames = v.columns.map((c) => c.name).join(", ");
      lines.push(`VIEW ${v.name} (${v.rowCount} rows): ${colNames}`);
    }
  }

  return lines.join("\n");
}
