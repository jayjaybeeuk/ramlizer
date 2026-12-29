import { createUiAssetServer, type UiAsset } from "./ui-assets";
import { operationKey } from "./catalogue";
import type { AdminAccess } from "./access";
import type { LiveResult } from "./live";
import type {
  OperationState,
  RamlizerState,
  RequestLogEntry,
  ScenarioConfigBody,
  ScenarioConfigResponse,
  ScenarioSelection,
  SpecSummary
} from "./types";

export interface AdminContext {
  basePath: string;
  ui: boolean;
  access: AdminAccess;
  plannedMethodResponseCodes: Record<string, string>;
  plannedMethodExampleNames: Record<string, string>;
  getState: () => RamlizerState;
  selectScenario: (selection: ScenarioSelection | ScenarioSelection[]) => OperationState[];
  resetScenarios: (filter?: { method?: string; route?: string }) => number;
  setSpecEnabled: (id: string, enabled: boolean) => SpecSummary;
  reload: () => Promise<RamlizerState>;
  checkLive: (id?: string) => Promise<LiveResult[]>;
  pullLatest: (id?: string) => Promise<{ results: LiveResult[]; state: RamlizerState }>;
  getRequestLog: (sinceId?: number) => RequestLogEntry[];
}

function sendJson(res: any, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function queryParam(req: any, name: string): string | null {
  try {
    return new URL(req.originalUrl || req.url, "http://localhost").searchParams.get(name);
  } catch {
    return null;
  }
}

/** Accepts both the admin API shape ({code, example}) and the legacy one ({nextResponseCode, nextExampleName}). */
function toSelection(raw: any): ScenarioSelection {
  return {
    method: raw?.method,
    route: raw?.route,
    code: raw?.code ?? raw?.nextResponseCode,
    example: raw?.example ?? raw?.nextExampleName
  };
}

function guard(handler: (req: any, res: any) => unknown | Promise<unknown>) {
  return (req: any, res: any) => {
    Promise.resolve()
      .then(() => handler(req, res))
      .catch((err: any) => {
        if (!res.headersSent) {
          sendJson(res, 400, { error: err?.message ? String(err.message) : String(err) });
        }
      });
  };
}

/**
 * Registers the scenario configuration API and the graphical admin interface on `app`.
 *
 *   POST {base}                 legacy scenario switch (unchanged behaviour)
 *   GET  {base}/                admin interface
 *   GET  {base}/api/state       specs, operations, examples and current selections
 *   POST {base}/api/select      switch one or many operations ({method, route, code?, example?})
 *   POST {base}/api/reset       restore defaults (optionally for one {method, route})
 *   POST {base}/api/spec        enable / disable a RAML file ({id, enabled})
 *   POST {base}/api/reload      re-read RAML files from disk
 *   GET  {base}/api/log?since=N recent mock requests
 *   POST {base}/api/live        compare RAML files with their sources ({id?}), JSON only
 *   POST {base}/api/pull        pull the configured sources into the files ({id?}), JSON only
 */
export function registerAdminRoutes(app: any, ctx: AdminContext) {
  const rawBase = ("/" + (ctx.basePath || "")).replace(/\/+/g, "/").replace(/\/+$/, "");
  const base = rawBase || "/";
  const assets = createUiAssetServer(base);
  const apiPath = (sub: string) => (base === "/" ? sub : `${base}${sub}`);

  // Checked per route rather than by path prefix, so every spelling the router matches is covered.
  const route = (method: "get" | "post", path: string, handler: (req: any, res: any) => unknown) =>
    app[method](path, (req: any, res: any) => {
      const refused = ctx.access.refusal(req.method, req.headers);
      if (refused) return sendJson(res, 403, { error: refused });
      return handler(req, res);
    });

  // Original configuration endpoint, kept byte-for-byte compatible for existing clients.
  route("post", base, (req: any, res: any) => {
    const { method, nextExampleName, nextResponseCode, route }: ScenarioConfigBody =
      req.body || {};
    const key = operationKey(method || "", route || "");
    const response: ScenarioConfigResponse = { route };

    if (nextResponseCode !== undefined && nextResponseCode !== null && nextResponseCode !== "") {
      const codeStr = String(nextResponseCode);
      response.nextResponseCode = codeStr;
      response.oldResponseCode = ctx.plannedMethodResponseCodes[key] || "none";
      ctx.plannedMethodResponseCodes[key] = codeStr;
    }

    if (nextExampleName !== undefined && nextExampleName !== null && nextExampleName !== "") {
      const exampleStr = String(nextExampleName);
      response.nextExampleName = exampleStr;
      response.oldExampleName = ctx.plannedMethodExampleNames[key] || "none";
      ctx.plannedMethodExampleNames[key] = exampleStr;
    }

    sendJson(res, 200, response);
  });

  route(
    "get",
    apiPath("/api/state"),
    guard((_req, res) => sendJson(res, 200, ctx.getState()))
  );

  route(
    "post",
    apiPath("/api/select"),
    guard((req, res) => {
      const body = req.body;
      const selection = Array.isArray(body) ? body.map(toSelection) : toSelection(body);
      sendJson(res, 200, { operations: ctx.selectScenario(selection) });
    })
  );

  route(
    "post",
    apiPath("/api/reset"),
    guard((req, res) => {
      const { method, route } = req.body || {};
      const count = ctx.resetScenarios({ method, route });
      sendJson(res, 200, { reset: count, state: ctx.getState() });
    })
  );

  route(
    "post",
    apiPath("/api/spec"),
    guard((req, res) => {
      const { id, enabled } = req.body || {};
      if (typeof id !== "string" || typeof enabled !== "boolean") {
        throw new Error("Expected a JSON body of {\"id\": string, \"enabled\": boolean}.");
      }
      const spec = ctx.setSpecEnabled(id, enabled);
      sendJson(res, 200, { spec, state: ctx.getState() });
    })
  );

  route(
    "post",
    apiPath("/api/reload"),
    guard(async (_req, res) => sendJson(res, 200, await ctx.reload()))
  );

  // Both make the server fetch the configured sources, and a pull writes files.
  const sourceRoute = (path: string, work: (id?: string) => Promise<unknown>) =>
    route(
      "post",
      apiPath(path),
      guard(async (req, res) => {
        // A form on another site cannot send JSON, and a script that does is preflighted.
        if (!/^\s*application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) {
          return sendJson(res, 415, { error: "Send a JSON body with Content-Type: application/json." });
        }
        const id = req.body?.id;
        if (id !== undefined && typeof id !== "string") throw new Error("`id` must be a string.");
        sendJson(res, 200, await work(id));
      })
    );
  sourceRoute("/api/live", async id => ({ results: await ctx.checkLive(id) }));
  sourceRoute("/api/pull", id => ctx.pullLatest(id));

  route(
    "get",
    apiPath("/api/log"),
    guard((req, res) => {
      const since = Number(queryParam(req, "since") || 0);
      // `lastId` lets a client notice its cursor is ahead of the server, i.e. ramlizer restarted.
      const lastId = ctx.getRequestLog().at(-1)?.id ?? 0;
      sendJson(res, 200, {
        entries: ctx.getRequestLog(Number.isFinite(since) ? since : 0),
        lastId
      });
    })
  );

  if (ctx.ui) {
    const serve = (asset: UiAsset) => (_req: any, res: any) => assets.serve(asset, res);
    route("get", base, serve("index.html"));
    if (base !== "/") {
      route("get", `${base}/`, serve("index.html"));
    }
    route("get", apiPath("/index.html"), serve("index.html"));
    route("get", apiPath("/app.js"), serve("app.js"));
    route("get", apiPath("/app.css"), serve("app.css"));
  }

  return { available: ctx.ui && assets.available };
}
