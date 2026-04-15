import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { inspectInputSchema, handleInspect } from "./tools/inspect.ts";
import { compareTokensInputSchema, handleCompareTokens } from "./tools/compare-tokens.ts";

const server = new McpServer(
  {
    name: "figma-ds-mcp",
    version: "1.0.0",
  },
  {
    instructions: [
      "Figma Design System MCP — inspects Figma components and maps visual properties to local design tokens.",
      "",
      "Available tools:",
      "",
      "1. inspect — Deep inspection of a Figma component. Returns full hierarchy, layout, colors, typography,",
      "   spacing, and border-radius, all mapped to design tokens from the project's CSS file. Supports",
      "   COMPONENT_SET variant expansion, detail level control, and depth limiting. Use this before implementing",
      "   a component to understand its complete specification.",
      "",
      "2. compare_tokens — Scans a Figma page/frame and compares all visual values against the local design",
      "   token system. Reports exact matches, close matches, and gaps. Use this to verify design-code consistency",
      "   or before adding new components to identify missing tokens.",
      "",
      "Both tools require a Figma URL and a path to the CSS file with design tokens (or DESIGN_SYSTEM_CSS_PATH env).",
      "All responses follow a shared envelope: { status, data, next_action, recovery, diagnostics }.",
    ].join("\n"),
  },
);

// ─── Tool: inspect ─────────────────────────────────────────────────

server.tool(
  "inspect",
  "Fetch and analyze a Figma component, mapping all visual properties (colors, typography, spacing, layout, border-radius) to local design tokens from CSS. Accepts a Figma URL — auto-resolves file key and node ID. Returns component hierarchy with token matches, variant breakdown for COMPONENT_SETs, and Tailwind CSS hints. Use detail_level to control output depth: 'full' for implementation, 'structure' for quick overview, 'tokens_only' for design audit.",
  inspectInputSchema.shape,
  async (args) => {
    const parsed = inspectInputSchema.parse(args);
    const result = await handleInspect(parsed);

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
      isError: result.status === "error",
    };
  },
);

// ─── Tool: compare_tokens ──────────────────────────────────────────

server.tool(
  "compare_tokens",
  "Scan a Figma page or frame and compare all visual values (colors, typography, spacing) against the local design token system in CSS. Reports exact matches, close matches (within threshold), and unmatched values with the nearest available token and delta. Use to verify design-code consistency, identify missing tokens before implementation, or audit Figma files for off-system values.",
  compareTokensInputSchema.shape,
  async (args) => {
    const parsed = compareTokensInputSchema.parse(args);
    const result = await handleCompareTokens(parsed);

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
      isError: result.status === "error",
    };
  },
);

// ─── Start STDIO transport ─────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("figma-ds-mcp started (STDIO)");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
