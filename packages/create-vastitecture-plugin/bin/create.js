#!/usr/bin/env node
// Scaffold a Vastitecture plugin folder. No dependencies, no build step: the result is plain ES modules
// you can drop into ~/.vastitecture/plugins or <workspace>/.vastitecture/plugins.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const TEMPLATES = ["notation", "importer", "exporter", "validator", "connector"];
const here = dirname(fileURLToPath(import.meta.url));

function usage(code = 0) {
  console.log(`Usage: create-vastitecture-plugin <folder> [--template ${TEMPLATES.join("|")}] [--id my.plugin] [--name "My plugin"]

Creates a plugin folder with plugin.json, index.js and a README.
Templates:
  notation   a new notation pack: element types, relationships, viewpoints, validity rules (default)
  importer   reads a file format into a reviewable model patch
  exporter   writes the model or one view to a file format
  validator  adds checks to the problems panel
  connector  discovers a draft model from files or an API (declares network permission)`);
  process.exit(code);
}

export function scaffold(dir, opts = {}) {
  const template = opts.template ?? "notation";
  if (!TEMPLATES.includes(template)) throw new Error(`Unknown template "${template}". Choose one of: ${TEMPLATES.join(", ")}`);
  // The same rule as the app's own manifest check, so the result always loads.
  if (opts.id !== undefined && !/^[a-z0-9][a-z0-9._-]*$/.test(opts.id)) throw new Error(`"${opts.id}" is not a plugin id: use lowercase letters, digits, dots, dashes or underscores`);
  const slug = basename(resolve(dir)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "my-plugin";
  const id = opts.id ?? `local.${slug}`;
  const name = opts.name ?? slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const ns = slug.replace(/-/g, "").slice(0, 16) || "custom";
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} already exists and is not empty`);
  mkdirSync(dir, { recursive: true });
  const values = { __ID__: id, __NAME__: name, __NS__: ns, __SLUG__: slug };
  // In plugin.json and index.js the values stand inside double quotes, so they are written escaped.
  const fill = (text, write = (v) => JSON.stringify(v).slice(1, -1)) => text.replace(/__(ID|NAME|NS|SLUG)__/g, (key) => write(values[key]));
  for (const file of ["plugin.json", "index.js"]) writeFileSync(join(dir, file), fill(readFileSync(join(here, "..", "templates", template, file), "utf8")));
  writeFileSync(join(dir, "README.md"), fill(readFileSync(join(here, "..", "templates", "README.md"), "utf8"), (v) => v));
  return { dir, id, name, template };
}

/** Started as a program, also through the link npm and npx put in node_modules/.bin. */
function isMain() {
  try {
    return !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMain()) {
  const args = process.argv.slice(2);
  if (!args.length || args.includes("-h") || args.includes("--help")) usage(args.length ? 0 : 1);
  const opt = (k) => {
    const i = args.indexOf(k);
    if (i < 0) return undefined;
    const value = args.splice(i, 2)[1];
    if (value !== undefined && !value.startsWith("--")) return value;
    console.error(`${k} needs a value`);
    return usage(1);
  };
  const template = opt("--template"), id = opt("--id"), name = opt("--name");
  if (!args.length || args[0].startsWith("-")) usage(1);
  try {
    const r = scaffold(args[0], { template, id, name });
    console.log(`Created ${r.template} plugin "${r.name}" (${r.id}) in ${r.dir}

Next:
  1. Edit ${join(r.dir, "index.js")}
  2. Copy the folder to ~/.vastitecture/plugins/ (or your workspace's .vastitecture/plugins/)
  3. In Vastitecture open Plugins and press "Rescan plugin folders" (or turn on developer mode to hot-reload)`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
