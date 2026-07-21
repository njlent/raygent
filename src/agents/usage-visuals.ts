import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { environment } from "@raycast/api";

import type { AgentUsageReport } from "./usage";
import { progressVisualKey, seriesVisualKey, type UsageVisuals } from "./usage-visual-types";

const agentColors: Record<AgentUsageReport["id"], { light: string; dark: string }> = {
  codex: { light: "#45A6B5", dark: "#55B8C6" },
  claude: { light: "#D57755", dark: "#E28765" },
  opencode: { light: "#8270D8", dark: "#A493EF" },
};

function svgDocument(body: string, width: number, height: number): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    body,
    "</svg>",
  ].join("");
}

function progressSvg(remainingPercent: number, color: string): string {
  const width = 1_200;
  const height = 24;
  const remaining = Math.max(0, Math.min(100, remainingPercent));
  const fillWidth = Math.max(remaining > 0 ? height : 0, (width * remaining) / 100);
  const track = environment.appearance === "dark" ? "#343941" : "#DEE5E8";
  return svgDocument(
    [
      `<rect width="${width}" height="${height}" rx="12" fill="${track}"/>`,
      `<rect width="${fillWidth}" height="${height}" rx="12" fill="${color}"/>`,
    ].join(""),
    width,
    height,
  );
}

function seriesSvg(values: number[], color: string): string {
  const width = 1_200;
  const height = 220;
  const gap = 10;
  const points = values.slice(-14);
  const max = Math.max(...points, 1);
  const barWidth = (width - gap * Math.max(0, points.length - 1)) / Math.max(points.length, 1);
  const track = environment.appearance === "dark" ? "#343941" : "#DEE5E8";
  const bars = points
    .map((value, index) => {
      const barHeight = value > 0 ? Math.max(5, (height * value) / max) : 3;
      const x = index * (barWidth + gap);
      return `<rect x="${x}" y="${height - barHeight}" width="${barWidth}" height="${barHeight}" rx="6" fill="${color}"/>`;
    })
    .join("");
  return svgDocument(
    `<rect y="${height - 3}" width="${width}" height="3" rx="1.5" fill="${track}"/>${bars}`,
    width,
    height,
  );
}

function markdownImage(path: string, width: number, height: number, alt: string): string {
  const destination = pathToFileURL(path).href;
  return `![${alt}](${destination}?raycast-width=${width}&raycast-height=${height})`;
}

export async function createUsageVisuals(reports: AgentUsageReport[]): Promise<UsageVisuals> {
  const directory = join(environment.supportPath, "usage-visuals");
  await mkdir(directory, { recursive: true });
  const visuals: UsageVisuals = { progress: {}, series: {} };
  const writes: Promise<void>[] = [];

  for (const report of reports) {
    const color = agentColors[report.id][environment.appearance];
    for (const group of report.groups) {
      group.metrics.forEach((metric, metricIndex) => {
        if (!metric.progress) return;
        const key = progressVisualKey(report.id, group.id, metricIndex);
        const path = join(directory, `${report.id}-${group.id}-${metricIndex}-progress.svg`);
        writes.push(writeFile(path, progressSvg(metric.progress.remainingPercent, color), "utf8"));
        visuals.progress[key] = markdownImage(
          path,
          560,
          11,
          `${metric.progress.remainingPercent}% remaining`,
        );
      });
      if (group.series?.length) {
        const key = seriesVisualKey(report.id, group.id);
        const path = join(directory, `${report.id}-${group.id}-series.svg`);
        writes.push(
          writeFile(
            path,
            seriesSvg(
              group.series.map((point) => point.value),
              color,
            ),
            "utf8",
          ),
        );
        visuals.series[key] = markdownImage(path, 560, 103, `${group.title} activity chart`);
      }
    }
  }

  await Promise.all(writes);
  return visuals;
}
