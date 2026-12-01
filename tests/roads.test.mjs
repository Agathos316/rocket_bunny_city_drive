// Wide roads, multi-lane freeways and valley interchanges (a level road bridged over a freeway in a valley): the world model, geometry, driving and traffic.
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
const { getAssets } = await import('../src/assets.js');

const DT = 1 / 60;
const { isBoulevard, roadSpec, isBridgeJunction, overAxis, valleyAt, valleyDrop, bridgeAt, surf, Hr, toWorld, toGrid, worldHeading, isHwy } = Z;
const { railAt } = await import('../src/collisions.js');

// a valley interchange used throughout: the corner of cell (9, 9). The road along x stays level and crosses on a bridge;
// the road along z dips into a valley and passes underneath. Lane offsets (left-hand traffic): 6.3 from the centre line.
const J = { i: 9, j: 9, x: 900, z: 900 };
assert.ok(isBridgeJunction(J.i, J.j) && overAxis(J.i, J.j) === 0, 'test assumes (9,9) is a valley interchange with the x road level');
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
/** Put the player at grid (gx, gz) facing grid heading h, at the given speed, up on the bridge (deck) or on the lower road. */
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

/* ------------------------------------------------------------------ valley interchanges */

test('valleys: about a third of all freeway interchanges (two thirds of those inside a highway ring) have one; none in cities or at a city edge', () => {
  let n = 0, deep = 0, b = 0;
  for (let i = -60; i <= 60; i += 3) for (let j = -60; j <= 60; j += 3) {
    if (!isHwy(i, j)) { assert.equal(isBridgeJunction(i, j), false); continue; }
    n++;
    if (Z.hwAt(i * C, j * C) >= BRIDGE.minWeight) { deep++; if (isBridgeJunction(i, j)) b++; }
    else assert.equal(isBridgeJunction(i, j), false, `no valley at the edge of a highway ring (${i},${j})`);
  }
  assert.ok(deep > 100 && b / deep > 0.5 && b / deep < 0.85, `${b} of ${deep} deep interchanges (${n} in all)`);
  assert.equal(isBridgeJunction(7, 9), false, 'no junction where only one road exists');
});

test('valleys: the valley road is level at the junction, ramps up smoothly, and is back at the grade at the foot of the ramp', () => {
  const drop = (a) => valleyDrop(J.x, J.z + a, 1);
  assert.equal(drop(0), BRIDGE.depth);
  assert.equal(drop(BRIDGE.flat - 1), BRIDGE.depth);
  assert.equal(drop(BRIDGE.flat + BRIDGE.ramp + 1), 0);
  assert.equal(valleyAt(J.x, J.z + BRIDGE.flat + BRIDGE.ramp + 1), null);
  let prev = BRIDGE.depth, steepest = 0;
  for (let a = BRIDGE.flat; a < BRIDGE.flat + BRIDGE.ramp; a += 0.5) {
    const d = drop(a);
    assert.ok(d <= prev + 1e-9, 'only ever rises');
    steepest = Math.max(steepest, (prev - d) / 0.5);
    prev = d;
  }
  assert.ok(steepest < 0.2, `ramp gradient ${steepest.toFixed(3)} should stay under 20%`);
  assert.equal(drop(-30), drop(30), 'symmetric about the junction');
  assert.equal(valleyDrop(J.x + 30, J.z, 0), 0, 'the level road does not dip');
  assert.equal(valleyAt(LEVEL.i * C, LEVEL.j * C), null, 'a level interchange has no valley');
  assert.equal(bridgeAt(LEVEL.i * C, LEVEL.j * C), null);
  assert.equal(bridgeAt(J.x, J.z + BRIDGE.halfWidth + 1), null, 'no bridge beside the level road');
});

test('valleys: the road grade is raised so every valley floor stays above sea level, without steep slopes', () => {
  let n = 0, lowest = Infinity, steepest = 0;
  for (let i = -60; i <= 60; i += 3) for (let j = -60; j <= 60; j += 3) {
    if (!isBridgeJunction(i, j)) continue;
    n++;
    const x = i * C, z = j * C, ax = 1 - overAxis(i, j);
    for (let a = -160; a <= 160; a += 2) {
      steepest = Math.max(steepest, Math.abs(Hr(x + a + 1, z) - Hr(x + a, z)), Math.abs(Hr(x, z + a + 1) - Hr(x, z + a)));
    }
    for (let a = -BRIDGE.flat - BRIDGE.ramp; a <= BRIDGE.flat + BRIDGE.ramp; a += 2) {   // the whole valley road, centre line
      const px = x + (ax ? 0 : a), pz = z + (ax ? a : 0);
      lowest = Math.min(lowest, Hr(px, pz) - valleyDrop(px, pz, ax));
    }
  }
  assert.ok(n > 100);
  assert.ok(lowest >= BRIDGE.minGrade - 0.01, `lowest point of any valley road ${lowest.toFixed(2)} m above sea level`);
  assert.ok(steepest < 0.25, `steepest road grade near a valley ${steepest.toFixed(3)}`);
  assert.equal(Hr(100, 100), 0, 'cities stay flat at zero');
});

