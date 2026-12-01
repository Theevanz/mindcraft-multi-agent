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

    drawShadedTexture(ctx, tex, px, py, tile, tile, shade);
}

/**
 * Render an orthographic elevation ('front' | 'back' | 'left' | 'right').
 */
export async function renderElevation(blueprint, view = 'front', { tileSize = 24, pad = 24 } = {}) {
    const texMap = await preloadBlueprintTextures(blueprint);
    const levels = blueprint.levels;
    const H_Y = levels.length;
    const D = levels[0].placement.length;
    const W = levels[0].placement[0].length;

    const uMax = (view === 'front' || view === 'back') ? W : D;
    const depthMax = (view === 'front' || view === 'back') ? D : W;

    const canvasW = uMax * tileSize + pad * 2;
    const canvasH = H_Y * tileSize + pad * 2 + tileSize; // +1 tile grass floor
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
            const px = pad + u * tileSize;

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

/**
 * Render an isometric 3D view looking from South-East (+X, +Z) toward (-X, -Z),
 * so the South front facade faces bottom-left and the East side faces bottom-right.
 */
export async function renderIsometric(blueprint, { tileW = 18 } = {}) {
    const texMap = await preloadBlueprintTextures(blueprint);
    const levels = blueprint.levels;
    const H_Y = levels.length;
    const D = levels[0].placement.length;
    const W = levels[0].placement[0].length;

    const hw = tileW;
    const hh = tileW * 0.5;
    const vh = tileW * 1.05;

    // Project (x, y, z) where +x goes up-right, +z goes down-right?
    // To put Front (+z) on bottom-left and East (+x) on bottom-right:
    // screenX = (x - z) * hw  -> Wait: +x right, +z left => East (+x) on right, Front (+z) on left!
    // Let's check: Front face (z=D-1) spans x=0..W-1 -> moves from bottom-left toward bottom-right?
    // Wait: if screenX = (x + z)? No: standard iso:
    // +x goes down-right: (+hw, +hh)
    // +z goes down-left:  (-hw, +hh)
    // Then South (z=D-1, facing +z) is the bottom-left edge, East (x=W-1, facing +x) is the bottom-right edge!
    // Verify: corner (0,0) is top; (W-1, 0) is right; (0, D-1) is left; (W-1, D-1) is bottom-center!
    // South wall (z=D-1, x=0..W-1) goes from left to bottom-center (bottom-left facade)!
    // East wall (x=W-1, z=0..D-1) goes from right to bottom-center (bottom-right side)!
    const minSX = -(D) * hw;
    const maxSX = (W) * hw;
    const minSY = -H_Y * vh - hh;
    const maxSY = (W + D) * hh + vh;

    const pad = 28;
    const canvasW = Math.ceil(maxSX - minSX + pad * 2);
    const canvasH = Math.ceil(maxSY - minSY + pad * 2);
    const ox = -minSX + pad;
    const oy = -minSY + pad;

    const proj = (x, y, z) => [
        ox + (x - z) * hw,
        oy + (x + z) * hh - y * vh,
    ];

    const canvas = createCanvas(canvasW, canvasH);
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, canvasH);
    grad.addColorStop(0, '#c8dff5');
    grad.addColorStop(1, '#eaf3fb');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvasW, canvasH);

    // Subtle ground diamond footprint
    const gPts = [proj(-1, 0, -1), proj(W + 1, 0, -1), proj(W + 1, 0, D + 1), proj(-1, 0, D + 1)];
    ctx.beginPath();
    ctx.moveTo(gPts[0][0], gPts[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(gPts[i][0], gPts[i][1]);
    ctx.closePath();
    ctx.fillStyle = '#73ab52';
    ctx.fill();

    // Painter's order: back-to-front (x+z ascending), bottom-to-top (y ascending)
    for (let y = 0; y < H_Y; y++) {
        for (let s = 0; s <= (W - 1) + (D - 1); s++) {
            for (let x = 0; x < W; x++) {
                const z = s - x;
                if (z < 0 || z >= D) continue;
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

                // Top face (visible if block above is air or non-opaque)
                const above = levels[y + 1]?.placement[z]?.[x] || 'air';
                if (above === 'air' || isSemiTransparent(parseBlockString(above).name) || isHalf) {
                    drawTexturedQuad(ctx, tex, [
                        proj(x, y1, z),
                        proj(x + 1, y1, z),
                        proj(x + 1, y1, z + 1),
                        proj(x, y1, z + 1),
                    ], 1.0);
                }

                // South/front face (+z)
                const southNbr = levels[y]?.placement[z + 1]?.[x] || 'air';
                if (southNbr === 'air' || isSemiTransparent(parseBlockString(southNbr).name) || isHalf) {
                    drawTexturedQuad(ctx, tex, [
                        proj(x, y1, z + 1),
                        proj(x + 1, y1, z + 1),
                        proj(x + 1, y0, z + 1),
                        proj(x, y0, z + 1),
                    ], 0.85);
                }

                // East/right face (+x)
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
 * Render all views and a 4-panel comparison strip:
 * [Reference Photo] | [Rendered Front] | [Rendered Isometric] | [Rendered Back]
 */
export async function renderBlueprintSuite(blueprint, refImageBufferOrPath, outDir, prefix = 'render_r1') {
    fs.mkdirSync(outDir, { recursive: true });
    const [front, back, left, right, iso, refImg] = await Promise.all([
        renderElevation(blueprint, 'front'),
        renderElevation(blueprint, 'back'),
        renderElevation(blueprint, 'left'),
        renderElevation(blueprint, 'right'),
        renderIsometric(blueprint),
        loadImage(refImageBufferOrPath),
    ]);

    const paths = {
        front: `${outDir}/${prefix}_front.png`,
        back: `${outDir}/${prefix}_back.png`,
        left: `${outDir}/${prefix}_left.png`,
        right: `${outDir}/${prefix}_right.png`,
        iso: `${outDir}/${prefix}_iso.png`,
        compare: `${outDir}/compare_${prefix.replace(/^render_/, '')}.png`,
    };

    fs.writeFileSync(paths.front, front.toBuffer('image/png'));
    fs.writeFileSync(paths.back, back.toBuffer('image/png'));
    fs.writeFileSync(paths.left, left.toBuffer('image/png'));
    fs.writeFileSync(paths.right, right.toBuffer('image/png'));
    fs.writeFileSync(paths.iso, iso.toBuffer('image/png'));

    // Build 4-panel comparison strip
    const panels = [
        { label: 'REFERENCE PHOTO', img: refImg },
        { label: 'MINECRAFT FRONT (SOUTH)', img: front },
        { label: 'MINECRAFT 3D ISO', img: iso },
        { label: 'MINECRAFT BACK (NORTH)', img: back },
    ];
    const panelW = 440;
    const panelH = 400;
    const headerH = 32;
    const gap = 12;
    const compW = panels.length * panelW + (panels.length + 1) * gap;
    const compH = panelH + headerH + gap * 2;
    const comp = createCanvas(compW, compH);
    const ctx = comp.getContext('2d');

    ctx.fillStyle = '#1e2026';
    ctx.fillRect(0, 0, compW, compH);

    panels.forEach((p, idx) => {
        const px = gap + idx * (panelW + gap);
        const py = gap;
        ctx.fillStyle = '#2d313a';
        ctx.fillRect(px, py, panelW, headerH);
        ctx.fillStyle = '#f1f5f9';
        ctx.font = 'bold 14px sans-serif';
        ctx.fillText(p.label, px + 10, py + 21);

        ctx.fillStyle = '#111317';
        ctx.fillRect(px, py + headerH, panelW, panelH);

        const scale = Math.min(panelW / p.img.width, panelH / p.img.height);
        const dw = Math.round(p.img.width * scale);
        const dh = Math.round(p.img.height * scale);
        const ox = px + Math.round((panelW - dw) / 2);
        const oy = py + headerH + Math.round((panelH - dh) / 2);
        ctx.drawImage(p.img, ox, oy, dw, dh);
    });

    const compareBuf = comp.toBuffer('image/png');
    fs.writeFileSync(paths.compare, compareBuf);

    return { paths, compareBuffer: comp.toBuffer('image/jpeg', { quality: 0.9 }) };
}
