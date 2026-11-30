/**
 * The shape of the world, as pure functions (no rendering, no state).
 *
 * The world is described on a straight "grid" (cells of size C, cell (i, j) covers
 * x in [i*C, (i+1)*C), z in [j*C, (j+1)*C)). Everything the player sees and drives on is
 * then bent by a smooth "warp" so roads curve. Logic (roads, zones, traffic) works in grid
 * space; rendering and driving work in world space. toWorld/toGrid convert between them.
 *
 * Zones are square rings around the origin: CITY_RINGS rings of city, then highway rings,
 * repeating every ZONE_PERIOD rings. Highway rings alternate between green country and desert.
 */
import { C, RD, CITY_RINGS, ZONE_PERIOD, INTERCHANGE_SPACING, ROADS, BOULEVARD_SHARE, BRIDGE } from '../config.js';
import { smoothstep as ss, mod3, mod } from '../util/math.js';

/* ------------------------------------------------------------------ zones */

export const isHwy = (i, j) => Math.max(Math.abs(i), Math.abs(j)) % ZONE_PERIOD >= CITY_RINGS;

/** Is there a road along axis ax ('x' or 'z') through cell (i, j)? Every road exists in a city; highways run every third line. */
export const roadAt = (i, j, ax) => !isHwy(i, j) || (ax === 'z' ? mod3(i) : mod3(j)) === 0;

/** 0 in the city, 1 deep in a highway ring, smooth in between (used to blend terrain in). */
export const hwAt = (x, z) => {
  const u = Math.max(Math.abs(x / C - 0.5), Math.abs(z / C - 0.5)) % ZONE_PERIOD;
  return ss(5.5, 8, u) * (1 - ss(9.5, 11.5, u));
};

export const isDesert = (i, j) => {
  const a = Math.abs(i), b = Math.abs(j);
  const dom = a >= b ? (i >= 0 ? 0 : 1) : (j >= 0 ? 2 : 3);
  return ((dom + Math.floor(Math.max(a, b) / ZONE_PERIOD)) & 1) === 1;
};

/**
 * Towns: the last two highway rings of a green (not desert) stretch, so you drive out of the grassland into a town
 * of one and two storey houses before the next city begins.
 */
export const isTown = (i, j) => isHwy(i, j) && !isDesert(i, j) && Math.max(Math.abs(i), Math.abs(j)) % ZONE_PERIOD >= ZONE_PERIOD - 2;

/** Every fifth row of city blocks is a river. */
export const isRiver = (i, j) => !isHwy(i, j) && mod(j, 5) === 2;

/** Roughly one block in eleven is a petrol station (never the start block or a river). */
export const isStn = (i, j) =>
  !isHwy(i, j) && (i !== 0 || j !== 0) && mod(j, 5) !== 2 &&
  ((Math.imul(i * 73856093 ^ j * 19349663, 2654435761) >>> 0) % 100) < 9;

/** One of four road looks, constant along a whole road line. */
export const roadStyle = (axis, index) => (Math.imul(index + axis * 31, 2654435761) >>> 0) % 4;

/* ------------------------------------------------------------ road widths */

/** City road lines that are wide boulevards. axis 0 = a road along x (indexed by j), 1 = along z (indexed by i). */
export const isBoulevard = (axis, idx) => {
  if (idx === 0) return false;                       // the start roads stay ordinary
  let h = Math.imul(idx, 2246822519) ^ Math.imul(axis + 1, 3266489917);
  h = Math.imul(h ^ (h >>> 15), 2654435761);
  h = Math.imul(h ^ (h >>> 13), 1597334677);
  return ((h ^ (h >>> 16)) >>> 0) % BOULEVARD_SHARE === 0;
};

/** The kind of road (see ROADS in config.js) that runs along `axis` through cell (i, j). */
export const roadSpec = (axis, i, j) =>
  isHwy(i, j) ? ROADS.freeway : isBoulevard(axis, axis ? i : j) ? ROADS.boulevard : ROADS.narrow;

/** Half-width of the bridge over the river for the north-south road on grid line `i`. */
export const riverBridgeHalf = (i) => (isBoulevard(1, i) ? ROADS.boulevard.half + 1.4 : 9.4);

/* ------------------------------------------------------------ high bridges at interchanges */

const hash2 = (i, j) => Math.imul(i * 73856093 ^ j * 19349663 ^ 0x5bd1, 2654435761) >>> 0;
const cornerOf = (v) => Math.round(v / INTERCHANGE_SPACING) * INTERCHANGE_SPACING;

/** Does the interchange at the corner of cell (i, j) carry one road over the other on a high bridge? */
export const isBridgeJunction = (i, j) =>
  isHwy(i, j) && roadAt(i, j, 'x') && roadAt(i, j, 'z') && hash2(i, j) % BRIDGE.share !== 0;

/** Which road of a bridge junction is on the bridge: 0 = the one along x, 1 = the one along z. */
export const overAxis = (i, j) => (hash2(i, j) >> 8) & 1;

