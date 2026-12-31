import Alea from "alea";
import { type CurveFactory, curveCatmullRom, line } from "d3";
import Delaunator from "delaunator";
import type { Label } from "@/model/annotations/labels-generator";
import { Pack } from "@/model/graph/pack-generator";
import type { Point } from "@/model/graph/voronoi";
import type { River } from "@/model/physical/river-generator";
import { Rivers } from "@/model/physical/river-generator";
import type { State } from "@/model/political/states-generator";
import { Tags } from "@/model/tags";
import type { Burg } from "@/types/burg";
import { isLand } from "@/utils/height-utils";
import { getAdjective, replaceWholeWord } from "@/utils/language-utils";
import { log } from "@/utils/logger";
import { distanceSquared, rn } from "@/utils/number-utils";
import { curveLength, findPath } from "@/utils/path-utils";
import { ra, rw } from "@/utils/probability-utils";
import { round } from "@/utils/string-utils";
import { requireName, requireOneOf } from "@/utils/validation-utils";

const ROUTES_SHARP_ANGLE = 135;
const ROUTES_VERY_SHARP_ANGLE = 115;

export const MIN_PASSABLE_SEA_TEMP = -4;
// Height scale is 20 (sea level) to 100 (highest peaks). Cells above this threshold
// are impassable for railways — pathfinding must find a mountain pass or won't connect.
const RAILWAY_MAX_HEIGHT = 70;
const RIVER_TYPE_MODIFIER = 1.5;
const ROUTE_TYPE_MODIFIERS: Record<string, number> = {
  "-1": 1, // coastline
  "-2": 1.8, // sea
  "-3": 4, // open sea
  "-4": 6, // ocean
  default: 8 // far ocean
};

export const UNNAMED_ROUTE = "Unnamed route segment";

// name generator data
const models: Record<string, Record<string, number>> = {
  roads: {
    burg_suffix: 3,
    prefix_suffix: 6,
    the_descriptor_prefix_suffix: 2,
    the_descriptor_burg_suffix: 1
  },
  trails: { burg_suffix: 8, prefix_suffix: 1, the_descriptor_burg_suffix: 1 },
  searoutes: {
    burg_suffix: 4,
    prefix_suffix: 2,
    the_descriptor_prefix_suffix: 1
  },
  railways: { burg_suffix: 2, prefix_suffix: 4, the_descriptor_prefix_suffix: 2 },
  airways: { burg_suffix: 1, prefix_suffix: 3, the_descriptor_prefix_suffix: 4 }
};

const prefixes: string[] = [
  "King",
  "Queen",
  "Military",
  "Old",
  "New",
  "Ancient",
  "Royal",
  "Imperial",
  "Great",
  "Grand",
  "High",
  "Silver",
  "Dragon",
  "Shadow",
  "Star",
  "Mystic",
  "Whisper",
  "Eagle",
  "Golden",
  "Crystal",
  "Enchanted",
  "Frost",
  "Moon",
  "Sun",
  "Thunder",
  "Phoenix",
  "Sapphire",
  "Celestial",
  "Wandering",
  "Echo",
  "Twilight",
  "Crimson",
  "Serpent",
  "Iron",
  "Forest",
  "Flower",
  "Whispering",
  "Eternal",
  "Frozen",
  "Rain",
  "Luminous",
  "Stardust",
  "Arcane",
  "Glimmering",
  "Jade",
  "Ember",
  "Azure",
  "Gilded",
  "Divine",
  "Shadowed",
  "Cursed",
  "Moonlit",
  "Sable",
  "Everlasting",
  "Amber",
  "Nightshade",
  "Wraith",
  "Scarlet",
  "Platinum",
  "Whirlwind",
  "Obsidian",
  "Ethereal",
  "Ghost",
  "Spike",
  "Dusk",
  "Raven",
  "Spectral",
  "Burning",
  "Verdant",
  "Copper",
  "Velvet",
  "Falcon",
  "Enigma",
  "Glowing",
  "Silvered",
  "Molten",
  "Radiant",
  "Astral",
  "Wild",
  "Flame",
  "Amethyst",
  "Aurora",
  "Shadowy",
  "Solar",
  "Lunar",
  "Whisperwind",
  "Fading",
  "Titan",
  "Dawn",
  "Crystalline",
  "Jeweled",
  "Sylvan",
  "Twisted",
  "Ebon",
  "Thorn",
  "Cerulean",
  "Halcyon",
  "Infernal",
  "Storm",
  "Eldritch",
  "Sapphire",
  "Crimson",
  "Tranquil",
  "Paved"
];

const descriptors = [
  "Great",
  "Shrouded",
  "Sacred",
  "Fabled",
  "Frosty",
  "Winding",
  "Echoing",
  "Serpentine",
  "Breezy",
  "Misty",
  "Rustic",
  "Silent",
  "Cobbled",
  "Cracked",
  "Shaky",
  "Obscure"
];

const suffixes: Record<string, Record<string, number>> = {
  roads: { road: 7, route: 3, way: 2, highway: 1 },
  trails: { trail: 4, path: 1, track: 1, pass: 1 },
  searoutes: { route: 5, lane: 2, passage: 1, "water way": 1 },
  railways: { railway: 5, railroad: 3, "rail line": 2, "iron road": 1 },
  airways: { airway: 4, "air route": 3, "flight path": 2, skyway: 1 }
};

export type RoutePoint = [x: number, y: number, cellId: number];

export interface Route {
  i: number;
  name?: string;
  group: string;
  feature: number;
  points: RoutePoint[];
  cells?: number[];
  merged?: boolean;
  length?: number;
  lock?: boolean;
  label?: Label;
  note?: string;
  airport?: number; // burg with the airport this airway departs from
  tags?: string[];
}

type RiverEdge = { riverId: number; fromIndex: number };

type RiverRun = {
  startIdx: number; // first route-cell index of the run
  endIdx: number; // last route-cell index of the run (shared with the next run at confluences)
  riverId: number;
  direction: 1 | -1; // +1 if the route runs downstream (source->mouth), -1 if upstream
  firstCanonicalIndexInRiver: number; // river.cells index of the run's source-most cell
};

class RoutesModule {
  private connections = new Set<number>(); // directed cell pairs, see pairKey
  private riverEdges: Map<number, Map<number, RiverEdge>> = new Map();
  private riversById: Map<number, River> = new Map();
  private riverGeometryCache: Map<number, { points: Point[]; anchorIndices: number[] }> = new Map();
  private impassable: Uint8Array = new Uint8Array(0);

  /** Rename a route */
  rename(routeId: number, name: string): void {
    const route = this.byId(routeId);
    if (!route) throw new Error(`Route ${routeId} does not exist`);
    const old = route.name;
    route.name = requireName(name);
    if (route.label?.text)
      route.label.text = replaceWholeWord(route.label.text, old ?? "", route.name) ?? route.label.text;
  }

  regenerate(): void {
    const lockedRoutes = pack.routes.filter(route => route.lock).map((route, index) => ({ ...route, i: index }));
    this.generate(lockedRoutes, Math.random());
    this.defineNames();
  }

  /** Name the routes that have no name: after the burgs they are named for have theirs */
  defineNames(): void {
    for (const route of pack.routes) route.name ??= this.generateName(route);
  }

