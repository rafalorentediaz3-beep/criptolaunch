import { FLOOR, GOAL_BACK, GOAL_FRAME_RADIUS, GOAL_LINE, GOAL_TOP, HEIGHT, WIDTH } from "@/lib/soccer";

let backdrop: HTMLCanvasElement | undefined;
const touchline = 204;

export function getArcadeStadium(width: number, height: number) {
  if (backdrop?.width === width && backdrop.height === height) return backdrop;

  backdrop = document.createElement("canvas");
  backdrop.width = width;
  backdrop.height = height;
  const ctx = backdrop.getContext("2d");
  if (ctx) {
    ctx.scale(width / WIDTH, height / HEIGHT);
    drawStands(ctx);
    drawPitch(ctx);
  }
  return backdrop;
}

function drawStands(ctx: CanvasRenderingContext2D) {
  const sky = ctx.createLinearGradient(0, 0, 0, 110);
  sky.addColorStop(0, "#8bcfff");
  sky.addColorStop(1, "#d7f2ff");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, WIDTH, 105);

  ctx.fillStyle = "#2b5269";
  ctx.fillRect(0, 89, WIDTH, touchline - 89);
  ctx.fillStyle = "#5f8998";
  ctx.fillRect(0, 89, WIDTH, 5);

  const crowd = ["#80adc0", "#618ea4", "#94bac5", "#dbbb81", "#b5c7a4", "#6687a5", "#c29791"];
  for (let row = 0; row < 5; row++) {
    const y = 102 + row * 17;
    ctx.fillStyle = row % 2 === 0 ? "#365e74" : "#2e566d";
    ctx.fillRect(0, y + 10, WIDTH, 5);
    for (let group = 0; group < 8; group++) {
      for (let seat = 0; seat < 8; seat++) {
        const x = group * 125 + 16 + seat * 13 + (row % 2) * 3;
        const offset = (group * 7 + seat * 5 + row * 3) % 4;
        ctx.fillStyle = crowd[(group * 3 + seat * 5 + row * 2 + Math.floor(seat / 2)) % crowd.length];
        ctx.beginPath();
        ctx.arc(x, y + offset, 2.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(x, y + 6 + offset, 4.2, 3.4, 0, Math.PI, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  for (let x = 0; x < WIDTH; x += 125) {
    ctx.fillStyle = "#456e80";
    ctx.fillRect(x, 94, 7, 90);
    ctx.fillStyle = "#7296a1";
    ctx.fillRect(x + 7, 94, 1.5, 90);
    ctx.fillStyle = "#234a55";
    ctx.fillRect(x + 2, 187, 121, 13);
    ctx.fillStyle = "#34636b";
    ctx.fillRect(x + 6, 189, 113, 8);
  }
  ctx.fillStyle = "#90b9b4";
  ctx.fillRect(0, 184, WIDTH, 3);
  ctx.fillStyle = "#234a55";
  ctx.fillRect(0, 200, WIDTH, 4);

  for (const x of [96, 904]) {
    ctx.save();
    ctx.translate(x, 78);
    ctx.rotate(x < WIDTH / 2 ? 0.14 : -0.14);
    const beam = ctx.createLinearGradient(0, 6, 0, 173);
    beam.addColorStop(0, "rgba(255,253,218,.24)");
    beam.addColorStop(1, "rgba(255,253,218,0)");
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(-34, 6); ctx.lineTo(34, 6); ctx.lineTo(118, 173); ctx.lineTo(-118, 173);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "#496c83";
    ctx.lineWidth = 16;
    ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(-39, 0); ctx.lineTo(39, 0); ctx.stroke();
    ctx.fillStyle = "#f6fff3";
    for (let lamp = -35; lamp < 36; lamp += 14) ctx.fillRect(lamp, -4, 9, 8);
    ctx.restore();
  }
}

function drawPitch(ctx: CanvasRenderingContext2D) {
  const turf = ctx.createLinearGradient(0, touchline, 0, HEIGHT);
  turf.addColorStop(0, "#86bd68");
  turf.addColorStop(0.73, "#559e59");
  turf.addColorStop(1, "#2f7650");
  ctx.fillStyle = turf;
  ctx.fillRect(0, touchline, WIDTH, HEIGHT - touchline);
  ctx.fillStyle = "rgba(26,99,64,.16)";
  for (let x = 0; x < WIDTH; x += 200) ctx.fillRect(x, touchline, 100, FLOOR - touchline);
  ctx.fillStyle = "rgba(34,94,65,.19)";
  ctx.fillRect(0, FLOOR, WIDTH, HEIGHT - FLOOR);
  ctx.fillStyle = "rgba(233,250,185,.21)";
  ctx.fillRect(0, touchline, WIDTH, 3);

  ctx.strokeStyle = "#ebf7da";
  ctx.lineWidth = 3.5;
  ctx.beginPath(); ctx.moveTo(0, FLOOR); ctx.lineTo(WIDTH, FLOOR); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(WIDTH / 2, touchline); ctx.lineTo(WIDTH / 2, FLOOR); ctx.stroke();
  ctx.beginPath(); ctx.arc(WIDTH / 2, 330, 55, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeRect(0, 267, 118, FLOOR - 267);
  ctx.strokeRect(WIDTH - 118, 267, 118, FLOOR - 267);

  drawGoal(ctx, GOAL_BACK, GOAL_LINE);
  drawGoal(ctx, WIDTH - GOAL_BACK, WIDTH - GOAL_LINE);
}

function drawGoal(ctx: CanvasRenderingContext2D, back: number, front: number) {
  const left = Math.min(back, front);
  const width = Math.abs(front - back);
  ctx.save();
  ctx.fillStyle = "rgba(20,73,57,.23)";
  ctx.beginPath();
  ctx.ellipse(left + width / 2, FLOOR + 4, width / 2 + 8, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(25,81,70,.19)";
  ctx.fillRect(left, GOAL_TOP, width, FLOOR - GOAL_TOP);

  ctx.strokeStyle = "rgba(232,251,232,.57)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let x = left + 8; x < left + width; x += 10) {
    ctx.moveTo(x, GOAL_TOP); ctx.lineTo(x, FLOOR);
  }
  for (let y = GOAL_TOP + 10; y < FLOOR; y += 12) {
    ctx.moveTo(back, y + 3); ctx.quadraticCurveTo((back + front) / 2, y + 6, front, y);
  }
  ctx.stroke();

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(back, FLOOR); ctx.lineTo(back, GOAL_TOP); ctx.lineTo(front, GOAL_TOP); ctx.lineTo(front, FLOOR);
  ctx.strokeStyle = "#345f65";
  ctx.lineWidth = GOAL_FRAME_RADIUS * 2 + 3;
  ctx.stroke();
  ctx.strokeStyle = "#e4f4eb";
  ctx.lineWidth = GOAL_FRAME_RADIUS * 2;
  ctx.stroke();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(back, GOAL_TOP - 2); ctx.lineTo(front, GOAL_TOP - 2); ctx.stroke();
  ctx.restore();
}
