import { after, afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRamlizer, LIVE_STATUS, type RamlizerConfig } from "../src/index";

const raml = (paths: string[], head = "#%RAML 1.0") =>
  `${head}\ntitle: Pets\nversion: v1\nmediaType: application/json\n` +
  paths
    .map(p => `${p}:\n  get:\n    responses:\n      200:\n        body:\n          properties:\n            id: integer\n      500:\n        body:\n          example: { "no": true }\n`)
    .join("");

const listen = (server: http.Server) =>
  new Promise<number>(resolve =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port))
  );

describe("pulling the live spec from the admin API", () => {
  let dir: string;
  let file: string;
  let source: string;
  let upstream: http.Server;
  let server: http.Server;
  let port: number;
  let live: { status: number; body: string };
  let hits: http.IncomingHttpHeaders[];
  let mock: ReturnType<typeof createRamlizer>;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ramlizer-live-"));
    file = path.join(dir, "pets.raml");
    fs.writeFileSync(file, raml(["/pets", "/owners"]));
    live = { status: 200, body: raml(["/pets", "/owners"]) };
    hits = [];
    upstream = http.createServer((req, res) => {
      hits.push(req.headers);
      res.statusCode = live.status;
      res.end(live.body);
    });
    source = `http://127.0.0.1:${await listen(upstream)}/pets.raml?token=abc`;
    process.env.LIVE_TEST_KEY = "from-env";
    fs.writeFileSync(
      path.join(dir, "ramlizer.config.json"),
      JSON.stringify({ headers: { "x-api-key": "${LIVE_TEST_KEY}" }, specs: { "pets.raml": { source } } })
    );
    mock = createRamlizer({ silent: true });
    mock.startServer({ ui: false });
    await mock.loadFolder(dir);
    server = await mock.listen(0);
    port = (server.address() as { port: number }).port;
  });

  afterEach(() => {
    server.close();
    upstream.close();
  });
  after(() => delete process.env.LIVE_TEST_KEY);

  const post = async (route: string, body: unknown = {}, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/ramlizer${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body)
    });
    return { status: response.status, json: (await response.json()) as any };
  };
  const listing = () => fs.readdirSync(dir).sort();

  test("offers a pull only for configured files, sending the configured headers", async () => {
    assert.strictEqual(mock.getState().specs[0].pullable, true);
    await post("/api/live");
    assert.strictEqual(hits[0]["x-api-key"], "from-env");

    const plain = createRamlizer({ silent: true });
    await plain.parseRAML(file);
    assert.strictEqual(plain.getState().specs[0].pullable, undefined);
    await assert.rejects(() => plain.pullLatest("pets.raml"), /needs a `source`/);
  });

  test("a check reports drift without writing, and ignores comments", async () => {
    live.body = raml(["/pets", "/owners"]) + "# a comment\n";
    assert.strictEqual((await post("/api/live")).json.results[0].status, LIVE_STATUS.current);

    live.body = raml(["/pets", "/vets"]);
    const before = fs.readFileSync(file, "utf8");
    const [result] = (await post("/api/live", { id: "pets.raml" })).json.results;
    assert.strictEqual(result.status, LIVE_STATUS.behind);
    assert.strictEqual(result.updated, false);
    assert.strictEqual(result.report.counts.breaking, 1);
    assert.strictEqual(fs.readFileSync(file, "utf8"), before);
    assert.deepStrictEqual(listing(), ["pets.raml", "ramlizer.config.json"]);
  });

  test("a pull writes the file, reloads, reports changes and keeps selections", async () => {
    mock.selectScenario({ method: "get", route: "/pets", code: "500" });
    live.body = raml(["/pets", "/vets"]);
    const { status, json } = await post("/api/pull", { id: "pets.raml" });
    assert.strictEqual(status, 200);
    const [result] = json.results;
    assert.strictEqual(result.status, LIVE_STATUS.current);
    assert.strictEqual(result.updated, true);
    assert.deepStrictEqual(result.report.removed, ["GET /owners"]);
    assert.deepStrictEqual(result.report.added, ["GET /vets"]);
    assert.strictEqual(fs.readFileSync(file, "utf8"), live.body);
    assert.strictEqual((await fetch(`http://127.0.0.1:${port}/vets`)).status, 200);
    assert.strictEqual((await fetch(`http://127.0.0.1:${port}/pets`)).status, 500);
  });

  test("accepts a live spec whose only problem is a stale example", async () => {
    live.body = raml(["/pets", "/owners"]).replaceAll('{ "no": true }', '{ "no": true }\n          type: string');
    const [result] = (await post("/api/pull")).json.results;
    assert.strictEqual(result.updated, true);
  });

  test("marks changed response fields as breaking", async () => {
    live.body = raml(["/pets", "/owners"]).replaceAll("id: integer", "id: string");
    const [result] = (await post("/api/live")).json.results;
    assert.deepStrictEqual(
      result.report.changes.map((c: any) => [c.severity, c.operation, c.message]),
      ["GET /pets", "GET /owners"].map(op => ["breaking", op, "200 response id changed type from integer to string"])
    );
  });

  test("a failed or unparseable download keeps the file and the mock", async () => {
    const before = fs.readFileSync(file, "utf8");
    const answers = [
      { status: 500, body: "" },
      { status: 200, body: "<html>sign in</html>" },
      { status: 200, body: "#%RAML 1.0\ntitle: x\n/a:\n  get: [\n" },
      { status: 200, body: "#%RAML 1.0\ntitle: x\n" },
      { status: 200, body: raml(["/pets"]) + "/b:\n  get:\n    responses:\n      200:\n        body:\n          example: !include nope.json\n" }
    ];
    for (const answer of answers) {
      live = answer;
      const [result] = (await post("/api/pull", { id: "pets.raml" })).json.results;
      assert.strictEqual(result.status, LIVE_STATUS.failed);
      assert.ok(result.error);
      assert.doesNotMatch(result.error, /abc/);
      assert.strictEqual(fs.readFileSync(file, "utf8"), before);
      assert.deepStrictEqual(listing(), ["pets.raml", "ramlizer.config.json"]);
      assert.strictEqual((await fetch(`http://127.0.0.1:${port}/owners`)).status, 200);
    }
  });

  test("refuses other origins, rebound hosts and cross-site form posts, without fetching", async () => {
    for (const route of ["/api/pull", "/api/live"]) {
      assert.strictEqual((await post(route, {}, { Origin: "https://evil.example" })).status, 403);
      assert.strictEqual((await post(route, {}, { "Content-Type": "text/plain" })).status, 415);
      // fetch will not send a custom Host header.
      const status = await new Promise<number>(resolve => {
        const request = http.request(
          { port, host: "127.0.0.1", method: "POST", path: `/ramlizer${route}`, headers: { Host: "evil.example" } },
          res => resolve(res.statusCode!)
        );
        request.end();
      });
      assert.strictEqual(status, 403);
    }
    assert.strictEqual(hits.length, 0);
    assert.strictEqual((await post("/api/live", {}, { Origin: "http://localhost:3000" })).status, 200);
  });

  test("never takes a URL from the request, and hides query values", async () => {
    await post("/api/pull", { id: "pets.raml", source: "http://127.0.0.1:1/x" });
    assert.strictEqual(hits.length, 1);
    assert.strictEqual((await post("/api/pull", { id: "http://127.0.0.1:1/x" })).status, 400);
    assert.strictEqual((await post("/api/pull", { id: 1 })).status, 400);
    assert.match(mock.getState().specs[0].live!, /pets\.raml\?token=\*\*\*/);
  });

  test("checks and pulls several files together, keeping each result separate", async () => {
    const specs: RamlizerConfig["specs"] = {};
    for (const name of ["one", "two"]) {
      fs.writeFileSync(path.join(dir, `${name}.raml`), raml([`/${name}`]));
      specs[path.join(dir, `${name}.raml`)] = { source };
    }
    specs[file] = { source: "http://127.0.0.1:1/gone.raml" };
    const many = createRamlizer({ silent: true, config: { specs } });
    await many.loadFolder(dir);
    live.body = raml(["/shared"]);

    const checks = await many.checkLive();
    assert.deepStrictEqual(
      checks.map(r => [r.id, r.status]),
      [["one.raml", LIVE_STATUS.behind], ["pets.raml", LIVE_STATUS.failed], ["two.raml", LIVE_STATUS.behind]]
    );
    const { results, state } = await many.pullLatest();
    assert.deepStrictEqual(results.map(r => r.updated), [true, false, true]);
    assert.ok(state.operations.some(o => o.route === "/shared"));
  });
});

describe("published files", () => {
  test("no source or declaration maps are built", () => {
    const dist = path.join(__dirname, "..", "dist");
    const maps = (fs.readdirSync(dist, { recursive: true }) as string[]).filter(f => f.endsWith(".map"));
    assert.deepStrictEqual(maps, []);
  });
});
