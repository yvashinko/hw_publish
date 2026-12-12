export function authorized(path: string, secret?: string) {
  return (
    !!secret && /^[a-f0-9]{64}$/.test(secret) && path === "/" + secret + "/mcp"
  );
}
