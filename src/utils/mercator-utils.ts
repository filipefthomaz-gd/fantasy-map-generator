// Mercator for looking only: map coordinates stay latitude-linear, these say where they are drawn

const LIMIT = 85.0511; // where a Mercator square ends
const RAD = Math.PI / 180;

const stretch = (latitude: number) => Math.asinh(Math.tan(Math.max(-LIMIT, Math.min(LIMIT, latitude)) * RAD));

export function createMercator(box: { latN: number; latT: number; lonT: number }, width: number, height: number) {
  const radius = width / (box.lonT * RAD); // view units per radian, the same east to west as the map
  const top = stretch(box.latN);

  return {
    width,
    height: radius * (top - stretch(box.latN - box.latT)),
    toView: (y: number) => radius * (top - stretch(box.latN - (y / height) * box.latT)),
    toMap: (viewY: number) => ((box.latN - Math.atan(Math.sinh(top - viewY / radius)) / RAD) / box.latT) * height
  };
}
