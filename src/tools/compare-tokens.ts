import { z } from "zod";
import { FigmaApiError, fetchNode, parseFigmaUrl } from "../lib/figma-api.ts";
import { extractSolidFill, figmaToRgb, colorDelta, rgbToString } from "../lib/color-match.ts";
import { parseDesignTokens } from "../lib/token-parser.ts";
import type { CompareTokenResult, DesignToken, FigmaNode, ToolResponse, RGBColor } from "../lib/types.ts";

export const compareTokensInputSchema = z.object({
  url: z
    .string()
    .describe(
      "Figma URL to a page, frame, or component to scan. All descendant nodes will be analyzed for token usage.",
    ),
  css_path: z
    .string()
    .describe(
      "Absolute path to CSS file containing design tokens (CSS custom properties defined in :root). Example: /Users/user/project/designs/src/index.css. Look for index.css or globals.css in the current project's source directory.",
    ),
  scope: z
    .enum(["colors", "typography", "spacing", "all"])
    .optional()
    .default("all")
    .describe(
      "'colors': only compare fill and stroke colors. 'typography': only font properties. 'spacing': only padding and gap values. 'all': everything.",
    ),
  threshold: z
    .number()
    .optional()
    .default(10)
    .describe(
      "Maximum RGB delta for a color to be considered a 'close match'. Above this → unmatched. Default 10.",
    ),
});

export type CompareTokensInput = z.infer<typeof compareTokensInputSchema>;

interface ColorEntry {
  rgb: RGBColor;
  rgbString: string;
  count: number;
  nodes: string[];
}

