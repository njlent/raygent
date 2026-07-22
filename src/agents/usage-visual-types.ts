import { extname } from "node:path";
import { pathToFileURL } from "node:url";

export type UsageVisuals = {
  progress: Record<string, string>;
  series: Record<string, string>;
};

// Keep the SVG canvas large so macOS can fill its wider detail pane without losing quality.
export const usageVisualDimensions = {
  width: 1_200,
  progressHeight: 20,
  seriesHeight: 180,
} as const;

export function usageVisualDisplayDimensions(platform: NodeJS.Platform = process.platform): {
  width: number;
  progressHeight: number;
  seriesHeight: number;
} {
  // Raycast only supports pixel dimensions for Markdown images. Its Windows detail pane is
  // narrower than macOS, so use the compact dimensions that fit without being clipped.
  return platform === "darwin"
    ? usageVisualDimensions
    : { width: 420, progressHeight: 7, seriesHeight: 64 };
}

export function usageVisualMarkdown(
  path: string,
  width: number,
  height: number,
  alt: string,
  version: string,
): string {
  const destination = pathToFileURL(path);
  destination.searchParams.set("raycast-width", String(width));
  destination.searchParams.set("raycast-height", String(height));
  destination.searchParams.set("v", version);
  return `![${alt}](${destination.href})`;
}

export function versionedUsageVisualPath(path: string, version: string): string {
  const extension = extname(path);
  return extension
    ? `${path.slice(0, -extension.length)}-${version}${extension}`
    : `${path}-${version}`;
}

export function progressVisualKey(reportId: string, groupId: string, metricIndex: number): string {
  return `${reportId}:${groupId}:${metricIndex}`;
}

export function seriesVisualKey(reportId: string, groupId: string): string {
  return `${reportId}:${groupId}`;
}
