import { afterEach, expect, it, vi } from "vitest";
import { Options } from "@/model/options/options-model";
import { Population } from "./population-generator";

// two like cells of flat area, one on the equator and one at 60°
function stubMap() {
  vi.stubGlobal("pack", {
    cells: {
      i: [0, 1],
      c: [[1], [0]],
      area: [100, 100],
      latCosine: [1, 0.5],
      h: [50, 50],
      t: [2, 2],
      r: [0, 0],
      biome: [0, 0]
    },
    features: []
  });
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["spherical", 2],
  ["flat", 1]
] as const)("peoples cells by their true area (%s)", (mode, ratio) => {
  options = Options.getDefaultOptions();
  options.map.units.area.mode = mode;
  options.map.biomes = [{ habitability: 50 }] as typeof options.map.biomes;
  options.map.goods = [];
  stubMap();
  Population.rankCells();
  expect(pack.cells.pop[0] / pack.cells.pop[1]).toBeCloseTo(ratio);
});
