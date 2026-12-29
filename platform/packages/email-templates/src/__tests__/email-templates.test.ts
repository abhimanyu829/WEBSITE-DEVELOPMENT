import { describe, expect, it } from "vitest";
import { EMAIL_SEED_TEMPLATES, SAMPLE_EMAIL_VARIABLES, buildTemplateFromDefinition, checkEmailAccessibility, renderEmail } from "../index";

describe("premium email templates", () => {
  it("renders every seed template with subject, HTML, plain text and accessibility checks", () => {
    expect(EMAIL_SEED_TEMPLATES.length).toBeGreaterThanOrEqual(30);
    for (const def of EMAIL_SEED_TEMPLATES) {
      const { html, text } = buildTemplateFromDefinition(def);
      const rendered = renderEmail({ htmlTemplate: html, plainTextTemplate: text, subjectTemplate: def.subjectLine, preheaderTemplate: def.preheaderText, variables: SAMPLE_EMAIL_VARIABLES });
      expect(rendered.subject.length).toBeGreaterThan(0);
      expect(rendered.html).toContain("<!doctype html>");
      expect(rendered.text.length).toBeGreaterThan(0);
      const report = checkEmailAccessibility(rendered.html, { marketing: ["marketing", "promo", "survey"].includes(def.categoryKey) });
      expect(report.passed, `${def.templateKey}: ${report.issues.join("; ")}`).toBe(true);
    }
  });

  it("escapes variables, supports defaults and strips CRLF from subjects", () => {
    const rendered = renderEmail({
      htmlTemplate: "<!doctype html><html lang=\"en\"><body><h1>{{headline|Hello}}</h1><p>{{name}}</p></body></html>",
      subjectTemplate: "Hi {{name}}\r\nBcc: attacker",
      variables: { name: "<script>alert(1)</script>" },
    });
    expect(rendered.subject).not.toContain("\n");
    expect(rendered.html).toContain("&lt;script&gt;");
    expect(rendered.html).not.toContain("<script>alert(1)</script>");
    expect(rendered.html).toContain("Hello");
  });
});
