/**
 * Maps Figma node tree to our output format with token matching.
 * This is the heavy lifting — deterministic traversal + mapping.
 */

import {
  extractSolidFill,
  matchColor,
  tokenToTextTailwind,
} from "./color-match.ts";
import {
  fontSizeToTailwind,
  fontWeightToTailwind,
  layoutToTailwindHint,
  lineHeightToTailwind,
  paddingToTailwind,
  gapToTailwind,
} from "./tailwind-hints.ts";
import type {
  ColorMatch,
  DesignToken,
  FigmaNode,
  FigmaStyleMeta,
  InspectNodeOutput,
  LayoutInfo,
  TypographyInfo,
  VariantOutput,
} from "./types.ts";

interface MapContext {
  tokens: DesignToken[];
  /** Figma shared styles metadata — maps style ID → { name, styleType } */
  stylesMap: Record<string, FigmaStyleMeta>;
  maxDepth: number;
  currentDepth: number;
  nodesTraversed: number;
  nodesSkipped: number;
  colorUsages: Map<string, { count: number; usage: string }>;
  typographyUsages: Map<string, { font: string; weight: number; size: string; figma_style: string | null; usage: string }>;
  spacingUsages: Map<string, { value: string; usage: string; tailwind: string }>;
}

/**
 * Map a single Figma node to our output format.
 */
export function mapNode(node: FigmaNode, ctx: MapContext): InspectNodeOutput | null {
  ctx.nodesTraversed++;

  if (node.visible === false) return null;

  const output: InspectNodeOutput = {
    name: node.name,
    figma_type: node.type,
    dimensions: node.absoluteBoundingBox
      ? {
          width: Math.round(node.absoluteBoundingBox.width),
          height: Math.round(node.absoluteBoundingBox.height),
        }
      : null,
  };

  // Layout (auto-layout frames)
  if (node.layoutMode && node.layoutMode !== "NONE") {
    const padding = {
      top: node.paddingTop ?? 0,
      right: node.paddingRight ?? 0,
      bottom: node.paddingBottom ?? 0,
      left: node.paddingLeft ?? 0,
    };
    const gap = node.itemSpacing ?? null;

    output.layout = {
      mode: node.layoutMode,
      gap,
      padding,
      align_items: node.counterAxisAlignItems ?? "MIN",
      tailwind_hint: layoutToTailwindHint(
        node.layoutMode,
        node.counterAxisAlignItems ?? "MIN",
        gap,
        padding,
      ),
    };

    // Track spacing
    if (gap != null && gap > 0) {
      const key = `gap-${gap}`;
      const existing = ctx.spacingUsages.get(key);
      if (existing) existing.usage += `, ${node.name}`;
      else ctx.spacingUsages.set(key, { value: `${gap}px`, usage: `gap in ${node.name}`, tailwind: gapToTailwind(gap) });
    }
    const padStr = paddingToTailwind(padding);
    if (padStr) {
      const key = `pad-${padding.top}-${padding.right}-${padding.bottom}-${padding.left}`;
      if (!ctx.spacingUsages.has(key)) {
        ctx.spacingUsages.set(key, { value: `${padding.top}/${padding.right}/${padding.bottom}/${padding.left}`, usage: `padding in ${node.name}`, tailwind: padStr });
      }
    }
  }

  // Fill color
  const fillColor = extractSolidFill(node.fills);
  if (fillColor) {
    output.fill = matchColor(fillColor, ctx.tokens);
    trackColor(output.fill, `fill in ${node.name}`, ctx);
  }

  // Stroke color
  const strokeColor = extractSolidFill(node.strokes);
  if (strokeColor) {
    output.stroke = matchColor(strokeColor, ctx.tokens);
    if (output.stroke.matched_token) {
      output.stroke.tailwind = `border-${output.stroke.matched_token.replace(/^--/, "")}`;
    }
    trackColor(output.stroke, `stroke in ${node.name}`, ctx);
  }

  // Corner radius
  if (node.cornerRadius != null && node.cornerRadius > 0) {
    const radiusPx = `${node.cornerRadius}px`;
    output.corner_radius = {
      value: radiusPx,
      matched_token: null, // Will be resolved by caller if they have radius tokens
      note: null,
    };
  }

  // Typography (TEXT nodes)
  if (node.type === "TEXT" && node.style) {
    const s = node.style;
    const fontSize = `${s.fontSize}px`;
    const lineHeight = s.lineHeightPx ? `${Math.round(s.lineHeightPx)}px` : "auto";
    const letterSpacing = s.letterSpacing ? `${s.letterSpacing}px` : "0px";

    // Resolve Figma shared text style name (e.g. "Body/Large/Semi Bold")
    let figmaStyleName: string | null = null;
    if (node.styles?.text) {
      const styleMeta = ctx.stylesMap[node.styles.text];
      if (styleMeta) {
        figmaStyleName = styleMeta.name;
      }
    }

    output.typography = {
      figma_style: figmaStyleName,
      font_family: s.fontFamily.toLowerCase(),
      font_weight: s.fontWeight,
      font_size: fontSize,
      line_height: lineHeight,
      letter_spacing: letterSpacing,
      tailwind_hint: [
        fontSizeToTailwind(s.fontSize),
        fontWeightToTailwind(s.fontWeight),
        s.lineHeightPx ? lineHeightToTailwind(Math.round(s.lineHeightPx)) : "",
      ]
        .filter(Boolean)
        .join(" "),
    };

    // Override fill tailwind to use text- prefix for text nodes
    if (output.fill?.matched_token) {
      output.fill.tailwind = tokenToTextTailwind(output.fill.matched_token);
    }

    // Track typography
    const typoKey = `${s.fontFamily}-${s.fontWeight}-${s.fontSize}`;
    if (!ctx.typographyUsages.has(typoKey)) {
      ctx.typographyUsages.set(typoKey, {
        font: s.fontFamily.toLowerCase(),
        weight: s.fontWeight,
        size: `${s.fontSize}px/${lineHeight}`,
        figma_style: figmaStyleName,
        usage: node.name,
      });
    }

    if (node.characters) {
      output.text_content = node.characters.length > 100
        ? `${node.characters.slice(0, 100)}...`
        : node.characters;
    }
  }

  // Children (respect depth limit)
  if (node.children && ctx.currentDepth < ctx.maxDepth) {
    const mappedChildren: InspectNodeOutput[] = [];
    for (const child of node.children) {
      const childCtx = Object.assign({}, ctx, { currentDepth: ctx.currentDepth + 1 });
      // Share mutable state — Maps and counters must reference the same objects
      childCtx.colorUsages = ctx.colorUsages;
      childCtx.typographyUsages = ctx.typographyUsages;
      childCtx.spacingUsages = ctx.spacingUsages;
      const mapped = mapNode(child, childCtx);
      // Propagate counters back
      ctx.nodesTraversed = childCtx.nodesTraversed;
      ctx.nodesSkipped = childCtx.nodesSkipped;
      if (mapped) mappedChildren.push(mapped);
    }
    if (mappedChildren.length > 0) {
      output.children = mappedChildren;
    }
  } else if (node.children && ctx.currentDepth >= ctx.maxDepth) {
    ctx.nodesSkipped += countDescendants(node);
  }

  return output;
}

