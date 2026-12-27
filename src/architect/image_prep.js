/**
 * Deterministic Image Preprocessing for Multi-Agent Architect:
 * 1. Loads and normalizes reference image (local path or HTTP URL).
 * 2. Detects the primary foreground building via border-flood background masking
 *    + connected-component filtering (drops logos, "No Shaders" text, carousel arrows).
 * 3. Produces:
 *    - originalBuffer: clean resized reference JPEG (maxSide 1024)
 *    - croppedBuffer: tight high-res building crop JPEG (+padding)
 *    - gridBuffer: cropped building with external 0..100% X (L->R) & Y (bottom->top)
 *      measurement rulers and faint 10% gridlines for Agent 1 (Dimensions).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createCanvas, loadImage } from 'canvas';
import { rgbToLab, labDistance } from './texture_resolver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const EXP_ROOT = path.join(REPO_ROOT, 'experiments/proxy-building-generation');

export const CANONICAL_VIEWS = ['front', 'back', 'left', 'right', 'iso', 'top'];

function resolveLocalPath(inputPath) {
    let abs = path.isAbsolute(inputPath) ? inputPath : path.resolve(REPO_ROOT, inputPath);
    if (!fs.existsSync(abs)) {
        const expFallback = path.resolve(EXP_ROOT, inputPath);
        if (fs.existsSync(expFallback)) abs = expFallback;
    }
    return abs;
}

export function resolveReferenceInputs(input) {
    if (Buffer.isBuffer(input) || /^https?:\/\//i.test(String(input || ''))) {
        return { mode: 'single', label: 'reference.png', primaryPath: input, views: {} };
    }
    const abs = resolveLocalPath(String(input || ''));
    if (!fs.existsSync(abs)) {
        throw new Error(`Image or build directory not found: "${input}" (resolved to ${abs})`);
    }
    if (!fs.statSync(abs).isDirectory()) {
        return { mode: 'single', label: path.basename(abs), primaryPath: abs, views: { front: abs } };
    }

    const entries = fs.readdirSync(abs).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort();
    if (entries.length === 0) {
        throw new Error(`No image files (.png/.jpg/.jpeg/.webp) found in directory: ${abs}`);
    }

    const matchers = [
        ['front', /^front$/i],
        ['back', /^back$/i],
        ['left', /^left$/i],
        ['right', /^right$/i],
        ['iso', /^(iso|iso_front|iso_front_right|3d|image)$/i],
        ['top', /^(top|top_down|topdown|roof)$/i],
    ];
    const views = {};
    let firstFile = null;
    for (const file of entries) {
        const full = path.join(abs, file);
        if (!fs.statSync(full).isFile()) continue;
        if (!firstFile) firstFile = full;
        const base = path.basename(file, path.extname(file)).trim();
        for (const [viewKey, re] of matchers) {
            if (re.test(base) && !views[viewKey]) {
                views[viewKey] = full;
                break;
            }
        }
    }
    const primaryPath = views.front || views.iso || firstFile;
    if (!primaryPath) {
        throw new Error(`No readable image files found in directory: ${abs}`);
    }
    if (Object.keys(views).length === 0) {
        views.front = primaryPath;
    }
    return {
        mode: Object.keys(views).length >= 2 ? 'multiview' : 'single',
        dirPath: abs,
        label: path.basename(abs),
        primaryPath,
        views,
    };
}

export async function loadReferenceImageRaw(imagePath) {
    if (Buffer.isBuffer(imagePath)) return imagePath;
    if (/^https?:\/\//i.test(imagePath)) {
        const res = await fetch(imagePath);
        if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
    }
    const abs = resolveLocalPath(imagePath);
    if (!fs.existsSync(abs)) {
        throw new Error(`Image not found: "${imagePath}" (resolved to ${abs})`);
    }
    return fs.readFileSync(abs);
}

/**
 * Detect foreground building bounding box on an HTML/node-canvas Image.
 * Uses border Lab clustering + edge flood-fill + connected-component pruning
 * so disconnected watermarks/text/arrows are excluded from the crop.
 */
