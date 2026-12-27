import _ from "lodash";

import type {
  Endpoint,
  EndpointOperation,
  RamlResource,
  NormalizedExample,
  ResolvedTypeDefinition
} from "./types";

/** Facets of a RAML 1.0 explicit example (`{ value, strict, ... }`), as opposed to payload fields. */
const EXAMPLE_WRAPPER_KEYS = new Set([
  "value",
  "strict",
  "name",
  "displayName",
  "description",
  "annotations"
]);

/** JSON examples written as strings (common in RAML 0.8 and schema-based bodies) become objects. */
function parseJsonText(value: any): any {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  const looksLikeJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (!looksLikeJson) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/**
 * Unwraps a RAML example to the payload it describes. Only one wrapper is ever removed: the
 * payload itself may legitimately contain a `value` or `structuredValue` field.
 */
export function normalizeExampleValue(ex: any): any {
  if (ex === null || typeof ex !== "object") return parseJsonText(ex);
  if ("structuredValue" in ex) return parseJsonText(ex.structuredValue);
  if ("value" in ex && Object.keys(ex).every(key => EXAMPLE_WRAPPER_KEYS.has(key))) {
    return parseJsonText(ex.value);
  }
  return ex;
}

export function extractTypesMap(json: any): Record<string, any> {
  const map: Record<string, any> = {};
  if (!json) return map;

  const typeEntries = [...(json.types || []), ...(json.schemas || [])];
  for (const entry of typeEntries) {
    if (!entry) continue;
    if (typeof entry === "object") {
      const keys = Object.keys(entry);
      if (keys.length === 1 && typeof entry[keys[0]] === "object") {
        map[keys[0]] = entry[keys[0]];
      } else if (entry.name) {
        map[entry.name] = entry;
      } else {
        Object.assign(map, entry);
      }
    }
  }
  return map;
}

/** First member of a union, ignoring any `|` nested inside parentheses. */
function firstUnionMember(expression: string): string {
  let depth = 0;
  for (let i = 0; i < expression.length; i++) {
    const char = expression[i];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "|" && depth === 0) return expression.slice(0, i).trim();
  }
  return expression.trim();
}

/** `(Cat | Dog)` -> `Cat` */
function unwrapGroup(expression: string): string {
  const member = firstUnionMember(expression);
  return member.startsWith("(") && member.endsWith(")")
    ? unwrapGroup(member.slice(1, -1))
    : member;
}

/** Reduces a type expression to one type name, taking the first variant of any union. */
export function cleanTypeName(rawType: any): { typeName: string; isArray: boolean } {
  const expression = Array.isArray(rawType) ? rawType[0] : rawType;
  if (typeof expression !== "string") return { typeName: "", isArray: false };

  const member = unwrapGroup(expression);
  return member.endsWith("[]")
    ? { typeName: unwrapGroup(member.slice(0, -2)), isArray: true }
    : { typeName: member, isArray: false };
}

export function resolveTypeDefinition(
  typeName: string,
  typesMap: Record<string, any> = {},
  visited = new Set<string>()
): ResolvedTypeDefinition | null {
  if (!typeName || typeof typeName !== "string" || visited.has(typeName)) {
    return null;
  }
  const def = typesMap[typeName];
  if (!def || typeof def !== "object") return null;

  visited.add(typeName);
  return resolveDefinition(typeName, def, typesMap, visited);
}

/** Merges the facets a definition inherits from its parent types. */
function resolveDefinition(
  name: string,
  def: any,
  typesMap: Record<string, any>,
  visited = new Set<string>()
): ResolvedTypeDefinition {
  const resolved: ResolvedTypeDefinition = {
    name,
    type: def.type,
    items: def.items,
    enum: def.enum,
    default: def.default,
    properties: {},
    examples: def.examples ? _.cloneDeep(def.examples) : undefined,
    example: def.example !== undefined ? def.example : undefined,
    structuredExample: def.structuredExample
  };

  const parents = Array.isArray(def.type) ? def.type : [def.type];
  for (const parent of parents) {
    if (parent && typeof parent === "string" && typesMap[parent]) {
      const parentResolved = resolveTypeDefinition(parent, typesMap, new Set(visited));
      if (parentResolved) {
        resolved.properties = { ...parentResolved.properties, ...resolved.properties };
        if (resolved.examples === undefined && parentResolved.examples !== undefined) {
          resolved.examples = _.cloneDeep(parentResolved.examples);
        }
        if (resolved.example === undefined && parentResolved.example !== undefined) {
          resolved.example = parentResolved.example;
          resolved.structuredExample = parentResolved.structuredExample;
        }
      }
    }
  }

  if (def.properties && typeof def.properties === "object") {
    resolved.properties = { ...resolved.properties, ...def.properties };
  }

  return resolved;
}

