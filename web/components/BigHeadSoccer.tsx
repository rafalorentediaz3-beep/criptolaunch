"use client";

import { useEffect, useRef, useState } from "react";
import { getArcadeStadium } from "./arcadeStadium";
import { BALL_COLORS, DEFAULT_BALL_COLOR } from "@/lib/ball-colors";
import { listenForBallSounds } from "@/lib/ball-audio";
import {
  WIDTH as W, HEIGHT as H, FLOOR, CEILING_RADIUS,
  createMatch, stepMatch, kickAngle, idleControls, PLAYER_SCALE, displayedTeamName,
  type GameMode, type CpuDifficulty, type Team, type Match, type Player, type Controls,
} from "@/lib/soccer";
export type { GameMode, Team } from "@/lib/soccer";

export function drawBall(ctx: CanvasRenderingContext2D, ball: Pick<Match["ball"], "x" | "y" | "spin">, color: string = DEFAULT_BALL_COLOR, shadow = true) {
  const radius = 16;
  if (shadow) {
    ctx.fillStyle = "rgba(10,28,19,.22)";
    ctx.beginPath();
    ctx.ellipse(ball.x, FLOOR - 1, 15, 5, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.save();
  ctx.translate(ball.x, ball.y);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  ctx.save();
  ctx.rotate(ball.spin);
  ctx.fillStyle = BALL_COLORS.find(ball => ball.color === color)?.panels ?? "#182431";
  ctx.strokeStyle = "#859298";
  ctx.lineWidth = 0.7;
  for (let panel = 0; panel < 5; panel++) {
    ctx.save();
    ctx.rotate(panel * Math.PI * 2 / 5);
    ctx.beginPath();
    ctx.moveTo(5, 0);
    ctx.quadraticCurveTo(9, 0, 11, -2);
    ctx.lineTo(14, -7);
    ctx.moveTo(11, -2);
    ctx.lineTo(15, 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(10.5, -2);
    ctx.lineTo(14, -7);
    ctx.lineTo(19, -5);
    ctx.lineTo(19, 1);
    ctx.lineTo(15, 2.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  for (let corner = 0; corner < 5; corner++) {
    const angle = corner * Math.PI * 2 / 5;
    ctx.lineTo(5.5 * Math.cos(angle), 5.5 * Math.sin(angle));
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Keep the daylight fixed while the stitched panels rotate.
  const light = ctx.createRadialGradient(-5, -7, 1, 3, 4, 19);
  light.addColorStop(0, "rgba(255,255,255,.46)");
  light.addColorStop(0.45, "rgba(255,255,255,0)");
  light.addColorStop(1, "rgba(24,41,50,.56)");
  ctx.fillStyle = light;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  ctx.restore();
  ctx.strokeStyle = "#35454b";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, radius + 0.55, 0, Math.PI * 2);
  ctx.stroke();
}

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  ctx.beginPath();
  // quadraticCurveTo also works on browsers without Canvas.roundRect.
  const r = Math.min(radius, width / 2, height / 2);
  ctx.moveTo(x + r, y); ctx.lineTo(x + width - r, y); ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r); ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height); ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}

function drawBoot(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, player: Player) {
  ctx.save();
  const design = player.custom;
  if (design?.shoes === "High tops") {
    ctx.fillStyle = design.shoeColor;
    ctx.strokeStyle = "#213543"; ctx.lineWidth = 1.25;
    rounded(ctx, x + 1, y - 5, width * .55, 9, 2); ctx.fill(); ctx.stroke();
  }
  const leather = ctx.createLinearGradient(x, y, x, y + height);
  leather.addColorStop(0, design?.shoeColor ?? "#fafcfe");
  leather.addColorStop(.63, design?.shoeColor ?? "#b5c5cf");
  leather.addColorStop(1, design?.shoeColor ?? "#58707d");
  ctx.fillStyle = leather;
  ctx.strokeStyle = "#213543";
  ctx.lineWidth = 1.25;
  rounded(ctx, x, y, width, height, design?.shoes === "Trainers" ? 5 : 3);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = design?.shoes === "Trainers" ? "#f8fafc" : player.accent;
  ctx.fillRect(x + 3, y + height - 3, width - 6, design?.shoes === "Trainers" ? 2 : 1.5);
  ctx.strokeStyle = "#f9fcff";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let lace = 0; lace < 3; lace++) {
    ctx.moveTo(x + 8 + lace * 2.5, y + 2.5);
    ctx.lineTo(x + 7 + lace * 2.5, y + 5);
  }
  ctx.stroke();
  ctx.restore();
}

export function drawPlayer(ctx: CanvasRenderingContext2D, player: Player) {
  const direction = player.side === 0 ? 1 : -1;
  ctx.save();
  ctx.translate(player.x, FLOOR + 2);
  ctx.scale(1, 0.22);
  const shadow = ctx.createRadialGradient(0, 0, 2, 0, 0, 37 * PLAYER_SCALE);
  shadow.addColorStop(0, "rgba(4,19,17,.46)");
  shadow.addColorStop(1, "rgba(4,19,17,0)");
  ctx.globalAlpha = Math.max(0.28, 1 - (FLOOR - player.y) / 180);
  ctx.fillStyle = shadow;
  ctx.fillRect(-32, -32, 64, 64);
  ctx.restore();
  ctx.save(); ctx.translate(player.x, player.y); ctx.scale(direction * PLAYER_SCALE, PLAYER_SCALE);
  ctx.strokeStyle = "#26374a"; ctx.lineWidth = 1.7;
  // Supporting leg and boot.
  ctx.fillStyle = player.skin; rounded(ctx, -15, -23, 11, 16, 4); ctx.fill();
  ctx.fillStyle = player.color; rounded(ctx, -15.5, -16, 11.5, 9, 2); ctx.fill();
  ctx.fillStyle = player.trim || "#eef1ec"; ctx.fillRect(-15, -15, 11, 1.4);
  drawBoot(ctx, -19, -9, 22, 10, player);
  // Shade the kit and keep the original shooting pivot and foot size.
  ctx.fillStyle = player.accent; rounded(ctx, -20, -28, 40, 14, 4); ctx.fill();
  ctx.fillStyle = "rgba(13,23,31,.26)";
  ctx.fillRect(-17, -19, 14, 3); ctx.fillRect(3, -19, 14, 3);
  ctx.fillStyle = player.skin;
  rounded(ctx, -26, -43, 9, 19, 4); ctx.fill();
  rounded(ctx, 17, -43, 9, 19, 4); ctx.fill();
  ctx.fillStyle = player.sleeveColor || player.color;
  rounded(ctx, -27, -46, 11, 11, 3); ctx.fill();
  rounded(ctx, 16, -46, 11, 11, 3); ctx.fill();
  ctx.fillStyle = player.trim || "#eef1ec";
  ctx.fillRect(-26, -37, 9, 1.6); ctx.fillRect(17, -37, 9, 1.6);
  ctx.fillStyle = player.color; rounded(ctx, -23, -51, 46, 31, 10); ctx.fill(); ctx.stroke();
  ctx.save(); rounded(ctx, -23, -51, 46, 31, 10); ctx.clip();
  if (player.kit === "striped") {
    ctx.fillStyle = player.kitColor || player.accent;
    for (let x = -19; x < 23; x += 16) ctx.fillRect(x, -51, 8, 31);
  } else if (player.kit === "center") {
    ctx.fillStyle = player.trim || "white"; ctx.fillRect(-8, -51, 16, 31);
    ctx.fillStyle = player.kitColor || player.accent; ctx.fillRect(-5, -51, 10, 31);
  }
  const sleeveWidth = player.sleeveColor ? 10 : 4;
  ctx.fillStyle = player.sleeveColor || player.trim || "#f2f4ee";
  ctx.fillRect(-24, -48, sleeveWidth, 22);
  ctx.fillRect(24 - sleeveWidth, -48, sleeveWidth, 22);
  const fabric = ctx.createLinearGradient(-22, -46, 18, -22);
  fabric.addColorStop(0, "rgba(255,255,255,.24)");
  fabric.addColorStop(0.26, "rgba(255,255,255,.11)");
  fabric.addColorStop(0.56, "rgba(255,255,255,0)");
  fabric.addColorStop(1, "rgba(12,25,44,.34)");
  ctx.fillStyle = fabric; ctx.fillRect(-24, -51, 48, 31);
  ctx.strokeStyle = "rgba(232,242,248,.16)"; ctx.lineWidth = 0.65;
  ctx.beginPath();
  ctx.moveTo(-20, -46); ctx.quadraticCurveTo(-12, -45, -10, -40);
  ctx.moveTo(15, -45); ctx.quadraticCurveTo(11, -43, 8, -42);
  ctx.moveTo(-9, -31); ctx.quadraticCurveTo(-4, -30, 0, -30);
  ctx.stroke();
  ctx.strokeStyle = "rgba(18,29,43,.26)"; ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-16, -42); ctx.quadraticCurveTo(-13, -34, -16, -26);
  ctx.moveTo(15, -42); ctx.quadraticCurveTo(11, -35, 15, -30);
  ctx.stroke();
  ctx.strokeStyle = player.trim || "#f2f4ee"; ctx.lineWidth = 2.3;
  ctx.beginPath(); ctx.moveTo(-10, -48); ctx.quadraticCurveTo(0, -38, 10, -48); ctx.stroke();
  ctx.fillStyle = player.trim || "#e4e8e3";
  ctx.beginPath(); ctx.moveTo(-13, -39); ctx.lineTo(-7, -39); ctx.lineTo(-8, -34); ctx.lineTo(-10, -32); ctx.lineTo(-12, -34); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,.32)";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(-15, -23); ctx.lineTo(15, -23); ctx.stroke();
  ctx.restore();
  if (player.mascot === "trump") {
    ctx.fillStyle = "#f6f7f1";
    ctx.beginPath(); ctx.moveTo(-10, -48); ctx.lineTo(0, -27); ctx.lineTo(10, -48); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#15203c";
    ctx.beginPath(); ctx.moveTo(-20, -48); ctx.lineTo(-8, -48); ctx.lineTo(0, -29); ctx.lineTo(-17, -40); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(20, -48); ctx.lineTo(8, -48); ctx.lineTo(0, -29); ctx.lineTo(17, -40); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "#8190ad"; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-19, -31); ctx.lineTo(-10, -31); ctx.lineTo(-10, -28); ctx.lineTo(-19, -28); ctx.closePath();
    ctx.moveTo(10, -31); ctx.lineTo(19, -31); ctx.lineTo(19, -28); ctx.lineTo(10, -28); ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = "#d8dce2"; ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.moveTo(-11, -47); ctx.lineTo(-6, -40); ctx.lineTo(-11, -35);
    ctx.moveTo(11, -47); ctx.lineTo(6, -40); ctx.lineTo(11, -35); ctx.stroke();
    ctx.fillStyle = "#c62a2c";
    ctx.beginPath(); ctx.moveTo(-3, -45); ctx.lineTo(3, -45); ctx.lineTo(4, -40); ctx.lineTo(2, -38);
    ctx.lineTo(5, -27); ctx.lineTo(0, -22); ctx.lineTo(-5, -27); ctx.lineTo(-2, -38); ctx.lineTo(-4, -40); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "#5c1118"; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = "#e2b945"; ctx.beginPath(); ctx.arc(0, -23, 1.5, 0, Math.PI * 2); ctx.fill();
  }
  if (player.jerseyNumber !== undefined) {
    ctx.fillStyle = player.numberColor || "#fff"; ctx.font = "bold 11px Arial"; ctx.textAlign = "center";
    ctx.save(); ctx.scale(direction, 1);
    ctx.fillText(String(player.jerseyNumber), 3 * direction, -24); ctx.restore();
  }
  if (player.custom?.necklace) {
    ctx.strokeStyle = "#e9c265"; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(-13, -48); ctx.quadraticCurveTo(0, -26, 13, -48); ctx.stroke();
    ctx.fillStyle = "#f4d786"; ctx.beginPath(); ctx.arc(0, -36, 2.4, 0, Math.PI * 2); ctx.fill();
  }
  drawSizedHead(ctx, player);

  // Render the swinging foot in front so the large head cannot hide the shot.
  ctx.save(); ctx.translate(0, -18); ctx.rotate(kickAngle(player));
  ctx.strokeStyle = player.skin; ctx.lineWidth = 9; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(22, 9); ctx.stroke();
  ctx.strokeStyle = player.color; ctx.lineWidth = 7;
  ctx.beginPath(); ctx.moveTo(17, 6); ctx.lineTo(22, 9); ctx.stroke();
  drawBoot(ctx, 18, 3, 21, 11, player);
  ctx.restore();
  ctx.restore();
}

