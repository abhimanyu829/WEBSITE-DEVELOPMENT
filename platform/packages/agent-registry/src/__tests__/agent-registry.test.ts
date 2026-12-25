import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import {
  AGENT_KEYS,
  DEFAULT_AGENT_DEFINITIONS,
  assertKnownAgent,
  assertRoutingIsolation,
  canonicalJson,
  featureKeyForAgent,
  isSupervisorAgent,
  isSupervisorTool,
  snapshotHash,
} from "../index";

describe("Phase 36 agent registry", () => {
  it("registers exactly 14 isolated agents with the supervisor as sole user-facing router", () => {
    expect(AGENT_KEYS).toHaveLength(14);
    expect(DEFAULT_AGENT_DEFINITIONS).toHaveLength(14);
    const supervisors = DEFAULT_AGENT_DEFINITIONS.filter((agent) => agent.isSupervisor);
    expect(supervisors.map((agent) => agent.key)).toEqual(["supervisor"]);
    for (const agent of DEFAULT_AGENT_DEFINITIONS) {
      expect(featureKeyForAgent(agent.key)).toBe(`studio.agent.${agent.key}`);
      expect(isSupervisorAgent(agent.key)).toBe(agent.key === "supervisor");
    }
    expect(isSupervisorTool("route_subtask")).toBe(true);
    expect(isSupervisorTool("terminal.run")).toBe(false);
  });

  it("enforces routing isolation: only the supervisor may be user-facing and sub-agents need child threads", () => {
    expect(() => assertRoutingIsolation({ fromAgent: "supervisor", toAgent: "coding", userFacing: false, parentThreadId: "t1" })).not.toThrow();
    expect(() => assertRoutingIsolation({ fromAgent: "coding", toAgent: "testing", userFacing: true, parentThreadId: "t1" })).toThrow(AppError);
    expect(() => assertRoutingIsolation({ fromAgent: "coding", toAgent: "supervisor", userFacing: false, parentThreadId: "t1" })).toThrow(AppError);
    expect(() => assertRoutingIsolation({ fromAgent: "coding", toAgent: "testing", parentThreadId: null })).toThrow(AppError);
  });

  it("hashes snapshots deterministically and validates agent keys", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, 4] } })).toBe('{"a":{"c":[3,4],"d":2},"b":1}');
    expect(snapshotHash({ a: 1, b: 2 })).toBe(snapshotHash({ b: 2, a: 1 }));
    expect(() => assertKnownAgent("coding")).not.toThrow();
    expect(() => assertKnownAgent("not-an-agent")).toThrow(AppError);
  });
});