  generate(lockedRoutes: Route[] = [], randomSeed?: number) {
    Math.random = Alea(randomSeed ?? options.map.seed);
    this.connections.clear();
    this.buildRiverEdges();
    this.impassable = this.getImpassableCells();
    lockedRoutes.forEach((route: Route) => {
      this.addConnections(route.points.map(p => p[2]));
    });

    pack.routes = this.createRoutesData(lockedRoutes);

    // Railways
    const pointsArray = this.preparePointsArray();
    const lockedRailways = lockedRoutes.filter(r => r.group === "railways");
    lockedRailways.forEach(r => {
      this.addConnections(r.points.map(p => p[2]));
    });
    for (const { feature, cells, merged } of this.mergeRoutes(this.generateRailwayRoutes())) {
      if (merged) continue;
      const points = this.getPoints("railways", cells!, pointsArray);
      pack.routes.push({ i: pack.routes.length, group: "railways", feature, points } as Route);
    }

    // Airways
    for (const { feature, cells, merged } of this.generateAirwayRoutes()) {
      if (merged) continue;
      const points = this.getPoints("airways", cells!, pointsArray);
      pack.routes.push({ i: pack.routes.length, group: "airways", feature, points } as Route);
    }

    pack.cells.routes = this.buildLinks(pack.routes);
  }

  /** Mask of the cells of impassable zones: no route or land journey crosses them */
  getImpassableCells(): Uint8Array {
    const mask = new Uint8Array(pack.cells.h.length);
    for (const zone of pack.zones ?? []) {
      if (zone.impassable) for (const cell of zone.cells) mask[cell] = 1;
    }
    return mask;
  }

  private sortBurgsByFeature(burgs: Burg[]) {
    const burgsByFeature: Record<number, Burg[]> = {};
    const capitalsByFeature: Record<number, Burg[]> = {};
    const portsByFeature: Record<number, Burg[]> = {};

    const addBurg = (collection: Record<number, Burg[]>, feature: number, burg: Burg) => {
      if (!collection[feature]) collection[feature] = [];
      collection[feature].push(burg);
    };

    for (const burg of burgs) {
      if (burg.i && !burg.removed) {
        const { feature, capital, port } = burg;
        if (feature === undefined) continue;
        addBurg(burgsByFeature, feature, burg);
        if (capital) addBurg(capitalsByFeature, feature, burg);
        if (port) addBurg(portsByFeature, port, burg);
      }
    }

    return { burgsByFeature, capitalsByFeature, portsByFeature };
  }

  // Urquhart graph is obtained by removing the longest edge from each triangle in the Delaunay triangulation
  // this gives us an aproximation of a desired road network, i.e. connections between burgs
  // code from https://observablehq.com/@mbostock/urquhart-graph
  private calculateUrquhartEdges(points: Point[]) {
    if (points.length < 2) return []; // No connection for less than 2 points
    if (points.length === 2) return [[0, 1]]; // Direct connection for exactly two points

    const score = (p0: number, p1: number) => distanceSquared(points[p0], points[p1]);

    const { halfedges, triangles } = Delaunator.from(points);
    const n = triangles.length;

    const removed = new Uint8Array(n);
    const edges = [];

    for (let e = 0; e < n; e += 3) {
      const p0 = triangles[e],
        p1 = triangles[e + 1],
        p2 = triangles[e + 2];

      const p01 = score(p0, p1),
        p12 = score(p1, p2),
        p20 = score(p2, p0);

      removed[
        p20 > p01 && p20 > p12
          ? Math.max(e + 2, halfedges[e + 2])
          : p12 > p01 && p12 > p20
            ? Math.max(e + 1, halfedges[e + 1])
            : Math.max(e, halfedges[e])
      ] = 1;
    }

    for (let e = 0; e < n; ++e) {
      if (e > halfedges[e] && !removed[e]) {
        const t0 = triangles[e];
        const t1 = triangles[e % 3 === 2 ? e - 2 : e + 1];
        edges.push([t0, t1]);
      }
    }

    return edges;
  }

  getLandPathCost(current: number, next: number) {
    if (pack.cells.h[next] < 20) return Infinity; // ignore water cells
    if (this.impassable[next]) return Infinity;

    const habitability = options.map.biomes[pack.cells.biome[next]].habitability;
    if (!habitability) return Infinity; // inhabitable cells are not passable (e.g. glacier)

    const distanceCost = distanceSquared(pack.cells.p[current], pack.cells.p[next]);
    const habitabilityModifier = 1 + Math.max(100 - habitability, 0) / 1000; // [1, 1.1];
    const heightModifier = 1 + Math.max(pack.cells.h[next] - 25, 0) / 25; // [1, 4]
    const connectionModifier = this.connections.has(pairKey(current, next)) ? 0.5 : 1;
    const burgModifier = pack.cells.burg[next] ? 1 : 3;

    const pathCost = distanceCost * habitabilityModifier * heightModifier * connectionModifier * burgModifier;
    return pathCost;
  }

  getWaterPathCost(current: number, next: number) {
    const { h, r, p, t, g } = pack.cells;
    if (this.impassable[next]) return Infinity;
    const connectionModifier = this.connections.has(pairKey(current, next)) ? 0.5 : 1;

    if (h[next] >= 20) {
      // land cell: only navigable via a river, and only along the actual river course
      if (!Rivers.isNavigable(next)) return Infinity;
      if (!this.riverEdges.get(current)?.has(next)) return Infinity;
      return distanceSquared(p[current], p[next]) * RIVER_TYPE_MODIFIER * connectionModifier;
    }

    // leaving a land cell into water
    if (h[current] >= 20) {
      if (r[current]) {
        // river-land cell: must follow the river's recorded outlet
        if (!this.riverEdges.get(current)?.has(next)) return Infinity;
      } else {
        // coastal port cell: must leave through its haven, the water cell the burg was shifted
        // towards — otherwise the rendered route cuts across the land to reach the burg
        const haven = pack.cells.haven?.[current];
        if (haven && haven !== next) return Infinity;
      }
    }
    if (grid.cells.temp[g[next]] < MIN_PASSABLE_SEA_TEMP) return Infinity;

    const distanceCost = distanceSquared(p[current], p[next]);
    const typeModifier = ROUTE_TYPE_MODIFIERS[t[next]] || ROUTE_TYPE_MODIFIERS.default;
    return distanceCost * typeModifier * connectionModifier;
  }

  private createCostEvaluator({
    isWater,
    hostileStates = new Set<number>(),
    mountainPenalty = 3,
    airway = false,
    maxHeight = Infinity,
    hostilePenalty = 8
  }: {
    isWater: boolean;
    hostileStates?: Set<number>;
    mountainPenalty?: number;
    airway?: boolean;
    maxHeight?: number;
    hostilePenalty?: number;
  }) {
    if (isWater) return this.getWaterPathCost.bind(this);

    const { connections, impassable } = this;
    return function getLandPathCostCustom(current: number, next: number) {
      if (pack.cells.h[next] < 20) return Infinity; // ignore water cells
      if (!airway && impassable[next]) return Infinity; // airways fly over impassable zones
      if (pack.cells.h[next] > maxHeight) return Infinity; // terrain too steep

      const habitability = options.map.biomes[pack.cells.biome[next]].habitability;
      if (!habitability) return Infinity; // inhabitable cells are not passable (e.g. glacier)

      const distanceCost = distanceSquared(pack.cells.p[current], pack.cells.p[next]);
      const habitabilityModifier = airway ? 1 : 1 + Math.max(100 - habitability, 0) / 1000; // [1, 1.1]
      const heightModifier = airway
        ? 1 + Math.max(pack.cells.h[next] - 25, 0) / 2000 // nearly flat for air
        : 1 + (Math.max(pack.cells.h[next] - 25, 25) / 25) * (mountainPenalty / 3); // [2, mP*4/3]
      const connectionModifier = connections.has(pairKey(current, next)) ? 0.5 : 1;
      const burgModifier = pack.cells.burg[next] ? 1 : 3;
      const hostileMod = hostileStates.has(pack.cells.state[next]) ? hostilePenalty : 1;

      return distanceCost * habitabilityModifier * heightModifier * connectionModifier * burgModifier * hostileMod;
    };
  }

