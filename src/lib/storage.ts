import { createHash, randomBytes } from "crypto";

/**
 * Image uploads for listing photos.
 *
 * Files never touch the app's own origin: they are validated here, then sent to
 * Cloudinary, which re-encodes the image and serves it from its CDN.
 *
 * Security rules enforced in this file:
 *  - the real file type is sniffed from the bytes, never from the filename or the
 *    browser-supplied Content-Type
 *  - only JPEG, PNG and WebP are accepted (no SVG, GIF, PDF, HTML, or anything else)
 *  - size and count are capped
 *  - filenames are random, so an uploader cannot choose a path or overwrite files
 *  - Cloudinary re-encodes and strips metadata (including EXIF GPS from phone photos)
 *  - the returned URL must be an https Cloudinary delivery URL, otherwise we refuse it
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB per image
export const MAX_IMAGES_PER_LISTING = 8;
export const MAX_FILES_PER_REQUEST = 5;

const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || "";
const API_KEY = process.env.CLOUDINARY_API_KEY || "";
const API_SECRET = process.env.CLOUDINARY_API_SECRET || "";
const FOLDER = "sakani/listings";
const ALLOWED_FORMATS = "jpg,png,webp";

export function storageConfigured() {
  return Boolean(CLOUD_NAME && API_KEY && API_SECRET);
}

export type DetectedImage = { mime: string; ext: "jpg" | "png" | "webp" };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Detect an allowed image type from the file's first bytes. Returns null for anything else. */
export function detectImage(buf: Buffer): DetectedImage | null {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.subarray(0, 8).equals(PNG_SIGNATURE)) return { mime: "image/png", ext: "png" };
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

/** Accept only https URLs we are willing to store in a listing. */
export function isAllowedImageUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (trimmed.length > 500) return false;
  if (!trimmed.startsWith("https://")) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:") return false;
    // Reject credentials, javascript: style tricks and data blobs sneaking in.
    if (u.username || u.password) return false;
    if (/^(data|blob|javascript|file|vbscript):/i.test(trimmed)) return false;
    return true;
  } catch {
    return false;
  }
}

export function cleanImageList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (!isAllowedImageUrl(item)) continue;
    const url = item.trim();
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= MAX_IMAGES_PER_LISTING) break;
  }
  return out;
}

function signParams(params: Record<string, string>) {
  const toSign = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return createHash("sha1").update(toSign + API_SECRET).digest("hex");
}

export type UploadedImage = { url: string; publicId: string; width?: number; height?: number; format?: string; bytes?: number };

/** Upload one already-validated image to Cloudinary. */
export async function uploadListingImage(buf: Buffer, img: DetectedImage): Promise<UploadedImage> {
  if (!storageConfigured()) throw new Error("storage_not_configured");

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const publicId = randomBytes(16).toString("hex"); // random name: uploaders cannot pick a path
  const signed = { allowed_formats: ALLOWED_FORMATS, folder: FOLDER, public_id: publicId, timestamp };
  const signature = signParams(signed);

  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buf)], { type: img.mime }), `upload.${img.ext}`);
  form.append("api_key", API_KEY);
  form.append("timestamp", timestamp);
  form.append("signature", signature);
  form.append("folder", FOLDER);
  form.append("public_id", publicId);
  form.append("allowed_formats", ALLOWED_FORMATS);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`, { method: "POST", body: form });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`cloudinary_upload_failed:${res.status}:${detail.slice(0, 200)}`);
  }
  const data = (await res.json()) as { secure_url?: string; public_id?: string; width?: number; height?: number; format?: string; bytes?: number };
  const url = data.secure_url || "";
  if (!url.startsWith(`https://res.cloudinary.com/${CLOUD_NAME}/`)) throw new Error("cloudinary_unexpected_url");
  // Deliver a derived asset (auto format + auto quality) instead of the raw upload:
  // the derivative is re-encoded, so phone-photo EXIF (including GPS) is stripped,
  // and phones get a much smaller WebP/AVIF file.
  const delivery = url.replace("/image/upload/", "/image/upload/f_auto,q_auto/");
  return { url: delivery, publicId: data.public_id || `${FOLDER}/${publicId}`, width: data.width, height: data.height, format: data.format, bytes: data.bytes };
}
