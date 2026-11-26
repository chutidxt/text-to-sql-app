import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { convertNlToSql } from "../src/lib/nl-to-sql.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

// Open read-write temp clones and register MySQL compat functions matching sql-engine.ts
function cloneDbToMemory(filePath) {
  const tmpFile = path.join(process.env.TEMP, `test-${path.basename(filePath)}-${Date.now()}.sqlite`);
  fs.copyFileSync(filePath, tmpFile);
  const db = new DatabaseSync(tmpFile);
  db.function("CHAR_LENGTH", (s) => (s == null ? null : String(s).length));
  db.function("DATEDIFF", (a, b) => {
    if (a == null || b == null) return null;
    const da = Date.UTC(...String(a).slice(0, 10).split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))));
    const db2 = Date.UTC(...String(b).slice(0, 10).split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))));
    return Math.round((da - db2) / 86400000);
  });
  db.function("DATE_FORMAT", (d, fmt) => {
    if (d == null || fmt == null) return null;
    const s = String(d);
    return String(fmt).replace(/%Y/g, s.slice(0, 4)).replace(/%m/g, s.slice(5, 7)).replace(/%d/g, s.slice(8, 10));
  });
  return { db, tmpFile };
}

const sakilaWrap = cloneDbToMemory(path.join(ROOT, "public", "databases", "sakila.sqlite"));
const uniWrap = cloneDbToMemory(path.join(ROOT, "public", "databases", "university.sqlite"));
const dbs = { sakila: sakilaWrap.db, university: uniWrap.db };

const USER_BENCHMARK = `จงเขียน SQL แสดงรายงานการเช่าภาพยนตร์ของลูกค้าทุกคน โดยมีเงื่อนไขดังนี้
- รวมชื่อและนามสกุลเป็น full_name
- แสดงจำนวนครั้งที่เช่าในปี 2005
- แสดงวันที่เช่าครั้งแรกและครั้งล่าสุดในปีดังกล่าว
- ลูกค้าที่ไม่เคยเช่าในปีดังกล่าวต้องแสดงด้วย
- เรียงจากจำนวนครั้งที่เช่ามากที่สุดไปน้อยที่สุด
- หากจำนวนเท่ากัน ให้เรียงตามชื่อ`;

const USER_BENCHMARK_2 = `บริษัท Sakila ซึ่งดำเนินธุรกิจให้เช่าภาพยนตร์ ต้องการวิเคราะห์ความนิยมและปริมาณภาพยนตร์ที่มีอยู่ในแต่ละสาขา เพื่อนำข้อมูลไปประกอบการตัดสินใจจัดซื้อภาพยนตร์เพิ่มเติม ผู้จัดการต้องการรายงานแสดงรหัสภาพยนตร์ ชื่อภาพยนตร์ ประเภทภาพยนตร์ จำนวนสำเนาภาพยนตร์ทั้งหมด จำนวนครั้งที่ถูกเช่าในปี 2005 และรายได้รวมจากการชำระเงินที่เกี่ยวข้องกับรายการเช่าเหล่านั้น โดยต้องแสดงภาพยนตร์ทุกเรื่อง แม้ว่าภาพยนตร์บางเรื่องจะไม่มีสำเนาอยู่ในร้านหรือไม่เคยถูกเช่าเลยก็ตาม หากไม่มีรายการเช่าหรือรายได้ให้แสดงค่าเป็น 0

นอกจากนี้ ผู้จัดการต้องการจำแนกสถานะความนิยมของภาพยนตร์ โดยภาพยนตร์ที่ถูกเช่าตั้งแต่ 30 ครั้งขึ้นไปให้แสดงสถานะ High Demand ภาพยนตร์ที่ถูกเช่าตั้งแต่ 15 ครั้งแต่ไม่ถึง 30 ครั้งให้แสดงสถานะ Medium Demand ภาพยนตร์ที่ถูกเช่าน้อยกว่า 15 ครั้งแต่ยังเคยถูกเช่าให้แสดงสถานะ Low Demand และภาพยนตร์ที่ไม่เคยถูกเช่าในปีดังกล่าวให้แสดงสถานะ No Demand จากนั้นให้แสดงเฉพาะภาพยนตร์ประเภท Action และ Comedy โดยเรียงลำดับจากรายได้รวมมากที่สุดไปน้อยที่สุด หากรายได้เท่ากันให้เรียงตามชื่อภาพยนตร์จาก A–Z

จงเขียน SQL Statement เพื่อสร้างรายงานตามความต้องการของผู้จัดการ โดยต้องไม่นับจำนวนสำเนา จำนวนการเช่า หรือรายได้ซ้ำจากการเชื่อมตาราง`;

