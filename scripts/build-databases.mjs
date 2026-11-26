import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP_INSPECT = path.join(process.env.TEMP, "db-inspect");
const PUBLIC_DIR = path.join(ROOT, "public");
const DB_OUT_DIR = path.join(PUBLIC_DIR, "databases");
const SCHEMA_OUT = path.join(ROOT, "src", "lib", "database-schemas.generated.json");

fs.mkdirSync(DB_OUT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(SCHEMA_OUT), { recursive: true });

// 1. Copy sql-wasm.wasm into public/
const wasmSrc = path.join(ROOT, "node_modules", "sql.js", "dist", "sql-wasm.wasm");
const wasmDst = path.join(PUBLIC_DIR, "sql-wasm.wasm");
fs.copyFileSync(wasmSrc, wasmDst);
console.log("Copied sql-wasm.wasm ->", wasmDst);

// 2. Copy University.db -> public/databases/university.sqlite
const uniSrc = path.join(TMP_INSPECT, "uni", "University.db");
const uniDst = path.join(DB_OUT_DIR, "university.sqlite");
fs.copyFileSync(uniSrc, uniDst);
console.log("Copied university.sqlite ->", uniDst);

// 3. Build public/databases/sakila.sqlite from sakila-data.sql with clean SQLite schema + views
const sakilaDst = path.join(DB_OUT_DIR, "sakila.sqlite");
if (fs.existsSync(sakilaDst)) fs.unlinkSync(sakilaDst);

const sakilaDb = new DatabaseSync(sakilaDst);
sakilaDb.exec("PRAGMA foreign_keys = OFF;");
sakilaDb.exec("PRAGMA synchronous = OFF;");
sakilaDb.exec("PRAGMA journal_mode = MEMORY;");

