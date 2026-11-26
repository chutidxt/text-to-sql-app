import { NextRequest, NextResponse } from "next/server";
import { convertNlToSql } from "@/lib/nl-to-sql";
import { DATABASES, type DatabaseId } from "@/lib/schemas";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { question?: string; dbId?: string };
    const question = body.question?.trim();
    const dbId = body.dbId as DatabaseId;

    if (!question) {
      return NextResponse.json(
        { error: "กรุณาพิมพ์คำถามภาษาไทยหรือภาษาอังกฤษก่อน" },
        { status: 400 }
      );
    }

    if (!dbId || !(dbId in DATABASES)) {
      return NextResponse.json(
        { error: "ไม่พบฐานข้อมูลที่เลือก (รองรับ sakila หรือ university)" },
        { status: 400 }
      );
    }

    const result = convertNlToSql(dbId, question);
    return NextResponse.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการแปลงคำสั่ง SQL";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
