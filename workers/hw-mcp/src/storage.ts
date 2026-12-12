export async function publish(
  bucket: R2Bucket,
  html: string,
  title: string,
  level?: string,
) {
  const now = new Date().toISOString();
  const metadata = {
    title,
    ...(level === undefined ? {} : { level }),
    createdAt: now,
    updatedAt: now,
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const result = await bucket.put("pages/" + id + ".html", html, {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      httpMetadata: { contentType: "text/html; charset=utf-8" },
      customMetadata: metadata,
    });
    // Only a failed precondition is safe to retry.
    if (result) return { id, ...metadata };
  }
  throw new Error("No available key");
}
