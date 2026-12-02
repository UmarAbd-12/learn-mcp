import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface ToolMeta {
  name: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}

interface JsonRpcResult {
  jsonrpc: string;
  id: number | string;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: ToolMeta[];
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

describe("learn-mcp-step-02 notes MCP server", () => {
  it("lists all four notes tools with accurate safety annotations", async () => {
    const body = await callMcp("tools/list", {}, 1);
    const tools = body.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect([...byName.keys()]).toEqual(
      expect.arrayContaining(["list_notes", "get_note", "create_note", "delete_note"]),
    );
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, lists, reads, filters, and deletes notes in Workers KV", async () => {
    const created = await callMcp(
      "tools/call",
      {
        name: "create_note",
        arguments: {
          accountName: "Karachi Foods",
          title: "Send price list",
          body: "Called Ali; wants updated wholesale price list on Friday.",
          priority: "high",
        },
      },
      10,
    );

    const createdNote = created.result?.structuredContent?.note as {
      id: string;
      accountName: string;
    };
    expect(createdNote.id).toBeTruthy();
    expect(createdNote.accountName).toBe("Karachi Foods");

    const listed = await callMcp(
      "tools/call",
      { name: "list_notes", arguments: { accountName: "karachi", priority: "high" } },
      11,
    );
    expect(listed.result?.structuredContent?.count).toBe(1);

    const fetched = await callMcp(
      "tools/call",
      { name: "get_note", arguments: { id: createdNote.id } },
      12,
    );
    expect(fetched.result?.isError).not.toBe(true);
    expect(fetched.result?.content?.[0]?.text).toContain("Send price list");

    const deleted = await callMcp(
      "tools/call",
      { name: "delete_note", arguments: { id: createdNote.id } },
      13,
    );
    expect(deleted.result?.structuredContent?.deleted).toBe(true);

    const missing = await callMcp(
      "tools/call",
      { name: "get_note", arguments: { id: createdNote.id } },
      14,
    );
    expect(missing.result?.isError).toBe(true);
    expect(missing.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("returns a recoverable error when deleting a missing note", async () => {
    const res = await callMcp(
      "tools/call",
      { name: "delete_note", arguments: { id: "nonexistent-id" } },
      20,
    );
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain("list_notes");
  });
});
