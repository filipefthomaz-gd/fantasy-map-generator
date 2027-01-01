// Which stations get track and which airports get flights: distance, friendship and city size decide.

export type Stop = {
  i: number;
  x: number;
  y: number;
  state?: number;
  population?: number;
  capital?: number;
  feature?: number;
};
/** the relation of one state to another, as in state.diplomacy */
export type Relation = (from: number, to: number) => string | undefined;

const FRIENDSHIP: Record<string, number> = {
  Ally: 1,
  Vassal: 1,
  Suzerain: 1,
  Friendly: 0.8,
  Neutral: 0.5,
  Suspicion: 0.2,
  Unknown: 0.1,
  Rival: 0,
  Enemy: 0
};

const RAIL_MIN_FRIENDSHIP = 0.5; // no track across a border below Neutral
const RAIL_DETOUR = 1.6; // a direct line is laid only if the network is this much longer
const FLIGHT_MIN_SCORE = 0.1;

export function friendship(a: Stop, b: Stop, relation: Relation): number {
  if (a.state === b.state) return 1;
  if (!a.state || !b.state) return FRIENDSHIP.Neutral; // neutral lands
  return FRIENDSHIP[relation(a.state, b.state) ?? "Neutral"] ?? FRIENDSHIP.Neutral;
}

const distance = (a: Stop, b: Stop) => Math.hypot(a.x - b.x, a.y - b.y);

function pairs(stops: Stop[]): [Stop, Stop][] {
  return stops.flatMap((a, index) => stops.slice(index + 1).map((b): [Stop, Stop] => [a, b]));
}

/** shortest way between two stops along the links laid so far, by straight lengths */
function networkDistance(links: Map<number, [number, number][]>, from: number, to: number): number {
  const best = new Map([[from, 0]]);
  const open = new Set([from]);
  while (open.size) {
    const here = [...open].reduce((a, b) => (best.get(a)! <= best.get(b)! ? a : b));
    if (here === to) return best.get(here)!;
    open.delete(here);
    for (const [next, length] of links.get(here) ?? []) {
      const total = best.get(here)! + length;
      if (total >= (best.get(next) ?? Infinity)) continue;
      best.set(next, total);
      open.add(next);
    }
  }
  return Infinity;
}

/**
 * Nearest and friendliest stations first, on one landmass. `lay` builds the track and
 * returns false if the terrain allows none.
 */
export function planRailways(
  stations: Stop[],
  relation: Relation,
  maxLength: number,
  lay: (a: Stop, b: Stop) => boolean
): void {
  const candidates = pairs(stations)
    .filter(([a, b]) => a.feature === b.feature && distance(a, b) <= maxLength)
    .map(([a, b]) => ({ a, b, length: distance(a, b), friend: friendship(a, b, relation) }))
    .filter(({ friend }) => friend >= RAIL_MIN_FRIENDSHIP)
    .sort((p, q) => p.length / p.friend - q.length / q.friend);

  const links = new Map<number, [number, number][]>();
  const link = (from: number, to: number, length: number) =>
    links.get(from)?.push([to, length]) ?? links.set(from, [[to, length]]);

  for (const { a, b, length } of candidates) {
    if (networkDistance(links, a.i, b.i) <= length * RAIL_DETOUR) continue;
    if (!lay(a, b)) continue;
    link(a.i, b.i, length);
    link(b.i, a.i, length);
  }
}

/** Pairs of airports with a direct flight */
export function planAirways(airports: Stop[], relation: Relation, reach: number): [Stop, Stop][] {
  const largest = Math.max(1e-6, ...airports.map(a => a.population ?? 0));
  const size = (a: Stop) => (a.population ?? 0) / largest;
  const score = (a: Stop, b: Stop) =>
    friendship(a, b, relation) * Math.exp(-distance(a, b) / reach) * (0.5 + 0.5 * Math.sqrt(size(a) * size(b)));

  const flights: [Stop, Stop][] = [];
  const linked = new Set<string>();
  const count = new Map<number, number>();
  const key = (a: Stop, b: Stop) => (a.i < b.i ? `${a.i}-${b.i}` : `${b.i}-${a.i}`);
  const fly = (a: Stop, b: Stop) => {
    if (linked.has(key(a, b))) return;
    linked.add(key(a, b));
    flights.push([a, b]);
    for (const { i } of [a, b]) count.set(i, (count.get(i) ?? 0) + 1);
  };

  // at home: every airport flies to the state's hub, the capital or else the largest city
  const byState = new Map<number, Stop[]>();
  for (const airport of airports) {
    if (airport.state) byState.get(airport.state)?.push(airport) ?? byState.set(airport.state, [airport]);
  }
  for (const own of byState.values()) {
    const hub = own.find(a => a.capital) ?? own.reduce((a, b) => (size(a) >= size(b) ? a : b));
    for (const airport of own) if (airport !== hub) fly(hub, airport);
  }

  // beyond that, the best pairs first while both cities have room: the larger, the more
  const room = (a: Stop) => (count.get(a.i) ?? 0) < 1 + Math.round(3 * Math.sqrt(size(a)));
  const ranked = pairs(airports)
    .map(([a, b]) => ({ a, b, score: score(a, b) }))
    .filter(pair => pair.score > 0)
    .sort((p, q) => q.score - p.score);
  for (const { a, b, score } of ranked) if (score >= FLIGHT_MIN_SCORE && room(a) && room(b)) fly(a, b);

  // no airport is left unserved, unless everyone is hostile to it
  for (const airport of airports) {
    if (count.get(airport.i)) continue;
    const best = ranked.find(pair => pair.a === airport || pair.b === airport);
    if (best) fly(best.a, best.b);
  }

  return flights;
}
