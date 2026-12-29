import { describe, expect, it } from "vitest";
import { bounceRate, clickRate, complaintRate, deliverabilityScore, openRate } from "../index";

describe("email analytics formulas", () => {
  it("computes deliverability, bounce, complaint, open and click rates", () => {
    expect(deliverabilityScore({ delivered: 90, bounced: 5, complained: 5 })).toBe(90);
    expect(deliverabilityScore({ delivered: 0, bounced: 0, complained: 0 })).toBe(100);
    expect(bounceRate({ sent: 100, bounced: 3 })).toBe(3);
    expect(complaintRate({ sent: 100, complained: 1 })).toBe(1);
    expect(openRate({ delivered: 50, opened: 20 })).toBe(40);
    expect(clickRate({ delivered: 50, clicked: 5 })).toBe(10);
    expect(bounceRate({ sent: 0, bounced: 0 })).toBe(0);
  });
});
