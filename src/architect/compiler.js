/**
 * Deterministic Architectural Spec -> Mindcraft Blueprint Compiler.
 * Converts high-level Architectural Spec JSON into standard Mindcraft
 * `{ materials, levels: [{ level, coordinates, placement }] }` + task JSON.
 */
import { parseBlockString } from './spec_schema.js';

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function makeMaterialResolver(palettes, seed) {
    const rng = mulberry32(seed);
    return function pick(materialRef) {
        if (!materialRef || materialRef === 'air') return 'air';
        const palette = palettes[materialRef];
        if (!palette || palette.length === 0) return materialRef;
        const total = palette.reduce((acc, e) => acc + e.weight, 0);
        let r = rng() * total;
        for (const entry of palette) {
            r -= entry.weight;
            if (r <= 0) return entry.block;
        }
        return palette[palette.length - 1].block;
    };
}

function withState(blockStr, extraStates) {
    if (!blockStr || blockStr === 'air') return 'air';
    const { name, statesStr } = parseBlockString(blockStr);
    const merged = {};
    if (statesStr) {
        const inner = statesStr.slice(1, -1);
        for (const pair of inner.split(',')) {
            const [k, v] = pair.split('=').map((s) => s.trim());
            if (k && v) merged[k] = v;
        }
    }
    for (const [k, v] of Object.entries(extraStates || {})) {
        if (v !== undefined && v !== null) merged[k] = v;
    }
    const keys = Object.keys(merged);
    if (keys.length === 0) return name;
    return `${name}[${keys.map((k) => `${k}=${merged[k]}`).join(',')}]`;
}

function ensurePersistentLeaves(blockStr) {
    const { name } = parseBlockString(blockStr);
    if (name.endsWith('_leaves')) {
        return withState(blockStr, { persistent: 'true' });
    }
    return blockStr;
}

const OPPOSITE_SIDE = { south: 'north', north: 'south', west: 'east', east: 'west' };

function edgeFacing(x, z, xMin, xMax, zMin, zMax, inward = true) {
    let outward = 'north';
    if (z === zMin && x > xMin && x < xMax) outward = 'north';
    else if (z === zMax && x > xMin && x < xMax) outward = 'south';
    else if (x === xMin) outward = 'west';
    else if (x === xMax) outward = 'east';
    else if (z === zMin) outward = 'north';
    else if (z === zMax) outward = 'south';
    return inward ? OPPOSITE_SIDE[outward] : outward;
}

