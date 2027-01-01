// A relay for sites that don't let other apps read their files. Runs on Cloudflare Workers.
// It needs two settings: KEY, a long random text, and APP, the address of the app without a path.
const PRIVATE = /^(localhost|.*\.(local|internal|localhost)|[\d.]+|\[.*\]|[^.]+)$/i;
const MAX_SIZE = 200 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const headers = {
      "access-control-allow-origin": env.APP ?? "",
      "access-control-allow-methods": "GET, HEAD",
      vary: "origin",
    };
    const refuse = (status, text) => new Response(text, { status, headers });
    if (request.method === "OPTIONS") return new Response(null, { headers });
    if (!["GET", "HEAD"].includes(request.method)) return refuse(405, "Only reading is allowed");

    const { searchParams } = new URL(request.url);
    if (!env.KEY || !env.APP) return refuse(500, "KEY and APP aren't set");
    if (searchParams.get("key") !== env.KEY) return refuse(403, "Wrong key");

    let url;
    try {
      url = new URL(searchParams.get("url"));
    } catch {
      return refuse(400, "No address");
    }
    if (!["http:", "https:"].includes(url.protocol) || PRIVATE.test(url.hostname)) return refuse(400, "Address not allowed");

    const response = await fetch(url, { method: request.method, headers: { accept: "*/*" }, redirect: "follow" });
    const size = Number(response.headers.get("content-length"));
    if (size > MAX_SIZE) return refuse(413, "Too big");
    for (const name of ["content-type", "content-length", "retry-after"]) {
      const value = response.headers.get(name);
      if (value) headers[name] = value;
    }
    // Shown as plain data, never as a page of the relay
    headers["content-security-policy"] = "sandbox";
    headers["x-content-type-options"] = "nosniff";
    return new Response(response.body, { status: response.status, headers });
  },
};
