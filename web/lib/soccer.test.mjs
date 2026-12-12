import { test } from "node:test";
import assert from "node:assert/strict";
import { createMatch, stepMatch, idleControls, footPosition, kickAngle, FLOOR, GOAL_LINE, GOAL_TOP, GOAL_BACK, GOAL_FRAME_RADIUS, BALL_RADIUS, FOOT_RADIUS, PLAYER_SCALE, CEILING_RADIUS, WIDTH } from "./soccer.ts";

const kit = { name: "Local", color: "#a8f26c", accent: "#365c1e", skin: "#e8b083", hair: "#33241d", hairstyle: "quiff" };
const match = () => createMatch(kit, { ...kit, name: "Visitante" }, () => 0.5);
const input = (overrides = {}) => ({ ...idleControls(), ...overrides });
const advance = (game, duration, controls = [input(), input()], mode = "local") => {
  for (let i = 0; i < Math.ceil(duration * 120); i++) stepMatch(game, controls, 1 / 120, mode);
};

test("both players move and jump independently", () => {
  const game = match();
  advance(game, 0.2, [input({ right: true, jump: true }), input({ left: true })]);
  assert.ok(game.players[0].x > 300);
  assert.ok(game.players[0].y < FLOOR);
  assert.ok(game.players[1].x < 700);
  assert.equal(game.players[1].y, FLOOR);
});

test("shooting animates the foot even when no ball is nearby", () => {
  const game = match();
  const initial = footPosition(game.players[0]);
  stepMatch(game, [input({ shoot: true }), input()], 1 / 120, "local");
  advance(game, 0.1);
  assert.ok(game.players[0].kickTime > 0);
  assert.ok(kickAngle(game.players[0]) < -0.5);
  assert.ok(footPosition(game.players[0]).y < initial.y - 15);
  advance(game, 0.4);
  assert.equal(game.players[0].kickTime, 0);
});

for (const side of [0, 1]) test(`player ${side + 1} shoots the ball toward the opposing goal`, () => {
  const game = match();
  const direction = side === 0 ? 1 : -1;
  game.ball.x = game.players[side].x + direction * 50;
  game.ball.y = FLOOR - BALL_RADIUS;
  const controls = [input(), input()];
  controls[side].shoot = true;
  stepMatch(game, controls, 1 / 120, "local");
  assert.ok(game.ball.vx * direction > 600);
  assert.ok(game.ball.vy < -250);
  assert.equal(game.players[side].kickHit, true);
});

test("a short shot press keeps animating after release and cannot shoot twice immediately", () => {
  const game = match();
  game.ball.x = game.players[0].x + 50;
  stepMatch(game, [input({ shoot: true }), input()], 1 / 120, "local");
  advance(game, 0.1);
  const remaining = game.players[0].kickTime;
  stepMatch(game, [input({ shoot: true }), input()], 1 / 120, "local");
  assert.ok(game.players[0].kickTime < remaining);
});

for (const side of [0, 1]) test(`player ${side + 1} kicks with an impulse without relocating the ball`, () => {
  const game = match();
  const direction = side === 0 ? 1 : -1;
  game.ball.x = game.players[side].x + direction * 53;
  const before = { ...game.ball };
  const controls = [input(), input()];
  controls[side].shoot = true;
  stepMatch(game, controls, 1 / 240, "local");
  assert.ok(game.ball.vx * direction >= 700);
  assert.ok(Math.hypot(game.ball.x - before.x, game.ball.y - before.y) < 1);
});

test("simultaneous opposing kicks have equal influence", () => {
  const game = match();
  game.players[0].x = 446;
  game.players[1].x = 554;
  stepMatch(game, [input({ shoot: true }), input({ shoot: true })], 1 / 240, "local");
  assert.ok(game.players.every((player) => player.kickHit));
  assert.ok(Math.abs(game.ball.vx) < 0.001);
  assert.equal(game.ball.x, WIDTH / 2);
});