function compileTopStructure({ x0, y0, z0, w, d, top, defaultRoofHeight, pick, set, get, shouldSkipCorbel = null }) {
    if (!top || top.style === 'none') return { ridgeCapY: null };
    const style = top.style || 'flat';
    const oh = top.overhang || 0;
    const rh = top.roof_height ?? defaultRoofHeight ?? 0;
    const isStairSlope = parseBlockString(pick(top.slope_material)).name.endsWith('_stairs');
    let ridgeCapY = null;

    const placeRidgeCell = (x, ridgeY, z) => {
        if (get(x, ridgeY - 1, z) === 'air') return;
        let blk = pick(top.ridge_material);
        if (parseBlockString(blk).name.endsWith('_slab')) {
            blk = withState(blk, { type: 'bottom' });
        }
        set(x, ridgeY, z, blk);
        ridgeCapY = ridgeCapY === null ? ridgeY : Math.min(ridgeCapY, ridgeY);
    };

    if (style === 'terrace' || style === 'crenellated') {
        const corbelOh = top.corbel_overhang || 0;
        const pH = Math.max(1, top.parapet_height || 1);
        const pMat = top.parapet_material || top.fill_material || 'stone_bricks';
        const tMat = top.terrace_material || top.fill_material || 'spruce_planks';
        const cMat = top.crenellation_material || pMat;
        const xMin = x0 - corbelOh;
        const xMax = x0 + w - 1 + corbelOh;
        const zMin = z0 - corbelOh;
        const zMax = z0 + d - 1 + corbelOh;

        if (corbelOh === 1 && y0 - 1 >= 0) {
            const corbelSample = top.corbel_material || pMat;
            const isCorbelStair = parseBlockString(pick(corbelSample)).name.endsWith('_stairs');
            for (let z = zMin; z <= zMax; z++) {
                for (let x = xMin; x <= xMax; x++) {
                    const onPerim = x === xMin || x === xMax || z === zMin || z === zMax;
                    if (!onPerim) continue;
                    if (shouldSkipCorbel && shouldSkipCorbel(x, y0 - 1, z)) continue;
                    let blk;
                    if (isCorbelStair) {
                        const facing = edgeFacing(x, z, xMin, xMax, zMin, zMax, true);
                        blk = withState(pick(corbelSample), { facing, half: 'top' });
                    } else {
                        blk = pick(corbelSample);
                    }
                    set(x, y0 - 1, z, blk);
                }
            }
            for (let z = z0; z <= z0 + d - 1; z++) {
                for (let x = x0; x <= x0 + w - 1; x++) {
                    set(x, y0, z, pick(tMat));
                }
            }
        } else if (y0 - 1 >= 0) {
            for (let z = z0 + 1; z <= z0 + d - 2; z++) {
                for (let x = x0 + 1; x <= x0 + w - 2; x++) {
                    set(x, y0 - 1, z, pick(tMat));
                }
            }
        }

        const pStartY = y0;
        const pEndY = y0 + pH - 1;
        for (let py = pStartY; py <= pEndY; py++) {
            for (let z = zMin; z <= zMax; z++) {
                for (let x = xMin; x <= xMax; x++) {
                    if (x === xMin || x === xMax || z === zMin || z === zMax) {
                        set(x, py, z, pick(pMat));
                    }
                }
            }
        }

        if (style === 'crenellated') {
            const crenY = pEndY + 1;
            const crenStyle = top.crenellation_style || 'alternating';
            const placeOrientedCren = (x, z, rawMat, inward = true) => {
                const base = parseBlockString(rawMat).name;
                if (base.endsWith('_stairs')) {
                    const facing = edgeFacing(x, z, xMin, xMax, zMin, zMax, inward);
                    return withState(rawMat, { facing, half: 'bottom' });
                }
                if (base.endsWith('_slab')) {
                    return withState(rawMat, { type: 'bottom' });
                }
                return rawMat;
            };
            for (let z = zMin; z <= zMax; z++) {
                for (let x = xMin; x <= xMax; x++) {
                    const onPerim = x === xMin || x === xMax || z === zMin || z === zMax;
                    if (!onPerim) continue;
                    const isCorner = (x === xMin || x === xMax) && (z === zMin || z === zMax);
                    const onHoriz = (z === zMin || z === zMax) && (x - xMin) % 2 === 0 && x < xMax - 1;
                    const onVert = (x === xMin || x === xMax) && (z - zMin) % 2 === 0 && z < zMax - 1;
                    const isMerlonPos = isCorner || onHoriz || onVert;

                    if (crenStyle === 'solid') {
                        set(x, crenY, z, placeOrientedCren(x, z, pick(cMat), true));
                    } else if (crenStyle === 'stairs_alternating') {
                        if (isCorner) {
                            set(x, crenY, z, pick(pMat));
                        } else if (isMerlonPos) {
                            set(x, crenY, z, placeOrientedCren(x, z, pick(cMat), true));
                        }
                    } else if (crenStyle === 'slab_alternating') {
                        if (isMerlonPos) {
                            set(x, crenY, z, pick(pMat));
                        } else {
                            set(x, crenY, z, placeOrientedCren(x, z, pick(cMat), true));
                        }
                    } else if (crenStyle === 'stairs_outward') {
                        if (isMerlonPos) {
                            set(x, crenY, z, placeOrientedCren(x, z, pick(cMat), false));
                        }
                    } else if (crenStyle === 'stairs_inward') {
                        if (isMerlonPos) {
                            set(x, crenY, z, placeOrientedCren(x, z, pick(cMat), true));
                        }
                    } else {
                        // 'alternating' | 'wall_alternating'
                        if (isMerlonPos) {
                            set(x, crenY, z, placeOrientedCren(x, z, pick(cMat), true));
                        }
                    }
                }
            }
        }
        return { ridgeCapY };
    }

    if (style === 'flat' || rh === 0) {
        for (let z = z0 - oh; z <= z0 + d - 1 + oh; z++) {
            for (let x = x0 - oh; x <= x0 + w - 1 + oh; x++) {
                set(x, y0, z, pick(top.fill_material));
            }
        }
        return { ridgeCapY };
    }

    if (style === 'gable') {
        const ridgeAlongX = top.ridge_axis === 'x';
        const isSteep = top.pitch === 'steep';
        const span = ridgeAlongX ? d : w;
        const halfSpan = Math.ceil(span / 2);
        const maxSteps = Math.min(Math.max(1, rh), isSteep ? (halfSpan + oh) * 2 : (halfSpan + oh));
        const WOOD_STAIR_RE = /^(oak|spruce|dark_oak|birch|acacia|jungle|mangrove|cherry|pale_oak|bamboo|crimson|warped)_stairs$/;
        const resolveSolidBarge = () => {
            const raw = pick(top.barge_material || top.fill_material);
            const base = parseBlockString(raw).name;
            if (WOOD_STAIR_RE.test(base)) return base.replace(/_stairs$/, '_planks');
            if (base.endsWith('_stairs')) return pick(top.fill_material || 'stone_bricks');
            return raw;
        };
        let peakY = null;
        let peakCenter = null;

        const pickSlopeCell = (isGableEdge, facing, isSlopeEdge) => {
            const matRef = (isGableEdge && top.barge_material) ? top.barge_material : top.slope_material;
            const blk = pick(matRef);
            const base = parseBlockString(blk).name;
            if (base.endsWith('_stairs') && isSlopeEdge) {
                return withState(blk, { facing, half: 'bottom' });
            }
            return blk;
        };

        for (let k = 0; k < maxSteps; k++) {
            const y = y0 + k;
            const inset = (isSteep ? Math.floor(k / 2) : k) - oh;

            if (ridgeAlongX) {
                const zLow = z0 + inset;
                const zHigh = z0 + d - 1 - inset;
                if (zLow > zHigh) break;
                peakY = y;
                peakCenter = Math.floor((zLow + zHigh) / 2);

                for (let x = x0 - oh; x <= x0 + w - 1 + oh; x++) {
                    const isGableEdge = x === x0 - oh || x === x0 + w - 1 + oh;
                    if (zLow === zHigh) {
                        set(x, y, zLow, (isGableEdge && top.barge_material) ? resolveSolidBarge() : pick(top.fill_material));
                    } else {
                        const northBlk = pickSlopeCell(isGableEdge, 'south', true);
                        const southBlk = pickSlopeCell(isGableEdge, 'north', true);

                        set(x, y, zLow, northBlk);
                        set(x, y, zHigh, southBlk);

                        if (x >= x0 && x <= x0 + w - 1) {
                            if (zLow + 1 <= z0 + d - 1 && zLow + 1 < zHigh) set(x, y, zLow + 1, pick(top.fill_material));
                            if (zHigh - 1 >= z0 && zHigh - 1 > zLow) set(x, y, zHigh - 1, pick(top.fill_material));
                        }
                    }
                }

                const gMat = top.gable_fill || top.fill_material;
                for (let z = Math.max(z0, zLow + 1); z <= Math.min(z0 + d - 1, zHigh - 1); z++) {
                    set(x0, y, z, pick(gMat));
                    set(x0 + w - 1, y, z, pick(gMat));
                }

                if (isSteep && k === maxSteps - 1 && zHigh - zLow === 2) {
                    const midZ = Math.floor((zLow + zHigh) / 2);
                    for (let x = x0 - oh; x <= x0 + w - 1 + oh; x++) {
                        const isGableEdge = x === x0 - oh || x === x0 + w - 1 + oh;
                        set(x, y, midZ, (isGableEdge && top.barge_material) ? resolveSolidBarge() : pick(top.fill_material));
                    }
                }

                if ((k === maxSteps - 1 || zHigh - zLow <= 1) && top.ridge_material) {
                    const ridgeY = y + 1;
                    const alt = top.ridge_pattern === 'alternating';
                    if (zHigh === zLow) {
                        for (let x = x0 - oh; x <= x0 + w - 1 + oh; x++) {
                            if (alt && ((x - x0 + oh) % 2 !== 0)) continue;
                            placeRidgeCell(x, ridgeY, zLow);
                        }
                    } else {
                        for (let z = zLow; z <= zHigh; z++) {
                            for (let x = x0 - oh; x <= x0 + w - 1 + oh; x++) {
                                if (alt && ((x - x0 + oh) % 2 !== 0)) continue;
                                if (z === Math.floor((zLow + zHigh) / 2) || z === Math.ceil((zLow + zHigh) / 2)) {
                                    placeRidgeCell(x, ridgeY, z);
                                }
                            }
                        }
                    }
                }
            } else {
                const xLow = x0 + inset;
                const xHigh = x0 + w - 1 - inset;
                if (xLow > xHigh) break;
                peakY = y;
                peakCenter = Math.floor((xLow + xHigh) / 2);

                for (let z = z0 - oh; z <= z0 + d - 1 + oh; z++) {
                    const isGableEdge = z === z0 - oh || z === z0 + d - 1 + oh;
                    const isSlopeEdge = xLow !== xHigh;
                    if (xLow === xHigh && isGableEdge && top.barge_material) {
                        set(xLow, y, z, resolveSolidBarge());
                    } else {
                        const westBlk = pickSlopeCell(isGableEdge, 'east', isSlopeEdge);
                        const eastBlk = pickSlopeCell(isGableEdge, 'west', isSlopeEdge);
                        set(xLow, y, z, westBlk);
                        set(xHigh, y, z, eastBlk);
                    }

                    if (z >= z0 && z <= z0 + d - 1) {
                        if (xLow + 1 <= x0 + w - 1 && xLow + 1 < xHigh) set(xLow + 1, y, z, pick(top.fill_material));
                        if (xHigh - 1 >= x0 && xHigh - 1 > xLow) set(xHigh - 1, y, z, pick(top.fill_material));
                        if (xLow === xHigh) set(xLow, y, z, (isGableEdge && top.barge_material) ? resolveSolidBarge() : pick(top.fill_material));
                    }
                }

                const gMat = top.gable_fill || top.fill_material;
                for (let x = Math.max(x0, xLow + 1); x <= Math.min(x0 + w - 1, xHigh - 1); x++) {
                    set(x, y, z0, pick(gMat));
                    set(x, y, z0 + d - 1, pick(gMat));
                }

                if (isSteep && k === maxSteps - 1 && xHigh - xLow === 2) {
                    const midX = Math.floor((xLow + xHigh) / 2);
                    for (let z = z0 - oh; z <= z0 + d - 1 + oh; z++) {
                        const isGableEdge = z === z0 - oh || z === z0 + d - 1 + oh;
                        set(midX, y, z, (isGableEdge && top.barge_material) ? resolveSolidBarge() : pick(top.fill_material));
                    }
                }

                if ((k === maxSteps - 1 || xHigh - xLow <= 1) && top.ridge_material) {
                    const ridgeY = y + 1;
                    const midX = Math.floor((xLow + xHigh) / 2);
                    const alt = top.ridge_pattern === 'alternating';
                    for (let z = z0 - oh; z <= z0 + d - 1 + oh; z++) {
                        if (alt && ((z - z0 + oh) % 2 !== 0)) continue;
                        placeRidgeCell(midX, ridgeY, z);
                    }
                }
            }
        }

        if ((top.finial_height || 0) > 0 && peakY !== null && peakCenter !== null) {
            const ends = ridgeAlongX
                ? [[x0 - oh, peakCenter], [x0 + w - 1 + oh, peakCenter]]
                : [[peakCenter, z0 - oh], [peakCenter, z0 + d - 1 + oh]];
            for (const [fx, fz] of ends) {
                if (get(fx, peakY, fz) === 'air') {
                    set(fx, peakY, fz, resolveSolidBarge());
                }
                for (let fh = 1; fh <= top.finial_height; fh++) {
                    set(fx, peakY + fh, fz, resolveSolidBarge());
                }
            }
        }
        return { ridgeCapY };
    }

    if (style === 'hip' || style === 'pyramid') {
        const maxSteps = Math.min(Math.max(1, rh), Math.ceil(Math.min(w, d) / 2) + oh);
        for (let k = 0; k < maxSteps; k++) {
            const y = y0 + k;
            const inset = k - oh;
            const lx0 = x0 + inset, lx1 = x0 + w - 1 - inset;
            const lz0 = z0 + inset, lz1 = z0 + d - 1 - inset;
            if (lx0 > lx1 || lz0 > lz1) break;
            for (let z = lz0; z <= lz1; z++) {
                for (let x = lx0; x <= lx1; x++) {
                    const onPerim = x === lx0 || x === lx1 || z === lz0 || z === lz1;
                    if (onPerim) {
                        let facing = 'north';
                        if (z === lz0) facing = 'south';
                        else if (z === lz1) facing = 'north';
                        else if (x === lx0) facing = 'east';
                        else if (x === lx1) facing = 'west';
                        const blk = isStairSlope && lx0 !== lx1 && lz0 !== lz1
                            ? withState(pick(top.slope_material), { facing, half: 'bottom' })
                            : pick(top.fill_material);
                        set(x, y, z, blk);
                    } else if (x === lx0 + 1 || x === lx1 - 1 || z === lz0 + 1 || z === lz1 - 1) {
                        set(x, y, z, pick(top.fill_material));
                    }
                }
            }
            if ((k === maxSteps - 1 || (lx1 - lx0 <= 1 && lz1 - lz0 <= 1)) && top.ridge_material) {
                for (let z = lz0; z <= lz1; z++) {
                    for (let x = lx0; x <= lx1; x++) {
                        placeRidgeCell(x, y + 1, z);
                    }
                }
                if (style === 'pyramid') break;
            }
        }
        return { ridgeCapY };
    }

    if (style === 'shed') {
        const steps = Math.max(1, rh);
        for (let z = z0 - oh; z <= z0 + d - 1 + oh; z++) {
            const t = (z0 + d - 1 + oh - z) / Math.max(1, d - 1 + 2 * oh);
            const y = y0 + Math.round(t * (steps - 1));
            for (let x = x0 - oh; x <= x0 + w - 1 + oh; x++) {
                const blk = isStairSlope
                    ? withState(pick(top.slope_material), { facing: 'north', half: 'bottom' })
                    : pick(top.slope_material);
                set(x, y, z, blk);
                if (y > y0 && x >= x0 && x <= x0 + w - 1 && z >= z0 && z <= z0 + d - 1) {
                    set(x, y - 1, z, pick(top.fill_material));
                }
            }
        }
    }

    return { ridgeCapY };
}

function archRowSpan(u0, u1, y, y0, y1, arch) {
    const spanW = u1 - u0 + 1;
    if (!arch || arch === 'none' || spanW < 3) return [u0, u1];
    const taperRows = Math.min(Math.floor((u1 - u0) / 2), Math.max(1, Math.floor((y1 - y0 + 1) / 2)));
    if (arch === 'pointed') {
        const k = y - (y1 - taperRows);
        const inset = k > 0 ? k : 0;
        return [u0 + inset, u1 - inset];
    }
    if (arch === 'rounded') {
        if (spanW >= 5 && taperRows >= 2) {
            if (y === y1) return [u0 + 2, u1 - 2];
            if (y === y1 - 1) return [u0 + 1, u1 - 1];
            return [u0, u1];
        }
        if (y === y1) return [u0 + 1, u1 - 1];
    }
    return [u0, u1];
}

