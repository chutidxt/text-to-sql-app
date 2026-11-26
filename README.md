# SQLCraft TH/EN — Rule-Based Thai & English Text-to-SQL Workbench

เว็บแอปสำหรับแปลงคำถามและโจทย์ข้อความยาว **ภาษาไทย / ภาษาอังกฤษ** ให้เป็นคำสั่ง **SQL** ด้วยตัวแปลง **Rule-Based + Foreign Key Graph** พร้อมรันคิวรีดูผลลัพธ์จริงทันทีในเบราว์เซอร์สำหรับ 2 ฐานข้อมูล:
- **Sakila DVD Rental** (16 ตาราง + 7 views, ข้อมูลครบชุด ~4.8 MB)
- **University Database** (11 ตาราง, ฐานข้อมูลมหาวิทยาลัย Silberschatz)

## จุดเด่นของระบบ
- **ตัวแปลง Rule-Based + Foreign Key Graph**: รองรับทั้งคำถามประโยคสั้น โจทย์แบบข้อย่อย และโจทย์บรรยายความยาวหลายย่อหน้า
- **ป้องกันการนับซ้ำ (Anti-Fanout Multiple CTEs)**: แยกคำนวณสถิติใน CTE ก่อนนำมา `LEFT JOIN` พร้อม `COALESCE(..., 0)` และจำแนกสถานะด้วย `CASE WHEN`
- **รองรับ MySQL 8 Syntax เป็นค่าเริ่มต้น**: ใช้ `CONCAT()`, `SUBSTRING()`, `CHAR_LENGTH()`, `DATEDIFF()`, `DATE_FORMAT()` รันได้ทั้งในเบราว์เซอร์ (`sql.js` WebAssembly) และก๊อปไปรันใน MySQL Workbench ได้ทันที
- **ครอบคลุมเนื้อหา CSS222 Lab 02–11**: `SELECT`, `JOIN`, `LEFT JOIN`, `UNION/INTERSECT/EXCEPT`, `GROUP BY/HAVING`, `Subqueries`, `CASE WHEN`, `Conditional Aggregation`, `INDEX/EXPLAIN`, `CTE / Recursive CTE`, และ `CREATE VIEW`

## การรันในเครื่อง (Local)
```bash
npm install
npm run dev
```
เปิดเว็บที่ http://localhost:3000

## วิธี Deploy ขึ้น Vercel
```bash
npx vercel --prod
```