/** Keeps recursive types finite. Following a type reference costs two levels, nesting costs one. */
const MAX_MOCK_DEPTH = 7;

const TEXT_TYPES = new Set([
  "string",
  "date-only",
  "time-only",
  "datetime-only",
  "datetime",
  "file"
]);
const SCALAR_TYPES = new Set([...TEXT_TYPES, "integer", "number", "boolean", "nil", "null"]);

/** What to produce when a type gives no better hint: for text, and for unknown types. */
interface MockFallback {
  text: string;
  unknown: any;
}

const PAYLOAD_FALLBACK: MockFallback = { text: "", unknown: {} };

function hasProperties(def: any): boolean {
  return Boolean(
    def?.properties && typeof def.properties === "object" && Object.keys(def.properties).length > 0
  );
}

function mockArray(
  def: any,
  itemTypeName: string,
  typesMap: Record<string, any>,
  depth: number
): any[] {
  if (depth > MAX_MOCK_DEPTH) return [];
  // `type: array` names its members in `items`; `Foo[]` names them in the expression itself.
  const rawItems = (Array.isArray(def.items) ? def.items[0] : def.items) ?? itemTypeName;
  if (!rawItems) return [];

  const item = typeof rawItems === "string" ? { type: rawItems } : rawItems;
  const { typeName, isArray } = cleanTypeName(item.type);
  const isBareScalar =
    !isArray &&
    !typesMap[typeName] &&
    !hasProperties(item) &&
    (SCALAR_TYPES.has(typeName.toLowerCase()) || typeName === "any" || typeName === "") &&
    [item.example, item.structuredExample, item.examples, item.default, item.enum].every(
      facet => facet === undefined
    );
  if (isBareScalar) return [];

  return [mockValue(resolveDefinition("", item, typesMap), typesMap, depth, PAYLOAD_FALLBACK)];
}

function mockValue(
  def: ResolvedTypeDefinition,
  typesMap: Record<string, any>,
  depth: number,
  fallback: MockFallback
): any {
  if (def.structuredExample !== undefined) return normalizeExampleValue(def.structuredExample);
  if (def.example !== undefined) return normalizeExampleValue(def.example);
  const [firstExample] = Object.values(def.examples || {});
  if (firstExample !== undefined) return normalizeExampleValue(firstExample);
  if (def.default !== undefined) return def.default;
  if (Array.isArray(def.enum) && def.enum.length > 0) return _.sample(def.enum);

  const { typeName, isArray } = cleanTypeName(def.type);
  if (isArray) return mockArray(def, typeName, typesMap, depth);

  // Declared types win over built-ins, so a type called `File` or `Number` is still honoured.
  const parent = resolveTypeDefinition(typeName, typesMap);
  if (hasProperties(def)) {
    if (depth > MAX_MOCK_DEPTH) return {};
    const obj: Record<string, any> = {};
    for (const [key, prop] of Object.entries(def.properties || {})) {
      obj[key] = mockValueFromProperty(prop, typesMap, depth + (parent ? 2 : 1));
    }
    return obj;
  }
  if (parent) {
    return depth > MAX_MOCK_DEPTH
      ? fallback.unknown
      : mockValue(parent, typesMap, depth + 1, fallback);
  }

  const lower = typeName.toLowerCase();
  if (lower === "array") return mockArray(def, "", typesMap, depth);
  if (lower === "object") return {};
  if (lower === "integer" || lower === "number") return 0;
  if (lower === "boolean") return true;
  if (lower === "nil" || lower === "null") return null;
  if (TEXT_TYPES.has(lower)) return fallback.text;
  return fallback.unknown;
}

export function mockValueFromProperty(
  prop: any,
  typesMap: Record<string, any> = {},
  depth = 0
): any {
  if (!prop) return "";
  const def = typeof prop === "string" ? { type: prop } : prop;
  const name = def.name || "";
  return mockValue(resolveDefinition(name, def, typesMap), typesMap, depth, {
    text: name,
    unknown: name
  });
}

export function mockValueFromResolvedType(
  resolved: ResolvedTypeDefinition,
  typesMap: Record<string, any> = {},
  depth = 0
): any {
  return mockValue(resolved, typesMap, depth, PAYLOAD_FALLBACK);
}

export function extractExamples(
  body: any,
  typesMap: Record<string, any> = {}
): NormalizedExample[] {
  return collectExamples(body, typesMap, new Set());
}

