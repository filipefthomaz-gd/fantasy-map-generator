// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { MapUpdate } from "@/services/migrations/map-update";
import { normalizeForkLayout, splitRecords } from "./load";

const FORK = ["1,2,0", '[{"i":0,"name":"Ocean"}]', "0,3,0", "0,9,0"]; // resource, continents, secondary, richness
const LEGACY_BASES = "English|5|11|ll|0|Adam,Bede,Cole/German|5|12||0|Anton,Bert,Carl";

/** A save of `upstreamLines` lines; the name bases at 31, the fork lines after `forkAt` when given */
function save(upstreamLines: number, forkAt?: number): string[] {
  const data = Array.from({ length: upstreamLines }, (_, i) => `line ${i}`);
  data[31] = LEGACY_BASES;
  if (forkAt !== undefined) data.splice(forkAt, 0, ...FORK);
  return data;
}

const fork = { resource: FORK[0], continents: FORK[1], resourceSecondary: FORK[2], resourceRichness: FORK[3] };
const none = { resource: undefined, continents: undefined, resourceSecondary: undefined, resourceRichness: undefined };

describe("normalizeForkLayout", () => {
  it("reads fork saves made before the v1.152 merge, with goods shifted to 45-50", () => {
    const data = save(46);
    const goods = data.slice(40, 46);
    data.splice(40, 0, "", ...FORK); // the empty mapTimeline slot, then the fork lines

    expect(normalizeForkLayout(data, "1.151.0")).toEqual(fork);
    expect(data).toHaveLength(46);
    expect(data.slice(40, 46)).toEqual(goods);
    expect(data[31]).toBe(LEGACY_BASES);
  });

  it.each([
    ["before v1.156", "1.155.2", 53],
    ["of v1.156", "1.156.1", 54],
    ["of v1.158, after the last merge", "1.158.0", 56]
  ])("reads fork saves %s after the upstream lines", (_, version, upstreamLines) => {
    const data = save(upstreamLines, upstreamLines);
    expect(normalizeForkLayout(data, version)).toEqual(fork);
    expect(data).toEqual(save(upstreamLines));
  });

  it.each(["1.160.0", "1.162.0", "1.163.2", "1.164.0"])("reads fork saves of v%s after upstream's events", version => {
    const data = save(57, 57);
    data[31] = ""; // name bases are in the settings since v1.160
    data[56] = '[{"type":"war"}]';

    expect(normalizeForkLayout(data, version)).toEqual(fork);
    expect(data).toHaveLength(57);
    expect(data[56]).toBe('[{"type":"war"}]');
  });

  it.each(["1.165.0", "1.166.0"])("reads fork saves of v%s after upstream's plates", version => {
    const data = save(58, 58);
    data[57] = "0,1,1";
    expect(normalizeForkLayout(data, version)).toEqual(fork);
    expect(data).toEqual(Object.assign(save(58), { 57: "0,1,1" }));
  });

  it("never takes a v1.164 fork's resources for plates", () => {
    const data = save(57, 57);
    normalizeForkLayout(data, "1.164.0");
    expect(data[57]).toBeUndefined();
  });

  it.each([
    ["1.155.0", 53],
    ["1.156.0", 54],
    ["1.158.0", 56],
    ["1.159.0", 57],
    ["1.160.0", 57],
    ["1.161.0", 57],
    ["1.162.0", 57],
    ["1.163.2", 57],
    ["1.164.0", 57],
    ["1.165.0", 58]
  ])("finds no fork lines in upstream saves of v%s", (version, upstreamLines) => {
    const data = save(upstreamLines);
    expect(normalizeForkLayout(data, version)).toEqual(none);
    expect(data).toEqual(save(upstreamLines));
  });

  it("never takes a v1.158 fork's resources for events or the other way round", () => {
    const old = save(56, 56);
    normalizeForkLayout(old, "1.158.0");
    expect(old[56]).toBeUndefined(); // the map update fills events in

    const fresh = save(57, 57);
    fresh[56] = "[]";
    expect(normalizeForkLayout(fresh, "1.160.0").resource).toBe(FORK[0]);
    expect(fresh[56]).toBe("[]");
  });

  it("leaves the map update nothing of the fork's to read as upstream records", () => {
    const data = save(56, 56);
    data[1] = "{}";
    data[41] = ""; // goods are in the settings since v1.157
    expect(normalizeForkLayout(data, "1.158.0")).toEqual(fork);
    MapUpdate.updateRecords("1.158.0", data);
    expect(data[56]).toBe("[]");
  });
});

const SVG = '<svg id="map">\n<g>\n<svg id="marker1">\n</svg>\n</g>\n</svg>'; // of an old file: the markers are svgs of their own
const recordsWith = (svg: string) => ["1.2.3|license", "{}", "", "", "[]", svg, '{"spacing":10}', "1,2", "3,4", "[]"];

describe("splitRecords", () => {
  it.each([
    ["an old file", SVG],
    ["a file without an svg", ""]
  ])("reads %s whatever its line endings have become", (_file, svg) => {
    const records = recordsWith(svg);
    const file = records.join("\r\n");
    expect(splitRecords(file)).toEqual(records);
    expect(splitRecords(file.replaceAll("\r\n", "\n"))).toEqual(records);
    expect(splitRecords(file.replace(/\r?\n/g, "\r\n"))).toEqual(records);
  });
});
