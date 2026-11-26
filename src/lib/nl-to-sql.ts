import type { DatabaseId } from "./schemas";
import { extractDateRange, tryLabPatterns } from "./nl-patterns.ts";
import { extractFocusZone, tryLongProseReport } from "./nl-reports.ts";
import { parsePromptMeta, tryConditionalAggregation } from "./nl-conditional.ts";

export interface ParseStep {
  label: string;
  value: string;
}

export interface NlToSqlResult {
  sql: string;
  mysqlSql: string;
  explanation: string;
  tablesUsed: string[];
  warnings: string[];
  parseTrace: {
    language: "th" | "en";
    intent: string;
    matchedEntities: string[];
    joinPath: string[];
    filters: string[];
    aggregations: string[];
    groupBy: string[];
    orderBy: string[];
    limit: number | null;
  };
}

interface JoinEdge {
  from: string;
  to: string;
  on: string;
  weight?: number;
}

interface ColumnDef {
  table: string;
  column: string;
  type: "number" | "string" | "date" | "boolean";
  synonyms: string[];
}

interface TableDef {
  name: string;
  synonyms: string[];
  pk: string;
  defaultSelectSqlite: string[];
  defaultSelectMysql: string[];
  labelSelectSqlite: string[];
  labelSelectMysql: string[];
  groupByCols: string[];
  defaultMetricCol?: string;
}

// ============================================================================
// 1. EXACT FOREIGN KEY JOIN GRAPHS (supporting composite keys)
// ============================================================================

const JOIN_GRAPHS: Record<DatabaseId, JoinEdge[]> = {
  sakila: [
    { from: "film", to: "language", on: "film.language_id = language.language_id", weight: 1 },
    { from: "film", to: "film_actor", on: "film.film_id = film_actor.film_id", weight: 1 },
    { from: "film_actor", to: "actor", on: "film_actor.actor_id = actor.actor_id", weight: 1 },
    { from: "film", to: "film_category", on: "film.film_id = film_category.film_id", weight: 1 },
    { from: "film_category", to: "category", on: "film_category.category_id = category.category_id", weight: 1 },
    { from: "film", to: "film_text", on: "film.film_id = film_text.film_id", weight: 2 },
    { from: "film", to: "inventory", on: "film.film_id = inventory.film_id", weight: 1 },
    { from: "inventory", to: "rental", on: "inventory.inventory_id = rental.inventory_id", weight: 1 },
    { from: "inventory", to: "store", on: "inventory.store_id = store.store_id", weight: 2 },
    { from: "rental", to: "payment", on: "rental.rental_id = payment.rental_id", weight: 1 },
    { from: "rental", to: "customer", on: "rental.customer_id = customer.customer_id", weight: 1 },
    { from: "payment", to: "customer", on: "payment.customer_id = customer.customer_id", weight: 1 },
    { from: "customer", to: "address", on: "customer.address_id = address.address_id", weight: 1 },
    { from: "address", to: "city", on: "address.city_id = city.city_id", weight: 1 },
    { from: "city", to: "country", on: "city.country_id = country.country_id", weight: 1 },
    { from: "customer", to: "store", on: "customer.store_id = store.store_id", weight: 3 },
    { from: "payment", to: "staff", on: "payment.staff_id = staff.staff_id", weight: 3 },
    { from: "rental", to: "staff", on: "rental.staff_id = staff.staff_id", weight: 3 },
    { from: "staff", to: "store", on: "staff.store_id = store.store_id", weight: 2 },
    { from: "staff", to: "address", on: "staff.address_id = address.address_id", weight: 4 },
    { from: "store", to: "address", on: "store.address_id = address.address_id", weight: 4 },
  ],
  university: [
    { from: "student", to: "department", on: "student.dept_name = department.dept_name", weight: 1 },
    { from: "instructor", to: "department", on: "instructor.dept_name = department.dept_name", weight: 1 },
    { from: "course", to: "department", on: "course.dept_name = department.dept_name", weight: 1 },
    { from: "student", to: "takes", on: "student.ID = takes.ID", weight: 1 },
    {
      from: "takes",
      to: "section",
      on: "takes.course_id = section.course_id AND takes.sec_id = section.sec_id AND takes.semester = section.semester AND takes.year = section.year",
      weight: 1,
    },
    { from: "section", to: "course", on: "section.course_id = course.course_id", weight: 1 },
    { from: "takes", to: "course", on: "takes.course_id = course.course_id", weight: 1 },
    { from: "instructor", to: "teaches", on: "instructor.ID = teaches.ID", weight: 1 },
    {
      from: "teaches",
      to: "section",
      on: "teaches.course_id = section.course_id AND teaches.sec_id = section.sec_id AND teaches.semester = section.semester AND teaches.year = section.year",
      weight: 1,
    },
    { from: "teaches", to: "course", on: "teaches.course_id = course.course_id", weight: 1 },
    {
      from: "section",
      to: "classroom",
      on: "section.building = classroom.building AND section.room_number = classroom.room_number",
      weight: 1,
    },
    { from: "section", to: "time_slot", on: "section.time_slot_id = time_slot.time_slot_id", weight: 1 },
    { from: "student", to: "advisor", on: "student.ID = advisor.s_ID", weight: 1 },
    { from: "advisor", to: "instructor", on: "advisor.i_ID = instructor.ID", weight: 1 },
    { from: "course", to: "prereq", on: "course.course_id = prereq.course_id", weight: 1 },
  ],
};

// ============================================================================
// 2. BILINGUAL THAI / ENGLISH SCHEMA ONTOLOGIES
// ============================================================================

