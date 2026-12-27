import { test, describe, before, after } from "node:test";
import assert from "node:assert";
import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import cp from "node:child_process";
import {
  createRamlizer,
  ramlResourcesToEndpoints,
  normalizeExampleValue,
  extractTypesMap,
  cleanTypeName,
  resolveTypeDefinition,
  extractExamples,
  generateMockResponse,
  type RamlizerInstance
} from "../src/index";

interface HttpResponse {
  status: number | undefined;
  data: any;
  raw: string;
}

function request(
  options: http.RequestOptions,
  body?: any
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : "";
    const req = http.request(
      {
        ...options,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
          ...(options.headers || {})
        }
      },
      res => {
        let resData = "";
        res.on("data", chunk => (resData += chunk));
        res.on("end", () => {
          let parsed: any;
          try {
            parsed = JSON.parse(resData);
          } catch {
            parsed = resData;
          }
          resolve({ status: res.statusCode, data: parsed, raw: resData });
        });
      }
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

describe("ramlResourcesToEndpoints", () => {
  test("adapts flat RAML resources into webapi-parser endpoint format", () => {
    const mockResources = [
      {
        relativeUri: "/users",
        methods: [
          {
            method: "POST",
            responses: { 200: {} }
          }
        ]
      }
    ];

    const endpoints = ramlResourcesToEndpoints(mockResources);
    assert.strictEqual(endpoints.length, 1);
    assert.strictEqual(endpoints[0].path.value(), "/users");
    assert.strictEqual(endpoints[0].operations.length, 1);

    const op = endpoints[0].operations[0];
    assert.strictEqual(op.method.value(), "post");
    assert.strictEqual(typeof op.withMethod, "function");

    op.withMethod("get");
    assert.strictEqual(op.method.value(), "get");
  });

  test("recursively adapts nested RAML resources with concatenated paths", () => {
    const mockResources = [
      {
        relativeUri: "/api",
        methods: [],
        resources: [
          {
            relativeUri: "/v1",
            methods: [
              {
                method: "GET",
                responses: { 200: {} }
              }
            ],
            resources: [
              {
                relativeUri: "/items",
                methods: [
                  {
                    method: "DELETE",
                    responses: { 204: {} }
                  }
                ]
              }
            ]
          }
        ]
      }
    ];

    const endpoints = ramlResourcesToEndpoints(mockResources);
    assert.strictEqual(endpoints.length, 2);
    assert.strictEqual(endpoints[0].path.value(), "/api/v1");
    assert.strictEqual(endpoints[0].operations[0].method.value(), "get");
    assert.strictEqual(endpoints[1].path.value(), "/api/v1/items");
    assert.strictEqual(endpoints[1].operations[0].method.value(), "delete");
  });

  test("handles empty or missing resource lists gracefully", () => {
    assert.deepStrictEqual(ramlResourcesToEndpoints([]), []);
    assert.deepStrictEqual(ramlResourcesToEndpoints(null), []);
    assert.deepStrictEqual(ramlResourcesToEndpoints(undefined), []);
  });
});

describe("RAML specification helpers", () => {
  test("normalizeExampleValue unpacks structuredValue, wrapped value, and parses JSON strings", () => {
    assert.strictEqual(normalizeExampleValue(null), null);
    assert.strictEqual(normalizeExampleValue(undefined), undefined);
    assert.strictEqual(normalizeExampleValue(123), 123);
    assert.strictEqual(normalizeExampleValue("plain text"), "plain text");

    // structuredValue wrapper
    assert.deepStrictEqual(
      normalizeExampleValue({ structuredValue: { foo: "bar" } }),
      { foo: "bar" }
    );

    // explicit value wrapper
    assert.deepStrictEqual(
      normalizeExampleValue({ strict: true, value: { id: 1 } }),
      { id: 1 }
    );

    // JSON encoded string
    assert.deepStrictEqual(
      normalizeExampleValue('{"key": "value", "count": 5}'),
      { key: "value", count: 5 }
    );
    assert.deepStrictEqual(
      normalizeExampleValue('[1, 2, 3]'),
      [1, 2, 3]
    );
  });

  test("cleanTypeName extracts clean type name, identifies array types, and handles unions", () => {
    assert.deepStrictEqual(cleanTypeName("User"), { typeName: "User", isArray: false });
    assert.deepStrictEqual(cleanTypeName(["User"]), { typeName: "User", isArray: false });
    assert.deepStrictEqual(cleanTypeName("User[]"), { typeName: "User", isArray: true });
    assert.deepStrictEqual(cleanTypeName(["User[]"]), { typeName: "User", isArray: true });
    assert.deepStrictEqual(cleanTypeName("Cat | Dog"), { typeName: "Cat", isArray: false });
    assert.deepStrictEqual(cleanTypeName(null), { typeName: "", isArray: false });
  });

  test("extractTypesMap and resolveTypeDefinition resolve inheritance across types", () => {
    const rawJson = {
      types: [
        {
          Base: {
            name: "Base",
            properties: { id: { name: "id", type: ["integer"] } }
          }
        },
        {
          Child: {
            name: "Child",
            type: ["Base"],
            properties: { name: { name: "name", type: ["string"] } },
            example: { id: 1, name: "Alice" }
          }
        }
      ]
    };

    const typesMap = extractTypesMap(rawJson);
    assert.ok(typesMap.Base);
    assert.ok(typesMap.Child);

    const resolved = resolveTypeDefinition("Child", typesMap);
    assert.ok(resolved);
    assert.strictEqual(resolved.name, "Child");
    assert.ok(resolved.properties?.id);
    assert.ok(resolved.properties?.name);
    assert.deepStrictEqual(resolved.example, { id: 1, name: "Alice" });
  });

  test("extractExamples resolves examples from body and referenced types", () => {
    const typesMap = {
      User: {
        name: "User",
        examples: [
          { name: "first", structuredValue: { id: 1 } },
          { name: "second", structuredValue: { id: 2 } }
        ]
      }
    };

    // Resolves from referenced type
    const fromType = extractExamples({ type: ["User"] }, typesMap);
    assert.strictEqual(fromType.length, 2);
    assert.strictEqual(fromType[0].name, "first");
    assert.deepStrictEqual(fromType[0].value, { id: 1 });
    assert.strictEqual(fromType[1].name, "second");
    assert.deepStrictEqual(fromType[1].value, { id: 2 });

    // Resolves array of referenced type
    const fromArrayType = extractExamples({ type: ["User[]"] }, typesMap);
    assert.strictEqual(fromArrayType.length, 2);
    assert.deepStrictEqual(fromArrayType[0].value, [{ id: 1 }]);

    // Direct body.examples takes precedence
    const override = extractExamples(
      {
        type: ["User"],
        examples: {
          custom: { id: 99 }
        }
      },
      typesMap
    );
    assert.strictEqual(override.length, 1);
    assert.strictEqual(override[0].name, "custom");
    assert.deepStrictEqual(override[0].value, { id: 99 });
  });

  test("generateMockResponse synthesizes mock values for properties and types", () => {
    const typesMap = {
      Address: {
        name: "Address",
        properties: {
          city: { name: "city", type: ["string"] },
          zip: { name: "zip", type: ["integer"] }
        }
      }
    };

    const mock = generateMockResponse(
      {
        properties: {
          name: { name: "name", type: ["string"] },
          age: { name: "age", type: ["integer"] },
          active: { name: "active", type: ["boolean"] },
          status: { name: "status", type: ["string"], enum: ["online", "offline"] },
          addr: { name: "addr", type: ["Address"] }
        }
      },
      typesMap
    );

    assert.strictEqual(mock.name, "name");
    assert.strictEqual(mock.age, 0);
    assert.strictEqual(mock.active, true);
    assert.ok(["online", "offline"].includes(mock.status));
    assert.deepStrictEqual(mock.addr, { city: "city", zip: 0 });
  });
});

describe("ramlizer server integration", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  const testPort = 8765;
  const exampleFolder = path.resolve(__dirname, "../example_raml");

  before(async () => {
    ramlizer = createRamlizer({ silent: true });
    ramlizer.startServer({ port: testPort, endpoint: "ramlizer" });
    await ramlizer.loadFolder(exampleFolder);
    server = await ramlizer.listen(testPort);
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    }
  });

  test("GET /unknown returns 404", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/non-existent",
      method: "GET"
    });
    assert.strictEqual(res.status, 404);
  });

  test("POST /login returns default 200 response with success", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/login",
      method: "POST"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, { response: "success" });
  });

  test("POST /logout returns default 200 response", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/logout",
      method: "POST"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, { response: "default" });
  });

  test("POST /ramlizer reconfigures /login scenario to 400 badPassword", async () => {
    const configRes = await request(
      {
        hostname: "localhost",
        port: testPort,
        path: "/ramlizer",
        method: "POST"
      },
      {
        route: "/login",
        method: "post",
        nextResponseCode: "400",
        nextExampleName: "badPassword"
      }
    );

    assert.strictEqual(configRes.status, 200);
    assert.deepStrictEqual(configRes.data, {
      route: "/login",
      nextResponseCode: "400",
      oldResponseCode: "200",
      nextExampleName: "badPassword",
      oldExampleName: "none"
    });

    const loginRes = await request({
      hostname: "localhost",
      port: testPort,
      path: "/login",
      method: "POST"
    });

    assert.strictEqual(loginRes.status, 400);
    assert.deepStrictEqual(loginRes.data, {
      errorList: [{ fieldName: "password" }]
    });
  });

  test("POST /ramlizer reconfigures /logout scenario to 400 badPassword", async () => {
    const configRes = await request(
      {
        hostname: "localhost",
        port: testPort,
        path: "/ramlizer",
        method: "POST"
      },
      {
        route: "/logout",
        method: "post",
        nextResponseCode: "400",
        nextExampleName: "badPassword"
      }
    );

    assert.strictEqual(configRes.status, 200);

    const logoutRes = await request({
      hostname: "localhost",
      port: testPort,
      path: "/logout",
      method: "POST"
    });

    assert.strictEqual(logoutRes.status, 400);
    assert.deepStrictEqual(logoutRes.data, {
      errorList: [{ failureType: "badPassword" }]
    });
  });

  test("GET /admins from example_raml returns typed AdminUser", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/admins",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, {
      id: 1,
      email: "admin@example.com",
      role: "superadmin",
      active: true
    });
  });

  test("GET /customers from example_raml returns goldMember and reconfigures to silverMember", async () => {
    const defaultRes = await request({
      hostname: "localhost",
      port: testPort,
      path: "/customers",
      method: "GET"
    });
    assert.strictEqual(defaultRes.status, 200);
    assert.deepStrictEqual(defaultRes.data, {
      id: 101,
      email: "gold@example.com",
      tier: "gold"
    });

    const configRes = await request(
      {
        hostname: "localhost",
        port: testPort,
        path: "/ramlizer",
        method: "POST"
      },
      {
        route: "/customers",
        method: "get",
        nextExampleName: "silverMember"
      }
    );
    assert.strictEqual(configRes.status, 200);

    const silverRes = await request({
      hostname: "localhost",
      port: testPort,
      path: "/customers",
      method: "GET"
    });
    assert.strictEqual(silverRes.status, 200);
    assert.deepStrictEqual(silverRes.data, {
      id: 102,
      email: "silver@example.com",
      tier: "silver"
    });
  });

  test("GET /products/catalog from example_raml returns array of typed mock products", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/products/catalog",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data));
    assert.strictEqual(res.data[0].sku, "sku");
    assert.strictEqual(res.data[0].stock, 0);
    assert.strictEqual(res.data[0].inStock, true);
  });

  test("GET /legacy/status from example_raml serves RAML 0.8 endpoint", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/legacy/status",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, {
      status: "operational",
      uptime: 86400
    });
  });
});