test("a sustained tackle keeps the ball outside both bodies without position jumps", () => {
  const game = match();
  game.players[0].x = 446;
  game.players[1].x = 554;
  for (let i = 0; i < 720; i++) {
    const before = { ...game.ball };
    stepMatch(game, [input({ right: true, shoot: true }), input({ left: true, shoot: true })], 1 / 120, "local");
    assert.equal(game.phase, "playing");
    assert.ok(Math.hypot(game.ball.x - before.x, game.ball.y - before.y) < 12);
    for (const player of game.players) {
      const foot = footPosition(player);
      for (const [x, y, radius] of [[player.x, player.y - 78 * PLAYER_SCALE, 35 * PLAYER_SCALE], [player.x, player.y - 33 * PLAYER_SCALE, 21 * PLAYER_SCALE], [foot.x, foot.y, FOOT_RADIUS]]) {
        assert.ok(Math.hypot(game.ball.x - x, game.ball.y - y) >= radius + BALL_RADIUS - 2);
      }
    }
  }
});

for (const side of [0, 1]) test(`a fast shot rebounds off player ${side + 1} and pushes them back`, () => {
  const game = match();
  const direction = side === 0 ? -1 : 1;
  const player = game.players[side];
  player.x = WIDTH / 2;
  game.players[1 - side].x = side === 0 ? 740 : 260;
  game.ball.x = player.x - direction * 90;
  game.ball.y = player.y - 78 * PLAYER_SCALE;
  game.ball.vx = direction * 1200;
  stepMatch(game, [input(), input()], 0.05, "local");
  assert.ok((game.ball.x - player.x) * direction < 0);
  assert.ok(game.ball.vx * direction < 0);
  assert.ok((player.x - WIDTH / 2) * direction > 0);
  assert.ok(player.vx * direction > 0);
});

test("players can push an opponent toward goal without walking through them", () => {
  const game = match();
  game.players[0].x = 400;
  game.players[1].x = 470;
  game.ball.x = 200;
  advance(game, 0.8, [input({ right: true }), input()]);
  assert.ok(game.players[1].x > 530);
  assert.ok(game.players[1].x - game.players[0].x >= 70 * PLAYER_SCALE - 0.001);
});

test("each match generates a higher roof profile and retains it after a goal", () => {
  const samples = [0.1, 0.4, 0.8, 0.2, 0.6];
  let index = 0;
  const game = createMatch(kit, kit, () => samples[index++ % samples.length]);
  assert.equal(game.ceiling[0].x, 0);
  assert.equal(game.ceiling.at(-1).x, WIDTH);
  assert.ok(game.ceiling.every((point) => point.y >= 18 && point.y < 70));
  assert.ok(new Set(game.ceiling.map((point) => point.y)).size > 1);
  assert.notDeepEqual(game.ceiling, createMatch(kit, kit, () => 0.9).ceiling);
  const ceiling = structuredClone(game.ceiling);
  game.phase = "goal";
  game.goalDelay = 0;
  stepMatch(game, [input(), input()], 1 / 120, "local");
  assert.deepEqual(game.ceiling, ceiling);
});

test("the ball can rise above the old invisible limit and rebounds off a sloped roof", () => {
  const game = match();
  game.ceiling = [{ x: 0, y: 20 }, { x: WIDTH, y: 70 }];
  game.ball.x = WIDTH / 2;
  game.ball.y = 125;
  game.ball.vy = -600;
  stepMatch(game, [input(), input()], 0.05, "local");
  assert.ok(game.ball.y < 125);
  assert.ok(game.ball.vy < 0);
  stepMatch(game, [input(), input()], 0.08, "local");
  assert.ok(game.ball.y >= 45 + BALL_RADIUS + CEILING_RADIUS);
  assert.ok(game.ball.vy > 0);
  assert.ok(game.ball.vx < 0, "The slope must change the rebound direction");
});

test("body contact without shooting does not trigger the kick animation", () => {
  const game = match();
  game.ball.x = game.players[0].x + 25;
  stepMatch(game, [input(), input()], 1 / 120, "local");
  assert.equal(game.players[0].kickTime, 0);
  assert.ok(Math.abs(game.ball.vx) < 600);
});

test("a goal counts once, pauses and resets the kickoff", () => {
  const game = match();
  game.ball.x = GOAL_LINE - BALL_RADIUS + 2;
  game.ball.y = FLOOR - BALL_RADIUS;
  game.ball.vx = -500;
  stepMatch(game, [input(), input()], 1 / 120, "local");
  assert.deepEqual(game.score, [0, 1]);
  assert.equal(game.phase, "goal");
  advance(game, 1.12);
  assert.equal(game.phase, "playing");
  assert.deepEqual(game.score, [0, 1]);
  assert.equal(game.ball.x, 500);
});

