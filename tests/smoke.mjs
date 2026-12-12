import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const secret = process.env.MCP_PATH_SECRET;
assert.match(typeof secret, /string/);
const html = await readFile("examples/a2-grammar.html", "utf8");
const client = new Client({ name: "local-smoke", version: "1" });
try {
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL("http://127.0.0.1:8798/" + secret + "/mcp"),
    ),
  );
  const ping = await client.callTool({ name: "ping", arguments: {} });
  assert.ok(ping.structuredContent?.ok);
  const result = await client.callTool({
    name: "publish_html",
    arguments: { html, title: "Local test", level: "A2" },
  });
  const url = result.structuredContent?.url;
  assert.match(url, /^http:\/\/127\.0\.0\.1:8787\/[a-f0-9]{32}$/);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.ok((await page.text()) === html);
  console.log("Local publication verified");
} catch {
  console.error(
    "Local smoke test failed. Check both Workers, local secret and shared storage.",
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