describe("RAML 1.0 advanced specification server integration", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  let tmpDir: string;
  const testPort = 8767;

  const raml10Content = `#%RAML 1.0
title: RAML 1.0 Advanced Spec
version: v1
mediaType: application/json

types:
  BaseUser:
    properties:
      id: integer
      email: string
  AdminUser:
    type: BaseUser
    properties:
      role:
        type: string
        enum: [superadmin, moderator]
    example:
      id: 100
      email: admin@example.com
      role: superadmin
  CustomerUser:
    type: BaseUser
    properties:
      tier: string
    examples:
      goldCustomer:
        id: 200
        email: gold@example.com
        tier: gold
      silverCustomer:
        id: 201
        email: silver@example.com
        tier: silver
  Product:
    properties:
      sku: string
      stock: integer
      active: boolean
      category:
        enum: [electronics, books]

/admins:
  get:
    responses:
      200:
        body:
          type: AdminUser

/customers:
  get:
    responses:
      200:
        body:
          type: CustomerUser

/products:
  get:
    responses:
      200:
        body:
          type: Product

/product-list:
  get:
    responses:
      200:
        body:
          type: Product[]

/empty-status:
  get:
    responses:
      204:
`;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ramlizer-spec10-"));
    await fs.writeFile(path.join(tmpDir, "api.raml"), raml10Content, "utf8");

    ramlizer = createRamlizer({ silent: true });
    ramlizer.startServer({ port: testPort, endpoint: "ramlizer" });
    await ramlizer.loadFolder(tmpDir);
    server = await ramlizer.listen(testPort);
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    }
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("GET /admins returns typed single example with inherited properties", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/admins",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, {
      id: 100,
      email: "admin@example.com",
      role: "superadmin"
    });
  });

  test("GET /customers returns first named example by default", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/customers",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, {
      id: 200,
      email: "gold@example.com",
      tier: "gold"
    });
  });

  test("POST /ramlizer reconfigures typed endpoint example", async () => {
    const configRes = await request(
      {
        hostname: "localhost",
        port: testPort,
        path: "/ramlizer",
        method: "POST"
      },
      {
        route: "/customers",
        method: "get",
        nextExampleName: "silverCustomer"
      }
    );

    assert.strictEqual(configRes.status, 200);
    assert.strictEqual(configRes.data.nextExampleName, "silverCustomer");

    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/customers",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, {
      id: 201,
      email: "silver@example.com",
      tier: "silver"
    });
  });

  test("GET /products generates mock response with types, booleans, integers and enums", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/products",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.sku, "sku");
    assert.strictEqual(res.data.stock, 0);
    assert.strictEqual(res.data.active, true);
    assert.ok(["electronics", "books"].includes(res.data.category));
  });

  test("GET /product-list returns array of typed mock objects", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/product-list",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data));
    assert.strictEqual(res.data.length, 1);
    assert.strictEqual(res.data[0].sku, "sku");
    assert.strictEqual(res.data[0].stock, 0);
  });

  test("GET /empty-status produces 204 response", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/empty-status",
      method: "GET"
    });
    assert.strictEqual(res.status, 204);
  });
});

