import { registerImageProbe } from "./image-probe";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publish } from "./storage";

export interface Env {
  HOMEWORK_PAGES: R2Bucket;
  PUBLIC_BASE_URL: string;
  MCP_PATH_SECRET?: string;
  PUBLISH_LIMIT: RateLimit;
}

function success(data: Record<string, unknown>) {
  return {
    structuredContent: data,
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}
function failure(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

export function createServer(env: Env) {
  const info = { name: "homework-mcp", version: "0.1.0" };
  const server = new McpServer(info);
  registerImageProbe(server);
  server.registerTool(
    "ping",
    {
      description: "Check homework service availability without writing data.",
      inputSchema: z.strictObject({}),
      outputSchema: {
        ok: z.boolean(),
        service: z.string(),
        version: z.string(),
      },
      annotations: { readOnlyHint: true },
    },
    async () =>
      success({ ok: true, service: info.name, version: info.version }),
  );

  const title = z.string().trim().min(1).max(200);
  const level = z.string().max(40).optional();
  const html = z
    .string()
    .refine(
      (value) => new TextEncoder().encode(value).length <= 512 * 1024,
      "HTML exceeds 512 KiB",
    )
    .refine((value) => {
      // Structural guard only. Published documents must come from a trusted teacher.
      const doc = value.trim();
      if (!/^<!doctype\s+html\s*>\s*<html(?:\s[^>]*)?>/i.test(doc))
        return false;
      const body = /<body(?:\s[^>]*)?>/i.exec(doc);
      if (!body) return false;
      const end = doc.search(/<\/body>\s*<\/html>$/i);
      return (
        end > body.index &&
        doc.slice(body.index + body[0].length, end).trim().length > 0
      );
    }, "Supply a complete HTML document");
  server.registerTool(
    "publish_html",
    {
      description:
        "Publish a new self-contained interactive English homework HTML page and return its public URL. Call only when the teacher explicitly requests publication. Do not invent URLs.",
      inputSchema: z.strictObject({ title, level, html }),
      outputSchema: {
        success: z.boolean(),
        id: z.string(),
        url: z.string(),
        title,
        level,
        createdAt: z.string(),
        updatedAt: z.string(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ title, level, html }) => {
      try {
        if (!(await env.PUBLISH_LIMIT.limit({ key: "teacher" })).success)
          return failure("Publication limit reached. Wait one minute.");
        const page = await publish(env.HOMEWORK_PAGES, html, title, level);
        return success({
          success: true,
          ...page,
          url: env.PUBLIC_BASE_URL + "/" + page.id,
        });
      } catch {
        return failure(
          "Publication could not be confirmed. Check storage before retrying.",
        );
      }
    },
  );
  return server;
}