export function detectForegroundBoundingBox(img, { padRatio = 0.08 } = {}) {
    const workMax = 160;
    const scale = Math.min(1, workMax / Math.max(img.width, img.height));
    const w = Math.max(24, Math.round(img.width * scale));
    const h = Math.max(24, Math.round(img.height * scale));

    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;

    const total = w * h;
    const labs = new Array(total);
    const alpha = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
        const o = i * 4;
        alpha[i] = data[o + 3];
        labs[i] = rgbToLab(data[o], data[o + 1], data[o + 2]);
    }

    // Collect outer perimeter seeds (top/bottom/left/right + 5% inset to bypass borders)
    const borderSeeds = [];
    const yInsets = [0, 1, Math.floor(h * 0.05), h - 1, h - 2, h - 1 - Math.floor(h * 0.05)];
    const xInsets = [0, 1, Math.floor(w * 0.05), w - 1, w - 2, w - 1 - Math.floor(w * 0.05)];
    for (const y of yInsets) {
        if (y >= 0 && y < h) for (let x = 0; x < w; x++) borderSeeds.push(y * w + x);
    }
    for (const x of xInsets) {
        if (x >= 0 && x < w) for (let y = 0; y < h; y++) borderSeeds.push(y * w + x);
    }

    const buckets = new Map();
    for (const idx of borderSeeds) {
        if (alpha[idx] < 128) continue;
        const l = labs[idx];
        const key = `${Math.round(l[0] / 8)},${Math.round(l[1] / 8)},${Math.round(l[2] / 8)}`;
        const entry = buckets.get(key) || { count: 0, labSum: [0, 0, 0] };
        entry.count++;
        entry.labSum[0] += l[0];
        entry.labSum[1] += l[1];
        entry.labSum[2] += l[2];
        buckets.set(key, entry);
    }
    const bgLabs = [...buckets.values()]
        .sort((a, b) => b.count - a.count)
        .filter((e) => e.count >= borderSeeds.length * 0.06)
        .slice(0, 5)
        .map((e) => [e.labSum[0] / e.count, e.labSum[1] / e.count, e.labSum[2] / e.count]);

    // Compute local pixel gradient so smooth backgrounds flood-fill while
    // textured grey roof/stone bricks that share a similar mean color stop the flood.
    const grad = new Float32Array(total);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const c = labs[idx];
            let maxD = 0;
            if (x > 0) maxD = Math.max(maxD, labDistance(c, labs[idx - 1]));
            if (x < w - 1) maxD = Math.max(maxD, labDistance(c, labs[idx + 1]));
            if (y > 0) maxD = Math.max(maxD, labDistance(c, labs[idx - w]));
            if (y < h - 1) maxD = Math.max(maxD, labDistance(c, labs[idx + w]));
            grad[idx] = maxD;
        }
    }

    const bgMask = new Uint8Array(total);
    if (bgLabs.length > 0) {
        const isBg = (idx) => {
            if (alpha[idx] < 128) return true;
            if (grad[idx] > 10.5) return false;
            return bgLabs.some((bl) => labDistance(labs[idx], bl) <= 11.5);
        };
        const queue = [];
        for (const idx of borderSeeds) {
            if (!bgMask[idx] && isBg(idx)) {
                bgMask[idx] = 1;
                queue.push(idx);
            }
        }
        while (queue.length > 0) {
            const idx = queue.pop();
            const x = idx % w;
            const y = Math.floor(idx / w);
            if (x > 0 && !bgMask[idx - 1] && isBg(idx - 1)) { bgMask[idx - 1] = 1; queue.push(idx - 1); }
            if (x < w - 1 && !bgMask[idx + 1] && isBg(idx + 1)) { bgMask[idx + 1] = 1; queue.push(idx + 1); }
            if (y > 0 && !bgMask[idx - w] && isBg(idx - w)) { bgMask[idx - w] = 1; queue.push(idx - w); }
            if (y < h - 1 && !bgMask[idx + w] && isBg(idx + w)) { bgMask[idx + w] = 1; queue.push(idx + w); }
        }
        // Also mask 1-2px outer frame borders (e.g., thin white screenshot borders)
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2) bgMask[y * w + x] = 1;
            }
        }
    }

    // Connected components on foreground pixels (8-connected so thin fences/torches stay attached)
    const compId = new Int32Array(total).fill(-1);
    const comps = [];
    for (let i = 0; i < total; i++) {
        if (bgMask[i] || alpha[i] < 128 || compId[i] !== -1) continue;
        const id = comps.length;
        let minX = w, maxX = 0, minY = h, maxY = 0, area = 0;
        const q = [i];
        compId[i] = id;
        while (q.length > 0) {
            const cur = q.pop();
            const cx = cur % w;
            const cy = Math.floor(cur / w);
            area++;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;
            for (let dy = -1; dy <= 1; dy++) {
                const ny = cy + dy;
                if (ny < 0 || ny >= h) continue;
                for (let dx = -1; dx <= 1; dx++) {
                    if (dx === 0 && dy === 0) continue;
                    const nx = cx + dx;
                    if (nx < 0 || nx >= w) continue;
                    const ni = ny * w + nx;
                    if (!bgMask[ni] && alpha[ni] >= 128 && compId[ni] === -1) {
                        compId[ni] = id;
                        q.push(ni);
                    }
                }
            }
        }
        comps.push({ id, area, minX, maxX, minY, maxY });
    }

    if (comps.length === 0) {
        return {
            x: 0, y: 0, width: img.width, height: img.height,
            origWidth: img.width, origHeight: img.height, coveragePct: 100, cropped: false,
        };
    }

    // Primary building component: prefer large components closest to image center
    comps.sort((a, b) => {
        const aTouchesBottomStrip = a.minY > h * 0.82 ? 0.35 : 1.0;
        const bTouchesBottomStrip = b.minY > h * 0.82 ? 0.35 : 1.0;
        return (b.area * bTouchesBottomStrip) - (a.area * aTouchesBottomStrip);
    });

    const primary = comps[0];
    let minX = primary.minX;
    let maxX = primary.maxX;
    let minY = primary.minY;
    let maxY = primary.maxY;

    // Merge nearby non-edge architectural pieces (e.g. detached bushes/paths/chimney tips)
    // while ignoring distant text/logos/carousel icons
    const proxX = Math.max(4, Math.round((maxX - minX + 1) * 0.12));
    const proxY = Math.max(4, Math.round((maxY - minY + 1) * 0.10));
    for (let i = 1; i < comps.length; i++) {
        const c = comps[i];
        if (c.area < Math.max(6, primary.area * 0.004)) continue;
        // Skip small UI icons hugging the left/right edges or bottom caption area
        const touchesEdge = c.minX <= 2 || c.maxX >= w - 3 || c.maxY >= h - 3;
        if (touchesEdge && c.area < primary.area * 0.08) continue;
        const nearX = c.maxX >= minX - proxX && c.minX <= maxX + proxX;
        const nearY = c.maxY >= minY - proxY && c.minY <= maxY + proxY;
        if (nearX && nearY) {
            if (c.minX < minX) minX = c.minX;
            if (c.maxX > maxX) maxX = c.maxX;
            if (c.minY < minY) minY = c.minY;
            if (c.maxY > maxY) maxY = c.maxY;
        }
    }

    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    const coveragePct = Number((((boxW * boxH) / total) * 100).toFixed(1));

    // Safety fallback if detection collapsed to a tiny patch
    if (coveragePct < 5) {
        return {
            x: 0, y: 0, width: img.width, height: img.height,
            origWidth: img.width, origHeight: img.height, coveragePct: 100, cropped: false,
        };
    }

    const invScale = 1 / scale;
    const rawX = Math.floor(minX * invScale);
    const rawY = Math.floor(minY * invScale);
    const rawW = Math.ceil(boxW * invScale);
    const rawH = Math.ceil(boxH * invScale);

    const padX = Math.round(rawW * padRatio);
    const padY = Math.round(rawH * padRatio);

    const cx0 = Math.max(0, rawX - padX);
    const cy0 = Math.max(0, rawY - padY);
    const cx1 = Math.min(img.width, rawX + rawW + padX);
    const cy1 = Math.min(img.height, rawY + rawH + padY);
    const cw = Math.max(16, cx1 - cx0);
    const ch = Math.max(16, cy1 - cy0);

    return {
        x: cx0,
        y: cy0,
        width: cw,
        height: ch,
        origWidth: img.width,
        origHeight: img.height,
        coveragePct,
        cropped: cw < img.width * 0.94 || ch < img.height * 0.94,
    };
}

