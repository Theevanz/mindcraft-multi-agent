/**
 * Offline Minecraft-Textured Blueprint Renderer:
 * Renders orthographic elevations (front, back, left, right), a 3D isometric
 * projection, and a 4-panel comparison composite using real 16x16 textures from
 * minecraft-assets 1.21.4 via node-canvas.
 */
import fs from 'fs';
import { createCanvas, loadImage } from 'canvas';
import { loadBlockTextureCanvas } from './texture_resolver.js';
import { parseBlockString } from './spec_schema.js';

function parseStates(rawCell) {
    const m = String(rawCell || '').match(/\[([^\]]+)\]/);
    if (!m) return {};
    const out = {};
    for (const pair of m[1].split(',')) {
        const [k, v] = pair.split('=').map((s) => s.trim());
        if (k && v) out[k] = v;
    }
    return out;
}

function isSemiTransparent(baseName) {
    return (
        baseName.includes('glass') ||
        baseName.includes('leaves') ||
        baseName.endsWith('_slab') ||
        baseName.endsWith('_stairs') ||
        baseName.endsWith('_fence') ||
        baseName.endsWith('_fence_gate') ||
        baseName.endsWith('_wall') ||
        baseName.endsWith('_door') ||
        baseName.endsWith('_trapdoor') ||
        baseName.includes('lantern') ||
        baseName.includes('torch') ||
        baseName === 'iron_bars' ||
        baseName === 'chain' ||
        baseName.endsWith('_carpet')
    );
}

async function preloadBlueprintTextures(blueprint) {
    const names = new Set();
    for (const lvl of blueprint.levels) {
        for (const row of lvl.placement) {
            for (const cell of row) {
                if (!cell || cell === 'air') continue;
                names.add(parseBlockString(cell).name);
            }
        }
    }
    const map = new Map();
    await Promise.all(
        [...names].map(async (name) => {
            const c = await loadBlockTextureCanvas(name);
            if (c) map.set(name, c);
            if (name.endsWith('_log') || name.endsWith('_stem')) {
                try {
                    const topC = await loadBlockTextureCanvas(`${name}_top`);
                    if (topC) map.set(`${name}__top`, topC);
                } catch { /* ignore missing end-grain texture */ }
            }
        })
    );
    return map;
}

function drawShadedTexture(ctx, texCanvas, dx, dy, dw, dh, shade = 1.0, alpha = 1.0) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(texCanvas, 0, 0, texCanvas.width, texCanvas.height, dx, dy, dw, dh);
    if (shade < 0.999) {
        ctx.fillStyle = `rgba(0, 0, 0, ${(1 - shade).toFixed(3)})`;
        ctx.fillRect(dx, dy, dw, dh);
    }
    ctx.restore();
}

function drawElevationCell(ctx, cell, texMap, px, py, tile, viewDir, shade) {
    const { name } = parseBlockString(cell);
    const states = parseStates(cell);
    const tex = texMap.get(name);
    if (!tex) return;

    if (name.endsWith('_slab')) {
        const isTop = states.type === 'top' || states.half === 'top';
        const sy = isTop ? py : py + tile * 0.5;
        drawShadedTexture(ctx, tex, px, sy, tile, tile * 0.5, shade);
        return;
    }

    if (name.endsWith('_trapdoor')) {
        if (states.open === 'true') {
            drawShadedTexture(ctx, tex, px, py, tile, tile, shade);
        } else {
            const isTop = states.half === 'top';
            const ty = isTop ? py : py + tile * 0.78;
            drawShadedTexture(ctx, tex, px, ty, tile, tile * 0.22, shade);
        }
        return;
    }

    if (name.endsWith('_fence_gate')) {
        drawShadedTexture(ctx, tex, px, py + tile * 0.28, tile, tile * 0.44, shade);
        return;
    }

    if (name.endsWith('_carpet')) {
        drawShadedTexture(ctx, tex, px, py + tile * 0.85, tile, tile * 0.15, shade);
        return;
    }

    if (name.endsWith('_button')) {
        drawShadedTexture(ctx, tex, px + tile * 0.3, py + tile * 0.36, tile * 0.4, tile * 0.28, shade);
        return;
    }

    if (name.endsWith('_stairs')) {
        const isTop = states.half === 'top';
        const f = states.facing || 'north';
        // Bottom or top full half
        const baseY = isTop ? py : py + tile * 0.5;
        drawShadedTexture(ctx, tex, px, baseY, tile, tile * 0.5, shade);

        // Determine if step rises toward left, right, or away/front relative to viewDir
        const stepY = isTop ? py + tile * 0.5 : py;
        // Relative to viewer looking in viewDir:
        // front (looking -Z): left is -X (west), right is +X (east)
        // back (looking +Z): left is +X (east), right is -X (west)
        // left (looking +X): left is -Z (north), right is +Z (south)
        // right (looking -X): left is +Z (south), right is -Z (north)
        const sideRel = {
            front: { left: 'west', right: 'east', away: 'north' },
            back: { left: 'east', right: 'west', away: 'south' },
            left: { left: 'north', right: 'south', away: 'east' },
            right: { left: 'south', right: 'north', away: 'west' },
        }[viewDir];

        if (f === sideRel.left) {
            drawShadedTexture(ctx, tex, px, stepY, tile * 0.5, tile * 0.5, shade);
        } else if (f === sideRel.right) {
            drawShadedTexture(ctx, tex, px + tile * 0.5, stepY, tile * 0.5, tile * 0.5, shade);
        } else if (f === sideRel.away) {
            // Rises away from viewer -> full width step visible slightly darker
            drawShadedTexture(ctx, tex, px, stepY, tile, tile * 0.5, shade * 0.86);
        }
        return;
    }

    if (name.endsWith('_fence')) {
        drawShadedTexture(ctx, tex, px + tile * 0.36, py, tile * 0.28, tile, shade);
        drawShadedTexture(ctx, tex, px + tile * 0.26, py + tile * 0.26, tile * 0.48, tile * 0.12, shade);
        drawShadedTexture(ctx, tex, px + tile * 0.26, py + tile * 0.64, tile * 0.48, tile * 0.12, shade);
        return;
    }

    if (name.endsWith('_wall')) {
        drawShadedTexture(ctx, tex, px + tile * 0.2, py, tile * 0.6, tile, shade);
        return;
    }

    if (name.includes('torch')) {
        drawShadedTexture(ctx, tex, px + tile * 0.34, py + tile * 0.28, tile * 0.32, tile * 0.72, 1.0);
        return;
    }

    if (name.includes('lantern')) {
        const ly = states.hanging === 'true' ? py + tile * 0.12 : py + tile * 0.42;
        drawShadedTexture(ctx, tex, px + tile * 0.28, ly, tile * 0.44, tile * 0.56, 1.0);
        if (states.hanging === 'true') {
            ctx.fillStyle = '#3a3a3a';
            ctx.fillRect(px + tile * 0.46, py, tile * 0.08, tile * 0.14);
        }
        return;
    }

    if (name.includes('glass') || name === 'iron_bars') {
        drawShadedTexture(ctx, tex, px, py, tile, tile, shade, 0.85);
        return;
    }

    if (name.endsWith('_leaves')) {
        drawShadedTexture(ctx, tex, px, py, tile, tile, shade * 0.96);
        return;
    }

    if ((name.endsWith('_log') || name.endsWith('_stem')) && texMap.has(`${name}__top`)) {
        const isEndGrainVisible =
            (states.axis === 'x' && (viewDir === 'left' || viewDir === 'right')) ||
            (states.axis === 'z' && (viewDir === 'front' || viewDir === 'back'));
        if (isEndGrainVisible) {
            drawShadedTexture(ctx, texMap.get(`${name}__top`), px, py, tile, tile, shade);
            return;
        }
    }

    drawShadedTexture(ctx, tex, px, py, tile, tile, shade);
}

