import { NextResponse } from "next/server";
import { db } from "@/db";
import { bookings, properties, units, users, payments } from "@/db/schema";
import { eq, desc, inArray } from "drizzle-orm";
import { currentUser, getSettings, quote, notify, audit, bookingCode, COMMISSION_FALLBACK_PCT } from "@/lib/server";

const ACTIVE = ["pending_owner", "awaiting_payment", "confirmed"];
const overlap = (aIn: string, aOut: string, bIn: string, bOut: string) => aIn < bOut && bIn < aOut;

async function enrich(list: typeof bookings.$inferSelect[]) {
  if (!list.length) return [];
  const [props, uns, us, pays] = await Promise.all([
    db.select().from(properties).where(inArray(properties.id, [...new Set(list.map(x => x.propertyId))])),
    db.select().from(units).where(inArray(units.id, [...new Set(list.map(x => x.unitId))])),
    db.select({ id: users.id, name: users.name, email: users.email, university: users.university }).from(users).where(inArray(users.id, [...new Set([...list.map(x => x.studentId), ...list.map(x => x.ownerId)])])),
    db.select().from(payments).where(inArray(payments.bookingId, list.map(x => x.id))),
  ]);
  return list.map(b => ({ ...b, property: props.find(p => p.id === b.propertyId), unit: uns.find(u => u.id === b.unitId), student: us.find(u => u.id === b.studentId), owner: us.find(u => u.id === b.ownerId), payments: pays.filter(p => p.bookingId === b.id && p.provider !== "sandbox") }));
}

export async function GET() {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "سجّل الدخول أولًا" }, { status: 401 });
  let list;
  if (me.role === "admin") list = await db.select().from(bookings).orderBy(desc(bookings.createdAt)).limit(200);
  else if (me.role === "owner") list = await db.select().from(bookings).where(eq(bookings.ownerId, me.id)).orderBy(desc(bookings.createdAt));
  else list = await db.select().from(bookings).where(eq(bookings.studentId, me.id)).orderBy(desc(bookings.createdAt));
  const out = await enrich(list);
  const payNo = me.role === "student" ? "" : (await getSettings()).commissionPayNumber || "";
  return NextResponse.json({ bookings: out.map(x => ({ ...x, commissionPayNumber: payNo })) });
}

