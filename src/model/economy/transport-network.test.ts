import { describe, expect, it } from "vitest";
import { planAirways, planRailways, type Stop } from "./transport-network";

const stop = (i: number, x: number, state: number, extra: Partial<Stop> = {}): Stop => ({
  i,
  x,
  y: 0,
  state,
  feature: 1,
  population: 10,
  ...extra
});
const neutral = () => "Neutral";
const ids = (list: [Stop, Stop][]) => list.map(([a, b]) => `${a.i}-${b.i}`).sort();

function rail(stations: Stop[], relation: () => string = neutral, maxLength = 100) {
  const laid: [Stop, Stop][] = [];
  planRailways(stations, relation, maxLength, (a, b) => laid.push([a, b]) > 0);
  return ids(laid);
}

describe("planRailways", () => {
  it("links neighbours and skips a line the network already serves", () => {
    expect(rail([stop(1, 0, 1), stop(2, 10, 1), stop(3, 20, 1)])).toEqual(["1-2", "2-3"]);
  });

  it("lays nothing between hostile states, far stations or separate landmasses", () => {
    expect(rail([stop(1, 0, 1), stop(2, 10, 2)], () => "Enemy")).toEqual([]);
    expect(rail([stop(1, 0, 1), stop(2, 500, 1)])).toEqual([]);
    expect(rail([stop(1, 0, 1), stop(2, 10, 1, { feature: 2 })])).toEqual([]);
  });
});

describe("planAirways", () => {
  it("flies every home airport to the capital", () => {
    const flights = planAirways([stop(1, 0, 1, { capital: 1 }), stop(2, 900, 1)], neutral, 100);
    expect(ids(flights)).toEqual(["1-2"]);
  });

  it("does not fly to an enemy", () => {
    expect(planAirways([stop(1, 0, 1), stop(2, 10, 2)], () => "Enemy", 100)).toEqual([]);
  });

  it("prefers the friend when both are as near", () => {
    const stops = [stop(1, 0, 1, { population: 1 }), stop(2, 10, 2), stop(3, -10, 3)];
    const relation = (_from: number, to: number) => (to === 2 ? "Ally" : "Neutral");
    expect(ids(planAirways(stops, relation, 100))).toContain("1-2");
  });

  it("serves a remote airport all the same", () => {
    const flights = planAirways([stop(1, 0, 1), stop(2, 10, 2), stop(3, 5000, 3)], neutral, 100);
    expect(flights.some(([a, b]) => a.i === 3 || b.i === 3)).toBe(true);
  });
});
