import { App, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef, useState } from "react";

export interface ToolResultPayload<T = Record<string, unknown>> {
  structuredContent?: T;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

export function extractResultData<T>(result: ToolResultPayload<T> | null): T | null {
  if (!result) return null;
  if (result.structuredContent) {
    return result.structuredContent;
  }
  const text = result.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function useMcpApp<T = Record<string, unknown>>(name: string) {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hostContext, setHostContext] = useState<McpUiHostContext | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const app = new App({ name, version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;

    app.ontoolresult = (result) => {
      const payload = result as unknown as ToolResultPayload<T>;
      if (payload.isError) {
        const errText =
          payload.content?.find((c) => c.type === "text")?.text ??
          "Tool call failed.";
        setError(errText);
        return;
      }
      setError(null);
      const parsed = extractResultData<T>(payload);
      if (parsed) {
        setData(parsed);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      setHostContext((prev) => ({ ...prev, ...ctx }));
    };

    void app.connect().then(() => {
      const ctx = app.getHostContext();
      if (ctx) {
        setHostContext(ctx);
      }
    });

    return () => {
      appRef.current = null;
    };
  }, [name]);

  const callTool = useCallback(
    async <R = Record<string, unknown>>(
      toolName: string,
      args: Record<string, unknown>,
    ): Promise<ToolResultPayload<R> | null> => {
      const app = appRef.current;
      if (!app) return null;
      setBusy(true);
      setError(null);
      try {
        const res = (await app.callServerTool({
          name: toolName,
          arguments: args,
        })) as unknown as ToolResultPayload<R>;
        if (res.isError) {
          const errText =
            res.content?.find((c) => c.type === "text")?.text ??
            "Tool call failed.";
          setError(errText);
        }
        return res;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to call server tool.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const insets = hostContext?.safeAreaInsets ?? {
    top: 12,
    right: 12,
    bottom: 12,
    left: 12,
  };

  return {
    data,
    setData,
    error,
    setError,
    busy,
    callTool,
    insets,
    theme: hostContext?.theme,
  };
}