export async function POST(req: Request) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "سجّل الدخول أولًا لإتمام الحجز" }, { status: 401 });
  const b = await req.json().catch(() => ({}));
  try {
    const settings = await getSettings();
    if (b.action === "quote") {
      const [u] = await db.select().from(units).where(eq(units.id, Number(b.unitId)));
      if (!u) return NextResponse.json({ error: "الوحدة غير موجودة" }, { status: 404 });
      const q = quote({ monthlyPrice: u.monthlyPrice, deposit: u.deposit, cleaningFee: u.cleaningFee, semesterDiscountPct: u.semesterDiscountPct, checkIn: b.checkIn, checkOut: b.checkOut, serviceFeePct: settings.serviceFeePct, commissionPct: settings.commissionPct });
      return NextResponse.json({ quote: q });
    }
    // create booking
    if (me.role === "admin") return NextResponse.json({ error: "حساب الإدارة لا يحجز" }, { status: 403 });
    if (b.idempotencyKey) {
      const [existing] = await db.select().from(bookings).where(eq(bookings.idempotencyKey, String(b.idempotencyKey)));
      if (existing) return NextResponse.json({ booking: existing, duplicate: true });
    }
    const [p] = await db.select().from(properties).where(eq(properties.id, Number(b.propertyId)));
    const [u] = await db.select().from(units).where(eq(units.id, Number(b.unitId)));
    if (!p || !u || u.propertyId !== p.id) return NextResponse.json({ error: "بيانات الحجز غير صالحة" }, { status: 400 });
    if (p.status !== "published" || u.status !== "active") return NextResponse.json({ error: "السكن غير متاح للحجز حاليًا" }, { status: 400 });
    if (p.ownerId === me.id) return NextResponse.json({ error: "لا يمكنك حجز سكنك الخاص" }, { status: 400 });
    const guests = Math.max(1, Number(b.guests || 1));
    if (guests > u.capacity && !u.unitType.includes("سرير")) return NextResponse.json({ error: `السعة القصوى لهذه الوحدة ${u.capacity} أفراد` }, { status: 400 });
    if (u.unitType.includes("سرير") && guests > u.totalBeds) return NextResponse.json({ error: "عدد الأسرّة المطلوب أكبر من المتاح" }, { status: 400 });
    if (String(b.checkIn) < u.availableFrom) return NextResponse.json({ error: `الوحدة متاحة من ${u.availableFrom}` }, { status: 400 });
    const q = quote({ monthlyPrice: u.monthlyPrice, deposit: u.deposit, cleaningFee: u.cleaningFee, semesterDiscountPct: u.semesterDiscountPct, checkIn: b.checkIn, checkOut: b.checkOut, serviceFeePct: settings.serviceFeePct, commissionPct: settings.commissionPct });
    // availability check inside guarded section
    const existing = await db.select().from(bookings).where(eq(bookings.unitId, u.id));
    const used = existing.filter(x => ACTIVE.includes(x.status) && overlap(b.checkIn, b.checkOut, x.checkIn, x.checkOut)).reduce((a, x) => a + (u.unitType.includes("سرير") ? x.guests : 1), 0);
    const need = u.unitType.includes("سرير") ? guests : 1;
    if (used + need > u.totalBeds) return NextResponse.json({ error: "الوحدة ممتلئة في التواريخ دي — جرّب تواريخ أو وحدة تانية" }, { status: 409 });
    const [bk] = await db.insert(bookings).values({
      code: bookingCode(), studentId: me.id, ownerId: p.ownerId, propertyId: p.id, unitId: u.id, checkIn: b.checkIn, checkOut: b.checkOut, guests,
      status: "pending_owner", rentSubtotal: q.rentSubtotal, discount: q.discount, serviceFee: q.serviceFee, cleaningFee: q.cleaningFee, depositAmount: q.depositAmount,
      total: q.total, payableNow: q.payableNow, remaining: q.remaining, platformFee: q.platformFee,
      snapshot: { ...q, propertyTitle: p.title, unitName: u.name },
      history: [{ status: "pending_owner", at: new Date().toISOString(), by: me.name }], notes: String(b.notes || ""), idempotencyKey: b.idempotencyKey ? String(b.idempotencyKey) : null,
    }).returning();
    await notify(p.ownerId, "طلب حجز جديد", `طلب ${bk.code} في «${p.title}» من ${me.name} — راجعه وقبوله من لوحتك`, "booking");
    await audit(me, "booking.create", `booking:${bk.id}`, `${bk.code} total=${q.total}`);
    return NextResponse.json({ booking: bk });
  } catch (e) { const msg = e instanceof Error ? e.message : String(e); const safe = /^[^A-Za-z]/.test(msg) ? msg : "حدث خطأ غير متوقع"; if (safe !== msg) console.error("booking error", e); return NextResponse.json({ error: safe }, { status: 400 }); }
}

