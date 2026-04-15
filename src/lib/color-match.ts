import type { ColorMatch, DesignToken, FigmaColor, FigmaPaint, RGBColor } from "./types.ts";

/**
 * Convert Figma's 0-1 color to 0-255 RGB.
 */
export function figmaToRgb(color: FigmaColor): RGBColor {
  return {
    r: Math.round(color.r * 255),
    g: Math.round(color.g * 255),
    b: Math.round(color.b * 255),
  };
}

/**
 * Euclidean distance between two RGB colors.
 */
export function colorDelta(a: RGBColor, b: RGBColor): number {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

/**
 * Format RGB as string: "64 90 233"
 */
export function rgbToString(rgb: RGBColor): string {
  return `${rgb.r} ${rgb.g} ${rgb.b}`;
}

/**
 * Find the best matching token for a Figma color.
 */
export function matchColor(
  figmaColor: FigmaColor,
  tokens: DesignToken[],
  threshold = 10,
): ColorMatch {
  const rgb = figmaToRgb(figmaColor);
  const rgbaStr = `${rgb.r} ${rgb.g} ${rgb.b} ${figmaColor.a}`;

  let bestMatch: DesignToken | null = null;
  let bestDelta = Infinity;

  for (const token of tokens) {
    const d = colorDelta(rgb, token.rgb);
    if (d < bestDelta) {
      bestDelta = d;
      bestMatch = token;
    }
  }

  if (!bestMatch) {
    return {
      figma_rgba: rgbaStr,
      matched_token: null,
      semantic_token: null,
      tailwind: null,
      confidence: "unmatched",
    };
  }

  // Exact match (delta < 1 accounts for rounding)
  if (bestDelta < 1) {
    return {
      figma_rgba: rgbaStr,
      matched_token: bestMatch.name,
      semantic_token: bestMatch.semantic ?? null,
      tailwind: tokenToTailwind(bestMatch.name, "bg"),
      confidence: "exact",
    };
  }

  // Close match
  if (bestDelta <= threshold) {
    return {
      figma_rgba: rgbaStr,
      matched_token: bestMatch.name,
      semantic_token: bestMatch.semantic ?? null,
      tailwind: tokenToTailwind(bestMatch.name, "bg"),
      confidence: "close",
      delta: Math.round(bestDelta),
    };
  }

  // Unmatched
  return {
    figma_rgba: rgbaStr,
    matched_token: null,
    semantic_token: null,
    tailwind: null,
    confidence: "unmatched",
    delta: Math.round(bestDelta),
  };
}

/**
 * Extract the first visible solid fill color from Figma paints.
 */
export function extractSolidFill(fills?: FigmaPaint[]): FigmaColor | null {
  if (!fills) return null;
  for (const fill of fills) {
    if (fill.type === "SOLID" && fill.visible !== false && fill.color) {
      return fill.color;
    }
  }
  return null;
}

/**
 * Convert a CSS token name to a Tailwind class hint.
 * --blue-wave-500 → "bg-blue-wave-500"
 * --primary → "bg-primary"
 */
function tokenToTailwind(tokenName: string, prefix: string): string {
  const name = tokenName.replace(/^--/, "");
  return `${prefix}-${name}`;
}

/**
 * Generate tailwind text color hint from a token.
 */
export function tokenToTextTailwind(tokenName: string): string {
  return tokenToTailwind(tokenName, "text");
}
