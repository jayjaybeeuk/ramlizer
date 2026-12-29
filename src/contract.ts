/* What a client of the API depends on, and what differs between two versions of it. */
import { resolveTypeDefinition } from "./raml";
import { SEVERITY, type ChangeReport, type ContractChange, type Severity } from "./live";

/** Which way the data travels: it decides what counts as breaking. */
const DIRECTION = { request: "request", response: "response" } as const;
type Direction = (typeof DIRECTION)[keyof typeof DIRECTION];

interface Field {
  type: string;
  required: boolean;
}

interface Body {
  fields: Map<string, Field>;
}

interface Operation {
  parameters: Map<string, Field>;
  request: Map<string, Body>;
  responses: Map<string, Map<string, Body>>;
}

export interface Contract {
  version?: string;
  operations: Map<string, Operation>;
}

const MAX_DEPTH = 6;

function first(value: any): any {
  return Array.isArray(value) ? value[0] : value;
}

function typeName(node: any): string {
  if (typeof node === "string") return node;
  const raw = first(node?.type) ?? first(node?.schema);
  if (typeof raw === "string") return raw.trim().startsWith("{") ? "schema" : raw;
  if (raw && typeof raw === "object") return typeName(raw);
  return node?.properties ? "object" : "any";
}

/** Flattens a declaration into `path -> type`, following named types and array items. */
function addFields(
  node: any,
  types: Record<string, any>,
  prefix: string,
  into: Map<string, Field>,
  depth = 0
) {
  if (!node || depth > MAX_DEPTH) return;
  const name = typeName(node);
  const isArray = name === "array" || name.endsWith("[]");
  if (isArray) {
    const item = name.endsWith("[]") ? name.slice(0, -2) : first(node.items);
    const itemNode = typeof item === "string" ? { type: [item] } : item;
    if (!itemNode) return;
    const at = `${prefix}[]`;
    into.set(at, { type: typeName(itemNode), required: true });
    addFields(itemNode, types, at, into, depth + 1);
    return;
  }

  // Inherited properties first, so the declaration's own win.
  const inherited = resolveTypeDefinition(name, types) as any;
  const properties = { ...(inherited?.properties || {}), ...(node.properties || {}) };
  for (const [key, property] of Object.entries<any>(properties)) {
    const field = key.replace(/\?$/, "");
    const at = prefix ? `${prefix}.${field}` : field;
    into.set(at, {
      type: typeName(property),
      required: property?.required ?? !key.endsWith("?")
    });
    addFields(property, types, at, into, depth + 1);
  }
}

function bodiesOf(raw: any, types: Record<string, any>): Map<string, Body> {
  const bodies = new Map<string, Body>();
  if (!raw || typeof raw !== "object") return bodies;
  for (const [contentType, declaration] of Object.entries<any>(raw)) {
    const fields = new Map<string, Field>();
    fields.set("(body)", { type: typeName(declaration), required: true });
    const schema = declaration?.schemaContent;
    let node = declaration;
    if (!declaration?.properties && typeof schema === "string") {
      try {
        node = JSON.parse(schema);
      } catch {
        // Not a JSON Schema: the declaration itself is all there is.
      }
    }
    addFields(node, types, "", fields);
    bodies.set(contentType, { fields });
  }
  return bodies;
}

