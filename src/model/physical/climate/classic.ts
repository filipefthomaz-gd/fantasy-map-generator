// The climate the fork had before v1.163.0: six wind tiers over the Grid, and biomes from a moisture matrix.
// A copy of the old generators; `options.map.climate.classic` picks it
import Alea from "alea";
import { mean, range } from "d3";
import { Grid } from "@/model/graph/grid-generator";
import { Lattice } from "@/model/graph/lattice";
import { SEA_LEVEL } from "@/utils/height-utils";
import { log } from "@/utils/logger";
import { minmax, rn } from "@/utils/number-utils";
import { rand } from "@/utils/probability-utils";

type WindBand = [number, number, number]; // [firstCellId, latitudeModifier, windTier]
type Winds = { westerly: WindBand[]; easterly: WindBand[]; northerly: number; southerly: number };

// precipitation modifier per 5° latitude band
// x4 = 0-5 latitude: wet through the year (rising zone)
// x2 = 5-20 latitude: wet summer (rising zone), dry winter (sinking zone)
// x1 = 20-30 latitude: dry all year (sinking zone)
// x2 = 30-50 latitude: wet winter (rising zone), dry summer (sinking zone)
// x3 = 50-60 latitude: wet all year (rising zone)
// x2 = 60-70 latitude: wet summer (rising zone), dry winter (sinking zone)
// x1 = 70-85 latitude: dry all year (sinking zone)
// x0.5 = 85-90 latitude: dry all year (sinking zone)
const LATITUDE_MODIFIER = [4, 2, 2, 2, 1, 1, 2, 2, 2, 2, 3, 3, 2, 2, 1, 1, 1, 0.5];

const MAX_PASSABLE_ELEVATION = 85;
const TIER_BLEND_DEGREES = 7; // blend zone width (degrees) on each side of a wind tier boundary
const VERTICAL_BLUR_PASSES = 3; // north-south smoothing of the tier-boundary precipitation bands

const SEASON_SHIFT = 8; // degrees the wind belts follow the sun from the year's middle
// latitude and modifier of the belts in a season: smoother than the year's, so that a shift of them shows
const SEASON_BELTS = [
  [0, 4],
  [8, 3],
  [18, 1.5],
  [28, 0.7],
  [38, 1.8],
  [52, 3],
  [65, 2],
  [80, 1],
  [98, 0.5]
];
const TIER_LATITUDES = [75, 45, 15, -15, -45, -75];
const MIN_LAND_HEIGHT = 20;
const HOT_DESERT_MOISTURE = 7; // desert under about 250 mm a year
const COLD_DESERT_MOISTURE = 6; // cool land loses less to the air: desert under about 150 mm
const GLACIER_TEMPERATURE = -8; // yearly mean under which land is ice; tundra from there to -5
// wetland is water that cannot drain: flat low land by a river, a lake or a rainy coast
const MARSH_RISE = 3; // the most a flat cell differs in height from the land around it
const MARSH_TOP = 40; // height above which water runs off
const MARSH_FLUX = 60; // a river of this size spills over flat land
const MARSH_DRY_MOISTURE = 10; // under about 600 mm a year only a big river floods the land
const MARSH_DRY_FLUX = 200;
const MARSH_COAST_HEIGHT = 23;
const MARSH_COAST_MOISTURE = 20;
const SAVANNA_MOISTURE = 12; // savanna up to about 750 mm a year, a step the matrix bands are too coarse for

// hot ↔ cold [>19°C; <-4°C]; dry ↕ wet
const BIOMES_MATRIX = [
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 10]),
  new Uint8Array([3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 9, 9, 9, 9, 10, 10, 10]),
  new Uint8Array([5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 9, 9, 9, 9, 9, 10, 10, 10]),
  new Uint8Array([5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 9, 9, 9, 9, 9, 9, 10, 10, 10]),
  new Uint8Array([7, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 9, 9, 9, 9, 9, 9, 9, 10, 10])
];

class ClassicClimateModule {
  compute(h: ArrayLike<number>): { temp: Int8Array; prec: Uint8Array } {
    const temp = this.computeTemperature(h);
    return { temp, prec: this.computePrecipitation(h, temp) };
  }