  private getRouteSegments(pathCells: number[]) {
    const segments = [];
    let segment = [];

    for (let i = 0; i < pathCells.length; i++) {
      const cellId = pathCells[i];
      const nextCellId = pathCells[i + 1];
      const isConnected =
        this.connections.has(pairKey(cellId, nextCellId)) || this.connections.has(pairKey(nextCellId, cellId));

      if (isConnected) {
        if (segment.length) {
          // segment stepped into existing segment
          segment.push(pathCells[i]);
          segments.push(segment);
          segment = [];
        }
        continue;
      }

      segment.push(pathCells[i]);
    }

    if (segment.length > 1) segments.push(segment);

    return segments;
  }

  /** A water route may only reach its destination cell from a legitimate approach */
  private createWaterExitCheck(exit: number) {
    return (next: number, current?: number) => {
      if (next !== exit) return false;
      if (current === undefined) return true;
      // river port: approach along the river course
      if (this.riverEdges.get(current)?.has(next)) return true;
      // coastal port: approach only over water, through the haven the burg was shifted towards
      if (pack.cells.h[current] >= 20) return false;
      const haven = pack.cells.haven?.[exit];
      return !haven || current === haven;
    };
  }

  private findPathSegments({
    isWater,
    start,
    exit,
    hostileStates,
    mountainPenalty,
    airway,
    maxHeight,
    hostilePenalty
  }: {
    isWater: boolean;
    start: number;
    exit: number;
    hostileStates?: Set<number>;
    mountainPenalty?: number;
    airway?: boolean;
    maxHeight?: number;
    hostilePenalty?: number;
  }) {
    const getCost = this.createCostEvaluator({
      isWater,
      hostileStates,
      mountainPenalty,
      airway,
      maxHeight,
      hostilePenalty
    });
    const isExit = isWater ? this.createWaterExitCheck(exit) : (next: number) => next === exit;
    const pathCells = findPath(start, isExit, getCost, pack);
    if (!pathCells) return [];
    const segments = this.getRouteSegments(pathCells);
    return segments;
  }

  private getHostileStates(stateId: number): Set<number> {
    const state = pack.states[stateId];
    if (!state?.diplomacy) return new Set();
    const hostile = new Set<number>();
    (state.diplomacy as string[]).forEach((rel, otherId) => {
      if (rel === "Enemy" || rel === "Rival") hostile.add(otherId);
    });
    return hostile;
  }

  /**
   * Cell chain of a sea route between two cells, or null if they are not connected by water.
   * Follows the same rules as generated searoutes: ports are left and entered through their
   * haven, navigable rivers are passable, colder seas are not, and existing routes are cheap.
   */
  findWaterPath(start: number, exit: number): number[] | null {
    this.impassable = this.getImpassableCells();
    return this.findWaterCells(start, exit);
  }

  private findWaterCells(start: number, exit: number): number[] | null {
    return findPath(start, this.createWaterExitCheck(exit), this.getWaterPathCost.bind(this), pack);
  }

  /** Sea route geometry for a cell chain: burg positions at ports, meandering along river runs */
  getWaterPoints(cells: number[]): RoutePoint[] {
    // only the chain's own cells are read, so this skips preparePointsArray's whole-map allocation
    return this.addMeandering(
      cells,
      cells.map(cellId => this.getCellAnchor(cellId))
    );
  }

  private generateMainRoads() {
    log.time("generateMainRoads");
    const { capitalsByFeature } = this.sortBurgsByFeature(pack.burgs);
    const mainRoads: Route[] = [];

    for (const [key, featureCapitals] of Object.entries(capitalsByFeature)) {
      const points = featureCapitals.map(burg => [burg.x, burg.y] as Point);
      const urquhartEdges = this.calculateUrquhartEdges(points);
      urquhartEdges.forEach(([fromId, toId]) => {
        const burgA = featureCapitals[fromId];
        const burgB = featureCapitals[toId];
        const stateA = burgA.state ?? 0;
        const stateB = burgB.state ?? 0;

        if (stateA && stateB && stateA !== stateB) {
          const rel = (pack.states[stateA]?.diplomacy as string[] | undefined)?.[stateB] ?? "Neutral";
          const allowed = ["Ally", "Friendly", "Vassal", "Suzerain"];
          if (!allowed.includes(rel)) return;
        }

        const hostileStates = stateA ? this.getHostileStates(stateA) : new Set<number>();
        const start = burgA.cell!;
        const exit = burgB.cell!;
        const segments = this.findPathSegments({
          isWater: false,
          start,
          exit,
          hostileStates
        });
        for (const segment of segments) {
          this.addConnections(segment);
          mainRoads.push({ feature: Number(key), cells: segment } as Route);
        }
      });
    }

    log.timeEnd("generateMainRoads");
    return mainRoads;
  }

  private addConnections(segment: number[]) {
    for (let i = 0; i < segment.length; i++) {
      const cellId = segment[i];
      const nextCellId = segment[i + 1];
      if (nextCellId !== undefined) {
        this.connections.add(pairKey(cellId, nextCellId));
        this.connections.add(pairKey(nextCellId, cellId));
      }
    }
  }

  private generateTrails() {
    log.time("generateTrails");
    const { burgsByFeature } = this.sortBurgsByFeature(pack.burgs);
    const trails: Route[] = [];

    for (const [key, featureBurgs] of Object.entries(burgsByFeature)) {
      const points = featureBurgs.map(burg => [burg.x, burg.y] as Point);
      const urquhartEdges = this.calculateUrquhartEdges(points);
      urquhartEdges.forEach(([fromId, toId]) => {
        const start = featureBurgs[fromId].cell;
        const exit = featureBurgs[toId].cell;

        const segments = this.findPathSegments({ isWater: false, start, exit });
        for (const segment of segments) {
          this.addConnections(segment);
          trails.push({ feature: Number(key), cells: segment } as Route);
        }
      });
    }

    log.timeEnd("generateTrails");
    return trails;
  }

  private generateSeaRoutes() {
    log.time("generateSeaRoutes");
    const { portsByFeature } = this.sortBurgsByFeature(pack.burgs);
    const seaRoutes: Route[] = [];

    for (const [featureId, featurePorts] of Object.entries(portsByFeature)) {
      const points = featurePorts.map(burg => [burg.x, burg.y] as Point);
      const urquhartEdges = this.calculateUrquhartEdges(points);

      urquhartEdges.forEach(([fromId, toId]) => {
        const start = featurePorts[fromId].cell;
        const exit = featurePorts[toId].cell;
        const segments = this.findPathSegments({ isWater: true, start, exit });
        for (const segment of segments) {
          this.addConnections(segment);
          seaRoutes.push({ feature: Number(featureId), cells: segment } as Route);
        }
      });
    }

    log.timeEnd("generateSeaRoutes");
    return seaRoutes;
  }

  private getAdvancementContext() {
    const valid = pack.states.filter((s: State) => s?.i && !s.removed && (s.burgs ?? 0) > 0);

    const sorted = (arr: number[]) => [...arr].sort((a, b) => a - b);
    const median = (arr: number[]) => arr[Math.floor(arr.length / 2)] ?? 0;

    // Average burg size: urban population points per burg (size-neutral)
    const avgBurgSizes = sorted(valid.map((s: State) => (s.urban ?? 0) / s.burgs!));
    // Total population (not density — large countries shouldn't be penalized for area)
    const totalPops = sorted(
      valid.map(
        (s: State) =>
          (s.rural ?? 0) * options.map.units.population.scale +
          (s.urban ?? 0) * options.map.units.population.scale * options.map.units.population.urbanization.rate
      )
    );

    return {
      medianAvgBurgSize: Math.max(median(avgBurgSizes), 1e-6),
      medianTotalPop: Math.max(median(totalPops), 1e-6)
    };
  }

