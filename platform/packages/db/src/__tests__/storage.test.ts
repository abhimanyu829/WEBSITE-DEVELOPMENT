import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import { assertOrgObjectPath, orgObjectPath } from "../storage/signed-url";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("tenant storage path policy", () => {
  it("accepts object paths inside the active workspace prefix", () => {
    expect(assertOrgObjectPath(ORG, `orgs/${ORG}/projects/p1/index.html`)).toBe(`orgs/${ORG}/projects/p1/index.html`);
    expect(orgObjectPath(ORG, "templates", "kova.html")).toBe(`orgs/${ORG}/templates/kova.html`);
  });

  it("rejects another workspace's prefix and non-UUID workspace ids", () => {
    expect(() => assertOrgObjectPath(ORG, `orgs/${OTHER}/secret.html`)).toThrow(AppError);
    expect(() => assertOrgObjectPath("not-a-uuid", `orgs/not-a-uuid/file`)).toThrow(AppError);
  });

  it.each(["../secret", `orgs/${ORG}/../${OTHER}/x`, "orgs//x", ".hidden/file", "orgs/ORG/file\\..\\x", `orgs/${ORG}/`])("rejects traversal or malformed path: %s", (path) => {
    expect(() => assertOrgObjectPath(ORG, path.replace("ORG", ORG))).toThrow(AppError);
  });
});