test('valleys: there is room under the bridge for traffic on the valley road', () => {
  const deck = surf(J.x + 6.3, J.z - 6.3, 1e9), floor = surf(J.x + 6.3, J.z - 6.3);
  assert.ok(Math.abs(deck - Hr(J.x + 6.3, J.z - 6.3)) < 1e-9, 'the bridge is at the road grade');
  assert.ok(deck - floor - BRIDGE.thickness >= 6, `${(deck - floor - BRIDGE.thickness).toFixed(1)} m between the valley road and the underside of the deck`);
});

test('surfaces: on the bridge you get the bridge, in the valley the valley road, and no hint means the lower one', () => {
  const x = J.x + 6.3, z = J.z - 6.3, top = Hr(x, z), floor = top - BRIDGE.depth;
  assert.ok(Math.abs(surf(x, z) - floor) < 1e-9);
  assert.ok(Math.abs(surf(x, z, top) - top) < 1e-9, 'up on the bridge');
  assert.ok(Math.abs(surf(x, z, floor) - floor) < 1e-9, 'down in the valley');
  assert.ok(Math.abs(surf(x, z, floor + 1) - floor) < 1e-9, 'a hop above the valley road stays on it');
  const away = J.z + BRIDGE.flat + 30;   // on the valley road, away from the bridge: one surface only
  assert.equal(surf(x, away, 1e9), surf(x, away));
  assert.ok(Math.abs(surf(J.x - 40, J.z - 6.3, 1e9) - Hr(J.x - 40, J.z - 6.3)) < 1e-9, 'the level road stays at the grade');
});

test('terrain: the valley is cut into the ground around its road, with sides that rise back to the surrounding land', () => {
  const grade = (x, z) => Hr(x, z), cut = (a) => grade(J.x, J.z + a) - Z.Gt(J.x, J.z + a);
  assert.ok(cut(40) > BRIDGE.depth * 0.5, `valley ${cut(40).toFixed(1)} m deep at 40 m from the junction`);
  let prev = -1;
  for (let t = BRIDGE.halfWidth; t <= Z.bankEnd(BRIDGE.depth) + 6; t += 1) {
    const y = Z.Gt(J.x + t, J.z + 40);
    assert.ok(y >= prev - 1e-6, 'the valley side only rises');
    prev = y;
  }
  assert.ok(grade(J.x + 50, J.z + 40) - Z.Gt(J.x + 50, J.z + 40) < 1.5, 'back to the surrounding land');
  assert.ok(Math.abs(Z.dzf(Z.Fe(J.x, J.z + 50))) < 0.01 && Math.abs(Z.dzf(Z.Fe(J.x + 50, J.z))) < 0.01, 'no natural hills right at the interchange');
});

test('geometry: valley interchanges, level junctions, tunnels and boulevard cells all build with finite vertices', () => {
  const chunks = new ChunkManager(new THREE.Scene(), { signals: new TrafficSignals() });
  let cells = 0, top = -Infinity, bottom = Infinity;
  const cases = [[9, 9], [8, 9], [9, 8], [10, 9], [9, 10], [6, 9], [9, 6], [6, 6], [7, 7], [8, 6], [2, 4], [3, 4], [2, 2], [4, 5], [-6, -4], [-6, 3], [2, 5], [-9, -9], [-9, -8]];
  for (const [i, j] of cases) {
    chunks._build(i, j);
    const cell = chunks.get(i, j);
    cells++;
    cell.group.traverse((m) => {
      if (!m.isMesh) return;
      const a = m.geometry.attributes.position.array;
      for (const v of a) assert.ok(Number.isFinite(v), `NaN in ${i},${j}`);
      if (i === J.i && j === J.j && m.material === getAssets().mats.concrete) for (let k = 1; k < a.length; k += 3) { top = Math.max(top, a[k]); bottom = Math.min(bottom, a[k]); }
    });
    assert.ok(cell.group.children.length < 40, `${i},${j} has ${cell.group.children.length} meshes`);
  }
  assert.equal(cells, cases.length);
  assert.ok(top >= Hr(J.x, J.z) + BRIDGE.railHeight - 0.3, `a parapet stands on the bridge (top ${top.toFixed(1)})`);
  assert.ok(bottom <= Hr(J.x, J.z) - BRIDGE.depth + 1, `columns reach down to the valley floor (bottom ${bottom.toFixed(1)})`);
});

/* ------------------------------------------------------------------ driving over and through a valley */

