"use client";

import { BookOpen, Cpu, GitBranch, X } from "lucide-react";
import type { DatabaseId } from "@/lib/schemas";

interface SyntaxGuideModalProps {
  open: boolean;
  onClose: () => void;
  dbId: DatabaseId;
}

export function SyntaxGuideModal({
  open,
  onClose,
  dbId,
}: SyntaxGuideModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="sticky top-0 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-4">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-indigo-600" />
            <h3 className="text-base font-semibold text-slate-900">
              คู่มือการใช้งานและรูปแบบคำสั่งที่รองรับ
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5 text-xs text-slate-700">
          {/* Architecture note */}
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-emerald-900">
            <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <div className="space-y-1">
              <p className="font-semibold">
                ตัวแปลงภาษาธรรมชาติเป็น SQL แบบ Rule-Based + Foreign Key Graph (รองรับทั้งคำถามสั้นและโจทย์ข้อความยาว)
              </p>
              <p className="text-emerald-800 leading-relaxed">
                ระบบจะวิเคราะห์ย่อหน้าหรือเงื่อนไขหลายข้อ จับคู่คำสำคัญภาษาไทย/อังกฤษกับ Schema ของฐานข้อมูล สกัด{" "}
                <code className="rounded bg-emerald-100 px-1 font-mono">WHERE</code> /{" "}
                <code className="rounded bg-emerald-100 px-1 font-mono">GROUP BY</code> /{" "}
                <code className="rounded bg-emerald-100 px-1 font-mono">HAVING</code> /{" "}
                <code className="rounded bg-emerald-100 px-1 font-mono">CASE</code> /{" "}
                <code className="rounded bg-emerald-100 px-1 font-mono">CTE</code>{" "}
                และคำนวณเส้นทาง <code className="rounded bg-emerald-100 px-1 font-mono">JOIN</code>{" "}
                ที่สั้นที่สุดผ่านกราฟ Foreign Key ให้อัตโนมัติ พร้อมป้องกันการนับซ้ำในรายงานหลายตาราง
              </p>
            </div>
          </div>

          {/* Operators & Aggregations */}
          <div>
            <h4 className="mb-2 font-semibold text-slate-900">
              1. คำสำคัญสำหรับเงื่อนไข การคำนวณ และการจัดเรียง (ไทย & อังกฤษ)
            </h4>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                <p className="font-semibold text-indigo-700">การเปรียบเทียบ (WHERE)</p>
                <p>• <span className="font-medium">มากกว่า / เกิน / สูงกว่า / ยาวกว่า / more than</span> → <code className="font-mono">&gt;</code></p>
                <p>• <span className="font-medium">น้อยกว่า / ต่ำกว่า / สั้นกว่า / less than</span> → <code className="font-mono">&lt;</code></p>
                <p>• <span className="font-medium">อย่างน้อย / ตั้งแต่ / at least</span> → <code className="font-mono">&gt;=</code></p>
                <p>• <span className="font-medium">ไม่เกิน / at most</span> → <code className="font-mono">&lt;=</code></p>
                <p>• <span className="font-medium">ระหว่าง X ถึง Y / between X and Y</span> → <code className="font-mono">BETWEEN</code></p>
                <p>• <span className="font-medium">ขึ้นต้นด้วย A / มีคำว่า &quot;LOVE&quot;</span> → <code className="font-mono">LIKE</code></p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                <p className="font-semibold text-indigo-700">การรวมกลุ่ม & จัดอันดับ</p>
                <p>• <span className="font-medium">จำนวน / นับ / กี่คน / count</span> → <code className="font-mono">COUNT()</code></p>
                <p>• <span className="font-medium">ยอดรวม / รายได้ / ยอดขาย / sum / revenue</span> → <code className="font-mono">SUM()</code></p>
                <p>• <span className="font-medium">เฉลี่ย / ค่าเฉลี่ย / average</span> → <code className="font-mono">AVG()</code></p>
                <p>• <span className="font-medium">แยกตาม / แต่ละ / ต่อ / by / per</span> → <code className="font-mono">GROUP BY</code></p>
                <p>• <span className="font-medium">มากที่สุด / สูงสุด / 10 อันดับแรก / Top 10</span> → <code className="font-mono">ORDER BY DESC LIMIT 10</code></p>
                <p>• <span className="font-medium">ไม่ซ้ำ / distinct</span> → <code className="font-mono">DISTINCT</code></p>
              </div>
            </div>
          </div>

          {/* Domain keywords */}
          <div>
            <h4 className="mb-2 flex items-center gap-1.5 font-semibold text-slate-900">
              <GitBranch className="h-3.5 w-3.5 text-indigo-600" />
              2. คำสำคัญและรูปแบบพิเศษของฐานข้อมูล {dbId === "sakila" ? "Sakila" : "University"}
            </h4>
            {dbId === "sakila" ? (
              <div className="rounded-xl border border-slate-200 p-3.5 space-y-1.5 leading-relaxed">
                <p><span className="font-semibold text-slate-900">ตาราง:</span> หนัง/ภาพยนตร์ (<code className="font-mono">film</code>), นักแสดง (<code className="font-mono">actor</code>), หมวดหมู่ (<code className="font-mono">category</code>), ลูกค้า (<code className="font-mono">customer</code>), การเช่า (<code className="font-mono">rental</code>), รายได้/จ่ายเงิน (<code className="font-mono">payment</code>), ประเทศ (<code className="font-mono">country</code>), เมือง (<code className="font-mono">city</code>), ภาษา (<code className="font-mono">language</code>), สาขา (<code className="font-mono">store</code>), พนักงาน (<code className="font-mono">staff</code>)</p>
                <p><span className="font-semibold text-slate-900">ค่าเฉพาะที่รู้จักอัตโนมัติ:</span> เรท <code className="font-mono">G, PG, PG-13, R, NC-17</code>, หมวดหมู่ทั้ง 16 หมวด (เช่น แอคชั่น/Action, ตลก/Comedy, สยองขวัญ/Horror, ไซไฟ/Sci-Fi), ภาษา, ประเทศ</p>
                <p><span className="font-semibold text-slate-900">รูปแบบพิเศษ:</span> &quot;หนังที่ไม่เคยถูกเช่า / films never rented&quot;, &quot;หนังที่ยังไม่คืน / unreturned rentals&quot;, &quot;หนังที่ยาวกว่าค่าเฉลี่ย / longer than average&quot;</p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 p-3.5 space-y-1.5 leading-relaxed">
                <p><span className="font-semibold text-slate-900">ตาราง:</span> นักศึกษา/นิสิต (<code className="font-mono">student</code>), อาจารย์ (<code className="font-mono">instructor</code>), รายวิชา (<code className="font-mono">course</code>), ภาควิชา (<code className="font-mono">department</code>), ลงทะเบียน/เกรด (<code className="font-mono">takes</code>), สอน (<code className="font-mono">teaches</code>), เปิดสอน/เซคชั่น (<code className="font-mono">section</code>), ห้องเรียน (<code className="font-mono">classroom</code>), อาจารย์ที่ปรึกษา (<code className="font-mono">advisor</code>), วิชาบังคับก่อน (<code className="font-mono">prereq</code>)</p>
                <p><span className="font-semibold text-slate-900">ค่าเฉพาะที่รู้จักอัตโนมัติ:</span> ภาควิชาทั้ง 7 แห่ง (คอมพิวเตอร์/Comp. Sci., ฟิสิกส์/Physics, ชีววิทยา/Biology, ไฟฟ้า/Elec. Eng., การเงิน/Finance, ประวัติศาสตร์/History, ดนตรี/Music), เทอม (Fall/Spring/Summer/Winter), ปี (2009, 2010), เกรด (A, B+, ...), รหัสวิชา (CS-101)</p>
                <p><span className="font-semibold text-slate-900">รูปแบบพิเศษ:</span> &quot;อาจารย์ที่เงินเดือนสูงกว่าค่าเฉลี่ย / ค่าเฉลี่ยของภาควิชา&quot;, &quot;นักศึกษากับอาจารย์ที่ปรึกษา&quot;, &quot;รายวิชาและวิชาบังคับก่อน&quot;, &quot;นักศึกษาที่ไม่เคยลงทะเบียน&quot;, &quot;อาจารย์ที่ไม่เคยสอน&quot;</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
