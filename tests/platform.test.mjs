import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chromium, firefox } from "playwright";
import pagesWorker from "../dist/pages/index.js";
import mcpWorker from "../dist/mcp/index.js";
import { publish } from "../workers/hw-mcp/src/storage.ts";

const html = await readFile("examples/a2-grammar.html", "utf8");
const args = { title: "Grammar", level: "A2", html };
const secret = randomBytes(32).toString("hex");

test("fail closed, storage failure and collision handling", async () => {
  const path = "https://example.org/" + secret + "/mcp";
  assert.equal((await mcpWorker.fetch(new Request(path), {})).status, 404);
  const url = "https://example.org/" + "a".repeat(32);
  assert.equal(
    (
      await pagesWorker.fetch(new Request(url), {
        HOMEWORK_PAGES: {
          get() {
            throw Error();
          },
        },
      })
    ).status,
    503,
  );
  let calls = 0;
  const bucket = {
    put(key, data, options) {
      assert.equal(options.onlyIf.get("If-None-Match"), "*");
      if (++calls === 1) return null;
      throw Error("offline");
    },
  };
  await assert.rejects(publish(bucket, html, "Test"), /offline/);
  assert.equal(calls, 2);
  const response = await mcpWorker.fetch(
    new Request(path, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "publish_html", arguments: args },
      }),
    }),
    {
      HOMEWORK_PAGES: bucket,
      MCP_PATH_SECRET: secret,
      PUBLISH_LIMIT: { limit: async () => ({ success: true }) },
    },
  );
  const { result } = await response.json();
  assert.equal(calls, 3);
  assert.equal(result.isError, true);
  assert.doesNotMatch(JSON.stringify(result), /offline|https:/);
});