  /** rain of a season, only to share out the year's by month: `phase` is 1 in July and -1 in January */
  computeSeason(h: ArrayLike<number>, temp: ArrayLike<number>, phase: number): Float32Array {
    const random = Math.random; // seeded below: asked for outside generation
    const prec = this.pourRain(h, temp, new Float32Array(grid.cells.i.length), phase * SEASON_SHIFT);
    Math.random = random;

    // inland the winds barely tell the seasons apart: the air rising or sinking over a place does
    const { latN, latT } = options.map.geography.coordinates;
    for (let cell = 0; cell < prec.length; cell++) {
      const latitude = latN - (grid.points[cell][1] / options.map.graph.height) * latT;
      prec[cell] *= this.getSeasonBelt(Math.abs(latitude - phase * SEASON_SHIFT));
    }
    return prec;
  }

  /** the biome of every pack cell, by the matrix */
  getBiomes(): Uint8Array {
    const { fl: flux, r: riverIds, h: heights, c: neighbors, g: gridReference } = pack.cells;
    const { temp, prec } = grid.cells;
    const biomes = new Uint8Array(pack.cells.i.length);

    const calculateMoisture = (cellId: number) => {
      let moisture = prec[gridReference[cellId]];
      if (riverIds[cellId]) moisture += Math.max(flux[cellId] / 10, 2);

      const moistAround = neighbors[cellId]
        .filter((neibCellId: number) => heights[neibCellId] >= MIN_LAND_HEIGHT)
        .map((c: number) => prec[gridReference[c]])
        .concat([moisture]);
      return rn(4 + (mean(moistAround) as number));
    };

    for (let cellId = 0; cellId < heights.length; cellId++) {
      const height = heights[cellId];
      const moisture = height < MIN_LAND_HEIGHT ? 0 : calculateMoisture(cellId);
      const temperature = temp[gridReference[cellId]];
      biomes[cellId] = this.getId(moisture, temperature, height, Boolean(riverIds[cellId]), this.isWetland(cellId));
    }
    return biomes;
  }

  getId(moisture: number, temperature: number, height: number, hasRiver: boolean, wetland = false) {
    if (height < 20) return 0; // all water cells: marine biome
    if (temperature < GLACIER_TEMPERATURE) return 11; // too cold: permafrost biome
    if (temperature < -5) return 10; // tundra
    if (temperature >= 25 && !hasRiver && moisture < 8) return 1; // too hot and dry: hot desert biome
    if (wetland) return 12;

    const moistureBand = Math.min((moisture / 5) | 0, 4); // [0-4]
    const temperatureBand = Math.min(Math.max(20 - temperature, 0), 25); // [0-25]
    // dry land the matrix would call savanna or grassland
    if (!hasRiver && moistureBand === 1) {
      if (temperature >= 18 && moisture < HOT_DESERT_MOISTURE) return 1; // hot desert
      if (temperature >= 2 && temperature < 18 && moisture < COLD_DESERT_MOISTURE) return 2; // cold desert
    }
    if (temperature >= 18 && moistureBand === 2 && moisture < SAVANNA_MOISTURE) return 3; // savanna
    return BIOMES_MATRIX[moistureBand][temperatureBand];
  }

  isWetland(cellId: number): boolean {
    const { c, f, fl, g, h, r, t } = pack.cells;
    const height = h[cellId];
    if (height < MIN_LAND_HEIGHT || height >= MARSH_TOP) return false;
    const moisture = 4 + grid.cells.prec[g[cellId]];
    if (grid.cells.temp[g[cellId]] <= -5 || moisture < HOT_DESERT_MOISTURE) return false; // frozen or desert

    const land = (neighbor: number) => h[neighbor] >= MIN_LAND_HEIGHT;
    if (c[cellId].some(n => land(n) && Math.abs(h[n] - height) > MARSH_RISE)) return false;

    const dry = moisture < MARSH_DRY_MOISTURE;
    if (r[cellId] && fl[cellId] >= (dry ? MARSH_DRY_FLUX : MARSH_FLUX)) return true;
    if (dry) return false;
    if (c[cellId].some(n => !land(n) && pack.features[f[n]].type === "lake")) return true;
    return t?.[cellId] === 1 && height < MARSH_COAST_HEIGHT && moisture > MARSH_COAST_MOISTURE;
  }