  private formScore(form: string): number {
    const scores: Record<string, number> = {
      Union: 25,
      Republic: 22,
      Democracy: 22,
      Federation: 23,
      Oligarchy: 16,
      Constitutional: 18,
      Parliamentary: 18,
      Monarchy: 12,
      Kingdom: 12,
      Empire: 10,
      Duchy: 10,
      Sultanate: 10,
      Caliphate: 10,
      Shogunate: 11,
      Theocracy: 8,
      Papacy: 8,
      Imamate: 8,
      Despotism: 5,
      Dictatorship: 5,
      Tribal: 4,
      Horde: 3,
      Chiefdom: 5,
      Clan: 4,
      Anarchy: 0
    };
    return scores[form] ?? 8;
  }

  getAdvancementDetails(state: State, ctx?: ReturnType<RoutesModule["getAdvancementContext"]>) {
    const context = ctx ?? this.getAdvancementContext();

    const { scale, urbanization } = options.map.units.population;
    const rural = (state.rural ?? 0) * scale;
    const urban = (state.urban ?? 0) * scale * urbanization.rate;
    const totalPop = rural + urban;

    const urbRate = totalPop > 0 ? urban / totalPop : 0;
    const urbScore = Math.round(urbRate * 35);

    const avgBurgSize = (state.burgs ?? 0) > 0 ? (state.urban ?? 0) / state.burgs! : 0;
    const burgScore = Math.min(Math.round((avgBurgSize / context.medianAvgBurgSize) * 10), 20);

    const popScore = Math.min(Math.round((totalPop / context.medianTotalPop) * 10), 20);

    const formPts = this.formScore(state.form ?? "");

    const score = Math.min(urbScore + burgScore + popScore + formPts, 100);
    const tier = score >= 70 ? "Advanced" : score >= 40 ? "Industrial" : "Pre-industrial";

    return { score, urbScore, burgScore, popScore, formPts, tier };
  }

  private computeAdvancement(state: State, ctx: ReturnType<RoutesModule["getAdvancementContext"]>): number {
    return this.getAdvancementDetails(state, ctx).score;
  }

  private generateRailwayRoutes(): Route[] {
    log.time("generateRailwayRoutes");
    const railways: Route[] = [];
    const ctx = this.getAdvancementContext();
    const RAILWAY_THRESHOLD = 40;

    const qualifyingStates = pack.states.filter(
      (s: State) => s?.i && !s.removed && this.computeAdvancement(s, ctx) >= RAILWAY_THRESHOLD
    );

    for (const state of qualifyingStates) {
      const advScore = this.computeAdvancement(state, ctx);
      const maxBurgs = Math.min(Math.ceil(advScore / 20), 6);

      const stateBurgs = pack.burgs
        .filter(
          (b: Burg) =>
            b?.i && !b.removed && b.state === state.i && (b.capital || b.station === 1 || (b.population ?? 0) > 2)
        )
        .sort((a: Burg, b: Burg) => (b.population ?? 0) - (a.population ?? 0))
        .slice(0, maxBurgs);

      // Also include manually-set station burgs not yet in the list
      const stationBurgs = pack.burgs.filter(
        (b: Burg) =>
          b?.i && !b.removed && b.state === state.i && b.station === 1 && !stateBurgs.some((sb: Burg) => sb.i === b.i)
      );
      stateBurgs.push(...stationBurgs);

      if (stateBurgs.length < 2) continue;

      const hostileStates = this.getHostileStates(state.i);
      const points = stateBurgs.map((b: Burg) => [b.x, b.y] as Point);
      const edges: [number, number][] =
        stateBurgs.length === 2 ? [[0, 1]] : (this.calculateUrquhartEdges(points) as [number, number][]);

      edges.forEach(([fromId, toId]) => {
        const segments = this.findPathSegments({
          isWater: false,
          start: stateBurgs[fromId].cell!,
          exit: stateBurgs[toId].cell!,
          mountainPenalty: 8,
          maxHeight: RAILWAY_MAX_HEIGHT,
          hostileStates,
          hostilePenalty: 60
        });
        for (const seg of segments) {
          this.addConnections(seg);
          railways.push({ feature: state.center, cells: seg } as Route);
        }
      });
    }

    // Connect all manually-set station burgs grouped by land feature (not state).
    // This ensures stations in different states on the same continent are linked.
    const qualifyingStateIds = new Set(qualifyingStates.map((s: State) => s.i));
    const manualStationsByFeature = new Map<number, Burg[]>();
    pack.burgs.forEach((b: Burg) => {
      if (!b?.i || b.removed || b.station !== 1) return;
      if (qualifyingStateIds.has(b.state!)) return; // already handled per-state above
      const feature = pack.cells.f[b.cell] as number;
      if (!manualStationsByFeature.has(feature)) manualStationsByFeature.set(feature, []);
      manualStationsByFeature.get(feature)!.push(b);
    });
    for (const [feature, stations] of manualStationsByFeature) {
      if (stations.length < 2) continue;
      const points = stations.map((b: Burg) => [b.x, b.y] as Point);
      const edges: [number, number][] =
        stations.length === 2 ? [[0, 1]] : (this.calculateUrquhartEdges(points) as [number, number][]);
      edges.forEach(([fromId, toId]) => {
        const segments = this.findPathSegments({
          isWater: false,
          start: stations[fromId].cell!,
          exit: stations[toId].cell!,
          mountainPenalty: 8,
          maxHeight: RAILWAY_MAX_HEIGHT
        });
        for (const seg of segments) {
          this.addConnections(seg);
          railways.push({ feature, cells: seg } as Route);
        }
      });
    }

    // Cross-border railways between qualifying states
    for (let ai = 0; ai < qualifyingStates.length; ai++) {
      const stateA = qualifyingStates[ai];
      for (let bi = ai + 1; bi < qualifyingStates.length; bi++) {
        const stateB = qualifyingStates[bi];
        const rel = (stateA.diplomacy as string[] | undefined)?.[stateB.i] ?? "Neutral";

        if (rel === "Enemy" || rel === "Rival") {
          // Rare contested line — roughly 10% chance, capitals only
          if (Math.random() > 0.1) continue;
        } else if (rel !== "Ally") {
          continue;
        }

        const capA = pack.burgs[stateA.capital];
        const capB = pack.burgs[stateB.capital];
        if (!capA || !capB || capA.removed || capB.removed) continue;

        const segments = this.findPathSegments({
          isWater: false,
          start: capA.cell!,
          exit: capB.cell!,
          mountainPenalty: 8,
          maxHeight: RAILWAY_MAX_HEIGHT
        });
        for (const seg of segments) {
          this.addConnections(seg);
          railways.push({ feature: capA.feature as number, cells: seg } as Route);
        }
      }
    }

    log.timeEnd("generateRailwayRoutes");
    return railways;
  }

  generateRailways() {
    const locked = pack.routes.filter((r: Route) => r.lock && r.group === "railways");
    this.connections.clear();
    this.impassable = this.getImpassableCells();
    locked.forEach((r: Route) => {
      this.addConnections(r.points.map(p => p[2]));
    });

    pack.routes = pack.routes.filter((r: Route) => r.group !== "railways" || r.lock);
    const pointsArray = this.preparePointsArray();

    for (const { feature, cells, merged } of this.mergeRoutes(this.generateRailwayRoutes())) {
      if (merged) continue;
      const points = this.getPoints("railways", cells!, pointsArray);
      pack.routes.push({ i: pack.routes.length, group: "railways", feature, points } as Route);
    }
    pack.cells.routes = this.buildLinks(pack.routes);
  }