/** 1 on the flat deck, easing down to 0 at the foot of the ramps; `a` is the distance from the junction along the road. */
const rampProfile = (a) => {
  const u = (a - BRIDGE.flat) / BRIDGE.ramp;
  return u <= 0 ? 1 : u >= 1 ? 0 : 1 - (0.5 * u + 0.5 * ss(0, 1, u));
};

/**
 * The bridge deck above grid point (x, z), or null: { lift (height above the road grade), lat (distance from the
 * deck centre line), axis (which road), along }. Only the road that is carried over the junction has a deck.
 */
export function deckAt(x, z) {
  const nx = cornerOf(x), nz = cornerOf(z), i = nx / C, j = nz / C;
  if (!isBridgeJunction(i, j)) return null;
  const axis = overAxis(i, j);
  const along = axis === 0 ? x - nx : z - nz, lat = axis === 0 ? z - nz : x - nx;
  const a = Math.abs(along);
  if (a >= BRIDGE.flat + BRIDGE.ramp || Math.abs(lat) > BRIDGE.halfWidth) return null;
  return { lift: BRIDGE.height * rampProfile(a), lat, axis, along };
}

/** How far the road along `axis` (0 = x, 1 = z) is raised above the road grade at (x, z). */
export const deckLift = (x, z, axis) => {
  const d = deckAt(x, z);
  return d && d.axis === axis ? d.lift : 0;
};

/* ------------------------------------------------------------ heights */

/** Road grade: height of the road surface on highways. */
export const Hr = (x, z) => {
  const w = hwAt(x, z);
  return w ? w * 11 * (1 + 0.9 * (0.6 * Math.sin(x * 0.011 + 1) * Math.cos(z * 0.009) + 0.4 * Math.sin((x + z) * 0.006 + 2))) : 0;
};

/** Terrain offset relative to the road: positive = hill over the road (tunnel), negative = valley (bridge). */
export const Fe = (x, z) =>
  hwAt(x, z) * 30 * Math.sin(x * 0.021 + 0.5) * Math.sin(z * 0.017 + 1.3) *
  ss(70, 105, Math.hypot(x - Math.round(x / INTERCHANGE_SPACING) * INTERCHANGE_SPACING, z - Math.round(z / INTERCHANGE_SPACING) * INTERCHANGE_SPACING));

/** Terrain offset beyond +-8: inside +-8 the road simply stays at grade. */
export const dzf = (f) => (f > 8 ? f - 8 : f < -8 ? f + 8 : 0);

/** Raw terrain height (hills and valleys), before road corridors are carved out. */
export const Gh = (x, z) => Math.max(0.02, Hr(x, z) + dzf(Fe(x, z)));

/**
 * Terrain height with road corridors carved out: no grass on roads, shoulders or interchanges,
 * and tunnel roofs sit well above the arch.
 */
export function Gt(x, z) {
  let y = Gh(x, z);
  for (const X of [0, 1]) {
    const lc = Math.round((X ? x : z) / C) * C, lat = Math.abs((X ? x : z) - lc);
    if (lat > 22) continue;
    const i = X ? lc / C : Math.floor(x / C), j = X ? Math.floor(z / C) : lc / C;
    if (!roadAt(i, j, X ? 'z' : 'x')) continue;
    const px = X ? lc : x, pz = X ? z : lc, R = Hr(px, pz);
    const tgt = dzf(Fe(px, pz)) > 0.05 ? Math.max(y, R + 13.5) : Math.min(y, R - 0.3);
    y += (tgt - y) * (1 - ss(15.5, 22, lat));
  }
  const nx = Math.round(x / INTERCHANGE_SPACING) * INTERCHANGE_SPACING, nz = Math.round(z / INTERCHANGE_SPACING) * INTERCHANGE_SPACING;
  if (isHwy(nx / C, nz / C) && roadAt(nx / C, nz / C, 'x') && roadAt(nx / C, nz / C, 'z')) {
    const d = Math.max(Math.abs(x - nx), Math.abs(z - nz));
    y += (Math.min(y, Hr(x, z) - 0.4) - y) * (1 - ss(36, 46, d));
  }
  return Math.max(0.02, y);
}

/** +1 over a tunnel, -1 over an open road cutting, 0 elsewhere (used to cut the hillside open at tunnel mouths). */
export function tunnelFlag(x, z) {
  for (const X of [0, 1]) {
    const lc = Math.round((X ? x : z) / C) * C, lat = Math.abs((X ? x : z) - lc);
    if (lat >= 19) continue;
    const i = X ? lc / C : Math.floor(x / C), j = X ? Math.floor(z / C) : lc / C;
    if (!roadAt(i, j, X ? 'z' : 'x')) continue;
    const px = X ? lc : x, pz = X ? z : lc;
    return dzf(Fe(px, pz)) > 0.05 ? 1 : -1;
  }
  return 0;
}

