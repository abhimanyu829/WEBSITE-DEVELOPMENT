import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import { slugify, validateProjectPath } from "../path-policy";

describe("validateProjectPath", () => {
  it("normalises safe paths", () => {
    expect(validateProjectPath("index.html")).toBe("index.html");
    expect(validateProjectPath("assets\\css\\site.css")).toBe("assets/css/site.css");
    expect(validateProjectPath("src//app/page.tsx")).toBe("src/app/page.tsx");
  });

  it.each([
    "../secret.txt",
    "assets/../../etc/passwd",
    "/etc/passwd",
    "C:\\Windows\\win.ini",
    ".env",
    "src/.git/config",
    "con",
    "folder/NUL.txt",
    "bad\0name.txt",
    "file<name>.html",
    "",
    "a".repeat(241),
  ])("rejects unsafe path: %s", (path) => {
    expect(() => validateProjectPath(path)).toThrow(AppError);
  });
});

describe("slugify", () => {
  it("produces url safe slugs", () => {
    expect(slugify("Kova — Spring Drop!")).toBe("kova-spring-drop");
    expect(slugify("Børeo")).toBe("boreo");
    expect(slugify("   ")).toBe("untitled");
  });
});