describe("RAML 0.8 specification compatibility", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  let tmpDir: string;
  const testPort = 8768;

  const raml08Content = `#%RAML 0.8
title: Legacy RAML 0.8 API
version: v0.8
schemas:
  - UserSchema: |
      {
        "$schema": "http://json-schema.org/draft-04/schema#",
        "type": "object",
        "properties": {
          "id": { "type": "integer" },
          "username": { "type": "string" }
        }
      }
/legacy-user:
  get:
    responses:
      200:
        body:
          application/json:
            schema: UserSchema
            example: |
              {
                "id": 42,
                "username": "retro_dev"
              }
`;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ramlizer-spec08-"));
    await fs.writeFile(path.join(tmpDir, "legacy.raml"), raml08Content, "utf8");

    ramlizer = createRamlizer({ silent: true });
    ramlizer.startServer({ port: testPort, endpoint: "ramlizer" });
    await ramlizer.loadFolder(tmpDir);
    server = await ramlizer.listen(testPort);
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    }
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("GET /legacy-user successfully serves parsed JSON example from RAML 0.8", async () => {
    const res = await request({
      hostname: "localhost",
      port: testPort,
      path: "/legacy-user",
      method: "GET"
    });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, {
      id: 42,
      username: "retro_dev"
    });
  });
});

