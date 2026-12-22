import { redactSecrets } from "./security";

export interface SpanContext {
  traceId: string;
  spanId: string;
  name: string;
  startMs: number;
  attributes: Record<string, string | number | boolean>;
}

export interface ToolLogEntry {
  level: "info" | "error";
  event: "mcp.tool.call";
  traceId: string;
  orgId: string;
  userId: string;
  tool: string;
  durationMs: number;
  status: "ok" | "error" | "denied" | "confirmation_required";
  errorType?: string;
  timestamp: string;
}

/**
 * Emits a structured JSON log line for Cloudflare Workers Logs.
 * Never logs secrets, bearer tokens, connection strings, or full personal data.
 */
export function logToolCall(entry: Omit<ToolLogEntry, "event" | "timestamp">): ToolLogEntry {
  const safeErrorType = entry.errorType
    ? redactSecrets(entry.errorType).slice(0, 120)
    : undefined;

  const record: ToolLogEntry = {
    ...entry,
    event: "mcp.tool.call",
    errorType: safeErrorType,
    timestamp: new Date().toISOString(),
  };

  console.log(JSON.stringify(record));
  return record;
}

/**
 * Wraps a database, queue, workflow, or tool operation in a custom span,
 * emitting structured start/end timing for Workers Traces and Logs.
 */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: SpanContext) => Promise<T>,
  traceId: string = crypto.randomUUID(),
): Promise<T> {
  const span: SpanContext = {
    traceId,
    spanId: crypto.randomUUID().slice(0, 16),
    name,
    startMs: Date.now(),
    attributes,
  };

  try {
    const result = await fn(span);
    console.log(
      JSON.stringify({
        event: "mcp.span",
        traceId: span.traceId,
        spanId: span.spanId,
        name: span.name,
        durationMs: Date.now() - span.startMs,
        status: "ok",
        attributes: span.attributes,
        timestamp: new Date().toISOString(),
      }),
    );
    return result;
  } catch (err) {
    const errorType = err instanceof Error ? err.name : "UnknownError";
    console.error(
      JSON.stringify({
        event: "mcp.span",
        traceId: span.traceId,
        spanId: span.spanId,
        name: span.name,
        durationMs: Date.now() - span.startMs,
        status: "error",
        errorType,
        attributes: span.attributes,
        timestamp: new Date().toISOString(),
      }),
    );
    throw err;
  }
}
