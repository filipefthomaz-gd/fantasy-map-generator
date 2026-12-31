// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildHexGraph } from "@/model/graph/voronoi.testing";
import type { Layer } from "@/renderers/layers/layer";
import type { Point } from "@/types/global";
import { drawBorders, getBorders, smoothBorder } from "./draw-borders";

const SIZE = 6;
const groups: Record<string, Element> = {};
const layer = { getEl: () => groups.root, getChild: (id: string) => groups[id] } as unknown as Layer;
const drawn = () => Array.from(groups.stateBorders.querySelectorAll("path"), path => path.getAttribute("d")!);

beforeEach(() => {
  const graph = buildHexGraph(SIZE);
  const state = graph.cells.h.map((_, cell) => (cell % SIZE < SIZE / 2 ? 1 : 2)); // two states side by side
  const cells = { ...graph.cells, h: graph.cells.h.map(() => 30), state, province: state.map(() => 0) };
  vi.stubGlobal("pack", { ...graph, cells });
  vi.stubGlobal("styles", { borders: { options: { smooth: false } } });
  for (const id of ["root", "stateBorders", "provinceBorders"]) groups[id] = document.createElement("div");
});
afterEach(() => vi.unstubAllGlobals());

it("draws a path per border through its vertices", () => {
  drawBorders(layer);
  expect(drawn()).toEqual(getBorders().stateBorders.map(points => `M${points.join(" ")}`));
  expect(drawn()).toHaveLength(1);
});

it("curves the borders when they are smooth", () => {
  styles.borders.options.smooth = true;
  drawBorders(layer);
  expect(drawn()).toHaveLength(1);
  expect(drawn()[0]).toMatch(/^M[-\d.,e]+(Q[-\d.,e]+ [-\d.,e]+)+$/);
});

it("gives the smooth border as points, from the middle of its first edge to that of its last", () => {
  const corner: Point[] = [
    [0, 0],
    [10, 0],
    [10, 10]
  ];
  expect(smoothBorder(corner, 2)).toEqual([
    [5, 0],
    [8.75, 1.25],
    [10, 5]
  ]);
});
