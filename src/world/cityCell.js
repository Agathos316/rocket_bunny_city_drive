/**
 * One city cell (block): buildings, footpath, road markings, crosswalks, traffic lights, kerbside parking,
 * trees, speed bumps, and (depending on the cell) a petrol station or a river with a ramped bridge.
 *
 * Deterministic: the same (i, j) always builds the same block. The order of the rand() calls below matters,
 * so do not reorder them without expecting the city to change.
 *
 * Works in grid coordinates; the chunk manager bends the finished group into world space.
 */
import * as THREE from 'three';
import { C, RD, PK, CAR, ROADS } from '../config.js';
import { rng } from '../util/math.js';
import { Batcher } from '../util/batcher.js';
import { getAssets } from '../assets.js';
import { getGeoms } from './geometries.js';
import { bridgeY, isBoulevard, isHwy, isRiver, isStn, riverBridgeHalf, roadSpec, roadStyle } from './zones.js';
import { ribbon } from './surfaces.js';
import { buildStation } from './station.js';
import { putParkedCar } from '../vehicles/parkedCars.js';

export function generateCity(i, j, { signals }) {
  const { mats, castsShadow } = getAssets();
  const G = getGeoms();
  const group = new THREE.Group(), owned = [], bumps = [], parked = [], batch = new Batcher();
  const put = batch.put.bind(batch);
  const rand = rng(i * 374761393 ^ j * 668265263 ^ 77);
  const x0 = i * C, z0 = j * C, cx = x0 + C / 2, cz = z0 + C / 2;
  const river = isRiver(i, j), station = isStn(i, j);
  const Wx = roadSpec(0, i, j).half, Wz = roadSpec(1, i, j).half;   // half-widths of the road along x (at z0) and along z (at x0)

  if (!river) put(G.footpath, mats.footpath, cx, 0, cz);

  /* ---- buildings: a 3 x 3 grid of towers (none on river or petrol-station blocks) ---- */
  const pitch = (C - 2 * RD - 2 * PK) / 3;
  for (const a of [-1, 0, 1]) {
    for (const b of [-1, 0, 1]) {
      const w = 15 + rand() * 5, d = 15 + rand() * 5;
      const h = rand() < 0.22 ? 10 + rand() * 18 : 32 + rand() * 95;
      const style = mats.buildings[rand() * mats.buildings.length | 0];
      const px = cx + a * pitch, pz = cz + b * pitch;
      if (station || river) continue;
      const tower = new THREE.BoxGeometry(w, h, d), uv = tower.attributes.uv;
      for (let k = 0; k < uv.count; k++) {                       // tile the window texture to the tower's size
        const face = k >> 2, su = (face < 2 ? d : w) / 6;
        uv.setXY(k, uv.getX(k) * su, uv.getY(k) * h / 6);
      }
      put(tower, style, px, h / 2 + 0.3, pz);
      tower.dispose();
      put(G.box, mats.roof, px, h + 0.36, pz, w, 0.12, d);       // roof slab
      if (h > 50 && rand() < 0.5) put(G.box, mats.roof, px, h + 3.4, pz, w * 0.4, 6, d * 0.4);   // rooftop plant
    }
  }

  /* ---- road looks and markings: four styles for ordinary roads, one multi-lane layout for boulevards ---- */
  for (const axis of [0, 1]) {
    if (axis && river) continue;
    const style = roadStyle(axis, axis ? i : j), ry = axis ? Math.PI / 2 : 0;
    const spec = axis ? roadSpec(1, i, j) : roadSpec(0, i, j), boulevard = spec === ROADS.boulevard;
    const at = (t, l) => axis ? [x0 + l, z0 + C / 2 + t] : [x0 + C / 2 + t, z0 + l];
    // markings stop short of the crossing roads at both ends, however wide those are
    const cross = axis ? [roadSpec(0, i, j).half, roadSpec(0, i, j + 1).half] : [roadSpec(1, i, j).half, roadSpec(1, i + 1, j).half];
    const stretch = (C - 2 * Math.max(...cross)) / (C - 2 * RD);
    if (boulevard) {
      const p = at(0, 0);
      if (style) put(G.roadOverlay, mats.roadOverlay[style], p[0], 0.02, p[1], stretch, 1, spec.half / RD, ry);
      const { median, laneWidth } = spec, lanes = spec.lanes.length;
      for (const s of [-1, 1]) {
        const y = at(0, s * 0.35); put(G.solidLine, mats.yellowLine, y[0], 0.03, y[1], stretch, 1, 1, ry);             // double yellow
        for (let k = 1; k < lanes; k++) { const d = at(0, s * (median + k * laneWidth)); put(G.dashLine, mats.dashLine, d[0], 0.03, d[1], stretch, 1, 1, ry); }
        const e = at(0, s * (median + lanes * laneWidth)); put(G.solidLine, mats.whiteLine, e[0], 0.03, e[1], stretch, 1, 1, ry);   // edge lines
      }
    } else {
      if (style) { const p = at(0, 0); put(G.roadOverlay, mats.roadOverlay[style], p[0], 0.02, p[1], stretch, 1, 1, ry); }
      if (style < 2) { const p = at(0, 0); put(G.dashLine, mats.dashLine, p[0], 0.03, p[1], stretch, 1, 1, ry); }
      if (style === 2) for (const l of [-0.35, 0.35]) { const p = at(0, l); put(G.solidLine, mats.yellowLine, p[0], 0.03, p[1], stretch, 1, 1, ry); }
      if (style === 1) for (const l of [-7.3, 7.3]) { const p = at(0, l); put(G.solidLine, mats.whiteLine, p[0], 0.03, p[1], stretch, 1, 1, ry); }
    }
  }

  /* ---- traffic lights: four corner poles, each with a head facing each approach ---- */
  const group2 = (i + j) & 1;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = x0 + sx * (Wz + 2), pz = z0 + sz * (Wx + 2);
      put(G.box, mats.signalPole, px, 3, pz, 0.3, 6, 0.3);
      for (let axis = 0; axis < 2; axis++) {
        const hx = axis === 0 ? px + sx * 0.5 : px, hz = axis === 0 ? pz : pz + sz * 0.5;
        put(G.box, mats.signalPole, hx, 5.2, hz, axis ? 0.7 : 0.4, 1.8, axis ? 0.4 : 0.7);
        for (let c = 0; c < 3; c++) {
          put(G.lampSphere, signals.lamp(group2, axis, c), hx + (axis === 0 ? sx * 0.22 : 0), 5.8 - c * 0.6, hz + (axis === 1 ? sz * 0.22 : 0), 0.25, 0.25, 0.25);
        }
      }
    }
  }

  /* ---- kerbside parking: marked bays in the strip beside each road, some with parked cars ---- */
  for (const axis of [0, 1]) {
    for (const side of [-1, 1]) {
      // no bays beside a boulevard (its parking strip is lanes), nor on the side that faces a river, highway or petrol station
      if (isBoulevard(axis, axis ? i : j)) continue;
      const ni = axis && side < 0 ? i - 1 : i, nj = !axis && side < 0 ? j - 1 : j;
      if (isRiver(ni, nj) || isStn(ni, nj) || isHwy(ni, nj)) continue;
      const ry = axis ? Math.PI / 2 : 0;
      const at = (t, l) => axis ? [x0 + side * l, z0 + t] : [x0 + t, z0 + side * l];
      for (let k = 0; k <= 7; k++) { const p = at(20 + k * 8.5, 10.5); put(G.parkingBay, mats.whiteLine, p[0], 0.035, p[1], 1, 1, 1, ry); }
      { const p = at(50.25, 8.1); put(G.parkingEdge, mats.whiteLine, p[0], 0.035, p[1], 60.5, 1, 1, ry); }
      for (let k = 0; k < 7; k++) {
        if (!(rand() < 0.45)) continue;
        const p = at(24.25 + k * 8.5, 10.5), f = rand() < 0.5 ? 1 : -1;
        const hx = axis ? 0 : f, hz = axis ? f : 0;
        const model = CAR.models[rand() * CAR.models.length | 0];
        const colour = CAR.parkedColors[rand() * CAR.parkedColors.length | 0];
        putParkedCar(batch, model, colour, p[0], p[1], axis ? (f > 0 ? 0 : Math.PI) : (f > 0 ? Math.PI / 2 : -Math.PI / 2));
        parked.push({ x: p[0], z: p[1], hx, hz });
      }
    }
  }

  if (station) buildStation(batch, cx, cz);

  /* ---- river: water, low banks, and a ramped bridge carrying the north-south road ---- */
  if (river) {
    put(G.water, mats.water, x0 + C / 2, 0.1, z0 + C / 2);
    for (const zz of [z0 + RD + 0.3, z0 + C - RD - 0.3]) put(G.box, mats.footpath, x0 + C / 2, 0.4, zz, C - 30, 0.8, 0.6);
    const deckHeight = (x, z) => bridgeY(z - z0), half = riverBridgeHalf(i), spec = roadSpec(1, i, j);
    const strip = (w, lift, off = 0) => ribbon(false, x0, z0, RD, C - RD, w, lift, deckHeight, off);
    batch.add(mats.highway, strip(half - 0.1, 0.05));
    if (spec === ROADS.boulevard) {                                                      // a multi-lane bridge carries the boulevard markings across
      for (const s of [-1, 1]) {
        batch.add(mats.yellowLine, strip(0.1, 0.1, s * 0.35));
        for (let k = 1; k < spec.lanes.length; k++) batch.add(mats.dashLine, strip(0.17, 0.1, s * (spec.median + k * spec.laneWidth)));
        batch.add(mats.whiteLine, strip(0.1, 0.1, s * (spec.median + spec.lanes.length * spec.laneWidth)));
      }
    } else {
      batch.add(mats.dashLine, strip(0.17, 0.1));
    }
    for (let k = 0; k < 28; k++) {                                                       // rails and girders
      const t = RD + (k + 0.5) * 3, hh = bridgeY(t);
      for (const s of [-1, 1]) {
        put(G.box, mats.concrete, x0 + s * half, hh + 0.55, z0 + t, 0.3, 1, 3.1);
        put(G.box, mats.concrete, x0 + s * half, hh - 0.5, z0 + t, 0.5, 0.9, 3.1);
      }
    }
    for (let k = 0; k < 7; k++) {                                                        // piers
      const t = RD + (k + 0.5) * 12, hh = bridgeY(t);
      if (hh > 1) put(G.cyl, mats.concrete, x0, hh / 2 - 0.4, z0 + t, 1.6, hh, 1.6);
    }
  }

  /* ---- crosswalks on every arm of the intersection ---- */
  for (const s of [-1, 1]) {
    put(G.crosswalk, mats.crosswalk, x0 + s * (Wz + 2.7), 0.035, z0, 1, 1, (Wx - 1) / 7);                 // across the road along x
    put(G.crosswalk, mats.crosswalk, x0, 0.035, z0 + s * (Wx + 2.7), 1, 1, (Wz - 1) / 7, Math.PI / 2);   // across the road along z
  }

  /* ---- street trees along the footpath edge ---- */
  for (let n = 0; n < (river ? 0 : 8); n++) {
    const side = rand() * 4 | 0, off = (rand() - 0.5) * 60, inset = C / 2 - RD - PK - 0.7;
    const tx = cx + (side < 2 ? (side ? inset : -inset) : off), tz = cz + (side < 2 ? off : (side === 2 ? inset : -inset));
    const trunk = 2.2 + rand() * 1.2, crown = 1.4 + rand() * 0.8;
    put(G.cyl, mats.trunk, tx, 0.3 + trunk / 2, tz, 0.22, trunk, 0.22);
    put(G.leaf, mats.leaves[rand() * 3 | 0], tx, 0.3 + trunk + crown * 0.6, tz, crown, crown * 1.15, crown);
  }

  batch.build(group, owned, castsShadow);

  /* ---- speed bumps: separate meshes so the physics can find them; tagged so the world bend leaves their shape alone ---- */
  const addBump = (x, z, axis) => {
    const m = new THREE.Mesh(G.box, mats.speedBump);
    m.scale.set(axis === 'z' ? 2 * RD : 1.4, 0.16, axis === 'z' ? 1.4 : 2 * RD);
    m.castShadow = m.receiveShadow = true;
    m.position.set(x, 0.08, z);
    m.userData.isBump = true;
    group.add(m);
    bumps.push({ x, z, ax: axis, in: false });
  };
  const bumpZ = !river && ((i === 0 && j === 0) || rand() < 0.5), bumpX = rand() < 0.5;
  if (bumpZ && Wz === RD) addBump(x0, cz, 'z');     // no speed bumps on boulevards
  if (bumpX && Wx === RD) addBump(cx, z0, 'x');

  return { group, owned, bumps, parked };
}