/**
 * Render an orthographic elevation ('front' | 'back' | 'left' | 'right').
 * Optional `showCoords` draws Spec-space X/Y ruler ticks along margins for Grader alignment.
 */
export async function renderElevation(
    blueprint,
    view = 'front',
    { tileSize = 24, pad = 24, showCoords = false, showGridLines = false, originOffsetX = 0, originOffsetZ = 0 } = {}
) {
    const texMap = await preloadBlueprintTextures(blueprint);
    const levels = blueprint.levels;
    const H_Y = levels.length;
    const D = levels[0].placement.length;
    const W = levels[0].placement[0].length;

    const uMax = (view === 'front' || view === 'back') ? W : D;
    const depthMax = (view === 'front' || view === 'back') ? D : W;

    const padLeft = showCoords ? Math.max(pad, 30) : pad;
    const padBottom = showCoords ? Math.max(pad, 26) : pad;
    const canvasW = uMax * tileSize + padLeft + pad;
    const canvasH = H_Y * tileSize + pad + padBottom + tileSize; // +1 tile grass floor
    const canvas = createCanvas(canvasW, canvasH);
    const ctx = canvas.getContext('2d');

    // Clean studio sky & grass strip
    const grad = ctx.createLinearGradient(0, 0, 0, canvasH);
    grad.addColorStop(0, '#c8dff5');
    grad.addColorStop(1, '#eaf3fb');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvasW, canvasH);

    const groundY = pad + H_Y * tileSize;
    ctx.fillStyle = '#6da34d';
    ctx.fillRect(0, groundY, canvasW, canvasH - groundY);
    ctx.fillStyle = '#56853b';
    ctx.fillRect(0, groundY, canvasW, 3);

    const getVoxel = (u, y, d) => {
        if (y < 0 || y >= H_Y) return 'air';
        let x, z;
        if (view === 'front') { x = u; z = D - 1 - d; }
        else if (view === 'back') { x = W - 1 - u; z = d; }
        else if (view === 'left') { x = d; z = u; }
        else { x = W - 1 - d; z = D - 1 - u; } // right
        return levels[y].placement[z]?.[x] || 'air';
    };

    for (let y = 0; y < H_Y; y++) {
        const py = pad + (H_Y - 1 - y) * tileSize;
        for (let u = 0; u < uMax; u++) {
            const px = padLeft + u * tileSize;

            // Find hit depth layers (collect from deepest solid up to frontmost d=0)
            const hits = [];
            for (let d = 0; d < depthMax; d++) {
                const cell = getVoxel(u, y, d);
                if (!cell || cell === 'air') continue;
                hits.push({ d, cell });
                if (!isSemiTransparent(parseBlockString(cell).name)) break;
            }

            // If ray passed through an interior opening (like an open doorway), render dark interior cavity
            // only if this column has wall blocks directly adjacent on BOTH left & right (d<=1) and ceiling above.
            if (hits.length === 0) {
                let hasCeiling = false;
                for (let yy = y + 1; yy < H_Y; yy++) {
                    if (getVoxel(u, yy, 1) !== 'air' || getVoxel(u, yy, 2) !== 'air') {
                        hasCeiling = true;
                        break;
                    }
                }
                const hasLeftWall = u - 1 >= 0 && (getVoxel(u - 1, y, 1) !== 'air' || getVoxel(u - 1, y, 0) !== 'air');
                const hasRightWall = u + 1 < uMax && (getVoxel(u + 1, y, 1) !== 'air' || getVoxel(u + 1, y, 0) !== 'air');
                if (hasCeiling && hasLeftWall && hasRightWall && y < H_Y - 2) {
                    ctx.fillStyle = '#181a1f';
                    ctx.fillRect(px, py, tileSize, tileSize);
                }
                continue;
            }

            // Draw back-to-front so transparent panes sit over dark interior or deeper blocks
            for (let i = hits.length - 1; i >= 0; i--) {
                const { d, cell } = hits[i];
                const base = parseBlockString(cell).name;
                if (i === hits.length - 1 && (base.includes('glass') || base === 'iron_bars')) {
                    // Dark interior backing behind glass panes / iron bars
                    ctx.fillStyle = '#1f2329';
                    ctx.fillRect(px, py, tileSize, tileSize);
                }
                const shade = Math.max(0.55, 1.0 - d * 0.08);
                drawElevationCell(ctx, cell, texMap, px, py, tileSize, view, shade);
            }
        }
    }

    if (showGridLines) {
        ctx.save();
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
        ctx.lineWidth = 1;
        for (let u = 0; u <= uMax; u++) {
            const gx = padLeft + u * tileSize + 0.5;
            ctx.beginPath();
            ctx.moveTo(gx, pad);
            ctx.lineTo(gx, groundY);
            ctx.stroke();
        }
        for (let y = 0; y <= H_Y; y++) {
            const gy = pad + y * tileSize + 0.5;
            ctx.beginPath();
            ctx.moveTo(padLeft, gy);
            ctx.lineTo(padLeft + uMax * tileSize, gy);
            ctx.stroke();
        }
        ctx.restore();
    }

    if (showCoords) {
        ctx.save();
        ctx.font = 'bold 11px monospace';
        const step = uMax > 22 ? 2 : 1;
        // Coordinate labels along bottom grass strip (in Spec coordinate space!)
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        for (let u = 0; u < uMax; u++) {
            let specCoord;
            if (view === 'front') specCoord = originOffsetX + u;
            else if (view === 'back') specCoord = originOffsetX + (W - 1 - u);
            else if (view === 'left') specCoord = originOffsetZ + u;
            else specCoord = originOffsetZ + (D - 1 - u); // right
            if (u > 0 && u < uMax - 1 && Math.abs(specCoord) % step !== 0) continue;
            const cx = padLeft + u * tileSize + tileSize / 2;
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
            ctx.beginPath();
            ctx.moveTo(cx, groundY);
            ctx.lineTo(cx, groundY + 5);
            ctx.stroke();
            ctx.fillStyle = '#0f172a';
            ctx.fillText(String(specCoord), cx, groundY + 7);
        }
        // Y coordinate labels along left margin
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        const yStep = H_Y > 18 ? 2 : 1;
        for (let y = 0; y < H_Y; y++) {
            if (y > 0 && y < H_Y - 1 && y % yStep !== 0) continue;
            const cy = pad + (H_Y - 1 - y) * tileSize + tileSize / 2;
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
            ctx.beginPath();
            ctx.moveTo(padLeft - 5, cy);
            ctx.lineTo(padLeft, cy);
            ctx.stroke();
            ctx.fillStyle = '#0f172a';
            ctx.fillText(`y${y}`, padLeft - 7, cy);
        }
        ctx.restore();
    }

    return canvas;
}

