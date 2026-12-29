import { after, before, describe, test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import path from "node:path";
import { createRamlizer } from "../src/index";

const EVIL = "https://evil.example";

async function start(allowOrigins?: string[]) {
  const ramlizer = createRamlizer({ silent: true, allowOrigins });
  ramlizer.startServer();
  await ramlizer.loadFolder(path.join(__dirname, "..", "example_raml"));
  const server = await ramlizer.listen(0);
  return { ramlizer, server, port: (server.address() as { port: number }).port };
}

/** fetch will not send a custom Host or Sec-Fetch header. */
const call = (port: number, method: string, route: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = http.request({ port, host: "127.0.0.1", method, path: route, headers }, res => {
      let body = "";
      res.on("data", chunk => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    request.on("error", reject);
    request.end();
  });

const ADMIN_ROUTES = [
  ["POST", "/ramlizer"],
  ["GET", "/ramlizer"],
  ["GET", "/ramlizer/"],
  ["GET", "/ramlizer/app.js"],
  ["GET", "/ramlizer/api/state"],
  ["GET", "/ramlizer/api/log"],
  ["GET", "/RAMLIZER/API/STATE/"],
  ["HEAD", "/ramlizer/api/state"],
  ["POST", "/ramlizer/api/select"],
  ["POST", "/ramlizer/api/reset"],
  ["POST", "/ramlizer/api/spec"],
  ["POST", "/ramlizer/api/reload"],
  ["POST", "/ramlizer/api/live"],
  ["POST", "/ramlizer/api/pull"]
];

describe("who may use the admin interface and API", () => {
  let app: Awaited<ReturnType<typeof start>>;
  before(async () => (app = await start()));
  after(() => app.server.close());

  test("refuses foreign origins, rebound hosts and cross-site requests on every admin route", async () => {
    const hostile: Array<Record<string, string>> = [
      { Origin: EVIL },
      { Origin: "null" },
      { Host: "evil.example" },
      { "Sec-Fetch-Site": "cross-site" }
    ];
    for (const [method, route] of ADMIN_ROUTES) {
      for (const headers of hostile) {
        const { status } = await call(app.port, method, route, headers);
        assert.strictEqual(status, 403, `${method} ${route} ${JSON.stringify(headers)}`);
      }
    }
  });

  test("allows non-browsers, localhost apps, the page itself and links to it", async () => {
    const friendly: Array<Record<string, string>> = [
      {},
      { Origin: "http://localhost:3000" },
      { Origin: `http://127.0.0.1:${app.port}` },
      { Host: "192.168.1.20:8080", Origin: "http://192.168.1.20:8080" }
    ];
    for (const headers of friendly) {
      assert.strictEqual((await call(app.port, "GET", "/ramlizer/api/state", headers)).status, 200);
    }
    const link = { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
    assert.strictEqual((await call(app.port, "GET", "/ramlizer/", link)).status, 200);
  });

  test("leaves mock routes open to every origin", async () => {
    for (const headers of [{ Origin: EVIL }, { Host: "evil.example" }, { "Sec-Fetch-Site": "cross-site" }]) {
      assert.strictEqual((await call(app.port, "GET", "/admins", headers as Record<string, string>)).status, 200);
    }
  });

  test("honours --allow-origin entries", async () => {
    const listed = await start(["https://app.example.test", "devbox"]);
    const status = async (headers: Record<string, string>) =>
      (await call(listed.port, "GET", "/ramlizer/api/state", headers)).status;
    try {
      assert.strictEqual(await status({ Origin: "https://app.example.test" }), 200);
      assert.strictEqual(await status({ Origin: "http://app.example.test" }), 403);
      assert.strictEqual(await status({ Host: "devbox:8080", Origin: "http://devbox:3000" }), 200);
      assert.strictEqual(await status({ Origin: EVIL }), 403);
    } finally {
      listed.server.close();
    }

    const open = await start(["*"]);
    try {
      assert.strictEqual((await call(open.port, "GET", "/ramlizer/api/state", { Origin: EVIL })).status, 200);
    } finally {
      open.server.close();
    }
  });

  test("rejects an entry that could never match", () => {
    for (const entry of ["devbox:3000", "*.example.test"]) {
      const ramlizer = createRamlizer({ silent: true, allowOrigins: [entry] });
      assert.throws(() => ramlizer.startServer(), /Invalid allowed origin/);
    }
  });
});
