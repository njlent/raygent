import { pathToFileURL } from "node:url";

export type UsageVisuals = {
  progress: Record<string, string>;
  series: Record<string, string>;
};

// Raycast caps oversized markdown images to the detail pane, keeping this responsive across window sizes.
export const usageVisualDimensions = {
  width: 1_200,
  progressHeight: 20,
  seriesHeight: 180,
} as const;

export function usageVisualMarkdown(
  path: string,
  height: number,
  alt: string,
  version: string,
): string {
  const destination = pathToFileURL(path);
  destination.searchParams.set("raycast-width", String(usageVisualDimensions.width));
  destination.searchParams.set("raycast-height", String(height));
  destination.searchParams.set("v", version);
  return `![${alt}](${destination.href})`;
}

export function progressVisualKey(reportId: string, groupId: string, metricIndex: number): string {
  return `${reportId}:${groupId}:${metricIndex}`;
}

export function seriesVisualKey(reportId: string, groupId: string): string {
  return `${reportId}:${groupId}`;
}
