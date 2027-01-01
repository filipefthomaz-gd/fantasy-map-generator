import { afterEach, expect, it, vi } from "vitest";
import { ClassicClimate } from "./classic";

// moisture is 4 + precipitation, one unit about 100 mm a year
it("gives warm land savanna up to about 750 mm, seasonal forest above", () => {
  const at = (moisture: number) => ClassicClimate.getId(moisture, 22, 50, false);
  expect([at(9), at(11), at(12), at(15)]).toEqual([3, 3, 5, 5]);
});

it("keeps temperate rainforest for land with about 1600 mm or more", () => {
  const at = (moisture: number) => ClassicClimate.getId(moisture, 10, 50, false);
  expect([at(19), at(20)]).toEqual([6, 8]);
});

it("makes desert of warm land under about 250 mm and cool land under about 150, unless a river runs through it", () => {
  const at = (moisture: number, temperature: number, river = false) =>
    ClassicClimate.getId(moisture, temperature, 50, river);
  expect([at(6, 22), at(7, 22), at(5, 10), at(6, 10)]).toEqual([1, 3, 2, 4]);
  expect([at(6, 22, true), at(5, 10, true)]).toEqual([3, 4]);
});

it("keeps ice for the coldest land, with tundra between it and the forest", () => {
  const at = (temperature: number) => ClassicClimate.getId(10, temperature, 50, false);
  expect([at(-9), at(-8), at(-6)]).toEqual([11, 10, 10]);
});

// a land cell, its land neighbour and a water cell
function stubLand({ rise = 0, flux = 0, water = "ocean", prec = 10 }) {
  vi.stubGlobal("grid", { cells: { temp: [22], prec: [prec] } });
  vi.stubGlobal("pack", {
    cells: {
      c: [[1, 2], [0], [0]],
      h: [30, 30 + rise, 10],
      r: [flux ? 1 : 0, 0, 0],
      fl: [flux, 0, 0],
      f: [0, 0, 1],
      g: [0, 0, 0],
      t: [1, 2, -1]
    },
    features: [{}, { type: water }]
  });
}

afterEach(() => vi.unstubAllGlobals());

it("makes wetland of flat land fed by water, not of rain alone", () => {
  const wet = (land: Parameters<typeof stubLand>[0]) => {
    stubLand(land);
    return ClassicClimate.isWetland(0);
  };
  expect(wet({ prec: 40 })).toBe(false);
  expect(wet({ flux: 100 })).toBe(true);
  expect(wet({ water: "lake" })).toBe(true);
  expect(wet({ flux: 100, rise: 8 })).toBe(false);
  expect(wet({ flux: 100, prec: 1 })).toBe(false);
  expect(wet({ flux: 100, prec: 4 })).toBe(false);
  expect(wet({ flux: 250, prec: 4 })).toBe(true);
});
