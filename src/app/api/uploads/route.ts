import { NextResponse } from "next/server";
import { currentUser, audit, rateLimit } from "@/lib/server";
import { MAX_FILES_PER_REQUEST, MAX_UPLOAD_BYTES, detectImage, storageConfigured, uploadListingImage } from "@/lib/storage";

export const runtime = "nodejs";

const BODY_LIMIT = MAX_FILES_PER_REQUEST * MAX_UPLOAD_BYTES + 200_000;

export async function GET() {
  // Lets the UI know whether the photo picker should be shown at all.
  return NextResponse.json({ enabled: storageConfigured(), maxBytes: MAX_UPLOAD_BYTES, maxFiles: MAX_FILES_PER_REQUEST });
}

export async function POST(req: Request) {
  const me = await currentUser();
  if (!me || (me.role !== "owner" && me.role !== "admin")) {
    return NextResponse.json({ error: "لازم حساب مسؤول عقارات عشان ترفع صور" }, { status: 403 });
  }
  if (!storageConfigured()) {
    return NextResponse.json({ error: "رفع الصور غير مفعّل حاليًا — استخدم رابط صورة https" }, { status: 503 });
  }

  const limit = await rateLimit(`upload:${me.id}`, 40, 3600);
  if (!limit.ok) return NextResponse.json({ error: `حاول تاني بعد ${limit.retryAfter} ثانية` }, { status: 429 });

  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > BODY_LIMIT) return NextResponse.json({ error: "حجم الصور أكبر من المسموح" }, { status: 413 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "تعذّر قراءة الصور، حاول تاني" }, { status: 400 });
  }

  const files = form.getAll("file").filter((f): f is File => typeof f === "object" && f !== null && typeof (f as File).arrayBuffer === "function");
  if (!files.length) return NextResponse.json({ error: "اختار صورة أولًا" }, { status: 400 });
  if (files.length > MAX_FILES_PER_REQUEST) {
    return NextResponse.json({ error: `أقصى عدد صور في المرة الواحدة ${MAX_FILES_PER_REQUEST}` }, { status: 400 });
  }

  const images: string[] = [];
  for (const file of files) {
    const label = String(file.name || "الصورة").slice(0, 80);
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: `«${label}» أكبر من ٥ ميجا — صغّر الصورة وحاول تاني` }, { status: 413 });
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const img = detectImage(buf);
    if (!img) {
      return NextResponse.json({ error: `«${label}» مش صورة مسموحة — JPG أو PNG أو WebP فقط` }, { status: 415 });
    }
    try {
      const uploaded = await uploadListingImage(buf, img);
      images.push(uploaded.url);
    } catch (e) {
      console.error("upload error", e);
      return NextResponse.json({ error: "فشل رفع الصورة، حاول تاني" }, { status: 502 });
    }
  }

  await audit(me, "listing.image_upload", `owner:${me.id}`, `uploaded:${images.length}`);
  return NextResponse.json({ images });
}