const sakilaSqliteSchema = `
CREATE TABLE actor (
  actor_id INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name VARCHAR(45) NOT NULL,
  last_name VARCHAR(45) NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_actor_last_name ON actor(last_name);

CREATE TABLE country (
  country_id INTEGER PRIMARY KEY AUTOINCREMENT,
  country VARCHAR(50) NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE city (
  city_id INTEGER PRIMARY KEY AUTOINCREMENT,
  city VARCHAR(50) NOT NULL,
  country_id INTEGER NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (country_id) REFERENCES country(country_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_country_id ON city(country_id);

CREATE TABLE address (
  address_id INTEGER PRIMARY KEY AUTOINCREMENT,
  address VARCHAR(50) NOT NULL,
  address2 VARCHAR(50) DEFAULT NULL,
  district VARCHAR(20) NOT NULL,
  city_id INTEGER NOT NULL,
  postal_code VARCHAR(10) DEFAULT NULL,
  phone VARCHAR(20) NOT NULL,
  location TEXT DEFAULT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (city_id) REFERENCES city(city_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_city_id ON address(city_id);

CREATE TABLE category (
  category_id INTEGER PRIMARY KEY AUTOINCREMENT,
  name VARCHAR(25) NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE language (
  language_id INTEGER PRIMARY KEY AUTOINCREMENT,
  name CHAR(20) NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE film (
  film_id INTEGER PRIMARY KEY AUTOINCREMENT,
  title VARCHAR(128) NOT NULL,
  description TEXT DEFAULT NULL,
  release_year INTEGER DEFAULT NULL,
  language_id INTEGER NOT NULL,
  original_language_id INTEGER DEFAULT NULL,
  rental_duration INTEGER NOT NULL DEFAULT 3,
  rental_rate DECIMAL(4,2) NOT NULL DEFAULT 4.99,
  length INTEGER DEFAULT NULL,
  replacement_cost DECIMAL(5,2) NOT NULL DEFAULT 19.99,
  rating VARCHAR(10) DEFAULT 'G',
  special_features TEXT DEFAULT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (language_id) REFERENCES language(language_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (original_language_id) REFERENCES language(language_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_title ON film(title);
CREATE INDEX idx_fk_language_id ON film(language_id);
CREATE INDEX idx_fk_original_language_id ON film(original_language_id);

CREATE TABLE film_actor (
  actor_id INTEGER NOT NULL,
  film_id INTEGER NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (actor_id, film_id),
  FOREIGN KEY (actor_id) REFERENCES actor(actor_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (film_id) REFERENCES film(film_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_film_actor_film ON film_actor(film_id);

CREATE TABLE film_category (
  film_id INTEGER NOT NULL,
  category_id INTEGER NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (film_id, category_id),
  FOREIGN KEY (film_id) REFERENCES film(film_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (category_id) REFERENCES category(category_id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE film_text (
  film_id INTEGER PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  description TEXT
);

CREATE TABLE staff (
  staff_id INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name VARCHAR(45) NOT NULL,
  last_name VARCHAR(45) NOT NULL,
  address_id INTEGER NOT NULL,
  picture BLOB DEFAULT NULL,
  email VARCHAR(50) DEFAULT NULL,
  store_id INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  username VARCHAR(16) NOT NULL,
  password VARCHAR(40) DEFAULT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (store_id) REFERENCES store(store_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (address_id) REFERENCES address(address_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_staff_store_id ON staff(store_id);
CREATE INDEX idx_fk_staff_address_id ON staff(address_id);

CREATE TABLE store (
  store_id INTEGER PRIMARY KEY AUTOINCREMENT,
  manager_staff_id INTEGER NOT NULL UNIQUE,
  address_id INTEGER NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (manager_staff_id) REFERENCES staff(staff_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (address_id) REFERENCES address(address_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_store_address_id ON store(address_id);

CREATE TABLE customer (
  customer_id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL,
  first_name VARCHAR(45) NOT NULL,
  last_name VARCHAR(45) NOT NULL,
  email VARCHAR(50) DEFAULT NULL,
  address_id INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  create_date DATETIME NOT NULL,
  last_update TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (address_id) REFERENCES address(address_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (store_id) REFERENCES store(store_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_customer_store_id ON customer(store_id);
CREATE INDEX idx_fk_customer_address_id ON customer(address_id);
CREATE INDEX idx_customer_last_name ON customer(last_name);

CREATE TABLE inventory (
  inventory_id INTEGER PRIMARY KEY AUTOINCREMENT,
  film_id INTEGER NOT NULL,
  store_id INTEGER NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (store_id) REFERENCES store(store_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (film_id) REFERENCES film(film_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_inventory_film_id ON inventory(film_id);
CREATE INDEX idx_store_id_film_id ON inventory(store_id, film_id);

CREATE TABLE rental (
  rental_id INTEGER PRIMARY KEY AUTOINCREMENT,
  rental_date DATETIME NOT NULL,
  inventory_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  return_date DATETIME DEFAULT NULL,
  staff_id INTEGER NOT NULL,
  last_update TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (rental_date, inventory_id, customer_id),
  FOREIGN KEY (staff_id) REFERENCES staff(staff_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (inventory_id) REFERENCES inventory(inventory_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customer(customer_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_rental_inventory_id ON rental(inventory_id);
CREATE INDEX idx_fk_rental_customer_id ON rental(customer_id);
CREATE INDEX idx_fk_rental_staff_id ON rental(staff_id);

CREATE TABLE payment (
  payment_id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  staff_id INTEGER NOT NULL,
  rental_id INTEGER DEFAULT NULL,
  amount DECIMAL(5,2) NOT NULL,
  payment_date DATETIME NOT NULL,
  last_update TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (rental_id) REFERENCES rental(rental_id) ON DELETE SET NULL ON UPDATE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customer(customer_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (staff_id) REFERENCES staff(staff_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX idx_fk_payment_staff_id ON payment(staff_id);
CREATE INDEX idx_fk_payment_customer_id ON payment(customer_id);
`;

sakilaDb.exec(sakilaSqliteSchema);

