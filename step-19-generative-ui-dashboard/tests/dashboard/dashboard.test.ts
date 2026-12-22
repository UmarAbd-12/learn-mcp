import { describe, expect, it } from "vitest";
import dashboardPrompts from "../../evals/dashboard-prompts.json";
import { kpiOverviewHtml } from "../../src/widgets/dist";

describe("step-19 generative UI dashboard widgets & intent evals", () => {
  it("builds the KPI Overview widget HTML bundle", () => {
    expect(kpiOverviewHtml).toContain("Stockroom KPI Overview");
    expect(kpiOverviewHtml).toContain("<div id=\"root\"></div>");
  });

  it("covers 20 plain-language dashboard prompts mapped to tools and widgets", () => {
    expect(dashboardPrompts.length).toBe(20);
    const kpiCount = dashboardPrompts.filter(
      (p) => p.expectedTool === "get_dashboard_overview",
    ).length;
    expect(kpiCount).toBeGreaterThanOrEqual(3);
  });
});