function renderGriddedCanvas(croppedCanvas, {
    srcY = 0,
    srcH = croppedCanvas.height,
    destW = croppedCanvas.width,
    destH = croppedCanvas.height,
    yMinPct = 0,
    headerText = 'MEASUREMENT GRID: X = 0..100% (West->East), Y = 0..100% (Ground->Top)',
    marginL = 38,
    marginR = 16,
    marginT = 26,
    marginB = 30,
    extraMajorYs = [],
} = {}) {
    const outW = destW + marginL + marginR;
    const outH = destH + marginT + marginB;
    const canvas = createCanvas(outW, outH);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#181b22';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(croppedCanvas, 0, srcY, croppedCanvas.width, srcH, marginL, marginT, destW, destH);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText(headerText, marginL, 17);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.lineWidth = 1;
    ctx.strokeRect(marginL, marginT, destW, destH);

    ctx.font = '11px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    for (let pct = 0; pct <= 100; pct += 5) {
        const x = Math.round(marginL + (pct / 100) * destW);
        const isMajor = pct % 10 === 0;
        if (isMajor && pct > 0 && pct < 100) {
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x + 0.5, marginT);
            ctx.lineTo(x + 0.5, marginT + destH);
            ctx.stroke();
            ctx.restore();
        }
        ctx.strokeStyle = isMajor ? '#38bdf8' : '#64748b';
        ctx.beginPath();
        ctx.moveTo(x + 0.5, marginT + destH);
        ctx.lineTo(x + 0.5, marginT + destH + (isMajor ? 7 : 4));
        ctx.stroke();
        if (isMajor) {
            ctx.fillStyle = '#e2e8f0';
            ctx.fillText(`${pct}`, x, marginT + destH + 9);
        }
    }

    const majorExtras = new Set(extraMajorYs);
    const ySpan = Math.max(1, 100 - yMinPct);
    const yStartPct = Math.ceil(yMinPct / 5) * 5;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let pct = yStartPct; pct <= 100; pct += 5) {
        const y = Math.round(marginT + ((100 - pct) / ySpan) * destH);
        const isMajor = pct % 10 === 0 || majorExtras.has(pct);
        if (isMajor && pct > yMinPct && pct < 100) {
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(marginL, y + 0.5);
            ctx.lineTo(marginL + destW, y + 0.5);
            ctx.stroke();
            ctx.restore();
        }
        ctx.strokeStyle = isMajor ? '#facc15' : '#64748b';
        ctx.beginPath();
        ctx.moveTo(marginL - (isMajor ? 7 : 4), y + 0.5);
        ctx.lineTo(marginL, y + 0.5);
        ctx.stroke();
        if (isMajor) {
            ctx.fillStyle = '#e2e8f0';
            ctx.fillText(`${pct}`, marginL - 9, y);
        }
    }

    return canvas;
}