describe("ramlizer CLI process execution", () => {
  const cliPort = 8766;
  let child: cp.ChildProcess | null = null;
  const exampleFolder = path.resolve(__dirname, "../example_raml");

  before(async () => {
    const cliPath = path.resolve(__dirname, "../dist/cli.js");

    child = cp.spawn(
      process.execPath,
      [cliPath, "--folder", exampleFolder, "--port", String(cliPort)],
      { stdio: ["pipe", "pipe", "pipe"] }
    );

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("CLI process startup timed out"));
      }, 8000);

      child?.stderr?.on("data", chunk => {
        if (
          chunk.toString().includes("Listening on http://localhost:" + cliPort)
        ) {
          clearTimeout(timeout);
          resolve();
        }
      });

      child?.on("error", err => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  });

  after(async () => {
    if (child) {
      child.kill("SIGTERM");
      await new Promise<void>(resolve => {
        child?.on("exit", () => resolve());
        setTimeout(resolve, 1000);
      });
    }
  });

  test("runs as standalone CLI and responds to HTTP requests", async () => {
    const res = await request({
      hostname: "localhost",
      port: cliPort,
      path: "/login",
      method: "POST"
    });

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, { response: "success" });
  });
});

describe("admin API and graphical interface", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  let tmpDir: string;
  const testPort = 8769;
  const opts = (p: string, method = "GET") => ({
    hostname: "localhost",
    port: testPort,
    path: p,
    method
  });

  const primary = `#%RAML 1.0
title: Primary API
version: v1
mediaType: application/json
/status:
  get:
    responses:
      200:
        body:
          examples:
            healthy:
              state: healthy
            degraded:
              state: degraded
      503:
        body:
          example:
            state: down
/orders:
  post:
    responses:
      201:
        body:
          example:
            id: 1
`;

  const alternative = `#%RAML 1.0
title: Alternative API
version: v2
mediaType: application/json
/status:
  get:
    responses:
      200:
        body:
          example:
            state: from-alternative
/alt-only:
  get:
    responses:
      200:
        body:
          example:
            alt: true
`;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ramlizer-admin-"));
    await fs.writeFile(path.join(tmpDir, "a_primary.raml"), primary, "utf8");
    await fs.writeFile(path.join(tmpDir, "b_alternative.raml"), alternative, "utf8");

    ramlizer = createRamlizer({ silent: true });
    ramlizer.startServer({ port: testPort, endpoint: "ramlizer" });
    await ramlizer.loadFolder(tmpDir);
    server = await ramlizer.listen(testPort);
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    }
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("GET /ramlizer/api/state lists specs, operations, examples and shadowing", async () => {
    const res = await request(opts("/ramlizer/api/state"));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.endpoint, "ramlizer");
    assert.deepStrictEqual(
      res.data.specs.map((s: any) => [s.id, s.title, s.ramlVersion, s.enabled, s.operationCount]),
      [
        ["a_primary.raml", "Primary API", "1.0", true, 2],
        ["b_alternative.raml", "Alternative API", "1.0", true, 2]
      ]
    );

    const status = res.data.operations.find(
      (o: any) => o.key === "get:/status" && o.specId === "a_primary.raml"
    );
    assert.strictEqual(status.active, true);
    assert.strictEqual(status.defaultCode, "200");
    assert.strictEqual(status.selectedExample, "healthy");
    assert.deepStrictEqual(
      status.responses.map((r: any) => [r.code, r.examples.map((e: any) => e.name)]),
      [
        ["200", ["healthy", "degraded"]],
        ["503", ["default"]]
      ]
    );

    const shadowed = res.data.operations.find(
      (o: any) => o.key === "get:/status" && o.specId === "b_alternative.raml"
    );
    assert.strictEqual(shadowed.active, false);
    assert.strictEqual(shadowed.shadowedBy, "a_primary.raml");
  });

  test("POST /ramlizer/api/select switches example and code on the fly", async () => {
    const sel = await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/status",
      example: "degraded"
    });
    assert.strictEqual(sel.status, 200);
    assert.strictEqual(sel.data.operations[0].selectedExample, "degraded");
    assert.strictEqual(sel.data.operations[0].modified, true);

    let res = await request(opts("/status"));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, { state: "degraded" });

    // Choosing a code without naming an example serves that code's first example.
    await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/status",
      code: "503"
    });
    res = await request(opts("/status"));
    assert.strictEqual(res.status, 503);
    assert.deepStrictEqual(res.data, { state: "down" });
  });

  test("POST /ramlizer/api/select accepts a batch and rejects unknown variants", async () => {
    const batch = await request(opts("/ramlizer/api/select", "POST"), [
      { method: "get", route: "/status", code: "200", example: "healthy" },
      { method: "post", route: "/orders", code: "201" }
    ]);
    assert.strictEqual(batch.status, 200);
    assert.strictEqual(batch.data.operations.length, 2);

    const badCode = await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/status",
      code: "418"
    });
    assert.strictEqual(badCode.status, 400);
    assert.match(badCode.data.error, /418/);

    const badExample = await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/status",
      example: "nope"
    });
    assert.strictEqual(badExample.status, 400);

    const unknownRoute = await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/missing"
    });
    assert.strictEqual(unknownRoute.status, 400);

    // Atomicity: if any item in a batch fails, no changes in that batch are applied
    const failedBatch = await request(opts("/ramlizer/api/select", "POST"), [
      { method: "get", route: "/status", code: "503" },
      { method: "get", route: "/status", code: "999" }
    ]);
    assert.strictEqual(failedBatch.status, 400);
    const unchangedRes = await request(opts("/status"));
    assert.strictEqual(unchangedRes.status, 200);
    assert.deepStrictEqual(unchangedRes.data, { state: "healthy" });
  });

  test("POST /ramlizer/api/reset restores defaults", async () => {
    await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/status",
      code: "503"
    });
    const one = await request(opts("/ramlizer/api/reset", "POST"), {
      method: "GET",
      route: "/status"
    });
    assert.strictEqual(one.status, 200);
    assert.ok(one.data.reset >= 1);

    const res = await request(opts("/status"));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, { state: "healthy" });

    // Method-only filter
    await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/status",
      code: "503"
    });
    const methodReset = await request(opts("/ramlizer/api/reset", "POST"), {
      method: "get"
    });
    assert.strictEqual(methodReset.status, 200);
    const methodRes = await request(opts("/status"));
    assert.strictEqual(methodRes.status, 200);

    const all = await request(opts("/ramlizer/api/reset", "POST"), {});
    assert.strictEqual(all.status, 200);
    assert.ok(all.data.state.operations.every((o: any) => !o.modified));
  });

  test("POST /ramlizer/api/spec disables a RAML file so another one takes over", async () => {
    const off = await request(opts("/ramlizer/api/spec", "POST"), {
      id: "a_primary.raml",
      enabled: false
    });
    assert.strictEqual(off.status, 200);
    assert.strictEqual(off.data.spec.enabled, false);

    let res = await request(opts("/status"));
    assert.deepStrictEqual(res.data, { state: "from-alternative" });
    res = await request(opts("/orders", "POST"));
    assert.strictEqual(res.status, 404);

    const on = await request(opts("/ramlizer/api/spec", "POST"), {
      id: "a_primary.raml",
      enabled: true
    });
    assert.strictEqual(on.data.spec.enabled, true);
    res = await request(opts("/status"));
    assert.deepStrictEqual(res.data, { state: "healthy" });

    // A selected code the newly-serving file does not declare falls back to that file's default.
    await request(opts("/ramlizer/api/select", "POST"), { method: "get", route: "/status", code: "503" });
    await request(opts("/ramlizer/api/spec", "POST"), { id: "a_primary.raml", enabled: false });
    res = await request(opts("/status"));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, { state: "from-alternative" });
    await request(opts("/ramlizer/api/spec", "POST"), { id: "a_primary.raml", enabled: true });
    await request(opts("/ramlizer/api/reset", "POST"), {});

    const bad = await request(opts("/ramlizer/api/spec", "POST"), { id: "nope", enabled: true });
    assert.strictEqual(bad.status, 400);
  });

  test("POST /ramlizer/api/reload picks up edited and new files without restarting", async () => {
    await fs.writeFile(
      path.join(tmpDir, "b_alternative.raml"),
      alternative.replace("alt: true", "alt: edited"),
      "utf8"
    );
    await fs.writeFile(
      path.join(tmpDir, "c_new.raml"),
      `#%RAML 1.0
title: New API
/fresh:
  get:
    responses:
      200:
        body:
          application/json:
            example:
              fresh: true
`,
      "utf8"
    );

    const reload = await request(opts("/ramlizer/api/reload", "POST"), {});
    assert.strictEqual(reload.status, 200);
    assert.deepStrictEqual(
      reload.data.specs.map((s: any) => s.id),
      ["a_primary.raml", "b_alternative.raml", "c_new.raml"]
    );

    let res = await request(opts("/alt-only"));
    assert.deepStrictEqual(res.data, { alt: "edited" });
    res = await request(opts("/fresh"));
    assert.deepStrictEqual(res.data, { fresh: true });
  });

  test("GET /ramlizer/api/log reports recent mock requests and served examples", async () => {
    const before = await request(opts("/ramlizer/api/log"));
    const lastId = before.data.entries.length
      ? before.data.entries[before.data.entries.length - 1].id
      : 0;

    await request(opts("/status"));
    const log = await request(opts(`/ramlizer/api/log?since=${lastId}`));
    assert.strictEqual(log.status, 200);
    assert.strictEqual(log.data.entries.length, 1);
    assert.strictEqual(log.data.entries[0].method, "GET");
    assert.strictEqual(log.data.entries[0].route, "/status");
    assert.strictEqual(log.data.entries[0].status, 200);
    assert.strictEqual(log.data.entries[0].example, "healthy");
    assert.strictEqual(log.data.entries[0].specId, "a_primary.raml");
  });

  test("legacy POST /ramlizer still switches scenarios (case-insensitive method)", async () => {
    const res = await request(opts("/ramlizer", "POST"), {
      route: "/status",
      method: "GET",
      nextExampleName: "degraded"
    });
    assert.deepStrictEqual(res.data, {
      route: "/status",
      nextExampleName: "degraded",
      oldExampleName: "healthy"
    });
    const status = await request(opts("/status"));
    assert.deepStrictEqual(status.data, { state: "degraded" });

    // Also verify uppercase method switching response code
    const resCode = await request(opts("/ramlizer", "POST"), {
      route: "/status",
      method: "GET",
      nextResponseCode: "503"
    });
    assert.strictEqual(resCode.data.nextResponseCode, "503");
    assert.strictEqual(resCode.data.oldResponseCode, "200");
    const status503 = await request(opts("/status"));
    assert.strictEqual(status503.status, 503);
    await request(opts("/ramlizer/api/reset", "POST"), {});
  });

  test("GET /ramlizer/ serves the admin interface and its assets", async () => {
    const page = await request({ ...opts("/ramlizer/"), headers: { Accept: "text/html" } });
    assert.strictEqual(page.status, 200);
    assert.match(page.raw, /<meta name="ramlizer-base" content="\/ramlizer"/);
    assert.match(page.raw, /src="\/ramlizer\/app\.js"/);
    assert.doesNotMatch(page.raw, /__RAMLIZER_BASE__/);

    const js = await request(opts("/ramlizer/app.js"));
    assert.strictEqual(js.status, 200);
    assert.match(js.raw, /api\/state/);

    const css = await request(opts("/ramlizer/app.css"));
    assert.strictEqual(css.status, 200);
  });
});

