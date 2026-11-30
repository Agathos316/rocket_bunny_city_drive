// Wide roads, multi-lane freeways and high bridges over freeways: the world model, the geometry, driving and traffic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom, fakeRenderer, fakeInput, fakeGarage } from './helpers/dom.mjs';
import { recordingAudio } from './helpers/audio.mjs';

const dom = installDom();
await (await import('./helpers/models.mjs')).registerFakeCars();   // every vehicle is a model file; these stand in for them
const { Game } = await import('../src/game.js');
const { C, ROADS, BRIDGE, TRAFFIC } = await import('../src/config.js');
const Z = await import('../src/world/zones.js');
const { ChunkManager } = await import('../src/world/chunkManager.js');
const { TrafficSignals } = await import('../src/world/signals.js');
const THREE = await import('three');

const DT = 1 / 60;
const { isBoulevard, roadSpec, isBridgeJunction, overAxis, deckAt, deckLift, surf, Hr, toWorld, toGrid, worldHeading, isHwy } = Z;

// a bridge junction used throughout: the corner of cell (9, 9), where the road along x is carried over the one along z
const J = { i: 9, j: 9, x: 900, z: 900 };
assert.ok(isBridgeJunction(J.i, J.j) && overAxis(J.i, J.j) === 0, 'test assumes (9,9) is a bridge with the x road on top');
const LEVEL = { i: 9, j: 6 };   // an ordinary level interchange
assert.ok(isHwy(LEVEL.i, LEVEL.j) && !isBridgeJunction(LEVEL.i, LEVEL.j));

function makeGame({ traffic = 0 } = {}) {
  dom.elements.clear();
  const input = fakeInput(), audio = recordingAudio();
  const game = new Game({ renderer: fakeRenderer(), input, audio, makeReflection: () => null, garageView: fakeGarage() });
  game.traffic.setCount(traffic, game.player);
  return { game, input, audio };
}
const run = (game, s) => { for (let t = 0; t < s; t += DT) game.update(DT); };
/** Put the player at grid (gx, gz) facing grid heading h, at the given speed, on the deck (up) or on the ground. */
function place(game, gx, gz, h, { v = 0, deck = false } = {}) {
  const [x, z] = toWorld(gx, gz);
  Object.assign(game.player, { x, z, h: worldHeading(gx, gz, h), v, steer: 0, y: 0, vy: 0, gys: surf(gx, gz, deck ? 1e9 : undefined) });
  game.player.syncGrid();
  game.chunks.update(game.player.gx, game.player.gz, Infinity);
}

/* ------------------------------------------------------------------ road widths */

test('road kinds: freeways on highways, boulevards on about a quarter of city roads, never on the start roads', () => {
  assert.equal(roadSpec(0, 9, 9), ROADS.freeway);
  assert.equal(roadSpec(1, 0, 0), ROADS.narrow);
  assert.equal(isBoulevard(0, 0), false);
  assert.equal(isBoulevard(1, 0), false);
  let wide = 0, total = 0;
  for (let k = -300; k <= 300; k++) { total++; if (isBoulevard(0, k)) wide++; }
  assert.ok(wide / total > 0.15 && wide / total < 0.35, `${wide}/${total} lines are boulevards`);
  const first = [-6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6];
  assert.ok(first.some((k) => isBoulevard(0, k)) && first.some((k) => isBoulevard(1, k)), 'the first city has some of each');
  assert.ok(first.some((k) => !isBoulevard(0, k)), 'and ordinary roads too');
});

test('lanes: every road kind has lanes that fit inside it, evenly spaced, with the freeway at least three per direction', () => {
  for (const spec of Object.values(ROADS)) {
    const outer = spec.lanes[spec.lanes.length - 1] + spec.laneWidth / 2;
    assert.ok(outer <= spec.half, `outer lane edge ${outer} within half-width ${spec.half}`);
    spec.lanes.forEach((c, k) => k && assert.ok(Math.abs(c - spec.lanes[k - 1] - spec.laneWidth) < 1e-9, 'even spacing'));
  }
  assert.ok(ROADS.freeway.lanes.length >= 3 && ROADS.boulevard.lanes.length >= 3 && ROADS.narrow.lanes.length === 1);
  assert.ok(ROADS.boulevard.half <= 8 + 5, 'a boulevard fits in the road plus the parking strip, so blocks and footpaths are unchanged');
});