/**
 * Draw external 0..100% X (left->right) and Y (bottom->top, matching Minecraft Y-up)
 * measurement rulers + faint 10% gridlines over a cropped building canvas.
 */
export function renderMeasurementGrid(
    croppedCanvas,
    { headerText = 'MEASUREMENT GRID: X = 0..100% (West->East), Y = 0..100% (Ground->Top)' } = {}
) {
    return renderGriddedCanvas(croppedCanvas, {
        yMinPct: 0,
        headerText,
        marginL: 38,
        marginR: 16,
        marginT: 26,
        marginB: 30,
    });
}

/**
 * Zoomed upper roofline & depth inspection grid covering Y = yMinPct..100%
 * to reveal shallow roof decks, rear edges, inner 90° turns, and gable peaks.
 */
export function renderRooflineZoomGrid(croppedCanvas, { yMinPct = 42, maxSide = 1024 } = {}) {
    const srcH = Math.max(16, Math.round(croppedCanvas.height * ((100 - yMinPct) / 100)));
    const scale = Math.min(2.0, maxSide / Math.max(croppedCanvas.width, srcH));
    const destW = Math.max(32, Math.round(croppedCanvas.width * scale));
    const destH = Math.max(32, Math.round(srcH * scale));
    return renderGriddedCanvas(croppedCanvas, {
        srcY: 0,
        srcH,
        destW,
        destH,
        yMinPct,
        headerText: `UPPER ROOFLINE & DEPTH ZOOM (X=0..100%, Y=${yMinPct}..100%)`,
        marginL: 44,
        marginR: 14,
        marginT: 28,
        marginB: 34,
        extraMajorYs: [45],
    });
}