const TESTS = [
  // === USER BENCHMARK 2 (FINAL-EXAM ANTI-FANOUT CTE + LEFT JOIN + CASE) ===
  {
    lab: "BENCHMARK2",
    dbId: "sakila",
    q: USER_BENCHMARK_2,
    assert: (res, rows) => {
      if (rows.length !== 122) throw new Error(`Expected 122 Action+Comedy films, got ${rows.length}`);
      const noDemand = rows.filter((r) => r.demand_status === "No Demand");
      if (noDemand.length !== 5) throw new Error(`Expected 5 No Demand films (0 copies/0 rentals), got ${noDemand.length}`);
      for (const r of noDemand) {
        if (r.total_copies !== 0 || r.rental_count_2005 !== 0 || r.total_revenue !== 0) {
          throw new Error(`Expected 0/0/0 for No Demand film ${r.title}, got ${JSON.stringify(r)}`);
        }
      }
      // Verify exact anti-fanout count for top film (no double counting!)
      const top = rows[0];
      const exactCopies = dbs.sakila.prepare("SELECT COUNT(*) AS c FROM inventory WHERE film_id = ?").get(top.film_id).c;
      const exactRentals = dbs.sakila.prepare("SELECT COUNT(*) AS c FROM rental r JOIN inventory i ON r.inventory_id=i.inventory_id WHERE i.film_id=? AND r.rental_date >= '2005-01-01' AND r.rental_date < '2006-01-01'").get(top.film_id).c;
      const exactRev = dbs.sakila.prepare("SELECT ROUND(SUM(p.amount), 2) AS s FROM payment p JOIN rental r ON p.rental_id=r.rental_id JOIN inventory i ON r.inventory_id=i.inventory_id WHERE i.film_id=? AND r.rental_date >= '2005-01-01' AND r.rental_date < '2006-01-01'").get(top.film_id).s;
      if (top.total_copies !== exactCopies || top.rental_count_2005 !== exactRentals || top.total_revenue !== exactRev) {
        throw new Error(`Fan-out mismatch on ${top.title}: got (${top.total_copies},${top.rental_count_2005},${top.total_revenue}) vs exact (${exactCopies},${exactRentals},${exactRev})`);
      }
      // Verify sort order: total_revenue DESC, title ASC
      for (let i = 1; i < rows.length; i++) {
        if (rows[i - 1].total_revenue < rows[i].total_revenue) throw new Error(`Revenue not DESC at row ${i}`);
        if (rows[i - 1].total_revenue === rows[i].total_revenue && rows[i - 1].title > rows[i].title) {
          throw new Error(`Tie-breaker title ASC failed at row ${i}`);
        }
      }
    },
  },
  // === USER BENCHMARK EXAM QUESTION ===
  {
    lab: "BENCHMARK",
    dbId: "sakila",
    q: USER_BENCHMARK,
    assert: (res, rows) => {
      if (rows.length !== 599) throw new Error(`Expected all 599 customers, got ${rows.length}`);
      if (!("full_name" in rows[0])) throw new Error("Missing full_name column");
      if (!("first_rental_date" in rows[0]) || !("last_rental_date" in rows[0])) {
        throw new Error("Missing first_rental_date / last_rental_date");
      }
      if (!res.sql.includes("LEFT JOIN")) throw new Error("Must use LEFT JOIN");
      if (!res.sql.includes("CONCAT(")) throw new Error("Primary SQL must use CONCAT()");
      if (res.sql.includes("||")) throw new Error("Primary SQL must not use ||");
      // Verify sort order: count DESC, full_name ASC
      for (let i = 1; i < rows.length; i++) {
        const prevC = rows[i - 1].rental_count_2005;
        const curC = rows[i].rental_count_2005;
        if (prevC < curC) throw new Error(`Count not sorted DESC at row ${i}`);
        if (prevC === curC && rows[i - 1].full_name > rows[i].full_name) {
          throw new Error(`Tie-breaker full_name ASC failed at row ${i}: ${rows[i - 1].full_name} vs ${rows[i].full_name}`);
        }
      }
    },
  },
  // === LAB 3: QUERY PRIMER ===
  { lab: "Lab03", dbId: "sakila", q: "Films rated 'PG' or 'G' with length of at least 90 minutes. Show title, rating, length — longest first, break ties by title. Show only the top 10." },
  { lab: "Lab03", dbId: "sakila", q: "Payments made from 2005-06-15 up to (but not including) 2005-06-21 with amount of 5.00 or more." },
  { lab: "Lab03", dbId: "sakila", q: "Actors whose last_name is exactly 5 characters long" },
  { lab: "Lab03", dbId: "sakila", q: "List the distinct combinations of rating and rental_duration that exist in film" },
  { lab: "Lab03", dbId: "sakila", q: "Write a query to display all unique rental_duration that exist in the film table." },
  { lab: "Lab03", dbId: "sakila", q: "Display title and length of all film having length between 60 and 100." },
  { lab: "Lab03", dbId: "sakila", q: "Show the city that start with 'G' or contain 'Z' in the city table." },
  { lab: "Lab03", dbId: "sakila", q: "Retrieve the actor ID, first name, and last name for all actors whose last name equals 'Williams' or 'Davis'." },
  { lab: "Lab03", dbId: "sakila", q: "Display title and length of film having length less than 60 or more than 100." },
  { lab: "Lab03", dbId: "sakila", q: "Write a query which displays all attributes in address where the address2 is not null." },
  { lab: "Lab03", dbId: "sakila", q: "Display payment_id, payment_date, amount of all payments whose amount is not equal to 0.99" },
  { lab: "Lab03", dbId: "sakila", q: "Count rentals that happened in July 2005." },

  // === LAB 4: SET OPERATIONS & JOINING ===
  { lab: "Lab04", dbId: "sakila", q: "List all films along with their language name." },
  { lab: "Lab04", dbId: "sakila", q: "Show the list of films rented by a particular customer named Mary Smith." },
  { lab: "Lab04", dbId: "sakila", q: "Show all customers and their rental IDs, even if they have not rented anything." },
  { lab: "Lab04", dbId: "university", q: "Find courses that ran in Fall 2009 or in Spring 2010" },
  { lab: "Lab04", dbId: "university", q: "Find courses that ran in Fall 2009 and in Spring 2010" },
  { lab: "Lab04", dbId: "university", q: "Find courses that ran in Fall 2009 but not in Spring 2010" },
  { lab: "Lab04", dbId: "university", q: "Display a list of all instructors, showing their ID, name, and the number of sections that they have taught." },
  { lab: "Lab04", dbId: "university", q: "Display the list of all departments, with the total number of instructors in each department. Make sure to correctly handle departments with no instructors." },

  // === LAB 5: GROUPING, AGGREGATES, DATE FUNCTIONS ===
  { lab: "Lab05", dbId: "sakila", q: "Find the top 5 most rented films." },
  { lab: "Lab05", dbId: "sakila", q: "List the customers who have rented at least 40 films." },
  { lab: "Lab05", dbId: "sakila", q: "Find the first movie rented from a database." },
  { lab: "Lab05", dbId: "sakila", q: "Find the total payment amount collected in August 2005." },
  { lab: "Lab05", dbId: "sakila", q: "Find the average rental duration (in days) for all rentals." },
  { lab: "Lab05", dbId: "sakila", q: "Show the average amount paid by customers grouped by month (2005 only)." },
  { lab: "Lab05", dbId: "sakila", q: "Find the customer who rented the most films in July 2005." },
  { lab: "Lab05", dbId: "university", q: "Find the names and average salaries of all departments whose average salary is greater than 42000" },
  { lab: "Lab05", dbId: "university", q: "Find instructors who taught more than 3 different courses in the same semester and year." },

  // === LAB 7: SUBQUERIES ===
  { lab: "Lab07", dbId: "university", q: "Find the IDs of all students who were taught by an instructor named Einstein" },
  { lab: "Lab07", dbId: "university", q: "Find all instructors earning the highest salary" },
  { lab: "Lab07", dbId: "university", q: "Find the names of all instructors whose salary is greater than at least one instructor in the Biology department." },
  { lab: "Lab07", dbId: "university", q: "หาอาจารย์ที่เงินเดือนมากกว่าอาจารย์ทุกคนในภาควิชา Biology" },

  // === LAB 8: CONDITIONAL LOGIC ===
  { lab: "Lab08", dbId: "sakila", q: "Write a query to display payment_id, customer_id, amount, and a new column named payment_level using searched CASE" },
  { lab: "Lab08", dbId: "sakila", q: "Write a query to display each customer's customer_id, first_name, last_name, and display_name handling NULL" },
  { lab: "Lab08", dbId: "sakila", q: "Write a query that returns exactly one row containing four columns under_2 | from_2_to_5 | from_5_to_8 | over_8 using conditional aggregation" },
  { lab: "Lab08", dbId: "sakila", q: "For each customer display customer_id, number of rentals, number of payments, payment_per_rental using NULLIF and rental_usage" },
  { lab: "Lab08", dbId: "sakila", q: "Has this actor appeared in at least one G-rated film? Use CASE with EXISTS" },
  { lab: "Lab08", dbId: "sakila", q: "แปลงแถวเรทหนังเป็นคอลัมน์ในแถวเดียว (conditional aggregation rating)" },
  { lab: "Lab08", dbId: "sakila", q: "แบ่งระดับความยาวหนังด้วย CASE (Short / Medium / Long)" },

  // === LAB 9: INDEXING & EXPLAIN ===
  { lab: "Lab09", dbId: "sakila", q: "Create composite index idx_payment_cust_date on payment(customer_id, payment_date)", isDdl: true },
  { lab: "Lab09", dbId: "sakila", q: "EXPLAIN แสดงลูกค้าที่อยู่ในประเทศ Thailand" },

  // === LAB 10: CTE & RECURSIVE CTE ===
  { lab: "Lab10", dbId: "sakila", q: "Find customers whose total payments in 2005 exceed the average total payment per paying customer in 2005." },
  { lab: "Lab10", dbId: "sakila", q: "Which store had the most rentals during Q2 2005? Use CTE" },
  { lab: "Lab10", dbId: "sakila", q: "Generate numbers from 1 to 20 using a Recursive CTE with column is_even" },
  { lab: "Lab10", dbId: "university", q: "Using Recursive CTE find all prerequisites of CS-315" },

  // === LONG-PROSE NARRATIVE CASE STUDIES (Sakila & University) ===
  {
    lab: "PROSE",
    dbId: "sakila",
    q: "บริษัท Sakila ต้องการวิเคราะห์พฤติกรรมลูกค้าเพื่อวางแผนโปรโมชัน ฝ่ายการตลาดต้องการรายงานแสดงรหัสลูกค้า ชื่อ-นามสกุล อีเมล ประเทศ จำนวนครั้งที่เช่าในปี 2005 วันที่เช่าล่าสุด และยอดชำระเงินรวมในปี 2005 โดยต้องแสดงลูกค้าทุกคนแม้ไม่เคยเช่า พร้อมจำแนกระดับลูกค้า ตั้งแต่ 150 ขึ้นไปเป็น VIP ตั้งแต่ 80 แต่ไม่ถึง 150 เป็น Regular น้อยกว่า 80 เป็น Low และไม่เคยเช่าเป็น Inactive เฉพาะลูกค้าในประเทศ United States และ Canada เรียงตามยอดชำระเงินรวมมากที่สุดไปน้อยที่สุด 15 อันดับแรก",
    assert: (res, rows) => {
      if (rows.length !== 15) throw new Error(`Expected 15 rows, got ${rows.length}`);
      if (!res.sql.includes("WITH ")) throw new Error("Expected CTE anti-fanout query");
      if (!res.sql.includes("'United States'") || !res.sql.includes("'Canada'")) throw new Error("Expected IN ('United States', 'Canada')");
      if (!res.sql.includes("'VIP'")) throw new Error("Expected VIP tier");
    },
  },
  {
    lab: "PROSE",
    dbId: "sakila",
    q: "ฝ่ายบริหารต้องการวิเคราะห์ความนิยมของนักแสดงทุกคนเพื่อเชิญมาร่วมงานเปิดตัวภาพยนตร์ โดยต้องการรายงานแสดงรหัสนักแสดง ชื่อ-นามสกุล จำนวนภาพยนตร์ที่แสดง จำนวนครั้งที่ถูกเช่าในปี 2005 และรายได้รวม พร้อมจำแนกสถานะนักแสดง เรียงตามรายได้รวมมากไปน้อย 10 อันดับแรก",
    assert: (res, rows) => {
      if (rows.length !== 10) throw new Error(`Expected 10 rows, got ${rows.length}`);
      if (!res.sql.includes("actor_films") || !res.sql.includes("actor_rentals")) throw new Error("Expected dual CTEs");
    },
  },
  {
    lab: "PROSE",
    dbId: "sakila",
    q: "ผู้จัดการต้องการรายงานสรุปยอดขายแยกตามประเภทภาพยนตร์ แสดงจำนวนภาพยนตร์ ค่าเช่าเฉลี่ย จำนวนครั้งที่ถูกเช่าในปี 2005 และรายได้รวม โดยไม่นับซ้ำจากการเชื่อมตาราง พร้อมจำแนกสถานะความนิยม เรียงจากรายได้รวมมากไปน้อย",
    assert: (res, rows) => {
      if (rows.length !== 16) throw new Error(`Expected 16 categories, got ${rows.length}`);
    },
  },
  {
    lab: "PROSE",
    dbId: "sakila",
    q: "ผู้บริหารต้องการประเมินผลงานแต่ละสาขาในไตรมาส 2 ปี 2005 แสดงที่ตั้งสาขา ชื่อผู้จัดการ จำนวนการเช่า จำนวนลูกค้าที่ไม่ซ้ำ และรายได้รวม",
    assert: (res, rows) => {
      if (rows.length !== 2) throw new Error(`Expected 2 stores, got ${rows.length}`);
    },
  },
  {
    lab: "PROSE",
    dbId: "sakila",
    q: "ฝ่ายบุคคลต้องการรายงานผลงานพนักงานทุกคนในปี 2005 แสดงรหัสพนักงาน ชื่อ-นามสกุล สาขา จำนวนครั้งที่ทำรายการเช่า และยอดรับชำระเงินรวม โดยต้องไม่นับซ้ำจากการเชื่อมตาราง",
    assert: (res, rows) => {
      if (rows.length !== 2) throw new Error(`Expected 2 staff, got ${rows.length}`);
    },
  },
  {
    lab: "PROSE",
    dbId: "university",
    q: "อธิการบดีต้องการวิเคราะห์ภาพรวมแต่ละภาควิชาเพื่อจัดสรรงบประมาณปีหน้า โดยต้องการรายงานแสดงชื่อภาควิชา อาคาร งบประมาณ จำนวนอาจารย์ เงินเดือนเฉลี่ย จำนวนนักศึกษา หน่วยกิตรวมเฉลี่ย และจำนวนรายวิชา ต้องแสดงทุกภาควิชาแม้ไม่มีอาจารย์หรือนักศึกษาให้แสดงเป็น 0 พร้อมจำแนกระดับงบประมาณ ตั้งแต่ 100000 ขึ้นไปเป็น High Budget ตั้งแต่ 70000 แต่ไม่ถึง 100000 เป็น Medium Budget น้อยกว่า 70000 เป็น Low Budget เรียงตามงบประมาณมากไปน้อย",
    assert: (res, rows) => {
      if (rows.length !== 7) throw new Error(`Expected 7 departments, got ${rows.length}`);
      if (!res.sql.includes("dept_instructors") || !res.sql.includes("dept_students")) throw new Error("Expected anti-fanout CTEs");
    },
  },
  {
    lab: "PROSE",
    dbId: "university",
    q: "ฝ่ายทะเบียนต้องการรายงานผลการเรียนของนักศึกษาทุกคน แสดงรหัสนักศึกษา ชื่อ ภาควิชา หน่วยกิตรวม ชื่ออาจารย์ที่ปรึกษา จำนวนวิชาที่ลงทะเบียน และจำนวนวิชาที่ได้เกรด A โดยนักศึกษาที่ยังไม่เคยลงทะเบียนให้แสดงเป็น 0 พร้อมจำแนกสถานะนักศึกษา เรียงตามจำนวนวิชาที่ลงทะเบียนมากไปน้อย หากเท่ากันให้เรียงตามชื่อ",
    assert: (res, rows) => {
      if (rows.length !== 13) throw new Error(`Expected all 13 students, got ${rows.length}`);
      const unenrolled = rows.filter((r) => r.courses_taken === 0);
      if (unenrolled.length !== 1) throw new Error(`Expected 1 unenrolled student (Snow), got ${unenrolled.length}`);
    },
  },
  {
    lab: "PROSE",
    dbId: "university",
    q: "คณบดีต้องการวิเคราะห์ภาระงานสอนของอาจารย์ทุกคนในปี 2009 โดยต้องการรายงานแสดงรหัสอาจารย์ ชื่อ ภาควิชา เงินเดือน จำนวนเซคชั่นที่สอน จำนวนวิชาที่แตกต่างกัน จำนวนนักศึกษาที่สอนทั้งหมด และจำนวนนักศึกษาในที่ปรึกษา รวมอาจารย์ที่ไม่ได้สอนให้แสดงเป็น 0 พร้อมจำแนกระดับภาระงาน ตั้งแต่ 3 ขึ้นไปเป็น Heavy ตั้งแต่ 2 แต่ไม่ถึง 3 เป็น Normal น้อยกว่า 2 เป็น Light และไม่ได้สอนเป็น None เรียงตามจำนวนเซคชั่นมากไปน้อย",
    assert: (res, rows) => {
      if (rows.length !== 12) throw new Error(`Expected all 12 instructors, got ${rows.length}`);
    },
  },
  {
    lab: "PROSE",
    dbId: "university",
    q: "ฝ่ายวิชาการต้องการรายงานรายวิชาทั้งหมดในภาควิชา Comp. Sci. และ Physics แสดงรหัสวิชา ชื่อวิชา หน่วยกิต จำนวนเซคชั่นที่เปิดสอน จำนวนนักศึกษาที่ลงทะเบียน และจำนวนวิชาบังคับก่อน โดยไม่นับซ้ำจากการเชื่อมตาราง พร้อมจำแนกสถานะความนิยม เรียงตามจำนวนนักศึกษามากไปน้อย",
    assert: (res, rows) => {
      if (rows.length === 0) throw new Error("Expected Comp. Sci. + Physics courses");
      if (!res.sql.includes("'Comp. Sci.'") || !res.sql.includes("'Physics'")) throw new Error("Expected both departments");
    },
  },

  // === CONDITIONAL AGGREGATION (SUM(CASE WHEN ...)) & PIVOT BY GROUP ===
  {
    lab: "CASE-AGG",
    dbId: "university",
    q: "[University] แสดงจำนวนการลงทะเบียน (takes) ของแต่ละ dept_name ของนักศึกษา แยกเป็นคอลัมน์ a_count (เกรดขึ้นต้นด้วย A), b_count (ขึ้นต้นด้วย B) และ no_grade (ยังไม่มีเกรด)\n-- ผลลัพธ์: dept_name, a_count, b_count, no_grade",
    assert: (res, rows) => {
      if (!res.sql.includes("SUM(CASE WHEN")) throw new Error("Expected SUM(CASE WHEN ...)");
      if (rows.length !== 7) throw new Error(`Expected 7 departments, got ${rows.length}`);
      const bio = rows.find((r) => r.dept_name === "Biology");
      const cs = rows.find((r) => r.dept_name === "Comp. Sci.");
      const phys = rows.find((r) => r.dept_name === "Physics");
      if (!bio || bio.a_count !== 1 || bio.b_count !== 0 || bio.no_grade !== 1) {
        throw new Error(`Biology mismatch: ${JSON.stringify(bio)}`);
      }
      if (!cs || cs.a_count !== 8 || cs.b_count !== 1 || cs.no_grade !== 0) {
        throw new Error(`Comp. Sci. mismatch: ${JSON.stringify(cs)}`);
      }
      if (!phys || phys.a_count !== 0 || phys.b_count !== 3 || phys.no_grade !== 0) {
        throw new Error(`Physics mismatch (Snow must NOT be counted as no_grade!): ${JSON.stringify(phys)}`);
      }
      console.log("  --- USER CASE-AGG SQL ---\n" + res.sql);
      console.log("  Rows:", rows);
    },
  },
  {
    lab: "CASE-AGG",
    dbId: "university",
    q: "[University] แสดงจำนวนการลงทะเบียนของนักศึกษาแต่ละคน แยกเป็นคอลัมน์ a_count (เกรดขึ้นต้นด้วย A), b_count (ขึ้นต้นด้วย B), c_count (ขึ้นต้นด้วย C) และ no_grade (ยังไม่มีเกรด)",
    assert: (res, rows) => {
      if (!res.sql.includes("SUM(CASE WHEN")) throw new Error("Expected SUM(CASE WHEN ...)");
      if (rows.length !== 13) throw new Error(`Expected all 13 students, got ${rows.length}`);
      const snow = rows.find((r) => r.name === "Snow");
      if (!snow || snow.no_grade !== 0) throw new Error(`Snow (unenrolled) must have no_grade=0, got ${JSON.stringify(snow)}`);
    },
  },
  {
    lab: "CASE-AGG",
    dbId: "university",
    q: "[University] แสดงจำนวนเซคชั่นที่เปิดสอนของแต่ละภาควิชา แยกเป็นคอลัมน์ fall_count (เทอม Fall) และ spring_count (เทอม Spring)",
    assert: (res, rows) => {
      if (!res.sql.includes("SUM(CASE WHEN")) throw new Error("Expected SUM(CASE WHEN)");
      if (rows.length === 0) throw new Error("Expected department section counts");
    },
  },
  {
    lab: "CASE-AGG",
    dbId: "university",
    q: "[University] แสดงจำนวนอาจารย์ของแต่ละภาควิชา แยกเป็นคอลัมน์ high_sal (เงินเดือน >= 80000) และ normal_sal (เงินเดือน < 80000)",
    assert: (res, rows) => {
      if (!res.sql.includes("SUM(CASE WHEN i.salary >= 80000")) throw new Error("Expected salary CASE");
      if (rows.length !== 7) throw new Error(`Expected 7 depts, got ${rows.length}`);
    },
  },
  {
    lab: "CASE-AGG",
    dbId: "sakila",
    q: "[Sakila] แสดงจำนวนภาพยนตร์ของแต่ละหมวดหมู่ แยกเป็นคอลัมน์ short_count (< 60 นาที), medium_count (60 ถึง 120 นาที) และ long_count (> 120 นาที)",
    assert: (res, rows) => {
      if (!res.sql.includes("SUM(CASE WHEN")) throw new Error("Expected SUM(CASE WHEN)");
      if (rows.length !== 16) throw new Error(`Expected 16 categories, got ${rows.length}`);
    },
  },
  {
    lab: "CASE-AGG",
    dbId: "sakila",
    q: "[Sakila] แสดงจำนวนภาพยนตร์ของแต่ละ category แยกเป็นคอลัมน์ตามเรท G, PG, PG-13, R, NC-17",
    assert: (res, rows) => {
      if (!res.sql.includes("SUM(CASE WHEN f.rating = 'G'")) throw new Error("Expected rating CASE pivot");
      if (rows.length !== 16) throw new Error(`Expected 16 categories, got ${rows.length}`);
    },
  },
  {
    lab: "CASE-AGG",
    dbId: "sakila",
    q: "[Sakila] แสดงจำนวนการเช่าของแต่ละสาขา แยกเป็นคอลัมน์ returned_count (คืนแล้ว) และ unreturned_count (ยังไม่คืน)",
    assert: (res, rows) => {
      if (!res.sql.includes("r.return_date IS NOT NULL")) throw new Error("Expected return_date CASE");
      if (rows.length !== 2) throw new Error(`Expected 2 stores, got ${rows.length}`);
    },
  },
  {
    lab: "CASE-AGG",
    dbId: "sakila",
    q: "[Sakila] แสดงจำนวนลูกค้าของแต่ละสาขา แยกเป็นคอลัมน์ active_count (ใช้งานอยู่) และ inactive_count (ไม่ใช้งาน)",
    assert: (res, rows) => {
      if (!res.sql.includes("c.active = 1")) throw new Error("Expected active CASE");
      if (rows.length !== 2) throw new Error(`Expected 2 stores, got ${rows.length}`);
    },
  },

  // === LAB 11: VIEWS ===
  { lab: "Lab11", dbId: "sakila", q: "Create a privacy view that obscures customer address showing first 3 characters then *****", isDdl: true },
  { lab: "Lab11", dbId: "sakila", q: "Create a film report view showing film title, category, number of actors, number of copies in inventory, number of rentals", isDdl: true },
  { lab: "Lab11", dbId: "sakila", q: "Create a view named v_cat_sales that reports total sales by film category", isDdl: true },
];