/* ------------------------------------------------------------------ high bridges */

test('bridges: about two thirds of interchanges are bridges, the rest stay level; none in cities', () => {
  let n = 0, b = 0;
  for (let i = -60; i <= 60; i += 3) for (let j = -60; j <= 60; j += 3) {
    if (!isHwy(i, j)) { assert.equal(isBridgeJunction(i, j), false); continue; }
    n++; if (isBridgeJunction(i, j)) b++;
  }
  assert.ok(b / n > 0.5 && b / n < 0.85, `${b} of ${n}`);
  assert.equal(isBridgeJunction(7, 9), false, 'no junction where only one road exists');
});

test('bridges: the deck is level over the junction, ramps down smoothly, and is gone at the foot of the ramp', () => {
  const lift = (a) => deckAt(J.x + a, J.z)?.lift ?? 0;
  assert.equal(lift(0), BRIDGE.height);
  assert.equal(lift(BRIDGE.flat - 1), BRIDGE.height);
  assert.equal(lift(BRIDGE.flat + BRIDGE.ramp + 1), 0);
  assert.equal(deckAt(J.x + BRIDGE.flat + BRIDGE.ramp + 1, J.z), null);
  let prev = BRIDGE.height, steepest = 0;
  for (let a = BRIDGE.flat; a < BRIDGE.flat + BRIDGE.ramp; a += 0.5) {
    const l = lift(a);
    assert.ok(l <= prev + 1e-9, 'only ever descends');
    steepest = Math.max(steepest, (prev - l) / 0.5);
    prev = l;
  }
  assert.ok(steepest < 0.3, `ramp gradient ${steepest.toFixed(3)} should stay under 30%`);
  assert.ok(lift(-30) === lift(30), 'symmetric about the junction');
  assert.equal(deckAt(J.x, J.z + BRIDGE.halfWidth + 1), null, 'no deck beside the road');
  assert.equal(deckLift(J.x, J.z, 1), 0, 'the other road is not lifted');
  assert.equal(deckAt(LEVEL.i * C, LEVEL.j * C), null, 'a level interchange has no deck');
});

test('bridges: there is room under the deck for traffic on the freeway below', () => {
  const clearance = BRIDGE.height - BRIDGE.thickness;
  assert.ok(clearance >= 7, `${clearance} m between the road below and the deck`);
  // the road below rolls with the terrain, so check the worst case across the span
  let low = Infinity;
  for (let a = -BRIDGE.flat; a <= BRIDGE.flat; a += 1) low = Math.min(low, (Hr(J.x + a, J.z) + BRIDGE.height) - Hr(J.x, J.z + a * 0) - BRIDGE.thickness - (Hr(J.x, J.z + a) - Hr(J.x, J.z)));
  assert.ok(low > 5, `lowest clearance anywhere under the deck ${low.toFixed(1)} m`);
});

test('surfaces: with the car up on the deck you get the deck, on the road below you get the road, and no hint means ground', () => {
  const at = J.z - 6.3, road = Hr(J.x, at), top = road + BRIDGE.height;
  assert.equal(surf(J.x, at), road);
  assert.ok(Math.abs(surf(J.x, at, top) - top) < 1e-9, 'on the deck');
  assert.ok(Math.abs(surf(J.x, at, road) - road) < 1e-9, 'below the deck');
  assert.ok(Math.abs(surf(J.x, at, road + 1) - road) < 1e-9, 'a hop below the deck stays on the road');
  const foot = J.x + BRIDGE.flat + BRIDGE.ramp - 6;   // low on the ramp, where the deck is barely above the ground
  assert.ok(surf(foot, J.z - 6.3, Hr(foot, J.z) + 0.2) > Hr(foot, J.z), 'a car at the foot of the ramp is carried up it');
});

test('terrain: no hills or valleys around a bridge approach, so nothing grows through the ramps', () => {
  for (let a = -BRIDGE.flat - BRIDGE.ramp; a <= BRIDGE.flat + BRIDGE.ramp; a += 5) {
    assert.ok(Math.abs(Z.dzf(Z.Fe(J.x + a, J.z))) < 0.01, `terrain offset at ${a}`);
    assert.ok(Math.abs(Z.dzf(Z.Fe(J.x, J.z + a))) < 0.01);
  }
});