/**
 * Full preprocessing bundle for a reference image.
 */
export async function prepareReferenceImages(imagePathOrBuffer, { maxSide = 1024 } = {}) {
    const rawBuf = await loadReferenceImageRaw(imagePathOrBuffer);
    const img = await loadImage(rawBuf);

    // 1. Original resized
    const origScale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const ow = Math.max(1, Math.round(img.width * origScale));
    const oh = Math.max(1, Math.round(img.height * origScale));
    const origCanvas = createCanvas(ow, oh);
    origCanvas.getContext('2d').drawImage(img, 0, 0, ow, oh);
    const originalBuffer = origCanvas.toBuffer('image/jpeg', { quality: 0.92 });

    // 2. Tight foreground crop scaled nicely (upscale tiny crops up to 768px maxSide so vision encoder sees block textures clearly)
    const cropBox = detectForegroundBoundingBox(img, { padRatio: 0.08 });
    const targetSide = Math.min(maxSide, Math.max(640, Math.max(cropBox.width, cropBox.height)));
    const cropScale = targetSide / Math.max(cropBox.width, cropBox.height);
    const cw = Math.max(32, Math.round(cropBox.width * cropScale));
    const ch = Math.max(32, Math.round(cropBox.height * cropScale));
    const croppedCanvas = createCanvas(cw, ch);
    const cCtx = croppedCanvas.getContext('2d');
    cCtx.imageSmoothingEnabled = true;
    cCtx.drawImage(img, cropBox.x, cropBox.y, cropBox.width, cropBox.height, 0, 0, cw, ch);
    const croppedBuffer = croppedCanvas.toBuffer('image/jpeg', { quality: 0.93 });

    // 3. Measurement grid overlay for Agent 1 (Dimensions)
    const gridCanvas = renderMeasurementGrid(croppedCanvas);
    const gridBuffer = gridCanvas.toBuffer('image/jpeg', { quality: 0.93 });

    // 4. Upper roofline & depth zoom crop (Y=42..100%)
    const rooflineCanvas = renderRooflineZoomGrid(croppedCanvas, { yMinPct: 42, maxSide });
    const rooflineBuffer = rooflineCanvas.toBuffer('image/jpeg', { quality: 0.93 });

    return {
        originalBuffer,
        croppedBuffer,
        gridBuffer,
        rooflineBuffer,
        cropBox,
        croppedDimensions: { width: cw, height: ch },
        croppedCanvas,
    };
}

export async function composeLabeledImageGrid(
    items,
    { cols = 2, panelW = 480, panelH = 420, headerH = 30, gap = 10 } = {}
) {
    const validItems = (items || []).filter((it) => it && it.buffer);
    if (validItems.length === 0) return null;
    const loaded = await Promise.all(validItems.map(async (it) => ({
        label: it.label || '',
        img: await loadImage(it.buffer),
    })));
    const rows = Math.ceil(loaded.length / cols);
    const compW = cols * panelW + (cols + 1) * gap;
    const compH = rows * (panelH + headerH) + (rows + 1) * gap;
    const comp = createCanvas(compW, compH);
    const ctx = comp.getContext('2d');

    ctx.fillStyle = '#181b22';
    ctx.fillRect(0, 0, compW, compH);

    loaded.forEach((p, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const px = gap + col * (panelW + gap);
        const py = gap + row * (panelH + headerH + gap);

        ctx.fillStyle = '#282d37';
        ctx.fillRect(px, py, panelW, headerH);
        ctx.fillStyle = '#f1f5f9';
        ctx.font = 'bold 13px sans-serif';
        ctx.fillText(p.label, px + 10, py + Math.round(headerH * 0.68));

        ctx.fillStyle = '#111317';
        ctx.fillRect(px, py + headerH, panelW, panelH);

        const scale = Math.min(panelW / p.img.width, panelH / p.img.height);
        const dw = Math.round(p.img.width * scale);
        const dh = Math.round(p.img.height * scale);
        const ox = px + Math.round((panelW - dw) / 2);
        const oy = py + headerH + Math.round((panelH - dh) / 2);
        ctx.drawImage(p.img, ox, oy, dw, dh);
    });

    return comp.toBuffer('image/jpeg', { quality: 0.93 });
}