describe("admin interface can be disabled", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  const testPort = 8770;

  before(async () => {
    ramlizer = createRamlizer({ silent: true, ui: false });
    ramlizer.startServer({ port: testPort, endpoint: "mockctl" });
    await ramlizer.loadFolder(path.resolve(__dirname, "../example_raml"));
    server = await ramlizer.listen(testPort);
  });

  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test("UI is not served but the API still works on a custom endpoint", async () => {
    const page = await request({ hostname: "localhost", port: testPort, path: "/mockctl/", method: "GET" });
    assert.strictEqual(page.status, 404);
    const state = await request({ hostname: "localhost", port: testPort, path: "/mockctl/api/state", method: "GET" });
    assert.strictEqual(state.status, 200);
    assert.strictEqual(state.data.endpoint, "mockctl");
  });
});

describe("endpoint path normalization and edge cases", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  const testPort = 8771;

  before(async () => {
    ramlizer = createRamlizer({ silent: true, endpoint: "/custom-control/" });
    ramlizer.startServer({ port: testPort, endpoint: "/custom-control/" });
    await ramlizer.loadFolder(path.resolve(__dirname, "../example_raml"));
    server = await ramlizer.listen(testPort);
  });

  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test("normalizes endpoint with leading/trailing slashes and serves clean paths", async () => {
    const page = await request({ hostname: "localhost", port: testPort, path: "/custom-control/", method: "GET" });
    assert.strictEqual(page.status, 200);
    assert.match(page.raw, /<meta name="ramlizer-base" content="\/custom-control"/);
    assert.doesNotMatch(page.raw, /content="\/\//);
    assert.doesNotMatch(page.raw, /src="\/\//);

    const state = await request({ hostname: "localhost", port: testPort, path: "/custom-control/api/state", method: "GET" });
    assert.strictEqual(state.status, 200);
    assert.strictEqual(state.data.endpoint, "custom-control");

    // Recover log when sinceId is greater than current sequence (e.g. after server restart)
    const log = ramlizer.getRequestLog(9999);
    assert.ok(Array.isArray(log));
  });
});

describe("URI parameters, type scoping, and error handling", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  let tmpDir: string;
  const testPort = 8772;
  const opts = (p: string, method = "GET") => ({
    hostname: "localhost",
    port: testPort,
    path: p,
    method
  });

  const firstSpec = `#%RAML 1.0
title: Users API
version: v1
mediaType: application/json
types:
  SharedType:
    type: object
    properties:
      fromFirst:
        type: string
        example: first-val
/users:
  /{id}:
    uriParameters:
      id:
        type: string
    get:
      responses:
        200:
          body:
            examples:
              alice:
                id: "1"
                name: Alice
              bob:
                id: "2"
                name: Bob
        404:
          body:
            example:
              error: not found
/shared-first:
  get:
    responses:
      200:
        body:
          type: SharedType
`;

  const secondSpec = `#%RAML 1.0
title: Second API
version: v1
mediaType: application/json
types:
  SharedType:
    type: object
    properties:
      fromSecond:
        type: string
        example: second-val
/shared-second:
  get:
    responses:
      200:
        body:
          type: SharedType
`;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ramlizer-edge-"));
    await fs.writeFile(path.join(tmpDir, "a_users.raml"), firstSpec, "utf8");
    await fs.writeFile(path.join(tmpDir, "b_second.raml"), secondSpec, "utf8");

    ramlizer = createRamlizer({ silent: true });
    ramlizer.startServer({ port: testPort, endpoint: "ramlizer" });
    await ramlizer.loadFolder(tmpDir);
    server = await ramlizer.listen(testPort);
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    }
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("serves and switches scenarios on routes with RAML URI parameters", async () => {
    const initial = await request(opts("/users/42"));
    assert.strictEqual(initial.status, 200);
    assert.deepStrictEqual(initial.data, { id: "1", name: "Alice" });

    const sel = await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/users/{id}",
      code: "404"
    });
    assert.strictEqual(sel.status, 200);

    const notFound = await request(opts("/users/42"));
    assert.strictEqual(notFound.status, 404);
    assert.deepStrictEqual(notFound.data, { error: "not found" });

    await request(opts("/ramlizer/api/select", "POST"), {
      method: "get",
      route: "/users/{id}",
      code: "200",
      example: "bob"
    });
    const bob = await request(opts("/users/99"));
    assert.strictEqual(bob.status, 200);
    assert.deepStrictEqual(bob.data, { id: "2", name: "Bob" });
  });

  test("resolves each spec's own types when multiple specs declare the same type name", async () => {
    const first = await request(opts("/shared-first"));
    assert.strictEqual(first.status, 200);
    assert.deepStrictEqual(first.data, { fromFirst: "first-val" });

    const second = await request(opts("/shared-second"));
    assert.strictEqual(second.status, 200);
    assert.deepStrictEqual(second.data, { fromSecond: "second-val" });
  });

  test("coerces numeric nextResponseCode in legacy POST /ramlizer so state stays in sync", async () => {
    const legacy = await request(opts("/ramlizer", "POST"), {
      method: "get",
      route: "/users/{id}",
      nextResponseCode: 404
    });
    assert.strictEqual(legacy.status, 200);
    assert.strictEqual(legacy.data.nextResponseCode, "404");

    const state = await request(opts("/ramlizer/api/state"));
    const op = state.data.operations.find(
      (o: any) => o.route === "/users/{id}" && o.method === "get"
    );
    assert.strictEqual(op.selectedCode, "404");
    assert.strictEqual(op.modified, true);
  });

  test("returns 400 JSON error on malformed JSON request body", async () => {
    const res = await new Promise<HttpResponse>((resolve, reject) => {
      const payload = "{not valid json";
      const req = http.request(
        {
          hostname: "localhost",
          port: testPort,
          path: "/ramlizer/api/select",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload)
          }
        },
        res => {
          let raw = "";
          res.on("data", chunk => (raw += chunk));
          res.on("end", () => {
            let parsed: any;
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = raw;
            }
            resolve({ status: res.statusCode, data: parsed, raw });
          });
        }
      );
      req.on("error", reject);
      req.write(payload);
      req.end();
    });

    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(res.data, { error: "Invalid JSON request body." });
  });

  test("generateMockResponse does not mutate its input body when parsing schemaContent", () => {
    const body: any = {
      schemaContent: JSON.stringify({
        type: "object",
        properties: { status: { type: "string" } }
      })
    };
    const mock = generateMockResponse(body);
    assert.deepStrictEqual(mock, { status: "" });
    assert.strictEqual(body.properties, undefined);
  });
});

