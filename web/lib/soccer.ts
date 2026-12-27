import type { CustomDesign } from "./custom-team";

export type GameMode = "solo" | "local";
export const REGULATION_SECONDS = 90;
export type CpuDifficulty = "hard" | "impossible";
export type Team = {
  mascot?: "shiba" | "pink-hat" | "penguin" | "popcat" | "triple-t" | "trump";
  name: string;
  color: string;
  accent: string;
  skin: string;
  hair: string;
  hairstyle: "crop" | "quiff" | "curly" | "swept" | "tied";
  playerName?: string;
  jerseyNumber?: number;
  kit?: "plain" | "striped" | "center";
  kitColor?: string;
  sleeveColor?: string;
  trim?: string;
  numberColor?: string;
  beard?: boolean;
  custom?: CustomDesign;
};
export type Controls = { left: boolean; right: boolean; jump: boolean; shoot: boolean };
export type BallSound = "bounce" | "hit";
export const displayedTeamName = (team: Team) => team.custom?.name || team.name;
export type Player = Team & {
  x: number; y: number; vx: number; vy: number; side: 0 | 1;
  jumpHeld: boolean; kickTime: number; kickCooldown: number; kickHit: boolean;
};
export type Match = {
  players: [Player, Player];
  ball: { x: number; y: number; vx: number; vy: number; spin: number };
  ceiling: { x: number; y: number }[];
  score: [number, number]; seconds: number;
  phase: "playing" | "goal" | "finished"; goalDelay: number; scorer: 0 | 1 | null;
  ballSounds?: Partial<Record<BallSound, { count: number; speed: number }>>;
};

export const WIDTH = 1000;
export const HEIGHT = 480;
export const FLOOR = 420;
export const GOAL_LINE = 86;
export const GOAL_TOP = 260;
export const GOAL_BACK = 10;
export const GOAL_FRAME_RADIUS = 5;
export const BALL_RADIUS = 15;
export const CEILING_RADIUS = 5;
export const PLAYER_SCALE = 0.82;
export const FOOT_RADIUS = 9 * PLAYER_SCALE;
export const KICK_DURATION = 0.3;
export const idleControls = (): Controls => ({ left: false, right: false, jump: false, shoot: false });
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function createMatch(home: Team, away: Team, random = Math.random): Match {
  const player = (team: Team, x: number, side: 0 | 1): Player => ({
    ...team, x, y: FLOOR, vx: 0, vy: 0, side,
    jumpHeld: false, kickTime: 0, kickCooldown: 0, kickHit: false,
  });
  const roofSegments = 6 + Math.floor(random() * 4);
  const roofHeight = 18 + random() * 16;
  return {
    players: [player(home, 260, 0), player(away, 740, 1)],
    ball: { x: WIDTH / 2, y: FLOOR - BALL_RADIUS, vx: 0, vy: 0, spin: 0 },
    // Generate the roof once per match; goals keep the same stadium.
    ceiling: Array.from({ length: roofSegments + 1 }, (_, i) => ({
      x: WIDTH * i / roofSegments, y: roofHeight + random() * 36,
    })),
    score: [0, 0], seconds: REGULATION_SECONDS, phase: "playing", goalDelay: 0, scorer: null,
  };
}

export function kickAngle(player: Player): number {
  return player.kickTime > 0 ? -Math.sin((1 - player.kickTime / KICK_DURATION) * Math.PI) * 0.95 : 0;
}

export function footPosition(player: Player) {
  const angle = kickAngle(player);
  const facing = player.side === 0 ? 1 : -1;
  return {
    x: player.x + facing * (Math.cos(angle) * 28 - Math.sin(angle) * 9) * PLAYER_SCALE,
    y: player.y + (-18 + Math.sin(angle) * 28 + Math.cos(angle) * 9) * PLAYER_SCALE,
  };
}

const hardTactics = [
  { approach: 38, speed: 387 },
  { approach: 33, speed: 410 },
  { approach: 46, speed: 337 },
  { approach: 42, speed: 368 },
];

