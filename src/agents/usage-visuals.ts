import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { environment } from "@raycast/api";

import type { AgentUsageReport } from "./usage";
import {
  progressVisualKey,
  seriesVisualKey,
  usageVisualDisplayDimensions,
  usageVisualDimensions,
  usageVisualMarkdown,
  versionedUsageVisualPath,
  type UsageVisuals,
} from "./usage-visual-types";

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

function visualVersion(svg: string): string {
  return createHash("sha256").update(svg).digest("hex").slice(0, 12);
}

function progressSvg(remainingPercent: number, color: string): string {
  const { width, progressHeight: height } = usageVisualDimensions;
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
  const { width, seriesHeight: height } = usageVisualDimensions;
  const gap = 10;
  const points = values.slice(-14);
  const max = Math.max(...points, 1);
  const barWidth = (width - gap * Math.max(0, points.length - 1)) / Math.max(points.length, 1);
  const track = environment.appearance === "dark" ? "#343941" : "#DEE5E8";
  const bars = points
    .map((value, index) => {
      const barHeight = value > 0 ? Math.max(2, (height * value) / max) : 2;
      const x = index * (barWidth + gap);
      return `<rect x="${x}" y="${height - barHeight}" width="${barWidth}" height="${barHeight}" rx="3" fill="${color}"/>`;
    })
    .join("");
  return svgDocument(
    `<rect y="${height - 2}" width="${width}" height="2" rx="1" fill="${track}"/>${bars}`,
    width,
    height,
  );
}

export async function createUsageVisuals(reports: AgentUsageReport[]): Promise<UsageVisuals> {
  const directory = join(environment.supportPath, "usage-visuals");
  await mkdir(directory, { recursive: true });
  const visuals: UsageVisuals = { progress: {}, series: {} };
  const writes: Promise<void>[] = [];
  const displayDimensions = usageVisualDisplayDimensions();

  for (const report of reports) {
    const color = agentColors[report.id][environment.appearance];
    for (const group of report.groups) {
      group.metrics.forEach((metric, metricIndex) => {
        if (!metric.progress) return;
        const key = progressVisualKey(report.id, group.id, metricIndex);
        const svg = progressSvg(metric.progress.remainingPercent, color);
        const version = visualVersion(svg);
        const basePath = join(directory, `${report.id}-${group.id}-${metricIndex}-progress.svg`);
        const path = versionedUsageVisualPath(basePath, version);
        writes.push(writeFile(path, svg, "utf8"));
        visuals.progress[key] = usageVisualMarkdown(
          path,
          displayDimensions.width,
          displayDimensions.progressHeight,
          `${metric.progress.remainingPercent}% remaining`,
          version,
        );
      });
      if (group.series?.length) {
        const key = seriesVisualKey(report.id, group.id);
        const svg = seriesSvg(
          group.series.map((point) => point.value),
          color,
        );
        const version = visualVersion(svg);
        const basePath = join(directory, `${report.id}-${group.id}-series.svg`);
        const path = versionedUsageVisualPath(basePath, version);
        writes.push(writeFile(path, svg, "utf8"));
        visuals.series[key] = usageVisualMarkdown(
          path,
          displayDimensions.width,
          displayDimensions.seriesHeight,
          `${group.title} activity chart`,
          version,
        );
      }
    }
  }

  await Promise.all(writes);
  return visuals;
}