export function buildContract(json: any, types: Record<string, any> = {}): Contract {
  const operations = new Map<string, Operation>();

  const walk = (resources: any[] | undefined, prefix: string, inherited: Map<string, Field>) => {
    for (const resource of resources || []) {
      const route = prefix + (resource.relativeUri || "");
      const uri = new Map(inherited);
      for (const [name, p] of Object.entries<any>(resource.uriParameters || {})) {
        uri.set(`path ${name}`, { type: typeName(p), required: true });
      }
      for (const method of resource.methods || []) {
        const parameters = new Map(uri);
        for (const [kind, declared] of [["query", method.queryParameters], ["header", method.headers]] as const) {
          for (const [name, p] of Object.entries<any>(declared || {})) {
            parameters.set(`${kind} ${name.replace(/\?$/, "")}`, {
              type: typeName(p),
              required: Boolean(p?.required)
            });
          }
        }
        const responses = new Map<string, Map<string, Body>>();
        for (const [code, response] of Object.entries<any>(method.responses || {})) {
          responses.set(String(response?.code ?? code), bodiesOf(response?.body, types));
        }
        operations.set(`${String(method.method || "get").toUpperCase()} ${route}`, {
          parameters,
          request: bodiesOf(method.body, types),
          responses
        });
      }
      walk(resource.resources, route, uri);
    }
  };

  walk(json?.resources, "", new Map());
  return {
    version: json?.version === undefined ? undefined : String(json.version),
    operations
  };
}

type Report = (severity: Severity, message: string) => void;

function diffFields(
  before: Map<string, Field>,
  after: Map<string, Field>,
  direction: Direction,
  label: (name: string) => string,
  report: Report
) {
  const sends = direction === DIRECTION.request;
  for (const [name, old] of before) {
    const next = after.get(name);
    if (!next) {
      report(sends ? SEVERITY.warning : SEVERITY.breaking, `${label(name)} was removed`);
      continue;
    }
    if (next.type !== old.type) {
      report(SEVERITY.breaking, `${label(name)} changed type from ${old.type} to ${next.type}`);
    }
    if (next.required !== old.required) {
      // A client must now send more, or may now receive less.
      const severity = next.required === sends ? SEVERITY.breaking : SEVERITY.info;
      report(severity, `${label(name)} became ${next.required ? "required" : "optional"}`);
    }
  }
  for (const [name, next] of after) {
    if (before.has(name)) continue;
    const severity = sends && next.required ? SEVERITY.breaking : SEVERITY.info;
    report(severity, `${label(name)} was added${sends && next.required ? " and is required" : ""}`);
  }
}

function diffBodies(
  before: Map<string, Body>,
  after: Map<string, Body>,
  direction: Direction,
  where: string,
  report: Report
) {
  for (const [contentType, old] of before) {
    const next = after.get(contentType);
    if (!next) {
      report(SEVERITY.breaking, `${where} no longer offers ${contentType}`);
      continue;
    }
    diffFields(old.fields, next.fields, direction, name => `${where} ${name}`, report);
  }
  for (const contentType of after.keys()) {
    if (!before.has(contentType)) report(SEVERITY.info, `${where} now offers ${contentType}`);
  }
}

export function diffContracts(before: Contract, after: Contract): ChangeReport {
  const changes: ContractChange[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [operation, old] of before.operations) {
    const next = after.operations.get(operation);
    if (!next) {
      removed.push(operation);
      changes.push({ severity: SEVERITY.breaking, operation, message: "Operation removed" });
      continue;
    }
    const start = changes.length;
    const report: Report = (severity, message) => changes.push({ severity, operation, message });
    diffFields(old.parameters, next.parameters, DIRECTION.request, name => `${name} parameter`, report);
    diffBodies(old.request, next.request, DIRECTION.request, "request", report);
    for (const [code, bodies] of old.responses) {
      const nextBodies = next.responses.get(code);
      if (!nextBodies) report(SEVERITY.breaking, `${code} response removed`);
      else diffBodies(bodies, nextBodies, DIRECTION.response, `${code} response`, report);
    }
    for (const code of next.responses.keys()) {
      if (!old.responses.has(code)) report(SEVERITY.info, `${code} response added`);
    }
    if (changes.length > start) changed.push(operation);
  }
  for (const operation of after.operations.keys()) {
    if (before.operations.has(operation)) continue;
    added.push(operation);
    changes.push({ severity: SEVERITY.info, operation, message: "Operation added" });
  }

  const counts = { breaking: 0, warning: 0, info: 0 };
  for (const change of changes) counts[change.severity]++;
  return {
    changes,
    counts,
    added,
    removed,
    changed,
    fromVersion: before.version,
    toVersion: after.version
  };
}