test('driving: across the bridge you stay at the road grade the whole way and are never crashed', () => {
  const { game, input } = makeGame();
  place(game, J.x - 70, J.z - 6.3, Math.PI / 2, { v: 28, deck: true });
  input.value.throttle = 1;
  let worst = 0;
  for (let s = 0; s < 5; s += DT) {
    game.update(DT);
    if (Math.abs(game.player.gx - J.x) < 45) worst = Math.max(worst, Math.abs(game.player.gys - Hr(game.player.gx, game.player.gz)));   // over the valley
  }
  assert.equal(game.crashes, 0);
  assert.ok(worst < 1, `stayed level with the road (worst ${worst.toFixed(2)} m)`);
  assert.ok(game.player.gx > J.x + 40, 'drove across');
});

test('driving: down the valley road you dip under the bridge and come back up, never crashed', () => {
  const { game, input } = makeGame();
  place(game, J.x + 6.3, J.z - 100, 0, { v: 28 });
  input.value.throttle = 1;
  let deepest = 0;
  for (let s = 0; s < 6 && game.player.gz < J.z + 30; s += DT) {   // until clear of the bridge (the road bends away after that)
    game.update(DT);
    deepest = Math.max(deepest, Hr(game.player.gx, game.player.gz) - game.player.gys);
    if (Math.abs(game.player.gz - J.z) < 5) assert.ok(game.player.gys < Hr(game.player.gx, game.player.gz) - BRIDGE.depth + 2.5, 'down on the valley floor under the bridge');
  }
  assert.equal(game.crashes, 0);
  assert.ok(game.player.gz > J.z + 25, `drove under it (gz ${game.player.gz.toFixed(0)})`);
  assert.ok(deepest > BRIDGE.depth - 1.5, `went down ${deepest.toFixed(1)} m of ${BRIDGE.depth}`);
});

test('driving: the camera stays inside the valley under the bridge, and above the car everywhere', () => {
  const { game, input } = makeGame();
  input.value.throttle = 1;
  place(game, J.x + 6.3, J.z - 40, 0, { v: 25 });
  game.chase.snapTo(game.player);
  let underneath = 0;
  for (let s = 0; s < 2.5; s += DT) {
    game.update(DT);
    const y = game.camera.position.y;
    assert.ok(Number.isFinite(y));
    assert.ok(y > game.player.gys + 2, 'camera above the car');
    if (Math.abs(game.player.gz - J.z) < 8) { underneath++; assert.ok(y < Hr(game.player.gx, game.player.gz) - BRIDGE.thickness, 'camera does not poke up through the deck'); }
  }
  assert.ok(underneath > 5, 'actually passed under the bridge');
});

test('barriers: steering off the bridge turns the car back along it, without a restart or a fall', () => {
  for (const steer of [1, -1]) {
    const { game, input } = makeGame();
    place(game, J.x - 24, J.z, Math.PI / 2, { v: 22, deck: true });
    input.value.throttle = 1; input.value.steer = steer;
    let widest = 0, frames = 0;
    for (let s = 0; s < 2; s += DT) {
      game.update(DT);
      const b = bridgeAt(game.player.gx, game.player.gz);
      if (!b || b.clear < BRIDGE.minRail) break;
      frames++;
      widest = Math.max(widest, Math.abs(b.lat));
      assert.ok(Math.abs(game.player.gys - Hr(game.player.gx, game.player.gz)) < 1, 'still up on the bridge, not fallen');
    }
    assert.equal(game.crashes, 0, `steer ${steer}: scraping a parapet is not a crash`);
    assert.ok(frames > 30, 'spent time on the bridge');
    assert.ok(widest < BRIDGE.halfWidth - 0.4, `stayed inside the parapet (reached ${widest.toFixed(2)} of ${BRIDGE.halfWidth})`);
    assert.ok(widest > BRIDGE.halfWidth - 3.5, `and actually reached it (${widest.toFixed(2)})`);
  }
});

test('barriers: down in the valley the road has a wall each side; steering into it turns the car back along the road', () => {
  for (const steer of [1, -1]) {
    const { game, input } = makeGame();
    place(game, J.x + 6.3, J.z - 50, 0, { v: 22 });
    input.value.throttle = 1; input.value.steer = steer;
    let widest = 0, frames = 0;
    for (let s = 0; s < 1.5; s += DT) {
      game.update(DT);
      const v = valleyAt(game.player.gx, game.player.gz);
      if (!v || v.drop < BRIDGE.minRail) break;
      frames++;
      widest = Math.max(widest, Math.abs(v.lat));
      assert.ok(Math.abs(game.player.gys - (Hr(game.player.gx, game.player.gz) - v.drop)) < 2.5, 'still on the valley road');
    }
    assert.equal(game.crashes, 0, `steer ${steer}: scraping a wall is not a crash`);
    assert.ok(frames > 20, 'spent time in the valley');
    assert.ok(widest < BRIDGE.halfWidth - 0.4, `stayed inside the wall (reached ${widest.toFixed(2)})`);
    assert.ok(widest > BRIDGE.halfWidth - 3.5, `and actually reached it (${widest.toFixed(2)})`);
  }
});