export function cpuControls(game: Match): Controls & { speed: number } {
  const player = game.players[1];
  const ball = game.ball;
  // Aim ahead of the moving ball and approach it from behind.
  const defending = ball.x > WIDTH * 0.5 && ball.vx > 175;
  const lead = clamp(ball.vx * (defending ? 0.22 : 0.18), -72, 90);
  const spell = Math.floor(game.seconds / 8) + game.score[0] + 2 * game.score[1] + game.ceiling.length;
  const { approach, speed } = hardTactics[spell % hardTactics.length];
  const target = clamp(ball.x + lead + approach, 135, WIDTH - 100);
  const distance = Math.abs(ball.x - player.x);
  const recovering = ball.x > player.x + 14 && distance < 95;
  const opponent = game.players[0];
  const contested = Math.abs(opponent.x - player.x) < 140
    && (ball.x - opponent.x) * (ball.x - player.x) < 0;
  return {
    speed: defending ? 475 : speed,
    left: target < player.x - 10,
    right: target > player.x + 10,
    jump: recovering || (distance < 125 && ((ball.y < player.y - 84 && ball.vy > -160)
      || (contested && ball.y > player.y - 84 && player.kickTime > 0.12))),
    shoot: distance < 72 && ball.y > player.y - 104 && ball.x < player.x + 20,
  };
}

const IMPOSSIBLE_SPEED = 840;
const IMPOSSIBLE_RECOVERY_SPEED = 1380;
const IMPOSSIBLE_SHOT_SPEED = 1580;

function impossibleCpuControls(game: Match): Controls & { jumpSpeed: number } {
  const player = game.players[1];
  const ball = game.ball;
  const attackingGoal = ball.vx > 180 && ball.x > WIDTH * .45;
  const behind = ball.x >= player.x;
  const approach = [35, 29, 42][game.score[0] % 3];
  const advance = clamp(ball.vx * (attackingGoal ? .17 : .095), -105, 165);
  const target = clamp(ball.x + advance + approach, GOAL_LINE + 30, WIDTH - GOAL_LINE - 22);
  const stop = player.x + player.vx * .046;
  const distance = Math.abs(ball.x - player.x);
  const closingSpeed = Math.max(300, IMPOSSIBLE_SPEED + (behind ? -ball.vx : ball.vx));
  const guarding = attackingGoal && target > WIDTH - GOAL_LINE - 62;
  const meetingTime = clamp(guarding ? (target - ball.x) / ball.vx : (distance - 27) / closingSpeed, 0, .23);
  const interceptY = ball.y + ball.vy * meetingTime + 525 * meetingTime ** 2;
  const jumpToBlock = guarding && meetingTime < .16 && interceptY > GOAL_TOP + BALL_RADIUS && interceptY < FLOOR - 103;
  const jumpToChallenge = !guarding && interceptY < FLOOR - 119 && (ball.vy > -420 || ball.x > WIDTH * .63);
  const jumpSpeed = jumpToBlock
    ? clamp((FLOOR - 78 * PLAYER_SCALE - interceptY) / Math.max(.045, meetingTime) + 725 * meetingTime, 260, 900)
    : clamp(400 + (FLOOR - ball.y - 108) * 2.7, 510, 895);
  return {
    left: target < stop - 5,
    right: target > stop + 5,
    jump: player.y >= FLOOR - .1 && !behind && distance < 160 && (jumpToBlock || jumpToChallenge),
    jumpSpeed,
    shoot: !behind && distance < 84 && ball.y > player.y - 64 && ball.y < player.y + 13
      && (ball.x > GOAL_LINE + 110 || ball.y > GOAL_TOP + BALL_RADIUS + 10),
  };
}

const shotSpeeds = [1580, 1200, 920, 740, 590, 490, 420];
const shotHeights = [300, 324, 348, 373, 395];