for (const left of [true, false]) {
  const side = left ? "left" : "right";
  const mirror = (x) => left ? x : WIDTH - x;
  const direction = left ? 1 : -1;
  const roofY = GOAL_TOP - GOAL_FRAME_RADIUS - BALL_RADIUS;

  test(`${side} goal roof returns a falling ball to the field`, () => {
    const game = match();
    game.ball.x = mirror((GOAL_BACK + GOAL_LINE) / 2);
    game.ball.y = roofY - 28;
    game.ball.vy = 180;
    advance(game, 2);
    assert.equal(game.phase, "playing");
    assert.deepEqual(game.score, [0, 0]);
    assert.ok((game.ball.x - mirror(GOAL_LINE)) * direction > BALL_RADIUS);
    assert.ok(game.ball.y > roofY + 10);
  });

  test(`${side} stationary ball on the roof rolls back into play`, () => {
    const game = match();
    const start = mirror((GOAL_BACK + GOAL_LINE) / 2);
    Object.assign(game.ball, { x: start, y: roofY, vx: 0, vy: 0 });
    advance(game, 0.25);
    assert.ok((game.ball.x - start) * direction > 2);
    assert.ok(game.ball.vx * direction > 20);
    advance(game, 1);
    assert.ok((game.ball.x - mirror(GOAL_LINE)) * direction > BALL_RADIUS);
    assert.ok(game.ball.y > roofY + 10);
    assert.deepEqual(game.score, [0, 0]);
  });

  test(`${side} roof supports a rolling ball until it rolls off toward the field`, () => {
    const game = match();
    game.ball.x = mirror((GOAL_BACK + GOAL_LINE) / 2);
    game.ball.y = roofY;
    game.ball.vx = direction * 130;
    advance(game, 0.1);
    assert.ok(game.ball.y <= roofY + 0.001);
    advance(game, 1);
    assert.ok((game.ball.x - mirror(GOAL_LINE)) * direction > BALL_RADIUS);
    assert.ok(game.ball.y > roofY + 10);
    assert.deepEqual(game.score, [0, 0]);
  });

  test(`${side} roof also blocks the ball from below`, () => {
    const game = match();
    game.ball.x = mirror((GOAL_BACK + GOAL_LINE) / 2);
    game.ball.y = GOAL_TOP + GOAL_FRAME_RADIUS + BALL_RADIUS + 4;
    game.ball.vy = -220;
    advance(game, 0.12);
    assert.ok(game.ball.y >= GOAL_TOP + GOAL_FRAME_RADIUS + BALL_RADIUS);
    assert.ok(game.ball.vy > 0);
    assert.deepEqual(game.score, [0, 0]);
  });

  test(`${side} crossbar and rear support bounce the ball`, () => {
    const game = match();
    game.ball.x = mirror(GOAL_LINE + BALL_RADIUS + GOAL_FRAME_RADIUS + 2);
    game.ball.y = GOAL_TOP;
    game.ball.vx = -direction * 180;
    advance(game, 0.08);
    assert.ok(game.ball.vx * direction > 0);
    assert.deepEqual(game.score, [0, 0]);

    game.ball.x = mirror(GOAL_BACK + BALL_RADIUS + GOAL_FRAME_RADIUS + 2);
    game.ball.y = GOAL_TOP + 65;
    game.ball.vx = -direction * 180;
    game.ball.vy = 0;
    advance(game, 0.08);
    assert.ok(game.ball.vx * direction > 0);
    assert.deepEqual(game.score, [0, 0]);
  });

  test(`${side} goal still accepts a shot through the open mouth`, () => {
    const game = match();
    game.ball.x = mirror(GOAL_LINE - BALL_RADIUS + 2);
    game.ball.y = GOAL_TOP + 60;
    game.ball.vx = -direction * 500;
    stepMatch(game, [input(), input()], 1 / 120, "local");
    assert.equal(game.phase, "goal");
    assert.deepEqual(game.score, left ? [0, 1] : [1, 0]);
  });
}

test("CPU pursues the ball without keyboard input", () => {
  const game = match();
  advance(game, 0.5, [input(), input()], "solo");
  assert.ok(game.players[1].x < 650);
});

