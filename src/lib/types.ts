// ─── Figma API types ───────────────────────────────────────────────

export interface FigmaColor {
  r: number; // 0-1
  g: number;
  b: number;
  a: number;
}

export interface FigmaPaint {
  type: string;
  color?: FigmaColor;
  opacity?: number;
  visible?: boolean;
}

export interface FigmaTypeStyle {
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  lineHeightPx?: number;
  lineHeightPercent?: number;
  letterSpacing?: number;
  textCase?: string;
  textDecoration?: string;
}

export interface FigmaBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  children?: FigmaNode[];

  // Layout
  layoutMode?: "HORIZONTAL" | "VERTICAL" | "NONE";
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  itemSpacing?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  layoutSizingHorizontal?: string;
  layoutSizingVertical?: string;

  // Visual
  fills?: FigmaPaint[];
  strokes?: FigmaPaint[];
  strokeWeight?: number;
  cornerRadius?: number;
  rectangleCornerRadii?: [number, number, number, number];
  effects?: Array<{ type: string; visible?: boolean; color?: FigmaColor; offset?: { x: number; y: number }; radius?: number }>;
  opacity?: number;

  // Dimensions
  absoluteBoundingBox?: FigmaBoundingBox;

  // Text
  style?: FigmaTypeStyle;
  characters?: string;
  /** Style references — maps style type ("text", "fill", "stroke") to style ID */
  styles?: Record<string, string>;

  // Component
  componentProperties?: Record<string, { type: string; value: string; preferredValues?: Array<{ type: string; value: string }> }>;
}

export interface FigmaStyleMeta {
  key: string;
  name: string;          // e.g. "Body/Large/Semi Bold"
  styleType: string;     // "TEXT", "FILL", "STROKE", "EFFECT"
  description?: string;
}

export interface FigmaNodeResult {
  document: FigmaNode;
  /** Style definitions used in this subtree — keyed by style ID */
  styles: Record<string, FigmaStyleMeta>;
}

export interface FigmaFileNodesResponse {
  name: string;
  nodes: Record<string, { document: FigmaNode; components?: Record<string, unknown>; styles?: Record<string, FigmaStyleMeta> }>;
}

// ─── Design Token types ────────────────────────────────────────────

export interface RGBColor {
  r: number; // 0-255
  g: number;
  b: number;
}

export interface DesignToken {
  name: string;        // e.g. "--blue-wave-500"
  rgb: RGBColor;
  semantic?: string;   // e.g. "--primary" if this token is referenced by a semantic var
}

// ─── Shared response envelope (S03E04 pattern) ────────────────────

export type ResponseStatus = "success" | "partial" | "error";

export interface ToolResponse<T = unknown> {
  status: ResponseStatus;
  data: T | null;
  next_action: string | null;
  recovery: string | null;
  diagnostics: Record<string, unknown>;
}

// ─── Mapped output types ───────────────────────────────────────────

export interface ColorMatch {
  figma_rgba: string;
  matched_token: string | null;
  semantic_token: string | null;
  tailwind: string | null;
  confidence: "exact" | "close" | "unmatched";
  delta?: number;
}

export interface TypographyInfo {
  figma_style: string | null;  // e.g. "Body/Large/Semi Bold" from Figma shared text style
  font_family: string;
  font_weight: number;
  font_size: string;
  line_height: string;
  letter_spacing: string;
  tailwind_hint: string;
}

export interface LayoutInfo {
  mode: string;
  gap: number | null;
  padding: { top: number; right: number; bottom: number; left: number };
  align_items: string;
  tailwind_hint: string;
}

export interface InspectNodeOutput {
  name: string;
  figma_type: string;
  dimensions: { width: number; height: number } | null;
  layout?: LayoutInfo;
  fill?: ColorMatch | null;
  stroke?: ColorMatch | null;
  corner_radius?: { value: string; matched_token: string | null; note: string | null };
  typography?: TypographyInfo;
  text_content?: string;
  children?: InspectNodeOutput[];
}

export interface VariantOutput {
  variant_props: Record<string, string>;
  node: InspectNodeOutput;
}

export interface InspectResult {
  name: string;
  figma_type: string;
  figma_url: string;
  variant_count: number;
  variants: VariantOutput[];
  all_tokens_used: {
    colors: Array<{ token: string; semantic: string | null; usage: string }>;
    typography: Array<{ figma_style: string | null; font: string; weight: number; size: string; usage: string }>;
    spacing: Array<{ value: string; usage: string; tailwind: string }>;
  };
}

export interface CompareTokenResult {
  summary: { total_unique_values: number; exact_matches: number; close_matches: number; unmatched: number };
  matched: Array<{ figma_value: string; token: string; semantic: string | null; usage_count: number; confidence: "exact" }>;
  close_matches: Array<{ figma_value: string; closest_token: string; delta: number; usage_count: number; note: string }>;
  unmatched: Array<{ figma_value: string; closest_token: string; delta: number; usage_count: number; nodes_using: string[]; note: string }>;
}