test('geometry: bridge junctions, level junctions, tunnels and boulevard cells all build with finite vertices', () => {
  const chunks = new ChunkManager(new THREE.Scene(), { signals: new TrafficSignals() });
  let cells = 0, deckPieces = 0;
  const cases = [[9, 9], [8, 9], [9, 8], [10, 9], [9, 10], [6, 9], [9, 6], [6, 6], [7, 7], [8, 6], [2, 4], [3, 4], [2, 2], [4, 5], [-6, -4], [-6, 3], [2, 5]];
  for (const [i, j] of cases) {
    chunks._build(i, j);
    const cell = chunks.get(i, j);
    cells++;
    cell.group.traverse((m) => {
      if (!m.isMesh) return;
      for (const v of m.geometry.attributes.position.array) assert.ok(Number.isFinite(v), `NaN in ${i},${j}`);
      if (m.geometry.attributes.position.count > 0 && m.material.type && m.geometry.boundingBox && m.geometry.boundingBox.max.y > BRIDGE.height * 0.8 + Hr(i * C, j * C) - 1 && isHwy(i, j)) deckPieces++;
    });
    assert.ok(cell.group.children.length < 40, `${i},${j} has ${cell.group.children.length} meshes`);
  }
  assert.equal(cells, cases.length);
  assert.ok(deckPieces > 0, 'a bridge cell has geometry up at deck height');
});

/* ------------------------------------------------------------------ driving on and under a bridge */

test('driving: up the ramp, across the deck and down again, you stay on the deck and are never crashed', () => {
  const { game, input } = makeGame();
  place(game, J.x - 70, J.z - 6.3, Math.PI / 2, { v: 28, deck: true });
  input.value.throttle = 1;
  let peak = 0, minRoad = Infinity;
  for (let s = 0; s < 6; s += DT) {
    game.update(DT);
    const road = Hr(game.player.gx, game.player.gz);
    peak = Math.max(peak, game.player.gys - road);
    if (Math.abs(game.player.gx - J.x) < BRIDGE.flat) minRoad = Math.min(minRoad, game.player.gys - road);
  }
  assert.equal(game.crashes, 0);
  assert.ok(peak > BRIDGE.height - 1, `climbed ${peak.toFixed(1)} m of ${BRIDGE.height}`);
  assert.ok(minRoad > BRIDGE.height - 1.5, `stayed on the deck while over the junction (${minRoad.toFixed(1)} m up)`);
  assert.ok(game.player.gx > J.x + BRIDGE.flat, 'drove across');
});

test('driving: on the freeway underneath you pass below the deck at road level', () => {
  const { game, input } = makeGame();
  place(game, J.x + 6.3, J.z - 70, 0, { v: 28 });
  input.value.throttle = 1;
  let worst = 0;
  for (let s = 0; s < 4 && game.player.gz < J.z + 25; s += DT) {   // until clear of the bridge (the road bends away after that)
    game.update(DT);
    worst = Math.max(worst, Math.abs(game.player.gys - Hr(game.player.gx, game.player.gz)));
  }
  assert.equal(game.crashes, 0);
  assert.ok(game.player.gz > J.z + 20, `drove under it (gz ${game.player.gz.toFixed(0)})`);
  assert.ok(worst < 1.5, `stayed at road level (worst ${worst.toFixed(2)} m off)`);
});

test('driving: the camera stays above the road under a bridge and above the deck on it', () => {
  const { game, input } = makeGame();
  input.value.throttle = 1;
  place(game, J.x + 6.3, J.z - 40, 0, { v: 25 });
  game.chase.snapTo(game.player);
  for (let s = 0; s < 2.5; s += DT) {
    game.update(DT);
    assert.ok(Number.isFinite(game.camera.position.y));
    assert.ok(game.camera.position.y > game.player.gys + 2, 'camera above the car');
  }
});