function impossibleShot(game: Match) {
  const { ball, players: [opponent] } = game;
  const distance = Math.max(20, ball.x - GOAL_LINE + BALL_RADIUS);
  const defenderInPath = opponent.x > GOAL_LINE && opponent.x < ball.x;
  let best = { speed: 590, lift: 250, quality: -Infinity };
  for (const speed of shotSpeeds) {
    const flight = -Math.log1p(-.22 * distance / speed) / .22;
    for (const height of shotHeights) {
      const lift = (height - ball.y) / flight - 525 * flight;
      if (lift < -730 || lift > 660) continue;
      const at = (time: number) => ball.y + lift * time + 525 * time * time;
      const frameTime = -Math.log1p(-.22 * Math.max(0, distance - 38) / speed) / .22;
      if (at(frameTime) < GOAL_TOP + BALL_RADIUS + GOAL_FRAME_RADIUS + 3) continue;
      const meet = clamp((ball.x - opponent.x) / (speed + opponent.vx), 0, flight);
      const opponentY = Math.min(FLOOR, opponent.y + opponent.vy * meet + 725 * meet ** 2);
      const heightAtDefender = at(meet);
      const clearance = defenderInPath ? Math.min(...BODY_CIRCLES.map(body => Math.abs(heightAtDefender - opponentY - body.offset) - body.radius - BALL_RADIUS)) : 70;
      const quality = Math.min(clearance, 50) - 25 * flight + .04 * Math.min(height - 282, 405 - height);
      if (quality > best.quality) best = { speed, lift, quality };
    }
  }
  return best;
}

export function resetKickoff(game: Match) {
  for (const player of game.players) {
    Object.assign(player, {
      x: player.side === 0 ? 260 : 740, y: FLOOR, vx: 0, vy: 0,
      kickTime: 0, kickCooldown: 0, kickHit: false, jumpHeld: false,
    });
  }
  Object.assign(game.ball, { x: WIDTH / 2, y: FLOOR - BALL_RADIUS, vx: 0, vy: 0 });
  game.phase = "playing";
  game.scorer = null;
  game.goalDelay = 0;
}

const PLAYER_INVERSE_MASS = 0.22;
const PLAYER_MIN_X = GOAL_LINE + 25 * PLAYER_SCALE;
const PLAYER_MAX_X = WIDTH - GOAL_LINE - 25 * PLAYER_SCALE;
const BODY_CIRCLES = [{ offset: -78 * PLAYER_SCALE, radius: 35 * PLAYER_SCALE }, { offset: -33 * PLAYER_SCALE, radius: 21 * PLAYER_SCALE }];

function constrainPlayer(player: Player) {
  player.x = clamp(player.x, PLAYER_MIN_X, PLAYER_MAX_X);
  if ((player.x === PLAYER_MIN_X && player.vx < 0) || (player.x === PLAYER_MAX_X && player.vx > 0)) player.vx = 0;
}

function separatePlayers(first: Player, second: Player) {
  for (const a of BODY_CIRCLES) for (const b of BODY_CIRCLES) {
    const dy = (second.y + b.offset) - (first.y + a.offset);
    const radius = a.radius + b.radius;
    if (Math.abs(dy) >= radius) continue;
    const gap = second.x - first.x;
    const direction = gap < 0 ? -1 : 1;
    const overlap = Math.sqrt(radius * radius - dy * dy) - Math.abs(gap);
    if (overlap <= 0) continue;
    // Share the correction, including when one player is against a goal.
    const before = first.x;
    first.x -= direction * overlap / 2;
    constrainPlayer(first);
    second.x += direction * (overlap - Math.abs(first.x - before));
    constrainPlayer(second);
    const remaining = Math.sqrt(radius * radius - dy * dy) - Math.abs(second.x - first.x);
    if (remaining > 0) first.x -= direction * remaining;
    constrainPlayer(first);
    const approach = (second.vx - first.vx) * direction;
    if (approach < 0) {
      first.vx += direction * approach / 2;
      second.vx -= direction * approach / 2;
    }
  }
}