const headScales = {
  Small: [.85, .87], Normal: [1, 1], Large: [1.13, 1.10], "Super Big Head": [1.28, 1.18],
} as const;
const hairCrowns = { crop: -120, quiff: -129, curly: -128, swept: -123, tied: -120 };

function drawSizedHead(ctx: CanvasRenderingContext2D, player: Player) {
  if (player.mascot) {
    drawMascotHead(ctx, player);
    return;
  }
  const design = player.custom;
  const size = design?.headSize ?? "Normal";
  if (!design || size === "Normal") {
    drawArcadeHead(ctx, player);
    return;
  }
  if (size === "Small") {
    ctx.fillStyle = player.skin; rounded(ctx, -8, -56, 16, 11, 4); ctx.fill();
  }
  const [width, height] = headScales[size];
  const volume = design.hairVolume === "Full" ? 1.2 : design.hairVolume === "Short" ? .75 : 1;
  const hairTop = design.hairVolume === "Shaved" ? -119 : Math.min(-119, -94 + (hairCrowns[player.hairstyle] + 94) * volume);
  const crown = design.headwear === "Santa hat" ? -147 : design.headwear === "Bucket hat" ? -142 : design.headwear === "None" ? hairTop : -140;
  ctx.save();
  ctx.beginPath(); ctx.rect(-65, -155, 130, 130); ctx.clip();
  // Keep the crown and feet in place. The visible torso shortens as the head grows.
  ctx.translate(0, crown); ctx.scale(width, height); ctx.translate(0, -crown);
  drawArcadeHead(ctx, player);
  ctx.restore();
}

