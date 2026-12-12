const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'; worker-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cache-Control": "no-store",
};

export default {
  async fetch(request, { HOMEWORK_PAGES: bucket }) {
    const path = new URL(request.url).pathname;
    if (!/^\/[a-f0-9]{32}$/.test(path))
      return new Response(null, { status: 404 });
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET")
      return new Response(null, {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    const key = "pages" + path + ".html";
    try {
      const object = head ? await bucket.head(key) : await bucket.get(key);
      if (!object) return new Response(null, { status: 404 });
      return new Response(
        "body" in object ? (object as R2ObjectBody).body : null,
        { headers },
      );
    } catch {
      return new Response(null, { status: 503 });
    }
  },
} satisfies ExportedHandler<{ HOMEWORK_PAGES: R2Bucket }>;
