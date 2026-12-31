// The map or, while editing, the heightmap drawn in Mercator. A view only: nothing is moved or recalculated
import { HeightmapEditor } from "@/controllers/physical/heightmap-editor";
import { Grid } from "@/model/graph/grid-generator";
import { HeightmapColorSchemes } from "@/renderers/layers/heightmap/heightmap-color-schemes";
import { Services } from "@/services";
import { createBrushStroke } from "@/utils/brush-utils";
import { t } from "@/utils/i18n";
import { createMercator } from "@/utils/mercator-utils";
import { findEl } from "@/utils/node-utils";

const HEIGHTS_DRAWN = "heightmapDrawn";

let close: (() => void) | null = null;

function open(): void {
  if (close) {
    close();
    return;
  }

  const editing = options.app.mode === "heightmap";
  const { width, height } = options.map.graph;
  const mercator = createMercator(options.map.geography.coordinates, width, height);

  const root = document.createElement("div");
  root.id = "mercatorView";
  root.style.cssText = "position:fixed;inset:0;z-index:50;background:#14202b;touch-action:none";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block";
  const bar = document.createElement("div");
  bar.style.cssText =
    "position:absolute;left:10px;top:10px;display:flex;gap:8px;align-items:center;color:#fff;background:#000a;padding:6px 10px;border-radius:4px";
  const hint = document.createElement("span");
  hint.textContent = editing
    ? t("Mercator view: drag to paint with the pressed brush, right-drag to move, scroll to zoom")
    : t("Mercator view: drag to move, scroll to zoom");
  const exit = document.createElement("button");
  exit.textContent = t("Close");
  bar.append(exit, hint);
  root.append(canvas, bar);
  document.body.appendChild(root);

  const context = canvas.getContext("2d")!;
  let scale = Math.min(innerWidth / mercator.width, innerHeight / mercator.height);
  let left = (innerWidth - mercator.width * scale) / 2;
  let top = (innerHeight - mercator.height * scale) / 2;
  let picture: HTMLCanvasElement | null = null;
  let cursor: [number, number] | null = null;
  let frame = 0;

  const redraw = () => {
    frame ||= requestAnimationFrame(draw);
  };

  function draw(): void {
    frame = 0;
    const ratio = devicePixelRatio;
    if (canvas.width !== Math.round(innerWidth * ratio) || canvas.height !== Math.round(innerHeight * ratio)) {
      canvas.width = Math.round(innerWidth * ratio);
      canvas.height = Math.round(innerHeight * ratio);
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * left, ratio * top);

    if (editing) drawCells();
    else if (picture) context.drawImage(picture, 0, 0, mercator.width, mercator.height);

    const radius = brushRadius();
    if (editing && cursor && radius) {
      context.beginPath();
      context.arc(cursor[0], cursor[1], radius, 0, Math.PI * 2);
      context.lineWidth = 1.5 / scale;
      context.strokeStyle = "#fff";
      context.stroke();
    }
  }

  function drawCells(): void {
    const renderOcean = options.app.heightmapEditor.renderOcean;
    const from = mercator.toMap(-top / scale) - grid.spacing * 2;
    const to = mercator.toMap((innerHeight - top) / scale) + grid.spacing * 2;
    context.fillStyle = HeightmapColorSchemes.getColor(0);
    context.fillRect(0, 0, mercator.width, mercator.height);

    for (const i of grid.cells.i) {
      const y = grid.points[i][1];
      if (y < from || y > to || (!renderOcean && grid.cells.h[i] < 20)) continue;
      const polygon = Grid.getPolygon(i);
      context.beginPath();
      for (const [x, pointY] of polygon) context.lineTo(x, mercator.toView(pointY));
      context.closePath();
      context.fillStyle = context.strokeStyle = HeightmapColorSchemes.getColor(grid.cells.h[i]);
      context.lineWidth = 0.6 / scale; // closes the hairline between neighbours
      context.fill();
      context.stroke();
    }
  }

  function brushRadius(): number {
    const pressed = document.querySelector("#brushesButtons > button.pressed");
    if (!pressed || ["brushFill", "brushLine", "brushMove"].includes(pressed.id)) return 0;
    return findEl<HTMLInputElement>("heightmapBrushRadius")?.valueAsNumber ?? 0;
  }

  /** cells inside a circle of the view, nearest first */
  function cellsUnder(x: number, y: number, radius: number): number[] {
    const from = mercator.toMap(y - radius);
    const to = mercator.toMap(y + radius);
    const found: [number, number][] = [];
    for (const i of grid.cells.i) {
      const [cellX, cellY] = grid.points[i];
      if (cellY < from || cellY > to || Math.abs(cellX - x) > radius) continue;
      const distance = Math.hypot(cellX - x, mercator.toView(cellY) - y);
      if (distance <= radius) found.push([distance, i]);
    }
    if (!found.length) return [Grid.findCell(x, mercator.toMap(y))];
    return found.sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  }

  const toView = (event: PointerEvent | WheelEvent): [number, number] => [
    (event.clientX - left) / scale,
    (event.clientY - top) / scale
  ];

  canvas.addEventListener("contextmenu", event => event.preventDefault());

  canvas.addEventListener("pointerdown", down => {
    canvas.setPointerCapture(down.pointerId);
    const painting = editing && down.button === 0 && brushRadius() > 0;
    let last: [number, number] = [down.clientX, down.clientY];
    let move: (event: PointerEvent) => void;
    let end = () => {};

    if (painting) {
      const [x, y] = toView(down);
      const start = Grid.findCell(x, mercator.toMap(y));
      const radius = brushRadius();
      const stroke = createBrushStroke(radius / 2, (atX, atY) =>
        HeightmapEditor.paint(cellsUnder(atX, atY, radius), start)
      );
      stroke.moveTo(x, y);
      move = event => stroke.moveTo(...toView(event));
      end = () => HeightmapEditor.commit();
    } else {
      move = event => {
        left += event.clientX - last[0];
        top += event.clientY - last[1];
        last = [event.clientX, event.clientY];
        redraw();
      };
    }

    const up = () => {
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      end();
    };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
  });

  canvas.addEventListener("pointermove", event => {
    cursor = toView(event);
    if (editing) redraw();
  });

  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    const [x, y] = toView(event);
    scale = Math.max(0.2, Math.min(30, scale * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015))));
    left = event.clientX - x * scale;
    top = event.clientY - y * scale;
    redraw();
  });

  close = () => {
    cancelAnimationFrame(frame);
    removeEventListener("resize", redraw);
    document.removeEventListener(HEIGHTS_DRAWN, redraw);
    root.remove();
    close = null;
  };
  exit.addEventListener("click", () => close?.());
  addEventListener("resize", redraw);
  document.addEventListener(HEIGHTS_DRAWN, redraw);
  redraw();

  if (!editing) {
    hint.textContent = t("Preparing the picture...");
    void warpMap().then(result => {
      picture = result;
      hint.textContent = t("Mercator view: drag to move, scroll to zoom");
      redraw();
    });
  }

  /** the whole map as an image, then its rows moved to their Mercator places */
  async function warpMap(): Promise<HTMLCanvasElement> {
    const url = await Services.ExportMap.getMapURL("png", { fullMap: true, noScaleBar: true, noVignette: true });
    const image = new Image();
    image.src = url;
    await image.decode();

    const detail = 3;
    const flat = document.createElement("canvas");
    flat.width = width * detail;
    flat.height = height * detail;
    flat.getContext("2d")!.drawImage(image, 0, 0, flat.width, flat.height);

    const tall = document.createElement("canvas");
    tall.width = flat.width;
    tall.height = Math.round(mercator.height * detail);
    const target = tall.getContext("2d")!;
    for (let row = 0; row < tall.height; row++) {
      const from = mercator.toMap(row / detail) * detail;
      const to = mercator.toMap((row + 1) / detail) * detail;
      target.drawImage(flat, 0, from, flat.width, to - from, 0, row, tall.width, 1);
    }
    return tall;
  }
}

export const MercatorView = { open, close: () => close?.() };
