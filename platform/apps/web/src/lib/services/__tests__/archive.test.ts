import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import { ARCHIVE_LIMITS, extractZipTemplate, validateArchiveEntry } from "../archive";

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zip Test</title></head><body><h1>Hello</h1></body></html>`;

describe("template archive ingestion", () => {
  it("ingests a valid HTML+ZIP upload and validates package.json when present", () => {
    const zip = zipSync({ "index.html": strToU8(HTML), "package.json": strToU8('{"name":"zip-template"}'), "README.md": strToU8("hello") });
    const result = extractZipTemplate(b64(zip));
    expect(result.source).toBe("zip");
    expect(result.files.map((f) => f.path).sort()).toEqual(["README.md", "index.html", "package.json"]);
    expect(result.indexHtml).toContain("Hello");
  });

  it("rejects zip-slip, absolute, hidden, symlink and oversized entries", () => {
    expect(() => validateArchiveEntry({ path: "../evil.html", size: 10 })).toThrow(AppError);
    expect(() => validateArchiveEntry({ path: "nested/../../evil.html", size: 10 })).toThrow(AppError);
    expect(() => validateArchiveEntry({ path: "/etc/passwd", size: 10 })).toThrow(AppError);
    expect(() => validateArchiveEntry({ path: "C:\\Windows\\system.ini", size: 10 })).toThrow(AppError);
    expect(() => validateArchiveEntry({ path: ".env", size: 10 })).toThrow(AppError);
    expect(() => validateArchiveEntry({ path: "link.html", size: 10, unixMode: 0o120777 })).toThrow(/symlink/i);
    expect(() => validateArchiveEntry({ path: "huge.html", size: ARCHIVE_LIMITS.maxFileBytes + 1 })).toThrow(/2 MB/);
  });

  it("rejects a zip containing a zip-slip entry", () => {
    const zip = zipSync({ "index.html": strToU8(HTML), "../escape.txt": strToU8("nope") });
    expect(() => extractZipTemplate(b64(zip))).toThrow(AppError);
  });

  it("rejects binary files, missing index.html, invalid package.json, too many files and oversized archives", () => {
    // Safe static binaries (png/fonts/media) are preserved as data URIs during ingest.
    const image = zipSync({ "index.html": strToU8(HTML), "logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]) });
    const ingestedImage = extractZipTemplate(b64(image));
    const logo = ingestedImage.files.find((f) => f.path === "logo.png");
    expect(logo?.content.startsWith("data:image/png;base64,")).toBe(true);

    const binary = zipSync({ "index.html": strToU8(HTML), "payload.bin": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]) });
    expect(() => extractZipTemplate(b64(binary))).toThrow(/Binary file/);

    const noIndex = zipSync({ "page.html": strToU8(HTML) });
    expect(() => extractZipTemplate(b64(noIndex))).toThrow(/index\.html/);

    const badPkg = zipSync({ "index.html": strToU8(HTML), "package.json": strToU8("{not json") });
    expect(() => extractZipTemplate(b64(badPkg))).toThrow(/package\.json/);

    const entries: Record<string, Uint8Array> = { "index.html": strToU8(HTML) };
    for (let i = 0; i < ARCHIVE_LIMITS.maxFiles + 1; i += 1) entries[`notes/file-${i}.txt`] = strToU8("x");
    expect(() => extractZipTemplate(b64(zipSync(entries)))).toThrow(new RegExp(`more than ${ARCHIVE_LIMITS.maxFiles} files`));

    expect(() => extractZipTemplate("A".repeat(7_500_000))).toThrow();
  });
});
