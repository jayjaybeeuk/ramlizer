/* Downloads a RAML file from its source and compares it with, or writes it over, the local one. */
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as ramlParser from "raml-1-parser";
import { buildContract, diffContracts } from "./contract";
import { LIVE_STATUS, type LiveResult } from "./live";
import { extractTypesMap } from "./raml";

/** Temporary files end in `.raml`, so folder listings have to skip them. */
export const TEMP_PREFIX = ".pulling-";

const TIMEOUT_MS = 30000;

export interface PullTarget {
  id: string;
  file: string;
  source: string;
  headers: Record<string, string>;
}

/** A source URL safe to show: the admin API has no authentication. */
export function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.username || url.password) url.username = url.password = "";
    for (const key of new Set(url.searchParams.keys())) url.searchParams.set(key, "***");
    return url.toString();
  } catch {
    return "(invalid URL)";
  }
}

/** Errors that leave the mock unable to serve the file. Lint such as a stale example does not. */
const FATAL_CODES = new Set(["YAML_ERROR", "INCLUDE_ERROR"]);

async function analyse(file: string) {
  const api: any = await ramlParser.loadApi(file);
  const json = api.expand(true).toJSON({ serializeMetadata: false });
  const errors: string[] = (api.errors?.() || [])
    .filter((e: any) => !e.isWarning && FATAL_CODES.has(e.code))
    .map((e: any) => String(e.message));
  return { json, errors, contract: buildContract(json, extractTypesMap(json)) };
}

async function download(target: PullTarget): Promise<string> {
  const shown = redactUrl(target.source);
  let response: Response;
  try {
    response = await fetch(target.source, {
      headers: { Accept: "application/raml+yaml, text/yaml;q=0.9, */*;q=0.5", ...target.headers },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (err: any) {
    // fetch's own messages can quote the URL, credentials included.
    throw new Error(`Could not reach ${shown}${err?.cause?.code ? ` (${err.cause.code})` : ""}`);
  }
  if (!response.ok) throw new Error(`${shown} answered ${response.status}`);
  const text = (await response.text()).replace(/^\uFEFF/, "").trim() + "\n";
  if (!/^#%RAML\s+(0\.8|1\.0)\s*?\n/.test(text)) {
    throw new Error(`${shown} did not serve a RAML 0.8 or 1.0 API definition`);
  }
  return text;
}

/** Keeps temporary files apart when a check and a pull of one spec overlap. */
let pulls = 0;

/** With `dryRun` the spec file is left alone and the result says what a pull would change. */
export async function pullFile(target: PullTarget, dryRun: boolean): Promise<LiveResult> {
  const { id, file } = target;
  const current: LiveResult = { id, status: LIVE_STATUS.current, updated: false };
  // Beside the target, so its `!include` paths resolve the same way.
  const tmp = path.join(path.dirname(file), `${TEMP_PREFIX}${process.pid}-${++pulls}-${path.basename(file)}`);
  try {
    const text = await download(target);
    const before = await fs.promises.readFile(file, "utf8").catch(() => undefined);
    if (before === text) return current;

    await fs.promises.writeFile(tmp, text);
    const next = await analyse(tmp);
    const previous = before === undefined ? undefined : await analyse(file).catch(() => undefined);
    // Never replace a working spec with one that is more broken than it.
    if (next.errors.length > (previous?.errors.length ?? 0)) {
      throw new Error(`The live spec does not parse: ${next.errors[0]}`);
    }
    if (previous?.contract.operations.size && !next.contract.operations.size) {
      throw new Error("The live spec declares no endpoints");
    }
    // Comments and formatting are not worth calling out of step.
    if (dryRun && previous && isDeepStrictEqual(previous.json, next.json)) return current;

    const report = previous && diffContracts(previous.contract, next.contract);
    if (!dryRun) await fs.promises.rename(tmp, file);
    return {
      id,
      status: dryRun ? LIVE_STATUS.behind : LIVE_STATUS.current,
      updated: !dryRun,
      ...(report ? { report } : {})
    };
  } catch (err: any) {
    const message = String(err?.message ?? err).split(target.source).join(redactUrl(target.source));
    return { id, status: LIVE_STATUS.failed, updated: false, error: message.split("\n")[0] };
  } finally {
    await fs.promises.rm(tmp, { force: true });
  }
}