  private generateAirwayRoutes(): Route[] {
    log.time("generateAirwayRoutes");
    const airways: Route[] = [];
    const ctx = this.getAdvancementContext();
    const AIRWAY_THRESHOLD = 70;

    const qualifyingStates = pack.states.filter(
      (s: State) => s?.i && !s.removed && this.computeAdvancement(s, ctx) >= AIRWAY_THRESHOLD
    );
    const qualifyingStateIds = new Set(qualifyingStates.map((s: State) => s.i));

    // Dedup helper — airways are undirected, so canonicalise the key
    const addedPairs = new Set<string>();
    const addRoute = (a: Burg, b: Burg) => {
      const key = a.i < b.i ? `${a.i}-${b.i}` : `${b.i}-${a.i}`;
      if (addedPairs.has(key)) return;
      addedPairs.add(key);
      airways.push({ feature: a.feature as number, cells: [a.cell!, b.cell!] } as Route);
    };

    // Collect airports per state: capital is always index-0, manual airports follow.
    const airportsByState: Record<number, Burg[]> = {};
    for (const state of qualifyingStates) {
      const capital = pack.burgs[state.capital];
      if (!capital || capital.removed) continue;
      const airports: Burg[] = [capital];
      for (const b of pack.burgs) {
        if (b?.i && !b.removed && b.state === state.i && b.airport === 1 && b.i !== state.capital) airports.push(b);
      }
      airportsByState[state.i] = airports;
    }

    // ── Phase 1: Within-state routes ─────────────────────────────────────────
    // Capital connects directly to every manual airport (guaranteed hub spoke).
    // Non-capital airports also get Urquhart edges between themselves.
    for (const stateId of Object.keys(airportsByState).map(Number)) {
      const airports = airportsByState[stateId];
      if (airports.length < 2) continue;
      const capital = airports[0];

      for (let i = 1; i < airports.length; i++) addRoute(capital, airports[i]);

      const nonCapitals = airports.slice(1);
      if (nonCapitals.length >= 3) {
        const pts = nonCapitals.map((b: Burg) => [b.x, b.y] as Point);
        (this.calculateUrquhartEdges(pts) as [number, number][]).forEach(([fi, ti]) => {
          addRoute(nonCapitals[fi], nonCapitals[ti]);
        });
      } else if (nonCapitals.length === 2) {
        addRoute(nonCapitals[0], nonCapitals[1]);
      }
    }

    // ── Shared helpers ────────────────────────────────────────────────────────
    // Relation weight: higher = more likely to open a route.  0 = never.
    const relWeight = (rel: string): number =>
      (({ Ally: 1.0, Friendly: 0.8, Vassal: 0.65, Suzerain: 0.65, Neutral: 0.35 }) as Record<string, number>)[rel] ?? 0;

    const refDist = Math.hypot(options.map.graph.width, options.map.graph.height);

    // Score = relWeight × distanceFactor — pure product so BOTH axes matter.
    // Neither a very hostile nor a very distant pair will generate a route.
    const pairScore = (rw: number, dist: number, halfLifeFraction: number) =>
      rw * Math.exp(-dist / (refDist * halfLifeFraction));

    // ── Phase 2: Capital-to-capital international routes ──────────────────────
    // No cap — a capital can have as many routes as the scoring warrants.
    // Pairs with score ≥ 0.5 always connect; below that probability ∝ score.
    for (let ai = 0; ai < qualifyingStates.length; ai++) {
      const sA = qualifyingStates[ai];
      if (!airportsByState[sA.i]) continue;
      const capA = pack.burgs[sA.capital];
      if (!capA || capA.removed) continue;
      for (let bi = ai + 1; bi < qualifyingStates.length; bi++) {
        const sB = qualifyingStates[bi];
        if (!airportsByState[sB.i]) continue;
        const capB = pack.burgs[sB.capital];
        if (!capB || capB.removed) continue;
        const rel = (sA.diplomacy as string[] | undefined)?.[sB.i] ?? "Neutral";
        const rw = relWeight(rel);
        if (rw === 0) continue; // Enemy / Rival — no flights
        const dist = Math.hypot(capA.x - capB.x, capA.y - capB.y);
        const score = pairScore(rw, dist, 0.4);
        if (score < 0.5 && Math.random() > score * 1.8) continue;
        addRoute(capA, capB);
      }
    }

    // ── Phase 3: Large manual airports → international destinations ───────────
    // Top-third of non-capital airports by population may reach other-state
    // capitals if they are close and diplomatically compatible.
    // The per-airport cap scales with how large the city is relative to the
    // median burg size, so a truly big city can have more flights than a small one.
    const nonCapAirports = pack.burgs.filter(
      (b: Burg) =>
        b?.i &&
        !b.removed &&
        b.airport === 1 &&
        qualifyingStateIds.has(b.state!) &&
        pack.burgs[pack.states[b.state!]?.capital ?? 0]?.i !== b.i
    );

    if (nonCapAirports.length > 0) {
      const pops = nonCapAirports.map((b: Burg) => b.population ?? 0).sort((a: number, b: number) => b - a);
      // Only the top 20% of non-capital airports get international routes
      const bigThreshold = pops[Math.floor(pops.length * 0.2)] ?? 0;

      for (const airport of nonCapAirports) {
        const pop = airport.population ?? 0;
        if (pop < bigThreshold || pop === 0) continue;
        const homeState = pack.states[airport.state as number];
        if (!homeState) continue;

        for (const other of qualifyingStates) {
          if (other.i === airport.state) continue;
          const otherCap = pack.burgs[other.capital];
          if (!otherCap || otherCap.removed) continue;
          const rel = (homeState.diplomacy as string[] | undefined)?.[other.i] ?? "Neutral";
          const rw = relWeight(rel);
          if (rw === 0) continue;
          const dist = Math.hypot(airport.x - otherCap.x, airport.y - otherCap.y);
          // Shorter half-life (0.15) and higher minimum score than capitals
          const score = pairScore(rw, dist, 0.15);
          if (score < 0.2) continue;
          if (Math.random() > score * 1.5) continue;
          addRoute(airport, otherCap);
        }
      }
    }

    // ── Phase 4: Manual airports from non-qualifying states ───────────────────
    // Connect them among themselves via Urquhart.
    const manualNonQual = pack.burgs.filter(
      (b: Burg) => b?.i && !b.removed && b.airport === 1 && !qualifyingStateIds.has(b.state!)
    );
    if (manualNonQual.length >= 2) {
      const pts = manualNonQual.map((b: Burg) => [b.x, b.y] as Point);
      const edges: [number, number][] =
        manualNonQual.length === 2 ? [[0, 1]] : (this.calculateUrquhartEdges(pts) as [number, number][]);
      edges.forEach(([fi, ti]) => {
        addRoute(manualNonQual[fi], manualNonQual[ti]);
      });
    }

    log.timeEnd("generateAirwayRoutes");
    return airways;
  }

  generateAirways() {
    pack.routes = pack.routes.filter((r: Route) => r.group !== "airways" || r.lock);
    this.impassable = this.getImpassableCells();
    const pointsArray = this.preparePointsArray();

    for (const { feature, cells, merged } of this.generateAirwayRoutes()) {
      if (merged) continue;
      const points = this.getPoints("airways", cells!, pointsArray);
      pack.routes.push({ i: pack.routes.length, group: "airways", feature, points } as Route);
    }
    pack.cells.routes = this.buildLinks(pack.routes);
  }

  private preparePointsArray(): Point[] {
    return pack.cells.p.map((_point, cellId) => this.getCellAnchor(cellId));
  }

  /** the anchors of a path's own cells, indexed by cell: one route needs no whole-map array */
  private getPathAnchors(cells: number[]): Point[] {
    const anchors: Point[] = [];
    for (const cell of cells) anchors[cell] = this.getCellAnchor(cell);
    return anchors;
  }

  /** The point a route passes through in a cell: the burg's position at a port, the cell centre otherwise */
  private getCellAnchor(cellId: number): Point {
    const { cells, burgs } = pack;
    const burgId = cells.burg[cellId];
    if (burgId) return [burgs[burgId].x, burgs[burgId].y];
    const [x, y] = cells.p[cellId];
    return [x, y];
  }