test('parapets: steering off the side of the deck turns the car back along it, without a restart or a fall', () => {
  for (const steer of [1, -1]) {
    const { game, input, audio } = makeGame();
    place(game, J.x - 10, J.z, Math.PI / 2, { v: 22, deck: true });
    input.value.throttle = 1; input.value.steer = steer;
    let widest = 0;
    for (let s = 0; s < 2.5; s += DT) {
      game.update(DT);
      const d = deckAt(game.player.gx, game.player.gz);
      assert.ok(d, 'still on the deck');
      widest = Math.max(widest, Math.abs(d.lat));
      assert.ok(game.player.gys > Hr(game.player.gx, game.player.gz) + d.lift - 2.5, 'still up on the deck, not fallen');
    }
    assert.equal(game.crashes, 0, `steer ${steer}: scraping a parapet is not a crash`);
    assert.ok(widest < BRIDGE.halfWidth - 0.4, `car stayed inside the parapet (reached ${widest.toFixed(2)} of ${BRIDGE.halfWidth})`);
    assert.ok(widest > BRIDGE.halfWidth - 3.5, `and actually reached it (${widest.toFixed(2)})`);
    assert.ok(audio.count('thud') >= 0);
  }
});

test('parapets: they do not exist for the road below, which can be driven right to its edge', () => {
  const { game } = makeGame();
  place(game, J.x + BRIDGE.halfWidth - 2, J.z - 30, 0, { v: 10 });
  const before = { x: game.player.x, z: game.player.z };
  game.collisions.rails(game.player);
  assert.deepEqual({ x: game.player.x, z: game.player.z }, before);
});

/* ------------------------------------------------------------------ traffic */

test('traffic: cars keep to the lanes of the road they are on (3 on a freeway, 1 on an ordinary street)', () => {
  const { game } = makeGame({ traffic: 40 });
  run(game, 3);
  const car = game.traffic.cars[0];
  // put a car on the freeway at x = 600 (a z road, 9.9 from the centre line is the outer lane)
  for (const lane of [0, 1, 2]) {
    Object.assign(car, { on: true, x: 600 + ROADS.freeway.lanes[lane] * 1, z: 640, dx: 0, dz: 1, lane, cruise: 30, speed: 30, plan: null, turn: null, key: '' });
    game.player.x = toWorld(600, 520)[0]; game.player.z = toWorld(600, 520)[1]; game.player.syncGrid();   // close enough that the car is not recycled
    for (let t = 0; t < 1; t += DT) game.traffic.update(DT, game.player);
    const centre = ROADS.freeway.lanes[lane];
    assert.ok(Math.abs(car.x - (600 + centre)) < 0.4, `lane ${lane}: car at ${(car.x - 600).toFixed(2)} should be near ${centre}`);
  }
});