/**
 * Parse variant properties from a component name like "variant=primary, size=lg"
 */
export function parseVariantName(name: string): Record<string, string> {
  const props: Record<string, string> = {};
  const parts = name.split(",").map((s) => s.trim());
  for (const part of parts) {
    const [key, value] = part.split("=").map((s) => s.trim());
    if (key && value) {
      props[key] = value;
    }
  }
  return props;
}

/**
 * Map a COMPONENT_SET's variants.
 */
export function mapVariants(
  node: FigmaNode,
  ctx: MapContext,
): VariantOutput[] {
  if (!node.children) return [];

  return node.children
    .filter((child) => child.type === "COMPONENT" && child.visible !== false)
    .map((child) => ({
      variant_props: parseVariantName(child.name),
      node: mapNode(child, { ...ctx, currentDepth: ctx.currentDepth + 1 })!,
    }))
    .filter((v) => v.node != null);
}

function trackColor(match: ColorMatch, usage: string, ctx: MapContext): void {
  const key = match.matched_token ?? match.figma_rgba;
  const existing = ctx.colorUsages.get(key);
  if (existing) {
    existing.count++;
    existing.usage += `, ${usage}`;
  } else {
    ctx.colorUsages.set(key, { count: 1, usage });
  }
}

function countDescendants(node: FigmaNode): number {
  if (!node.children) return 0;
  let count = node.children.length;
  for (const child of node.children) {
    count += countDescendants(child);
  }
  return count;
}

export function createMapContext(
  tokens: DesignToken[],
  maxDepth: number,
  stylesMap: Record<string, FigmaStyleMeta> = {},
): MapContext {
  return {
    tokens,
    stylesMap,
    maxDepth,
    currentDepth: 0,
    nodesTraversed: 0,
    nodesSkipped: 0,
    colorUsages: new Map(),
    typographyUsages: new Map(),
    spacingUsages: new Map(),
  };
}