function recordBallSound(game: Match, kind: BallSound, speed: number) {
  // Keep the latest contact of each kind across network snapshots.
  const sounds = game.ballSounds;
  game.ballSounds = { ...sounds, [kind]: { count: (sounds?.[kind]?.count ?? 0) + 1, speed } };
}

function collidePlayerCircle(game: Match, player: Player, x: number, y: number, radius: number) {
  const ball = game.ball;
  const dx = ball.x - x;
  const dy = ball.y - y;
  const distance = Math.hypot(dx, dy);
  const overlap = radius + BALL_RADIUS - distance;
  if (overlap <= 0) return 0;
  const nx = distance > 0.001 ? dx / distance : player.side === 0 ? 1 : -1;
  const ny = distance > 0.001 ? dy / distance : 0;
  const againstWall = (player.x <= PLAYER_MIN_X && nx > 0) || (player.x >= PLAYER_MAX_X && nx < 0);
  const inverseMass = againstWall ? 0 : PLAYER_INVERSE_MASS;
  // Players stay upright, but can be pushed horizontally by a trapped ball.
  const mass = 1 + inverseMass * nx * nx;
  ball.x += nx * overlap / mass;
  ball.y += ny * overlap / mass;
  player.x -= inverseMass * nx * overlap / mass;
  const toward = (ball.vx - player.vx) * nx + (ball.vy - player.vy) * ny;
  if (toward < 0) {
    const impulse = -1.45 * toward / mass;
    ball.vx += impulse * nx;
    ball.vy += impulse * ny;
    player.vx -= inverseMass * impulse * nx;
  }
  constrainPlayer(player);
  return Math.max(0, -toward);
}

function collideSegment(game: Match, x1: number, y1: number, x2: number, y2: number, thickness = GOAL_FRAME_RADIUS) {
  const ball = game.ball;
  const lengthSquared = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  const along = clamp(((ball.x - x1) * (x2 - x1) + (ball.y - y1) * (y2 - y1)) / lengthSquared, 0, 1);
  const dx = ball.x - (x1 + along * (x2 - x1));
  const dy = ball.y - (y1 + along * (y2 - y1));
  const distance = Math.hypot(dx, dy);
  const radius = BALL_RADIUS + thickness;
  if (distance >= radius) return false;
  const nx = distance > 0.001 ? dx / distance : 0;
  const ny = distance > 0.001 ? dy / distance : -1;
  ball.x += nx * (radius - distance);
  ball.y += ny * (radius - distance);
  const approach = ball.vx * nx + ball.vy * ny;
  if (approach < 0) {
    // Small downward impacts settle on the roof instead of bouncing forever.
    const bounce = ny < -0.9 && -approach < 75 ? 0 : 0.7;
    if (-approach >= 90) recordBallSound(game, "bounce", -approach);
    ball.vx -= (1 + bounce) * approach * nx;
    ball.vy -= (1 + bounce) * approach * ny;
  }
  return ny < -0.9;
}

export function stepMatch(game: Match, inputs: [Controls, Controls], dt: number, mode: GameMode, difficulty: CpuDifficulty = "hard") {
  if (dt <= 0) return;
  if (game.phase === "finished") return;
  const impossible = mode === "solo" && difficulty === "impossible";
  game.seconds = Math.max(0, game.seconds - dt);
  if (game.seconds === 0) { game.phase = "finished"; return; }
  if (game.phase === "goal") {
    game.goalDelay -= dt;
    if (game.goalDelay <= 0) resetKickoff(game);
    return;
  }

  // Small steps keep even fast shots from crossing a body or a roof segment.
  const steps = Math.ceil(dt * 240);
  for (let i = 0; i < steps && game.phase === "playing"; i++) stepPhysics(game, inputs, dt / steps, mode, impossible);
}

const humanMotion = { speed: 305, acceleration: 2200, friction: 12, jumpSpeed: 570, kickCooldown: 0.4 };