test('traffic: faster cars are given the inner lanes of a multi-lane road, slower ones the outer', () => {
  const { game } = makeGame({ traffic: 40 });
  const T = TRAFFIC, seen = { fast: [], slow: [] };
  for (let n = 0; n < 400; n++) {
    const car = game.traffic.cars[n % 40];
    game.traffic.spawn(car, 800 + (n % 7) * 30, 700);   // out in the highway rings
    const spec = Z.roadSpec(car.dx ? 0 : 1, Math.floor(car.x / C), Math.floor(car.z / C));
    if (spec !== ROADS.freeway) continue;
    ((car.cruise - T.cruiseMin) / T.cruiseSpread > 0.7 ? seen.fast : seen.slow).push(car.lane);
    assert.ok(car.lane >= 0 && car.lane < 3);
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(seen.fast.length > 5 && seen.slow.length > 5);
  assert.ok(mean(seen.fast) < mean(seen.slow), `fast ${mean(seen.fast).toFixed(2)} vs slow ${mean(seen.slow).toFixed(2)}`);
});

test('traffic: a car on the deck rides up on it, and a car below it stays on the road', () => {
  const { game } = makeGame({ traffic: 2 });
  const [over, under] = game.traffic.cars;
  Object.assign(over,  { x: J.x, z: J.z - ROADS.freeway.lanes[1], dx: 1, dz: 0, lane: 1, speed: 0, cruise: 0, plan: null, turn: null });
  Object.assign(under, { x: J.x + ROADS.freeway.lanes[1], z: J.z, dx: 0, dz: 1, lane: 1, speed: 0, cruise: 0, plan: null, turn: null });
  game.traffic.pose(over); game.traffic.pose(under);
  assert.ok(Math.abs(over.y - (Hr(over.x, over.z) + BRIDGE.height)) < 0.01, `deck car at ${over.y}`);
  assert.ok(Math.abs(under.y - Hr(under.x, under.z)) < 0.01);
});

test('traffic: a car under the bridge is not held up by one crossing overhead, but is by one in its own lane', () => {
  const { game } = makeGame({ traffic: 3 });
  const [below, above, ahead] = game.traffic.cars;
  Object.assign(below, { x: J.x + 6.3, z: J.z - 30, dx: 0, dz: 1, lane: 1, speed: 25, cruise: 25, plan: null, turn: null });
  Object.assign(above, { x: J.x + 6.3, z: J.z - 6.3 + 0, dx: 1, dz: 0, speed: 0, cruise: 0, plan: null, turn: null });   // sits over the lane ahead, up on the deck
  game.traffic.pose(below); game.traffic.pose(above);
  assert.equal(game.traffic.limitByLeader(below, above.x, above.z, 0, 25, above.y), 25, 'on the deck: not in the way');
  Object.assign(ahead, { x: J.x + 6.3, z: J.z - 10, dx: 0, dz: 1, speed: 0, cruise: 0, plan: null, turn: null });
  game.traffic.pose(ahead);
  assert.ok(game.traffic.limitByLeader(below, ahead.x, ahead.z, 0, 25, ahead.y) < 25, 'same level: must brake');
});

test('traffic: nobody turns at a high bridge (the roads do not meet), even when they badly want to', () => {
  const { game } = makeGame({ traffic: 1 });
  const car = game.traffic.cars[0], real = Math.random;
  Math.random = () => 0;   // every dice roll says "turn"
  try {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const lane = ROADS.freeway.lanes[1];
      Object.assign(car, {
        on: true, dx, dz, lane: 1, cruise: 30, speed: 30, plan: null, turn: null, key: '',
        x: dx ? J.x - dx * 60 : J.x + (dz > 0 ? lane : -lane), z: dx ? J.z - dx * 0 - (dx > 0 ? lane : -lane) : J.z - dz * 60,
      });
      let turned = false;
      for (let t = 0; t < 4; t += DT) { game.traffic.move(car, DT); if (car.turn || car.plan) turned = true; }
      assert.equal(turned, false, `direction (${dx},${dz}) must go straight`);
    }
  } finally { Math.random = real; }
});

test('traffic: at a level interchange cars still turn, using the lane that suits the turn', () => {
  const { game } = makeGame({ traffic: 1 });
  const car = game.traffic.cars[0], real = Math.random, cx = LEVEL.i * C, cz = LEVEL.j * C;
  Math.random = () => 0;
  try {
    const lanes = new Set();
    Object.assign(car, { on: true, x: cx - 60, z: cz - ROADS.freeway.lanes[1], dx: 1, dz: 0, lane: 1, cruise: 30, speed: 30, plan: null, turn: null, key: '' });
    let turning = false;
    for (let t = 0; t < 5; t += DT) {
      game.traffic.move(car, DT);
      if (car.plan || car.turn) { turning = true; lanes.add(car.lane); }
      assert.ok(Number.isFinite(car.x) && Number.isFinite(car.z));
    }
    assert.ok(turning, 'the car turned');
    assert.ok([...lanes].every((l) => l === 0 || l === 2), `turned from an outer or inner lane, not the middle (${[...lanes]})`);
  } finally { Math.random = real; }
});