export async function PATCH(req: Request) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "سجّل الدخول" }, { status: 401 });
  const b = await req.json().catch(() => ({}));
  const [bk] = await db.select().from(bookings).where(eq(bookings.id, Number(b.bookingId)));
  if (!bk) return NextResponse.json({ error: "الحجز غير موجود" }, { status: 404 });
  const push = (status: string, note?: string) => [...bk.history, { status, at: new Date().toISOString(), by: me.name, note }];
  try {
    if (b.action === "accept") {
      if (bk.ownerId !== me.id) return NextResponse.json({ error: "فقط مسؤول العقارات يقبل الطلب" }, { status: 403 });
      if (bk.status !== "pending_owner") return NextResponse.json({ error: "الحجز ليس بانتظار موافقتك" }, { status: 400 });
      const settings = await getSettings();
      const pct = settings.commissionPct > 0 ? settings.commissionPct : COMMISSION_FALLBACK_PCT;
      const commission = { pct, amount: Math.round(((bk.rentSubtotal - bk.discount) * pct) / 100), paid: false, paidAt: null as string | null };
      const [nb] = await db.update(bookings).set({ snapshot: { ...(bk.snapshot || {}), commission }, status: "confirmed", history: push("confirmed", "قبل مسؤول العقارات الطلب — الاتفاق على الدفع بين الطالب ومسؤول العقارات خارج الموقع") }).where(eq(bookings.id, bk.id)).returning();
      await notify(bk.studentId, "مسؤول العقارات وافق على طلبك", `حجز ${bk.code} وافق عليه مسؤول العقارات. تواصل مع مسؤول العقارات من الرسائل جوه الموقع للاتفاق على الدفع.`, "booking");
      return NextResponse.json({ booking: nb });
    }
    if (b.action === "commission_paid") {
      if (bk.ownerId !== me.id) return NextResponse.json({ error: "فقط مسؤول العقارات يسجّل دفع العمولة" }, { status: 403 });
      const c = (bk.snapshot as any)?.commission;
      if (!c) return NextResponse.json({ error: "لا توجد عمولة على هذا الحجز" }, { status: 400 });
      if (c.paid) return NextResponse.json({ booking: bk });
      const [nb] = await db.update(bookings).set({ snapshot: { ...(bk.snapshot || {}), commission: { ...c, paid: true, paidAt: new Date().toISOString() } }, history: push(bk.status, "سجّل مسؤول العقارات دفع عمولة المنصة") }).where(eq(bookings.id, bk.id)).returning();
      await audit(me, "booking.commission_paid", `booking:${bk.id}`, `amount=${c.amount}`);
      return NextResponse.json({ booking: nb });
    }
    if (b.action === "reject") {
      if (bk.ownerId !== me.id) return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
      if (bk.status !== "pending_owner") return NextResponse.json({ error: "لا يمكن رفض الحجز الآن" }, { status: 400 });
      const [nb] = await db.update(bookings).set({ status: "rejected", cancelReason: String(b.reason || "غير متاح"), history: push("rejected", String(b.reason || "")) }).where(eq(bookings.id, bk.id)).returning();
      await notify(bk.studentId, "تم رفض طلب الحجز", `حجز ${bk.code}: ${b.reason || "مسؤول العقارات غير متاح في هذه التواريخ"}`, "booking");
      return NextResponse.json({ booking: nb });
    }
    if (b.action === "cancel") {
      if (bk.studentId !== me.id && bk.ownerId !== me.id && me.role !== "admin") return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
      if (["cancelled", "refunded", "completed", "rejected"].includes(bk.status)) return NextResponse.json({ error: "الحجز منتهي أصلًا" }, { status: 400 });
      const note = "تم إلغاء الحجز وفُتحت التواريخ من جديد.";
      const [nb] = await db.update(bookings).set({ status: "cancelled", refundAmount: 0, cancelReason: String(b.reason || ""), history: push("cancelled", note) }).where(eq(bookings.id, bk.id)).returning();
      await notify(bk.studentId === me.id ? bk.ownerId : bk.studentId, "تم إلغاء حجز", `حجز ${bk.code} اتلغى. ${note}`, "booking");
      await audit(me, "booking.cancel", `booking:${bk.id}`, "cancelled");
      return NextResponse.json({ booking: nb, refund: 0, refundAvailable: false, note });
    }
    if (b.action === "complete") {
      if (me.role !== "admin" && bk.ownerId !== me.id) return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
      if (!["confirmed", "awaiting_payment"].includes(bk.status)) return NextResponse.json({ error: "فقط الحجوزات المقبولة تُستكمل" }, { status: 400 });
      const [nb] = await db.update(bookings).set({ status: "completed", history: push("completed", "انتهت الإقامة — التأمين يُرد بعد المعاينة") }).where(eq(bookings.id, bk.id)).returning();
      await notify(bk.studentId, "إقامتك انتهت — قيّم تجربتك", "دلوقتي تقدر تقيّم السكن وتساعد طلاب غيرك", "review");
      return NextResponse.json({ booking: nb });
    }
    return NextResponse.json({ error: "إجراء غير معروف" }, { status: 400 });
  } catch (e) { console.error("bookings error", e); return NextResponse.json({ error: "حدث خطأ غير متوقع" }, { status: 500 }); }
}
