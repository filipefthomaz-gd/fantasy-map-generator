import type { Layer } from "@/renderers/layers/layer";
import { log } from "@/utils/logger";
import { getIsolines } from "@/utils/path-utils";
import { buildFillPaths } from "./isoline-fills";

export function drawContinents(layer: Layer): void {
  log.time("drawContinents");
  const { cells, continents } = pack;
  if (!continents?.length || !cells.continent) return;

  const isolines = getIsolines(pack, cellId => cells.continent![cellId], { fill: true, waterGap: true });
  layer.getEl().innerHTML = buildFillPaths("continent", isolines, index => continents[index]?.color ?? "none");
  log.timeEnd("drawContinents");
}