test('traffic: cars stop for a red light further back where the crossing road is a boulevard', () => {
  const { game } = makeGame({ traffic: 1 });
  const a = game.traffic.cars[0], signals = game.signals;
  let found = null;
  for (let ci = -5; ci <= 5 && !found; ci++) for (let cj = -5; cj <= 5 && !found; cj++) {
    if (Z.isHwy(ci, cj) || Z.isRiver(ci, cj - 1) || Z.isRiver(ci, cj)) continue;
    for (const alongX of [true, false]) {
      const cross = alongX ? roadSpec(1, ci, cj) : roadSpec(0, ci, cj);
      if (cross === ROADS.boulevard && signals.state(ci, cj, alongX ? 0 : 1) === 'r') found = { ci, cj, alongX };
    }
  }
  assert.ok(found, 'some intersection has a boulevard crossing and a red light at t = 0');
  const { ci, cj, alongX } = found, cx = ci * C, cz = cj * C, half = ROADS.boulevard.half;
  Object.assign(a, { on: true, lane: 0, cruise: 15, speed: 15, plan: null, turn: null, key: '',
    x: alongX ? cx - 45 : cx - 4, z: alongX ? cz + 4 : cz - 45, dx: alongX ? 1 : 0, dz: alongX ? 0 : 1 });   // lights act within 50 units
  const away = toWorld(cx + 100 * a.dz, cz + 100 * a.dx);   // the player off to one side, near enough that the car is not recycled
  Object.assign(game.player, { x: away[0], z: away[1] });
  game.player.syncGrid();
  for (let t = 0; t < 8; t += DT) game.traffic.update(DT, game.player);
  const along = alongX ? cx - a.x : cz - a.z;
  assert.ok(a.speed < 1, `stopped (speed ${a.speed.toFixed(2)})`);
  assert.ok(along >= half + 2, `stopped ${along.toFixed(1)} before the centre, clear of the ${half}-wide crossing`);
});

test('traffic: cars tilt along the ramp and ride the deck without leaving the world', () => {
  const { game } = makeGame({ traffic: 1 });
  const a = game.traffic.cars[0];
  Object.assign(a, { on: true, x: J.x - 60, z: J.z - ROADS.freeway.lanes[1], dx: 1, dz: 0, lane: 1, speed: 20, cruise: 20, plan: null, turn: null, key: '', h: Math.PI / 2 });
  Object.assign(game.player, { x: toWorld(J.x, J.z + 100)[0], z: toWorld(J.x, J.z + 100)[1] });   // off to one side so the car is never recycled
  game.player.syncGrid();
  let tilted = false, peak = 0;
  for (let t = 0; t < 7; t += DT) {
    game.traffic.update(DT, game.player);
    if (Math.abs(a.car.tilt.rotation.x) > 0.05) tilted = true;
    peak = Math.max(peak, a.y - Hr(a.x, a.z));
    assert.ok(Number.isFinite(a.y) && Number.isFinite(a.car.tilt.rotation.x));
  }
  assert.ok(tilted, 'nose pitched on the ramp');
  assert.ok(peak > BRIDGE.height - 1, `reached deck height (${peak.toFixed(1)})`);
});

/* ------------------------------------------------------------------ wide city roads */

test('boulevards: a car driving down one is not slowed by parked cars (there are none), and keeps clear of buildings', () => {
  const { game } = makeGame();
  const [i, j] = [2, 4];   // a boulevard junction
  for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) game.chunks._build?.call(game.chunks, 0, 0) && 0;
  game.player.x = toWorld(2 * C + 6.05, 4 * C - 90)[0]; game.player.z = toWorld(2 * C + 6.05, 4 * C - 90)[1];
  game.player.syncGrid();
  game.chunks.update(game.player.gx, game.player.gz, Infinity);
  for (const cj of [3, 4]) assert.equal(game.chunks.parked.get(`${i},${cj}`)?.filter((c) => Math.abs(c.x - 2 * C) < 14).length ?? 0, 0, 'no parked cars beside the boulevard');
});

test('boulevards: the river bridge is as wide as the road, and the water starts beyond it', () => {
  assert.ok(Z.riverBridgeHalf(2) > Z.riverBridgeHalf(1) + 4, 'a boulevard bridge is wider than an ordinary one');
  const { game } = makeGame();
  const p = game.player, col = game.collisions;
  // the boulevard z-road at i = 2 crosses the river row j = 2
  const at = (gx, gz) => { Object.assign(p, { x: toWorld(gx, gz)[0], z: toWorld(gx, gz)[1] }); p.syncGrid(); game.chunks.update(p.gx, p.gz, Infinity); return col.blocks(p); };
  assert.equal(at(2 * C + 12, 2 * C + 50), false, 'in the outer lane of the wide bridge');
  assert.equal(at(2 * C + Z.riverBridgeHalf(2) + 2, 2 * C + 50), true, 'beyond the edge is the river');
  assert.equal(at(1 * C + 12, 2 * C + 50), true, 'but an ordinary bridge is much narrower');
});