const ORTHO_GRID_HEADERS = {
    front: 'FRONT (SOUTH): X=0..100% (West->East), Y=0..100% (Ground->Top)',
    back: 'BACK (NORTH): X=100..0% (East->West), Y=0..100% (Ground->Top)',
    left: 'LEFT (WEST): Z=0..100% (Back/North->Front/South), Y=0..100% (Ground->Top)',
    right: 'RIGHT (EAST): Z=100..0% (Front/South->Back/North), Y=0..100% (Ground->Top)',
};

const CLEAN_VIEW_LABELS = {
    front: 'FRONT (SOUTH)',
    back: 'BACK (NORTH)',
    left: 'LEFT (WEST)',
    right: 'RIGHT (EAST)',
    iso: '3D ISO (FRONT-RIGHT)',
    top: 'TOP-DOWN',
};

export async function prepareMultiViewReferences(input, { maxSide = 1024 } = {}) {
    const resolved = resolveReferenceInputs(input);
    if (resolved.mode === 'single') {
        const single = await prepareReferenceImages(resolved.primaryPath, { maxSide });
        return {
            ...single,
            mode: 'single',
            label: resolved.label,
            viewNames: ['front'],
            views: { front: single },
            orthoGridSheetBuffer: null,
            allViewsSheetBuffer: null,
        };
    }

    const viewEntries = await Promise.all(
        CANONICAL_VIEWS
            .filter((k) => Boolean(resolved.views[k]))
            .map(async (k) => {
                const prep = await prepareReferenceImages(resolved.views[k], { maxSide });
                if (ORTHO_GRID_HEADERS[k]) {
                    const customGrid = renderMeasurementGrid(prep.croppedCanvas, { headerText: ORTHO_GRID_HEADERS[k] });
                    prep.gridBuffer = customGrid.toBuffer('image/jpeg', { quality: 0.93 });
                }
                return [k, prep];
            })
    );
    const views = Object.fromEntries(viewEntries);

    const orthoItems = ['front', 'back', 'left', 'right']
        .filter((k) => views[k]?.gridBuffer)
        .map((k) => ({ label: CLEAN_VIEW_LABELS[k], buffer: views[k].gridBuffer }));
    const orthoGridSheetBuffer = await composeLabeledImageGrid(orthoItems, {
        cols: 2,
        panelW: 520,
        panelH: 460,
        headerH: 28,
        gap: 10,
    });

    const allItems = CANONICAL_VIEWS
        .filter((k) => views[k]?.croppedBuffer)
        .map((k) => ({ label: CLEAN_VIEW_LABELS[k] || k.toUpperCase(), buffer: views[k].croppedBuffer }));
    const allViewsSheetBuffer = await composeLabeledImageGrid(allItems, {
        cols: allItems.length <= 4 ? 2 : 3,
        panelW: 440,
        panelH: 380,
        headerH: 28,
        gap: 10,
    });

    const primary = views.front || views.iso || Object.values(views)[0];
    return {
        ...primary,
        mode: 'multiview',
        label: resolved.label,
        viewNames: Object.keys(views),
        views,
        orthoGridSheetBuffer,
        allViewsSheetBuffer,
    };
}

