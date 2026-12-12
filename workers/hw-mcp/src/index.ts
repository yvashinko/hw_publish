import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authorized } from "./auth";
import { createServer, type Env } from "./tools";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!authorized(url.pathname, env.MCP_PATH_SECRET))
      return new Response(null, { status: 404 });
    const origin = request.headers.get("Origin");
    if (
      origin !== null &&
      origin !== url.origin &&
      origin !== "https://chatgpt.com"
    )
      return new Response(null, { status: 403 });
    if (request.method !== "POST")
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    try {
      const server = createServer(env);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize: 4 * 1024 * 1024,
      });
      await server.connect(transport);
      return await transport.handleRequest(request);
    } catch {
      return new Response(null, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