const TABLES: Record<DatabaseId, Record<string, TableDef>> = {
  sakila: {
    film: {
      name: "film",
      synonyms: ["ภาพยนตร์", "หนัง", "เรื่อง", "ฟิล์ม", "film", "films", "movie", "movies", "titles"],
      pk: "film.film_id",
      defaultSelectSqlite: [
        "film.film_id",
        "film.title",
        "film.release_year",
        "film.rating",
        "film.length",
        "film.rental_rate",
      ],
      defaultSelectMysql: [
        "film.film_id",
        "film.title",
        "film.release_year",
        "film.rating",
        "film.length",
        "film.rental_rate",
      ],
      labelSelectSqlite: ["film.film_id", "film.title"],
      labelSelectMysql: ["film.film_id", "film.title"],
      groupByCols: ["film.film_id", "film.title"],
      defaultMetricCol: "film.length",
    },
    actor: {
      name: "actor",
      synonyms: ["นักแสดง", "ดารา", "ตัวแสดง", "actor", "actors", "actress", "cast", "star", "stars"],
      pk: "actor.actor_id",
      defaultSelectSqlite: [
        "actor.actor_id",
        "CONCAT(actor.first_name, ' ', actor.last_name) AS actor_name",
      ],
      defaultSelectMysql: [
        "actor.actor_id",
        "CONCAT(actor.first_name, ' ', actor.last_name) AS actor_name",
      ],
      labelSelectSqlite: [
        "actor.actor_id",
        "CONCAT(actor.first_name, ' ', actor.last_name) AS actor_name",
      ],
      labelSelectMysql: [
        "actor.actor_id",
        "CONCAT(actor.first_name, ' ', actor.last_name) AS actor_name",
      ],
      groupByCols: ["actor.actor_id", "actor.first_name", "actor.last_name"],
    },
    category: {
      name: "category",
      synonyms: ["หมวดหมู่", "ประเภทหนัง", "ประเภทภาพยนตร์", "ประเภท", "หมวด", "category", "categories", "genre", "genres"],
      pk: "category.category_id",
      defaultSelectSqlite: ["category.category_id", "category.name AS category"],
      defaultSelectMysql: ["category.category_id", "category.name AS category"],
      labelSelectSqlite: ["category.name AS category"],
      labelSelectMysql: ["category.name AS category"],
      groupByCols: ["category.category_id", "category.name"],
    },
    customer: {
      name: "customer",
      synonyms: ["ลูกค้า", "สมาชิก", "ผู้เช่า", "customer", "customers", "client", "clients", "member", "members"],
      pk: "customer.customer_id",
      defaultSelectSqlite: [
        "customer.customer_id",
        "CONCAT(customer.first_name, ' ', customer.last_name) AS customer_name",
        "customer.email",
      ],
      defaultSelectMysql: [
        "customer.customer_id",
        "CONCAT(customer.first_name, ' ', customer.last_name) AS customer_name",
        "customer.email",
      ],
      labelSelectSqlite: [
        "customer.customer_id",
        "CONCAT(customer.first_name, ' ', customer.last_name) AS customer_name",
        "customer.email",
      ],
      labelSelectMysql: [
        "customer.customer_id",
        "CONCAT(customer.first_name, ' ', customer.last_name) AS customer_name",
        "customer.email",
      ],
      groupByCols: ["customer.customer_id", "customer.first_name", "customer.last_name", "customer.email"],
    },
    payment: {
      name: "payment",
      synonyms: [
        "การชำระเงิน",
        "ชำระเงิน",
        "จ่ายเงิน",
        "ยอดชำระ",
        "ยอดเงิน",
        "ยอดขาย",
        "รายได้",
        "payment",
        "payments",
        "paid",
        "pay",
        "revenue",
        "sales",
        "income",
        "spending",
        "spent",
        "grossing",
      ],
      pk: "payment.payment_id",
      defaultSelectSqlite: [
        "payment.payment_id",
        "payment.customer_id",
        "payment.amount",
        "payment.payment_date",
      ],
      defaultSelectMysql: [
        "payment.payment_id",
        "payment.customer_id",
        "payment.amount",
        "payment.payment_date",
      ],
      labelSelectSqlite: ["payment.payment_id", "payment.amount"],
      labelSelectMysql: ["payment.payment_id", "payment.amount"],
      groupByCols: ["payment.payment_id"],
      defaultMetricCol: "payment.amount",
    },
    rental: {
      name: "rental",
      synonyms: ["การเช่า", "รายการเช่า", "เช่า", "ยืม", "rental", "rentals", "rent", "rented", "borrow"],
      pk: "rental.rental_id",
      defaultSelectSqlite: [
        "rental.rental_id",
        "rental.rental_date",
        "rental.return_date",
        "rental.customer_id",
        "rental.inventory_id",
      ],
      defaultSelectMysql: [
        "rental.rental_id",
        "rental.rental_date",
        "rental.return_date",
        "rental.customer_id",
        "rental.inventory_id",
      ],
      labelSelectSqlite: ["rental.rental_id", "rental.rental_date"],
      labelSelectMysql: ["rental.rental_id", "rental.rental_date"],
      groupByCols: ["rental.rental_id"],
    },
    country: {
      name: "country",
      synonyms: ["ประเทศ", "country", "countries"],
      pk: "country.country_id",
      defaultSelectSqlite: ["country.country_id", "country.country"],
      defaultSelectMysql: ["country.country_id", "country.country"],
      labelSelectSqlite: ["country.country"],
      labelSelectMysql: ["country.country"],
      groupByCols: ["country.country_id", "country.country"],
    },
    city: {
      name: "city",
      synonyms: ["เมือง", "จังหวัด", "city", "cities"],
      pk: "city.city_id",
      defaultSelectSqlite: ["city.city_id", "city.city"],
      defaultSelectMysql: ["city.city_id", "city.city"],
      labelSelectSqlite: ["city.city"],
      labelSelectMysql: ["city.city"],
      groupByCols: ["city.city_id", "city.city"],
    },
    address: {
      name: "address",
      synonyms: ["ที่อยู่", "เบอร์โทร", "address", "addresses", "district", "phone"],
      pk: "address.address_id",
      defaultSelectSqlite: ["address.address_id", "address.address", "address.district", "address.phone"],
      defaultSelectMysql: ["address.address_id", "address.address", "address.district", "address.phone"],
      labelSelectSqlite: ["address.address", "address.district"],
      labelSelectMysql: ["address.address", "address.district"],
      groupByCols: ["address.address_id", "address.address"],
    },
    language: {
      name: "language",
      synonyms: ["ภาษา", "language", "languages"],
      pk: "language.language_id",
      defaultSelectSqlite: ["language.language_id", "language.name AS language"],
      defaultSelectMysql: ["language.language_id", "language.name AS language"],
      labelSelectSqlite: ["language.name AS language"],
      labelSelectMysql: ["language.name AS language"],
      groupByCols: ["language.language_id", "language.name"],
    },
    staff: {
      name: "staff",
      synonyms: ["พนักงาน", "เจ้าหน้าที่", "ผู้จัดการ", "staff", "employee", "employees", "manager"],
      pk: "staff.staff_id",
      defaultSelectSqlite: [
        "staff.staff_id",
        "CONCAT(staff.first_name, ' ', staff.last_name) AS staff_name",
        "staff.email",
        "staff.store_id",
      ],
      defaultSelectMysql: [
        "staff.staff_id",
        "CONCAT(staff.first_name, ' ', staff.last_name) AS staff_name",
        "staff.email",
        "staff.store_id",
      ],
      labelSelectSqlite: [
        "staff.staff_id",
        "CONCAT(staff.first_name, ' ', staff.last_name) AS staff_name",
      ],
      labelSelectMysql: [
        "staff.staff_id",
        "CONCAT(staff.first_name, ' ', staff.last_name) AS staff_name",
      ],
      groupByCols: ["staff.staff_id", "staff.first_name", "staff.last_name"],
    },
    store: {
      name: "store",
      synonyms: ["ร้านสาขา", "สาขา", "ร้าน", "store", "stores", "branch", "branches", "shop"],
      pk: "store.store_id",
      defaultSelectSqlite: ["store.store_id", "store.manager_staff_id", "store.address_id"],
      defaultSelectMysql: ["store.store_id", "store.manager_staff_id", "store.address_id"],
      labelSelectSqlite: ["store.store_id"],
      labelSelectMysql: ["store.store_id"],
      groupByCols: ["store.store_id"],
    },
    inventory: {
      name: "inventory",
      synonyms: ["สต็อก", "คลัง", "สำเนา", "แผ่น", "inventory", "stock", "copies"],
      pk: "inventory.inventory_id",
      defaultSelectSqlite: ["inventory.inventory_id", "inventory.film_id", "inventory.store_id"],
      defaultSelectMysql: ["inventory.inventory_id", "inventory.film_id", "inventory.store_id"],
      labelSelectSqlite: ["inventory.inventory_id"],
      labelSelectMysql: ["inventory.inventory_id"],
      groupByCols: ["inventory.inventory_id"],
    },
  },
  university: {
    student: {
      name: "student",
      synonyms: ["นักศึกษา", "นิสิต", "นักเรียน", "ผู้เรียน", "student", "students"],
      pk: "student.ID",
      defaultSelectSqlite: ["student.ID", "student.name", "student.dept_name", "student.tot_cred"],
      defaultSelectMysql: ["student.ID", "student.name", "student.dept_name", "student.tot_cred"],
      labelSelectSqlite: ["student.ID", "student.name", "student.dept_name"],
      labelSelectMysql: ["student.ID", "student.name", "student.dept_name"],
      groupByCols: ["student.ID", "student.name", "student.dept_name"],
      defaultMetricCol: "student.tot_cred",
    },
    instructor: {
      name: "instructor",
      synonyms: ["อาจารย์ผู้สอน", "อาจารย์", "ผู้สอน", "ครู", "instructor", "instructors", "professor", "professors", "teacher", "teachers", "faculty"],
      pk: "instructor.ID",
      defaultSelectSqlite: ["instructor.ID", "instructor.name", "instructor.dept_name", "instructor.salary"],
      defaultSelectMysql: ["instructor.ID", "instructor.name", "instructor.dept_name", "instructor.salary"],
      labelSelectSqlite: ["instructor.ID", "instructor.name", "instructor.dept_name"],
      labelSelectMysql: ["instructor.ID", "instructor.name", "instructor.dept_name"],
      groupByCols: ["instructor.ID", "instructor.name", "instructor.dept_name"],
      defaultMetricCol: "instructor.salary",
    },
    department: {
      name: "department",
      synonyms: ["ภาควิชา", "สาขาวิชา", "คณะ", "department", "departments", "dept"],
      pk: "department.dept_name",
      defaultSelectSqlite: ["department.dept_name", "department.building", "department.budget"],
      defaultSelectMysql: ["department.dept_name", "department.building", "department.budget"],
      labelSelectSqlite: ["department.dept_name"],
      labelSelectMysql: ["department.dept_name"],
      groupByCols: ["department.dept_name"],
      defaultMetricCol: "department.budget",
    },
    course: {
      name: "course",
      synonyms: ["รายวิชา", "วิชา", "คอร์ส", "หลักสูตร", "course", "courses", "subject", "subjects"],
      pk: "course.course_id",
      defaultSelectSqlite: ["course.course_id", "course.title", "course.dept_name", "course.credits"],
      defaultSelectMysql: ["course.course_id", "course.title", "course.dept_name", "course.credits"],
      labelSelectSqlite: ["course.course_id", "course.title"],
      labelSelectMysql: ["course.course_id", "course.title"],
      groupByCols: ["course.course_id", "course.title"],
      defaultMetricCol: "course.credits",
    },
    section: {
      name: "section",
      synonyms: ["เปิดสอน", "เซคชั่น", "กลุ่มเรียน", "รอบสอน", "section", "sections", "offered"],
      pk: "section.course_id",
      defaultSelectSqlite: [
        "section.course_id",
        "section.sec_id",
        "section.semester",
        "section.year",
        "section.building",
        "section.room_number",
      ],
      defaultSelectMysql: [
        "section.course_id",
        "section.sec_id",
        "section.semester",
        "section.year",
        "section.building",
        "section.room_number",
      ],
      labelSelectSqlite: ["section.course_id", "section.sec_id", "section.semester", "section.year"],
      labelSelectMysql: ["section.course_id", "section.sec_id", "section.semester", "section.year"],
      groupByCols: ["section.course_id", "section.sec_id", "section.semester", "section.year"],
    },
    classroom: {
      name: "classroom",
      synonyms: ["ห้องเรียน", "ห้อง", "อาคาร", "ตึก", "classroom", "classrooms", "room", "rooms", "building"],
      pk: "classroom.room_number",
      defaultSelectSqlite: ["classroom.building", "classroom.room_number", "classroom.capacity"],
      defaultSelectMysql: ["classroom.building", "classroom.room_number", "classroom.capacity"],
      labelSelectSqlite: ["classroom.building", "classroom.room_number"],
      labelSelectMysql: ["classroom.building", "classroom.room_number"],
      groupByCols: ["classroom.building", "classroom.room_number"],
      defaultMetricCol: "classroom.capacity",
    },
    takes: {
      name: "takes",
      synonyms: ["ลงทะเบียน", "การลงทะเบียน", "เรียนวิชา", "เกรด", "ผลการเรียน", "takes", "took", "taken", "enrolled", "enroll", "grade", "grades"],
      pk: "takes.ID",
      defaultSelectSqlite: ["takes.ID", "takes.course_id", "takes.semester", "takes.year", "takes.grade"],
      defaultSelectMysql: ["takes.ID", "takes.course_id", "takes.semester", "takes.year", "takes.grade"],
      labelSelectSqlite: ["takes.course_id", "takes.grade"],
      labelSelectMysql: ["takes.course_id", "takes.grade"],
      groupByCols: ["takes.ID", "takes.course_id"],
    },
    teaches: {
      name: "teaches",
      synonyms: ["การสอน", "สอนวิชา", "สอน", "teaches", "taught", "teach", "teaching"],
      pk: "teaches.ID",
      defaultSelectSqlite: ["teaches.ID", "teaches.course_id", "teaches.sec_id", "teaches.semester", "teaches.year"],
      defaultSelectMysql: ["teaches.ID", "teaches.course_id", "teaches.sec_id", "teaches.semester", "teaches.year"],
      labelSelectSqlite: ["teaches.ID", "teaches.course_id"],
      labelSelectMysql: ["teaches.ID", "teaches.course_id"],
      groupByCols: ["teaches.ID", "teaches.course_id"],
    },
    advisor: {
      name: "advisor",
      synonyms: ["อาจารย์ที่ปรึกษา", "ที่ปรึกษา", "advisor", "advisors", "advises"],
      pk: "advisor.s_ID",
      defaultSelectSqlite: ["advisor.s_ID", "advisor.i_ID"],
      defaultSelectMysql: ["advisor.s_ID", "advisor.i_ID"],
      labelSelectSqlite: ["advisor.s_ID", "advisor.i_ID"],
      labelSelectMysql: ["advisor.s_ID", "advisor.i_ID"],
      groupByCols: ["advisor.s_ID", "advisor.i_ID"],
    },
    prereq: {
      name: "prereq",
      synonyms: ["วิชาบังคับก่อน", "ตัวต่อ", "บังคับก่อน", "prerequisite", "prerequisites", "prereq", "prereqs"],
      pk: "prereq.course_id",
      defaultSelectSqlite: ["prereq.course_id", "prereq.prereq_id"],
      defaultSelectMysql: ["prereq.course_id", "prereq.prereq_id"],
      labelSelectSqlite: ["prereq.course_id", "prereq.prereq_id"],
      labelSelectMysql: ["prereq.course_id", "prereq.prereq_id"],
      groupByCols: ["prereq.course_id", "prereq.prereq_id"],
    },
    time_slot: {
      name: "time_slot",
      synonyms: ["ตารางเวลา", "เวลาเรียน", "ช่วงเวลา", "คาบเรียน", "time_slot", "time slot", "schedule"],
      pk: "time_slot.time_slot_id",
      defaultSelectSqlite: [
        "time_slot.time_slot_id",
        "time_slot.day",
        "time_slot.start_hr",
        "time_slot.start_min",
        "time_slot.end_hr",
        "time_slot.end_min",
      ],
      defaultSelectMysql: [
        "time_slot.time_slot_id",
        "time_slot.day",
        "time_slot.start_hr",
        "time_slot.start_min",
        "time_slot.end_hr",
        "time_slot.end_min",
      ],
      labelSelectSqlite: ["time_slot.time_slot_id", "time_slot.day"],
      labelSelectMysql: ["time_slot.time_slot_id", "time_slot.day"],
      groupByCols: ["time_slot.time_slot_id"],
    },
  },
};

const COLUMNS: Record<DatabaseId, ColumnDef[]> = {
  sakila: [
    { table: "film", column: "title", type: "string", synonyms: ["ชื่อหนัง", "ชื่อภาพยนตร์", "ชื่อเรื่อง", "title", "film title", "movie name"] },
    { table: "film", column: "length", type: "number", synonyms: ["ความยาว", "ยาว", "นาที", "length", "duration", "minutes", "longest", "shortest", "long"] },
    { table: "film", column: "rental_rate", type: "number", synonyms: ["ค่าเช่า", "ราคาเช่า", "อัตราค่าเช่า", "ราคา", "rental_rate", "rental rate", "price", "rate", "expensive", "cheapest"] },
    { table: "film", column: "replacement_cost", type: "number", synonyms: ["ค่าชดเชย", "ค่าปรับหาย", "replacement_cost", "replacement cost"] },
    { table: "film", column: "rental_duration", type: "number", synonyms: ["ระยะเวลาเช่า", "จำนวนวันเช่า", "rental_duration", "rental duration"] },
    { table: "film", column: "release_year", type: "number", synonyms: ["ปีที่ฉาย", "ปีฉาย", "release_year", "release year"] },
    { table: "film", column: "rating", type: "string", synonyms: ["เรท", "เรต", "เรตติ้ง", "rating", "rated"] },
    { table: "payment", column: "amount", type: "number", synonyms: ["ยอดชำระเงิน", "ยอดชำระ", "ยอดเงิน", "ยอดขาย", "รายได้", "จ่ายเงิน", "amount", "revenue", "sales", "spending", "paid", "grossing", "money"] },
    { table: "customer", column: "email", type: "string", synonyms: ["อีเมล", "email"] },
    { table: "customer", column: "active", type: "boolean", synonyms: ["สถานะ", "active"] },
    { table: "address", column: "phone", type: "string", synonyms: ["เบอร์โทร", "โทรศัพท์", "phone"] },
    { table: "address", column: "district", type: "string", synonyms: ["เขต", "อำเภอ", "district"] },
  ],
  university: [
    { table: "instructor", column: "salary", type: "number", synonyms: ["เงินเดือน", "ค่าตอบแทน", "salary", "salaries", "earning", "earn", "pay"] },
    { table: "student", column: "tot_cred", type: "number", synonyms: ["หน่วยกิตรวม", "หน่วยกิตสะสม", "tot_cred", "total credits"] },
    { table: "course", column: "credits", type: "number", synonyms: ["หน่วยกิต", "credits", "credit"] },
    { table: "course", column: "title", type: "string", synonyms: ["ชื่อวิชา", "ชื่อรายวิชา", "course title", "title"] },
    { table: "course", column: "course_id", type: "string", synonyms: ["รหัสวิชา", "course_id", "course code"] },
    { table: "department", column: "budget", type: "number", synonyms: ["งบประมาณ", "งบ", "budget"] },
    { table: "department", column: "building", type: "string", synonyms: ["อาคาร", "ตึก", "building"] },
    { table: "classroom", column: "capacity", type: "number", synonyms: ["ความจุ", "ที่นั่ง", "จุ", "capacity", "seats"] },
    { table: "classroom", column: "room_number", type: "string", synonyms: ["เลขห้อง", "room_number", "room number"] },
    { table: "section", column: "semester", type: "string", synonyms: ["เทอม", "ภาคเรียน", "semester"] },
    { table: "section", column: "year", type: "number", synonyms: ["ปีการศึกษา", "ปี", "year"] },
    { table: "takes", column: "grade", type: "string", synonyms: ["เกรด", "ผลการเรียน", "grade", "grades"] },
  ],
};