  /** temperature of every grid cell for the given heights, the grid itself stays untouched */
  computeTemperature(h: ArrayLike<number>): Int8Array {
    const { cells, cellsX, points } = grid;
    const temp = new Int8Array(cells.i.length);

    const {
      equator: temperatureEquator,
      northPole: temperatureNorthPole,
      southPole: temperatureSouthPole
    } = options.map.climate.temperature;
    const tropics = [16, -20]; // tropics zone
    const tropicalGradient = 0.15;

    const tempNorthTropic = temperatureEquator - tropics[0] * tropicalGradient;
    const northernGradient = (tempNorthTropic - temperatureNorthPole) / (90 - tropics[0]);

    const tempSouthTropic = temperatureEquator + tropics[1] * tropicalGradient;
    const southernGradient = (tempSouthTropic - temperatureSouthPole) / (90 + tropics[1]);

    const exponent = options.map.units.height.exponent;

    const getSeaLevelTemperature = (latitude: number) => {
      const isTropical = latitude <= 16 && latitude >= -20;
      if (isTropical) return temperatureEquator - Math.abs(latitude) * tropicalGradient;

      return latitude > 0
        ? tempNorthTropic - (latitude - tropics[0]) * northernGradient
        : tempSouthTropic + (latitude - tropics[1]) * southernGradient;
    };

    // temperature drops by 6.5°C per 1km of altitude
    const getAltitudeDrop = (height: number) => {
      if (height < SEA_LEVEL) return 0;
      return rn(((height - 18) ** exponent / 1000) * 6.5);
    };

    for (let rowCellId = 0; rowCellId < cells.i.length; rowCellId += cellsX) {
      const [, y] = points[rowCellId];
      const rowLatitude =
        options.map.geography.coordinates.latN -
        (y / options.map.graph.height) * options.map.geography.coordinates.latT; // [90; -90]
      const seaLevelTemp = getSeaLevelTemperature(rowLatitude);
      log.debug.temperature && log.info(`${rn(rowLatitude)}° sea temperature: ${rn(seaLevelTemp)}°C`);

      for (let cellId = rowCellId; cellId < rowCellId + cellsX; cellId++) {
        temp[cellId] = minmax(seaLevelTemp - getAltitudeDrop(h[cellId]), -128, 127);
      }
    }

    return temp;
  }

  /** the angle of each tier: the prevailing wind nearest to its latitude */
  private getTierAngles(): number[] {
    const { winds } = options.map.climate;
    return TIER_LATITUDES.map(latitude => {
      const distance = (wind: (typeof winds)[number]) => Math.abs(wind.latitude - latitude);
      return winds.reduce((best, wind) => (distance(wind) < distance(best) ? wind : best)).direction;
    });
  }

  /** precipitation of every grid cell for the given heights and temperatures, the grid itself stays untouched */
  computePrecipitation(h: ArrayLike<number>, temp: ArrayLike<number>): Uint8Array {
    return this.pourRain(h, temp, new Uint8Array(grid.cells.i.length));
  }