  // Group consecutive route cells that follow a single river in one direction into maximal runs.
  // A run ends at a confluence (riverId change) or when the route leaves the river course; the
  // confluence cell is shared as the last cell of one run and the first of the next.
  private findRiverRuns(cells: number[]): RiverRun[] {
    const runs: RiverRun[] = [];

    let k = 0;
    while (k < cells.length - 1) {
      const edge = this.riverEdges.get(cells[k])?.get(cells[k + 1]);
      const reverseEdge = edge ? this.riverEdges.get(cells[k + 1])?.get(cells[k]) : undefined;
      if (!edge || !reverseEdge) {
        k++;
        continue;
      }

      const direction: 1 | -1 = reverseEdge.fromIndex === edge.fromIndex + 1 ? 1 : -1;
      const { riverId } = edge;
      let endIdx = k + 1;
      let prevToIndex = reverseEdge.fromIndex;

      // Extend the run while each step stays on the same river, contiguous and same-direction.
      while (endIdx + 1 < cells.length) {
        const ahead = this.riverEdges.get(cells[endIdx])?.get(cells[endIdx + 1]);
        if (!ahead || ahead.riverId !== riverId || ahead.fromIndex !== prevToIndex) break;
        const aheadReverse = this.riverEdges.get(cells[endIdx + 1])?.get(cells[endIdx]);
        if (!aheadReverse || aheadReverse.fromIndex - ahead.fromIndex !== direction) break;
        prevToIndex = aheadReverse.fromIndex;
        endIdx++;
      }

      const firstCanonicalIndexInRiver = direction === 1 ? edge.fromIndex : prevToIndex;
      runs.push({ startIdx: k, endIdx, riverId, direction, firstCanonicalIndexInRiver });
      k = endIdx;
    }

    return runs;
  }

  private getRiverGeometry(river: River): { points: Point[]; anchorIndices: number[] } {
    const cached = this.riverGeometryCache.get(river.i);
    if (cached) return cached;

    const geometry = Rivers.getCourse(river.cells, river.points);

    this.riverGeometryCache.set(river.i, geometry);
    return geometry;
  }

  private emitRiverRun(run: RiverRun, cells: number[], result: RoutePoint[]): void {
    const runCells = cells.slice(run.startIdx, run.endIdx + 1);
    const river = this.riversById.get(run.riverId);
    if (!river) return;

    const { points, anchorIndices } = this.getRiverGeometry(river);

    const lo = run.firstCanonicalIndexInRiver;
    const hi = lo + runCells.length - 1;
    const startPoint = anchorIndices[lo];
    const endPoint = anchorIndices[hi];
    let slicePoints: Point[] = points.slice(startPoint, endPoint + 1).map(point => [point[0], point[1]]);
    let sliceAnchorIndices = anchorIndices.slice(lo, hi + 1).map(idx => idx - startPoint);

    // Reverse for upstream routes so the output runs in route order.
    if (run.direction === -1) {
      const total = slicePoints.length;
      slicePoints = slicePoints.slice().reverse();
      sliceAnchorIndices = sliceAnchorIndices
        .slice()
        .reverse()
        .map(idx => total - 1 - idx);
    }

    let nextAnchorPtr = 0;
    let currentCellId = runCells[0];
    const skipFirst = result.length > 0 && result[result.length - 1][2] === runCells[0];
    for (let pk = 0; pk < slicePoints.length; pk++) {
      if (nextAnchorPtr < sliceAnchorIndices.length && sliceAnchorIndices[nextAnchorPtr] === pk) {
        currentCellId = runCells[nextAnchorPtr];
        nextAnchorPtr++;
      }
      if (pk === 0 && skipFirst) continue;
      result.push([slicePoints[pk][0], slicePoints[pk][1], currentCellId]);
    }
  }

  addMeandering(cells: number[], anchors: Point[]): RoutePoint[] {
    const runs = this.findRiverRuns(cells);
    const result: RoutePoint[] = [];
    let runPtr = 0;
    let i = 0;

    while (i < cells.length) {
      if (runPtr < runs.length && runs[runPtr].startIdx === i) {
        const run = runs[runPtr++];
        this.emitRiverRun(run, cells, result);
        i = run.endIdx; // the run's last cell may start the next run (confluence)
      } else {
        const alreadyEmitted = result.length > 0 && result[result.length - 1][2] === cells[i];
        if (!alreadyEmitted) result.push([anchors[i][0], anchors[i][1], cells[i]]);
        i++;
      }
    }

    return result;
  }

  private getPoints(group: string, cells: number[], points: Point[]): RoutePoint[] {
    if (group === "searoutes") {
      const anchors = cells.map(cellId => points[cellId]);
      return this.addMeandering(cells, anchors);
    }

    // resolve sharp angles
    const data = cells.map((cellId): RoutePoint => [...points[cellId], cellId]);
    for (let i = 1; i < cells.length - 1; i++) {
      const cellId = cells[i];
      if (pack.cells.burg[cellId]) continue;

      const [prevX, prevY] = data[i - 1];
      const [currX, currY] = data[i];
      const [nextX, nextY] = data[i + 1];

      const dAx = prevX - currX;
      const dAy = prevY - currY;
      const dBx = nextX - currX;
      const dBy = nextY - currY;
      const angle = Math.abs((Math.atan2(dAx * dBy - dAy * dBx, dAx * dBx + dAy * dBy) * 180) / Math.PI);

      if (angle < ROUTES_SHARP_ANGLE) {
        const middleX = (prevX + nextX) / 2;
        const middleY = (prevY + nextY) / 2;
        let newX: number, newY: number;

        if (angle < ROUTES_VERY_SHARP_ANGLE) {
          newX = rn((currX + middleX * 2) / 3, 2);
          newY = rn((currY + middleY * 2) / 3, 2);
        } else {
          newX = rn((currX + middleX) / 2, 2);
          newY = rn((currY + middleY) / 2, 2);
        }

        if (Pack.findCell(newX, newY) === cellId) {
          data[i] = [newX, newY, cellId];
          points[cellId] = [data[i][0], data[i][1]]; // change cell coordinate for all routes
        }
      }
    }

    return data;
  }

  // merge routes so that the last cell of one route is the first cell of the next route
  private mergeRoutes(routes: Route[]): Route[] {
    const byStart = new Map<number, number[]>(); // route indices by first cell, ascending
    routes.forEach(({ cells }, index) => {
      const start = cells!.at(0)!;
      byStart.get(start)?.push(index) ?? byStart.set(start, [index]);
    });

    for (let routesMerged = 1; routesMerged; ) {
      routesMerged = 0;
      for (let i = 0; i < routes.length; i++) {
        const thisRoute = routes[i];
        if (thisRoute.merged) continue;

        // the next unmerged route after the last one joined that starts where this one ends
        for (let j = i; ; ) {
          const next = byStart.get(thisRoute.cells!.at(-1)!)?.find(k => k > j && !routes[k].merged);
          if (next === undefined) break;
          routesMerged++;
          thisRoute.cells = thisRoute.cells!.concat(routes[next].cells!.slice(1));
          routes[next].merged = true;
          j = next;
        }
      }
    }

    return routes;
  }

  private createRoutesData(routes: Route[]) {
    const seaRoutes = this.generateSeaRoutes();
    const mainRoads = this.generateMainRoads();
    const trails = this.generateTrails();
    const pointsArray = this.preparePointsArray();

    for (const { feature, cells, merged } of this.mergeRoutes(mainRoads)) {
      if (merged) continue;
      const points = this.getPoints("roads", cells!, pointsArray);
      routes.push({ i: routes.length, group: "roads", feature, points, tags: [] });
    }

    for (const { feature, cells, merged } of this.mergeRoutes(trails)) {
      if (merged) continue;
      const points = this.getPoints("trails", cells!, pointsArray);
      routes.push({ i: routes.length, group: "trails", feature, points, tags: [] });
    }

    for (const { feature, cells, merged } of this.mergeRoutes(seaRoutes)) {
      if (merged) continue;
      const points = this.getPoints("searoutes", cells!, pointsArray);
      routes.push({ i: routes.length, group: "searoutes", feature, points, tags: [] });
    }

    return routes;
  }