test("Streamable HTTP → R2 → student page", async (t) => {
  const dir = await mkdtemp(tmpdir() + "/homework-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const common = {
    modules: true,
    compatibilityDate: "2026-12-01",
    r2Buckets: { HOMEWORK_PAGES: "hw-english" },
    resourcePersistencePath: dir,
    logRequests: false,
    cf: false,
    host: "127.0.0.1",
  };
  const pages = new Miniflare(
    convertV4MiniflareOptions({ ...common, scriptPath: "dist/pages/index.js" }),
  );
  t.after(() => pages.dispose());
  const base = (await pages.ready).origin;
  const outbound = [];
  const fixture = process.env.PROBE_FIXTURE
    ? await readFile(process.env.PROBE_FIXTURE)
    : Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        "base64",
      );
  const server = new Miniflare(
    convertV4MiniflareOptions({
      ...common,
      scriptPath: "dist/mcp/index.js",
      outboundService: async (req) => {
        const path = new URL(req.url).pathname;
        outbound.push(path);
        if (path === "/redirect")
          return Response.redirect("https://other.blob.core.windows.net/ok");
        return new Response(
          path === "/ok"
            ? fixture
            : path === "/large"
              ? new Uint8Array(8388609)
              : "not an image",
        );
      },
      bindings: { PUBLIC_BASE_URL: base, MCP_PATH_SECRET: secret },
      ratelimits: {
        PUBLISH_LIMIT: {
          namespace_id: "63218",
          simple: { limit: 10, period: 60 },
        },
      },
    }),
  );
  t.after(() => server.dispose());
  const endpoint = new URL("/" + secret + "/mcp", await server.ready);
  assert.equal((await fetch(new URL("/bad/mcp", endpoint))).status, 404);
  assert.equal((await fetch(endpoint)).status, 405);
  assert.equal(
    (await fetch(endpoint, { headers: { origin: "https://invalid.example" } }))
      .status,
    403,
  );
  const large = await fetch(endpoint, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: new Blob([" ".repeat(4194305)]).stream(),
    duplex: "half",
  });
  assert.equal(large.status, 413);
  const client = new Client({ name: "test", version: "1" });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(endpoint));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), [
    "ping",
    "publish_html",
    "test_image_upload",
  ]);
  assert.equal(
    tools.find((x) => x.name === "publish_html").annotations.readOnlyHint,
    false,
  );
  const call = (input) =>
    client.callTool({ name: "publish_html", arguments: input });
  assert.deepEqual(
    (await client.callTool({ name: "ping", arguments: {} })).structuredContent,
    { ok: true, service: "homework-mcp", version: "0.1.0" },
  );
  const bucket = await server.getR2Bucket("HOMEWORK_PAGES");
  const probe = tools.find((t) => t.name === "test_image_upload");
  assert.deepEqual(probe._meta["openai/fileParams"], ["image"]);
  const upload = (download_url) =>
    client.callTool({
      name: probe.name,
      arguments: { image: { file_id: "file-test", download_url } },
    });
  for (const [url, reason] of [
    [
      "https://oaiusercontent.com.invalid/private?sig=private#private",
      "UNSUPPORTED_HOST oaiusercontent.com.invalid",
    ],
    ["https://private:private@oaiusercontent.com/?private", "URL_CREDENTIALS"],
    ["http://oaiusercontent.com/?private", "HTTPS_REQUIRED"],
    ["https://oaiusercontent.com:444/private", "NONSTANDARD_PORT"],
    ["private", "INVALID_DOWNLOAD_URL"],
    ["https://[::1]/private", "UNSUPPORTED_HOST redacted"],
  ]) {
    const failure = await upload(url);
    assert.equal(failure.isError, true);
    assert.equal(failure.content[0].text, reason);
    assert.doesNotMatch(JSON.stringify(failure), /private|file-test/);
  }
  for (const url of [
    "https://files.oaiusercontent.com/bad?private",
    "https://files.oaiusercontent.com/large?private",
  ]) {
    const failure = await upload(url);
    assert.equal(failure.isError, true);
    assert.doesNotMatch(JSON.stringify(failure), /private/);
  }
  const azure = "oaisdmntprdenmarkeast.blob.core.windows.net";
  for (const host of [
    "other.blob.core.windows.net",
    "sub." + azure,
    azure + ".invalid",
  ]) {
    const rejected = await upload("https://" + host + "/ok?sig=private");
    assert.equal(rejected.content[0].text, "UNSUPPORTED_HOST " + host);
  }
  assert.equal(
    (await upload("https://" + azure + "/redirect?sig=private")).isError,
    true,
  );
  const azureResult = await upload("https://" + azure + "/ok?sig=private");
  assert.doesNotMatch(JSON.stringify(azureResult), /private/);
  const resultProbe = await upload("https://files.oaiusercontent.com/ok");
  assert.deepEqual(resultProbe.structuredContent, {
    success: true,
    mimeType: process.env.PROBE_FIXTURE ? "image/webp" : "image/png",
    bytes: fixture.length,
    sha256: createHash("sha256").update(fixture).digest("hex"),
  });
  assert.deepEqual(
    azureResult.structuredContent,
    resultProbe.structuredContent,
  );
  assert.deepEqual(outbound, ["/bad", "/large", "/redirect", "/ok", "/ok"]);
  for (const invalid of [
    { html: "<p>bad</p>" },
    { title: " " },
    { level: "x".repeat(41) },
    { id: "fake" },
    { html: html.replace("</body>", "я".repeat(262144) + "</body>") },
  ]) {
    assert.equal((await call({ ...args, ...invalid })).isError, true);
  }
  assert.equal((await bucket.list()).objects.length, 0);
  const first = await call(args);
  const page = first.structuredContent;
  assert.deepEqual(JSON.parse(first.content[0].text), page);
  assert.match(page.id, /^[a-f0-9]{32}$/);
  assert.equal(page.url, base + "/" + page.id);
  assert.notEqual(
    (await call({ title: "Second", html })).structuredContent.id,
    page.id,
  );
  const object = await bucket.get("pages/" + page.id + ".html");
  assert.equal(await object.text(), html);
  assert.equal(object.customMetadata.createdAt, page.createdAt);
  assert.equal(object.httpMetadata.contentType, "text/html; charset=utf-8");
  const response = await fetch(page.url);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), html);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(
    response.headers.get("content-security-policy"),
    /connect-src 'none'/,
  );
  const head = await fetch(page.url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const post = await fetch(page.url, { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  for (const path of [
    "/",
    "/" + page.id + "/",
    "/" + page.id.toUpperCase(),
    "/" + "0".repeat(32),
  ])
    assert.equal((await fetch(base + path)).status, 404);
  if (process.env.BROWSER) {
    const engine = process.env.BROWSER === "firefox" ? firefox : chromium;
    const browser = await engine.launch({
      executablePath: process.env.BROWSER_PATH,
    });
    try {
      for (const width of [360, 1280]) {
        const tab = await browser.newPage({ viewport: { width, height: 800 } });
        const requests = [];
        tab.on("request", (req) => requests.push(req.url()));
        await tab.goto(page.url);
        assert.ok(
          await tab.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await tab.keyboard.press("Tab");
        assert.equal(
          await tab.evaluate(() => document.activeElement.tagName),
          "SELECT",
        );
        await tab.click("#check");
        const score = () => tab.textContent("#total");
        assert.match(await score(), /Unanswered: 4/);
        await tab.locator("select").first().selectOption("walks");
        await tab.locator("select").last().selectOption("swims");
        await tab.locator("input").first().fill("  DON’T   play ");
        await tab.locator("input").last().fill("are running");
        await tab.click("#check");
        assert.match(await score(), /3 \/ 4/);
        await tab.locator("select").last().selectOption("is swimming");
        await tab.click("#check");
        assert.match(await score(), /4 \/ 4/);
        await tab.click("#reset");
        assert.equal(await score(), "");
        assert.deepEqual(requests, [page.url]);
        await tab.close();
      }
    } finally {
      await browser.close();
    }
  }
});
