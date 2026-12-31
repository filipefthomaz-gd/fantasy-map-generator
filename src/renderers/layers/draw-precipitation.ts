// The Precipitation layer, by the style's mode: cells or provinces coloured by rank, a circle sized by rain
// on every land cell, or the land coloured by its rain in fine bands
import {
  blur2,
  type ContourMultiPolygon,
  contours,
  easeSinIn,
  interpolateBlues,
  range,
  rgb,
  scaleLinear,
  select,
  transition
} from "d3";
import { Grid } from "@/model/graph/grid-generator";
import { Dates } from "@/model/story/dates";
import { ClimateDisplay } from "@/renderers/climate-display";
import type { Layer } from "@/renderers/layers/layer";
import { t } from "@/utils/i18n";
import { log } from "@/utils/logger";
import { rn, si } from "@/utils/number-utils";

const LEVELS_COUNT = 8; // classes of the ranked modes
const SMOOTH = 0.5; // grid cells the rain is blurred over: enough to fill the coast, not to hide the relief
const LEVELS = [...range(50, 1000, 50), ...range(1000, 2000, 100), ...range(2000, 4000, 250)]; // mm a year
// mm a year and its colour: the same on every Map
const COLORS: [number, string][] = [
  [0, "#c8a064"],
  [250, "#e1d282"],
  [600, "#aacd6e"],
  [1200, "#5aaa64"],
  [2000, "#288278"],
  [3500, "#1e5082"]
];

const getColor = scaleLinear<string>(
  COLORS.map(([mm]) => mm),
  COLORS.map(([, fill]) => fill)
).clamp(true);

export function drawPrecipitation(layer: Layer): void {
  log.time("drawPrecipitation");
  const el = layer.getEl();
  select(el).selectAll("*").remove();

  const { prec } = ClimateDisplay.getClimate();
  const { mode } = styles.precipitation.options;
  const values = getPackValues(prec, mode === "province");
  const thresholds = getThresholds(values);
  if (mode === "circles") drawCircles(el, prec);
  else if (mode === "fill") drawFill(el, prec);
  else drawRanked(el, values, thresholds);
  drawLegend(layer, thresholds);

  log.timeEnd("drawPrecipitation");
}

function drawFill(el: Element, prec: ArrayLike<number>): void {
  // contoured on square pixels: the lattice rows and columns are not square on every sampling
  const { width, height } = options.map.graph;
  const raster = Grid.getRaster();
  const [cols, rows] = [raster.width, raster.height];
  const [kx, ky] = [width / cols, height / rows];
  const { h } = grid.cells;

  // blurred over the land alone, so the coast keeps its rain and the sea beside it takes the coast's
  const size = cols * rows;
  const rain = new Float32Array(size);
  const land = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const cell = raster.cells[i];
    if (h[cell] < 20) continue;
    land[i] = 1;
    rain[i] = prec[cell] * 100;
  }
  blur2({ data: rain, width: cols, height: rows }, SMOOTH);
  blur2({ data: land, width: cols, height: rows }, SMOOTH);
  const mm = rain.map((sum, i) => (land[i] > 0.01 ? sum / land[i] : -1));

  const toPoint = ([x, y]: number[]): [number, number] => [rn(x * kx, 1), rn(y * ky, 1)];
  const toPath = ({ coordinates }: ContourMultiPolygon) =>
    coordinates
      .flat()
      .map(ring => `M${ring.map(toPoint).join("L")}Z`)
      .join("");

  // a band is what has at least its level of rain, less what has the next: no band lies over another
  const levels = [0, ...LEVELS];
  const paths = contours()
    .size([cols, rows])
    .thresholds(levels)([...mm])
    .map(toPath);
  const bands = select(el).append("g").attr("mask", "url(#land)").attr("fill-rule", "evenodd").attr("stroke", "none");
  paths.forEach((path, n) => {
    if (!path) return;
    const middle = n < levels.length - 1 ? (levels[n] + levels[n + 1]) / 2 : levels[n];
    bands
      .append("path")
      .attr("d", path + (paths[n + 1] ?? ""))
      .attr("fill", getColor(middle));
  });
}

function drawCircles(el: Element, prec: ArrayLike<number>): void {
  const { cells, points } = grid;
  const cellsNumberModifier = (options.map.graph.points / 10000) ** 0.25;
  const data = Array.from(cells.i as ArrayLike<number>).filter(i => cells.h[i] >= 20 && prec[i] >= 0.5);
  const getRadius = (precipitation: number) => rn(Math.sqrt(precipitation / 4) / cellsNumberModifier, 2);

  select(el)
    .selectAll("circle")
    .data(data)
    .enter()
    .append("circle")
    .attr("cx", cellId => points[cellId][0])
    .attr("cy", cellId => points[cellId][1])
    .attr("r", 0)
    .transition(transition().duration(800).ease(easeSinIn))
    .attr("r", cellId => getRadius(prec[cellId]));
}