test("Impossible awards one goal only to the side that puts the ball in the net", () => {
  const game = match();
  const controls = [input(), input()];
  stepMatch(game, controls, 1 / 120, "solo", "impossible");
  assert.deepEqual(game.score, [0, 0]);
  Object.assign(game.ball, { x: WIDTH - GOAL_LINE + BALL_RADIUS - 2, y: GOAL_TOP + 60, vx: 500, vy: 0 });
  stepMatch(game, controls, 1 / 120, "solo", "impossible");
  assert.equal(game.scorer, 0);
  assert.deepEqual(game.score, [1, 0]);
  stepMatch(game, controls, 1.12, "solo", "impossible");
  Object.assign(game.ball, { x: GOAL_LINE - BALL_RADIUS + 2, y: GOAL_TOP + 60, vx: -500, vy: 0 });
  stepMatch(game, controls, 1 / 120, "solo", "impossible");
  assert.equal(game.scorer, 1);
  assert.deepEqual(game.score, [1, 1]);
  stepMatch(game, controls, 1.12, "solo", "impossible");
  game.seconds = .001;
  stepMatch(game, controls, 1 / 120, "solo", "impossible");
  assert.equal(game.phase, "finished");
  assert.deepEqual(game.score, [1, 1]);
  const local = match();
  stepMatch(local, controls, 1 / 120, "local", "impossible");
  assert.deepEqual(local.score, [0, 0]);
});

const rushControls = ({ players: [player], ball }) => {
  const target = ball.x - 34;
  return input({
    left: target < player.x - 7,
    right: target > player.x + 7,
    shoot: ball.x > player.x - 15 && ball.x < player.x + 70 && ball.y > player.y - 80,
  });
};

test("Impossible beats a rushing opponent through actual goals", () => {
  const game = match();
  for (let i = 0; i < 25000 && game.phase !== "finished"; i++) {
    const before = [...game.score];
    stepMatch(game, [rushControls(game), input()], 1 / 120, "solo", "impossible");
    if (game.score[1] !== before[1]) {
      assert.equal(game.score[1], before[1] + 1);
      assert.equal(game.scorer, 1);
      assert.ok(game.ball.x + BALL_RADIUS < GOAL_LINE);
    }
  }
  assert.equal(game.phase, "finished");
  assert.ok(game.score[1] > game.score[0]);
});

test("an attacking player can win on Hard and the CPU beats an idle player", () => {
  for (const [controls, winner] of [[rushControls, 0], [idleControls, 1]]) {
    const game = match();
    for (let i = 0; i < 25000 && game.phase !== "finished"; i++) {
      stepMatch(game, [controls(game), input()], 1 / 120, "solo", "hard");
    }
    assert.equal(game.phase, "finished");
    assert.ok(game.score[winner] > game.score[1 - winner], `Expected side ${winner} to win ${game.score.join("–")}`);
  }
});

test("the solo CPU anticipates a moving pass while a local player stays under manual control", () => {
  const controls = [input(), input()];
  const hard = match();
  Object.assign(hard.ball, { x: 700, y: 290, vx: 400 });
  const local = structuredClone(hard);
  stepMatch(hard, controls, 1 / 120, "solo");
  stepMatch(local, controls, 1 / 120, "local");
  assert.ok(hard.players[1].vx > 0);
  assert.equal(local.players[1].vx, 0);
});

test("the final whistle freezes the match", () => {
  const game = match();
  game.seconds = 0.001;
  stepMatch(game, [input(), input()], 1 / 120, "local");
  assert.equal(game.phase, "finished");
  const snapshot = JSON.stringify(game);
  advance(game, 1, [input({ right: true, shoot: true }), input({ jump: true })]);
  assert.equal(JSON.stringify(game), snapshot);
});

test("a full simulated match remains finite and produces goals", () => {
  const game = match();
  let steps = 0;
  while (game.phase !== "finished" && steps++ < 25000) {
    const player = game.players[0];
    stepMatch(game, [input({ left: game.ball.x < player.x - 45, right: game.ball.x > player.x + 45, shoot: true }), input()], 1 / 120, "solo");
    assert.ok(Number.isFinite(game.ball.x) && Number.isFinite(game.ball.y));
    assert.ok(game.players.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  }
  assert.equal(game.phase, "finished");
  assert.ok(game.score[0] + game.score[1] > 0);
});