// Domain Value Dictionaries (Thai + English -> exact DB value)
const SAKILA_CATEGORIES: Array<[string, string[]]> = [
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
  ["New", ["หมวดใหม่", "category new", "new category"]],
  ["Sci-Fi", ["sci-fi", "scifi", "ไซไฟ", "วิทยาศาสตร์"]],
  ["Sports", ["sports", "sport", "กีฬา"]],
  ["Travel", ["travel", "ท่องเที่ยว"]],
];

const SAKILA_LANGUAGES: Array<[string, string[]]> = [
  ["English", ["ภาษาอังกฤษ", "english"]],
  ["Italian", ["ภาษาอิตาลี", "italian"]],
  ["Japanese", ["ภาษาญี่ปุ่น", "japanese"]],
  ["Mandarin", ["ภาษาจีน", "mandarin", "chinese"]],
  ["French", ["ภาษาฝรั่งเศส", "french"]],
  ["German", ["ภาษาเยอรมัน", "german"]],
];

const SAKILA_COUNTRIES: Array<[string, string[]]> = [
  ["Thailand", ["ประเทศไทย", "ประเทศ ไทย", "thailand"]],
  ["United States", ["สหรัฐอเมริกา", "อเมริกา", "united states", "usa"]],
  ["Japan", ["ประเทศญี่ปุ่น", "ญี่ปุ่น", "japan"]],
  ["India", ["อินเดีย", "india"]],
  ["China", ["ประเทศจีน", "จีน", "china"]],
  ["Canada", ["แคนาดา", "canada"]],
  ["United Kingdom", ["อังกฤษ", "สหราชอาณาจักร", "united kingdom", "uk"]],
  ["France", ["ฝรั่งเศส", "france"]],
  ["Germany", ["เยอรมนี", "เยอรมัน", "germany"]],
  ["Brazil", ["บราซิล", "brazil"]],
  ["Mexico", ["เม็กซิโก", "mexico"]],
  ["Australia", ["ออสเตรเลีย", "australia"]],
];

const UNI_DEPARTMENTS: Array<[string, string[]]> = [
  ["Comp. Sci.", ["comp. sci.", "comp sci", "computer science", "วิทยาการคอมพิวเตอร์", "คอมพิวเตอร์", "ภาควิชาคอม", "cs"]],
  ["Biology", ["biology", "ชีววิทยา", "ชีวะ"]],
  ["Elec. Eng.", ["elec. eng.", "elec eng", "electrical engineering", "วิศวกรรมไฟฟ้า", "ไฟฟ้า"]],
  ["Finance", ["finance", "การเงิน", "ไฟแนนซ์"]],
  ["History", ["history", "ประวัติศาสตร์"]],
  ["Music", ["music", "ดนตรี"]],
  ["Physics", ["physics", "ฟิสิกส์"]],
];

const UNI_BUILDINGS: Array<[string, string[]]> = [
  ["Packard", ["packard"]],
  ["Painter", ["painter"]],
  ["Taylor", ["taylor"]],
  ["Watson", ["watson"]],
];

// ============================================================================
// 3. HELPERS & GRAPH BFS JOIN PLANNER
// ============================================================================

function hasThai(text: string): boolean {
  return /[\u0E00-\u0E7F]/.test(text);
}

function escapeSqlLiteral(val: string): string {
  return val.replace(/'/g, "''");
}

function matchKeyword(lowerText: string, kw: string): boolean {
  const k = kw.toLowerCase();
  // Guard compound column false positives:
  // "credits" inside "total credits" belongs to student.tot_cred, not course.credits
  if (k === "credits" || k === "credit") {
    const stripped = lowerText.replace(/total\s+credits?/gi, "");
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(stripped);
  }
  // Pure ASCII word -> require word boundaries so "g" or "cs" or "pay" doesn't match inside unrelated English words
  if (/^[a-z0-9._\-\s]+$/.test(k)) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(lowerText);
  }
  // "หน่วยกิต" inside "หน่วยกิตรวม"/"หน่วยกิตสะสม" belongs to student.tot_cred, not course.credits
  if (k === "หน่วยกิต") {
    const stripped = lowerText.replace(/หน่วยกิตรวม|หน่วยกิตสะสม/g, "");
    return stripped.includes("หน่วยกิต");
  }
  // Guard Thai compound-word false positives:
  // "วิชา" inside "ภาควิชา"/"สาขาวิชา" is department, not course
  if (k === "วิชา") {
    const stripped = lowerText.replace(/ภาควิชา|สาขาวิชา/g, "");
    return stripped.includes("วิชา");
  }
  // "เช่า" inside "ค่าเช่า"/"ราคาเช่า"/"อัตราค่าเช่า"/"ระยะเวลาเช่า"/"วันเช่า" is film attribute, not rental table
  if (k === "เช่า") {
    const stripped = lowerText.replace(/อัตราค่าเช่า|ค่าเช่า|ราคาเช่า|ระยะเวลาเช่า/g, "");
    return stripped.includes("เช่า");
  }
  // "ที่อยู่" inside "ที่อยู่ใน"/"ที่อยู่ประเทศ" is a preposition, not address table
  if (k === "ที่อยู่") {
    const stripped = lowerText.replace(/ที่อยู่ใน|ที่อยู่ประเทศ/g, "");
    return stripped.includes("ที่อยู่");
  }
  return lowerText.includes(k);
}

/**
 * Dijkstra shortest path on FK graph from any table currently in `joinedSet` to `targetTable`.
 */
function findJoinPath(
  dbId: DatabaseId,
  joinedSet: Set<string>,
  targetTable: string,
  avoidTables: Set<string> = new Set()
): Array<{ table: string; on: string }> {
  if (joinedSet.has(targetTable)) return [];

  const edges = JOIN_GRAPHS[dbId];
  const adj = new Map<string, Array<{ next: string; on: string; weight: number }>>();
  for (const e of edges) {
    const w = e.weight ?? 1;
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from)!.push({ next: e.to, on: e.on, weight: w });
    adj.get(e.to)!.push({ next: e.from, on: e.on, weight: w });
  }

  const dist = new Map<string, number>();
  const prev = new Map<string, { parent: string; on: string }>();
  const visited = new Set<string>();
  const queue: Array<{ node: string; cost: number }> = [];

  for (const start of joinedSet) {
    dist.set(start, 0);
    queue.push({ node: start, cost: 0 });
  }

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const { node, cost } = queue.shift()!;
    if (visited.has(node)) continue;
    visited.add(node);
    if (node === targetTable) break;

    for (const edge of adj.get(node) ?? []) {
      if (visited.has(edge.next)) continue;
      const penalty = avoidTables.has(edge.next) && edge.next !== targetTable ? 50 : 0;
      const nextCost = cost + edge.weight + penalty;
      if (nextCost < (dist.get(edge.next) ?? Infinity)) {
        dist.set(edge.next, nextCost);
        prev.set(edge.next, { parent: node, on: edge.on });
        queue.push({ node: edge.next, cost: nextCost });
      }
    }
  }

  if (!prev.has(targetTable)) return [];

  const steps: Array<{ table: string; on: string }> = [];
  let cur = targetTable;
  while (prev.has(cur)) {
    const p = prev.get(cur)!;
    steps.push({ table: cur, on: p.on });
    cur = p.parent;
  }
  steps.reverse();
  return steps;
}

function buildJoins(
  dbId: DatabaseId,
  baseTable: string,
  requiredTables: string[],
  avoidTables: Set<string> = new Set(),
  joinType: "INNER JOIN" | "LEFT JOIN" = "INNER JOIN"
): { joinClauses: string[]; joinedTables: string[] } {
  const joined = new Set<string>([baseTable]);
  const clauses: string[] = [];

  for (const t of requiredTables) {
    if (joined.has(t)) continue;
    const path = findJoinPath(dbId, joined, t, avoidTables);
    for (const step of path) {
      if (!joined.has(step.table)) {
        joined.add(step.table);
        clauses.push(`${joinType} ${step.table} ON ${step.on}`);
      }
    }
  }

  return { joinClauses: clauses, joinedTables: [...joined] };
}

// ============================================================================
// 4. SPECIAL RELATIONAL PATTERN HANDLERS (Anti-Joins, Self-Joins, Subqueries)
// ============================================================================