  // direction-aware river graph derived from pack.rivers
  private buildRiverEdges() {
    this.riverEdges = new Map();
    this.riversById = new Map();
    this.riverGeometryCache = new Map();
    for (const river of pack.rivers) {
      this.riversById.set(river.i, river);
      if (!river.cells || river.cells.length < 2) continue;
      for (let i = 0; i < river.cells.length - 1; i++) {
        const a = river.cells[i];
        const b = river.cells[i + 1];
        if (a < 0 || b < 0) continue;
        if (!this.riverEdges.has(a)) this.riverEdges.set(a, new Map());
        if (!this.riverEdges.has(b)) this.riverEdges.set(b, new Map());
        this.riverEdges.get(a)!.set(b, { riverId: river.i, fromIndex: i });
        this.riverEdges.get(b)!.set(a, { riverId: river.i, fromIndex: i + 1 });
      }
    }
  }

  /** custom route groups (old maps, the route groups editor) can miss a style entry - without
   * one the style editor's edits are DOM-only and presets drop the group */
  ensureRouteGroupStyles(): void {
    const { groups } = styles.routes;
    const template = groups.roads || Object.values(groups)[0];
    if (!template) return;
    // presets are also applied on initial page load, before any map (and its routes) exists
    for (const group of new Set((pack.routes ?? []).map(route => route.group))) {
      if (!groups[group]) groups[group] = structuredClone(template);
    }
  }

  buildLinks(routes: Route[]): Record<number, Record<number, number>> {
    const links: Record<number, Record<number, number>> = {};

    for (const { points, i: routeId } of routes) {
      const cells = points.map(p => p[2]);

      for (let i = 0; i < cells.length - 1; i++) {
        const cellId = cells[i];
        const nextCellId = cells[i + 1];

        if (cellId !== nextCellId) {
          if (!links[cellId]) links[cellId] = {};
          links[cellId][nextCellId] = routeId;

          if (!links[nextCellId]) links[nextCellId] = {};
          links[nextCellId][cellId] = routeId;
        }
      }
    }

    return links;
  }

  // utility functions
  isConnected(cellId: number): boolean {
    const routes = pack.cells.routes;
    return routes[cellId] && Object.keys(routes[cellId]).length > 0;
  }

  getNextId() {
    return pack.routes.length ? Math.max(...pack.routes.map(r => r.i)) + 1 : 0;
  }

  /** Give each cell off the routes system a trail to it by land */
  connect(...cellIds: number[]): void {
    this.impassable = this.getImpassableCells();
    for (const cellId of cellIds) this.connectCell(cellId);
  }

  private connectCell(cellId: number): void {
    const getCost = this.createCostEvaluator({ isWater: false });
    const isExit = (c: number) => isLand(c, pack) && this.isConnected(c);
    const pathCells = findPath(cellId, isExit, getCost, pack);
    if (!pathCells) return;

    const points = this.getPoints("trails", pathCells, this.getPathAnchors(pathCells));
    const feature = pack.cells.f[cellId];
    const routeId = this.getNextId();
    const newRoute: Route = { i: routeId, group: "trails", feature, points, tags: [] };
    pack.routes.push(newRoute);

    const addConnection = (from: number, to: number, routeId: number) => {
      const routes = pack.cells.routes;

      if (!routes[from]) routes[from] = {};
      routes[from][to] = routeId;

      if (!routes[to]) routes[to] = {};
      routes[to][from] = routeId;
    };

    for (let i = 0; i < pathCells.length; i++) {
      const currentCell = pathCells[i];
      const nextCellId = pathCells[i + 1];
      if (nextCellId !== undefined) addConnection(currentCell, nextCellId, routeId);
    }
  }

  areConnected(from: number, to: number): boolean {
    const routeId = pack.cells.routes[from]?.[to];
    return routeId !== undefined;
  }

  getRoute(from: number, to: number) {
    const routeId = pack.cells.routes[from]?.[to];
    if (routeId === undefined) return null;

    const route = this.byId(routeId);
    if (!route) return null;

    return route;
  }

  hasRoad(cellId: number): boolean {
    const connections = pack.cells.routes[cellId];
    if (!connections) return false;

    return Object.values(connections).some(routeId => {
      const route = this.byId(routeId);
      if (!route) return false;
      return route.group === "roads";
    });
  }

  isCrossroad(cellId: number): boolean {
    const connections = pack.cells.routes[cellId];
    if (!connections) return false;
    if (Object.keys(connections).length > 3) return true;
    const roadConnections = Object.values(connections).filter(routeId => {
      const route = this.byId(routeId);
      return route?.group === "roads";
    });
    return roadConnections.length > 2;
  }

  /** Build a route between two burgs along the cheapest path: roads and trails by land, searoutes by water. Returns its id */
  add(fromBurgId: number, toBurgId: number, group: string): number {
    const groups = Object.keys(styles.routes.groups);
    requireOneOf(group, groups, "The group");
    const [from, to] = [fromBurgId, toBurgId].map(id => {
      const burg = pack.burgs[id];
      if (!id || !burg || burg.removed) throw new Error(`Burg ${id} does not exist`);
      return burg;
    });
    if (from === to) throw new Error("A route connects two different burgs");

    const isWater = group === "searoutes";
    this.impassable = this.getImpassableCells();
    const cells = isWater
      ? this.findWaterCells(from.cell, to.cell)
      : findPath(from.cell, (next: number) => next === to.cell, this.getLandPathCost.bind(this), pack);
    if (!cells) throw new Error(`There is no ${isWater ? "water" : "land"} path from burg ${from.i} to burg ${to.i}`);

    const points = isWater ? this.getWaterPoints(cells) : this.getPoints(group, cells, this.getPathAnchors(cells));
    const i = this.getNextId();
    const route: Route = { i, group, feature: pack.cells.f[from.cell], points, tags: [] };
    route.name = this.generateName(route);
    pack.routes.push(route);
    const links = pack.cells.routes;
    for (let index = 0; index < cells.length - 1; index++) {
      const [a, b] = [cells[index], cells[index + 1]];
      links[a] = { ...links[a], [b]: i };
      links[b] = { ...links[b], [a]: i };
    }
    return i;
  }

  /** Move a route to another route group, such as roads, trails or searoutes */
  setGroup(routeId: number, group: string): void {
    this.living(routeId).group = requireOneOf(group, Object.keys(styles.routes.groups), "The group");
  }

  /** Lock a route so regeneration keeps it, or unlock it */
  setLocked(routeId: number, locked: boolean): void {
    const route = this.living(routeId);
    if (locked) route.lock = true;
    else delete route.lock;
  }

  /** Draw a route in a group through map points [x, y], each in the cell under it. Returns its id */
  create(points: number[][], group: string): number {
    requireOneOf(group, Object.keys(styles.routes.groups), "The group");
    if (!Array.isArray(points) || points.length < 2) throw new Error("A route needs at least 2 points");
    const routePoints = points.map((point): RoutePoint => {
      if (!Array.isArray(point)) throw new Error("A route point is [x, y]");
      const [x, y] = point;
      return [rn(x, 2), rn(y, 2), Pack.requireCell(x, y)];
    });
    const i = this.getNextId();
    pack.routes.push({ i, group, feature: pack.cells.f[routePoints[0][2]], points: routePoints, tags: [] });
    this.link(routePoints, i);
    return i;
  }