/** `visited` holds the type names already followed, so self-referencing types terminate. */
function collectExamples(
  body: any,
  typesMap: Record<string, any>,
  visited: Set<string>
): NormalizedExample[] {
  if (!body) return [];
  const results: NormalizedExample[] = [];

  // 1. Explicit body.examples (array or object map)
  if (body.examples) {
    if (Array.isArray(body.examples)) {
      for (let i = 0; i < body.examples.length; i++) {
        const ex = body.examples[i];
        const name = ex?.name || `example${i + 1}`;
        results.push({
          name,
          value: normalizeExampleValue(ex)
        });
      }
    } else if (typeof body.examples === "object") {
      for (const [name, ex] of Object.entries(body.examples)) {
        results.push({
          name,
          value: normalizeExampleValue(ex)
        });
      }
    }
  }

  // 2. Explicit body.example or body.structuredExample
  if (
    results.length === 0 &&
    (body.example !== undefined || body.structuredExample !== undefined)
  ) {
    const raw = body.structuredExample !== undefined ? body.structuredExample : body.example;
    results.push({
      // Only the parser's wrapper carries an example name; in a payload `name` is just data.
      name: body.structuredExample?.name || "default",
      value: normalizeExampleValue(raw)
    });
  }

  // 3. Examples from referenced RAML 1.0 type
  if (results.length === 0 && body.type) {
    const { typeName, isArray } = cleanTypeName(body.type);
    const rawItems = Array.isArray(body.items) ? body.items[0] : body.items;
    const itemType = cleanTypeName(rawItems);

    let referenced = typeName;
    let wrap = isArray;
    if (!typesMap[typeName] && itemType.typeName && !itemType.isArray) {
      referenced = itemType.typeName;
      wrap = true;
    }
    if (visited.has(referenced)) return results;

    const resolved = resolveTypeDefinition(referenced, typesMap);
    if (resolved) {
      const next = new Set(visited).add(referenced);
      for (const ex of collectExamples(resolved, typesMap, next)) {
        results.push({ name: ex.name, value: wrap ? [ex.value] : ex.value });
      }
    }
  }

  return results;
}

/** The JSON Schema behind a RAML 0.8 `schema:` body, when it has one. */
function parseJsonSchema(schemaContent: any): any {
  if (typeof schemaContent !== "string") return undefined;
  try {
    const schema = JSON.parse(schemaContent);
    return schema && typeof schema === "object" ? schema : undefined;
  } catch {
    return undefined; // XSD or free text
  }
}

export function generateMockResponse(
  body: any,
  typesMap: Record<string, any> = {}
): any {
  if (!body) return {};

  const schema = hasProperties(body) ? undefined : parseJsonSchema(body.schemaContent);
  const def = schema || body;
  return mockValue(resolveDefinition("", def, typesMap), typesMap, 0, PAYLOAD_FALLBACK);
}

export function ramlResourcesToEndpoints(
  resList?: RamlResource[] | null,
  prefix = ""
): Endpoint[] {
  let endpoints: Endpoint[] = [];
  for (const resource of resList || []) {
    const fullPath = prefix + (resource.relativeUri || "");
    if (resource.methods && resource.methods.length > 0) {
      // osprey-router expects an array of webapi-parser Parameter instances;
      // raml-1-parser emits uriParameters as a plain object map, so only pass
      // through entries that already implement the webapi-parser Parameter shape.
      const parameters = Array.isArray(resource.uriParameters)
        ? resource.uriParameters.filter((p: any) => typeof p?.name?.value === "function")
        : [];
      endpoints.push({
        path: { value: () => fullPath },
        parameters,
        operations: resource.methods.map((methodObj: any): EndpointOperation => {
          let currentMethod = (methodObj.method || "get").toLowerCase();
          const op: EndpointOperation = Object.create(methodObj);
          op.method = { value: () => currentMethod };
          op.withMethod = (newMethod: string) => {
            currentMethod = newMethod;
          };
          return op;
        })
      });
    }
    if (resource.resources) {
      endpoints = endpoints.concat(
        ramlResourcesToEndpoints(resource.resources, fullPath)
      );
    }
  }
  return endpoints;
}

/** Ranks each path segment: 0 literal, 1 partly templated (`{id}.json`), 2 fully templated. */
function pathSpecificity(route: string): string {
  return route
    .split("/")
    .map(segment => (!segment.includes("{") ? "0" : /^\{[^}]*\}$/.test(segment) ? "2" : "1"))
    .join("");
}

/**
 * Sort comparator that puts literal paths ahead of templated ones, so `/users/me` is not swallowed
 * by `/users/{id}`. Paths of equal rank keep their declaration order.
 */
export function compareRoutes(a: string, b: string): number {
  const rankA = pathSpecificity(a);
  const rankB = pathSpecificity(b);
  return rankA < rankB ? -1 : rankA > rankB ? 1 : 0;
}
