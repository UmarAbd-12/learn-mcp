import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResult {
  jsonrpc: string;
  id: number | string;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{ name: string }>;
  };
  error?: { code: number; message: string };
}

async function callMcp(
  method: string,
  params: Record<string, unknown>,
  id: number,
): Promise<JsonRpcResult> {
  const response = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  if (response.status !== 200) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as JsonRpcResult;
}

describe("learn-mcp-step-01 MCP server", () => {
  it("lists greet and get_time tools", async () => {
    const body = await callMcp("tools/list", {}, 1);
    const toolNames = body.result?.tools?.map((t) => t.name) ?? [];
    expect(toolNames).toContain("greet");
    expect(toolNames).toContain("get_time");
  });

  it("handles 20 concurrent greet calls without mixing state", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer-${i + 1}`);

    const responses = await Promise.all(
      names.map((name, idx) =>
        callMcp("tools/call", { name: "greet", arguments: { name } }, idx + 10),
      ),
    );

    responses.forEach((body, idx) => {
      const expectedName = names[idx];
      const text = body.result?.content?.[0]?.text ?? "";
      expect(body.error).toBeUndefined();
      expect(text).toContain(expectedName);
      expect(body.result?.structuredContent?.name).toBe(expectedName);
    });
  });

  it("returns current time and rejects invalid timezones cleanly", async () => {
    const valid = await callMcp(
      "tools/call",
      { name: "get_time", arguments: { timezone: "Asia/Karachi" } },
      100,
    );
    expect(valid.result?.isError).not.toBe(true);
    expect(valid.result?.content?.[0]?.text).toContain("Asia/Karachi");

    const invalid = await callMcp(
      "tools/call",
      { name: "get_time", arguments: { timezone: "Mars/Olympus_Mons" } },
      101,
    );
    expect(invalid.result?.isError).toBe(true);
    expect(invalid.result?.content?.[0]?.text).toContain("Invalid IANA timezone");
  });
});