/** rain of every land pack cell; by province, the mean of its province */
function getPackValues(prec: ArrayLike<number>, byProvince: boolean): Float32Array {
  const { cells } = pack;
  const values = new Float32Array(cells.i.length);
  for (const i of cells.i) if (cells.h[i] >= 20) values[i] = prec[cells.g[i]];
  if (!byProvince) return values;

  const sum = new Float64Array(pack.provinces.length);
  const count = new Uint32Array(pack.provinces.length);
  for (const i of cells.i) {
    if (cells.h[i] < 20) continue;
    sum[cells.province[i]] += values[i];
    count[cells.province[i]]++;
  }
  return values.map((_, i) => {
    const province = cells.province[i];
    return cells.h[i] >= 20 && province ? sum[province] / count[province] : 0;
  });
}

/** lower bounds of up to LEVELS classes holding equal shares of the rained-on cells */
function getThresholds(values: Float32Array): number[] {
  const sorted = values.filter(value => value > 0).sort();
  if (!sorted.length) return [];
  const bounds = range(LEVELS_COUNT).map(level => sorted[Math.floor((level / LEVELS_COUNT) * sorted.length)]);
  return [...new Set(bounds)];
}

const getShare = (level: number, levels: number) => (levels > 1 ? level / (levels - 1) : 1);
const getRankColor = (level: number, levels: number) => interpolateBlues(0.15 + getShare(level, levels) * 0.85);

function drawRanked(el: Element, values: Float32Array, thresholds: number[]): void {
  const { cells, vertices } = pack;
  const paths = thresholds.map(() => "");
  for (const i of cells.i) {
    if (!values[i]) continue;
    let level = thresholds.length - 1;
    while (level > 0 && values[i] < thresholds[level]) level--;
    paths[level] += `M${cells.v[i].map(v => vertices.p[v].map(c => rn(c, 1))).join("L")}Z`;
  }

  paths.forEach((path, level) => {
    if (!path) return;
    const fill = getRankColor(level, paths.length);
    select(el)
      .append("path")
      .attr("d", path)
      .attr("fill", fill)
      .attr("fill-opacity", 0.4 + getShare(level, paths.length) * 0.45)
      .attr("stroke", rgb(fill).darker(0.2).toString())
      .attr("stroke-width", 0.3)
      .attr("stroke-opacity", 0.5);
  });
}

/** the mode switch, and the scale of the mode shown */
function drawLegend(layer: Layer, thresholds: number[]): void {
  const { mode } = styles.precipitation.options;
  const month = ClimateDisplay.getMonth(); // a month shows its own total, the stored unit being a year's
  const toMm = (value: number) => (value * 100) / (month ? 12 : 1);
  const rows: [string, number][] =
    mode === "cells" || mode === "province"
      ? thresholds.map((value, level): [string, number] => [getRankColor(level, thresholds.length), toMm(value)])
      : mode === "fill"
        ? COLORS.map(([mm, color]) => [color, mm / (month ? 12 : 1)])
        : [];

  const [x, width, padding, rowHeight] = [16, 136, 8, 13];
  const height = 36 + rows.length * rowHeight + padding;
  const y = options.map.graph.height - height - 16;
  const legend = select(layer.getEl())
    .append("g")
    .attr("id", "precipLegend")
    .attr("stroke", "none")
    .style("text-shadow", "none");
  const box = (left: number, top: number, w: number, h: number, fill: string) =>
    legend.append("rect").attr("x", left).attr("y", top).attr("width", w).attr("height", h).attr("fill", fill);
  const write = (left: number, top: number, text: string, size: number, fill = "#333") =>
    legend.append("text").attr("x", left).attr("y", top).style("font-size", `${size}px`).attr("fill", fill).text(text);

  box(x, y, width, height, "white").attr("fill-opacity", 0.65).attr("rx", 3);

  const modes = [
    ["cells", t("Cells")],
    ["circles", t("Symbols")],
    ["province", t("Province")],
    ["fill", t("Fill")]
  ] as const;
  const buttonWidth = (width - padding * 2) / modes.length;
  modes.forEach(([value, label], index) => {
    const left = x + padding + index * buttonWidth;
    const active = value === mode;
    const pick = (event: Event) => {
      event.stopPropagation();
      styles.precipitation.options.mode = value;
      drawPrecipitation(layer);
    };
    box(left, y + padding, buttonWidth - 1, 14, active ? "#2166ac" : "#eee")
      .style("cursor", "pointer")
      .on("click", pick);
    write(left + buttonWidth / 2, y + padding + 10, label, 6, active ? "white" : "#555")
      .attr("text-anchor", "middle")
      .style("cursor", "pointer")
      .on("click", pick);
  });

  const period = month ? `mm, ${Dates.monthName(month)}` : "mm/yr";
  write(x + padding, y + 33, `${t("Precipitation")} (${period})`, 7).attr("font-weight", "bold");
  rows.reverse().forEach(([color, mm], row) => {
    const top = y + 37 + row * rowHeight;
    box(x + padding, top, 10, 10, color);
    write(x + padding + 14, top + 8, `≥ ${si(Math.round(mm))} mm`, 6);
  });
}
