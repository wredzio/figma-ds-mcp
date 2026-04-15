import type { FigmaFileNodesResponse, FigmaNodeResult, FigmaStyleMeta } from "./types.ts";

const FIGMA_API_BASE = "https://api.figma.com/v1";

export class FigmaApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "FigmaApiError";
  }
}

/**
 * Parse a Figma URL to extract file key and node ID.
 *
 * Accepts formats:
 * - https://www.figma.com/design/FILE_KEY/Title?node-id=1234-5678
 * - https://www.figma.com/file/FILE_KEY/Title?node-id=1234:5678
 * - Just a node ID like "1234-5678" (requires previous file key)
 */
export function parseFigmaUrl(url: string): { fileKey: string; nodeId: string } | null {
  // Full URL
  const urlMatch = url.match(
    /figma\.com\/(?:design|file)\/([a-zA-Z0-9]+)(?:\/[^?]*)?(?:\?.*node-id=([^&]+))?/,
  );
  if (urlMatch) {
    const fileKey = urlMatch[1];
    const nodeId = urlMatch[2]?.replace(/-/g, ":") ?? "";
    if (!fileKey) return null;
    return { fileKey, nodeId };
  }

  return null;
}

function normalizeNodeId(nodeId: string): string {
  return nodeId.replace(/-/g, ":");
}

/**
 * Fetch a specific node from Figma REST API.
 * Returns both the node document AND styles metadata for text/fill/stroke style name lookup.
 */
export async function fetchNode(
  token: string,
  fileKey: string,
  nodeId: string,
): Promise<FigmaNodeResult> {
  const normalizedId = normalizeNodeId(nodeId);
  const url = `${FIGMA_API_BASE}/files/${fileKey}/nodes?ids=${encodeURIComponent(normalizedId)}`;

  const response = await fetch(url, {
    headers: { "X-Figma-Token": token },
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    if (response.status === 403 || response.status === 401) {
      throw new FigmaApiError(
        response.status,
        `Authentication failed (${response.status}). Verify your FIGMA_TOKEN is valid and has access to this file.`,
      );
    }
    if (response.status === 404) {
      throw new FigmaApiError(
        404,
        `Node "${normalizedId}" not found in file "${fileKey}". The node may have been deleted or moved. Ask the user for an updated URL.`,
      );
    }
    throw new FigmaApiError(
      response.status,
      `Figma API error ${response.status}: ${body.slice(0, 200)}`,
    );
  }

  const data = (await response.json()) as FigmaFileNodesResponse;
  const nodeData = data.nodes[normalizedId];

  if (!nodeData?.document) {
    throw new FigmaApiError(
      404,
      `Node "${normalizedId}" returned empty document. It may be inside a deleted branch or page.`,
    );
  }

  return {
    document: nodeData.document,
    styles: (nodeData.styles ?? {}) as Record<string, FigmaStyleMeta>,
  };
}