let passed = 0;
let failed = 0;

for (const t of TESTS) {
  const res = convertNlToSql(t.dbId, t.q);
  try {
    if (t.isDdl) {
      dbs[t.dbId].exec(res.sql);
      passed++;
      console.log(`[PASS] [${t.lab}] (${t.dbId}) ${t.q.split("\n")[0]} -> DDL OK (${res.parseTrace.intent})`);
    } else {
      const rows = dbs[t.dbId].prepare(res.sql).all();
      if (t.assert) t.assert(res, rows);
      passed++;
      console.log(`[PASS] [${t.lab}] (${t.dbId}) ${t.q.split("\n")[0]} -> ${rows.length} rows (${res.parseTrace.intent})`);
      if (t.lab === "BENCHMARK" || t.lab === "BENCHMARK2") {
        console.log(`  --- ${t.lab} Generated SQL ---`);
        console.log(res.sql);
        console.log("  Top 3:", rows.slice(0, 3));
        console.log("  Last 3:", rows.slice(-3));
      }
    }
  } catch (err) {
    failed++;
    console.error(`[FAIL] [${t.lab}] (${t.dbId}) ${t.q.split("\n")[0]}`);
    console.error("  SQL:\n" + res.sql);
    console.error("  ERR:", err.message);
  }
}

sakilaWrap.db.close();
uniWrap.db.close();
fs.unlinkSync(sakilaWrap.tmpFile);
fs.unlinkSync(uniWrap.tmpFile);

console.log(`\n=== CSS222 Full Curriculum Suite: ${passed}/${TESTS.length} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