function trySpecialPatterns(
  dbId: DatabaseId,
  rawQuestion: string,
  lower: string,
  lang: "th" | "en"
): NlToSqlResult | null {
  // --- SAKILA SPECIAL PATTERNS ---
  if (dbId === "sakila") {
    // 1. Films never rented
    if (
      (matchKeyword(lower, "film") || matchKeyword(lower, "films") || matchKeyword(lower, "movie") || lower.includes("หนัง") || lower.includes("ภาพยนตร์")) &&
      (lower.includes("ไม่เคยถูกเช่า") ||
        lower.includes("ไม่เคยเช่า") ||
        lower.includes("ไม่มีคนเช่า") ||
        lower.includes("ยังไม่เคยเช่า") ||
        matchKeyword(lower, "never rented") ||
        matchKeyword(lower, "not rented") ||
        matchKeyword(lower, "never been rented"))
    ) {
      const sql = `SELECT film.film_id, film.title, film.rating, film.rental_rate\nFROM film\nWHERE film.film_id NOT IN (\n  SELECT DISTINCT inventory.film_id\n  FROM inventory\n  INNER JOIN rental ON inventory.inventory_id = rental.inventory_id\n)\nORDER BY film.title ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "ค้นหาภาพยนตร์จากตาราง film ที่ film_id ไม่ปรากฏอยู่ในรายการเช่า (เชื่อม inventory กับ rental ด้วย Subquery NOT IN)"
            : "Finds all films whose film_id does not appear in any rental record via a NOT IN subquery across inventory and rental.",
        tablesUsed: ["film", "inventory", "rental"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Anti-Join / NOT IN Subquery",
          matchedEntities: ["หนัง/film → film", "ไม่เคยถูกเช่า → NOT IN (inventory ⋈ rental)"],
          joinPath: ["film", "inventory", "rental"],
          filters: ["film.film_id NOT IN (rented film_ids)"],
          aggregations: [],
          groupBy: [],
          orderBy: ["film.title ASC"],
          limit: null,
        },
      };
    }

    // 2. Unreturned rentals (return_date IS NULL)
    if (
      (lower.includes("ยังไม่คืน") ||
        lower.includes("ไม่คืน") ||
        lower.includes("ค้างคืน") ||
        matchKeyword(lower, "not returned") ||
        matchKeyword(lower, "unreturned") ||
        matchKeyword(lower, "haven't returned")) &&
      (lower.includes("เช่า") || lower.includes("หนัง") || lower.includes("ลูกค้า") || matchKeyword(lower, "rental") || matchKeyword(lower, "film") || matchKeyword(lower, "customer"))
    ) {
      const sql = `SELECT\n  rental.rental_id,\n  CONCAT(customer.first_name, ' ', customer.last_name) AS customer_name,\n  film.title,\n  rental.rental_date\nFROM rental\nINNER JOIN customer ON rental.customer_id = customer.customer_id\nINNER JOIN inventory ON rental.inventory_id = inventory.inventory_id\nINNER JOIN film ON inventory.film_id = film.film_id\nWHERE rental.return_date IS NULL\nORDER BY rental.rental_date DESC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "ดึงรายการเช่าที่ยังไม่ได้คืน (return_date IS NULL) พร้อมชื่อลูกค้าและชื่อภาพยนตร์"
            : "Lists all rentals that have not been returned yet (return_date IS NULL) along with customer name and film title.",
        tablesUsed: ["rental", "customer", "inventory", "film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "IS NULL Filter + Multi-Table JOIN",
          matchedEntities: ["ยังไม่คืน → return_date IS NULL", "ลูกค้า → customer", "หนัง → film"],
          joinPath: ["rental", "customer", "inventory", "film"],
          filters: ["rental.return_date IS NULL"],
          aggregations: [],
          groupBy: [],
          orderBy: ["rental.rental_date DESC"],
          limit: null,
        },
      };
    }

    // 3. Films longer / more expensive than average
    if (
      (lower.includes("สูงกว่าค่าเฉลี่ย") ||
        lower.includes("มากกว่าค่าเฉลี่ย") ||
        lower.includes("ยาวกว่าค่าเฉลี่ย") ||
        lower.includes("แพงกว่าค่าเฉลี่ย") ||
        matchKeyword(lower, "above average") ||
        matchKeyword(lower, "longer than average") ||
        matchKeyword(lower, "higher than average")) &&
      (lower.includes("หนัง") || lower.includes("ภาพยนตร์") || matchKeyword(lower, "film") || matchKeyword(lower, "movie"))
    ) {
      const isPrice = lower.includes("ราคา") || lower.includes("ค่าเช่า") || lower.includes("แพง") || matchKeyword(lower, "rate") || matchKeyword(lower, "price");
      const col = isPrice ? "rental_rate" : "length";
      const sql = `SELECT film.film_id, film.title, film.rating, film.${col}\nFROM film\nWHERE film.${col} > (SELECT AVG(${col}) FROM film)\nORDER BY film.${col} DESC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? `ค้นหาภาพยนตร์ที่มีค่า ${col} สูงกว่าค่าเฉลี่ยของภาพยนตร์ทั้งหมดโดยใช้ Scalar Subquery`
            : `Finds all films whose ${col} exceeds the overall average using a scalar subquery.`,
        tablesUsed: ["film"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Scalar Subquery (> AVG)",
          matchedEntities: [`หนัง/film → film`, `สูงกว่าค่าเฉลี่ย → > AVG(${col})`],
          joinPath: ["film"],
          filters: [`film.${col} > (SELECT AVG(${col}) FROM film)`],
          aggregations: [`AVG(${col})`],
          groupBy: [],
          orderBy: [`film.${col} DESC`],
          limit: null,
        },
      };
    }
  }

  // --- UNIVERSITY SPECIAL PATTERNS ---
  if (dbId === "university") {
    // 1. Courses with prerequisites (self-join on course via prereq)
    if (
      lower.includes("วิชาบังคับก่อน") ||
      lower.includes("บังคับก่อน") ||
      lower.includes("ตัวต่อ") ||
      matchKeyword(lower, "prerequisite") ||
      matchKeyword(lower, "prerequisites") ||
      matchKeyword(lower, "prereq")
    ) {
      const sql = `SELECT\n  c.course_id,\n  c.title AS course_title,\n  p.prereq_id,\n  cp.title AS prereq_title\nFROM prereq AS p\nINNER JOIN course AS c ON p.course_id = c.course_id\nINNER JOIN course AS cp ON p.prereq_id = cp.course_id\nORDER BY c.course_id ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "เชื่อมตาราง prereq กับตาราง course สองครั้ง (Self-Join) เพื่อแสดงทั้งชื่อรายวิชาหลักและชื่อวิชาบังคับก่อน"
            : "Joins prereq with course twice (self-join) to display each course title alongside its prerequisite course title.",
        tablesUsed: ["prereq", "course"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Self-Join (Course Prerequisites)",
          matchedEntities: ["วิชาบังคับก่อน/prereq → prereq", "รายวิชา → course (c, cp)"],
          joinPath: ["prereq", "course AS c", "course AS cp"],
          filters: [],
          aggregations: [],
          groupBy: [],
          orderBy: ["c.course_id ASC"],
          limit: null,
        },
      };
    }

    // 2. Students with advisors
    if (
      lower.includes("อาจารย์ที่ปรึกษา") ||
      lower.includes("ที่ปรึกษา") ||
      matchKeyword(lower, "advisor") ||
      matchKeyword(lower, "advisors")
    ) {
      const deptMatch = extractUniversityDept(lower);
      const whereClause = deptMatch ? `\nWHERE student.dept_name = '${escapeSqlLiteral(deptMatch)}'` : "";
      const sql = `SELECT\n  student.ID AS student_id,\n  student.name AS student_name,\n  student.dept_name AS student_dept,\n  instructor.name AS advisor_name,\n  instructor.dept_name AS advisor_dept\nFROM student\nINNER JOIN advisor ON student.ID = advisor.s_ID\nINNER JOIN instructor ON advisor.i_ID = instructor.ID${whereClause}\nORDER BY student.name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "เชื่อมตาราง student กับ instructor ผ่านตาราง advisor เพื่อแสดงรายชื่อนักศึกษาและอาจารย์ที่ปรึกษา"
            : "Joins student and instructor via the advisor table to show each student with their advisor.",
        tablesUsed: ["student", "advisor", "instructor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Relational Lookup (Advisor JOIN)",
          matchedEntities: ["นักศึกษา → student", "อาจารย์ที่ปรึกษา → advisor ⋈ instructor"],
          joinPath: ["student", "advisor", "instructor"],
          filters: deptMatch ? [`student.dept_name = '${deptMatch}'`] : [],
          aggregations: [],
          groupBy: [],
          orderBy: ["student.name ASC"],
          limit: null,
        },
      };
    }

    // 3. Instructors earning above average (overall OR department average)
    if (
      (lower.includes("อาจารย์") || matchKeyword(lower, "instructor") || matchKeyword(lower, "instructors") || matchKeyword(lower, "professor")) &&
      (lower.includes("สูงกว่าค่าเฉลี่ย") ||
        lower.includes("มากกว่าค่าเฉลี่ย") ||
        lower.includes("เกินค่าเฉลี่ย") ||
        matchKeyword(lower, "above average") ||
        matchKeyword(lower, "above department average") ||
        matchKeyword(lower, "higher than average") ||
        matchKeyword(lower, "greater than average"))
    ) {
      const perDept =
        lower.includes("ค่าเฉลี่ยของภาควิชา") ||
        lower.includes("ค่าเฉลี่ยแต่ละภาควิชา") ||
        lower.includes("ค่าเฉลี่ยในภาควิชา") ||
        matchKeyword(lower, "department average") ||
        matchKeyword(lower, "dept average") ||
        matchKeyword(lower, "their department");

      if (perDept) {
        const sql = `SELECT i.ID, i.name, i.dept_name, i.salary\nFROM instructor AS i\nWHERE i.salary > (\n  SELECT AVG(i2.salary)\n  FROM instructor AS i2\n  WHERE i2.dept_name = i.dept_name\n)\nORDER BY i.dept_name ASC, i.salary DESC;`;
        return {
          sql,
          mysqlSql: sql,
          explanation:
            lang === "th"
              ? "ค้นหาอาจารย์ที่มีเงินเดือนสูงกว่าค่าเฉลี่ยของภาควิชาตนเองด้วย Correlated Subquery"
              : "Finds instructors earning more than the average salary of their own department using a correlated subquery.",
          tablesUsed: ["instructor"],
          warnings: [],
          parseTrace: {
            language: lang,
            intent: "Correlated Subquery (> Dept AVG)",
            matchedEntities: ["อาจารย์ → instructor", "สูงกว่าค่าเฉลี่ยของภาควิชา → Correlated AVG(salary)"],
            joinPath: ["instructor"],
            filters: ["i.salary > AVG(salary) per dept_name"],
            aggregations: ["AVG(salary)"],
            groupBy: [],
            orderBy: ["i.dept_name ASC", "i.salary DESC"],
            limit: null,
          },
        };
      } else {
        const sql = `SELECT instructor.ID, instructor.name, instructor.dept_name, instructor.salary\nFROM instructor\nWHERE instructor.salary > (SELECT AVG(salary) FROM instructor)\nORDER BY instructor.salary DESC;`;
        return {
          sql,
          mysqlSql: sql,
          explanation:
            lang === "th"
              ? "ค้นหาอาจารย์ที่มีเงินเดือนสูงกว่าค่าเฉลี่ยของอาจารย์ทั้งหมดโดยใช้ Subquery เปรียบเทียบกับ AVG(salary)"
              : "Finds all instructors whose salary is higher than the overall average salary using a scalar subquery.",
          tablesUsed: ["instructor"],
          warnings: [],
          parseTrace: {
            language: lang,
            intent: "Scalar Subquery (> Overall AVG)",
            matchedEntities: ["อาจารย์ → instructor", "เงินเดือนสูงกว่าค่าเฉลี่ย → > AVG(salary)"],
            joinPath: ["instructor"],
            filters: ["instructor.salary > (SELECT AVG(salary) FROM instructor)"],
            aggregations: ["AVG(salary)"],
            groupBy: [],
            orderBy: ["instructor.salary DESC"],
            limit: null,
          },
        };
      }
    }

    // 4. Students who never took any course / Instructors who never taught
    if (
      (lower.includes("ไม่เคยลงทะเบียน") ||
        lower.includes("ยังไม่ได้ลงทะเบียน") ||
        lower.includes("ไม่ได้ลงทะเบียน") ||
        matchKeyword(lower, "never took") ||
        matchKeyword(lower, "not enrolled") ||
        matchKeyword(lower, "no courses")) &&
      (lower.includes("นักศึกษา") || lower.includes("นิสิต") || matchKeyword(lower, "student") || matchKeyword(lower, "students"))
    ) {
      const sql = `SELECT student.ID, student.name, student.dept_name, student.tot_cred\nFROM student\nWHERE student.ID NOT IN (SELECT DISTINCT ID FROM takes)\nORDER BY student.name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "ค้นหานักศึกษาที่ยังไม่มีประวัติการลงทะเบียนในตาราง takes ด้วย Subquery NOT IN"
            : "Finds all students who have no enrollment records in the takes table using NOT IN.",
        tablesUsed: ["student", "takes"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Anti-Join / NOT IN Subquery",
          matchedEntities: ["นักศึกษา → student", "ไม่เคยลงทะเบียน → NOT IN (takes)"],
          joinPath: ["student", "takes"],
          filters: ["student.ID NOT IN (SELECT DISTINCT ID FROM takes)"],
          aggregations: [],
          groupBy: [],
          orderBy: ["student.name ASC"],
          limit: null,
        },
      };
    }

    if (
      (lower.includes("ไม่เคยสอน") ||
        lower.includes("ไม่ได้สอน") ||
        matchKeyword(lower, "never taught") ||
        matchKeyword(lower, "not taught")) &&
      (lower.includes("อาจารย์") || matchKeyword(lower, "instructor") || matchKeyword(lower, "instructors"))
    ) {
      const sql = `SELECT instructor.ID, instructor.name, instructor.dept_name, instructor.salary\nFROM instructor\nWHERE instructor.ID NOT IN (SELECT DISTINCT ID FROM teaches)\nORDER BY instructor.name ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "ค้นหาอาจารย์ที่ยังไม่มีประวัติการสอนในตาราง teaches ด้วย Subquery NOT IN"
            : "Finds all instructors who have never taught a section (ID not in teaches).",
        tablesUsed: ["instructor", "teaches"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Anti-Join / NOT IN Subquery",
          matchedEntities: ["อาจารย์ → instructor", "ไม่เคยสอน → NOT IN (teaches)"],
          joinPath: ["instructor", "teaches"],
          filters: ["instructor.ID NOT IN (SELECT DISTINCT ID FROM teaches)"],
          aggregations: [],
          groupBy: [],
          orderBy: ["instructor.name ASC"],
          limit: null,
        },
      };
    }

    // 5. Sections / courses offered in a specific semester/year with instructor & classroom
    if (
      (lower.includes("เปิดสอน") || matchKeyword(lower, "offered") || matchKeyword(lower, "section") || matchKeyword(lower, "sections")) &&
      (lower.includes("อาจารย์") || lower.includes("ผู้สอน") || lower.includes("ห้อง") || lower.includes("อาคาร") || matchKeyword(lower, "instructor") || matchKeyword(lower, "room"))
    ) {
      const filters: string[] = [];
      const semMatch = lower.match(/\b(fall|spring|summer|winter)\b/i);
      if (semMatch) {
        const sem = semMatch[1][0].toUpperCase() + semMatch[1].slice(1).toLowerCase();
        filters.push(`section.semester = '${sem}'`);
      }
      const yearMatch = lower.match(/\b(20\d{2}|19\d{2})\b/);
      if (yearMatch) {
        filters.push(`section.year = ${yearMatch[1]}`);
      }
      const dept = extractUniversityDept(lower);
      if (dept) {
        filters.push(`course.dept_name = '${escapeSqlLiteral(dept)}'`);
      }
      const whereClause = filters.length ? `\nWHERE ${filters.join("\n  AND ")}` : "";
      const sql = `SELECT\n  section.course_id,\n  course.title,\n  section.sec_id,\n  section.semester,\n  section.year,\n  instructor.name AS instructor_name,\n  section.building,\n  section.room_number\nFROM section\nINNER JOIN course ON section.course_id = course.course_id\nLEFT JOIN teaches ON section.course_id = teaches.course_id AND section.sec_id = teaches.sec_id AND section.semester = teaches.semester AND section.year = teaches.year\nLEFT JOIN instructor ON teaches.ID = instructor.ID${whereClause}\nORDER BY section.year DESC, section.semester ASC, section.course_id ASC;`;
      return {
        sql,
        mysqlSql: sql,
        explanation:
          lang === "th"
            ? "เชื่อมตาราง section, course, teaches และ instructor เพื่อแสดงรายวิชาที่เปิดสอน พร้อมชื่อผู้สอน อาคาร และเลขห้อง"
            : "Joins section, course, teaches, and instructor to show offered sections along with instructor name, building, and room number.",
        tablesUsed: ["section", "course", "teaches", "instructor"],
        warnings: [],
        parseTrace: {
          language: lang,
          intent: "Multi-Table JOIN (Course Offerings)",
          matchedEntities: ["เปิดสอน → section", "รายวิชา → course", "ผู้สอน → teaches ⋈ instructor"],
          joinPath: ["section", "course", "teaches", "instructor"],
          filters,
          aggregations: [],
          groupBy: [],
          orderBy: ["section.year DESC", "section.semester ASC", "section.course_id ASC"],
          limit: null,
        },
      };
    }
  }

  return null;
}

function extractUniversityDept(lower: string): string | null {
  for (const [deptName, synonyms] of UNI_DEPARTMENTS) {
    if (synonyms.some((s) => matchKeyword(lower, s))) {
      return deptName;
    }
  }
  return null;
}

// ============================================================================
// 5. GENERAL RULE-BASED COMPILER (ENTITY -> FILTERS -> AGG/GROUP -> BFS JOIN -> SQL)
// ============================================================================

interface ExtractedFilter {
  table: string;
  clause: string;
  label: string;
}

function extractLimit(lower: string): number | null {
  const patterns = [
    /(?:top|first|limit)\s+(\d+)/i,
    /(\d+)\s*(?:อันดับแรก|อันดับ|คนแรก|เรื่องแรก|รายการแรก|แถวแรก|แถว|ชื่อแรก|วิชาแรก)/,
    /(?:แค่|เพียง|เอา|แสดง)\s*(\d+)\s*(?:คน|เรื่อง|รายการ|แถว|วิชา|อันดับ)/,
  ];
  for (const p of patterns) {
    const m = lower.match(p);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > 0 && n <= 1000) return n;
    }
  }
  return null;
}

function extractFilters(
  dbId: DatabaseId,
  rawQuestion: string,
  lower: string,
  matchedTables: Set<string>
): ExtractedFilter[] {
  const filters: ExtractedFilter[] = [];

  if (dbId === "sakila") {
    // 1. Film rating (PG-13, NC-17, PG, G, R)
    const ratingMatch = rawQuestion.match(
      /(?:เรท|เรต|เรตติ้ง|rating|rated)\s*(?:=|is|เป็น|:)?\s*['"]?(PG-13|NC-17|PG|G|R)['"]?\b/i
    ) || rawQuestion.match(/\b(PG-13|NC-17)\b/i);
    if (ratingMatch) {
      const r = ratingMatch[1].toUpperCase();
      filters.push({
        table: "film",
        clause: `film.rating = '${r}'`,
        label: `เรท = '${r}'`,
      });
    }

    // 2. Film categories (16 categories in EN/TH — supports single or multiple categories with IN)
    const matchedCats: string[] = [];
    for (const [catName, synonyms] of SAKILA_CATEGORIES) {
      if (synonyms.some((s) => matchKeyword(lower, s))) {
        matchedCats.push(catName);
      }
    }
    if (matchedCats.length === 1) {
      filters.push({
        table: "category",
        clause: `category.name = '${matchedCats[0]}'`,
        label: `หมวดหมู่ = '${matchedCats[0]}'`,
      });
    } else if (matchedCats.length >= 2) {
      filters.push({
        table: "category",
        clause: `category.name IN (${matchedCats.map((c) => `'${c}'`).join(", ")})`,
        label: `หมวดหมู่ IN (${matchedCats.join(", ")})`,
      });
    }

    // 3. Language
    for (const [langName, synonyms] of SAKILA_LANGUAGES) {
      if (synonyms.some((s) => matchKeyword(lower, s))) {
        filters.push({
          table: "language",
          clause: `language.name = '${langName}'`,
          label: `ภาษา = '${langName}'`,
        });
        break;
      }
    }

    // 4. Country name (supports single or multiple countries with IN)
    const matchedCountries: string[] = [];
    for (const [countryName, synonyms] of SAKILA_COUNTRIES) {
      if (synonyms.some((s) => matchKeyword(lower, s))) {
        matchedCountries.push(countryName);
      }
    }
    if (matchedCountries.length === 1) {
      filters.push({
        table: "country",
        clause: `country.country = '${matchedCountries[0]}'`,
        label: `ประเทศ = '${matchedCountries[0]}'`,
      });
    } else if (matchedCountries.length >= 2) {
      filters.push({
        table: "country",
        clause: `country.country IN (${matchedCountries.map((c) => `'${c}'`).join(", ")})`,
        label: `ประเทศ IN (${matchedCountries.join(", ")})`,
      });
    }

    // 5. Customer active / inactive
    if (lower.includes("ไม่ใช้งาน") || matchKeyword(lower, "inactive")) {
      filters.push({
        table: "customer",
        clause: "customer.active = 0",
        label: "customer.active = 0",
      });
    } else if (lower.includes("ใช้งานอยู่") || matchKeyword(lower, "active customers")) {
      filters.push({
        table: "customer",
        clause: "customer.active = 1",
        label: "customer.active = 1",
      });
    }

    // 6. Store ID
    const storeMatch = lower.match(/(?:สาขา|ร้าน|store)\s*(?:ที่|หมายเลข|#|=|id)?\s*(\d+)/i);
    if (storeMatch && (storeMatch[1] === "1" || storeMatch[1] === "2")) {
      filters.push({
        table: "store",
        clause: `store.store_id = ${storeMatch[1]}`,
        label: `store_id = ${storeMatch[1]}`,
      });
    }

    // 7. Staff ID
    const staffMatch = lower.match(/(?:staff_id|staff|พนักงาน)\s*(?:ที่|หมายเลข|#|=)?\s*(\d+)/i);
    if (staffMatch && (staffMatch[1] === "1" || staffMatch[1] === "2")) {
      const target = matchedTables.has("rental") ? "rental" : matchedTables.has("payment") ? "payment" : "staff";
      filters.push({
        table: target,
        clause: `${target}.staff_id = ${staffMatch[1]}`,
        label: `staff_id = ${staffMatch[1]}`,
      });
    }

    // 8. Date / Month / Quarter / Year Range on rental or payment
    const dr = extractDateRange(rawQuestion);
    if (dr) {
      const useReturn = lower.includes("return_date") || lower.includes("return date") || lower.includes("วันที่คืน");
      const usePayment =
        !useReturn &&
        (matchedTables.has("payment") && !matchedTables.has("rental") ||
          lower.includes("payment_date") ||
          lower.includes("payment") ||
          lower.includes("ชำระเงิน") ||
          lower.includes("ยอดเงิน"));
      const dateTable = usePayment ? "payment" : "rental";
      const dateCol = useReturn ? "return_date" : usePayment ? "payment_date" : "rental_date";
      filters.push({
        table: dateTable,
        clause: `${dateTable}.${dateCol} >= '${dr.start}' AND ${dateTable}.${dateCol} ${dr.endOp} '${dr.end}'`,
        label: `${dateCol} (${dr.label})`,
      });
    }
  }

  if (dbId === "university") {
    // 1. Department (supports single or multiple departments with IN)
    const matchedDepts: string[] = [];
    for (const [deptName, synonyms] of UNI_DEPARTMENTS) {
      if (synonyms.some((s) => matchKeyword(lower, s))) {
        matchedDepts.push(deptName);
      }
    }
    if (matchedDepts.length > 0) {
      const deptOwner =
        lower.includes("วิชาในภาควิชา") ||
        lower.includes("วิชาของภาควิชา") ||
        matchKeyword(lower, "course in") ||
        matchKeyword(lower, "courses in") ||
        matchKeyword(lower, "comp. sci. courses") ||
        (matchedTables.has("course") && !matchedTables.has("instructor") && !lower.includes("นักศึกษาภาควิชา") && !lower.includes("นักศึกษาในภาควิชา"))
          ? "course"
          : matchedTables.has("instructor") && !matchedTables.has("student")
          ? "instructor"
          : matchedTables.has("student")
          ? "student"
          : "department";

      if (matchedDepts.length === 1) {
        filters.push({
          table: deptOwner,
          clause: `${deptOwner}.dept_name = '${escapeSqlLiteral(matchedDepts[0])}'`,
          label: `${deptOwner}.dept_name = '${matchedDepts[0]}'`,
        });
      } else {
        filters.push({
          table: deptOwner,
          clause: `${deptOwner}.dept_name IN (${matchedDepts.map((d) => `'${escapeSqlLiteral(d)}'`).join(", ")})`,
          label: `${deptOwner}.dept_name IN (${matchedDepts.join(", ")})`,
        });
      }
    }

    // 2. Semester
    const semMatch = lower.match(/\b(fall|spring|summer|winter)\b/i);
    if (semMatch) {
      const sem = semMatch[1][0].toUpperCase() + semMatch[1].slice(1).toLowerCase();
      const target = matchedTables.has("takes") ? "takes" : matchedTables.has("teaches") ? "teaches" : "section";
      filters.push({
        table: target,
        clause: `${target}.semester = '${sem}'`,
        label: `semester = '${sem}'`,
      });
    }

    // 3. Year (e.g. 2009, 2010)
    const yearMatch = lower.match(/(?:ปี|year|fall|spring|summer|winter)?\s*\b(200\d|201\d)\b/i);
    if (yearMatch) {
      const target = matchedTables.has("takes") ? "takes" : matchedTables.has("teaches") ? "teaches" : "section";
      filters.push({
        table: target,
        clause: `${target}.year = ${yearMatch[1]}`,
        label: `year = ${yearMatch[1]}`,
      });
    }

    // 4. Building
    for (const [bName, syns] of UNI_BUILDINGS) {
      if (syns.some((s) => matchKeyword(lower, s))) {
        const target = matchedTables.has("department") && !matchedTables.has("classroom") && !matchedTables.has("section")
          ? "department"
          : matchedTables.has("section")
          ? "section"
          : "classroom";
        filters.push({
          table: target,
          clause: `${target}.building = '${bName}'`,
          label: `building = '${bName}'`,
        });
        break;
      }
    }

    // 5. Grade (e.g. เกรด A, grade B+)
    const gradeMatch = rawQuestion.match(/(?:เกรด|grade)\s*(?:=|เป็น|is)?\s*['"]?([ABCDF][+-]?)['"]?(?![a-zA-Z])/i);
    if (gradeMatch) {
      const g = gradeMatch[1].toUpperCase();
      filters.push({
        table: "takes",
        clause: `takes.grade = '${g}'`,
        label: `grade = '${g}'`,
      });
    }

    // 6. Course ID code (e.g. CS-101, BIO-301)
    const courseCodeMatch = rawQuestion.match(/\b([A-Z]{2,4}-\d{3})\b/);
    if (courseCodeMatch) {
      filters.push({
        table: "course",
        clause: `course.course_id = '${courseCodeMatch[1]}'`,
        label: `course_id = '${courseCodeMatch[1]}'`,
      });
    }
  }

  // Numeric comparisons (BETWEEN, >, >=, <, <=, =) bound to matched numeric columns
  const numericCols = COLUMNS[dbId].filter((c) => c.type === "number");
  for (const col of numericCols) {
    const matchedSyn = col.synonyms.find((s) => matchKeyword(lower, s));
    if (!matchedSyn) continue;

    // Avoid binding "ปี" / "year" if already handled as exact year in university
    if (col.column === "year" && filters.some((f) => f.clause.includes(".year"))) continue;

    // Look for BETWEEN X and Y
    const betweenRe = /(?:ระหว่าง|between)\s*(\d+(?:\.\d+)?)\s*(?:ถึง|และ|-|and|to)\s*(\d+(?:\.\d+)?)/i;
    const bm = lower.match(betweenRe);
    if (bm) {
      filters.push({
        table: col.table,
        clause: `${col.table}.${col.column} BETWEEN ${bm[1]} AND ${bm[2]}`,
        label: `${col.column} BETWEEN ${bm[1]} AND ${bm[2]}`,
      });
      continue;
    }

    // Look for comparison operators near the column synonym or globally if only 1 numeric col matched
    const compSpecs: Array<{ op: string; regex: RegExp }> = [
      { op: "<>", regex: /(?:ไม่เท่ากับ|not equal to|!=|<>)\s*(\d+(?:\.\d+)?)/i },
      { op: ">=", regex: /(?:อย่างน้อย|ตั้งแต่|มากกว่าหรือเท่ากับ|at least|or more|>=)\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:or more|ขึ้นไป)/i },
      { op: "<=", regex: /(?:ไม่เกิน|น้อยกว่าหรือเท่ากับ|at most|<=)\s*(\d+(?:\.\d+)?)/i },
      { op: ">", regex: /(?:มากกว่า|เกิน|สูงกว่า|ยาวกว่า|แพงกว่า|more than|greater than|longer than|higher than|over|above|>)\s*(\d+(?:\.\d+)?)/i },
      { op: "<", regex: /(?:น้อยกว่า|ต่ำกว่า|สั้นกว่า|ถูกกว่า|less than|shorter than|lower than|under|below|<)\s*(\d+(?:\.\d+)?)/i },
      { op: "=", regex: /(?:เท่ากับ|equals|=|of)\s*(\d+(?:\.\d+)?)/i },
    ];

    for (const spec of compSpecs) {
      const m = lower.match(spec.regex);
      if (m) {
        const val = m[1] || m[2];
        if (!val) continue;
        // Don't accidentally capture "10 อันดับแรก", "2005" year, or "at least 40 films" (HAVING) into WHERE
        if (lower.includes(`${val} อันดับ`) || lower.includes(`top ${val}`)) continue;
        if (/^(19|20)\d{2}$/.test(val) && col.column !== "year" && col.column !== "release_year") continue;
        if (new RegExp(`${val}\\s*(?:films|rentals|ครั้ง|เรื่อง|วิชา|courses)`, "i").test(lower) && col.column !== "length" && col.column !== "credits") continue;
        // Avoid duplicating same numeric value across multiple columns
        if (filters.some((f) => f.clause.endsWith(` ${val}`))) continue;

        filters.push({
          table: col.table,
          clause: `${col.table}.${col.column} ${spec.op} ${val}`,
          label: `${col.column} ${spec.op} ${val}`,
        });
        break;
      }
    }
  }

  // Quoted text search (e.g., ชื่อ "DRAGON" / มีคำว่า 'LOVE' / ขึ้นต้นด้วย 'A')
  const startsWithMatch = rawQuestion.match(/(?:ขึ้นต้นด้วย|starts with|begins with)\s*['"]?([A-Za-z0-9\u0E00-\u0E7F]+)['"]?/i);
  if (startsWithMatch) {
    const prefix = escapeSqlLiteral(startsWithMatch[1]);
    const target =
      dbId === "sakila"
        ? matchedTables.has("actor")
          ? { table: "actor", col: "first_name" }
          : matchedTables.has("customer")
          ? { table: "customer", col: "first_name" }
          : { table: "film", col: "title" }
        : matchedTables.has("instructor")
        ? { table: "instructor", col: "name" }
        : matchedTables.has("course")
        ? { table: "course", col: "title" }
        : { table: "student", col: "name" };

    filters.push({
      table: target.table,
      clause: `LOWER(${target.table}.${target.col}) LIKE LOWER('${prefix}%')`,
      label: `${target.col} ขึ้นต้นด้วย '${prefix}'`,
    });
  } else {
    const containsMatch = rawQuestion.match(/(?:มีคำว่า|contains|like)\s*['"]([^'"]+)['"]/i) ||
      rawQuestion.match(/(?:มีคำว่า|contains)\s+([A-Za-z0-9]+)/i);
    if (containsMatch) {
      const term = escapeSqlLiteral(containsMatch[1]);
      const target =
        dbId === "sakila"
          ? matchedTables.has("actor")
            ? { table: "actor", col: "first_name" }
            : matchedTables.has("customer")
            ? { table: "customer", col: "first_name" }
            : { table: "film", col: "title" }
          : matchedTables.has("course")
          ? { table: "course", col: "title" }
          : matchedTables.has("instructor")
          ? { table: "instructor", col: "name" }
          : { table: "student", col: "name" };

      filters.push({
        table: target.table,
        clause: `LOWER(${target.table}.${target.col}) LIKE LOWER('%${term}%')`,
        label: `${target.col} มีคำว่า '${term}'`,
      });
    }
  }

  return filters;
}

function applyWrappers(
  res: NlToSqlResult,
  raw: string,
  lower: string,
  lang: "th" | "en"
): NlToSqlResult {
  // Don't double-wrap DDL or already-wrapped CTE/EXPLAIN
  const upperSql = res.sql.trim().toUpperCase();
  if (
    upperSql.startsWith("CREATE ") ||
    upperSql.startsWith("EXPLAIN ") ||
    upperSql.startsWith("WITH ")
  ) {
    return res;
  }

  // 1. Lab 9: EXPLAIN wrapper
  if (
    matchKeyword(lower, "explain") ||
    lower.includes("แผนการทำงาน") ||
    lower.includes("execution plan")
  ) {
    return {
      ...res,
      sql: `EXPLAIN QUERY PLAN\n${res.sql}`,
      mysqlSql: `EXPLAIN\n${res.mysqlSql}`,
      explanation:
        lang === "th"
          ? `แสดงแผนการทำงานของคิวรี (SQLite ใช้ EXPLAIN QUERY PLAN, MySQL ใช้ EXPLAIN) — ${res.explanation}`
          : `Shows the query execution plan (EXPLAIN QUERY PLAN in SQLite, EXPLAIN in MySQL) — ${res.explanation}`,
      parseTrace: {
        ...res.parseTrace,
        intent: `EXPLAIN + ${res.parseTrace.intent}`,
      },
    };
  }

  // 2. Lab 11: CREATE VIEW wrapper
  if (
    lower.includes("สร้าง view") ||
    lower.includes("สร้างวิว") ||
    matchKeyword(lower, "create a view") ||
    matchKeyword(lower, "create view")
  ) {
    const viewNameMatch = raw.match(/(?:view|วิว)\s+(?:named|ชื่อ|called)?\s*['"`]?([a-zA-Z_][a-zA-Z0-9_]*)['"`]?/i);
    const viewName =
      viewNameMatch && !["that", "which", "as", "for", "of", "to"].includes(viewNameMatch[1].toLowerCase())
        ? viewNameMatch[1]
        : `v_${res.tablesUsed[0] || "report"}_summary`;
    return {
      ...res,
      sql: `CREATE VIEW ${viewName} AS\n${res.sql}`,
      mysqlSql: `CREATE OR REPLACE VIEW ${viewName} AS\n${res.mysqlSql}`,
      explanation:
        lang === "th"
          ? `สร้าง View ชื่อ ${viewName} ครอบคิวรีรายงานนี้ (เปิด Write Mode เพื่อสร้าง View แล้วลอง SELECT * FROM ${viewName}) — ${res.explanation}`
          : `Creates view ${viewName} wrapping this query (enable Write Mode to execute) — ${res.explanation}`,
      warnings: [
        ...res.warnings,
        lang === "th"
          ? "คำสั่ง CREATE VIEW เป็น DDL — กดปุ่ม 'เปิด Write Mode แล้วรัน' เพื่อสร้าง View ในฐานข้อมูลจำลอง"
          : "CREATE VIEW is a DDL statement — switch to Write Mode to create it in-browser.",
      ],
      parseTrace: {
        ...res.parseTrace,
        intent: `DDL: CREATE VIEW (${viewName})`,
      },
    };
  }

  // 3. Lab 10: CTE (WITH) wrapper when user explicitly requests CTE
  if (matchKeyword(lower, "cte") || lower.includes("ใช้ cte") || lower.includes("with clause")) {
    const bodySqlite = res.sql.replace(/;\s*$/, "");
    const bodyMysql = res.mysqlSql.replace(/;\s*$/, "");
    const cteName = `${res.tablesUsed[0] || "result"}_cte`;
    const indent = (s: string) =>
      s
        .split("\n")
        .map((l) => `  ${l}`)
        .join("\n");
    return {
      ...res,
      sql: `WITH ${cteName} AS (\n${indent(bodySqlite)}\n)\nSELECT *\nFROM ${cteName};`,
      mysqlSql: `WITH ${cteName} AS (\n${indent(bodyMysql)}\n)\nSELECT *\nFROM ${cteName};`,
      explanation:
        lang === "th"
          ? `ห่อหุ้มคิวรีด้วย CTE (WITH ${cteName} AS (...)) เพื่อให้อ่านและต่อยอดง่ายขึ้น — ${res.explanation}`
          : `Structures the query as a Common Table Expression (WITH ${cteName} AS (...)) — ${res.explanation}`,
      parseTrace: {
        ...res.parseTrace,
        intent: `CTE + ${res.parseTrace.intent}`,
      },
    };
  }

  return res;
}

