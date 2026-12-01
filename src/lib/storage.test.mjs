import assert from "node:assert/strict";
import test from "node:test";
import { detectImage, isAllowedImageUrl, cleanImageList, MAX_IMAGES_PER_LISTING } from "./storage.ts";

const pad = (head, size = 64) => Buffer.concat([Buffer.from(head), Buffer.alloc(size, 0)]);

const jpeg = pad([0xff, 0xd8, 0xff, 0xe0]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0)]);
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBP"), Buffer.alloc(64, 0)]);
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const html = Buffer.from("<!doctype html><html><body>hi</body></html>");
const pdf = Buffer.from("%PDF-1.7\n%...");
const gif = Buffer.from("GIF89a" + "0".repeat(60));
const php = Buffer.from("<?php system($_GET['c']); ?>");

test("accepts real jpeg, png and webp signatures", () => {
  assert.equal(detectImage(jpeg)?.mime, "image/jpeg");
  assert.equal(detectImage(png)?.mime, "image/png");
  assert.equal(detectImage(webp)?.mime, "image/webp");
});

test("rejects svg, html, pdf, gif, php and short buffers", () => {
  for (const buf of [svg, html, pdf, gif, php, Buffer.alloc(4)]) {
    assert.equal(detectImage(buf), null);
  }
});

test("a file named .jpg but holding html is rejected", () => {
  // detection only looks at the bytes, so the name cannot smuggle a script through
  assert.equal(detectImage(Buffer.from("<html><script>alert(1)</script></html>")), null);
});

test("only https image urls are stored", () => {
  assert.equal(isAllowedImageUrl("https://res.cloudinary.com/demo/image/upload/a.jpg"), true);
  assert.equal(isAllowedImageUrl("http://example.com/a.jpg"), false);
  assert.equal(isAllowedImageUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedImageUrl("data:image/png;base64,AAAA"), false);
  assert.equal(isAllowedImageUrl("blob:https://x/y"), false);
  assert.equal(isAllowedImageUrl("https://user:pass@example.com/a.jpg"), false);
  assert.equal(isAllowedImageUrl("https://" + "a".repeat(600) + ".com/x.jpg"), false);
  assert.equal(isAllowedImageUrl(42), false);
  assert.equal(isAllowedImageUrl(null), false);
});

test("image list drops invalid entries, duplicates and extra photos", () => {
  const list = [
    "https://res.cloudinary.com/demo/a.jpg",
    "https://res.cloudinary.com/demo/a.jpg",
    "http://insecure.example/b.jpg",
    "javascript:alert(1)",
    ...Array.from({ length: 12 }, (_, i) => `https://res.cloudinary.com/demo/${i}.jpg`),
  ];
  const cleaned = cleanImageList(list);
  assert.equal(cleaned.length, MAX_IMAGES_PER_LISTING);
  assert.equal(cleaned[0], "https://res.cloudinary.com/demo/a.jpg");
  assert.equal(new Set(cleaned).size, cleaned.length);
  assert.equal(cleanImageList("not-an-array").length, 0);
});