// Shared by the match simulation and local visual prediction.
export function stepPlayerMotion(player: Player, control: Controls, dt: number, motion = humanMotion, eliteBall?: Match["ball"]) {
  const acceleration = motion.acceleration * dt;
  const target = (Number(control.right) - Number(control.left)) * motion.speed;
  if (target === 0) player.vx *= Math.exp(-motion.friction * dt);
  else player.vx += clamp(target - player.vx, -acceleration, acceleration);
  player.x += player.vx * dt;
  constrainPlayer(player);
  if (control.jump && !player.jumpHeld && player.y >= FLOOR - 0.1) player.vy = -motion.jumpSpeed;
  player.jumpHeld = control.jump;
  const cuttingJump = eliteBall && player.y < FLOOR && !control.jump && eliteBall.y + Math.max(0, eliteBall.vy) * .1 > player.y - 44;
  player.vy += (cuttingJump ? 8600 : 1450) * dt;
  player.y = Math.min(FLOOR, player.y + player.vy * dt);
  if (player.y === FLOOR) player.vy = 0;
  player.kickCooldown = Math.max(0, player.kickCooldown - dt);
  player.kickTime = Math.max(0, player.kickTime - dt);
  if (control.shoot && player.kickCooldown === 0) {
    player.kickTime = KICK_DURATION;
    player.kickCooldown = motion.kickCooldown;
    player.kickHit = false;
  }
}