  /** the winds' rain into an empty field: bytes for the year, floats for a season, whose ratios must not round away */
  private pourRain<T extends Uint8Array | Float32Array>(
    h: ArrayLike<number>,
    temp: ArrayLike<number>,
    empty: T,
    shift = 0
  ): T {
    Math.random = Alea(options.map.seed); // the same winds for the same map, whoever rolled before
    const { cells, cellsX, cellsY, sampling, spacing } = grid;
    const vertical = empty.slice() as T;
    let prec = empty; // reassigned per wind pass: pour writes into the current one
    const pour = (cell: number, amount: number) => {
      prec[cell] = Math.min(prec[cell] + amount, 255); // winds add up: a wrapped byte would leave the wettest cell dry
    };
    const { dx, dy } = Lattice.getSteps(sampling, spacing);

    const cellsNumberModifier = (Grid.getCellsDesired() / 10000) ** 0.25;
    const modifier = cellsNumberModifier * (options.map.climate.precipitation / 100);

    // `stepLength` is the distance to the next cell in spacings: humidity changes with the distance covered
    const getPrecipitation = (humidity: number, i: number, n: number, stepLength: number) => {
      const normalLoss = Math.max(humidity / (12 * modifier), 1) * stepLength; // precipitation in normal conditions
      const diff = Math.max(h[i + n] - h[i], 0); // difference in height
      const mod = (h[i + n] / 70) ** 2; // 50 stands for hills, 70 for mountains
      return minmax(normalLoss + diff * mod, stepLength, humidity);
    };

    const passWind = (
      sources: (number | WindBand)[],
      initialMaxPrec: number,
      next: number,
      steps: number,
      stepLength: number
    ) => {
      let maxPrec = initialMaxPrec;

      for (const source of sources) {
        let first: number;
        if (Array.isArray(source)) {
          if (!source[0]) continue; // legacy quirk: a band starting at cell 0 is skipped, fixing it changes every map
          maxPrec = Math.min(initialMaxPrec * source[1], 255);
          first = source[0];
        } else first = source;

        let humidity = maxPrec - h[first]; // initial water amount
        if (humidity <= 0) continue; // if first cell in row is too elevated consider wind dry

        for (let s = 0, current = first; s < steps; s++, current += next) {
          if (temp[current] < -5) continue; // no flux in permafrost
          const step = s < steps - 1 ? next : 0; // on the last cell the wind leaves the map: nothing lies ahead

          if (h[current] < SEA_LEVEL) {
            if (h[current + step] >= SEA_LEVEL) {
              pour(current + step, Math.max(humidity / rand(15, 25), 1)); // coastal precipitation
            } else {
              humidity = Math.min(humidity + 5 * modifier * stepLength, maxPrec); // wind gets more humidity passing water cell
              pour(current, 5 * modifier); // water cells precipitation (need to correctly pour water through lakes)
            }
            continue;
          }

          // land cell
          const isPassable = !step || h[current + step] <= MAX_PASSABLE_ELEVATION;
          const precipitation = isPassable ? getPrecipitation(humidity, current, step, stepLength) : humidity;
          pour(current, precipitation);
          const evaporation = precipitation > 1.5 * stepLength ? stepLength : 0; // some humidity evaporates back to the atmosphere
          humidity = isPassable ? minmax(humidity - precipitation + evaporation, 0, maxPrec) : 0;
        }
      }
    };

    const { westerly, easterly, northerly, southerly } = this.getWindBands(shift);

    // horizontal passes
    if (westerly.length) passWind(westerly, 120 * modifier, 1, cellsX, dx / spacing);
    if (easterly.length) passWind(easterly, 120 * modifier, -1, cellsX, dx / spacing);
    const precH = prec;

    // vertical passes into a separate accumulator
    prec = vertical;
    const vertT = southerly + northerly;
    if (northerly) {
      const bandN = ((Math.abs(options.map.geography.coordinates.latN - shift) - 1) / 5) | 0;
      const latModN =
        options.map.geography.coordinates.latT > 60 ? (mean(LATITUDE_MODIFIER) as number) : LATITUDE_MODIFIER[bandN];
      const maxPrecN = (northerly / vertT) * 60 * modifier * latModN;
      passWind(range(0, cellsX, 1), maxPrecN, cellsX, cellsY, dy / spacing);
    }

    if (southerly) {
      const bandS = ((Math.abs(options.map.geography.coordinates.latS - shift) - 1) / 5) | 0;
      const latModS =
        options.map.geography.coordinates.latT > 60 ? (mean(LATITUDE_MODIFIER) as number) : LATITUDE_MODIFIER[bandS];
      const maxPrecS = (southerly / vertT) * 60 * modifier * latModS;
      passWind(range(cells.i.length - cellsX, cells.i.length, 1), maxPrecS, -cellsX, cellsY, dy / spacing);
    }

    prec = this.combinePasses(precH, prec);
    this.blurVertically(prec, cellsX, cellsY);
    return prec;
  }

  /** sum both passes, reduced where they contribute alike: corners exposed to both would double up */
  private combinePasses<T extends Uint8Array | Float32Array>(precH: T, precV: T): T {
    const combined = precH.slice() as T;
    for (let i = 0; i < precH.length; i++) {
      const h = precH[i];
      const v = precV[i];
      const total = h + v;
      if (!total) continue; // both zero, as the copy already is
      const balance = (2 * Math.min(h, v)) / total; // 0 = one-sided, 1 = equally from both
      const factor = 1 - 0.2 * balance * balance; // soft curve, max ~20% reduction at perfect balance
      combined[i] = this.fit(combined, total * factor);
    }
    return combined;
  }