function drawTexturedQuad(ctx, texCanvas, pts, shade = 1.0) {
    // Draw solid sampled color + texture detail via two triangles affine warp
    const w = texCanvas.width, h = texCanvas.height;
    const tCtx = texCanvas.getContext('2d');
    const data = tCtx.getImageData(0, 0, w, h).data;
    // Compute crisp average color and draw shaded quad with subtle pixel grid
    let r = 0, g = 0, b = 0, c = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 96) continue;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; c++;
    }
    if (c === 0) return;
    r = Math.round((r / c) * shade);
    g = Math.round((g / c) * shade);
    b = Math.round((b / c) * shade);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.lineTo(pts[3][0], pts[3][1]);
    ctx.closePath();
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.14)';
    ctx.lineWidth = 0.7;
    ctx.stroke();

    // Affine texture mapping for the quad (pts: top-left, top-right, bottom-right, bottom-left)
    ctx.clip();
    const [p0, p1, , p3] = pts;
    const m11 = (p1[0] - p0[0]) / w;
    const m12 = (p1[1] - p0[1]) / w;
    const m21 = (p3[0] - p0[0]) / h;
    const m22 = (p3[1] - p0[1]) / h;
    ctx.transform(m11, m12, m21, m22, p0[0], p0[1]);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(texCanvas, 0, 0);
    if (shade < 0.999) {
        ctx.fillStyle = `rgba(0,0,0,${(1 - shade).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
}

async function renderProjected3D(blueprint, { tileW = 18, pad = 28, groundPad = 1, rawProj, canvasDims }) {
    const texMap = await preloadBlueprintTextures(blueprint);
    const levels = blueprint.levels;
    const H_Y = levels.length;
    const D = levels[0].placement.length;
    const W = levels[0].placement[0].length;

    const { canvasW, canvasH, ox, oy } = canvasDims(W, D, H_Y, tileW, pad);
    const proj = (x, y, z) => {
        const [rx, ry] = rawProj(x, y, z, tileW);
        return [ox + rx, oy + ry];
    };

    const canvas = createCanvas(canvasW, canvasH);
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, canvasH);
    grad.addColorStop(0, '#c8dff5');
    grad.addColorStop(1, '#eaf3fb');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvasW, canvasH);

    const gPts = [
        proj(-groundPad, 0, -groundPad),
        proj(W + groundPad, 0, -groundPad),
        proj(W + groundPad, 0, D + groundPad),
        proj(-groundPad, 0, D + groundPad),
    ];
    ctx.beginPath();
    ctx.moveTo(gPts[0][0], gPts[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(gPts[i][0], gPts[i][1]);
    ctx.closePath();
    ctx.fillStyle = '#73ab52';
    ctx.fill();

    // Painter's order: back-to-front (z ascending, x ascending), bottom-to-top (y ascending)
    for (let y = 0; y < H_Y; y++) {
        for (let z = 0; z < D; z++) {
            for (let x = 0; x < W; x++) {
                const cell = levels[y].placement[z]?.[x];
                if (!cell || cell === 'air') continue;
                const { name } = parseBlockString(cell);
                const tex = texMap.get(name);
                if (!tex) continue;

                const states = parseStates(cell);
                const isTrapdoor = name.endsWith('_trapdoor') && states.open !== 'true';
                const isCarpet = name.endsWith('_carpet');
                const isHalf = name.endsWith('_slab') || name.endsWith('_stairs') || isTrapdoor || isCarpet;
                let y0 = y;
                let y1 = y + 1;
                if (name.endsWith('_slab')) {
                    y0 = states.type === 'top' ? y + 0.5 : y;
                    y1 = y0 + 0.5;
                } else if (name.endsWith('_stairs')) {
                    y1 = y + 0.65;
                } else if (isTrapdoor) {
                    y0 = states.half === 'top' ? y + 0.78 : y;
                    y1 = y0 + 0.22;
                } else if (isCarpet) {
                    y1 = y + 0.12;
                }

                const alpha = (name.includes('glass') || name === 'iron_bars') ? 0.72 : 1.0;
                ctx.save();
                ctx.globalAlpha = alpha;

                const above = levels[y + 1]?.placement[z]?.[x] || 'air';
                if (above === 'air' || isSemiTransparent(parseBlockString(above).name) || isHalf) {
                    drawTexturedQuad(ctx, tex, [
                        proj(x, y1, z),
                        proj(x + 1, y1, z),
                        proj(x + 1, y1, z + 1),
                        proj(x, y1, z + 1),
                    ], 1.0);
                }

                const southNbr = levels[y]?.placement[z + 1]?.[x] || 'air';
                if (southNbr === 'air' || isSemiTransparent(parseBlockString(southNbr).name) || isHalf) {
                    drawTexturedQuad(ctx, tex, [
                        proj(x, y1, z + 1),
                        proj(x + 1, y1, z + 1),
                        proj(x + 1, y0, z + 1),
                        proj(x, y0, z + 1),
                    ], 0.86);
                }

                const eastNbr = levels[y]?.placement[z]?.[x + 1] || 'air';
                if (eastNbr === 'air' || isSemiTransparent(parseBlockString(eastNbr).name) || isHalf) {
                    drawTexturedQuad(ctx, tex, [
                        proj(x + 1, y1, z + 1),
                        proj(x + 1, y1, z),
                        proj(x + 1, y0, z),
                        proj(x + 1, y0, z + 1),
                    ], 0.68);
                }

                ctx.restore();
            }
        }
    }

    return canvas;
}

/**
 * Render an isometric 3D view looking from South-East (+X, +Z) toward (-X, -Z),
 * so the South front facade faces bottom-left and the East side faces bottom-right.
 */
export async function renderIsometric(blueprint, { tileW = 18 } = {}) {
    return renderProjected3D(blueprint, {
        tileW,
        pad: 28,
        groundPad: 1,
        rawProj: (x, y, z, tw) => [(x - z) * tw, (x + z) * (tw * 0.5) - y * (tw * 1.05)],
        canvasDims: (W, D, H_Y, tw, pad) => {
            const hh = tw * 0.5;
            const vh = tw * 1.05;
            const minSX = -D * tw;
            const maxSX = W * tw;
            const minSY = -H_Y * vh - hh;
            const maxSY = (W + D) * hh + vh;
            return {
                canvasW: Math.ceil(maxSX - minSX + pad * 2),
                canvasH: Math.ceil(maxSY - minSY + pad * 2),
                ox: -minSX + pad,
                oy: -minSY + pad,
            };
        },
    });
}

/**
 * Render a front-elevated (~23° pitch, ~8° East azimuth) 3D view matching typical
 * elevated-front Minecraft screenshots, exposing roof depth, rear parapet turns,
 * and open grass behind shallow wings.
 */
export async function renderFrontElevated(blueprint, { tileW = 18 } = {}) {
    const rawProj = (x, y, z, tw) => [
        x * tw - z * (tw * 0.14),
        x * (tw * 0.06) + z * (tw * 0.42) - y * (tw * 0.92),
    ];
    return renderProjected3D(blueprint, {
        tileW,
        pad: 24,
        groundPad: 2,
        rawProj,
        canvasDims: (W, D, H_Y, tw, pad) => {
            const pts = [];
            for (const x of [0, W]) {
                for (const y of [0, H_Y]) {
                    for (const z of [0, D]) pts.push(rawProj(x, y, z, tw));
                }
            }
            for (const x of [-2, W + 2]) {
                for (const z of [-2, D + 2]) pts.push(rawProj(x, 0, z, tw));
            }
            const xs = pts.map((p) => p[0]);
            const ys = pts.map((p) => p[1]);
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            return {
                canvasW: Math.ceil(maxX - minX + pad * 2),
                canvasH: Math.ceil(maxY - minY + pad * 2),
                ox: -minX + pad,
                oy: -minY + pad,
            };
        },
    });
}

/**
 * Render a top-down (bird's-eye) footprint view showing exact 2D shape (L/U/T/towers),
 * height-shaded roof decks, and Spec X/Z coordinate rulers.
 */
export async function renderTopDown(
    blueprint,
    { tileSize = 18, pad = 24, showCoords = true, originOffsetX = 0, originOffsetZ = 0 } = {}
) {
    const texMap = await preloadBlueprintTextures(blueprint);
    const levels = blueprint.levels;
    const H_Y = levels.length;
    const D = levels[0].placement.length;
    const W = levels[0].placement[0].length;

    const padLeft = showCoords ? Math.max(pad, 30) : pad;
    const padBottom = showCoords ? Math.max(pad, 26) : pad;
    const canvasW = W * tileSize + padLeft + pad;
    const canvasH = D * tileSize + pad + padBottom;
    const canvas = createCanvas(canvasW, canvasH);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#6da34d';
    ctx.fillRect(0, 0, canvasW, canvasH);

    for (let z = 0; z < D; z++) {
        const py = pad + z * tileSize;
        for (let x = 0; x < W; x++) {
            const px = padLeft + x * tileSize;
            let topCell = 'air';
            let topY = -1;
            for (let y = H_Y - 1; y >= 0; y--) {
                const c = levels[y].placement[z]?.[x];
                if (c && c !== 'air') {
                    topCell = c;
                    topY = y;
                    break;
                }
            }
            if (topCell === 'air') {
                ctx.fillStyle = ((x + z) % 2 === 0) ? '#6da34d' : '#679c49';
                ctx.fillRect(px, py, tileSize, tileSize);
                continue;
            }
            const { name } = parseBlockString(topCell);
            const tex = texMap.get(name);
            const shade = Math.min(1.0, 0.72 + 0.28 * (topY / Math.max(1, H_Y - 1)));
            if (tex) {
                drawShadedTexture(ctx, tex, px, py, tileSize, tileSize, shade);
            } else {
                ctx.fillStyle = '#8b8f94';
                ctx.fillRect(px, py, tileSize, tileSize);
            }
            ctx.strokeStyle = 'rgba(0,0,0,0.12)';
            ctx.lineWidth = 0.6;
            ctx.strokeRect(px, py, tileSize, tileSize);
        }
    }

    if (showCoords) {
        ctx.save();
        ctx.font = 'bold 11px monospace';
        const stepX = W > 22 ? 2 : 1;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        for (let x = 0; x < W; x++) {
            const specX = originOffsetX + x;
            if (x > 0 && x < W - 1 && Math.abs(specX) % stepX !== 0) continue;
            const cx = padLeft + x * tileSize + tileSize / 2;
            ctx.fillStyle = '#0f172a';
            ctx.fillText(String(specX), cx, pad + D * tileSize + 6);
        }
        const stepZ = D > 18 ? 2 : 1;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let z = 0; z < D; z++) {
            const specZ = originOffsetZ + z;
            if (z > 0 && z < D - 1 && Math.abs(specZ) % stepZ !== 0) continue;
            const cy = pad + z * tileSize + tileSize / 2;
            ctx.fillStyle = '#0f172a';
            ctx.fillText(`z${specZ}`, padLeft - 6, cy);
        }
        ctx.restore();
    }

    return canvas;
}

/**
 * Render up to 2 interior floor-plan cutaway slices (at floorLevel + 1)
 * so the Grader can directly inspect rooms, partitions, stairs, and furnishings.
 */
export async function renderFloorPlan(
    blueprint,
    { floorLevels = [0], tileSize = 16, pad = 20, originOffsetX = 0, originOffsetZ = 0 } = {}
) {
    const texMap = await preloadBlueprintTextures(blueprint);
    const levels = blueprint.levels;
    const H_Y = levels.length;
    const D = levels[0].placement.length;
    const W = levels[0].placement[0].length;

    const slices = (Array.isArray(floorLevels) && floorLevels.length > 0 ? floorLevels : [0])
        .filter((fy) => fy >= 0 && fy + 1 < H_Y)
        .slice(0, 2);
    if (slices.length === 0) slices.push(0);

    const labelH = 22;
    const gap = 16;
    const sliceW = W * tileSize;
    const sliceH = D * tileSize;
    const canvasW = pad * 2 + slices.length * sliceW + (slices.length - 1) * gap;
    const canvasH = pad * 2 + labelH + sliceH;
    const canvas = createCanvas(canvasW, canvasH);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#1a1d24';
    ctx.fillRect(0, 0, canvasW, canvasH);

    slices.forEach((fy, idx) => {
        const ox = pad + idx * (sliceW + gap);
        const oy = pad + labelH;
        const sliceY = Math.min(H_Y - 1, fy + 1);
        const upperY = Math.min(H_Y - 1, fy + 2);

        ctx.fillStyle = '#e2e8f0';
        ctx.font = 'bold 12px monospace';
        ctx.fillText(`FLOOR ${idx + 1} (y=${sliceY})`, ox, pad + 15);

        for (let z = 0; z < D; z++) {
            const py = oy + z * tileSize;
            for (let x = 0; x < W; x++) {
                const px = ox + x * tileSize;
                const floorCell = levels[fy]?.placement[z]?.[x] || 'air';
                const objCell = levels[sliceY]?.placement[z]?.[x] || 'air';
                const hiCell = levels[upperY]?.placement[z]?.[x] || 'air';

                if (floorCell !== 'air') {
                    const fTex = texMap.get(parseBlockString(floorCell).name);
                    if (fTex) drawShadedTexture(ctx, fTex, px, py, tileSize, tileSize, 0.72);
                } else {
                    ctx.fillStyle = '#242933';
                    ctx.fillRect(px, py, tileSize, tileSize);
                }

                const drawCell = objCell !== 'air'
                    ? objCell
                    : ((hiCell !== 'air' && !hiCell.includes('planks') && !hiCell.includes('stone_bricks')) ? hiCell : 'air');
                if (drawCell !== 'air') {
                    const base = parseBlockString(drawCell).name;
                    const tex = texMap.get(base);
                    if (tex) {
                        drawShadedTexture(ctx, tex, px, py, tileSize, tileSize, 1.0);
                    } else {
                        ctx.fillStyle = '#d97706';
                        ctx.fillRect(px + 2, py + 2, tileSize - 4, tileSize - 4);
                    }
                    if (base.includes('door')) {
                        ctx.strokeStyle = '#fbbf24';
                        ctx.lineWidth = 1.5;
                        ctx.strokeRect(px + 1, py + 1, tileSize - 2, tileSize - 2);
                    } else if (base.endsWith('_stairs') || base === 'ladder') {
                        ctx.strokeStyle = '#38bdf8';
                        ctx.lineWidth = 1.5;
                        ctx.strokeRect(px + 1, py + 1, tileSize - 2, tileSize - 2);
                    }
                }
                ctx.strokeStyle = 'rgba(255,255,255,0.08)';
                ctx.lineWidth = 0.5;
                ctx.strokeRect(px, py, tileSize, tileSize);
            }
        }
    });

    return canvas;
}

function composePanelGrid(panels, { cols = 3, panelW = 420, panelH = 340, headerH = 30, gap = 12 } = {}) {
    const rows = Math.ceil(panels.length / cols);
    const compW = cols * panelW + (cols + 1) * gap;
    const compH = rows * (panelH + headerH) + (rows + 1) * gap;
    const comp = createCanvas(compW, compH);
    const ctx = comp.getContext('2d');

    ctx.fillStyle = '#1e2026';
    ctx.fillRect(0, 0, compW, compH);

    panels.forEach((p, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const px = gap + col * (panelW + gap);
        const py = gap + row * (panelH + headerH + gap);
        ctx.fillStyle = '#2d313a';
        ctx.fillRect(px, py, panelW, headerH);
        ctx.fillStyle = '#f1f5f9';
        ctx.font = 'bold 13px sans-serif';
        ctx.fillText(p.label, px + 10, py + 20);

        ctx.fillStyle = '#111317';
        ctx.fillRect(px, py + headerH, panelW, panelH);

        const scale = Math.min(panelW / p.img.width, panelH / p.img.height);
        const dw = Math.round(p.img.width * scale);
        const dh = Math.round(p.img.height * scale);
        const ox = px + Math.round((panelW - dw) / 2);
        const oy = py + headerH + Math.round((panelH - dh) / 2);
        ctx.drawImage(p.img, ox, oy, dw, dh);
    });

    return comp;
}

/**
 * Render 6-panel (2x3) greybox strip for Agent 1 Outline Gate:
 * Row 1: [Reference Photo] | [Outline Front-Elevated (~23°)] | [Outline 3D Iso (45°)]
 * Row 2: [Outline Top-Down] | [Outline Front (0° Ortho)] | [Upper Roofline Zoom (or Back)]
 */
export async function renderOutlineGateSuite(
    blueprint,
    refImageBufferOrPath,
    outDir,
    prefix = 'outline_v1',
    { bounds = null, rooflineBuffer = null, multiViewRefs = null } = {}
) {
    fs.mkdirSync(outDir, { recursive: true });
    const originOffsetX = Number.isFinite(bounds?.minX) ? bounds.minX : 0;
    const originOffsetZ = Number.isFinite(bounds?.minZ) ? bounds.minZ : 0;

    if (multiViewRefs && typeof multiViewRefs === 'object') {
        const sideView = multiViewRefs.right ? 'right' : 'left';
        const sideRefBuf = multiViewRefs[sideView] || multiViewRefs.left || multiViewRefs.right || refImageBufferOrPath;
        const fourthRefBuf = multiViewRefs.top || multiViewRefs.iso || refImageBufferOrPath;
        const fourthLabel = multiViewRefs.top ? 'REF TOP-DOWN' : 'REF 3D ISO';
        const [front, sideRen, back, top, refFront, refSide, refBack, refFourth] = await Promise.all([
            renderElevation(blueprint, 'front', { showCoords: true, originOffsetX, originOffsetZ }),
            renderElevation(blueprint, sideView, { showCoords: true, originOffsetX, originOffsetZ }),
            renderElevation(blueprint, 'back', { showCoords: true, originOffsetX, originOffsetZ }),
            renderTopDown(blueprint, { showCoords: true, originOffsetX, originOffsetZ }),
            loadImage(multiViewRefs.front || refImageBufferOrPath),
            loadImage(sideRefBuf),
            loadImage(multiViewRefs.back || refImageBufferOrPath),
            loadImage(fourthRefBuf),
        ]);

        const comparePath = `${outDir}/${prefix}.png`;
        const comp = composePanelGrid([
            { label: 'REF FRONT (SOUTH)', img: refFront },
            { label: sideView === 'right' ? 'REF RIGHT (EAST)' : 'REF LEFT (WEST)', img: refSide },
            { label: 'REF BACK (NORTH)', img: refBack },
            { label: fourthLabel, img: refFourth },
            { label: 'OUTLINE FRONT (X,Y)', img: front },
            { label: sideView === 'right' ? 'OUTLINE RIGHT (Z,Y)' : 'OUTLINE LEFT (Z,Y)', img: sideRen },
            { label: 'OUTLINE BACK (X,Y)', img: back },
            { label: 'OUTLINE TOP-DOWN (X,Z)', img: top },
        ], { cols: 4, panelW: 340, panelH: 320, headerH: 28, gap: 10 });

        fs.writeFileSync(comparePath, comp.toBuffer('image/png'));
        return {
            paths: { compare: comparePath },
            compareBuffer: comp.toBuffer('image/jpeg', { quality: 0.9 }),
        };
    }

    const [front, frontElev, iso, top, refImg, sixthImg] = await Promise.all([
        renderElevation(blueprint, 'front', { showCoords: true, originOffsetX }),
        renderFrontElevated(blueprint),
        renderIsometric(blueprint),
        renderTopDown(blueprint, { showCoords: true, originOffsetX, originOffsetZ }),
        loadImage(refImageBufferOrPath),
        rooflineBuffer ? loadImage(rooflineBuffer) : renderElevation(blueprint, 'back'),
    ]);

    const comparePath = `${outDir}/${prefix}.png`;
    const sixthLabel = rooflineBuffer ? 'UPPER ROOFLINE ZOOM (Y=42..100%)' : 'OUTLINE BACK (NORTH)';
    const comp = composePanelGrid([
        { label: 'REFERENCE PHOTO', img: refImg },
        { label: 'OUTLINE FRONT-ELEVATED (~23°)', img: frontElev },
        { label: 'OUTLINE 3D ISO (45°)', img: iso },
        { label: 'OUTLINE TOP-DOWN FOOTPRINT', img: top },
        { label: 'OUTLINE FRONT (0° ORTHO)', img: front },
        { label: sixthLabel, img: sixthImg },
    ], { cols: 3, panelW: 400, panelH: 340, headerH: 28, gap: 10 });

    fs.writeFileSync(comparePath, comp.toBuffer('image/png'));
    return {
        paths: { compare: comparePath },
        compareBuffer: comp.toBuffer('image/jpeg', { quality: 0.9 }),
    };
}

/**
 * Render all views and comparison composite(s):
 * - Single-view mode: 6-panel (2x3) compare_r*.png
 * - Multi-view mode: 8-panel (2x4) 4-face elevation comparison compare_r*.png + 6-panel (2x3) compare_r*_3d.png
 */
export async function renderBlueprintSuite(
    blueprint,
    refImageBufferOrPath,
    outDir,
    prefix = 'render_r1',
    { bounds = null, showFrontCoords = true, floorLevels = [0], multiViewRefs = null } = {}
) {
    fs.mkdirSync(outDir, { recursive: true });
    const originOffsetX = Number.isFinite(bounds?.minX) ? bounds.minX : 0;
    const originOffsetZ = Number.isFinite(bounds?.minZ) ? bounds.minZ : 0;
    const isMultiView = Boolean(multiViewRefs && typeof multiViewRefs === 'object');
    const showSideCoords = isMultiView ? true : false;

    const [front, back, left, right, iso, frontElev, top, floorplan, refImg] = await Promise.all([
        renderElevation(blueprint, 'front', { showCoords: showFrontCoords, originOffsetX, originOffsetZ }),
        renderElevation(blueprint, 'back', { showCoords: showSideCoords, originOffsetX, originOffsetZ }),
        renderElevation(blueprint, 'left', { showCoords: showSideCoords, originOffsetX, originOffsetZ }),
        renderElevation(blueprint, 'right', { showCoords: showSideCoords, originOffsetX, originOffsetZ }),
        renderIsometric(blueprint),
        isMultiView ? renderFrontElevated(blueprint) : Promise.resolve(null),
        renderTopDown(blueprint, { showCoords: showFrontCoords, originOffsetX, originOffsetZ }),
        renderFloorPlan(blueprint, { floorLevels, originOffsetX, originOffsetZ }),
        loadImage(refImageBufferOrPath),
    ]);

    const paths = {
        front: `${outDir}/${prefix}_front.png`,
        back: `${outDir}/${prefix}_back.png`,
        left: `${outDir}/${prefix}_left.png`,
        right: `${outDir}/${prefix}_right.png`,
        iso: `${outDir}/${prefix}_iso.png`,
        top: `${outDir}/${prefix}_top.png`,
        floorplan: `${outDir}/${prefix}_floorplan.png`,
        compare: `${outDir}/compare_${prefix.replace(/^render_/, '')}.png`,
        ...(isMultiView ? { compare3d: `${outDir}/compare_${prefix.replace(/^render_/, '')}_3d.png` } : {}),
    };

    fs.writeFileSync(paths.front, front.toBuffer('image/png'));
    fs.writeFileSync(paths.back, back.toBuffer('image/png'));
    fs.writeFileSync(paths.left, left.toBuffer('image/png'));
    fs.writeFileSync(paths.right, right.toBuffer('image/png'));
    fs.writeFileSync(paths.iso, iso.toBuffer('image/png'));
    fs.writeFileSync(paths.top, top.toBuffer('image/png'));
    fs.writeFileSync(paths.floorplan, floorplan.toBuffer('image/png'));

    if (isMultiView) {
        const [refFront, refBack, refLeft, refRight, refIso, refTop] = await Promise.all([
            multiViewRefs.front ? loadImage(multiViewRefs.front) : Promise.resolve(refImg),
            multiViewRefs.back ? loadImage(multiViewRefs.back) : Promise.resolve(refImg),
            multiViewRefs.left ? loadImage(multiViewRefs.left) : Promise.resolve(refImg),
            multiViewRefs.right ? loadImage(multiViewRefs.right) : Promise.resolve(refImg),
            multiViewRefs.iso ? loadImage(multiViewRefs.iso) : Promise.resolve(refImg),
            multiViewRefs.top ? loadImage(multiViewRefs.top) : Promise.resolve(refImg),
        ]);

        const compFaces = composePanelGrid([
            { label: 'REF FRONT (SOUTH)', img: refFront },
            { label: 'REF BACK (NORTH)', img: refBack },
            { label: 'REF LEFT (WEST)', img: refLeft },
            { label: 'REF RIGHT (EAST)', img: refRight },
            { label: 'MC FRONT (X,Y)', img: front },
            { label: 'MC BACK (X,Y)', img: back },
            { label: 'MC LEFT (Z,Y)', img: left },
            { label: 'MC RIGHT (Z,Y)', img: right },
        ], { cols: 4, panelW: 360, panelH: 340, headerH: 28, gap: 10 });

        const comp3d = composePanelGrid([
            { label: 'REF 3D ISO', img: refIso },
            { label: 'MC 3D ISO', img: iso },
            { label: multiViewRefs.top ? 'REF TOP-DOWN' : 'REF FRONT', img: multiViewRefs.top ? refTop : refFront },
            { label: 'MC TOP-DOWN (X,Z)', img: top },
            { label: 'MC FRONT-ELEVATED', img: frontElev },
            { label: 'INTERIOR FLOOR PLAN', img: floorplan },
        ], { cols: 3, panelW: 420, panelH: 340, headerH: 30, gap: 12 });

        fs.writeFileSync(paths.compare, compFaces.toBuffer('image/png'));
        fs.writeFileSync(paths.compare3d, comp3d.toBuffer('image/png'));

        return {
            paths,
            compareBuffer: compFaces.toBuffer('image/jpeg', { quality: 0.9 }),
            compare3dBuffer: comp3d.toBuffer('image/jpeg', { quality: 0.9 }),
        };
    }

    const comp = composePanelGrid([
        { label: 'REFERENCE PHOTO', img: refImg },
        { label: 'MINECRAFT FRONT (SOUTH)', img: front },
        { label: 'MINECRAFT 3D ISO', img: iso },
        { label: 'TOP-DOWN FOOTPRINT', img: top },
        { label: 'MINECRAFT BACK (NORTH)', img: back },
        { label: 'INTERIOR FLOOR PLAN', img: floorplan },
    ], { cols: 3, panelW: 420, panelH: 340, headerH: 30, gap: 12 });

    const compareBuf = comp.toBuffer('image/png');
    fs.writeFileSync(paths.compare, compareBuf);

    return { paths, compareBuffer: comp.toBuffer('image/jpeg', { quality: 0.9 }), compare3dBuffer: null };
}

/**
 * Render 3 high-resolution 2x2 per-face comparison strips (`fb`, `lr`, `3d`)
 * plus standard `compare_*.png` / `compare_*_3d.png` receipts for P11 direct voxel refinement.
 */
export async function renderVoxelComparisonStrips(
    blueprint,
    multiViewRefs,
    outDir,
    prefix = 'voxel_r1',
    { bounds = null } = {}
) {
    fs.mkdirSync(outDir, { recursive: true });
    const tag = prefix.replace(/^(?:voxel|render)_/, '');
    const originOffsetX = Number.isFinite(bounds?.minX) ? bounds.minX : 0;
    const originOffsetZ = Number.isFinite(bounds?.minZ) ? bounds.minZ : 0;
    const refs = multiViewRefs || {};
    const fallbackRef = refs.front || refs.iso || Object.values(refs)[0];

    const [front, back, left, right, iso, frontElev, top, floorplan, refFront, refBack, refLeft, refRight, refIso, refTop] = await Promise.all([
        renderElevation(blueprint, 'front', { showCoords: true, showGridLines: true, originOffsetX, originOffsetZ }),
        renderElevation(blueprint, 'back', { showCoords: true, showGridLines: true, originOffsetX, originOffsetZ }),
        renderElevation(blueprint, 'left', { showCoords: true, showGridLines: true, originOffsetX, originOffsetZ }),
        renderElevation(blueprint, 'right', { showCoords: true, showGridLines: true, originOffsetX, originOffsetZ }),
        renderIsometric(blueprint),
        renderFrontElevated(blueprint),
        renderTopDown(blueprint, { showCoords: true, originOffsetX, originOffsetZ }),
        renderFloorPlan(blueprint, { floorLevels: [0], originOffsetX, originOffsetZ }),
        loadImage(refs.front || fallbackRef),
        loadImage(refs.back || fallbackRef),
        loadImage(refs.left || fallbackRef),
        loadImage(refs.right || fallbackRef),
        loadImage(refs.iso || fallbackRef),
        loadImage(refs.top || fallbackRef),
    ]);

    const paths = {
        front: `${outDir}/${prefix}_front.png`,
        back: `${outDir}/${prefix}_back.png`,
        left: `${outDir}/${prefix}_left.png`,
        right: `${outDir}/${prefix}_right.png`,
        iso: `${outDir}/${prefix}_iso.png`,
        top: `${outDir}/${prefix}_top.png`,
        floorplan: `${outDir}/${prefix}_floorplan.png`,
        fb: `${outDir}/voxel_cmp_${tag}_fb.png`,
        lr: `${outDir}/voxel_cmp_${tag}_lr.png`,
        isoTop: `${outDir}/voxel_cmp_${tag}_3d.png`,
        compare: `${outDir}/compare_${tag}.png`,
        compare3d: `${outDir}/compare_${tag}_3d.png`,
    };

    fs.writeFileSync(paths.front, front.toBuffer('image/png'));
    fs.writeFileSync(paths.back, back.toBuffer('image/png'));
    fs.writeFileSync(paths.left, left.toBuffer('image/png'));
    fs.writeFileSync(paths.right, right.toBuffer('image/png'));
    fs.writeFileSync(paths.iso, iso.toBuffer('image/png'));
    fs.writeFileSync(paths.top, top.toBuffer('image/png'));
    fs.writeFileSync(paths.floorplan, floorplan.toBuffer('image/png'));

    const stripOpts = { cols: 2, panelW: 520, panelH: 520, headerH: 28, gap: 10 };
    const fbCanvas = composePanelGrid([
        { label: 'REF FRONT (SOUTH)', img: refFront },
        { label: 'MC FRONT (X,Y)', img: front },
        { label: 'REF BACK (NORTH)', img: refBack },
        { label: 'MC BACK (X,Y)', img: back },
    ], stripOpts);

    const lrCanvas = composePanelGrid([
        { label: 'REF LEFT (WEST)', img: refLeft },
        { label: 'MC LEFT (Z,Y)', img: left },
        { label: 'REF RIGHT (EAST)', img: refRight },
        { label: 'MC RIGHT (Z,Y)', img: right },
    ], stripOpts);

    const isoTopCanvas = composePanelGrid([
        { label: 'REF 3D ISO', img: refIso },
        { label: 'MC 3D ISO', img: iso },
        { label: refs.top ? 'REF TOP-DOWN' : 'REF FRONT', img: refs.top ? refTop : refFront },
        { label: 'MC TOP-DOWN (X,Z)', img: top },
    ], stripOpts);

    const compFaces = composePanelGrid([
        { label: 'REF FRONT (SOUTH)', img: refFront },
        { label: 'REF BACK (NORTH)', img: refBack },
        { label: 'REF LEFT (WEST)', img: refLeft },
        { label: 'REF RIGHT (EAST)', img: refRight },
        { label: 'MC FRONT (X,Y)', img: front },
        { label: 'MC BACK (X,Y)', img: back },
        { label: 'MC LEFT (Z,Y)', img: left },
        { label: 'MC RIGHT (Z,Y)', img: right },
    ], { cols: 4, panelW: 360, panelH: 340, headerH: 28, gap: 10 });

    const comp3d = composePanelGrid([
        { label: 'REF 3D ISO', img: refIso },
        { label: 'MC 3D ISO', img: iso },
        { label: refs.top ? 'REF TOP-DOWN' : 'REF FRONT', img: refs.top ? refTop : refFront },
        { label: 'MC TOP-DOWN (X,Z)', img: top },
        { label: 'MC FRONT-ELEVATED', img: frontElev },
        { label: 'INTERIOR FLOOR PLAN', img: floorplan },
    ], { cols: 3, panelW: 420, panelH: 340, headerH: 30, gap: 12 });

    fs.writeFileSync(paths.fb, fbCanvas.toBuffer('image/png'));
    fs.writeFileSync(paths.lr, lrCanvas.toBuffer('image/png'));
    fs.writeFileSync(paths.isoTop, isoTopCanvas.toBuffer('image/png'));
    fs.writeFileSync(paths.compare, compFaces.toBuffer('image/png'));
    fs.writeFileSync(paths.compare3d, comp3d.toBuffer('image/png'));

    return {
        paths,
        fbBuffer: fbCanvas.toBuffer('image/jpeg', { quality: 0.93 }),
        lrBuffer: lrCanvas.toBuffer('image/jpeg', { quality: 0.93 }),
        isoTopBuffer: isoTopCanvas.toBuffer('image/jpeg', { quality: 0.93 }),
        compareBuffer: compFaces.toBuffer('image/jpeg', { quality: 0.9 }),
        compare3dBuffer: comp3d.toBuffer('image/jpeg', { quality: 0.9 }),
    };
}