function stepPhysics(game: Match, inputs: [Controls, Controls], dt: number, mode: GameMode, impossible: boolean) {
  const ball = game.ball;
  const previousBallX = ball.x;
  for (const player of game.players) {
    const isCpu = mode === "solo" && player.side === 1;
    const elite = isCpu && impossible;
    const eliteControl = elite ? impossibleCpuControls(game) : null;
    const hardControl = isCpu && !elite ? cpuControls(game) : null;
    const control = eliteControl ?? hardControl ?? inputs[player.side];
    const recovering = elite && ball.vx > 180 && ball.x > player.x - 100;
    if (isCpu) stepPlayerMotion(player, control, dt, {
      speed: recovering ? IMPOSSIBLE_RECOVERY_SPEED : elite ? IMPOSSIBLE_SPEED : hardControl?.speed ?? 305,
      acceleration: elite ? 26000 : 3200, friction: elite ? 33 : 12,
      jumpSpeed: eliteControl?.jumpSpeed ?? 570, kickCooldown: elite ? 0.3 : 0.37,
    }, elite ? ball : undefined);
    else stepPlayerMotion(player, control, dt);
  }

  ball.vy += 1050 * dt;
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;
  ball.spin += ball.vx * dt / BALL_RADIUS;
  ball.vx *= Math.exp(-0.22 * dt);

  let kickImpulse = 0;
  let kickLift = 0;
  let hitSpeed = 0;
  let aimedLift: number | undefined;
  for (const player of game.players) {
    const facing = player.side === 0 ? 1 : -1;
    const front = (ball.x - player.x) * facing;
    const foot = footPosition(player);
    const inSwing = Math.hypot(ball.x - foot.x, ball.y - foot.y) < BALL_RADIUS + FOOT_RADIUS + 10;
    if (player.kickTime > 0.06 && !player.kickHit && front > -8 && inSwing) {
      if (impossible && player.side === 1) {
        const shot = impossibleShot(game);
        kickImpulse -= shot.speed + ball.vx;
        aimedLift = shot.lift;
      } else {
        kickImpulse += facing * (710 + Math.abs(player.vx) * 0.24);
        kickLift = Math.max(kickLift, player.y < FLOOR - 10 ? 380 : 300);
      }
      player.kickHit = true;
      hitSpeed = Math.max(hitSpeed, 710 + Math.abs(player.vx) * 0.24);
    }
  }
  // Simultaneous opposing kicks cancel horizontally instead of the last one winning.
  ball.vx = clamp(ball.vx + kickImpulse, impossible ? -IMPOSSIBLE_SHOT_SPEED : -1200, 1200);
  if (aimedLift !== undefined) ball.vy = aimedLift;
  if (kickLift > 0) ball.vy = Math.min(ball.vy, -kickLift);

  let onGround = false;
  let onRoof = false;
  // Revisit all contacts: resolving one player must not put the ball inside the other.
  for (let iteration = 0; iteration < 10; iteration++) {
    separatePlayers(game.players[0], game.players[1]);
    for (let i = 0; i < 2; i++) {
      const player = game.players[(iteration + i) % 2];
      for (const body of BODY_CIRCLES) {
        hitSpeed = Math.max(hitSpeed, collidePlayerCircle(game, player, player.x, player.y + body.offset, body.radius));
      }
      const foot = footPosition(player);
      hitSpeed = Math.max(hitSpeed, collidePlayerCircle(game, player, foot.x, foot.y, FOOT_RADIUS));
    }

    // Both goal roofs and rear supports are solid; the goal mouths stay open.
    const onLeftRoof = collideSegment(game, GOAL_BACK, GOAL_TOP, GOAL_LINE, GOAL_TOP);
    const onRightRoof = collideSegment(game, WIDTH - GOAL_LINE, GOAL_TOP, WIDTH - GOAL_BACK, GOAL_TOP);
    onRoof ||= onLeftRoof || onRightRoof;
    collideSegment(game, GOAL_BACK, GOAL_TOP, GOAL_BACK, FLOOR);
    collideSegment(game, WIDTH - GOAL_BACK, GOAL_TOP, WIDTH - GOAL_BACK, FLOOR);
    for (let i = 1; i < game.ceiling.length; i++) {
      const a = game.ceiling[i - 1], b = game.ceiling[i];
      collideSegment(game, a.x, a.y, b.x, b.y, CEILING_RADIUS);
    }
    if (ball.y + BALL_RADIUS > FLOOR) {
      ball.y = FLOOR - BALL_RADIUS;
      // Depenetrating a fresh upward kick must not damp its launch velocity.
      if (ball.vy >= 0) {
        if (ball.vy >= 65) recordBallSound(game, "bounce", ball.vy);
        ball.vy = ball.vy < 65 ? 0 : -ball.vy * 0.69;
        onGround = true;
      }
    }
    if (ball.y < BALL_RADIUS) { ball.y = BALL_RADIUS; ball.vy = Math.abs(ball.vy) * 0.7; }
    if (ball.x < BALL_RADIUS) { ball.x = BALL_RADIUS; ball.vx = Math.abs(ball.vx) * 0.75; }
    if (ball.x > WIDTH - BALL_RADIUS) { ball.x = WIDTH - BALL_RADIUS; ball.vx = -Math.abs(ball.vx) * 0.75; }
  }
  if (hitSpeed >= 180) recordBallSound(game, "hit", hitSpeed);
  if (onGround) ball.vx *= Math.exp(-0.8 * dt);
  if (onRoof) {
    // Keep the ball rolling back into play on either goal roof.
    const direction = ball.x < WIDTH / 2 ? 1 : -1;
    ball.vx = (ball.vx + direction * 180 * dt) * Math.exp(-0.5 * dt);
  }
  const crossedLeft = previousBallX + BALL_RADIUS >= GOAL_LINE && ball.x + BALL_RADIUS < GOAL_LINE;
  const crossedRight = previousBallX - BALL_RADIUS <= WIDTH - GOAL_LINE && ball.x - BALL_RADIUS > WIDTH - GOAL_LINE;
  if (ball.y - BALL_RADIUS > GOAL_TOP + GOAL_FRAME_RADIUS && (crossedLeft || crossedRight)) {
    const scorer = crossedLeft ? 1 : 0;
    game.score[scorer]++;
    game.scorer = scorer;
    game.phase = "goal";
    game.goalDelay = 1.1;
  }
}
