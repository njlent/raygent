export type UsageVisuals = {
  progress: Record<string, string>;
  series: Record<string, string>;
};

export function progressVisualKey(reportId: string, groupId: string, metricIndex: number): string {
  return `${reportId}:${groupId}:${metricIndex}`;
}

export function seriesVisualKey(reportId: string, groupId: string): string {
  return `${reportId}:${groupId}`;
}