describe("type expressions and synthesised payloads", () => {
  const typesMap = {
    Email: { name: "Email", type: ["string"] },
    Status: { name: "Status", type: ["string"], enum: ["open"] },
    Cat: { name: "Cat", type: ["object"], properties: { meow: { name: "meow", type: ["integer"] } } },
    Dog: { name: "Dog", type: ["object"], properties: { bark: { name: "bark", type: ["integer"] } } },
    Pet: { name: "Pet", type: ["Cat | Dog"] },
    File: { name: "File", type: ["object"], properties: { size: { name: "size", type: ["integer"] } } },
    Loop: { name: "Loop", type: ["array"], items: ["Loop"] },
    Node: {
      name: "Node",
      type: ["object"],
      properties: {
        id: { name: "id", type: ["integer"] },
        children: { name: "children", type: ["array"], items: "Node" }
      }
    }
  };

  test("cleanTypeName handles grouped unions and nested arrays", () => {
    assert.deepStrictEqual(cleanTypeName("(Cat | Dog)[]"), { typeName: "Cat", isArray: true });
    assert.deepStrictEqual(cleanTypeName("(Cat | Dog)"), { typeName: "Cat", isArray: false });
    assert.deepStrictEqual(cleanTypeName("Cat[] | Dog"), { typeName: "Cat", isArray: true });
    assert.deepStrictEqual(cleanTypeName("Cat[][]"), { typeName: "Cat[]", isArray: true });
  });

  test("scalar, enum and union aliases resolve to their underlying type", () => {
    const mock = generateMockResponse(
      {
        properties: {
          email: { name: "email", type: ["Email"] },
          status: { name: "status", type: ["Status"] },
          pet: { name: "pet", type: ["Pet"] },
          pets: { name: "pets", type: ["array"], items: "(Cat | Dog)" },
          inline: {
            name: "inline",
            type: ["array"],
            items: { type: ["object"], properties: { x: { name: "x", type: ["integer"] } } }
          },
          tags: { name: "tags", type: ["array"], items: "string" },
          upload: { name: "upload", type: ["File"] },
          nothing: { name: "nothing", type: ["nil"] }
        }
      },
      typesMap
    );
    assert.deepStrictEqual(mock, {
      email: "email",
      status: "open",
      pet: { meow: 0 },
      pets: [{ meow: 0 }],
      inline: [{ x: 0 }],
      tags: [],
      upload: { size: 0 },
      nothing: null
    });
    assert.strictEqual(generateMockResponse({ type: ["Status"] }, typesMap), "open");
    assert.deepStrictEqual(generateMockResponse({ type: ["Cat[][]"] }, typesMap), [[{ meow: 0 }]]);
  });

  test("a body that extends a type keeps the inherited properties", () => {
    const body = { type: ["Cat"], properties: { extra: { name: "extra", type: ["integer"] } } };
    assert.deepStrictEqual(generateMockResponse(body, typesMap), { meow: 0, extra: 0 });
  });

  test("self-referencing types terminate and keep the right shape", () => {
    assert.deepStrictEqual(extractExamples({ type: ["Loop"] }, typesMap), []);
    assert.ok(Array.isArray(generateMockResponse({ type: ["Loop"] }, typesMap)));

    let node = generateMockResponse({ type: ["Node"] }, typesMap);
    while (node) {
      assert.strictEqual(node.id, 0);
      assert.ok(Array.isArray(node.children));
      node = node.children[0];
    }
  });

  test("JSON schemas with a root array or nested object items are synthesised", () => {
    const items = { type: "object", properties: { id: { type: ["integer", "null"] } } };
    const list = { schemaContent: JSON.stringify({ type: "array", items }) };
    assert.deepStrictEqual(generateMockResponse(list), [{ id: 0 }]);

    const nested = { schemaContent: JSON.stringify({ properties: { kids: { type: "array", items } } }) };
    assert.deepStrictEqual(generateMockResponse(nested), { kids: [{ id: 0 }] });
    assert.deepStrictEqual(generateMockResponse({ schemaContent: "<xs:schema/>" }), {});
  });

  test("payloads with their own `value` or `name` field are not unwrapped twice", () => {
    const money = { value: 5, currency: "GBP" };
    const pair = { name: "k", value: "v" };
    assert.deepStrictEqual(normalizeExampleValue(money), money);
    assert.deepStrictEqual(normalizeExampleValue({ strict: true, value: money }), money);
    assert.deepStrictEqual(
      extractExamples({ example: pair, structuredExample: { name: null, structuredValue: pair } }),
      [{ name: "default", value: pair }]
    );
    assert.deepStrictEqual(
      extractExamples({ example: { name: "Alice", age: 3 } }),
      [{ name: "default", value: { name: "Alice", age: 3 } }]
    );
  });
});