export async function handleCompareTokens(
  args: CompareTokensInput,
): Promise<ToolResponse<CompareTokenResult>> {
  const figmaToken = process.env.FIGMA_TOKEN;
  if (!figmaToken) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery:
        "FIGMA_TOKEN environment variable is not set. Set it in the MCP server config.",
      diagnostics: { error_code: "MISSING_TOKEN" },
    };
  }

  const cssPath = args.css_path ?? process.env.DESIGN_SYSTEM_CSS_PATH;
  if (!cssPath) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery:
        "No CSS path provided. Pass css_path parameter or set DESIGN_SYSTEM_CSS_PATH env var.",
      diagnostics: { error_code: "MISSING_CSS_PATH" },
    };
  }

  const parsed = parseFigmaUrl(args.url);
  if (!parsed || !parsed.nodeId) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery: `Cannot parse Figma URL: "${args.url}". Expected format: https://figma.com/design/FILE_KEY/Title?node-id=1234-5678`,
      diagnostics: { error_code: "INVALID_URL" },
    };
  }

  let tokens: DesignToken[];
  try {
    tokens = await parseDesignTokens(cssPath);
  } catch (err) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery: (err as Error).message,
      diagnostics: { error_code: "CSS_PARSE_ERROR" },
    };
  }

  let rootNode: FigmaNode;
  try {
    const nodeResult = await fetchNode(figmaToken, parsed.fileKey, parsed.nodeId);
    rootNode = nodeResult.document;
  } catch (err) {
    if (err instanceof FigmaApiError) {
      return {
        status: "error",
        data: null,
        next_action: null,
        recovery: err.message,
        diagnostics: { error_code: "FIGMA_API_ERROR", status_code: err.statusCode },
      };
    }
    throw err;
  }

  // Scan all nodes and collect unique colors
  const uniqueColors = new Map<string, ColorEntry>();
  let nodesScanned = 0;

  function scanNode(node: FigmaNode): void {
    if (node.visible === false) return;
    nodesScanned++;

    if (args.scope === "colors" || args.scope === "all") {
      // Fills
      const fillColor = extractSolidFill(node.fills);
      if (fillColor) {
        const rgb = figmaToRgb(fillColor);
        const key = rgbToString(rgb);
        const existing = uniqueColors.get(key);
        if (existing) {
          existing.count++;
          if (existing.nodes.length < 5) existing.nodes.push(node.name);
        } else {
          uniqueColors.set(key, { rgb, rgbString: key, count: 1, nodes: [node.name] });
        }
      }

      // Strokes
      const strokeColor = extractSolidFill(node.strokes);
      if (strokeColor) {
        const rgb = figmaToRgb(strokeColor);
        const key = rgbToString(rgb);
        const existing = uniqueColors.get(key);
        if (existing) {
          existing.count++;
        } else {
          uniqueColors.set(key, { rgb, rgbString: key, count: 1, nodes: [node.name] });
        }
      }
    }

    // Recurse
    if (node.children) {
      for (const child of node.children) {
        scanNode(child);
      }
    }
  }

  scanNode(rootNode);

  // Match each unique color against tokens
  const matched: CompareTokenResult["matched"] = [];
  const closeMatches: CompareTokenResult["close_matches"] = [];
  const unmatched: CompareTokenResult["unmatched"] = [];

  for (const [, entry] of uniqueColors) {
    // Find best match
    let bestToken: DesignToken | null = null;
    let bestDelta = Infinity;

    for (const token of tokens) {
      const d = colorDelta(entry.rgb, token.rgb);
      if (d < bestDelta) {
        bestDelta = d;
        bestToken = token;
      }
    }

    if (!bestToken) {
      unmatched.push({
        figma_value: `rgb(${entry.rgb.r},${entry.rgb.g},${entry.rgb.b})`,
        closest_token: "none",
        delta: Infinity,
        usage_count: entry.count,
        nodes_using: entry.nodes,
        note: "No tokens loaded from CSS",
      });
      continue;
    }

    if (bestDelta < 1) {
      matched.push({
        figma_value: `rgb(${entry.rgb.r},${entry.rgb.g},${entry.rgb.b})`,
        token: bestToken.name,
        semantic: bestToken.semantic ?? null,
        usage_count: entry.count,
        confidence: "exact",
      });
    } else if (bestDelta <= args.threshold) {
      closeMatches.push({
        figma_value: `rgb(${entry.rgb.r},${entry.rgb.g},${entry.rgb.b})`,
        closest_token: bestToken.name,
        delta: Math.round(bestDelta),
        usage_count: entry.count,
        note: `Likely the same color with slight deviation in Figma. Closest: ${bestToken.name} (${bestToken.rgb.r} ${bestToken.rgb.g} ${bestToken.rgb.b})`,
      });
    } else {
      unmatched.push({
        figma_value: `rgb(${entry.rgb.r},${entry.rgb.g},${entry.rgb.b})`,
        closest_token: `${bestToken.name} (${bestToken.rgb.r} ${bestToken.rgb.g} ${bestToken.rgb.b})`,
        delta: Math.round(bestDelta),
        usage_count: entry.count,
        nodes_using: entry.nodes,
        note: `No match in index.css. Consider adding a new token or replacing with ${bestToken.name} in Figma.`,
      });
    }
  }

  const data: CompareTokenResult = {
    summary: {
      total_unique_values: uniqueColors.size,
      exact_matches: matched.length,
      close_matches: closeMatches.length,
      unmatched: unmatched.length,
    },
    matched,
    close_matches: closeMatches,
    unmatched,
  };

  // Build next_action
  let nextAction = "";
  if (unmatched.length === 0 && closeMatches.length === 0) {
    nextAction = "All Figma colors map exactly to existing design tokens. No action needed.";
  } else if (unmatched.length > 0) {
    nextAction = `${unmatched.length} color(s) have no token in index.css. Options: (1) add new tokens to index.css, (2) update Figma values to match nearest existing token. Use inspect on specific components to see details.`;
  } else {
    nextAction = `${closeMatches.length} close match(es) found — likely rounding differences in Figma. Consider snapping them to exact token values.`;
  }

  return {
    status: "success",
    data,
    next_action: nextAction,
    recovery: null,
    diagnostics: {
      api_calls: 1,
      nodes_scanned: nodesScanned,
      unique_colors: uniqueColors.size,
      tokens_loaded: tokens.length,
      scope: args.scope,
      threshold: args.threshold,
    },
  };
}
