/* ramlizer.config.json: where each RAML file is pulled from. */
import fs from "node:fs";
import path from "node:path";

export const CONFIG_FILE = "ramlizer.config.json";

export interface SpecConfig {
  /** URL the RAML file is pulled from. */
  source: string;
  /** Extra request headers for this spec; they win over the config-wide ones. */
  headers?: Record<string, string>;
}

export interface RamlizerConfig {
  /** Keys are RAML file paths, relative to the config file. */
  specs: Record<string, SpecConfig>;
  headers?: Record<string, string>;
}

export interface LoadedConfig extends RamlizerConfig {
  /** Directory that relative spec paths are resolved against. */
  dir: string;
}

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `${NAME}` is read from the environment, so tokens need not be committed. */
function expand(headers: unknown, where: string): Record<string, string> {
  if (headers === undefined) return {};
  if (!isObject(headers)) throw new Error(`${where}: \`headers\` must be an object of strings.`);
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_all, key) => process.env[key] ?? "")
    ])
  );
}

export function parseConfig(value: unknown, dir: string, where = "config"): LoadedConfig {
  if (!isObject(value) || !isObject(value.specs)) {
    throw new Error(`${where}: expected an object with a \`specs\` object.`);
  }
  const specs: Record<string, SpecConfig> = {};
  for (const [file, spec] of Object.entries<any>(value.specs)) {
    if (!isObject(spec) || typeof spec.source !== "string" || !/^https?:\/\//i.test(spec.source)) {
      throw new Error(`${where}: spec '${file}' needs an http(s) \`source\` URL.`);
    }
    specs[file] = { source: spec.source, headers: expand(spec.headers, where) };
  }
  return { dir, specs, headers: expand(value.headers, where) };
}

export function readConfigFile(file: string): LoadedConfig {
  const absolute = path.resolve(file);
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(absolute, "utf8"));
  } catch (err: any) {
    throw new Error(`Could not read ${absolute}: ${err.message}`);
  }
  return parseConfig(value, path.dirname(absolute), absolute);
}