/** How close (0..1) a point is to a tunnel: used to tint the hillside grey rock. */
export function tunnelWeight(x, z) {
  let w = 0;
  for (const X of [0, 1]) {
    const lc = Math.round((X ? x : z) / C) * C, lat = Math.abs((X ? x : z) - lc);
    if (lat > 31) continue;
    const i = X ? lc / C : Math.floor(x / C), j = X ? Math.floor(z / C) : lc / C;
    if (!roadAt(i, j, X ? 'z' : 'x')) continue;
    const px = X ? lc : x, pz = X ? z : lc;
    if ([-12, 0, 12].some((o) => dzf(Fe(X ? px : px + o, X ? pz + o : pz)) > 0.05)) w = Math.max(w, 1 - ss(19, 30, lat));
  }
  return w;
}

/** Height of the bridge deck along a city river, by distance zr from the cell edge (ramps up and down). */
export const bridgeY = (zr) => {
  const t = zr - RD, L = C - 2 * RD, u = Math.min(1, t / 24, (L - t) / 24);
  return u <= 0 ? 0 : 2.4 * ss(0, 1, u);
};

export function cityBridgeY(x, z) {
  const i = Math.floor(x / C), j = Math.floor(z / C);
  if (!isRiver(i, j)) return 0;
  const zr = z - j * C;
  if (zr < RD || zr > C - RD) return 0;
  const li = Math.round(x / C);
  return Math.abs(x - li * C) <= riverBridgeHalf(li) - 0.1 ? bridgeY(zr) : 0;
}

/** Height of the ground-level surface at (x, z): road, river bridge or terrain (ignores high bridge decks). */
function groundSurf(x, z) {
  const R = Hr(x, z);
  if (R <= 0.001) return cityBridgeY(x, z);
  const lx = Math.round(z / C) * C, lz = Math.round(x / C) * C, reach = ROADS.freeway.half + 2;
  if (Math.abs(z - lx) < reach && roadAt(Math.floor(x / C), lx / C, 'x')) return R;
  if (Math.abs(x - lz) < reach && roadAt(lz / C, Math.floor(z / C), 'z')) return R;
  return Gt(x, z);
}

/**
 * Height of whatever the car drives on at grid point (x, z): road, bridge deck or terrain.
 * Where a high bridge crosses a freeway there are two surfaces at the same (x, z); `hint` (the height the car is
 * currently at) picks the deck if the car is up on it and the road below otherwise. Without a hint, the ground.
 */
export function surf(x, z, hint) {
  if (hint !== undefined) {
    const d = deckAt(x, z);
    if (d && d.lift > 0.02) {
      const top = Hr(x, z) + d.lift;
      if (hint > top - 2.5) return top;
    }
  }
  return groundSurf(x, z);
}

/* ------------------------------------------------------------ world warp */

/** Smooth displacement that bends the straight grid into curving roads (stronger on highways). */
export const warpX = (x, z) => (1 + 0.6 * hwAt(x, z)) * (16 * Math.sin(z * 0.012 + 1.1) + 6 * Math.sin(z * 0.031 + 0.2) + 26 * Math.sin(z * 0.0055 + 2.2));
export const warpZ = (x, z) => (1 + 0.6 * hwAt(x, z)) * (16 * Math.sin(x * 0.011 + 0.4) + 6 * Math.sin(x * 0.028 + 2.1) + 26 * Math.sin(x * 0.0052 + 0.9));

/** Grid -> world. */
export const toWorld = (x, z) => [x + warpX(x, z), z + warpZ(x, z)];

/**
 * World -> grid: the inverse of toWorld. A plain fixed-point iteration is only good to a few units on this warp,
 * which would put collision shapes visibly away from the buildings and parked cars they belong to, so this uses
 * Newton's method (a numerical Jacobian), which converges to well under a centimetre in three steps.
 */
export const toGrid = (wx, wz) => {
  let x = wx - warpX(wx, wz), z = wz - warpZ(wx, wz);
  const e = 0.5;
  for (let k = 0; k < 3; k++) {
    const rx = x + warpX(x, z) - wx, rz = z + warpZ(x, z) - wz;                  // how far toWorld(x, z) is from the target
    const a = 1 + (warpX(x + e, z) - warpX(x - e, z)) / (2 * e), b = (warpX(x, z + e) - warpX(x, z - e)) / (2 * e);
    const c = (warpZ(x + e, z) - warpZ(x - e, z)) / (2 * e), d = 1 + (warpZ(x, z + e) - warpZ(x, z - e)) / (2 * e);
    const det = a * d - b * c;
    x -= (d * rx - b * rz) / det;
    z -= (a * rz - c * rx) / det;
  }
  return [x, z];
};

/** Surface height at a world position. */
export const sgrid = (wx, wz, hint) => {
  const g = toGrid(wx, wz);
  return surf(g[0], g[1], hint);
};

/** Heading of something pointing along `h` in grid space, expressed in world space. */
export function worldHeading(x, z, h) {
  const fx = Math.sin(h), fz = Math.cos(h);
  const dX = (warpX(x, z + 1) - warpX(x, z - 1)) / 2, dZ = (warpZ(x + 1, z) - warpZ(x - 1, z)) / 2;
  return Math.atan2(fx + dX * fz, fz + dZ * fx);
}
