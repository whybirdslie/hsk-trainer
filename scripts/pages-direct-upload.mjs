import crypto from "crypto";
import fs from "fs";
import path from "path";

const ROOT = path.resolve("public");
const JWT = process.env.PAGES_UPLOAD_JWT;
const ACCOUNT_ID = "80d41f9e23a0f4af1bc6ffd553c5d5c8";
const PROJECT = "hsk-trainer";

if (!JWT) {
  console.error("Missing PAGES_UPLOAD_JWT");
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

function walk(dir, base = "") {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = path.join(base, name).replace(/\\/g, "/");
    if (fs.statSync(full).isDirectory()) out.push(...walk(full, rel));
    else out.push({ full, rel });
  }
  return out;
}

async function cf(pathname, { method = "GET", body, jwt = JWT } = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(
      `${method} ${pathname} -> ${res.status}: ${JSON.stringify(data.errors || data)}`
    );
  }
  return data.result;
}

const files = walk(ROOT);
const manifest = {};
const payloads = [];

for (const { full, rel } of files) {
  const buf = fs.readFileSync(full);
  const hash = crypto.createHash("md5").update(buf).digest("hex");
  const ext = path.extname(rel).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";
  manifest[`/${rel}`] = hash;
  payloads.push({
    key: hash,
    value: buf.toString("base64"),
    base64: true,
    metadata: { contentType },
    rel,
  });
}

console.log(`Files: ${files.length}`);
const missing = await cf("/pages/assets/check-missing", {
  method: "POST",
  body: { hashes: payloads.map((p) => p.key) },
});
const need = new Set(missing || []);
console.log(`Missing uploads: ${need.size}`);

const toUpload = payloads.filter((p) => need.has(p.key));
const BATCH = 10;
for (let i = 0; i < toUpload.length; i += BATCH) {
  const batch = toUpload.slice(i, i + BATCH).map(({ key, value, base64, metadata }) => ({
    key,
    value,
    base64,
    metadata,
  }));
  await cf("/pages/assets/upload", { method: "POST", body: batch });
  console.log(`Uploaded ${Math.min(i + BATCH, toUpload.length)}/${toUpload.length}`);
}

await cf("/pages/assets/upsert-hashes", {
  method: "POST",
  body: { hashes: payloads.map((p) => p.key) },
});

fs.writeFileSync("scripts/manifest.json", JSON.stringify(manifest, null, 2));
console.log("Wrote scripts/manifest.json");
console.log(
  JSON.stringify({
    accountId: ACCOUNT_ID,
    project: PROJECT,
    files: Object.keys(manifest).length,
  })
);