// Convert MySQL INSERT statements from sakila-data.sql to SQLite syntax
function convertMysqlStringEscapes(sql) {
  let out = "";
  let inQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (!inQuote) {
      if (ch === "'") {
        inQuote = true;
      }
      out += ch;
    } else {
      if (ch === "\\" && i + 1 < sql.length) {
        const next = sql[i + 1];
        if (next === "'") {
          out += "''";
          i++;
        } else if (next === '"') {
          out += '"';
          i++;
        } else if (next === "\\") {
          out += "\\";
          i++;
        } else if (next === "n") {
          out += "\n";
          i++;
        } else if (next === "r") {
          out += "\r";
          i++;
        } else if (next === "t") {
          out += "\t";
          i++;
        } else {
          out += next;
          i++;
        }
      } else if (ch === "'" && sql[i + 1] === "'") {
        out += "''";
        i++;
      } else if (ch === "'") {
        inQuote = false;
        out += ch;
      } else {
        out += ch;
      }
    }
  }
  return out;
}

const rawData = fs.readFileSync(
  path.join(TMP_INSPECT, "sakila", "sakila-db", "sakila-data.sql"),
  "utf8"
);

// Extract INSERT statements cleanly (terminated by ;\n or ;\r\n)
// First normalize MySQL conditional comments around geometry in address inserts:
// e.g. /*!50705 ST_GeomFromText('POINT(...)'),*/  or  /*!50705 0x0000...,*/
let cleaned = rawData
  // Unwrap /*!50705 ... */ or /*!80003 ... */ conditional comments
  .replace(/\/\*!\d+\s*([\s\S]*?)\*\//g, "$1")
  // Replace ST_GeomFromText('POINT(...)') -> 'POINT(...)'
  .replace(/ST_GeomFromText\(\s*('[^']*')\s*(?:,\s*\d+\s*)?\)/gi, "$1")
  // Replace MySQL hex literals 0xABCD with SQLite X'ABCD' (only outside quotes — safe because preceded by , or ()
  .replace(/([,(]\s*)0x([0-9a-fA-F]+)/g, "$1X'$2'")
  // Replace _binary '...' with '...'
  .replace(/_binary\s+'/gi, "'")
  // Replace backticks with double quotes or plain identifiers
  .replace(/`/g, '"');

// Split into statements by scanning outside quotes
const statements = [];
let cur = "";
let inSingle = false;
for (let i = 0; i < cleaned.length; i++) {
  const ch = cleaned[i];
  if (inSingle) {
    if (ch === "\\" && i + 1 < cleaned.length) {
      cur += ch + cleaned[i + 1];
      i++;
      continue;
    }
    if (ch === "'") {
      if (cleaned[i + 1] === "'") {
        cur += "''";
        i++;
        continue;
      }
      inSingle = false;
    }
    cur += ch;
  } else {
    if (ch === "'") {
      inSingle = true;
      cur += ch;
    } else if (ch === ";") {
      const trimmed = cur.trim();
      if (trimmed) statements.push(trimmed);
      cur = "";
    } else {
      cur += ch;
    }
  }
}

let insertCount = 0;
sakilaDb.exec("BEGIN TRANSACTION;");
for (const rawStmt of statements) {
  // Strip leading SQL comments
  const stmt = rawStmt
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .trim();
  if (!/^INSERT\s+INTO\s+/i.test(stmt)) continue;

  const sqliteStmt = convertMysqlStringEscapes(stmt);
  try {
    sakilaDb.exec(sqliteStmt);
    insertCount++;
  } catch (err) {
    console.error("Failed statement preview:", sqliteStmt.slice(0, 300));
    throw err;
  }
}

// Populate film_text from film (in MySQL this is done by ins_film trigger)
sakilaDb.exec(`
  INSERT OR IGNORE INTO film_text (film_id, title, description)
  SELECT film_id, title, description FROM film;
`);
sakilaDb.exec("COMMIT;");
console.log(`Executed ${insertCount} INSERT batches into sakila.sqlite`);

// Create SQLite equivalents of all 7 Sakila views
const sakilaViews = `
CREATE VIEW customer_list AS
SELECT
  cu.customer_id AS ID,
  cu.first_name || ' ' || cu.last_name AS name,
  a.address AS address,
  a.postal_code AS "zip code",
  a.phone AS phone,
  city.city AS city,
  country.country AS country,
  CASE WHEN cu.active = 1 THEN 'active' ELSE '' END AS notes,
  cu.store_id AS SID
FROM customer AS cu
JOIN address AS a ON cu.address_id = a.address_id
JOIN city ON a.city_id = city.city_id
JOIN country ON city.country_id = country.country_id;

CREATE VIEW film_list AS
SELECT
  film.film_id AS FID,
  film.title AS title,
  film.description AS description,
  category.name AS category,
  film.rental_rate AS price,
  film.length AS length,
  film.rating AS rating,
  GROUP_CONCAT(actor.first_name || ' ' || actor.last_name, ', ') AS actors
FROM film
LEFT JOIN film_category ON film_category.film_id = film.film_id
LEFT JOIN category ON category.category_id = film_category.category_id
LEFT JOIN film_actor ON film.film_id = film_actor.film_id
LEFT JOIN actor ON film_actor.actor_id = actor.actor_id
GROUP BY film.film_id, category.name;

CREATE VIEW nicer_but_slower_film_list AS
SELECT
  film.film_id AS FID,
  film.title AS title,
  film.description AS description,
  category.name AS category,
  film.rental_rate AS price,
  film.length AS length,
  film.rating AS rating,
  GROUP_CONCAT(
    UPPER(SUBSTR(actor.first_name, 1, 1)) || LOWER(SUBSTR(actor.first_name, 2)) || ' ' ||
    UPPER(SUBSTR(actor.last_name, 1, 1)) || LOWER(SUBSTR(actor.last_name, 2)),
    ', '
  ) AS actors
FROM film
LEFT JOIN film_category ON film_category.film_id = film.film_id
LEFT JOIN category ON category.category_id = film_category.category_id
LEFT JOIN film_actor ON film.film_id = film_actor.film_id
LEFT JOIN actor ON film_actor.actor_id = actor.actor_id
GROUP BY film.film_id, category.name;

CREATE VIEW staff_list AS
SELECT
  s.staff_id AS ID,
  s.first_name || ' ' || s.last_name AS name,
  a.address AS address,
  a.postal_code AS "zip code",
  a.phone AS phone,
  city.city AS city,
  country.country AS country,
  s.store_id AS SID
FROM staff AS s
JOIN address AS a ON s.address_id = a.address_id
JOIN city ON a.city_id = city.city_id
JOIN country ON city.country_id = country.country_id;

CREATE VIEW sales_by_store AS
SELECT
  c.city || ',' || cy.country AS store,
  m.first_name || ' ' || m.last_name AS manager,
  ROUND(SUM(p.amount), 2) AS total_sales
FROM payment AS p
INNER JOIN rental AS r ON p.rental_id = r.rental_id
INNER JOIN inventory AS i ON r.inventory_id = i.inventory_id
INNER JOIN store AS s ON i.store_id = s.store_id
INNER JOIN address AS a ON s.address_id = a.address_id
INNER JOIN city AS c ON a.city_id = c.city_id
INNER JOIN country AS cy ON c.country_id = cy.country_id
INNER JOIN staff AS m ON s.manager_staff_id = m.staff_id
GROUP BY s.store_id
ORDER BY cy.country, c.city;

CREATE VIEW sales_by_film_category AS
SELECT
  c.name AS category,
  ROUND(SUM(p.amount), 2) AS total_sales
FROM payment AS p
INNER JOIN rental AS r ON p.rental_id = r.rental_id
INNER JOIN inventory AS i ON r.inventory_id = i.inventory_id
INNER JOIN film AS f ON i.film_id = f.film_id
INNER JOIN film_category AS fc ON f.film_id = fc.film_id
INNER JOIN category AS c ON fc.category_id = c.category_id
GROUP BY c.name
ORDER BY total_sales DESC;

CREATE VIEW actor_info AS
SELECT
  a.actor_id,
  a.first_name,
  a.last_name,
  GROUP_CONCAT(DISTINCT c.name || ': ' || f.title) AS film_info
FROM actor a
LEFT JOIN film_actor fa ON a.actor_id = fa.actor_id
LEFT JOIN film f ON fa.film_id = f.film_id
LEFT JOIN film_category fc ON f.film_id = fc.film_id
LEFT JOIN category c ON fc.category_id = c.category_id
GROUP BY a.actor_id, a.first_name, a.last_name;
`;
sakilaDb.exec(sakilaViews);
sakilaDb.exec("VACUUM;");
sakilaDb.close();

// 4. Introspect both SQLite databases and export rich metadata JSON for frontend + LLM prompt
function introspectDatabase(dbPath, id, label, description, fileUrl) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const objects = db
    .prepare(
      "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type ASC, name ASC"
    )
    .all();

  const tables = [];
  const views = [];

  for (const obj of objects) {
    const cols = db.prepare(`PRAGMA table_info("${obj.name}")`).all();
    const fks = obj.type === "table" ? db.prepare(`PRAGMA foreign_key_list("${obj.name}")`).all() : [];
    const countRow = db.prepare(`SELECT COUNT(*) AS c FROM "${obj.name}"`).get();

    // Sample 3 rows (skipping huge blobs)
    const sampleRaw = db.prepare(`SELECT * FROM "${obj.name}" LIMIT 3`).all();
    const sampleRows = sampleRaw.map((row) => {
      const clean = {};
      for (const [k, v] of Object.entries(row)) {
        if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
          clean[k] = `<BLOB ${v.length} bytes>`;
        } else if (typeof v === "string" && v.length > 80) {
          clean[k] = v.slice(0, 77) + "...";
        } else {
          clean[k] = v;
        }
      }
      return clean;
    });

    const entry = {
      name: obj.name,
      type: obj.type,
      rowCount: Number(countRow.c),
      columns: cols.map((c) => ({
        name: c.name,
        type: c.type || "TEXT",
        notNull: Boolean(c.notnull),
        pk: c.pk > 0,
        defaultValue: c.dflt_value,
      })),
      foreignKeys: fks.map((fk) => ({
        from: fk.from,
        table: fk.table,
        to: fk.to,
      })),
      sampleRows,
    };

    if (obj.type === "table") tables.push(entry);
    else views.push(entry);
  }

  db.close();
  const sizeBytes = fs.statSync(dbPath).size;

  return {
    id,
    label,
    description,
    fileUrl,
    sizeBytes,
    tables,
    views,
  };
}

const universityMeta = introspectDatabase(
  uniDst,
  "university",
  "University Database",
  "ฐานข้อมูลมหาวิทยาลัย (นักศึกษา อาจารย์ รายวิชา ภาควิชา การลงทะเบียน ห้องเรียน)",
  "/databases/university.sqlite"
);

const sakilaMeta = introspectDatabase(
  sakilaDst,
  "sakila",
  "Sakila DVD Rental",
  "ฐานข้อมูลร้านเช่าภาพยนตร์ Sakila (ภาพยนตร์ นักแสดง หมวดหมู่ ลูกค้า การเช่า การชำระเงิน ร้านสาขา)",
  "/databases/sakila.sqlite"
);

const output = {
  generatedAt: new Date().toISOString(),
  databases: {
    sakila: sakilaMeta,
    university: universityMeta,
  },
};

fs.writeFileSync(SCHEMA_OUT, JSON.stringify(output, null, 2), "utf8");

console.log("\n=== Verification Summary ===");
for (const meta of [sakilaMeta, universityMeta]) {
  console.log(
    `\n[${meta.id}] ${(meta.sizeBytes / 1024).toFixed(1)} KB | ${meta.tables.length} tables, ${meta.views.length} views`
  );
  for (const t of meta.tables) {
    console.log(`  table ${t.name.padEnd(20)} ${String(t.rowCount).padStart(7)} rows | ${t.columns.length} cols | ${t.foreignKeys.length} FKs`);
  }
  for (const v of meta.views) {
    console.log(`  view  ${v.name.padEnd(20)} ${String(v.rowCount).padStart(7)} rows | ${v.columns.length} cols`);
  }
}
