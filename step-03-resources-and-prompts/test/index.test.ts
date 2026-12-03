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
    resources?: Array<{ uri: string; name: string; title?: string }>;
    resourceTemplates?: Array<{ uriTemplate: string; name: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{ name: string; title?: string }>;
    messages?: Array<{
      role: string;
      content: { type: string; text?: string };
    }>;
  };
  error?: { code: number; message: string };
}

async function callMcp(
  method: string,
  params: Record<string, unknown>,
  id: number,
  allowError = false,
): Promise<JsonRpcResult> {
  const response = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof (params.name ?? params.uri) === "string"
        ? { "Mcp-Name": String(params.name ?? params.uri) }
        : {}),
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

  if (!allowError && response.status !== 200) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as JsonRpcResult;
}

describe("learn-mcp-step-03 resources and prompts", () => {
  it("lists and reads notes as note://{id} resources", async () => {
    const created = await callMcp(
      "tools/call",
      {
        name: "create_note",
        arguments: {
          accountName: "Lahore Traders",
          title: "Quarterly restock",
          body: "Needs 200 cartons of cooking oil next Monday.",
          priority: "high",
        },
      },
      1,
    );
    const createdNote = created.result?.structuredContent?.note as {
      id: string;
    };

    const templates = await callMcp("resources/templates/list", {}, 2);
    expect(
      templates.result?.resourceTemplates?.map((t) => t.uriTemplate),
    ).toContain("note://{id}");

    const listed = await callMcp("resources/list", {}, 3);
    const uris = listed.result?.resources?.map((r) => r.uri) ?? [];
    expect(uris).toContain(`note://${createdNote.id}`);

    const read = await callMcp(
      "resources/read",
      { uri: `note://${createdNote.id}` },
      4,
    );
    expect(read.result?.contents?.[0]?.text).toContain("Lahore Traders");
    expect(read.result?.contents?.[0]?.text).toContain("Quarterly restock");

    const missing = await callMcp(
      "resources/read",
      { uri: "note://does-not-exist" },
      5,
      true,
    );
    expect(missing.error).toBeDefined();
    expect(missing.error?.message).toContain("not found");

    await callMcp(
      "tools/call",
      { name: "delete_note", arguments: { id: createdNote.id } },
      6,
    );
  });

  it("lists and renders the summarize_notes prompt with and without tag", async () => {
    const listRes = await callMcp("prompts/list", {}, 10);
    expect(listRes.result?.prompts?.map((p) => p.name)).toContain(
      "summarize_notes",
    );

    const noTag = await callMcp(
      "prompts/get",
      { name: "summarize_notes", arguments: {} },
      11,
    );
    expect(noTag.result?.messages?.[0]?.content.text).toContain(
      "all available account notes",
    );

    const withTag = await callMcp(
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "high" } },
      12,
    );
    expect(withTag.result?.messages?.[0]?.content.text).toContain('"high"');
  });
});
