"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { KeyRound, ShieldCheck, Mail, UserRound, CheckCircle2, AlertCircle, Eye, EyeOff } from "lucide-react";
import { api, patch, post, Ctx } from "@/lib/client";
import { btnP, card, Field, inp } from "./ui";

const MIN_PASSWORD = 8;

function NameChange({ ctx }: { ctx: Ctx }) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api("/api/social?kind=name_request").then((r: any) => setPending(r.request || null)).catch(() => {}); }, []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    const v = name.trim();
    if (v.length < 2) return setErr("اكتب الاسم الجديد (حرفين على الأقل)");
    setBusy(true);
    try {
      const r = await post("/api/social", { action: "name_request", name: v });
      setPending(r.request); setName(""); ctx.toast("تم إرسال طلب تغيير الاسم للمراجعة ✅");
    } catch (e2: any) { setErr(e2?.message || "تعذّر إرسال الطلب، حاول تاني"); } finally { setBusy(false); }
  };
  return <div className={card + " p-5"}>
    <p className="font-bold text-sm text-heading flex items-center gap-2"><UserRound size={16} /> تغيير الاسم</p>
    <p className="text-xs text-muted mt-1">الاسم مش بيتغير لوحده: الطلب بيروح لمسؤول المنصة يوافق عليه أو يرفضه.</p>
    {pending
      ? <p className="text-sm font-bold text-amber-700 mt-3 flex items-center gap-2"><AlertCircle size={15} /> طلبك «{pending.requestedName}» قيد المراجعة.</p>
      : <form className="mt-3 flex flex-wrap gap-2 items-end" onSubmit={submit}>
          <div className="flex-1 min-w-[200px]"><Field label="الاسم الجديد"><input className={inp} value={name} onChange={e => setName(e.target.value)} placeholder="اكتب الاسم اللي تحبه" /></Field></div>
          <button className={btnP} disabled={busy}>{busy ? "..." : "إرسال الطلب"}</button>
        </form>}
    {err && <p className="text-sm font-bold text-red-600 mt-2 flex items-center gap-1.5"><AlertCircle size={15} /> {err}</p>}
  </div>;
}

function PasswordField({ label, value, onChange, autoComplete }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string }) {
  const [show, setShow] = useState(false);
  return <Field label={label}>
    <div className="relative">
      <input className={inp + " pe-11"} type={show ? "text" : "password"} autoComplete={autoComplete} value={value} onChange={e => onChange(e.target.value)} />
      <button type="button" onClick={() => setShow(v => !v)} aria-label={show ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"} aria-pressed={show} className="absolute end-2 top-1/2 -translate-y-1/2 p-2 text-muted hover:text-primary rounded-lg">
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  </Field>;
}

export function AccountView({ ctx }: { ctx: Ctx }) {
  const user = ctx.user;
  const [f, setF] = useState({ current: "", next: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  if (!user) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(""); setDone(false);
    if (!f.current) return setError("اكتب كلمة المرور الحالية");
    if (f.next.length < MIN_PASSWORD) return setError(`كلمة المرور الجديدة لازم تكون ${MIN_PASSWORD} أحرف على الأقل`);
    if (f.next !== f.confirm) return setError("كلمة المرور الجديدة وتأكيدها مش متطابقين");
    if (f.next === f.current) return setError("كلمة المرور الجديدة لازم تختلف عن الحالية");
    setBusy(true);
    try {
      await patch("/api/auth", { currentPassword: f.current, newPassword: f.next });
      setF({ current: "", next: "", confirm: "" });
      setDone(true);
      ctx.toast("تم تغيير كلمة المرور ✅");
    } catch (err: any) {
      setError(err?.message || "تعذّر تغيير كلمة المرور، حاول تاني");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-5">
      <div>
        <h1 className="font-black text-2xl text-heading">حسابي والأمان</h1>
        <p className="text-sm text-muted mt-1">بياناتك الأساسية وتغيير كلمة المرور.</p>
      </div>

      <div className={card + " p-5"}>
        <p className="font-bold text-sm text-heading mb-3 flex items-center gap-2"><UserRound size={16} /> بيانات الحساب</p>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="الاسم"><div className={inp + " bg-soft text-muted"}>{user.name}</div></Field>
          <div className="min-w-0"><Field label="البريد الإلكتروني"><div className={inp + " bg-soft text-muted flex items-center gap-2 min-w-0 overflow-hidden"} dir="ltr" style={{ textAlign: "right" }}><Mail size={14} className="shrink-0" /><span className="truncate">{user.email}</span></div></Field></div>
        </div>
        <p className="text-xs text-muted mt-2">الدور: {user.role === "admin" ? "مشرف" : user.role === "owner" ? "مسؤول عقارات" : "طالب"}{user.isVerified ? " • موثّق ✅" : ""}</p>
      </div>

      <NameChange ctx={ctx} />

      <form className={card + " p-5 space-y-4"} onSubmit={submit}>
        <p className="font-bold text-sm text-heading flex items-center gap-2"><KeyRound size={16} /> تغيير كلمة المرور</p>
        <PasswordField label="كلمة المرور الحالية" autoComplete="current-password" value={f.current} onChange={v => setF({ ...f, current: v })} />
        <div className="grid sm:grid-cols-2 gap-3">
          <PasswordField label="كلمة المرور الجديدة" autoComplete="new-password" value={f.next} onChange={v => setF({ ...f, next: v })} />
          <PasswordField label="تأكيد كلمة المرور الجديدة" autoComplete="new-password" value={f.confirm} onChange={v => setF({ ...f, confirm: v })} />
        </div>
        <p className="text-[11px] text-muted">{MIN_PASSWORD} أحرف على الأقل. أي أجهزة تانية مسجّلة دخول هتخرج تلقائيًا، وهتفضل إنت داخل هنا.</p>

        {error && <p className="text-sm font-bold text-red-600 flex items-center gap-1.5"><AlertCircle size={15} /> {error}</p>}
        {done && <p className="text-sm font-bold text-emerald-700 flex items-center gap-1.5"><CheckCircle2 size={15} /> تم تغيير كلمة المرور، استخدم الجديدة في الدخول بعد كده.</p>}

        <button className={btnP} disabled={busy} type="submit">{busy ? "جارٍ الحفظ…" : "حفظ كلمة المرور الجديدة"}</button>
      </form>

      <p className="text-xs text-muted flex items-center gap-1.5"><ShieldCheck size={14} /> كلمة المرور بتتخزن مشفّرة (scrypt) ومحدش يقدر يشوفها، ولا حتى الإدارة.</p>
    </div>
  );
}