describe("loading, reloading and serving edge cases", () => {
  let ramlizer: RamlizerInstance;
  let server: http.Server;
  let tmpDir: string;
  let port: number;
  const opts = (p: string, method = "GET") => ({ hostname: "localhost", port, path: p, method });
  const spec = (route: string, who: string, method = "get") => `#%RAML 1.0
title: ${who}
mediaType: application/json
${route}:
  ${method}:
    responses:
      200:
        body:
          example:
            who: ${who}
`;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ramlizer-load-"));
    const [one, two] = [path.join(tmpDir, "one"), path.join(tmpDir, "two")];
    await fs.mkdir(one);
    await fs.mkdir(two);
    // A directory with a .raml name cannot be read as a file and sorts before every other spec.
    await fs.mkdir(path.join(one, "a_broken.raml"));
    await fs.writeFile(path.join(one, "b_by_id.raml"), spec("/users/{id}", "byId"));
    await fs.writeFile(path.join(one, "c_me.raml"), spec("/users/me", "me"));
    await fs.writeFile(path.join(two, "upload.raml"), spec("/upload", "upload", "post"));

    ramlizer = createRamlizer({ silent: true });
    ramlizer.startServer({});
    await ramlizer.loadFolder(one);
    await ramlizer.loadFolder(two);
    server = await ramlizer.listen(0);
    port = (server.address() as { port: number }).port;
  });

  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test("a file that cannot be loaded is reported without stopping the others", async () => {
    const { data } = await request(opts("/ramlizer/api/state"));
    assert.ok(data.specs.find((s: any) => s.id === "a_broken.raml").error);
    assert.strictEqual(data.specs.filter((s: any) => !s.error).length, 3);
  });

  test("literal routes win over templated ones, whatever the declaration order", async () => {
    assert.deepStrictEqual((await request(opts("/users/me"))).data, { who: "me" });
    assert.deepStrictEqual((await request(opts("/users/7"))).data, { who: "byId" });
  });

  test("accepts request bodies above body-parser's 100kb default", async () => {
    const res = await request(opts("/upload", "POST"), { blob: "x".repeat(200_000) });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data, { who: "upload" });
  });

  test("reload keeps new files that share a name in different folders", async () => {
    await fs.writeFile(path.join(tmpDir, "one", "new.raml"), spec("/new-one", "one"));
    await fs.writeFile(path.join(tmpDir, "two", "new.raml"), spec("/new-two", "two"));
    await ramlizer.reload();
    assert.deepStrictEqual((await request(opts("/new-one"))).data, { who: "one" });
    assert.deepStrictEqual((await request(opts("/new-two"))).data, { who: "two" });
  });

  test("the request log reports its newest id so clients can detect a restart", async () => {
    await request(opts("/users/me"));
    const { data } = await request(opts("/ramlizer/api/log?since=9999"));
    assert.deepStrictEqual(data.entries, []);
    assert.strictEqual(data.lastId, ramlizer.getRequestLog().at(-1)?.id);
  });
});