  /** blur north-south only, so the east-west rain-shadow structure is preserved */
  private blurVertically(prec: Uint8Array | Float32Array, cellsX: number, cellsY: number): void {
    const precF = new Float32Array(prec);
    for (let pass = 0; pass < VERTICAL_BLUR_PASSES; pass++) {
      const src = precF.slice();
      for (let r = 1; r < cellsY - 1; r++) {
        for (let c = 0; c < cellsX; c++) {
          const i = r * cellsX + c;
          precF[i] = (src[i - cellsX] + src[i] * 2 + src[i + cellsX]) / 4;
        }
      }
    }
    for (let i = 0; i < prec.length; i++) prec[i] = this.fit(prec, precF[i]);
  }

  private fit(field: Uint8Array | Float32Array, value: number): number {
    return field instanceof Uint8Array ? minmax(Math.round(value), 0, 255) : value;
  }

  private getSeasonBelt(latitude: number): number {
    const next = SEASON_BELTS.findIndex(([at]) => at >= latitude);
    if (next <= 0) return SEASON_BELTS[next ? SEASON_BELTS.length - 1 : 0][1];
    const [[from, low], [to, high]] = [SEASON_BELTS[next - 1], SEASON_BELTS[next]];
    return low + ((high - low) * (latitude - from)) / (to - from);
  }

  /** rows and columns the winds enter the map through */
  private getWindBands(shift: number): Winds {
    const angles = this.getTierAngles();
    const { cells, cellsX, cellsY } = grid;
    const westerly: WindBand[] = [];
    const easterly: WindBand[] = [];
    let northerly = 0;
    let southerly = 0;

    const getDirections = (tier: number) => {
      const angle = angles[tier];
      return {
        isWest: angle > 40 && angle < 140,
        isEast: angle > 220 && angle < 320,
        isNorth: angle > 100 && angle < 260,
        isSouth: angle > 280 || angle < 80
      };
    };

    range(0, cells.i.length, cellsX).forEach((cellId, rowId) => {
      const { latN, latT } = options.map.geography.coordinates;
      const lat = latN - (rowId / cellsY) * latT - shift; // the latitude whose belt lies here

      // interpolate the latitude modifier between bands, so humidity doesn't jump at band edges
      const bandExact = Math.max(0, (Math.abs(lat) - 1) / 5);
      const bandLow = Math.min(Math.floor(bandExact), LATITUDE_MODIFIER.length - 1);
      const bandHigh = Math.min(bandLow + 1, LATITUDE_MODIFIER.length - 1);
      const t = bandExact - bandLow;
      const yearly = LATITUDE_MODIFIER[bandLow] * (1 - t) + LATITUDE_MODIFIER[bandHigh] * t;
      const latMod = shift ? this.getSeasonBelt(Math.abs(lat)) : yearly;

      const tier = Math.min((Math.abs(lat - 89) / 30) | 0, 5); // 30° tiers from 0 to 5, north to south
      const { isWest, isEast, isNorth, isSouth } = getDirections(tier);

      if (isWest) westerly.push([cellId, latMod, tier]);
      if (isEast) easterly.push([cellId + cellsX - 1, latMod, tier]);
      if (isNorth) northerly++;
      if (isSouth) southerly++;

      // blend into the adjacent tier near the boundary to soften hard precipitation transitions. Only
      // the directions the adjacent tier has and this one lacks are added: only a west↔east flip bands
      const posInTier = Math.abs(lat - 89) % 30; // degrees from the tier start
      let adjTier = -1;
      let weight = 0;
      if (posInTier > 30 - TIER_BLEND_DEGREES && tier < 5) {
        adjTier = tier + 1;
        weight = (posInTier - (30 - TIER_BLEND_DEGREES)) / TIER_BLEND_DEGREES;
      } else if (posInTier < TIER_BLEND_DEGREES && tier > 0) {
        adjTier = tier - 1;
        weight = (TIER_BLEND_DEGREES - posInTier) / TIER_BLEND_DEGREES;
      }
      if (adjTier < 0) return;

      const adj = getDirections(adjTier);
      if (adj.isWest && !isWest) westerly.push([cellId, latMod * weight, adjTier]);
      if (adj.isEast && !isEast) easterly.push([cellId + cellsX - 1, latMod * weight, adjTier]);
    });

    return { westerly, easterly, northerly, southerly };
  }
}

export const ClassicClimate = new ClassicClimateModule();
