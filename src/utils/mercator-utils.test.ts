import { describe, expect, it } from "vitest";
import { createMercator } from "./mercator-utils";

describe("createMercator", () => {
  const view = createMercator({ latN: 81, latT: 162, lonT: 360 }, 1904, 835);

  it("keeps the equator in the middle and grows the map", () => {
    expect(view.toView(835 / 2)).toBeCloseTo(view.height / 2, 6);
    expect(view.height).toBeGreaterThan(1530);
    expect(view.height).toBeLessThan(1550);
  });

  it("goes back to the same place", () => {
    for (const y of [0, 100, 417.5, 700, 835]) expect(view.toMap(view.toView(y))).toBeCloseTo(y, 6);
  });

  it("stretches by 1 / cos(latitude)", () => {
    const y = ((81 - 60) / 162) * 835;
    const equator = view.toView(418) - view.toView(417);
    expect((view.toView(y + 0.5) - view.toView(y - 0.5)) / equator).toBeCloseTo(2, 2);
  });
});
