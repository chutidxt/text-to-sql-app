import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { convertNlToSql } from "../src/lib/nl-to-sql.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const dbs = {
  sakila: new DatabaseSync(path.join(ROOT, "public", "databases", "sakila.sqlite"), { readOnly: true }),
  university: new DatabaseSync(path.join(ROOT, "public", "databases", "university.sqlite"), { readOnly: true }),
};

const BUILTIN_EXAMPLES = [
  // Sakila built-in 6 examples
  { dbId: "sakila", q: "แสดงชื่อ-นามสกุล อีเมล และยอดชำระเงินรวมของลูกค้าที่จ่ายเงินมากที่สุด 10 อันดับแรก" },
  { dbId: "sakila", q: "หาหมวดหมู่ภาพยนตร์ (category) ที่มียอดรายได้จากการเช่ามากที่สุด เรียงจากมากไปน้อย" },
  { dbId: "sakila", q: "แสดงชื่อหนัง ความยาว และค่าเช่า ของหนังที่มีความยาวมากกว่า 180 นาที และเรท PG-13" },
  { dbId: "sakila", q: "Find the top 10 actors who appeared in the most films, showing full name and film count" },
  { dbId: "sakila", q: "List all film titles that have never been rented" },
  { dbId: "sakila", q: "นับจำนวนครั้งการเช่าภาพยนตร์และยอดเงินรวม แยกตามประเทศของลูกค้า 10 อันดับแรก" },
  // University built-in 6 examples
  { dbId: "university", q: "แสดงชื่ออาจารย์ ภาควิชา และเงินเดือน ของอาจารย์ที่มีเงินเดือนสูงกว่าค่าเฉลี่ยของทุกภาควิชา" },
  { dbId: "university", q: "แสดงชื่อนักศึกษา ภาควิชาของนักศึกษา และชื่ออาจารย์ที่ปรึกษาทุกคน" },
  { dbId: "university", q: "นับจำนวนนักศึกษาและหาหน่วยกิตรวมเฉลี่ย (tot_cred) ของแต่ละภาควิชา เรียงตามจำนวนนักศึกษา" },
  { dbId: "university", q: "Show each course title along with its prerequisite course title" },
  { dbId: "university", q: "Find all distinct students who have taken at least one course in the Comp. Sci. department with their grades" },
  { dbId: "university", q: "แสดงรหัสวิชา ชื่อวิชา ชื่อผู้สอน อาคาร และเลขห้อง ของรายวิชาที่เปิดสอนในเทอม Fall ปี 2009" },
];

const EXTRA_TESTS = [
  // Sakila Thai & English
  { dbId: "sakila", q: "แสดงหนังแนวตลกที่ยาวมากกว่า 150 นาที" },
  { dbId: "sakila", q: "Show Action films with rating R" },
  { dbId: "sakila", q: "รายการเช่าหนังที่ยังไม่คืน" },
  { dbId: "sakila", q: "หาหนังที่ยาวกว่าค่าเฉลี่ย" },
  { dbId: "sakila", q: "นับจำนวนลูกค้าแยกตามประเทศ 5 อันดับแรก" },
  { dbId: "sakila", q: "แสดงหนังที่ขึ้นต้นด้วย A" },
  { dbId: "sakila", q: "แสดงลูกค้าที่อยู่ในประเทศ Thailand" },
  { dbId: "sakila", q: "หารายได้รวมแยกตามสาขา" },
  // University Thai & English
  { dbId: "university", q: "แสดงอาจารย์ในภาควิชา Comp. Sci. ที่เงินเดือนมากกว่า 70000" },
  { dbId: "university", q: "Find students in Physics department with total credits greater than 50" },
  { dbId: "university", q: "แสดงอาจารย์ที่มีเงินเดือนสูงกว่าค่าเฉลี่ยของภาควิชา" },
  { dbId: "university", q: "หานักศึกษาที่ไม่เคยลงทะเบียนเรียน" },
  { dbId: "university", q: "หาอาจารย์ที่ไม่เคยสอน" },
  { dbId: "university", q: "หาเงินเดือนเฉลี่ยของอาจารย์แต่ละภาควิชา" },
  { dbId: "university", q: "แสดงห้องเรียนที่มีความจุระหว่าง 30 ถึง 100" },
  { dbId: "university", q: "แสดงนักศึกษาที่ได้เกรด A" },
];

const allTests = [...BUILTIN_EXAMPLES, ...EXTRA_TESTS];

let passed = 0;
let failed = 0;

for (const t of allTests) {
  const res = convertNlToSql(t.dbId, t.q);
  try {
    const rows = dbs[t.dbId].prepare(res.sql).all();
    passed++;
    console.log(`[PASS] (${t.dbId}) ${t.q}`);
    console.log(`       -> ${rows.length} rows | intent: ${res.parseTrace.intent} | path: ${res.parseTrace.joinPath.join("->")}`);
  } catch (err) {
    failed++;
    console.error(`[FAIL] (${t.dbId}) ${t.q}`);
    console.error(`       SQL:\n${res.sql}`);
    console.error(`       ERR: ${err.message}`);
  }
}

dbs.sakila.close();
dbs.university.close();

console.log(`\n=== Total: ${passed}/${allTests.length} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