export function convertNlToSql(
  dbId: DatabaseId,
  rawQuestion: string
): NlToSqlResult {
  const meta = parsePromptMeta(rawQuestion);
  const question = meta.cleanText;
  const lang: "th" | "en" = hasThai(question) ? "th" : "en";
  const lower = question.toLowerCase();

  // 0. Check Generalized Conditional Aggregation (SUM(CASE WHEN ...)) & Pivot Columns
  const condAggMatch = tryConditionalAggregation(dbId, rawQuestion, lang);
  if (condAggMatch) return applyWrappers(condAggMatch, question, lower, lang);

  // 1. Check CSS222 Lab 2–11 compositional pattern handlers
  const labMatch = tryLabPatterns(dbId, question, lower, lang);
  if (labMatch) return applyWrappers(labMatch, question, lower, lang);

  // 2. Check long-prose multi-entity analytical report compiler (Sakila & University)
  const reportMatch = tryLongProseReport(dbId, question, lang);
  if (reportMatch) return applyWrappers(reportMatch, question, lower, lang);

  // 3. Check high-precision special relational patterns
  const special = trySpecialPatterns(dbId, question, lower, lang);
  if (special) return applyWrappers(special, question, lower, lang);

  const dbTables = TABLES[dbId];
  const matchedEntities: string[] = [];
  const tableScores = new Map<string, number>();
  // Focus zone de-weights narrative background fluff in long prose questions
  const focusLower = extractFocusZone(question).toLowerCase();

  // 4. Score all tables by synonym matches (requirement-zone matches get 2x weight)
  for (const [tableName, def] of Object.entries(dbTables)) {
    let score = 0;
    let bestSyn = "";
    for (const syn of def.synonyms) {
      if (matchKeyword(lower, syn)) {
        const inFocus = matchKeyword(focusLower, syn);
        const pos = (inFocus ? focusLower : lower).indexOf(syn.toLowerCase());
        const bonus = pos >= 0 ? Math.max(1, 20 - Math.floor(pos / 8)) : 1;
        const synScore = (syn.length * 2 + bonus) * (inFocus ? 2 : 1);
        if (synScore > score) {
          score = synScore;
          bestSyn = syn;
        }
      }
    }
    if (score > 0) {
      tableScores.set(tableName, score);
      matchedEntities.push(`${bestSyn} → ${tableName}`);
    }
  }

  // Also boost tables whose specific columns are explicitly mentioned
  const matchedCols: ColumnDef[] = [];
  for (const col of COLUMNS[dbId]) {
    const syn = col.synonyms.find((s) => matchKeyword(lower, s));
    if (syn) {
      matchedCols.push(col);
      tableScores.set(col.table, (tableScores.get(col.table) ?? 0) + 12);
    }
  }

  const matchedTables = new Set<string>(tableScores.keys());

  // 3. Extract filters (which may also imply tables like category / department / takes)
  const filters = extractFilters(dbId, question, lower, matchedTables);
  for (const f of filters) {
    matchedTables.add(f.table);
    if (!tableScores.has(f.table)) tableScores.set(f.table, 8);
  }

  // Fallback if user typed a generic sentence without naming any table
  if (matchedTables.size === 0) {
    const fallbackTable = dbId === "sakila" ? "film" : "student";
    const def = dbTables[fallbackTable];
    const sql = `SELECT ${def.defaultSelectSqlite.join(", ")}\nFROM ${fallbackTable}\nLIMIT 20;`;
    return {
      sql,
      mysqlSql: sql,
      explanation:
        lang === "th"
          ? `ไม่พบชื่อตารางที่ชัดเจนในคำถาม จึงแสดงข้อมูลเบื้องต้นจากตาราง ${fallbackTable} (ลองระบุคำสำคัญ เช่น ${
              dbId === "sakila"
                ? "หนัง, ลูกค้า, นักแสดง, หมวดหมู่, การเช่า, รายได้"
                : "นักศึกษา, อาจารย์, รายวิชา, ภาควิชา, ห้องเรียน"
            })`
          : `No specific table keywords matched, so showing sample rows from ${fallbackTable}. Try mentioning tables like ${
              dbId === "sakila"
                ? "film, customer, actor, category, rental, payment"
                : "student, instructor, course, department, classroom"
            }.`,
      tablesUsed: [fallbackTable],
      warnings: [
        lang === "th"
          ? "ระบบ Rule-Based ไม่พบคำสำคัญของตารางในประโยค — กดปุ่ม 'คู่มือคำสั่ง' มุมขวาบนเพื่อดูคำสำคัญที่รองรับ"
          : "Rule-based parser found no table keywords — open the Syntax Guide to see supported keywords.",
      ],
      parseTrace: {
        language: lang,
        intent: "Fallback Preview",
        matchedEntities: [],
        joinPath: [fallbackTable],
        filters: [],
        aggregations: [],
        groupBy: [],
        orderBy: [],
        limit: 20,
      },
    };
  }

  // 4. Detect Aggregation Intent (COUNT, SUM, AVG, MAX, MIN) & GROUP BY
  const havingCountMatch =
    lower.match(/(?:อย่างน้อย|at least|>=)\s*(\d+)\s*(?:เรื่อง|ครั้ง|films|movies|rentals|courses|วิชา)/i) ||
    lower.match(/(?:มากกว่า|เกิน|more than|>)\s*(\d+)\s*(?:เรื่อง|ครั้ง|films|movies|rentals|courses|วิชา)/i);
  const havingOp = havingCountMatch
    ? /(?:อย่างน้อย|at least|>=)/i.test(havingCountMatch[0])
      ? ">="
      : ">"
    : null;
  const havingVal = havingCountMatch ? havingCountMatch[1] : null;

  const wantsCount =
    Boolean(havingCountMatch) ||
    lower.includes("จำนวน") ||
    lower.includes("นับ") ||
    /กี่(?:คน|เรื่อง|วิชา|ครั้ง|แถว|รายการ|ประเทศ|เมือง|สาขา)/.test(lower) ||
    matchKeyword(lower, "count") ||
    matchKeyword(lower, "how many") ||
    matchKeyword(lower, "number of") ||
    matchKeyword(lower, "film count") ||
    matchKeyword(lower, "most films") ||
    matchKeyword(lower, "most rentals") ||
    matchKeyword(lower, "most courses");

  const wantsSum =
    lower.includes("ยอดรวม") ||
    lower.includes("ผลรวม") ||
    lower.includes("รวมมากที่สุด") ||
    lower.includes("รายได้") ||
    lower.includes("ยอดขาย") ||
    lower.includes("ยอดชำระเงินรวม") ||
    lower.includes("จ่ายเงินรวม") ||
    lower.includes("จ่ายเงินมากที่สุด") ||
    lower.includes("ยอดเงินรวม") ||
    matchKeyword(lower, "total revenue") ||
    matchKeyword(lower, "total sales") ||
    matchKeyword(lower, "total payment") ||
    matchKeyword(lower, "sum") ||
    matchKeyword(lower, "revenue") ||
    matchKeyword(lower, "sales") ||
    matchKeyword(lower, "grossing") ||
    matchKeyword(lower, "spending") ||
    matchKeyword(lower, "spent");

  const wantsAvg =
    lower.includes("เฉลี่ย") ||
    lower.includes("ค่าเฉลี่ย") ||
    matchKeyword(lower, "average") ||
    matchKeyword(lower, "avg") ||
    matchKeyword(lower, "mean");

  const wantsMax =
    lower.includes("มากที่สุด") ||
    lower.includes("สูงสุด") ||
    lower.includes("แพงที่สุด") ||
    lower.includes("ยาวที่สุด") ||
    lower.includes("เยอะที่สุด") ||
    matchKeyword(lower, "highest") ||
    matchKeyword(lower, "maximum") ||
    matchKeyword(lower, "max") ||
    matchKeyword(lower, "most") ||
    matchKeyword(lower, "longest") ||
    matchKeyword(lower, "largest") ||
    matchKeyword(lower, "top");

  const wantsMin =
    lower.includes("น้อยที่สุด") ||
    lower.includes("ต่ำสุด") ||
    lower.includes("ถูกที่สุด") ||
    lower.includes("สั้นที่สุด") ||
    matchKeyword(lower, "lowest") ||
    matchKeyword(lower, "minimum") ||
    matchKeyword(lower, "min") ||
    matchKeyword(lower, "least") ||
    matchKeyword(lower, "shortest") ||
    matchKeyword(lower, "cheapest");

  const wantsDistinct =
    lower.includes("ไม่ซ้ำ") ||
    matchKeyword(lower, "distinct") ||
    matchKeyword(lower, "unique");

  const limit = extractLimit(lower);

  // Detect GROUP BY target table (pick the synonym appearing EARLIEST right after the grouping cue)
  let groupByTable: string | null = null;
  const groupCueMatch =
    lower.match(/(?:แยกตาม|แต่ละ|ต่อ|แบ่งตาม|ของแต่ละ)\s*([^\s,.;]+)/) ||
    lower.match(/(?:by|per|each|for each)\s+([a-z_]+(?:\s+[a-z_]+)?)/i);

  if (groupCueMatch) {
    const afterCue = groupCueMatch[1];
    let bestPos = Infinity;
    let bestLen = 0;
    for (const [tName, def] of Object.entries(dbTables)) {
      for (const s of def.synonyms) {
        if (matchKeyword(afterCue, s)) {
          const pos = afterCue.indexOf(s.toLowerCase());
          const effectivePos = pos >= 0 ? pos : 999;
          if (effectivePos < bestPos || (effectivePos === bestPos && s.length > bestLen)) {
            bestPos = effectivePos;
            bestLen = s.length;
            groupByTable = tName;
          }
        }
      }
    }
    if (groupByTable) matchedTables.add(groupByTable);
  }

  // Implicit GROUP BY when aggregating across entities (e.g., "ลูกค้าที่จ่ายเงินรวมมากที่สุด 10 คน", "Top 10 actors by film count", "หมวดหมู่หนังที่ทำรายได้สูงสุด")
  if (!groupByTable && (wantsCount || wantsSum || wantsAvg)) {
    const groupPriority: string[] =
      dbId === "sakila"
        ? ["country", "city", "category", "customer", "actor", "store", "staff", "language", "film"]
        : ["department", "instructor", "student", "course", "classroom"];
    for (const candidate of groupPriority) {
      if (matchedTables.has(candidate)) {
        // Only group if there's another fact/metric table or explicit ranking/per-entity phrasing
        const hasSecondaryFact =
          matchedTables.size >= 2 ||
          limit !== null ||
          wantsMax ||
          wantsMin ||
          lower.includes("แต่ละ") ||
          lower.includes("ต่อ") ||
          lower.includes("แยกตาม") ||
          matchKeyword(lower, "by") ||
          matchKeyword(lower, "per");
        if (hasSecondaryFact) {
          groupByTable = candidate;
          break;
        }
      }
    }
  }

  // Remove redundant tables that aren't needed for the query semantics:
  // 1) In University, if department is only mentioned as a filter value (e.g. "in Comp. Sci. department") and not grouped/selected for budget/building, student/instructor/course already have dept_name!
  if (
    dbId === "university" &&
    matchedTables.has("department") &&
    groupByTable !== "department" &&
    !lower.includes("งบ") &&
    !matchKeyword(lower, "budget") &&
    !lower.includes("อาคาร") &&
    !matchKeyword(lower, "building") &&
    matchedTables.size > 1
  ) {
    const deptFilterOnly = filters.every((f) => f.table !== "department");
    if (deptFilterOnly) {
      matchedTables.delete("department");
      tableScores.delete("department");
    }
  }
  // 2) In Sakila, when counting rentals & payments by country/customer ("การเช่าภาพยนตร์"), we don't need to join through inventory->film unless film attributes or category/actor are filtered
  if (
    dbId === "sakila" &&
    (groupByTable === "country" || groupByTable === "city" || groupByTable === "customer") &&
    matchedTables.has("rental") &&
    matchedTables.has("film") &&
    !matchedTables.has("category") &&
    !matchedTables.has("actor") &&
    !filters.some((f) => f.table === "film") &&
    !matchedCols.some((c) => c.table === "film")
  ) {
    matchedTables.delete("film");
    tableScores.delete("film");
  }

  // Choose Primary (FROM) table
  let primaryTable = groupByTable ?? "";
  if (!primaryTable) {
    // Prefer entity tables over bridge/fact tables when selecting rows
    const sorted = [...tableScores.entries()].sort((a, b) => b[1] - a[1]);
    primaryTable = sorted[0][0];
    if (
      dbId === "university" &&
      matchedTables.has("student") &&
      (primaryTable === "takes" || primaryTable === "course") &&
      (lower.includes("นักศึกษา") || matchKeyword(lower, "student") || matchKeyword(lower, "students"))
    ) {
      primaryTable = "student";
    }
    if (
      dbId === "sakila" &&
      matchedTables.has("film") &&
      primaryTable === "category" &&
      (lower.includes("แสดงชื่อหนัง") || lower.includes("รายชื่อหนัง") || matchKeyword(lower, "list films") || matchKeyword(lower, "show films"))
    ) {
      primaryTable = "film";
    }
    if (
      dbId === "sakila" &&
      matchedTables.has("customer") &&
      primaryTable === "address"
    ) {
      primaryTable = "customer";
    }
  }

  // For Sakila country/city/customer -> payment/rental joins, avoid traversing via staff/store unless explicitly asked
  const avoidTransit = new Set<string>();
  if (dbId === "sakila") {
    if (!matchedTables.has("staff")) avoidTransit.add("staff");
    if (!matchedTables.has("store")) avoidTransit.add("store");
  }

  // Build required tables list (order bridge tables like takes/teaches/rental before course/payment for clean join chains)
  const joinOrderBias: Record<string, number> = {
    takes: 1,
    teaches: 1,
    rental: 1,
    payment: 2,
    course: 3,
    section: 2,
  };
  const requiredTables = [...matchedTables]
    .filter((t) => t !== primaryTable)
    .sort((a, b) => (joinOrderBias[a] ?? 5) - (joinOrderBias[b] ?? 5));
  if (dbId === "sakila" && wantsSum && !matchedTables.has("payment")) {
    requiredTables.push("payment");
    matchedTables.add("payment");
  }
  if (dbId === "sakila" && groupByTable === "actor" && wantsCount && !matchedTables.has("film")) {
    requiredTables.push("film");
    matchedTables.add("film");
  }

  const { joinClauses, joinedTables } = buildJoins(
    dbId,
    primaryTable,
    requiredTables,
    avoidTransit,
    "INNER JOIN"
  );

  // 5. Build SELECT, AGGREGATIONS, GROUP BY, ORDER BY
  const selectSqlite: string[] = [];
  const selectMysql: string[] = [];
  const groupByCols: string[] = [];
  const aggregations: string[] = [];
  const orderBy: string[] = [];

  const isGroupedQuery = Boolean(groupByTable && (wantsCount || wantsSum || wantsAvg));
  const isPureScalarAgg = !groupByTable && (wantsCount || wantsSum || wantsAvg) && limit === null && !wantsMax && !wantsMin;

  if (isGroupedQuery && groupByTable) {
    const gDef = dbTables[groupByTable];
    selectSqlite.push(...gDef.labelSelectSqlite);
    selectMysql.push(...gDef.labelSelectMysql);
    groupByCols.push(...gDef.groupByCols);

    if (wantsCount) {
      // Decide what entity to count
      let countTarget = "*";
      let alias = "total_count";
      if (dbId === "sakila") {
        if (matchedTables.has("rental") && groupByTable !== "rental") {
          countTarget = "DISTINCT rental.rental_id";
          alias = "rental_count";
        } else if (matchedTables.has("film") && groupByTable !== "film") {
          countTarget = "DISTINCT film.film_id";
          alias = "film_count";
        } else if (matchedTables.has("customer") && groupByTable !== "customer") {
          countTarget = "DISTINCT customer.customer_id";
          alias = "customer_count";
        }
      } else {
        if (matchedTables.has("student") && groupByTable !== "student") {
          countTarget = "DISTINCT student.ID";
          alias = "student_count";
        } else if (matchedTables.has("course") && groupByTable !== "course") {
          countTarget = "DISTINCT course.course_id";
          alias = "course_count";
        } else if (matchedTables.has("instructor") && groupByTable !== "instructor") {
          countTarget = "DISTINCT instructor.ID";
          alias = "instructor_count";
        }
      }
      const expr = `COUNT(${countTarget}) AS ${alias}`;
      selectSqlite.push(expr);
      selectMysql.push(expr);
      aggregations.push(`COUNT(${countTarget})`);
      if (!wantsSum) {
        orderBy.push(`${alias} ${wantsMin ? "ASC" : "DESC"}`);
      }
    }

    if (wantsSum) {
      const metric =
        dbId === "sakila"
          ? "payment.amount"
          : matchedCols.find((c) => c.type === "number")
          ? `${matchedCols.find((c) => c.type === "number")!.table}.${matchedCols.find((c) => c.type === "number")!.column}`
          : "department.budget";
      const alias = dbId === "sakila" ? "total_amount" : "total_sum";
      const expr = `ROUND(SUM(${metric}), 2) AS ${alias}`;
      selectSqlite.push(expr);
      selectMysql.push(expr);
      aggregations.push(`SUM(${metric})`);
      orderBy.unshift(`${alias} ${wantsMin ? "ASC" : "DESC"}`);
    }

    if (wantsAvg) {
      const numCol =
        matchedCols.find((c) => c.type === "number" && joinedTables.includes(c.table)) ??
        (dbId === "university" && joinedTables.includes("student")
          ? { table: "student", column: "tot_cred" }
          : dbId === "university" && joinedTables.includes("instructor")
          ? { table: "instructor", column: "salary" }
          : { table: "film", column: "length" });
      const alias = `avg_${numCol.column}`;
      const expr = `ROUND(AVG(${numCol.table}.${numCol.column}), 2) AS ${alias}`;
      selectSqlite.push(expr);
      selectMysql.push(expr);
      aggregations.push(`AVG(${numCol.table}.${numCol.column})`);
      if (orderBy.length === 0) {
        orderBy.push(`${alias} ${wantsMin ? "ASC" : "DESC"}`);
      }
    }
  } else if (isPureScalarAgg) {
    if (wantsCount) {
      const expr = `COUNT(*) AS total_count`;
      selectSqlite.push(expr);
      selectMysql.push(expr);
      aggregations.push("COUNT(*)");
    }
    if (wantsSum) {
      const metric =
        dbId === "sakila" && joinedTables.includes("payment")
          ? "payment.amount"
          : matchedCols.find((c) => c.type === "number" && joinedTables.includes(c.table))
          ? `${matchedCols.find((c) => c.type === "number" && joinedTables.includes(c.table))!.table}.${matchedCols.find((c) => c.type === "number" && joinedTables.includes(c.table))!.column}`
          : dbTables[primaryTable].defaultMetricCol ?? "1";
      const expr = `ROUND(SUM(${metric}), 2) AS total_sum`;
      selectSqlite.push(expr);
      selectMysql.push(expr);
      aggregations.push(`SUM(${metric})`);
    }
    if (wantsAvg) {
      const numCol =
        matchedCols.find((c) => c.type === "number" && joinedTables.includes(c.table)) ??
        (dbId === "sakila" ? { table: "film", column: "length" } : { table: "instructor", column: "salary" });
      const expr = `ROUND(AVG(${numCol.table}.${numCol.column}), 2) AS avg_${numCol.column}`;
      selectSqlite.push(expr);
      selectMysql.push(expr);
      aggregations.push(`AVG(${numCol.table}.${numCol.column})`);
    }
  } else {
    // Standard SELECT query
    const pDef = dbTables[primaryTable];
    selectSqlite.push(...pDef.defaultSelectSqlite);
    selectMysql.push(...pDef.defaultSelectMysql);

    // Add useful columns from joined secondary tables (e.g., course title + grade when querying students taking courses)
    for (const jt of joinedTables) {
      if (jt === primaryTable) continue;
      if (dbId === "university" && jt === "course" && !selectSqlite.some((s) => s.includes("course.title"))) {
        selectSqlite.push("course.course_id", "course.title AS course_title");
        selectMysql.push("course.course_id", "course.title AS course_title");
      }
      if (dbId === "university" && jt === "takes" && (lower.includes("เกรด") || matchKeyword(lower, "grade") || matchKeyword(lower, "grades"))) {
        selectSqlite.push("takes.semester", "takes.year", "takes.grade");
        selectMysql.push("takes.semester", "takes.year", "takes.grade");
      }
      if (dbId === "sakila" && jt === "category") {
        selectSqlite.push("category.name AS category");
        selectMysql.push("category.name AS category");
      }
      if (dbId === "sakila" && jt === "country") {
        selectSqlite.push("country.country");
        selectMysql.push("country.country");
      }
      if (dbId === "sakila" && jt === "language") {
        selectSqlite.push("language.name AS language");
        selectMysql.push("language.name AS language");
      }
    }

    // Ordering for non-grouped queries
    const explicitDesc =
      lower.includes("มากไปน้อย") ||
      lower.includes("สูงไปต่ำ") ||
      matchKeyword(lower, "desc") ||
      wantsMax;
    const explicitAsc =
      lower.includes("น้อยไปมาก") ||
      lower.includes("ต่ำไปสูง") ||
      matchKeyword(lower, "asc") ||
      wantsMin;

    const orderMetric =
      matchedCols.find((c) => c.type === "number" && joinedTables.includes(c.table)) ??
      (dbTables[primaryTable].defaultMetricCol
        ? {
            table: dbTables[primaryTable].defaultMetricCol!.split(".")[0],
            column: dbTables[primaryTable].defaultMetricCol!.split(".")[1],
          }
        : null);

    if (orderMetric && (explicitDesc || explicitAsc || limit !== null)) {
      orderBy.push(`${orderMetric.table}.${orderMetric.column} ${explicitAsc && !explicitDesc ? "ASC" : "DESC"}`);
    }
  }

  // 6. Assemble SQLite & MySQL SQL strings
  const distinctKw = wantsDistinct ? "DISTINCT " : "";
  const whereClauses = filters.map((f) => f.clause);
  let havingClause = "";
  if (isGroupedQuery && havingOp && havingVal) {
    const countExpr =
      aggregations.find((a) => a.startsWith("COUNT(")) || "COUNT(*)";
    havingClause = `HAVING ${countExpr} ${havingOp} ${havingVal}`;
  }

  const assemble = (cols: string[]) => {
    const parts: string[] = [];
    parts.push(`SELECT ${distinctKw}${cols.join(",\n  ")}`);
    parts.push(`FROM ${primaryTable}`);
    if (joinClauses.length > 0) parts.push(...joinClauses);
    if (whereClauses.length > 0) parts.push(`WHERE ${whereClauses.join("\n  AND ")}`);
    if (groupByCols.length > 0) parts.push(`GROUP BY ${groupByCols.join(", ")}`);
    if (havingClause) parts.push(havingClause);
    if (orderBy.length > 0) parts.push(`ORDER BY ${orderBy.join(", ")}`);
    if (limit !== null) parts.push(`LIMIT ${limit}`);
    return parts.join("\n") + ";";
  };

  const sql = assemble(selectSqlite);
  const mysqlSql = assemble(selectMysql);

  // Build deterministic human-readable explanation
  const intentParts: string[] = [];
  if (isGroupedQuery) intentParts.push("Grouped Aggregation");
  else if (isPureScalarAgg) intentParts.push("Scalar Aggregation");
  else intentParts.push("SELECT");
  if (joinClauses.length > 0) intentParts.push(`+${joinClauses.length} JOIN`);
  if (whereClauses.length > 0) intentParts.push(`+${whereClauses.length} WHERE`);
  if (havingClause) intentParts.push("+HAVING");
  if (limit !== null) intentParts.push(`TOP ${limit}`);

  const explanation =
    lang === "th"
      ? `แปลงด้วยกฎ Rule-Based: ดึงข้อมูลจากตารางหลัก ${primaryTable}${
          joinClauses.length > 0 ? ` เชื่อมต่อผ่าน Foreign Key กับ ${joinedTables.slice(1).join(", ")}` : ""
        }${whereClauses.length > 0 ? ` กรองเงื่อนไข (${filters.map((f) => f.label).join(", ")})` : ""}${
          groupByCols.length > 0 ? ` จัดกลุ่มตาม ${groupByTable}` : ""
        }${havingClause ? ` เงื่อนไขกลุ่ม ${havingClause}` : ""}${aggregations.length > 0 ? ` คำนวณค่า ${aggregations.join(", ")}` : ""}${
          orderBy.length > 0 ? ` เรียงตาม ${orderBy.join(", ")}` : ""
        }${limit !== null ? ` จำกัดผลลัพธ์ ${limit} แถว` : ""}`
      : `Rule-based translation: Queries primary table ${primaryTable}${
          joinClauses.length > 0 ? `, auto-joined via FK graph with ${joinedTables.slice(1).join(", ")}` : ""
        }${whereClauses.length > 0 ? `, filtered by ${whereClauses.join(" AND ")}` : ""}${
          groupByCols.length > 0 ? `, grouped by ${groupByTable}` : ""
        }${havingClause ? `, ${havingClause}` : ""}${aggregations.length > 0 ? `, aggregating ${aggregations.join(", ")}` : ""}${
          orderBy.length > 0 ? `, ordered by ${orderBy.join(", ")}` : ""
        }${limit !== null ? `, limited to ${limit} rows` : ""}.`;

  return applyWrappers(
    {
      sql,
      mysqlSql,
      explanation,
      tablesUsed: joinedTables,
      warnings: [],
      parseTrace: {
        language: lang,
        intent: intentParts.join(" "),
        matchedEntities,
        joinPath: joinedTables,
        filters: [
          ...filters.map((f) => f.label),
          ...(havingClause ? [havingClause] : []),
        ],
        aggregations,
        groupBy: groupByCols,
        orderBy,
        limit,
      },
    },
    question,
    lower,
    lang
  );
}
