/**
 * One highway cell: rolling terrain (grass or desert), roads on every third grid line, tunnels where a hill
 * covers the road, bridges where the ground drops away, interchanges with sweeping corner ramps, and scenery.
 *
 * Deterministic per (i, j); the rand() call order matters. Grid coordinates; bent into world space by the chunk manager.
 */
import * as THREE from 'three';
import { BRIDGE, C, ROADS } from '../config.js';
import { rng } from '../util/math.js';
import { Batcher } from '../util/batcher.js';
import { getAssets } from '../assets.js';
import { getGeoms } from './geometries.js';
import { Fe, Gh, Gt, Hr, deckAt, deckLift, dzf, isBridgeJunction, isDesert, overAxis, roadAt } from './zones.js';
import { girder, ribbon, terrainGeometry } from './surfaces.js';
import { getTrees } from './trees.js';
import { buildTown, townHouses } from './town.js';

const FW = ROADS.freeway;

/** Is there an intersection at the corner of cell (ci, cj), and is it a bridge? (Roads on both axes there.) */
const cornerInfo = (ci, cj) => ({ junction: roadAt(ci, cj, 'x') && roadAt(ci, cj, 'z'), bridge: isBridgeJunction(ci, cj) });

export function generateHighway(i, j) {
  const { mats, castsShadow } = getAssets();
  const G = getGeoms();
  const group = new THREE.Group(), owned = [], batch = new Batcher();
  const put = batch.put.bind(batch);
  const x0 = i * C, z0 = j * C;
  const rand = rng(i * 374761393 ^ j * 668265263 ^ 91);
  const desert = isDesert(i, j);

  const terrain = new THREE.Mesh(terrainGeometry(x0, z0, desert), mats.terrain);
  terrain.receiveShadow = true;
  group.add(terrain);
  owned.push(terrain.geometry);

  // lateral positions of the lane lines, from the centre line: median edges, lane dividers, outer edge
  const edges = FW.lanes.map((_, k) => FW.median + (k + 1) * FW.laneWidth);   // [4.5, 8.1, 11.7]
  const medianOff = FW.median / 2;

  for (const axis of ['x', 'z']) {
    if (!roadAt(i, j, axis)) continue;
    const X = axis === 'x', ax = X ? 0 : 1;
    const heightAt = (x, z) => Hr(x, z) + deckLift(x, z, ax);   // the road, raised where it is carried over a junction
    // the road meets a cross road at each end of this cell; at a level junction the lane lines stop short of it
    const startCorner = cornerInfo(i, j);
    const endCorner = X ? cornerInfo(i + 1, j) : cornerInfo(i, j + 1);
    const t0 = startCorner.junction && !startCorner.bridge ? FW.half + 0.5 : 0;
    const t1 = C - (endCorner.junction && !endCorner.bridge ? FW.half + 0.5 : 0);

    batch.add(desert ? mats.desertRoad : mats.highway, ribbon(X, x0, z0, 0, C, FW.half, 0.06, heightAt));
    for (const s of [-1, 1]) batch.add(mats.yellowLine, ribbon(X, x0, z0, t0, t1, 0.1, 0.1, heightAt, s * medianOff));   // double yellow centre
    for (const s of [-1, 1]) {
      batch.add(mats.whiteLine, ribbon(X, x0, z0, t0, t1, 0.13, 0.1, heightAt, s * edges[edges.length - 1]));        // solid edge lines
      for (const e of edges.slice(0, -1)) batch.add(mats.dashLine, ribbon(X, x0, z0, t0, t1, 0.17, 0.12, heightAt, s * e));   // dashed lane dividers
    }

    // a tunnel is anywhere the hill covers the road, or the road's edges
    const tunnelAt = (t) => {
      const x = X ? x0 + t : x0, z = X ? z0 : z0 + t;
      return [0, -12, 12].some((o) => dzf(Fe(X ? x : x + o, X ? z + o : z)) > 0.05);
    };
    for (let k = 0; k < 20; k++) {
      const t = k * 5 + 2.5, x = X ? x0 + t : x0, z = X ? z0 : z0 + t;
      const R = Hr(x, z), ground = Gh(x, z), dz = dzf(Fe(x, z));
      const inTunnel = tunnelAt(t);
      if (inTunnel) {                     // concrete portal face where a tunnel starts or ends
        for (const e of [-1, 1]) {
          if (tunnelAt(t + e * 5)) continue;
          const pt = t + e * 2.5, px = X ? x0 + pt : x0, pz = X ? z0 : z0 + pt;
          put(G.portal, mats.concrete, px, Hr(px, pz), pz, 1, 1, 1, X ? Math.PI / 2 : 0);
        }
      }
      if (dz > 0.05 || inTunnel) {
        put(G.tunnel, mats.concrete, x, R, z, 1, 1, 1, X ? Math.PI / 2 : 0);   // tunnel slice
      } else if (R - ground > 2.5) {      // bridge over a valley: deck, rails, piers
        const wide = 2 * (FW.half + 1.3), rail = FW.half + 1.1;
        put(G.box, mats.concrete, x, R - 0.6, z, X ? 5.4 : wide, 1.2, X ? wide : 5.4);
        put(G.box, mats.concrete, X ? x : x - rail, R + 0.45, X ? z - rail : z, X ? 5.4 : 0.3, 0.9, X ? 0.3 : 5.4);
        put(G.box, mats.concrete, X ? x : x + rail, R + 0.45, X ? z + rail : z, X ? 5.4 : 0.3, 0.9, X ? 0.3 : 5.4);
        if (k % 3 === 0) for (const l of [-7, 7]) put(G.cyl, mats.concrete, X ? x : x + l, (ground + R - 1.2) / 2, X ? z + l : z, 1.6, R - ground - 1.2, 1.6);
      }
    }

    // high bridge: where this road is carried over a junction, a deck with parapets and piers under the ramps
    const lifted = [];
    for (let k = 0; k <= 20; k++) {
      const t = k * 5, x = X ? x0 + t : x0, z = X ? z0 : z0 + t;
      lifted.push(deckLift(x, z, ax));
    }
    const span = (min) => {
      const ks = lifted.map((v, k) => (v >= min ? k : -1)).filter((k) => k >= 0);
      return ks.length ? [Math.max(0, ks[0] - 1) * 5, Math.min(20, ks[ks.length - 1] + 1) * 5] : null;
    };
    const deckSpan = span(0.05), railSpan = span(BRIDGE.minRail);
    if (deckSpan) batch.add(mats.concrete, girder(X, x0, z0, deckSpan[0], deckSpan[1], BRIDGE.halfWidth, 0, -BRIDGE.thickness, 0, heightAt));
    if (railSpan) {
      for (const s of [-1, 1]) {
        batch.add(mats.concrete, girder(X, x0, z0, railSpan[0], railSpan[1], 0.22, s * (BRIDGE.halfWidth - 0.22), 0, BRIDGE.railHeight, heightAt));
      }
    }
    for (let k = 0; k < 20; k += 2) {     // piers under the ramps (the level part rests on the abutment columns below)
      const t = k * 5 + 2.5, x = X ? x0 + t : x0, z = X ? z0 : z0 + t, d = deckAt(x, z);
      if (!d || d.axis !== ax || d.lift < 2.2 || Math.abs(d.along) < BRIDGE.flat) continue;
      for (const l of [-9, 9]) {
        const px = X ? x : x + l, pz = X ? z + l : z, bottom = Hr(px, pz) + d.lift - BRIDGE.thickness, top0 = Gt(px, pz);
        put(G.cyl, mats.concrete, px, (top0 + bottom) / 2, pz, 1.3, bottom - top0, 1.3);
      }
    }
  }

  // bridge junction: columns carrying the level part of the deck, just outside the freeway that passes underneath
  if (isBridgeJunction(i, j)) {
    const ov = overAxis(i, j);
    for (const s of [-1, 1]) {
      for (const l of [-9, 9]) {
        const px = ov === 0 ? x0 + s * 16.5 : x0 + l, pz = ov === 0 ? z0 + l : z0 + s * 16.5;
        const base = Hr(px, pz) - 0.3, bottom = Hr(px, pz) + BRIDGE.height - BRIDGE.thickness;
        put(G.cyl, mats.concrete, px, (base + bottom) / 2, pz, 1.4, bottom - base, 1.4);
      }
    }
  } else if (roadAt(i, j, 'x') && roadAt(i, j, 'z')) {
    // a level interchange: junction plus four large sweeping corner ramps
    put(G.junction, mats.interchange, x0, 0, z0);
    for (let k = 0; k < 4; k++) put(G.interchangeRamp, mats.interchange, x0, 0, z0, 1, 1, 1, k * Math.PI / 2);
  }

  // towns: houses (nothing is drawn or removed unless this is a town cell)
  const houses = townHouses(i, j);
  const nearHouse = (x, z) => houses.some((h) => Math.abs(x - h.x) < h.hw + 3 && Math.abs(z - h.z) < h.hd + 3);
  buildTown(batch, houses);

  // scenery: trees and rocks, or cacti and rocks in the desert
  for (let n = 0; n < 10; n++) {
    const x = x0 + 20 + rand() * (C - 40), z = z0 + 20 + rand() * (C - 40), y = Gh(x, z);
    const s = 1.6 + rand() * 1.2, hh = 2.5 + rand() * 1.5;
    if (houses.length && nearHouse(x, z)) { if (!desert) rand(); continue; }   // (keeps the draw order, so nothing else moves)
    if (desert) {
      if (n % 2) {
        put(G.cyl, mats.cactus, x, y + hh / 2, z, 0.45, hh, 0.45);
        put(G.cyl, mats.cactus, x + 0.9, y + hh * 0.6, z, 0.28, hh * 0.45, 0.28);
      } else {
        put(G.leaf, mats.rock, x, y + s * 0.3, z, s * 1.4, s * 0.7, s);
      }
    } else {
      const pick = rand() * 3 | 0, trees = getTrees(), k = s * 0.58 + hh * 0.08;
      put(pick === 2 ? trees.conifer[n & 1] : trees.broadleaf[(n + pick) % 4], mats.tree, x, y - 0.1, z, k, k * (0.9 + hh * 0.1), k, n * 2.1);
    }
  }

  // the interchange surface rides on the road grade, so lift each vertex to it
  batch.build(group, owned, castsShadow, (mat, geo) => {
    if (mat !== mats.interchange) return;
    const p = geo.attributes.position;
    for (let q = 0; q < p.count; q++) p.setY(q, Hr(p.getX(q), p.getZ(q)) + 0.07);
  });

  return { group, owned, bumps: [], parked: null, houses };
}
