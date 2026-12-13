import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const limit = 8 * 1024 * 1024;

export async function downloadImage(
  url: URL,
  signal = AbortSignal.timeout(10000),
) {
  const response = await fetch(url.href, {
    redirect: "manual",
    signal,
    cache: "no-store",
  });
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (
      response.status !== 200 ||
      Number(response.headers.get("content-length")) > limit
    )
      throw Error();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error();
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  // Transport diagnostic only. This is not a full image decoder.
  const signature = String.fromCharCode(...bytes.subarray(0, 16));
  const mimeType =
    signature.startsWith("\x89PNG\r\n\x1a\n") &&
    signature.endsWith("IHDR") &&
    size >= 45
      ? "image/png"
      : signature.startsWith("\xff\xd8\xff") &&
          bytes.at(-2) === 255 &&
          bytes.at(-1) === 217
        ? "image/jpeg"
        : signature.startsWith("RIFF") &&
            signature.slice(8, 15) === "WEBPVP8" &&
            size >= 20 &&
            new DataView(bytes.buffer).getUint32(4, true) === size - 8
          ? "image/webp"
          : null;
  if (!mimeType) throw Error();
  return { bytes, mimeType };
}
async function inspect(url: URL) {
  const { bytes, mimeType } = await downloadImage(url);
  const size = bytes.length;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return {
    success: true,
    mimeType,
    bytes: size,
    sha256: Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join(""),
  };
}

export function registerImageProbe(server: McpServer) {
  server.registerTool(
    "test_image_upload",
    {
      description:
        "Only on explicit request, test transfer of one generated or attached non-sensitive PNG, JPEG or WebP (up to 8 MiB). Use the actual ChatGPT file reference. Never invent a URL or ID. Checks signature and byte count without publishing or storing the file.",
      inputSchema: z.strictObject({
        image: z.object({
          file_id: z.string().min(1).max(256),
          download_url: z.string().min(1).max(8192),
        }),
      }),
      _meta: { "openai/fileParams": ["image"] },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ image }) => {
      const fail = (text: string) => ({
        isError: true,
        content: [{ type: "text" as const, text }],
      });
      const url = checkSource(image.download_url);
      if (typeof url === "string") return fail(url);
      try {
        const data = await inspect(url);
        return {
          structuredContent: data,
          content: [{ type: "text" as const, text: JSON.stringify(data) }],
        };
      } catch {
        return fail(
          "File reference received, but download or image signature check failed.",
        );
      }
    },
  );
}
export function checkSource(raw: string) {
  const url = URL.parse(raw);
  if (!url) return "INVALID_DOWNLOAD_URL";
  if (url.protocol !== "https:") return "HTTPS_REQUIRED";
  if (url.port) return "NONSTANDARD_PORT";
  if (url.username || url.password) return "URL_CREDENTIALS";
  if (
    url.hostname !== "oaisdmntprdenmarkeast.blob.core.windows.net" &&
    !/^(?:[a-z0-9-]+\.)*oaiusercontent\.com$/.test(url.hostname)
  ) {
    // Only report a bounded DNS name. Never echo the signed request.
    const host =
      /^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(url.hostname) &&
      url.hostname.length <= 253
        ? url.hostname
        : "redacted";
    return "UNSUPPORTED_HOST " + host;
  }
  return url;
}
