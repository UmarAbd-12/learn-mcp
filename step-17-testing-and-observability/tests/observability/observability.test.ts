import { describe, expect, it, vi } from "vitest";
import prompts from "../../evals/prompts.json";
import { logToolCall, withSpan } from "../../src/observability";

describe("step-17 observability and eval coverage", () => {
  it("logs structured tool calls without leaking secrets", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const record = logToolCall({
      level: "error",
      traceId: "trace-123",
      orgId: "org-test",
      userId: "user-test",
      tool: "create_order",
      durationMs: 42,
      status: "error",
      errorType: "postgresql://neondb_owner:npg_Secret@host/db failed",
    });

    expect(record.event).toBe("mcp.tool.call");
    expect(record.errorType).toContain("[REDACTED_DB_URL]");
    expect(record.errorType).not.toContain("npg_Secret");
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("wraps operations in custom spans with timing and error propagation", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const val = await withSpan("db.query", { orgId: "org-1" }, async () => 42);
    expect(val).toBe(42);
    expect(logSpy).toHaveBeenCalledTimes(1);

    await expect(
      withSpan("queue.send", { orgId: "org-1" }, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(errSpy).toHaveBeenCalledTimes(1);

    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it("includes 30 realistic eval prompts with expected tools", () => {
    expect(prompts.length).toBe(30);
    for (const p of prompts) {
      expect(p.prompt.length).toBeGreaterThan(5);
      expect(p.expectedTool).toBeTruthy();
    }
  });
});
