import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { DesignToken, RGBColor } from "./types.ts";

/**
 * Read a CSS file and recursively resolve @import statements.
 *
 * Handles:
 *   @import "./colors.css";
 *   @import './typography.css' layer(base);
 *   @import url("./spacing.css") screen and (max-width: 600px);
 */
async function readCssWithImports(
  cssPath: string,
  visited = new Set<string>(),
): Promise<string> {
  const absolutePath = resolve(cssPath);

  if (visited.has(absolutePath)) return "";
  visited.add(absolutePath);

  let css: string;
  try {
    css = await readFile(absolutePath, "utf-8");
  } catch (err) {
    throw new Error(
      `Cannot read CSS file at "${absolutePath}". Verify the path exists. Error: ${(err as Error).message}`,
    );
  }

  const dir = dirname(absolutePath);
  // Allow any content (layer(...), media queries, etc.) between the quoted path and the terminating `;`.
  const importRegex = /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?[^;]*;/g;
  let match: RegExpExecArray | null;
  const imports: string[] = [];

  while ((match = importRegex.exec(css)) !== null) {
    const importPath = match[1];
    if (importPath.startsWith(".") || importPath.startsWith("/")) {
      const resolvedPath = resolve(dir, importPath);
      try {
        const importedCss = await readCssWithImports(resolvedPath, visited);
        imports.push(importedCss);
      } catch {
        // Silently skip unresolvable imports (e.g. tailwindcss plugin imports)
      }
    }
  }

  return imports.join("\n") + "\n" + css;
}

/**
 * Parse a CSS color value into RGB. Returns null if the value is not a color.
 *
 * Supported formats:
 *   "64 90 233"                   — Tailwind v4 / shadcn space-separated
 *   "rgb(64, 90, 233)"            — legacy rgb()
 *   "rgba(64, 90, 233, 1)"        — legacy rgba() (alpha ignored)
 *   "rgb(64 90 233 / 50%)"        — modern slash syntax (alpha ignored)
 *   "#405ae9"                     — 6-digit hex
 *   "#f0a"                        — 3-digit hex
 */
function parseColorValue(value: string): RGBColor | null {
  const trimmed = value.trim();

  // Hex: #rrggbb or #rgb
  const hexLong = trimmed.match(/^#([0-9a-fA-F]{6})$/);
  if (hexLong) {
    const h = hexLong[1];
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
    };
  }
  const hexShort = trimmed.match(/^#([0-9a-fA-F]{3})$/);
  if (hexShort) {
    const h = hexShort[1];
    return {
      r: parseInt(h[0] + h[0], 16),
      g: parseInt(h[1] + h[1], 16),
      b: parseInt(h[2] + h[2], 16),
    };
  }

  // rgb() / rgba() with comma or space separators
  const rgbFn = trimmed.match(
    /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)(?:\s*[,/]\s*[\d.%]+)?\s*\)$/,
  );
  if (rgbFn) {
    return {
      r: parseInt(rgbFn[1], 10),
      g: parseInt(rgbFn[2], 10),
      b: parseInt(rgbFn[3], 10),
    };
  }

  // Space-separated "R G B"
  const spaceRgb = trimmed.match(/^(\d+)\s+(\d+)\s+(\d+)$/);
  if (spaceRgb) {
    return {
      r: parseInt(spaceRgb[1], 10),
      g: parseInt(spaceRgb[2], 10),
      b: parseInt(spaceRgb[3], 10),
    };
  }

  return null;
}

/**
 * Extract all `--name: value;` pairs from every block matching the given opener.
 * Uses brace counting so nested braces (e.g. `@theme { :root { } }`) don't break parsing.
 */
function extractVarsFromBlocks(css: string, opener: RegExp): Map<string, string> {
  const vars = new Map<string, string>();
  const openerGlobal = new RegExp(opener.source, opener.flags.includes("g") ? opener.flags : opener.flags + "g");

  let match: RegExpExecArray | null;
  while ((match = openerGlobal.exec(css)) !== null) {
    const braceStart = css.indexOf("{", openerGlobal.lastIndex - 1);
    if (braceStart === -1) continue;

    let depth = 1;
    let i = braceStart + 1;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    const blockContent = css.slice(braceStart + 1, i - 1);

    const varRegex = /--([a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
    let v: RegExpExecArray | null;
    while ((v = varRegex.exec(blockContent)) !== null) {
      vars.set(`--${v[1]}`, v[2].trim());
    }
  }

  return vars;
}

/**
 * Resolve a `var(--x)` reference chain to its final raw value.
 * Returns null if the chain loops, dead-ends, or exceeds max depth.
 */
function resolveVarChain(
  startValue: string,
  rawVars: ReadonlyMap<string, string>,
  maxDepth = 10,
): string | null {
  let value = startValue.trim();
  const seen = new Set<string>();

  for (let i = 0; i < maxDepth; i++) {
    const varRef = value.match(/^var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*[^)]*)?\s*\)$/);
    if (!varRef) return value;

    const targetName = varRef[1];
    if (seen.has(targetName)) return null;
    seen.add(targetName);

    const next = rawVars.get(targetName);
    if (next === undefined) return null;
    value = next.trim();
  }

  return null;
}

/**
 * Parse a CSS file and extract all custom properties with RGB values.
 * Recursively follows @import statements and scans both `:root { }` and `@theme { }` blocks.
 */
export async function parseDesignTokens(cssPath: string): Promise<DesignToken[]> {
  const css = await readCssWithImports(cssPath);

  // Step 1: Collect all `--name: value` pairs from :root and @theme blocks.
  const rootVars = extractVarsFromBlocks(css, /:root\s*(?=\{)/g);
  const themeVars = extractVarsFromBlocks(css, /@theme\s*(?=\{)/g);
  const rawVars = new Map<string, string>([...rootVars, ...themeVars]);

  if (rawVars.size === 0) {
    throw new Error(
      `No CSS custom properties found in :root or @theme blocks across "${cssPath}" and its imports. Design tokens must be defined as --name: value in :root { } or @theme { }.`,
    );
  }

  // Step 2: For each var, resolve its terminal value (chasing var() chains) and try to parse as color.
  const directTokens = new Map<string, RGBColor>();
  const aliases = new Map<string, string>(); // alias name → resolved terminal raw-token name (if known)

  for (const [name, value] of rawVars) {
    const resolved = resolveVarChain(value, rawVars);
    if (resolved === null) continue;

    const rgb = parseColorValue(resolved);
    if (rgb) {
      directTokens.set(name, rgb);

      // If this var was an alias (var() reference), remember which raw token it pointed to.
      const topLevelRef = value.trim().match(/^var\(\s*(--[a-zA-Z0-9_-]+)/);
      if (topLevelRef) {
        aliases.set(name, topLevelRef[1]);
      }
    }
  }

  // Step 3: Build reverse semantic lookup — for each raw token, which semantic name(s) point to it.
  const semanticMap = new Map<string, string>();
  for (const [aliasName, targetName] of aliases) {
    if (!semanticMap.has(targetName)) {
      semanticMap.set(targetName, aliasName);
    }
  }

  // Step 4: Build final token list. Aliases appear as separate tokens so matching can report either name.
  const tokens: DesignToken[] = [];
  for (const [name, rgb] of directTokens) {
    const isAlias = aliases.has(name);
    tokens.push({
      name,
      rgb,
      semantic: isAlias ? undefined : semanticMap.get(name),
    });
  }

  return tokens;
}
