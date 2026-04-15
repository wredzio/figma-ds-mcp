/**
 * Generate Tailwind CSS hints from Figma property values.
 */

const SPACING_MAP: Record<number, string> = {
  0: "0",
  1: "px",
  2: "0.5",
  4: "1",
  6: "1.5",
  8: "2",
  10: "2.5",
  12: "3",
  14: "3.5",
  16: "4",
  20: "5",
  24: "6",
  28: "7",
  32: "8",
  36: "9",
  40: "10",
  44: "11",
  48: "12",
  56: "14",
  64: "16",
  80: "20",
  96: "24",
};

const FONT_SIZE_MAP: Record<number, string> = {
  10: "text-[10px]",
  11: "text-[11px]",
  12: "text-xs",
  14: "text-sm",
  16: "text-base",
  18: "text-lg",
  20: "text-xl",
  24: "text-2xl",
  30: "text-3xl",
  36: "text-4xl",
  48: "text-5xl",
  60: "text-6xl",
};

const FONT_WEIGHT_MAP: Record<number, string> = {
  100: "font-thin",
  200: "font-extralight",
  300: "font-light",
  400: "font-normal",
  500: "font-medium",
  600: "font-semibold",
  700: "font-bold",
  800: "font-extrabold",
  900: "font-black",
};

const LINE_HEIGHT_MAP: Record<number, string> = {
  12: "leading-3",
  16: "leading-4",
  20: "leading-5",
  24: "leading-6",
  28: "leading-7",
  32: "leading-8",
  36: "leading-9",
  40: "leading-10",
};

function spacingToTailwind(px: number, prefix: string): string {
  const tw = SPACING_MAP[px];
  return tw ? `${prefix}-${tw}` : `${prefix}-[${px}px]`;
}

export function gapToTailwind(px: number): string {
  return spacingToTailwind(px, "gap");
}

export function paddingToTailwind(padding: {
  top: number;
  right: number;
  bottom: number;
  left: number;
}): string {
  const { top, right, bottom, left } = padding;
  const parts: string[] = [];

  // Symmetric shortcuts
  if (top === bottom && left === right) {
    if (top === left) {
      parts.push(spacingToTailwind(top, "p"));
    } else {
      parts.push(spacingToTailwind(left, "px"));
      parts.push(spacingToTailwind(top, "py"));
    }
  } else {
    if (top > 0) parts.push(spacingToTailwind(top, "pt"));
    if (right > 0) parts.push(spacingToTailwind(right, "pr"));
    if (bottom > 0) parts.push(spacingToTailwind(bottom, "pb"));
    if (left > 0) parts.push(spacingToTailwind(left, "pl"));
  }

  return parts.join(" ");
}

export function fontSizeToTailwind(px: number): string {
  return FONT_SIZE_MAP[px] ?? `text-[${px}px]`;
}

export function fontWeightToTailwind(weight: number): string {
  return FONT_WEIGHT_MAP[weight] ?? `font-[${weight}]`;
}

export function lineHeightToTailwind(px: number): string {
  return LINE_HEIGHT_MAP[px] ?? `leading-[${px}px]`;
}

/**
 * Build layout tailwind hint for a flex container.
 */
export function layoutToTailwindHint(
  direction: string,
  alignItems: string,
  gap: number | null,
  padding: { top: number; right: number; bottom: number; left: number },
): string {
  const parts: string[] = [];

  parts.push(direction === "HORIZONTAL" ? "flex" : "flex flex-col");

  // Alignment
  if (alignItems === "CENTER") parts.push("items-center");
  else if (alignItems === "MAX") parts.push("items-end");

  if (gap != null && gap > 0) parts.push(gapToTailwind(gap));

  const pad = paddingToTailwind(padding);
  if (pad) parts.push(pad);

  return parts.join(" ");
}
