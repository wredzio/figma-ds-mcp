import { z } from "zod";
import { FigmaApiError, fetchNode, parseFigmaUrl } from "../lib/figma-api.ts";
import { createMapContext, mapNode, mapVariants } from "../lib/node-mapper.ts";
import { parseDesignTokens } from "../lib/token-parser.ts";
import type { InspectResult, ToolResponse } from "../lib/types.ts";

export const inspectInputSchema = z.object({
  url: z
    .string()
    .describe(
      "Figma component URL. Accepts full URL (https://figma.com/design/FILE_KEY/...?node-id=1234-5678) or node ID if file_key was provided before. Both '1234-5678' and '1234:5678' node ID formats are auto-resolved.",
    ),
  css_path: z
    .string()
    .describe(
      "Absolute path to CSS file containing design tokens (CSS custom properties defined in :root). Example: /Users/user/project/designs/src/index.css. Look for index.css or globals.css in the current project's source directory.",
    ),
  detail_level: z
    .enum(["full", "structure", "tokens_only"])
    .optional()
    .default("full")
    .describe(
      "'full': complete hierarchy + all properties + token mapping. 'structure': names, types, and hierarchy only (fast overview). 'tokens_only': only colors, typography, and spacing with token mappings.",
    ),
  max_depth: z
    .number()
    .optional()
    .default(5)
    .describe(
      "Maximum depth for child traversal. When exceeded, result is marked as truncated with count of skipped nodes. Increase for deeply nested components.",
    ),
  include_variants: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "Expand all variants of a COMPONENT_SET. When false, returns only the first (default) variant.",
    ),
});

export type InspectInput = z.infer<typeof inspectInputSchema>;

export async function handleInspect(args: InspectInput): Promise<ToolResponse<InspectResult>> {
  const figmaToken = process.env.FIGMA_TOKEN;
  if (!figmaToken) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery:
        "FIGMA_TOKEN environment variable is not set. Set it in the MCP server config: { \"env\": { \"FIGMA_TOKEN\": \"figd_...\" } }",
      diagnostics: { error_code: "MISSING_TOKEN" },
    };
  }

  // Resolve CSS path
  const cssPath = args.css_path ?? process.env.DESIGN_SYSTEM_CSS_PATH;
  if (!cssPath) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery:
        "No CSS path provided. Either pass css_path parameter or set DESIGN_SYSTEM_CSS_PATH env var pointing to your design tokens CSS file (e.g. /path/to/designs/src/index.css).",
      diagnostics: { error_code: "MISSING_CSS_PATH" },
    };
  }

  // Parse URL
  const parsed = parseFigmaUrl(args.url);
  if (!parsed || !parsed.nodeId) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery: `Cannot parse Figma URL: "${args.url}". Expected format: https://figma.com/design/FILE_KEY/Title?node-id=1234-5678`,
      diagnostics: { error_code: "INVALID_URL", provided: args.url },
    };
  }

  // Load tokens
  let tokens;
  try {
    tokens = await parseDesignTokens(cssPath);
  } catch (err) {
    return {
      status: "error",
      data: null,
      next_action: null,
      recovery: (err as Error).message,
      diagnostics: { error_code: "CSS_PARSE_ERROR", css_path: cssPath },
    };
  }

  // Fetch from Figma
  let nodeResult;
  try {
    nodeResult = await fetchNode(figmaToken, parsed.fileKey, parsed.nodeId);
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

  const rootNode = nodeResult.document;

  // Map the node — pass styles metadata for text style name resolution
  const ctx = createMapContext(tokens, args.max_depth, nodeResult.styles);
  const isComponentSet = rootNode.type === "COMPONENT_SET";

  let variants;
  if (isComponentSet && args.include_variants) {
    variants = mapVariants(rootNode, ctx);
  } else if (isComponentSet && !args.include_variants) {
    // Only first variant
    const first = rootNode.children?.find((c) => c.type === "COMPONENT");
    variants = first
      ? [{ variant_props: {}, node: mapNode(first, { ...ctx, currentDepth: 1 })! }]
      : [];
  } else {
    // Single component/frame
    variants = [{ variant_props: {}, node: mapNode(rootNode, ctx)! }];
  }

  // Build token summary
  const colorSummary = Array.from(ctx.colorUsages.entries())
    .filter(([key]) => key.startsWith("--"))
    .map(([token, info]) => ({
      token,
      semantic: tokens.find((t) => t.name === token)?.semantic ?? null,
      usage: info.usage,
    }));

  const typoSummary = Array.from(ctx.typographyUsages.values());
  const spacingSummary = Array.from(ctx.spacingUsages.values());

  const figmaUrl = `https://www.figma.com/design/${parsed.fileKey}?node-id=${parsed.nodeId}`;

  const data: InspectResult = {
    name: rootNode.name,
    figma_type: rootNode.type,
    figma_url: figmaUrl,
    variant_count: variants.length,
    variants,
    all_tokens_used: {
      colors: colorSummary,
      typography: typoSummary,
      spacing: spacingSummary,
    },
  };

  // Strip details based on detail_level
  if (args.detail_level === "structure") {
    stripToStructure(data);
  } else if (args.detail_level === "tokens_only") {
    data.variants = []; // Drop full hierarchy
  }

  // Build next_action hint
  const unmatchedColors = Array.from(ctx.colorUsages.entries()).filter(
    ([key]) => !key.startsWith("--"),
  ).length;

  let nextAction = "";
  if (isComponentSet && variants.length > 1) {
    nextAction += `Component set with ${variants.length} variants. `;
  }
  if (unmatchedColors > 0) {
    nextAction += `${unmatchedColors} color(s) have no exact token match — use compare_tokens to analyze gaps. `;
  } else {
    nextAction += "All colors map to existing design tokens. ";
  }
  nextAction += "Ready for implementation.";

  const isTruncated = ctx.nodesSkipped > 0;

  return {
    status: isTruncated ? "partial" : "success",
    data,
    next_action: nextAction,
    recovery: isTruncated
      ? `Traversal truncated at depth ${args.max_depth}. ${ctx.nodesSkipped} nodes skipped. Call inspect again with max_depth=${args.max_depth + 3} to see deeper levels.`
      : null,
    diagnostics: {
      api_calls: 1,
      nodes_traversed: ctx.nodesTraversed,
      nodes_skipped: ctx.nodesSkipped,
      tokens_loaded: tokens.length,
      tokens_matched: colorSummary.length,
      tokens_unmatched: unmatchedColors,
      truncated: isTruncated,
    },
  };
}

/**
 * Strip variant data down to structure only (names + types + hierarchy).
 */
function stripToStructure(data: InspectResult): void {
  for (const variant of data.variants) {
    stripNodeToStructure(variant.node);
  }
  data.all_tokens_used = { colors: [], typography: [], spacing: [] };
}

function stripNodeToStructure(node: any): void {
  delete node.fill;
  delete node.stroke;
  delete node.typography;
  delete node.corner_radius;
  delete node.text_content;
  if (node.layout) {
    delete node.layout.tailwind_hint;
  }
  if (node.children) {
    for (const child of node.children) {
      stripNodeToStructure(child);
    }
  }
}