function drawMascotHead(ctx: CanvasRenderingContext2D, player: Player) {
  if (player.mascot === "triple-t") {
    drawTripleTHead(ctx);
    return;
  }
  if (player.mascot === "trump") {
    drawTrumpHead(ctx);
    return;
  }
  ctx.save();
  ctx.translate(4, -88);
  ctx.strokeStyle = "#23273c";
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  const penguin = player.mascot === "penguin";
  const cat = player.mascot === "popcat";
  const hat = player.mascot === "pink-hat";
  function oval(x: number, y: number, w: number, h: number, color: string, outline = false) {
    ctx.beginPath(); ctx.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
    if (outline) ctx.stroke();
  }
  if (!penguin && !hat) {
    for (const side of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(side * 12, -19); ctx.lineTo(side * 28, -41); ctx.lineTo(side * 31, -8); ctx.closePath();
      ctx.fillStyle = player.skin; ctx.fill(); ctx.stroke();
      oval(side * 24, -23, 4, 8, "#e98983");
    }
  }
  oval(0, 0, 34, 30, player.skin, true);
  if (penguin) {
    oval(-9, 3, 17, 22, "#fff4d9");
    oval(9, 3, 17, 22, "#fff4d9");
  } else {
    oval(3, 13, 23, 13, "#fff2d6");
  }
  if (hat) {
    oval(0, -23, 35, 18, "#f188bc", true);
    oval(-7, -39, 8, 7, "#ffb3d5", true);
    oval(0, -17, 35, 7, "#b84282", true);
  }
  oval(-10, -3, 3, 5, "#23273c");
  oval(13, -3, 3, 5, "#23273c");
  if (cat) {
    oval(3, 14, 12, 12, "#322437");
    oval(4, 20, 7, 4, "#ee839e");
  } else {
    oval(4, 9, penguin ? 10 : 6, 5, penguin ? "#f3a43e" : "#23273c", penguin);
    if (!penguin) {
      ctx.beginPath(); ctx.moveTo(-2, 15); ctx.quadraticCurveTo(4, 22, 12, 14); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawTripleTHead(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Tall carved head, with the same scale as the other playable mascots.
  ctx.beginPath();
  ctx.moveTo(-31, -111);
  ctx.quadraticCurveTo(-31, -126, -12, -130);
  ctx.quadraticCurveTo(10, -135, 29, -127);
  ctx.quadraticCurveTo(35, -124, 34, -112);
  ctx.lineTo(31, -76);
  ctx.quadraticCurveTo(29, -61, 22, -56);
  ctx.quadraticCurveTo(0, -49, -24, -57);
  ctx.quadraticCurveTo(-30, -70, -31, -111);
  ctx.closePath();
  const wood = ctx.createLinearGradient(-33, -95, 34, -88);
  wood.addColorStop(0, "#8a4412");
  wood.addColorStop(.24, "#c77924");
  wood.addColorStop(.56, "#df9339");
  wood.addColorStop(.82, "#ae641c");
  wood.addColorStop(1, "#79400f");
  ctx.fillStyle = wood;
  ctx.fill();
  ctx.save(); ctx.clip();
  ctx.fillStyle = "rgba(255,217,129,.15)";
  for (const [x, width] of [[-21, 7], [-3, 5], [16, 5]]) ctx.fillRect(x, -138, width, 87);
  ctx.strokeStyle = "rgba(93,39,7,.2)"; ctx.lineWidth = 2;
  for (const x of [-25, -9, 8, 24]) {
    ctx.beginPath(); ctx.moveTo(x, -128); ctx.quadraticCurveTo(x + 4, -93, x + 1, -60); ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = "#21170e"; ctx.lineWidth = 3.2; ctx.stroke();

  // Heavy brows and sideways eyes are the defining expression.
  ctx.strokeStyle = "#38200e"; ctx.lineWidth = 4;
  for (const [start, end] of [[-24, -3], [9, 29]]) {
    ctx.beginPath(); ctx.moveTo(start, -105);
    ctx.quadraticCurveTo((start + end) / 2, -111, end, -104); ctx.stroke();
  }
  ctx.strokeStyle = "#20160e"; ctx.lineWidth = 2.4;
  for (const [x, width] of [[-13, 14], [21, 13]]) {
    ctx.beginPath(); ctx.ellipse(x, -89, width, 10.5, -.08, 0, Math.PI * 2);
    ctx.fillStyle = "#fff9ed"; ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(x + 4, -88, 6, 8, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#261d16"; ctx.fill();
    ctx.beginPath(); ctx.arc(x + 6, -92, 1.7, 0, Math.PI * 2);
    ctx.fillStyle = "#fff"; ctx.fill();
  }
  ctx.strokeStyle = "#66310d"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, -82); ctx.quadraticCurveTo(-2, -73, 7, -74);
  ctx.quadraticCurveTo(14, -70, 18, -76); ctx.stroke();
  ctx.strokeStyle = "#4a250d"; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(-7, -65); ctx.quadraticCurveTo(5, -57, 19, -65); ctx.stroke();

  // Silver necklace and pendant sit over the black number 69 jersey.
  ctx.strokeStyle = "#4c5150"; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(-24, -57); ctx.quadraticCurveTo(0, -40, 23, -57); ctx.stroke();
  ctx.strokeStyle = "#f5f7f5"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(-24, -57); ctx.quadraticCurveTo(0, -40, 23, -57); ctx.stroke();
  ctx.fillStyle = "#f7f8f6";
  ctx.strokeStyle = "#45494a"; ctx.lineWidth = .8;
  ctx.font = "900 9px Arial"; ctx.textAlign = "center";
  ctx.strokeText("TTT", 0, -37); ctx.fillText("TTT", 0, -37);
  ctx.restore();
}

function drawTrumpHead(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.lineJoin = "round"; ctx.lineCap = "round";

  // Side locks sit behind the broad, square-jawed face.
  ctx.strokeStyle = "#21170f"; ctx.lineWidth = 3;
  ctx.fillStyle = "#f5ae3c";
  ctx.beginPath();
  ctx.moveTo(-29, -115); ctx.quadraticCurveTo(-45, -112, -43, -97);
  ctx.quadraticCurveTo(-48, -83, -39, -73); ctx.quadraticCurveTo(-32, -69, -29, -81);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = "#ffd66b"; ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(-39, -105); ctx.quadraticCurveTo(-29, -106, -35, -94);
  ctx.quadraticCurveTo(-43, -87, -35, -78); ctx.stroke();
  ctx.fillStyle = "#f5ae3c"; ctx.strokeStyle = "#21170f"; ctx.lineWidth = 2.8;
  ctx.beginPath(); ctx.moveTo(27, -114); ctx.quadraticCurveTo(41, -108, 38, -93);
  ctx.quadraticCurveTo(39, -81, 31, -76); ctx.quadraticCurveTo(27, -82, 30, -94);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = "#ffd66b"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(32, -108); ctx.quadraticCurveTo(37, -98, 32, -85); ctx.stroke();

  ctx.strokeStyle = "#21170f"; ctx.lineWidth = 2.8;
  ctx.fillStyle = "#ef9540";
  for (const x of [-32, 32]) {
    ctx.beginPath(); ctx.ellipse(x, -82, 7, 12, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(-34, -108); ctx.quadraticCurveTo(-31, -126, -8, -127);
  ctx.quadraticCurveTo(21, -130, 33, -110); ctx.quadraticCurveTo(39, -96, 37, -78);
  ctx.quadraticCurveTo(39, -62, 24, -54); ctx.quadraticCurveTo(0, -46, -23, -55);
  ctx.quadraticCurveTo(-39, -65, -38, -82); ctx.quadraticCurveTo(-40, -99, -34, -108);
  ctx.closePath();
  const face = ctx.createLinearGradient(-40, -87, 40, -83);
  face.addColorStop(0, "#e97c32"); face.addColorStop(.24, "#ffae5a");
  face.addColorStop(.64, "#ff9d49"); face.addColorStop(1, "#db7130");
  ctx.fillStyle = face; ctx.fill(); ctx.stroke();

  // Rounded cheek highlights give the face the fuller cartoon proportions.
  ctx.fillStyle = "rgba(255,195,96,.28)";
  ctx.beginPath();
  ctx.ellipse(-22, -72, 10, 9, -.35, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(24, -72, 9, 8, .35, 0, Math.PI * 2); ctx.fill();

  // Big swept blond quiff with a curled tip and several clear comb lines.
  ctx.strokeStyle = "#21170f"; ctx.lineWidth = 3.2;
  const hair = ctx.createLinearGradient(-12, -145, 17, -103);
  hair.addColorStop(0, "#ffe37a"); hair.addColorStop(.36, "#ffc64d");
  hair.addColorStop(.76, "#f7a82e"); hair.addColorStop(1, "#d98220");
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.moveTo(-35, -106);
  ctx.quadraticCurveTo(-33, -126, -13, -138);
  ctx.quadraticCurveTo(6, -151, 24, -140);
  ctx.quadraticCurveTo(34, -135, 38, -125);
  ctx.quadraticCurveTo(44, -124, 40, -137);
  ctx.quadraticCurveTo(53, -127, 43, -115);
  ctx.quadraticCurveTo(35, -106, 19, -108);
  ctx.quadraticCurveTo(0, -108, -12, -117);
  ctx.quadraticCurveTo(-20, -105, -35, -101);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = "#ffe890"; ctx.lineWidth = 3.4;
  ctx.beginPath(); ctx.moveTo(-24, -119); ctx.quadraticCurveTo(-7, -140, 13, -138);
  ctx.quadraticCurveTo(25, -137, 32, -127); ctx.stroke();
  ctx.strokeStyle = "#e99325"; ctx.lineWidth = 2.8;
  ctx.beginPath(); ctx.moveTo(-17, -112); ctx.quadraticCurveTo(5, -128, 28, -117); ctx.stroke();
  ctx.strokeStyle = "#ffd56a"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-29, -108); ctx.quadraticCurveTo(-22, -119, -9, -121);
  ctx.moveTo(-6, -115); ctx.quadraticCurveTo(12, -125, 31, -116); ctx.stroke();

  // Furrowed brows angle down toward the centre over narrowed eyes.
  ctx.fillStyle = "#c96826";
  ctx.beginPath(); ctx.moveTo(-30, -102); ctx.quadraticCurveTo(-18, -103, -2, -96);
  ctx.lineTo(-5, -101); ctx.quadraticCurveTo(-19, -109, -30, -102); ctx.fill();
  ctx.beginPath(); ctx.moveTo(30, -103); ctx.quadraticCurveTo(17, -104, 3, -96);
  ctx.lineTo(6, -101); ctx.quadraticCurveTo(20, -110, 30, -103); ctx.fill();
  ctx.strokeStyle = "#542815"; ctx.lineWidth = 3.5;
  ctx.beginPath(); ctx.moveTo(-30, -103); ctx.quadraticCurveTo(-18, -105, -2, -96);
  ctx.moveTo(30, -104); ctx.quadraticCurveTo(17, -105, 3, -96); ctx.stroke();
  ctx.strokeStyle = "rgba(113,49,23,.7)"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(-3, -103); ctx.lineTo(-1, -98); ctx.moveTo(3, -103); ctx.lineTo(1, -98); ctx.stroke();

  ctx.strokeStyle = "#211914"; ctx.lineWidth = 2.8;
  for (const side of [-1, 1]) {
    const outer = side * 29;
    const inner = side * 3;
    ctx.beginPath();
    ctx.moveTo(outer, -89);
    ctx.quadraticCurveTo(side * 20, -99, inner, -90);
    ctx.quadraticCurveTo(side * 14, -77, outer, -82);
    ctx.quadraticCurveTo(side * 34, -82, outer, -89);
    ctx.closePath();
    ctx.fillStyle = "#fffdf5"; ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(side * 15, -87, 5.2, 6.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#171b20"; ctx.fill();
    ctx.beginPath(); ctx.arc(side * 16, -90, 1.7, 0, Math.PI * 2);
    ctx.fillStyle = "#fff"; ctx.fill();
  }

  // Broad nose and a tight frown finish the stern expression.
  ctx.strokeStyle = "#a84f23"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, -86); ctx.quadraticCurveTo(-3, -77, -7, -73);
  ctx.quadraticCurveTo(-8, -68, 0, -68); ctx.quadraticCurveTo(9, -68, 8, -73);
  ctx.quadraticCurveTo(4, -78, 2, -86); ctx.stroke();
  ctx.fillStyle = "#d87234";
  ctx.beginPath(); ctx.ellipse(-5, -71, 3, 1.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(5, -71, 3, 1.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#68301d"; ctx.lineWidth = 2.8;
  ctx.beginPath(); ctx.moveTo(-14, -62); ctx.quadraticCurveTo(-4, -70, 0, -67);
  ctx.quadraticCurveTo(6, -70, 15, -62); ctx.stroke();
  ctx.strokeStyle = "rgba(255,211,143,.55)"; ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.moveTo(-8, -58); ctx.quadraticCurveTo(1, -55, 9, -58); ctx.stroke();
  ctx.restore();
}

function drawArcadeHead(ctx: CanvasRenderingContext2D, player: Player) {
  const design = player.custom;
  ctx.strokeStyle = "#26313c";
  ctx.lineWidth = 2.4;
  if (player.hairstyle === "tied" && design?.hairVolume !== "Shaved") {
    ctx.fillStyle = player.hair;
    ctx.beginPath(); ctx.ellipse(-36, -107, 12, 8, -0.65, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  const skinLight = ctx.createRadialGradient(8, -91, 5, -7, -77, 44);
  skinLight.addColorStop(0, "rgba(255,226,186,.34)");
  skinLight.addColorStop(0.57, "rgba(255,218,172,.08)");
  skinLight.addColorStop(1, "rgba(76,39,33,.36)");
  ctx.fillStyle = player.skin;
  ctx.beginPath(); ctx.ellipse(-34, -75, 7, 10, -0.16, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-34, -91); ctx.bezierCurveTo(-34, -126, 34, -130, 35, -92);
  ctx.bezierCurveTo(41, -64, 29, -47, 14, -43);
  ctx.bezierCurveTo(4, -39, -10, -40, -21, -50);
  ctx.bezierCurveTo(-35, -61, -37, -78, -34, -91); ctx.closePath();
  ctx.fill();
  ctx.fillStyle = skinLight; ctx.fill(); ctx.stroke();
  if (player.beard) {
    ctx.fillStyle = player.hair; ctx.beginPath(); ctx.moveTo(-30, -66); ctx.quadraticCurveTo(-10, -51, 6, -52);
    ctx.quadraticCurveTo(17, -54, 33, -64); ctx.quadraticCurveTo(30, -47, 14, -43);
    ctx.bezierCurveTo(4, -39, -10, -40, -21, -50); ctx.quadraticCurveTo(-28, -56, -30, -66); ctx.fill();
  }
  if (design?.hairVolume !== "Shaved") drawHair(ctx, player);

  ctx.strokeStyle = design?.hairVolume === "Shaved" ? "#3d2c26" : player.hair;
  ctx.lineWidth = design?.eyebrows === "Bold" ? 4.7 : 3.2;
  ctx.lineCap = "round";
  const browLift = design?.eyebrows === "Straight" ? 0 : 4;
  ctx.beginPath();
  ctx.moveTo(-14, -88); ctx.quadraticCurveTo(-7, -88 - browLift, 0, -89);
  ctx.moveTo(13, -89); ctx.quadraticCurveTo(21, -88 - browLift, 28, -87); ctx.stroke();
  for (const x of [-7, 21]) {
    ctx.fillStyle = "#fff7ec";
    ctx.strokeStyle = "rgba(49,32,31,.6)";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    if (design?.eyes === "Round" || design?.eyes === "Narrow") {
      ctx.ellipse(x, -81, design.eyes === "Round" ? 8 : 9, design.eyes === "Round" ? 8 : 3.8, 0, 0, Math.PI * 2);
    } else {
      ctx.moveTo(x - 9, -80);
      ctx.quadraticCurveTo(x - 6, -91, x + 4, -87);
      ctx.quadraticCurveTo(x + 12, -81, x + 7, -76);
      ctx.quadraticCurveTo(x, -72, x - 9, -80);
    }
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#302634";
    ctx.beginPath(); ctx.ellipse(x + 4, -81, 4.1, design?.eyes === "Narrow" ? 3.1 : 5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(x + 5, -83, 1.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.strokeStyle = "rgba(91,50,36,.55)"; ctx.lineWidth = 1.6;
  ctx.beginPath();
  if (design?.nose === "Small") {
    ctx.moveTo(10, -75); ctx.quadraticCurveTo(17, -70, 10, -68);
  } else if (design?.nose === "Broad") {
    ctx.moveTo(9, -80); ctx.quadraticCurveTo(8, -71, 3, -69); ctx.quadraticCurveTo(10, -63, 20, -69);
  } else {
    ctx.moveTo(10, -81); ctx.quadraticCurveTo(11, -74, 16, -69); ctx.quadraticCurveTo(14, -66, 8, -67);
  }
  ctx.stroke();
  ctx.strokeStyle = player.beard ? "#ecab8b" : "#753f39";
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-2, -59);
  if (design?.mouth === "Grin") {
    ctx.quadraticCurveTo(11, -56, 23, -60); ctx.quadraticCurveTo(13, -46, -2, -59);
    ctx.fillStyle = "#fff7ec"; ctx.fill();
  } else {
    ctx.quadraticCurveTo(11, design?.mouth === "Neutral" ? -59 : -53, 23, -60);
  }
  ctx.stroke();
  if (design?.sunglasses) {
    ctx.strokeStyle = "#19282c"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-20, -83); ctx.lineTo(32, -83); ctx.stroke();
    for (const x of [-18, 9]) {
      ctx.fillStyle = "#1c2a35"; rounded(ctx, x, -88, 23, 15, 5); ctx.fill();
      ctx.strokeStyle = "#9dc9ce"; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(x + 4, -83); ctx.lineTo(x + 11, -85); ctx.stroke();
    }
  }
  if (design && design.headwear !== "None") drawHeadwear(ctx, design.headwear, player.color, player.trim ?? "#fff");
}

function drawHair(ctx: CanvasRenderingContext2D, player: Player) {
  ctx.save();
  const volume = player.custom?.hairVolume;
  if (volume === "Short" || volume === "Full") {
    ctx.translate(0, -94); ctx.scale(1, volume === "Short" ? .75 : 1.2); ctx.translate(0, 94);
  }
  ctx.fillStyle = player.hair; ctx.beginPath();
  ctx.moveTo(-35, -78); ctx.quadraticCurveTo(-42, -98, -32, -111);
  if (player.hairstyle === "quiff") {
    ctx.bezierCurveTo(-15, -128, -1, -112, 14, -127);
    ctx.quadraticCurveTo(28, -133, 35, -112);
  } else if (player.hairstyle === "curly") {
    ctx.quadraticCurveTo(-36, -120, -27, -120);
    for (let i = 0; i < 5; i++) {
      const x = -27 + i * 11;
      ctx.bezierCurveTo(x - 1, -131 + Math.abs(2 - i) * 2, x + 10, -131 + Math.abs(2 - i) * 2, x + 11, -120);
    }
    ctx.quadraticCurveTo(34, -120, 37, -103);
  } else if (player.hairstyle === "swept") {
    ctx.bezierCurveTo(-17, -129, 13, -120, 33, -112);
    ctx.quadraticCurveTo(39, -102, 37, -91);
  } else {
    ctx.bezierCurveTo(-19, -123, 25, -124, 34, -108);
  }
  ctx.quadraticCurveTo(34, -91, 29, -91);
  ctx.quadraticCurveTo(24, -105, 16, -102);
  ctx.quadraticCurveTo(1, -98, -20, -103);
  ctx.quadraticCurveTo(-23, -82, -31, -76); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.save(); ctx.clip();
  ctx.strokeStyle = "rgba(255,225,176,.24)"; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-23, -109); ctx.quadraticCurveTo(-12, -120, 8, -116);
  ctx.moveTo(-14, -105); ctx.quadraticCurveTo(-4, -112, 12, -110);
  ctx.moveTo(15, -116); ctx.quadraticCurveTo(25, -116, 29, -111);
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

function drawHeadwear(ctx: CanvasRenderingContext2D, style: string, color: string, trim: string) {
  ctx.fillStyle = color; ctx.strokeStyle = "#26313c"; ctx.lineWidth = 2;
  if (style === "Santa hat") {
    ctx.fillStyle = "#c83243";
    ctx.beginPath(); ctx.moveTo(-34, -112);
    ctx.bezierCurveTo(-31, -130, -12, -153, 7, -145);
    ctx.quadraticCurveTo(22, -142, 33, -130);
    ctx.quadraticCurveTo(24, -133, 34, -112);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#fff7e9";
    rounded(ctx, -35, -119, 70, 13, 5); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.arc(35, -130, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else if (style === "Bucket hat") {
    rounded(ctx, -29, -142, 58, 31, 10); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(0, -113, 43, 7, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.moveTo(-35, -109); ctx.bezierCurveTo(-33, -150, 34, -151, 35, -109);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    if (style === "Cap") {
      ctx.beginPath(); ctx.moveTo(9, -109); ctx.quadraticCurveTo(36, -117, 48, -104);
      ctx.quadraticCurveTo(39, -100, 9, -109); ctx.fill(); ctx.stroke();
    } else {
      ctx.fillStyle = trim; rounded(ctx, -34, -116, 68, 9, 3); ctx.fill();
    }
  }
}

export function drawSoccer(ctx: CanvasRenderingContext2D, game: Match, mode: GameMode, overtime = false, ballColor?: string) {
  const density = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const width = Math.round(W * density);
  const height = Math.round(H * density);
  if (ctx.canvas.width !== width || ctx.canvas.height !== height) {
    ctx.canvas.width = width;
    ctx.canvas.height = height;
  }
  ctx.setTransform(width / W, 0, 0, height / H, 0, 0);
  ctx.drawImage(getArcadeStadium(width, height), 0, 0, W, H);

  // Draw the same roof profile used by the ball's collision solver.
  ctx.fillStyle = "#26374a";
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(W, 0);
  for (let i = game.ceiling.length - 1; i >= 0; i--) ctx.lineTo(game.ceiling[i].x, game.ceiling[i].y);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = "#e3edf3"; ctx.lineWidth = CEILING_RADIUS * 2; ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(game.ceiling[0].x, game.ceiling[0].y);
  for (const point of game.ceiling.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.stroke();

  // Keep the HUD below the pitch so high balls remain visible beneath the roof.
  rounded(ctx, 350, FLOOR + 12, 300, 40, 12); ctx.fillStyle = "rgba(13,24,34,.93)"; ctx.fill();
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = "800 11px system-ui, sans-serif"; ctx.fillStyle = game.players[0].color; ctx.fillText(shortName(displayedTeamName(game.players[0])), 420, FLOOR + 23, 106);
  ctx.fillStyle = game.players[1].color; ctx.fillText(mode === "solo" ? "CPU" : shortName(displayedTeamName(game.players[1])), 580, FLOOR + 23, 106);
  ctx.font = "900 26px system-ui, sans-serif"; ctx.fillStyle = "#fff"; ctx.fillText(`${game.score[0]}  :  ${game.score[1]}`, 500, FLOOR + 35);
  rounded(ctx, 660, FLOOR + 17, 80, 31, 12); ctx.fillStyle = "rgba(13,24,34,.88)"; ctx.fill();
  ctx.font = "800 15px ui-monospace, monospace"; ctx.fillStyle = game.seconds < 11 ? "#ff9b88" : "#fff";
  const time = Math.ceil(game.seconds);
  if (overtime) ctx.font = "800 10px system-ui, sans-serif";
  ctx.fillText(overtime ? "GOLDEN GOAL" : `${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`, 700, FLOOR + 33);

  for (const player of game.players) drawPlayer(ctx, player);

  drawBall(ctx, game.ball, ballColor);

  if (game.phase === "goal") {
    ctx.fillStyle = "rgba(7,15,22,.46)"; ctx.fillRect(0, 0, W, H);
    rounded(ctx, 265, 158, 470, 139, 24); ctx.fillStyle = "rgba(13,24,34,.96)"; ctx.fill();
    ctx.textAlign = "center"; ctx.fillStyle = "#fff"; ctx.font = "900 32px system-ui, sans-serif";
    ctx.fillText("GOOOAL!", 500, 204);
    ctx.fillStyle = "#bed0dc"; ctx.font = "600 15px system-ui, sans-serif";
    ctx.fillText(game.scorer === null ? "" : displayedTeamName(game.players[game.scorer]), 500, 251);
  }
}

function shortName(name: string) {
  return name.length > 13 ? `${name.slice(0, 12)}…` : name.toUpperCase();
}

export function BigHeadSoccer({ active, mode, home, away, onStart, difficulty = "hard", ballColor }: {
  active: boolean; mode: GameMode; home: Team; away: Team; onStart: () => void; difficulty?: CpuDifficulty; ballColor?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Match>(createMatch(home, away));
  const heldRef = useRef(new Set<string>());
  const queuedRef = useRef(new Set<string>());
  const stateRef = useRef({ active, mode, difficulty, paused: false, ballColor });
  const [paused, setPaused] = useState(false);
  const [hud, setHud] = useState({ phase: "playing" as Match["phase"], score: [0, 0] as [number, number] });
  const [error, setError] = useState("");
  stateRef.current = { active, mode, difficulty, paused, ballColor };

  function input(key: string, down: boolean) {
    if (down) {
      heldRef.current.add(key);
      // Preserve short taps until the simulation consumes them.
      queuedRef.current.add(key);
    } else heldRef.current.delete(key);
  }

  useEffect(() => {
    const playable = new Set(["KeyA", "KeyD", "KeyW", "KeyF", "ArrowLeft", "ArrowRight", "ArrowUp", "KeyM", "Space"]);
    const audio = listenForBallSounds();
    const clear = () => { heldRef.current.clear(); queuedRef.current.clear(); };
    const onDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest("dialog[open]")) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.code === "Escape" && stateRef.current.active) { setPaused((value) => !value); clear(); return; }
      if (!playable.has(event.code) || !stateRef.current.active || stateRef.current.paused) return;
      event.preventDefault();
      heldRef.current.add(event.code);
      if (!event.repeat) queuedRef.current.add(event.code);
    };
    const onUp = (event: KeyboardEvent) => { heldRef.current.delete(event.code); };
    const onBlur = () => { clear(); if (stateRef.current.active) setPaused(true); };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    let frame = 0;
    let previous = 0;
    let accumulator = 0;
    let reportedPhase: Match["phase"] = "playing";
    const fixedStep = 1 / 120;
    const tick = (now: number) => {
      const ctx = canvasRef.current?.getContext("2d");
      if (!ctx) { setError("No se pudo abrir el campo de juego en este navegador."); return; }
      const state = stateRef.current;
      const elapsed = previous ? Math.min((now - previous) / 1000, 0.1) : 0;
      previous = now;
      if (state.active && !state.paused) {
        const previousSounds = gameRef.current.ballSounds;
        accumulator += elapsed;
        while (accumulator >= fixedStep) {
          const isDown = (...keys: string[]) => keys.some((key) => heldRef.current.has(key) || queuedRef.current.has(key));
          const local: Controls = {
            left: isDown("KeyA", ...(state.mode === "solo" ? ["ArrowLeft"] : [])),
            right: isDown("KeyD", ...(state.mode === "solo" ? ["ArrowRight"] : [])),
            jump: isDown("KeyW", ...(state.mode === "solo" ? ["ArrowUp"] : [])),
            shoot: isDown("KeyF", ...(state.mode === "solo" ? ["Space"] : [])),
          };
          const visitor: Controls = state.mode === "local" ? {
            left: isDown("ArrowLeft"), right: isDown("ArrowRight"), jump: isDown("ArrowUp"), shoot: isDown("KeyM"),
          } : idleControls();
          stepMatch(gameRef.current, [local, visitor], fixedStep, state.mode, state.difficulty);
          queuedRef.current.clear();
          accumulator -= fixedStep;
        }
        audio.update(previousSounds, gameRef.current.ballSounds);
      } else {
        accumulator = 0;
        clear();
      }
      drawSoccer(ctx, gameRef.current, state.mode, false, state.ballColor);
      if (gameRef.current.phase !== reportedPhase) {
        reportedPhase = gameRef.current.phase;
        setHud({ phase: reportedPhase, score: [...gameRef.current.score] as [number, number] });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      audio.dispose();
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
      clear();
    };
  }, []);

  useEffect(() => {
    gameRef.current = createMatch(home, away);
    heldRef.current.clear(); queuedRef.current.clear();
    setPaused(false);
    setHud({ phase: "playing", score: [0, 0] });
  }, [active, home, away, mode, difficulty]);

  const finished = hud.phase === "finished";
  const result = hud.score[0] === hud.score[1] ? "Draw!" : hud.score[0] > hud.score[1] ? `Winner: ${displayedTeamName(home)}!` : `Winner: ${mode === "solo" ? "the CPU" : displayedTeamName(away)}!`;
  return <div className="bg-[#14232a] p-2 sm:p-3">
    <div className="relative overflow-hidden rounded-2xl">
      <canvas data-game-canvas ref={canvasRef} width={W} height={H} aria-label="Football pitch: move A/D, jump W, shoot F" className="block h-auto w-full" />
      {(!active || paused || finished || error) && <div className="absolute inset-0 flex items-center justify-center bg-[#07121a]/65 p-3">
        <div className="max-w-sm rounded-2xl border border-white/15 bg-[#10202d]/95 p-4 text-center shadow-2xl sm:p-6">
          <h2 className="text-xl font-black text-white sm:text-3xl">{error || (finished ? result : paused ? "Game paused" : "Ready for kick-off?")}</h2>
          <p className="mt-2 text-xs text-slate-300 sm:text-sm">{finished ? `Final score: ${hud.score[0]} – ${hud.score[1]}` : "Run, jump and press SHOOT to kick the ball."}</p>
          {!error && <button type="button" onClick={paused && !finished ? () => setPaused(false) : onStart} className="mt-4 rounded-xl bg-lime-300 px-7 py-3 text-sm font-black text-slate-950">{finished ? "Rematch" : paused ? "Resume" : "Play now"}</button>}
        </div>
      </div>}
    </div>
    <div className="mt-3 flex items-center justify-between gap-2 px-1">
      <p className="text-xs font-semibold text-slate-300">{!active ? "Choose your teams and press Play." : finished ? "Game over" : paused ? "Paused" : "Game in progress"}</p>
      <button type="button" disabled={!active || finished} onClick={() => setPaused((value) => !value)} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">{paused ? "Resume" : "Pause"}</button>
    </div>
    <div className={`mt-3 grid gap-3 ${mode === "local" ? "sm:grid-cols-2" : "max-w-md"}`}>
      <ControlCluster title={displayedTeamName(home)} color={home.color} keys={["KeyA", "KeyD", "KeyW", "KeyF"]} disabled={!active || paused || finished} onInput={input} />
      {mode === "local" && <ControlCluster title={displayedTeamName(away)} color={away.color} keys={["ArrowLeft", "ArrowRight", "ArrowUp", "KeyM"]} disabled={!active || paused || finished} onInput={input} />}
    </div>
    <p className="px-1 pt-2 text-center text-[11px] text-slate-400">{mode === "solo" ? "Keyboard: A/D or arrows · W or ↑ to jump · F or space to shoot." : "Home: A/D, W, F · Away: ←/→, ↑, M."}  You can also hold the on-screen buttons.</p>
  </div>;
}

export function ControlCluster({ title, color, keys, disabled, onInput }: {
  title: string; color: string; keys: string[]; disabled: boolean; onInput: (key: string, down: boolean) => void;
}) {
  const labels = ["◀", "▶", "JUMP", "SHOOT"];
  return <div className="rounded-2xl border border-white/[0.08] bg-black/20 p-3">
    <p className="mb-2 text-center text-[10px] font-black uppercase tracking-wider" style={{ color }}>{title}</p>
    <div className="grid grid-cols-[44px_44px_1fr_1fr] gap-2">
      {keys.map((key, index) => <button
        key={key} type="button" disabled={disabled} aria-label={`${title}: ${["left", "right", "jump", "shoot"][index]}`}
        onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); onInput(key, true); }}
        onPointerUp={() => onInput(key, false)}
        onPointerCancel={() => onInput(key, false)}
        onLostPointerCapture={() => onInput(key, false)}
        onClick={(event) => { if (event.detail === 0) { onInput(key, true); onInput(key, false); } }}
        onContextMenu={(event) => event.preventDefault()}
        className={`h-12 touch-none select-none rounded-xl border font-black transition active:scale-95 disabled:opacity-35 ${index === 3 ? "border-lime-200/30 bg-lime-300 text-slate-950 active:bg-lime-200" : "border-white/10 bg-white/[0.07] text-white active:bg-white/20"} ${index < 2 ? "text-xl" : "text-[10px] sm:text-xs"}`}
      >{labels[index]}</button>)}
    </div>
  </div>;
}
