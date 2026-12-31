// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { Options } from "@/model/options/options-model";
import { Seasons } from "./seasons";

vi.mock("@/renderers/layers/layers", () => ({ Layers: { draw: vi.fn() } }));

beforeEach(() => {
  document.body.innerHTML = '<div id="ice"></div>';
  options = Options.getDefaultOptions();
  options.map.graph.height = 100;
  options.map.geography.coordinates = { latT: 100, latN: 50, latS: -50, lonT: 100, lonW: -50, lonE: 50 };
  const points = [
    [0, 0], // 50° N
    [0, 100] // 50° S
  ];
  globalThis.grid = { points, cells: { i: [0, 1], temp: Int8Array.from([10, 10]) } } as unknown as typeof grid;
  globalThis.pack = { cells: { i: [0, 1], g: [0, 1], biome: Uint8Array.from([4, 4]) } } as unknown as typeof pack;
  Seasons.set(null);
});

it("shifts the annual temperatures, opposite in each hemisphere", () => {
  options.app.climate.mode = "annual";
  Seasons.set("q3");
  expect([...Seasons.getTemps()!]).toEqual([20, 0]);
});

it("leaves temperatures to the climate display while it shows a date or a month", () => {
  Seasons.set("q3");
  for (const mode of ["date", 1] as const) {
    options.app.climate.mode = mode;
    expect(Seasons.getTemps()).toBeNull();
  }
  expect(Seasons.getBiomeColor(4)).toBe("#a0c060"); // the rest of the overlay stays
});