/**
 * Compile normalized spec + world origin into standard Mindcraft blueprint + task data.
 */
export function compileSpecToBlueprint(
    spec,
    {
        origin = [0, -60, 0],
        agentCount = 2,
        taskId = 'generated_building',
        timeout = null,
    } = {}
) {
    const { width: W, depth: D, wall_height: WH, roof_height: RH } = spec.dimensions;
    const pick = makeMaterialResolver(spec.palettes || {}, spec.seed || 42);

    const grid = new Map();
    const protectedCells = new Set();
    const key = (x, y, z) => `${x},${y},${z}`;
    const set = (x, y, z, val) => {
        if (!val || val === 'air') {
            grid.delete(key(x, y, z));
        } else {
            grid.set(key(x, y, z), ensurePersistentLeaves(val));
        }
    };
    const get = (x, y, z) => grid.get(key(x, y, z)) || 'air';

    const compoundOnly = Boolean(spec.dimensions?.compound_only);

    // 1. Optional interior floor(s) (y=0 plus any multi-story levels)
    const floorYs = Array.isArray(spec.floor?.levels)
        ? spec.floor.levels
        : (spec.floor?.enabled ? [0] : []);
    if (!compoundOnly) {
        for (const fy of floorYs) {
            for (let z = 0; z < D; z++) {
                for (let x = 0; x < W; x++) {
                    set(x, fy, z, pick(spec.floor.material));
                }
            }
        }

        // 2. Wall bands (south z=D-1, north z=0, west x=0, east x=W-1)
        for (const band of spec.walls.bands) {
            const sides = new Set(band.sides || ['south', 'north', 'west', 'east']);
            for (let y = band.y_from; y <= band.y_to; y++) {
                for (let z = 0; z < D; z++) {
                    for (let x = 0; x < W; x++) {
                        const isSouth = z === D - 1;
                        const isNorth = z === 0;
                        const isWest = x === 0;
                        const isEast = x === W - 1;
                        if (!isSouth && !isNorth && !isWest && !isEast) continue;
                        const matchSide =
                            (isSouth && sides.has('south')) ||
                            (isNorth && sides.has('north')) ||
                            (isWest && sides.has('west')) ||
                            (isEast && sides.has('east'));
                        if (matchSide) {
                            set(x, y, z, pick(band.material));
                        }
                    }
                }
            }
        }
    }

    // 3. Helper for corner posts (applied after trim & openings so corners stay intact)
    const applyCorners = () => {
        if (compoundOnly || !spec.walls.corners) return;
        const { material, y_from, y_to } = spec.walls.corners;
        const cornerCoords = [
            [0, 0], [W - 1, 0], [0, D - 1], [W - 1, D - 1],
        ];
        for (const [cx, cz] of cornerCoords) {
            for (let y = y_from; y <= y_to; y++) {
                let blk = pick(material);
                const base = parseBlockString(blk).name;
                if (base.includes('log') || base.includes('pillar') || base.includes('stem')) {
                    blk = withState(blk, { axis: 'y' });
                }
                set(cx, y, cz, blk);
            }
        }
    };
    applyCorners();

    // 4. Wall horizontal trim rings (plus roof.eaves_trim fallback at top wall row)
    if (!compoundOnly) {
        const trimList = [...(spec.walls.trim || [])];
        if (spec.roof?.eaves_trim && !trimList.some((t) => t.y === WH - 1)) {
            trimList.push({
                y: WH - 1,
                material: spec.roof.eaves_trim,
                sides: ['south', 'north', 'west', 'east'],
                protrude: false,
            });
        }
        for (const tr of trimList) {
            const sides = new Set(tr.sides || ['south', 'north', 'west', 'east']);
            const off = tr.protrude ? 1 : 0;
            const pickHorizontalTrim = (axis) => {
                let blk = pick(tr.material);
                const base = parseBlockString(blk).name;
                if (base.includes('log') || base.includes('pillar') || base.includes('stem')) {
                    blk = withState(blk, { axis });
                }
                return blk;
            };
            for (let x = -off; x <= W - 1 + off; x++) {
                if (sides.has('south') && x >= 0 - off && x <= W - 1 + off) set(x, tr.y, D - 1 + off, pickHorizontalTrim('x'));
                if (sides.has('north') && x >= 0 - off && x <= W - 1 + off) set(x, tr.y, 0 - off, pickHorizontalTrim('x'));
            }
            for (let z = 0; z < D; z++) {
                if (sides.has('west')) set(0 - off, tr.y, z, pickHorizontalTrim('z'));
                if (sides.has('east')) set(W - 1 + off, tr.y, z, pickHorizontalTrim('z'));
            }
        }
        applyCorners();

        const orientAxisBlock = (blk, axis) => {
            const base = parseBlockString(blk).name;
            return (base.includes('log') || base.includes('pillar') || base.includes('stem'))
                ? withState(blk, { axis })
                : blk;
        };

        // 4a-bis. Structured Timber Framing (regular vertical studs + optional horizontal beams)
        if (spec.walls.timber_frame) {
            const tf = spec.walls.timber_frame;
            const tfSides = new Set(tf.sides || ['south', 'north', 'west', 'east']);
            const applySideFrame = (sideName, len, horizAxis, coordFn) => {
                if (!tfSides.has(sideName)) return;
                for (let u = 0; u < len; u++) {
                    const [fx, fz] = coordFn(u);
                    const isStud = u === 0 || u === len - 1 || (u % tf.spacing === 0);
                    if (isStud) {
                        for (let y = tf.y_from; y <= tf.y_to; y++) {
                            set(fx, y, fz, orientAxisBlock(pick(tf.material), 'y'));
                        }
                    }
                    for (const hy of tf.horizontal_y || []) {
                        if (hy < WH) {
                            set(fx, hy, fz, orientAxisBlock(pick(tf.material), horizAxis));
                        }
                    }
                }
            };
            applySideFrame('south', W, 'x', (u) => [u, D - 1]);
            applySideFrame('north', W, 'x', (u) => [u, 0]);
            applySideFrame('west', D, 'z', (u) => [0, u]);
            applySideFrame('east', D, 'z', (u) => [W - 1, u]);
            applyCorners();
        }
    }

    // 4b. Main Building Roof (compiled before volumes & openings so towers/openings cut cleanly)
    const roofBaseY = WH;
    let ridgeCapY = null;
    if (!compoundOnly) {
        const roofRes = compileTopStructure({
            x0: 0,
            y0: roofBaseY,
            z0: 0,
            w: W,
            d: D,
            top: spec.roof,
            defaultRoofHeight: RH,
            pick,
            set,
            get,
        });
        ridgeCapY = roofRes.ridgeCapY;

        if (spec.walls?.timber_frame?.include_gable && spec.roof?.style === 'gable') {
            const tf = spec.walls.timber_frame;
            const tfSides = new Set(tf.sides || ['south', 'north', 'west', 'east']);
            const oh = spec.roof.overhang || 0;
            const isSteep = spec.roof.pitch === 'steep';
            const rh = Math.max(1, RH);
            const horizSet = new Set(tf.horizontal_y || []);
            const orientAxis = (blk, axis) => {
                const base = parseBlockString(blk).name;
                return (base.includes('log') || base.includes('pillar') || base.includes('stem'))
                    ? withState(blk, { axis })
                    : blk;
            };
            for (let k = 0; k < rh; k++) {
                const y = roofBaseY + k;
                const inset = (isSteep ? Math.floor(k / 2) : k) - oh;
                if (spec.roof.ridge_axis === 'z') {
                    const xLow = inset;
                    const xHigh = W - 1 - inset;
                    if (xLow > xHigh) break;
                    for (let x = Math.max(0, xLow + 1); x <= Math.min(W - 1, xHigh - 1); x++) {
                        const isStud = x === 0 || x === W - 1 || (x % tf.spacing === 0);
                        const isHoriz = horizSet.has(y);
                        if (!isStud && !isHoriz) continue;
                        const blk = isHoriz ? orientAxis(pick(tf.material), 'x') : orientAxis(pick(tf.material), 'y');
                        if (tfSides.has('south') && get(x, y, D - 1) !== 'air') set(x, y, D - 1, blk);
                        if (tfSides.has('north') && get(x, y, 0) !== 'air') set(x, y, 0, blk);
                    }
                } else {
                    const zLow = inset;
                    const zHigh = D - 1 - inset;
                    if (zLow > zHigh) break;
                    for (let z = Math.max(0, zLow + 1); z <= Math.min(D - 1, zHigh - 1); z++) {
                        const isStud = z === 0 || z === D - 1 || (z % tf.spacing === 0);
                        const isHoriz = horizSet.has(y);
                        if (!isStud && !isHoriz) continue;
                        const blk = isHoriz ? orientAxis(pick(tf.material), 'z') : orientAxis(pick(tf.material), 'y');
                        if (tfSides.has('west') && get(0, y, z) !== 'air') set(0, y, z, blk);
                        if (tfSides.has('east') && get(W - 1, y, z) !== 'air') set(W - 1, y, z, blk);
                    }
                }
            }
        }
    }

    // 4c. Compositional Volumes (towers, forebuildings, wings, upper tiers)
    const mergedBoxes = [];
    if (!compoundOnly && (spec.volumes || []).some((v) => v.open_shared_walls)) {
        mergedBoxes.push({
            id: '__main__',
            x: 0,
            y: 0,
            z: 0,
            width: W,
            depth: D,
            height: WH,
            floor_material: spec.floor?.material || 'spruce_planks',
            floor_levels: floorYs,
            top: spec.roof,
        });
    }
    for (const v of spec.volumes || []) {
        if (v.hollow && v.open_shared_walls) {
            mergedBoxes.push(v);
        }
    }
    const shouldSkipCorbel = (selfId) => (x, y, z) => {
        for (const mb of mergedBoxes) {
            if (mb.id === selfId) continue;
            if (x >= mb.x && x < mb.x + mb.width && z >= mb.z && z < mb.z + mb.depth && y >= mb.y && y < mb.y + mb.height) {
                return true;
            }
        }
        return false;
    };

    const volumeMap = new Map();
    for (const v of spec.volumes || []) {
        volumeMap.set(v.id, v);
        const vFloorSet = new Set((v.floor_levels || []).map((fy) => v.y + fy));

        if (v.hollow && v.width >= 3 && v.depth >= 3) {
            for (let y = v.y + 1; y <= v.y + v.height - 1; y++) {
                if (vFloorSet.has(y)) continue;
                for (let z = v.z + 1; z <= v.z + v.depth - 2; z++) {
                    for (let x = v.x + 1; x <= v.x + v.width - 2; x++) {
                        set(x, y, z, 'air');
                    }
                }
            }
        }

        if (v.floor_material) {
            for (const fy of v.floor_levels || []) {
                for (let z = v.z; z < v.z + v.depth; z++) {
                    for (let x = v.x; x < v.x + v.width; x++) {
                        set(x, v.y + fy, z, pick(v.floor_material));
                    }
                }
            }
        }

        const vSides = new Set(v.sides || ['south', 'north', 'west', 'east']);
        const vBands = (v.bands && v.bands.length > 0)
            ? v.bands
            : [{ y_from: 0, y_to: v.height - 1, material: v.wall_material, sides: v.sides }];
        for (const band of vBands) {
            const bSides = new Set(band.sides || v.sides || ['south', 'north', 'west', 'east']);
            for (let ly = band.y_from; ly <= band.y_to; ly++) {
                const y = v.y + ly;
                for (let lz = 0; lz < v.depth; lz++) {
                    for (let lx = 0; lx < v.width; lx++) {
                        if (!v.hollow) {
                            set(v.x + lx, y, v.z + lz, pick(band.material));
                            continue;
                        }
                        const isSouth = lz === v.depth - 1;
                        const isNorth = lz === 0;
                        const isWest = lx === 0;
                        const isEast = lx === v.width - 1;
                        if (!isSouth && !isNorth && !isWest && !isEast) continue;
                        const matchSide =
                            (isSouth && vSides.has('south') && bSides.has('south')) ||
                            (isNorth && vSides.has('north') && bSides.has('north')) ||
                            (isWest && vSides.has('west') && bSides.has('west')) ||
                            (isEast && vSides.has('east') && bSides.has('east'));
                        if (matchSide) {
                            set(v.x + lx, y, v.z + lz, pick(band.material));
                        }
                    }
                }
            }
        }

        if (v.corners) {
            const cCorners = [
                [v.x, v.z], [v.x + v.width - 1, v.z],
                [v.x, v.z + v.depth - 1], [v.x + v.width - 1, v.z + v.depth - 1],
            ];
            for (const [cx, cz] of cCorners) {
                for (let ly = v.corners.y_from; ly <= v.corners.y_to; ly++) {
                    let blk = pick(v.corners.material);
                    const base = parseBlockString(blk).name;
                    if (base.includes('log') || base.includes('pillar') || base.includes('stem')) {
                        blk = withState(blk, { axis: 'y' });
                    }
                    set(cx, v.y + ly, cz, blk);
                }
            }
        }

        if (v.top) {
            compileTopStructure({
                x0: v.x,
                y0: v.y + v.height,
                z0: v.z,
                w: v.width,
                d: v.depth,
                top: v.top,
                defaultRoofHeight: v.top.roof_height ?? 3,
                pick,
                set,
                get,
                shouldSkipCorbel: v.open_shared_walls ? shouldSkipCorbel(v.id) : null,
            });
        }
    }

    // 4d. Multi-Wing Seam Merging (L-shapes / U-shapes / T-shapes with open_shared_walls)
    if (mergedBoxes.length >= 2) {
        const inBoxXZ = (b, x, z) => x >= b.x && x < b.x + b.width && z >= b.z && z < b.z + b.depth;
        const boxesAtY = (x, y, z) => mergedBoxes.filter((b) => inBoxXZ(b, x, z) && y >= b.y && y < b.y + b.height);
        const all8NeighborsInUnion = (x, y, z) => {
            for (let dz = -1; dz <= 1; dz++) {
                for (let dx = -1; dx <= 1; dx++) {
                    if (boxesAtY(x + dx, y, z + dz).length === 0) return false;
                }
            }
            return true;
        };
        const mx0 = Math.min(...mergedBoxes.map((b) => b.x));
        const mx1 = Math.max(...mergedBoxes.map((b) => b.x + b.width - 1));
        const mz0 = Math.min(...mergedBoxes.map((b) => b.z));
        const mz1 = Math.max(...mergedBoxes.map((b) => b.z + b.depth - 1));
        const my0 = Math.min(...mergedBoxes.map((b) => b.y));
        const my1 = Math.max(...mergedBoxes.map((b) => b.y + b.height - 1));

        for (let z = mz0; z <= mz1; z++) {
            for (let x = mx0; x <= mx1; x++) {
                for (let y = my0; y <= my1; y++) {
                    const cov = boxesAtY(x, y, z);
                    if (cov.length === 0) continue;
                    const onAnyBoundary = cov.some(
                        (b) => x === b.x || x === b.x + b.width - 1 || z === b.z || z === b.z + b.depth - 1
                    );
                    if (!onAnyBoundary) continue;
                    if (!all8NeighborsInUnion(x, y, z)) continue;

                    const isFloor = cov.some((b) => (b.floor_levels || []).includes(y - b.y));
                    if (isFloor) {
                        const floorMat = cov.find((b) => b.floor_material)?.floor_material || spec.floor?.material || 'spruce_planks';
                        set(x, y, z, pick(floorMat));
                    } else {
                        set(x, y, z, 'air');
                    }
                }

                // Roof / terrace / parapet seam continuity across equal-height connected wings
                const covAll = mergedBoxes.filter((b) => inBoxXZ(b, x, z));
                if (covAll.length === 0) continue;
                const maxTopY = Math.max(...covAll.map((b) => b.y + b.height));
                const all8AtTop = (() => {
                    for (let dz = -1; dz <= 1; dz++) {
                        for (let dx = -1; dx <= 1; dx++) {
                            const hasWing = mergedBoxes.some(
                                (b) => inBoxXZ(b, x + dx, z + dz) && (b.y + b.height) >= maxTopY
                            );
                            if (!hasWing) return false;
                        }
                    }
                    return true;
                })();
                if (!all8AtTop) continue;

                const topWings = covAll.filter((b) => (b.y + b.height) === maxTopY && b.top);
                if (topWings.length === 0) continue;
                const onTopBoundary = topWings.some(
                    (b) => x === b.x || x === b.x + b.width - 1 || z === b.z || z === b.z + b.depth - 1
                        || (b.top?.corbel_overhang === 1 && (x === b.x - 1 || x === b.x + b.width || z === b.z - 1 || z === b.z + b.depth))
                );
                if (!onTopBoundary) continue;

                const deckWing = topWings.find((b) => ['crenellated', 'terrace', 'flat'].includes(b.top?.style));
                if (deckWing) {
                    const hasCorbel = (deckWing.top.corbel_overhang || 0) === 1;
                    const deckY = hasCorbel ? maxTopY : maxTopY - 1;
                    const deckMat = deckWing.top.terrace_material || deckWing.top.fill_material || 'spruce_planks';
                    for (let ry = maxTopY; ry <= maxTopY + 4; ry++) {
                        set(x, ry, z, 'air');
                    }
                    set(x, deckY, z, pick(deckMat));
                }
            }
        }
    }

    // 5. Openings (windows, doors, recessed arches, and staircase approaches)
    const wallCellForSide = (side, u, outOffset = 0, box = { bx: 0, bz: 0, bw: W, bd: D }) => {
        if (side === 'south') return [box.bx + u, box.bz + box.bd - 1 + outOffset];
        if (side === 'north') return [box.bx + u, box.bz - outOffset];
        if (side === 'west') return [box.bx - outOffset, box.bz + u];
        return [box.bx + box.bw - 1 + outOffset, box.bz + u]; // east
    };

    for (const op of spec.openings || []) {
        if (compoundOnly && !op.volume) continue;
        const tv = op.volume ? volumeMap.get(op.volume) : null;
        const box = tv
            ? { bx: tv.x, by: tv.y, bz: tv.z, bw: tv.width, bd: tv.depth, bh: tv.height }
            : { bx: 0, by: 0, bz: 0, bw: W, bd: D, bh: WH };
        const topObj = tv ? tv.top : spec.roof;
        const topRoofH = tv ? (topObj?.roof_height ?? 3) : RH;
        const inGableFace = topObj?.style === 'gable'
            && ((topObj.ridge_axis === 'z' && (op.side === 'south' || op.side === 'north'))
                || (topObj.ridge_axis === 'x' && (op.side === 'west' || op.side === 'east')));
        const wallTopY = box.by + box.bh;
        const maxBoxY = wallTopY + (inGableFace ? Math.max(0, topRoofH) : 0);
        const sideLen = (op.side === 'south' || op.side === 'north') ? box.bw : box.bd;
        const u0 = Math.max(1, op.x_offset);
        const u1 = Math.min(sideLen - 2, u0 + op.width - 1);
        const y0 = box.by + op.y_from;
        const y1 = Math.min(maxBoxY - 1, y0 + op.height - 1);

        // Frame sides (never overwrite corner columns u=0 or u=sideLen-1, or cut outside gable)
        const sideFrame = op.frame_sides || op.frame;
        const topFrame = op.frame_top || op.frame;
        if (sideFrame) {
            for (let y = y0; y <= y1; y++) {
                if (u0 - 1 >= 1) {
                    const [fx, fz] = wallCellForSide(op.side, u0 - 1, 0, box);
                    if (y < wallTopY || get(fx, y, fz) !== 'air') set(fx, y, fz, pick(sideFrame));
                }
                if (u1 + 1 <= sideLen - 2) {
                    const [fx, fz] = wallCellForSide(op.side, u1 + 1, 0, box);
                    if (y < wallTopY || get(fx, y, fz) !== 'air') set(fx, y, fz, pick(sideFrame));
                }
            }
        }
        if (topFrame && y1 + 1 < maxBoxY) {
            const fStart = sideFrame ? Math.max(1, u0 - 1) : u0;
            const fEnd = sideFrame ? Math.min(sideLen - 2, u1 + 1) : u1;
            let tfMat = pick(topFrame);
            const tfBase = parseBlockString(tfMat).name;
            if (tfBase.endsWith('_stairs')) {
                tfMat = withState(tfMat, { facing: OPPOSITE_SIDE[op.side], half: 'top' });
            } else if (tfBase.endsWith('_slab')) {
                tfMat = withState(tfMat, { type: 'bottom' });
            }
            for (let u = fStart; u <= fEnd; u++) {
                const [fx, fz] = wallCellForSide(op.side, u, 0, box);
                if (y1 + 1 < wallTopY || get(fx, y1 + 1, fz) !== 'air') set(fx, y1 + 1, fz, tfMat);
            }
        }

        const recess = op.recess || 0;
        if (recess > 0) {
            const rMat = op.recess_material || op.frame || 'spruce_planks';
            // Solid plinth/landing below elevated recessed DOORWAY only (never paint under windows!)
            if (op.type === 'door' && y0 > box.by) {
                for (let yy = box.by; yy < y0; yy++) {
                    for (let dOff = 0; dOff >= -recess; dOff--) {
                        for (let u = u0; u <= u1; u++) {
                            const [px, pz] = wallCellForSide(op.side, u, dOff, box);
                            set(px, yy, pz, pick(rMat));
                            protectedCells.add(key(px, yy, pz));
                        }
                    }
                }
            } else if (op.type === 'window' && y0 > box.by) {
                // 1-block interior sill directly beneath recessed glazing so panes are physically supported without painting an exterior plinth
                const sillSupportMat = op.sill || tv?.wall_material || 'stone_bricks';
                for (let dOff = -1; dOff >= -recess; dOff--) {
                    for (let u = u0; u <= u1; u++) {
                        const [px, pz] = wallCellForSide(op.side, u, dOff, box);
                        set(px, y0 - 1, pz, pick(sillSupportMat));
                        protectedCells.add(key(px, y0 - 1, pz));
                    }
                }
            }
            // Carve outer arched alcove + fill recessed back plane
            for (let y = y0; y <= y1; y++) {
                const [ru0, ru1] = archRowSpan(u0, u1, y, y0, y1, op.arch);
                for (let u = ru0; u <= ru1; u++) {
                    for (let dOff = 0; dOff > -recess; dOff--) {
                        const [ax, az] = wallCellForSide(op.side, u, dOff, box);
                        set(ax, y, az, 'air');
                        protectedCells.add(key(ax, y, az));
                    }
                    const [bxCell, bzCell] = wallCellForSide(op.side, u, -recess, box);
                    protectedCells.add(key(bxCell, y, bzCell));
                    set(bxCell, y, bzCell, op.fill === 'air' ? 'air' : pick(rMat));
                    if (op.type === 'door') {
                        const [ix, iz] = wallCellForSide(op.side, u, -recess - 1, box);
                        protectedCells.add(key(ix, y, iz));
                    }
                }
            }
            // Place centered door or window fill on the recessed back plane (-recess)
            if (op.type === 'door' && op.fill !== 'air' && parseBlockString(op.fill).name.includes('door')) {
                const dw = Math.min(op.door_width || Math.min(2, u1 - u0 + 1), u1 - u0 + 1);
                const dStart = u0 + Math.floor(((u1 - u0 + 1) - dw) / 2);
                for (let u = dStart; u < dStart + dw; u++) {
                    const [dx, dz] = wallCellForSide(op.side, u, -recess, box);
                    set(dx, y0, dz, withState(pick(op.fill), { facing: op.side }));
                    if (y0 + 1 <= y1) {
                        set(dx, y0 + 1, dz, withState(pick(op.fill), { facing: op.side, half: 'upper' }));
                    }
                }
            } else if (op.type === 'window' && op.fill !== 'air') {
                for (let y = y0; y <= y1; y++) {
                    const [ru0, ru1] = archRowSpan(u0, u1, y, y0, y1, op.arch);
                    for (let u = ru0; u <= ru1; u++) {
                        const [wx, wz] = wallCellForSide(op.side, u, -recess, box);
                        set(wx, y, wz, pick(op.fill));
                    }
                }
            }
        } else {
            // Standard flush opening (supports arch tapering)
            if (op.type === 'door' && op.fill !== 'air' && parseBlockString(op.fill).name.includes('door') && y0 > box.by) {
                for (let u = u0; u <= u1; u++) {
                    const [sx, sz] = wallCellForSide(op.side, u, 0, box);
                    if (get(sx, y0 - 1, sz) === 'air') set(sx, y0 - 1, sz, pick(op.step || 'stone_bricks'));
                }
            }
            for (let y = y0; y <= y1; y++) {
                const [ru0, ru1] = archRowSpan(u0, u1, y, y0, y1, op.arch);
                for (let u = ru0; u <= ru1; u++) {
                    const [ox, oz] = wallCellForSide(op.side, u, 0, box);
                    if (y >= wallTopY && get(ox, y, oz) === 'air') continue;
                    protectedCells.add(key(ox, y, oz));
                    if (op.type === 'door') {
                        const [cx, cz] = wallCellForSide(op.side, u, 1, box);
                        protectedCells.add(key(cx, y, cz));
                        const [ix, iz] = wallCellForSide(op.side, u, -1, box);
                        protectedCells.add(key(ix, y, iz));
                    }
                    if (op.type === 'door' && op.fill !== 'air' && parseBlockString(op.fill).name.includes('door')) {
                        if (y === y0) set(ox, y, oz, withState(pick(op.fill), { facing: op.side }));
                        else if (y === y0 + 1) set(ox, y, oz, withState(pick(op.fill), { facing: op.side, half: 'upper' }));
                        else set(ox, y, oz, 'air');
                    } else {
                        set(ox, y, oz, op.fill === 'air' ? 'air' : pick(op.fill));
                    }
                }
            }
        }

        // Smart arch_trim: inverted stairs curving the tapered arch shoulders
        if (op.arch_trim && (op.arch === 'pointed' || op.arch === 'rounded')) {
            const trimSample = pick(op.arch_trim);
            const trimBase = parseBlockString(trimSample).name;
            if (trimBase.endsWith('_stairs')) {
                const leftShoulderFacing = (op.side === 'south' || op.side === 'north') ? 'west' : 'north';
                const rightShoulderFacing = (op.side === 'south' || op.side === 'north') ? 'east' : 'south';
                for (let y = y0; y <= y1; y++) {
                    const [ru0, ru1] = archRowSpan(u0, u1, y, y0, y1, op.arch);
                    if (ru0 > u0 && ru0 - 1 >= u0) {
                        const [sx, sz] = wallCellForSide(op.side, ru0 - 1, 0, box);
                        set(sx, y, sz, withState(pick(op.arch_trim), { facing: leftShoulderFacing, half: 'top' }));
                        protectedCells.add(key(sx, y, sz));
                    }
                    if (ru1 < u1 && ru1 + 1 <= u1) {
                        const [sx, sz] = wallCellForSide(op.side, ru1 + 1, 0, box);
                        set(sx, y, sz, withState(pick(op.arch_trim), { facing: rightShoulderFacing, half: 'top' }));
                        protectedCells.add(key(sx, y, sz));
                    }
                }
            }
        }

        // Exterior shutters (open vertical trapdoors flanking left & right window jambs)
        if (op.type === 'window' && op.shutters) {
            const shutterSides = new Set(Array.isArray(op.shutter_sides) ? op.shutter_sides : ['left', 'right']);
            const flipLR = op.side === 'north' || op.side === 'east';
            const viewerLeftU = flipLR ? u1 + 1 : u0 - 1;
            const viewerRightU = flipLR ? u0 - 1 : u1 + 1;
            const shutterUs = [];
            if (shutterSides.has('left')) shutterUs.push(viewerLeftU);
            if (shutterSides.has('right')) shutterUs.push(viewerRightU);
            for (const su of shutterUs) {
                if (su < 0 || su >= sideLen) continue;
                const [sx, sz] = wallCellForSide(op.side, su, 1, box);
                const [bx, bz] = wallCellForSide(op.side, su, 0, box);
                for (let y = y0; y <= y1; y++) {
                    if (y >= wallTopY && get(bx, y, bz) === 'air') continue;
                    if (protectedCells.has(key(sx, y, sz)) || get(sx, y, sz) !== 'air') continue;
                    let shBlk = pick(op.shutters);
                    if (parseBlockString(shBlk).name.endsWith('_trapdoor')) {
                        shBlk = withState(shBlk, { facing: op.side, open: 'true', half: 'bottom' });
                    }
                    set(sx, y, sz, shBlk);
                    protectedCells.add(key(sx, y, sz));
                }
            }
        }

        // Exterior sill / planter / step / multi-step staircase approach
        for (let u = u0; u <= u1; u++) {
            if (op.sill && y0 - 1 >= box.by) {
                const [sx, sz] = wallCellForSide(op.side, u, 0, box);
                if (y0 - 1 < wallTopY || get(sx, y0 - 1, sz) !== 'air') {
                    let sillBlk = pick(op.sill);
                    const sillBase = parseBlockString(sillBlk).name;
                    if (sillBase.endsWith('_stairs')) {
                        sillBlk = withState(sillBlk, { facing: OPPOSITE_SIDE[op.side], half: 'top' });
                    } else if (sillBase.endsWith('_slab')) {
                        sillBlk = withState(sillBlk, { type: 'top' });
                    }
                    set(sx, y0 - 1, sz, sillBlk);
                    protectedCells.add(key(sx, y0 - 1, sz));
                }
            }
            if (op.planter) {
                const [px, pz] = wallCellForSide(op.side, u, 1, box);
                set(px, box.by, pz, pick(op.planter));
                protectedCells.add(key(px, box.by, pz));
                if (op.planter_top) {
                    set(px, box.by + 1, pz, pick(op.planter_top));
                    protectedCells.add(key(px, box.by + 1, pz));
                }
            }
            if (op.step) {
                const [stx, stz] = wallCellForSide(op.side, u, 1, box);
                let stepBlk = pick(op.step);
                if (parseBlockString(stepBlk).name.endsWith('_slab')) {
                    stepBlk = withState(stepBlk, { type: 'bottom' });
                }
                set(stx, box.by, stz, stepBlk);
                protectedCells.add(key(stx, box.by, stz));
            }
        }

        if (op.stairs_approach) {
            const sa = op.stairs_approach;
            const steps = sa.steps;
            const sw = sa.width;
            const sStart = Math.max(0, u0 + Math.floor(((u1 - u0 + 1) - sw) / 2));
            const sEnd = Math.min(sideLen - 1, sStart + sw - 1);
            const stairFacing = OPPOSITE_SIDE[op.side];
            for (let s = 0; s < steps; s++) {
                const outOff = steps - s;
                const stairY = box.by + s;
                for (let u = sStart; u <= sEnd; u++) {
                    const [sx, sz] = wallCellForSide(op.side, u, outOff, box);
                    for (let yy = box.by; yy < stairY; yy++) {
                        set(sx, yy, sz, pick(sa.base_material));
                        protectedCells.add(key(sx, yy, sz));
                    }
                    let stairBlk = pick(sa.material);
                    if (parseBlockString(stairBlk).name.endsWith('_stairs')) {
                        stairBlk = withState(stairBlk, { facing: stairFacing, half: 'bottom' });
                    }
                    set(sx, stairY, sz, stairBlk);
                    protectedCells.add(key(sx, stairY, sz));
                    protectedCells.add(key(sx, stairY + 1, sz));
                    protectedCells.add(key(sx, stairY + 2, sz));
                }
            }
        }
    }

    // 5b. Exterior Awnings / Front Shelters (1 block outside wall, never overwrites protected cells)
    for (const aw of spec.awnings || []) {
        // Vertical support posts
        for (const u of aw.posts || []) {
            const [px, pz] = wallCellForSide(aw.side, u, 1);
            for (let yy = aw.y_base; yy < aw.y; yy++) {
                if (protectedCells.has(key(px, yy, pz))) continue;
                let blk = (yy === aw.y_base && aw.post_base) ? pick(aw.post_base) : pick(aw.post_block);
                const base = parseBlockString(blk).name;
                if (base.includes('log') || base.includes('pillar') || base.includes('stem')) {
                    blk = withState(blk, { axis: 'y' });
                }
                set(px, yy, pz, blk);
                protectedCells.add(key(px, yy, pz));
            }
        }
        // Overhead protruding canopy at y = aw.y
        for (let u = aw.x_from; u <= aw.x_to; u++) {
            const [cx, cz] = wallCellForSide(aw.side, u, 1);
            let rawBlk;
            if (aw.pattern === 'alternating') {
                rawBlk = ((u - aw.x_from) % 2 === 0)
                    ? pick(aw.canopy_material)
                    : (aw.canopy_alt ? pick(aw.canopy_alt) : null);
            } else {
                rawBlk = pick(aw.canopy_material);
            }
            if (!rawBlk || rawBlk === 'air') continue;
            const cName = parseBlockString(rawBlk).name;
            let blk = rawBlk;
            if (cName.endsWith('_trapdoor')) {
                blk = withState(rawBlk, { facing: aw.side, half: 'top', open: 'false' });
            } else if (cName.endsWith('_slab')) {
                blk = withState(rawBlk, { type: 'top' });
            } else if (cName.endsWith('_stairs')) {
                blk = withState(rawBlk, { facing: OPPOSITE_SIDE[aw.side], half: 'top' });
            }
            set(cx, aw.y, cz, blk);
            protectedCells.add(key(cx, aw.y, cz));
        }
    }

    // 5c. Exterior Decorative Helper Layer (1 block outside structural shell, never overwrites protected cells)
    const orientHelperBlock = (blk, side, kind) => {
        const base = parseBlockString(blk).name;
        if (base.includes('log') || base.includes('pillar') || base.includes('stem')) {
            if (kind === 'eave_beam') {
                const axis = (side === 'west' || side === 'east') ? 'x' : 'z';
                return withState(blk, { axis });
            }
            return withState(blk, { axis: 'y' });
        }
        if (base.endsWith('_stairs')) {
            if (kind === 'bracket') return withState(blk, { facing: OPPOSITE_SIDE[side], half: 'top' });
            return withState(blk, { facing: OPPOSITE_SIDE[side], half: 'bottom' });
        }
        if (base.endsWith('_trapdoor')) {
            return withState(blk, { facing: side, half: 'top', open: 'false' });
        }
        if (base.endsWith('_slab')) {
            return withState(blk, { type: 'top' });
        }
        return blk;
    };

    for (const det of spec.exterior_details || []) {
        if (det.kind === 'eave_beam' || det.kind === 'bracket') {
            const [dx, dz] = wallCellForSide(det.side, det.u, 1);
            if (protectedCells.has(key(dx, det.y, dz))) continue;
            const blk = orientHelperBlock(pick(det.block), det.side, det.kind);
            set(dx, det.y, dz, blk);
            protectedCells.add(key(dx, det.y, dz));
            continue;
        }
        if (det.kind === 'fence_strut') {
            const [fx, fz] = wallCellForSide(det.side, det.u, 1);
            for (let yy = det.y_from; yy <= det.y_to; yy++) {
                if (protectedCells.has(key(fx, yy, fz))) continue;
                const rawBlk = (yy === det.y_from && det.base_block) ? pick(det.base_block) : pick(det.block);
                set(fx, yy, fz, orientHelperBlock(rawBlk, det.side, det.kind));
                protectedCells.add(key(fx, yy, fz));
            }
            if (det.cap_block && !protectedCells.has(key(fx, det.y_to + 1, fz))) {
                set(fx, det.y_to + 1, fz, orientHelperBlock(pick(det.cap_block), det.side, 'bracket'));
                protectedCells.add(key(fx, det.y_to + 1, fz));
            }
            continue;
        }
        if (det.kind === 'buttress') {
            const sideLen = (det.side === 'south' || det.side === 'north') ? W : D;
            for (let du = 0; du < det.width; du++) {
                const u = det.u + du;
                if (u < 0 || u >= sideLen) continue;
                const [bx, bz] = wallCellForSide(det.side, u, 1);
                for (let yy = det.y_from; yy <= det.y_to; yy++) {
                    if (protectedCells.has(key(bx, yy, bz))) continue;
                    const rawBlk = (yy === det.y_from && det.base_block) ? pick(det.base_block) : pick(det.block);
                    set(bx, yy, bz, orientHelperBlock(rawBlk, det.side, det.kind));
                    protectedCells.add(key(bx, yy, bz));
                }
                if (det.cap_block && !protectedCells.has(key(bx, det.y_to + 1, bz))) {
                    set(bx, det.y_to + 1, bz, orientHelperBlock(pick(det.cap_block), det.side, det.kind));
                    protectedCells.add(key(bx, det.y_to + 1, bz));
                }
            }
        }
    }

    // 6. Structured Interior (partitions, staircases, ladders, furnishings)
    const interior = spec.interior || {};
    const hasSolidFloor = (x, y, z) => {
        if (y < 0) return true;
        const b = get(x, y, z);
        if (!b || b === 'air') return false;
        const base = parseBlockString(b).name;
        return !base.includes('torch') && !base.endsWith('_carpet') && !(base.includes('lantern') && b.includes('hanging=true'));
    };

    // 6a. Partitions & interior doors
    for (const part of interior.partitions || []) {
        const dx = Math.sign(part.x2 - part.x1);
        const dz = Math.sign(part.z2 - part.z1);
        const steps = Math.max(Math.abs(part.x2 - part.x1), Math.abs(part.z2 - part.z1));
        const doorFacing = Math.abs(part.x2 - part.x1) >= Math.abs(part.z2 - part.z1) ? 'south' : 'east';
        const perpX = Math.abs(part.x2 - part.x1) >= Math.abs(part.z2 - part.z1) ? 0 : 1;
        const perpZ = perpX === 0 ? 1 : 0;

        for (let i = 0; i <= steps; i++) {
            const px = part.x1 + i * dx;
            const pz = part.z1 + i * dz;
            const inDoorSpan = part.door && i >= part.door.offset && i < part.door.offset + part.door.width;
            for (let y = part.y_from; y <= part.y_to; y++) {
                if (inDoorSpan && y < part.y_from + part.door.height) {
                    const dFill = part.door.fill;
                    if (dFill === 'air') {
                        set(px, y, pz, 'air');
                    } else if (parseBlockString(dFill).name.includes('door')) {
                        if (y === part.y_from) set(px, y, pz, withState(pick(dFill), { facing: doorFacing }));
                        else if (y === part.y_from + 1) set(px, y, pz, withState(pick(dFill), { facing: doorFacing, half: 'upper' }));
                        else set(px, y, pz, 'air');
                    } else {
                        set(px, y, pz, pick(dFill));
                    }
                    protectedCells.add(key(px, y, pz));
                    protectedCells.add(key(px + perpX, y, pz + perpZ));
                    protectedCells.add(key(px - perpX, y, pz - perpZ));
                } else if (!protectedCells.has(key(px, y, pz))) {
                    set(px, y, pz, pick(part.material));
                }
            }
        }
    }

    // 6b. Interior staircases (with headroom & upper-floor stairwell cutouts)
    for (const st of interior.staircases || []) {
        const rise = Math.max(1, st.y_to - st.y_from);
        const stepDx = st.facing === 'east' ? 1 : st.facing === 'west' ? -1 : 0;
        const stepDz = st.facing === 'south' ? 1 : st.facing === 'north' ? -1 : 0;
        const wDx = stepDz !== 0 ? 1 : 0;
        const wDz = stepDx !== 0 ? 1 : 0;
        for (let s = 0; s < rise; s++) {
            const stairY = st.y_from + s;
            for (let wOff = 0; wOff < st.width; wOff++) {
                const sx = st.x + s * stepDx + wOff * wDx;
                const sz = st.z + s * stepDz + wOff * wDz;
                for (let yy = st.y_from; yy < stairY; yy++) {
                    if (!protectedCells.has(key(sx, yy, sz)) && hasSolidFloor(sx, yy - 1, sz)) {
                        set(sx, yy, sz, pick(st.base_material));
                    }
                }
                if (!protectedCells.has(key(sx, stairY, sz)) && hasSolidFloor(sx, stairY - 1, sz)) {
                    let stairBlk = pick(st.material);
                    if (parseBlockString(stairBlk).name.endsWith('_stairs')) {
                        stairBlk = withState(stairBlk, { facing: st.facing, half: 'bottom' });
                    }
                    set(sx, stairY, sz, stairBlk);
                    protectedCells.add(key(sx, stairY, sz));
                }
                if (st.cut_ceiling !== false) {
                    for (let hy = stairY + 1; hy <= stairY + 3; hy++) {
                        set(sx, hy, sz, 'air');
                        protectedCells.add(key(sx, hy, sz));
                    }
                }
            }
            if (st.railing && s > 0) {
                const rx = st.x + s * stepDx + st.width * wDx;
                const rz = st.z + s * stepDz + st.width * wDz;
                if (!protectedCells.has(key(rx, stairY + 1, rz)) && hasSolidFloor(rx, stairY, rz)) {
                    set(rx, stairY + 1, rz, pick(st.railing));
                }
            }
        }
        // Clear landing headroom directly at top step exit
        for (let wOff = 0; wOff < st.width; wOff++) {
            const lx = st.x + rise * stepDx + wOff * wDx;
            const lz = st.z + rise * stepDz + wOff * wDz;
            if (st.cut_ceiling !== false) {
                for (let hy = st.y_to; hy <= st.y_to + 2; hy++) {
                    set(lx, hy, lz, 'air');
                    protectedCells.add(key(lx, hy, lz));
                }
            }
        }
    }

    // 6c. Interior ladders (tower access with solid backing & ceiling pass-through)
    for (const lad of interior.ladders || []) {
        const backDir = OPPOSITE_SIDE[lad.facing] || 'north';
        const bDx = backDir === 'east' ? 1 : backDir === 'west' ? -1 : 0;
        const bDz = backDir === 'south' ? 1 : backDir === 'north' ? -1 : 0;
        for (let y = lad.y_from; y <= lad.y_to; y++) {
            const bx = lad.x + bDx;
            const bz = lad.z + bDz;
            if (get(bx, y, bz) === 'air') {
                set(bx, y, bz, pick(lad.backing_material || 'stone_bricks'));
            }
            if (lad.cut_ceiling !== false || get(lad.x, y, lad.z) === 'air') {
                set(lad.x, y, lad.z, withState('ladder', { facing: lad.facing }));
                protectedCells.add(key(lad.x, y, lad.z));
            }
        }
    }

    // 6d. Interior furnishings (grouped furniture clusters, always floor-supported & door-safe)
    const woodPrefixFromMat = (mat) => {
        const b = parseBlockString(mat).name;
        for (const w of ['dark_oak', 'spruce', 'birch', 'jungle', 'acacia', 'mangrove', 'cherry', 'bamboo', 'crimson', 'warped', 'oak']) {
            if (b.startsWith(w + '_')) return w;
        }
        return 'spruce';
    };
    const safePlaceInterior = (x, y, z, blk) => {
        if (protectedCells.has(key(x, y, z))) return false;
        if (!compoundOnly && (x <= 0 || x >= W - 1 || z <= 0 || z >= D - 1)) return false;
        if (get(x, y, z) !== 'air') return false;
        if (!hasSolidFloor(x, y - 1, z)) return false;
        set(x, y, z, blk);
        return true;
    };

    for (const f of interior.furnishings || []) {
        const wood = woodPrefixFromMat(f.material);
        const opp = OPPOSITE_SIDE[f.facing] || 'north';
        if (f.kind === 'rug') {
            const rugBlk = f.accent || 'red_carpet';
            for (let dz = 0; dz < f.depth; dz++) {
                for (let dx = 0; dx < f.width; dx++) {
                    const rx = f.x + dx, rz = f.z + dz;
                    if (!protectedCells.has(key(rx, f.y, rz)) && get(rx, f.y, rz) === 'air' && hasSolidFloor(rx, f.y - 1, rz)) {
                        set(rx, f.y, rz, pick(rugBlk));
                    }
                }
            }
        } else if (f.kind === 'table') {
            const legBlk = `${wood}_fence`;
            const topBlk = withState(f.accent && parseBlockString(f.accent).name.endsWith('_slab') ? f.accent : `${wood}_slab`, { type: 'top' });
            for (let dz = 0; dz < f.depth; dz++) {
                for (let dx = 0; dx < f.width; dx++) {
                    const tx = f.x + dx, tz = f.z + dz;
                    const isCorner = (dx === 0 || dx === f.width - 1) && (dz === 0 || dz === f.depth - 1);
                    if (isCorner || (f.width <= 2 && f.depth <= 2)) {
                        safePlaceInterior(tx, f.y, tz, legBlk);
                    }
                    if (!protectedCells.has(key(tx, f.y + 1, tz)) && get(tx, f.y + 1, tz) === 'air' && (compoundOnly || (tx > 0 && tx < W - 1 && tz > 0 && tz < D - 1)) && hasSolidFloor(tx, f.y - 1, tz)) {
                        set(tx, f.y + 1, tz, topBlk);
                    }
                }
            }
        } else if (f.kind === 'bookshelf_wall') {
            for (let dy = 0; dy < f.height; dy++) {
                for (let dz = 0; dz < f.depth; dz++) {
                    for (let dx = 0; dx < f.width; dx++) {
                        safePlaceInterior(f.x + dx, f.y + dy, f.z + dz, 'bookshelf');
                    }
                }
            }
        } else if (f.kind === 'storage_rack') {
            for (let dy = 0; dy < Math.min(2, f.height); dy++) {
                for (let dz = 0; dz < f.depth; dz++) {
                    for (let dx = 0; dx < f.width; dx++) {
                        const blk = ((dx + dz + dy) % 2 === 0) ? 'barrel' : withState('chest', { facing: f.facing });
                        safePlaceInterior(f.x + dx, f.y + dy, f.z + dz, blk);
                    }
                }
            }
        } else if (f.kind === 'workbench_nook') {
            const stations = ['crafting_table', withState('furnace', { facing: f.facing }), 'barrel', 'anvil'];
            let idx = 0;
            for (let dz = 0; dz < f.depth; dz++) {
                for (let dx = 0; dx < f.width; dx++) {
                    safePlaceInterior(f.x + dx, f.y, f.z + dz, stations[idx % stations.length]);
                    idx++;
                }
            }
        } else if (f.kind === 'hearth') {
            const stoneMat = f.material || 'stone_bricks';
            const midX = Math.floor(f.width / 2);
            for (let dy = 0; dy < Math.max(2, f.height); dy++) {
                for (let dx = 0; dx < f.width; dx++) {
                    const hx = f.x + dx, hz = f.z;
                    if (dy === 0 && dx === midX) {
                        safePlaceInterior(hx, f.y + dy, hz, withState('furnace', { facing: f.facing }));
                    } else if (dy === 1) {
                        const mantel = withState('stone_brick_stairs', { facing: opp, half: 'top' });
                        safePlaceInterior(hx, f.y + dy, hz, mantel);
                    } else {
                        safePlaceInterior(hx, f.y + dy, hz, pick(stoneMat));
                    }
                }
            }
        } else if (f.kind === 'bed') {
            // Hand-build-safe slab + wool bed (no multi-block bed item placement bugs)
            const blanket = f.accent || 'red_wool';
            const frame = withState(`${wood}_slab`, { type: 'bottom' });
            const stepDx = opp === 'east' ? 1 : opp === 'west' ? -1 : 0;
            const stepDz = opp === 'south' ? 1 : opp === 'north' ? -1 : 0;
            safePlaceInterior(f.x, f.y, f.z, frame);
            safePlaceInterior(f.x + stepDx, f.y, f.z + stepDz, 'white_wool');
            safePlaceInterior(f.x + stepDx * 2, f.y, f.z + stepDz * 2, pick(blanket));
        } else if (f.kind === 'chandelier') {
            // Find solid ceiling above (x, y, z) within 1..6 blocks so hanging lantern is 100% supported
            let ceilingY = null;
            for (let cy = f.y + 1; cy <= f.y + 6; cy++) {
                if (hasSolidFloor(f.x, cy, f.z)) {
                    ceilingY = cy;
                    break;
                }
            }
            if (ceilingY !== null && ceilingY >= f.y + 1) {
                for (let cy = ceilingY - 1; cy > f.y; cy--) {
                    if (!protectedCells.has(key(f.x, cy, f.z)) && get(f.x, cy, f.z) === 'air') {
                        set(f.x, cy, f.z, 'chain');
                    }
                }
                if (!protectedCells.has(key(f.x, f.y, f.z)) && get(f.x, f.y, f.z) === 'air') {
                    set(f.x, f.y, f.z, withState('lantern', { hanging: 'true' }));
                }
            }
        }
    }

    // 7. Chimneys (anchor down to WH so shafts never float above the roof)
    const chimneyCells = new Set();
    for (const ch of spec.chimneys || []) {
        const startY = Math.min(ch.y_from, WH);
        for (let y = startY; y <= ch.top_y; y++) {
            const isNeck = Boolean(ch.neck_material) && y === ch.top_y - 1 && (ch.top_y - 1) >= startY;
            const rowMat = isNeck ? ch.neck_material : ch.material;
            for (let dz = 0; dz < ch.depth; dz++) {
                for (let dx = 0; dx < ch.width; dx++) {
                    set(ch.x + dx, y, ch.z + dz, pick(rowMat));
                    chimneyCells.add(key(ch.x + dx, y, ch.z + dz));
                }
            }
        }
        if (ch.cap) {
            for (let dz = 0; dz < ch.depth; dz++) {
                for (let dx = 0; dx < ch.width; dx++) {
                    set(ch.x + dx, ch.top_y + 1, ch.z + dz, pick(ch.cap));
                    chimneyCells.add(key(ch.x + dx, ch.top_y + 1, ch.z + dz));
                    if (ch.cap_top) {
                        set(ch.x + dx, ch.top_y + 2, ch.z + dz, pick(ch.cap_top));
                        chimneyCells.add(key(ch.x + dx, ch.top_y + 2, ch.z + dz));
                    }
                }
            }
        }
    }

    // 8. Overgrowth
    const ovRng = mulberry32((spec.seed || 42) + 991);
    for (const ov of spec.overgrowth || []) {
        if (ov.target === 'roof') {
            const z0 = ov.z_from ?? 0;
            const z1 = ov.z_to ?? D - 1;
            const yMin = ov.y_from ?? roofBaseY;
            const maxRoofOvY = ridgeCapY !== null ? ridgeCapY - 1 : (roofBaseY + RH);
            const yMax = Math.min(ov.y_to ?? maxRoofOvY, maxRoofOvY);
            for (let y = yMin; y <= yMax; y++) {
                for (let z = z0; z <= z1; z++) {
                    for (let x = ov.x_from; x <= ov.x_to; x++) {
                        if (chimneyCells.has(key(x, y, z))) continue;
                        if (get(x, y, z) === 'air') continue;
                        if (ovRng() > ov.density) continue;
                        if (ov.mode === 'on_top') {
                            if (get(x, y + 1, z) === 'air') set(x, y + 1, z, pick(ov.block));
                        } else {
                            set(x, y, z, pick(ov.block));
                        }
                    }
                }
            }
        } else {
            // Wall overgrowth
            const y0 = ov.y_from ?? 0;
            const y1 = ov.y_to ?? WH - 1;
            for (let y = y0; y <= y1; y++) {
                for (let u = ov.x_from; u <= ov.x_to; u++) {
                    if (ovRng() > ov.density) continue;
                    const outOff = ov.mode === 'outside' ? 1 : 0;
                    const [wx, wz] = wallCellForSide(ov.side, u, outOff);
                    if (ov.mode === 'outside') {
                        if (get(wx, y, wz) === 'air') set(wx, y, wz, pick(ov.block));
                    } else if (get(wx, y, wz) !== 'air') {
                        set(wx, y, wz, pick(ov.block));
                    }
                }
            }
        }
    }

    // 9. Exterior / interior props
    for (const p of spec.props || []) {
        if (p.kind === 'lantern' || p.kind === 'torch') {
            const blkRaw = pick(p.block || (p.kind === 'torch' ? 'torch' : 'lantern'));
            const baseName = parseBlockString(blkRaw).name;
            if (baseName.includes('lantern') && p.support_block) {
                if (get(p.x, p.y + 1, p.z) === 'air') {
                    set(p.x, p.y + 1, p.z, pick(p.support_block));
                }
                set(p.x, p.y, p.z, withState(blkRaw, { hanging: 'true' }));
            } else {
                if (p.support_block && p.y > 0 && get(p.x, p.y - 1, p.z) === 'air') {
                    set(p.x, p.y - 1, p.z, pick(p.support_block));
                }
                set(p.x, p.y, p.z, blkRaw);
            }
            continue;
        }
        if (p.kind === 'staircase') {
            const steps = Math.max(1, p.steps || 3);
            const dir = p.facing || 'north';
            const stepDx = dir === 'east' ? 1 : dir === 'west' ? -1 : 0;
            const stepDz = dir === 'south' ? 1 : dir === 'north' ? -1 : 0;
            const baseMat = p.base_material || p.support_block || 'stone_bricks';
            for (let s = 0; s < steps; s++) {
                for (let wOff = 0; wOff < (p.width || 1); wOff++) {
                    const sx = p.x + s * stepDx + (stepDz !== 0 ? wOff : 0);
                    const sz = p.z + s * stepDz + (stepDx !== 0 ? wOff : 0);
                    const sy = p.y + s;
                    for (let yy = p.y; yy < sy; yy++) {
                        if (!protectedCells.has(key(sx, yy, sz))) set(sx, yy, sz, pick(baseMat));
                    }
                    let blk = pick(p.block);
                    if (parseBlockString(blk).name.endsWith('_stairs')) {
                        blk = withState(blk, { facing: dir, half: 'bottom' });
                    }
                    if (!protectedCells.has(key(sx, sy, sz))) set(sx, sy, sz, blk);
                }
            }
            continue;
        }
        const pw = p.width || 1, ph = p.height || 1, pd = p.depth || 1;
        for (let dy = 0; dy < ph; dy++) {
            for (let dz = 0; dz < pd; dz++) {
                for (let dx = 0; dx < pw; dx++) {
                    const px = p.x + dx, py = p.y + dy, pz = p.z + dz;
                    if (protectedCells.has(key(px, py, pz))) continue;
                    let blk = pick(p.block);
                    if (p.facing) blk = withState(blk, { facing: p.facing });
                    set(px, py, pz, blk);
                }
            }
        }
    }

    // 10. Explicit cell_overrides
    for (const ov of spec.cell_overrides || []) {
        set(ov.x, ov.y, ov.z, ov.block === 'air' ? 'air' : pick(ov.block));
    }

    // Compute tight bounding box (minY always 0 so L0 is ground)
    let minX = Infinity, maxX = -Infinity;
    let maxY = 0;
    let minZ = Infinity, maxZ = -Infinity;
    for (const k of grid.keys()) {
        const [x, y, z] = k.split(',').map(Number);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
    }
    if (!Number.isFinite(minX)) {
        minX = 0; maxX = W - 1; minZ = 0; maxZ = D - 1;
    }

    const totalW = maxX - minX + 1;
    const totalD = maxZ - minZ + 1;
    const ox = Math.floor(origin[0]);
    const oy = Math.floor(origin[1]);
    const oz = Math.floor(origin[2]);

    const levels = [];
    for (let y = 0; y <= maxY; y++) {
        const placement = Array.from({ length: totalD }, () => Array(totalW).fill('air'));
        for (let z = minZ; z <= maxZ; z++) {
            for (let x = minX; x <= maxX; x++) {
                const v = grid.get(key(x, y, z));
                if (v) placement[z - minZ][x - minX] = v;
            }
        }
        levels.push({
            level: y,
            coordinates: [ox, oy + y, oz],
            placement,
        });
    }

    const materials = tallyMaterials(levels);
    const totalBlocks = Object.values(materials).reduce((a, b) => a + b, 0);
    const effectiveTimeout = timeout ?? (totalBlocks > 900 ? 2400 : 1500);
    const blueprint = { materials, levels };
    const inv = buildInitialInventory(materials, agentCount);

    const safeTaskId = String(taskId || spec.meta?.name || 'generated_building')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'generated_building';

    const taskData = {
        type: 'construction',
        goal: `Build ${spec.meta?.name || safeTaskId} following the blueprint (${spec.meta?.theme_summary || 'image-guided architectural build'}).`,
        conversation: "Let's share materials and hand-build the blueprint cleanly level by level.",
        agent_count: agentCount,
        timeout: effectiveTimeout,
        blueprint,
        initial_inventory: inv,
    };

    return {
        blueprint,
        taskId: safeTaskId,
        taskData,
        taskFileObject: { [safeTaskId]: taskData },
        bounds: { minX, maxX, minY: 0, maxY, minZ, maxZ, width: totalW, depth: totalD, height: maxY + 1 },
        meta: spec.meta,
    };
}

export function tallyMaterials(levels) {
    const counts = {};
    for (const lvl of levels) {
        for (const row of lvl.placement) {
            for (const cell of row) {
                if (!cell || cell === 'air') continue;
                const base = parseBlockString(cell).name;
                if (!base || base === 'air') continue;
                counts[base] = (counts[base] || 0) + 1;
            }
        }
    }
    return counts;
}

export function buildInitialInventory(materials, agentCount = 2) {
    const tools = { diamond_pickaxe: 1, diamond_axe: 1, diamond_shovel: 1 };
    const inv = {};
    for (let i = 0; i < Math.max(1, agentCount); i++) {
        inv[String(i)] = { ...tools, ...materials };
    }
    return inv;
}