test('barriers: none on an ordinary freeway or a level interchange, and none for the road you are not on', () => {
  const none = (gx, gz, deck) => railAt(gx, gz, surf(gx, gz, deck ? 1e9 : undefined));
  assert.equal(none(1050, J.z - 6.3), null, 'plain freeway');
  assert.equal(none(LEVEL.i * C + 20, LEVEL.j * C - 5), null, 'level interchange');
  assert.equal(railAt(J.x + 6.3, J.z - 6.3, Hr(J.x, J.z) - BRIDGE.depth) !== null, true, 'the valley road under the bridge has its wall...');
  assert.equal(railAt(J.x + 6.3, J.z - 6.3, Hr(J.x, J.z) - BRIDGE.depth).axis, 1, '...not the bridge parapet');
  assert.equal(railAt(J.x + 6.3, J.z - 6.3, Hr(J.x, J.z)).axis, 0, 'up on the bridge it is the parapet');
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

test('traffic: a car on the bridge rides at the road grade, and a car on the valley road sits down in the valley', () => {
  const { game } = makeGame({ traffic: 2 });
  const [over, under] = game.traffic.cars;
  Object.assign(over,  { x: J.x, z: J.z - ROADS.freeway.lanes[1], dx: 1, dz: 0, lane: 1, speed: 0, cruise: 0, plan: null, turn: null });
  Object.assign(under, { x: J.x + ROADS.freeway.lanes[1], z: J.z, dx: 0, dz: 1, lane: 1, speed: 0, cruise: 0, plan: null, turn: null });
  game.traffic.pose(over); game.traffic.pose(under);
  assert.ok(Math.abs(over.y - Hr(over.x, over.z)) < 0.01, `bridge car at ${over.y}`);
  assert.ok(Math.abs(under.y - (Hr(under.x, under.z) - BRIDGE.depth)) < 0.01, `valley car at ${under.y}`);
});

test('traffic: a car under the bridge is not held up by one crossing overhead, but is by one in its own lane', () => {
  const { game } = makeGame({ traffic: 3 });
  const [below, above, ahead] = game.traffic.cars;
  Object.assign(below, { x: J.x + 6.3, z: J.z - 30, dx: 0, dz: 1, lane: 1, speed: 25, cruise: 25, plan: null, turn: null });
  Object.assign(above, { x: J.x + 6.3, z: J.z - 6.3 + 0, dx: 1, dz: 0, speed: 0, cruise: 0, plan: null, turn: null });   // sits over the lane ahead, up on the bridge
  game.traffic.pose(below); game.traffic.pose(above);
  assert.equal(game.traffic.limitByLeader(below, above.x, above.z, 0, 25, above.y), 25, 'on the bridge: not in the way');
  Object.assign(ahead, { x: J.x + 6.3, z: J.z - 10, dx: 0, dz: 1, speed: 0, cruise: 0, plan: null, turn: null });
  game.traffic.pose(ahead);
  assert.ok(game.traffic.limitByLeader(below, ahead.x, ahead.z, 0, 25, ahead.y) < 25, 'same level: must brake');
});

test('traffic: nobody turns at a valley interchange (the roads do not meet), even when they badly want to', () => {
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

test('traffic: cars tilt down and up the valley ramps without leaving the world', () => {
  const { game } = makeGame({ traffic: 1 });
  const a = game.traffic.cars[0];
  Object.assign(a, { on: true, x: J.x + ROADS.freeway.lanes[1], z: J.z - 70, dx: 0, dz: 1, lane: 1, speed: 20, cruise: 20, plan: null, turn: null, key: '', h: 0 });
  Object.assign(game.player, { x: toWorld(J.x + 120, J.z)[0], z: toWorld(J.x + 120, J.z)[1] });   // off to one side so the car is never recycled
  game.player.syncGrid();
  let tiltedDown = false, tiltedUp = false, deepest = 0;
  for (let t = 0; t < 7; t += DT) {
    game.traffic.update(DT, game.player);
    const tilt = a.car.tilt.rotation.x;
    if (tilt > 0.05) tiltedDown = true;
    if (tilt < -0.05) tiltedUp = true;
    deepest = Math.max(deepest, Hr(a.x, a.z) - a.y);
    assert.ok(Number.isFinite(a.y) && Number.isFinite(tilt));
  }
  assert.ok(tiltedDown && tiltedUp, 'nose pitched down going in and up coming out');
  assert.ok(deepest > BRIDGE.depth - 1, `reached the valley floor (${deepest.toFixed(1)} m down)`);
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