function computeThirdsProfile(w, h, box, isFg) {
    const thirds = [];
    const bw = Math.max(3, box.width);
    const bh = Math.max(1, box.height);
    for (let t = 0; t < 3; t++) {
        const x0 = Math.max(0, Math.floor(box.x + (t * bw) / 3));
        const x1 = Math.min(w - 1, Math.floor(box.x + ((t + 1) * bw) / 3) - 1);
        let topY = box.y + bh - 1;
        let found = false;
        for (let y = box.y; y < box.y + bh && y < h; y++) {
            let hits = 0;
            for (let x = x0; x <= x1; x++) {
                if (isFg(x, y)) hits++;
            }
            if (hits >= 2 || (hits >= 1 && x1 - x0 <= 2)) {
                topY = y;
                found = true;
                break;
            }
        }
        thirds.push(found ? Number(((box.y + bh - topY) / bh).toFixed(2)) : 0);
    }
    return thirds;
}

/**
 * Deterministic front/iso elevation silhouette & proportion comparison between
 * the cropped reference photo and the rendered Minecraft view.
 */
export async function compareFrontSilhouettes(croppedRefBuffer, renderedBuffer, options = {}) {
    const mode = options.mode === 'iso' ? 'iso' : 'front';
    try {
        const [refImg, renImg] = await Promise.all([
            loadImage(croppedRefBuffer),
            loadImage(renderedBuffer),
        ]);

        // 1. Reference photo foreground box + thirds height profile
        const refBox = detectForegroundBoundingBox(refImg, { padRatio: 0 });
        const refCanvas = createCanvas(refImg.width, refImg.height);
        const refCtx = refCanvas.getContext('2d');
        refCtx.drawImage(refImg, 0, 0);
        const refData = refCtx.getImageData(0, 0, refImg.width, refImg.height).data;
        // Sample border background color of cropped reference
        const bgSamples = [];
        for (let x = 0; x < refImg.width; x += Math.max(1, Math.floor(refImg.width / 16))) {
            const o = x * 4;
            bgSamples.push(rgbToLab(refData[o], refData[o + 1], refData[o + 2]));
        }
        const refIsFg = (x, y) => {
            const o = (y * refImg.width + x) * 4;
            if (refData[o + 3] < 128) return false;
            const lab = rgbToLab(refData[o], refData[o + 1], refData[o + 2]);
            return !bgSamples.some((bl) => labDistance(lab, bl) <= 13);
        };
        const refThirds = computeThirdsProfile(refImg.width, refImg.height, refBox, refIsFg);

        // 2. Rendered foreground box (exclude sky gradient, grass ground, and optional front ruler margins)
        const rw = renImg.width;
        const rh = renImg.height;
        const renCanvas = createCanvas(rw, rh);
        const renCtx = renCanvas.getContext('2d');
        renCtx.drawImage(renImg, 0, 0);
        const renData = renCtx.getImageData(0, 0, rw, rh).data;

        const isSky = (o) => renData[o + 2] >= 188 && (renData[o + 2] - renData[o]) >= 12 && (renData[o + 2] - renData[o + 1]) >= 4;
        const isGrass = (o) => renData[o + 1] >= 110 && (renData[o + 1] - renData[o]) >= 16 && (renData[o + 1] - renData[o + 2]) >= 12;

        let groundY = rh;
        let xStart = 0;
        let xEnd = rw;
        if (mode === 'front') {
            groundY = rh - 24;
            for (let y = Math.floor(rh * 0.5); y < rh; y++) {
                let grassCount = 0;
                for (let x = 0; x < rw; x += 4) {
                    if (isGrass((y * rw + x) * 4)) grassCount++;
                }
                if (grassCount >= (rw / 4) * 0.65) {
                    groundY = y;
                    break;
                }
            }
            xStart = Math.min(28, Math.floor(rw * 0.1));
            xEnd = Math.max(xStart + 1, rw - 20);
        }

        const renIsFg = (x, y) => {
            if (x < xStart || x >= xEnd || y < 0 || y >= groundY) return false;
            const o = (y * rw + x) * 4;
            if (isSky(o)) return false;
            if (mode === 'iso' && isGrass(o)) return false;
            return true;
        };

        let minX = rw, maxX = 0, minY = groundY, maxY = 0;
        let fgPixels = 0;
        for (let y = 0; y < groundY; y++) {
            for (let x = xStart; x < xEnd; x++) {
                if (!renIsFg(x, y)) continue;
                fgPixels++;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }

        if (fgPixels < 16 || maxX <= minX || maxY <= minY) {
            return {
                mode,
                refAspect: Number((refBox.width / Math.max(1, refBox.height)).toFixed(2)),
                renderAspect: null,
                aspectRatioDiffPct: 0,
                refThirds,
                renderThirds: [],
                maxThirdDiffPct: 0,
                warnings: [],
            };
        }

        const renBox = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
        const renderThirds = computeThirdsProfile(rw, rh, renBox, renIsFg);

        const refAspect = Number((refBox.width / Math.max(1, refBox.height)).toFixed(2));
        const renderAspect = Number((renBox.width / Math.max(1, renBox.height)).toFixed(2));
        const aspectRatioDiffPct = Math.round((Math.abs(refAspect - renderAspect) / Math.max(0.01, refAspect)) * 100);
        const maxThirdDiffPct = Math.round(Math.max(
            Math.abs((refThirds[0] || 0) - (renderThirds[0] || 0)),
            Math.abs((refThirds[1] || 0) - (renderThirds[1] || 0)),
            Math.abs((refThirds[2] || 0) - (renderThirds[2] || 0))
        ) * 100);

        const aspectWarnLimit = mode === 'iso' ? 28 : 22;
        const thirdWarnLimit = mode === 'iso' ? 32 : 28;
        const warnings = [];
        if (aspectRatioDiffPct > aspectWarnLimit) {
            warnings.push(`Width-to-height aspect ratio mismatch (${aspectRatioDiffPct}% off: photo=${refAspect}, mockup=${renderAspect}, mode=${mode}).`);
        }
        if (maxThirdDiffPct > thirdWarnLimit) {
            warnings.push(`Left/mid/right tower-to-wall height profile mismatch (${maxThirdDiffPct}% diff: photo=${JSON.stringify(refThirds)}, mockup=${JSON.stringify(renderThirds)}, mode=${mode}).`);
        }

        return {
            mode,
            refAspect,
            renderAspect,
            aspectRatioDiffPct,
            refThirds,
            renderThirds,
            maxThirdDiffPct,
            warnings,
        };
    } catch {
        return {
            mode,
            refAspect: null,
            renderAspect: null,
            aspectRatioDiffPct: 0,
            refThirds: [],
            renderThirds: [],
            maxThirdDiffPct: 0,
            warnings: [],
        };
    }
}

export async function compareMultiViewSilhouettes(viewsMap, renderPaths) {
    const perView = {};
    const warnings = [];
    let maxAspectDiffPct = 0;
    let maxThirdDiffPct = 0;

    for (const viewKey of ['front', 'back', 'left', 'right', 'iso']) {
        const refView = viewsMap?.[viewKey];
        const renPath = renderPaths?.[viewKey];
        if (!refView?.croppedBuffer || !renPath || !fs.existsSync(renPath)) continue;
        const renBuf = fs.readFileSync(renPath);
        const res = await compareFrontSilhouettes(refView.croppedBuffer, renBuf, {
            mode: viewKey === 'iso' ? 'iso' : 'front',
        });
        perView[viewKey] = res;
        if (res.aspectRatioDiffPct > maxAspectDiffPct) maxAspectDiffPct = res.aspectRatioDiffPct;
        if (res.maxThirdDiffPct > maxThirdDiffPct) maxThirdDiffPct = res.maxThirdDiffPct;
        for (const w of res.warnings || []) {
            warnings.push(`[${viewKey.toUpperCase()}] ${w}`);
        }
    }

    const primary = perView.front || perView.iso || Object.values(perView)[0] || {
        mode: 'front',
        refAspect: null,
        renderAspect: null,
        aspectRatioDiffPct: 0,
        refThirds: [],
        renderThirds: [],
        maxThirdDiffPct: 0,
    };

    return {
        mode: primary.mode,
        refAspect: primary.refAspect,
        renderAspect: primary.renderAspect,
        aspectRatioDiffPct: maxAspectDiffPct || primary.aspectRatioDiffPct,
        refThirds: primary.refThirds,
        renderThirds: primary.renderThirds,
        maxThirdDiffPct: maxThirdDiffPct || primary.maxThirdDiffPct,
        perView,
        warnings,
    };
}