  /** Split a route at one of its inner points: the route ends there and a new one of the same group goes on. Returns the new id */
  split(routeId: number, pointIndex: number): number {
    const route = this.living(routeId);
    if (!Number.isInteger(pointIndex) || pointIndex < 1 || pointIndex > route.points.length - 2)
      throw new Error(`Point ${pointIndex} is not an inner point of route ${routeId}; points are counted from 0`);
    const tail = route.points.slice(pointIndex);
    route.points = route.points.slice(0, pointIndex + 1);
    const i = this.getNextId();
    pack.routes.push({
      i,
      group: route.group,
      feature: route.feature,
      name: route.name,
      points: tail,
      tags: [...(route.tags ?? [])]
    } as Route);
    this.link(tail, i);
    return i;
  }

  /** Join a route of the same group that starts or ends where this one starts or ends; the other route is removed */
  join(routeId: number, otherId: number): void {
    const route = this.living(routeId);
    const other = this.living(otherId);
    if (route === other) throw new Error("A route cannot join itself");
    if (route.group !== other.group) throw new Error(`Routes ${routeId} and ${otherId} are in different groups`);
    const points = mergeRoutePoints(route.points, other.points);
    if (!points) throw new Error(`Routes ${routeId} and ${otherId} share no endpoint`);
    route.points = points;
    Tags.add(route, other.tags ?? []);
    this.link(points, route.i);
    this.remove(otherId);
  }

  /** Connect consecutive points' cells in the cell links */
  private link(points: RoutePoint[], routeId: number): void {
    const links = pack.cells.routes;
    for (let index = 0; index < points.length - 1; index++) {
      const [a, b] = [points[index][2], points[index + 1][2]];
      if (a === b) continue;
      links[a] = { ...links[a], [b]: routeId };
      links[b] = { ...links[b], [a]: routeId };
    }
  }

  /** routes sit at their id's index until one is removed */
  byId(routeId: number): Route | undefined {
    const route = pack.routes[routeId];
    return route?.i === routeId ? route : pack.routes.find(({ i }) => i === routeId);
  }

  private living(routeId: number): Route {
    const route = this.byId(routeId);
    if (!route) throw new Error(`Route ${routeId} does not exist`);
    return route;
  }

  /** Rebuild the cell links from the routes' points */
  relink(): void {
    pack.cells.routes = this.buildLinks(pack.routes);
  }

  /** Remove routes and their cell connections */
  remove(...routeIds: number[]) {
    const removed = new Set(routeIds.map(routeId => this.living(routeId).i));
    pack.routes = pack.routes.filter(r => !removed.has(r.i));
    this.relink(); // a cell pair links one route, so other routes through the same cells must be relinked
    for (const key of this.connections) {
      if (!pack.cells.routes[Math.floor(key / PAIR_BASE)]?.[key % PAIR_BASE]) this.connections.delete(key);
    }
  }

  getConnectivityRate(cellId: number): number {
    const connections = pack.cells.routes[cellId];
    if (!connections) return 0;

    const connectivityRateMap: Record<string, number> = {
      roads: 0.2,
      trails: 0.1,
      searoutes: 0.2,
      railways: 0.3,
      airways: 0.15,
      default: 0.1
    };

    const connectivity = Object.values(connections).reduce((acc, routeId) => {
      const route = this.byId(routeId);
      if (!route) return acc;
      const rate = connectivityRateMap[route.group] ?? connectivityRateMap.default;
      return acc + rate;
    }, 0.8);

    return connectivity;
  }

  generateName({ group, points }: { group: string; points: RoutePoint[] }): string | undefined {
    if (points.length < 4) return undefined;

    function getBurgName() {
      const priority = [points.at(-1), points.at(0), ...points.slice(1, -1).reverse()];
      for (const [_x, _y, cellId] of priority as RoutePoint[]) {
        const burgId = pack.cells.burg[cellId];
        if (burgId) return getAdjective(pack.burgs[burgId].name!);
      }
      return null;
    }

    const model = rw(models[group] || models.roads);
    const suffix = rw(suffixes[group] || suffixes.roads);

    const burgName = getBurgName();
    if (burgName) {
      if (model === "burg_suffix") return `${burgName} ${suffix}`;
      if (model === "the_descriptor_burg_suffix") return `The ${ra(descriptors)} ${burgName} ${suffix}`;
    }
    if (model === "the_descriptor_prefix_suffix") return `The ${ra(descriptors)} ${ra(prefixes)} ${suffix}`;
    return `${ra(prefixes)} ${suffix}`; // no burg on the route, fall back to the burg-free model
  }

  private ROUTE_CURVES: Record<string, CurveFactory> = {
    roads: curveCatmullRom.alpha(0.1),
    trails: curveCatmullRom.alpha(0.1),
    searoutes: curveCatmullRom.alpha(0.5),
    default: curveCatmullRom.alpha(0.1)
  };

  getCurve(group: string): CurveFactory {
    return this.ROUTE_CURVES[group] || this.ROUTE_CURVES.default;
  }

  /** Great-circle-style arc of an airway, a quadratic bezier between its ends ignoring terrain cells */
  getAirwayArc(points: RoutePoint[]): [start: Point, control: Point, end: Point] | null {
    const [x1, y1] = points[0];
    const [x2, y2] = points[points.length - 1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (Math.hypot(dx, dy) < 0.001) return null;
    // the control point is offset by 18% of the distance, perpendicular (90° CCW) to give a left-arcing curve
    const f = 0.18;
    const control: Point = [(x1 + x2) / 2 - dy * f, (y1 + y2) / 2 + dx * f];
    return [[x1, y1], control, [x2, y2]];
  }

  getPath({ group, points }: { group: string; points: RoutePoint[] }): string {
    if (group === "airways") {
      const arc = this.getAirwayArc(points);
      if (!arc) return "";
      const [start, control, end] = arc.map(point => point.map(v => Math.round(v * 10) / 10));
      return `M${start} Q${control} ${end}`;
    }

    const lineGen = line();
    lineGen.curve(this.getCurve(group));
    const path = round(lineGen(points.map(p => [p[0], p[1]]))!, 1);
    return path;
  }

  getLength(routeId: number): number {
    const route = this.byId(routeId);
    if (!route) return 0;

    const curve = this.getCurve(route.group);
    return curveLength(
      route.points.map(([x, y]) => [x, y]),
      curve
    );
  }

  /** the cached cell pairs as "from-to", for the integrity check */
  listConnections(): string[] {
    return [...this.connections].map(key => `${Math.floor(key / PAIR_BASE)}-${key % PAIR_BASE}`);
  }

  // run on map load to restore connections based on routes data
  sync() {
    this.connections.clear();
    this.buildRiverEdges();
    for (const route of pack.routes) {
      for (let i = 0; i < route.points.length - 1; i++) {
        const cellId = route.points[i][2];
        const nextCellId = route.points[i + 1][2];
        this.connections.add(pairKey(cellId, nextCellId));
        this.connections.add(pairKey(nextCellId, cellId));
      }
    }
  }
}

/** The points of two routes that share an endpoint, as one route; null when they share none */
export function mergeRoutePoints(routePoints: RoutePoint[], joinedPoints: RoutePoint[]): RoutePoint[] | null {
  if (!routePoints.length || !joinedPoints.length) return null;

  const routeStart = routePoints.at(0)?.[2];
  const routeEnd = routePoints.at(-1)?.[2];
  const joinedStart = joinedPoints.at(0)?.[2];
  const joinedEnd = joinedPoints.at(-1)?.[2];

  if (routeEnd === joinedStart) return [...routePoints, ...joinedPoints.slice(1)];
  if (routeStart === joinedEnd) return [...joinedPoints, ...routePoints.slice(1)];
  if (routeStart === joinedStart) return [...[...routePoints].reverse(), ...joinedPoints.slice(1)];
  if (routeEnd === joinedEnd) return [...routePoints, ...[...joinedPoints].reverse().slice(1)];
  return null;
}

export const Routes = new RoutesModule();

const PAIR_BASE = 2 ** 21; // above any cell id

/** one number for a directed cell pair; an undefined cell gives NaN, which matches nothing */
function pairKey(from: number, to: number): number {
  return from * PAIR_BASE + to;
}
