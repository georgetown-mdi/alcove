import { createHash } from "node:crypto";
import { createServer } from "node:http";

/**
 * An OCI registry endpoint holding what it is sent in memory, enough for
 * `helm push` and `docker buildx imagetools create`: blob uploads, manifest
 * puts, and reads of both. It refuses a manifest put under a digest its bytes
 * do not have. Returns its port, the manifests it received by
 * `<repository>:<tag or digest>`, and a close function.
 */
export async function startRegistry() {
  const blobs = new Map();
  const manifests = new Map();
  let uploads = 0;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(request.url, "http://registry");
      const path = url.pathname;
      const digestParam = url.searchParams.get("digest");
      let match;
      if (path === "/v2/") return response.writeHead(200).end();
      if ((match = /^\/v2\/(.+)\/blobs\/(sha256:[0-9a-f]{64})$/.exec(path))) {
        const blob = blobs.get(match[2]);
        if (!blob) return response.writeHead(404).end();
        response.writeHead(200, { "Content-Length": blob.length });
        return response.end(request.method === "HEAD" ? undefined : blob);
      }
      if ((match = /^\/v2\/(.+)\/blobs\/uploads\/(\d*)$/.exec(path))) {
        if (digestParam) {
          blobs.set(digestParam, body);
          return response
            .writeHead(201, {
              Location: `/v2/${match[1]}/blobs/${digestParam}`,
            })
            .end();
        }
        return response
          .writeHead(202, {
            Location: `/v2/${match[1]}/blobs/uploads/${++uploads}`,
          })
          .end();
      }
      if ((match = /^\/v2\/(.+)\/manifests\/(.+)$/.exec(path))) {
        const reference = `${match[1]}:${match[2]}`;
        if (request.method === "PUT") {
          const digest = `sha256:${createHash("sha256").update(body).digest("hex")}`;
          if (match[2].startsWith("sha256:") && match[2] !== digest) {
            return response.writeHead(400).end();
          }
          const manifest = {
            digest,
            body,
            type: request.headers["content-type"],
          };
          manifests.set(reference, manifest);
          manifests.set(`${match[1]}:${digest}`, manifest);
          return response
            .writeHead(201, { "Docker-Content-Digest": digest })
            .end();
        }
        const manifest = manifests.get(reference);
        if (!manifest) return response.writeHead(404).end();
        response.writeHead(200, {
          "Content-Type": manifest.type,
          "Content-Length": manifest.body.length,
          "Docker-Content-Digest": manifest.digest,
        });
        return response.end(
          request.method === "HEAD" ? undefined : manifest.body,
        );
      }
      response.writeHead(404).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    manifests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
