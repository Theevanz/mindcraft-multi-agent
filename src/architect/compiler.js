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

function compileTopStructure({ x0, y0, z0, w, d, top, defaultRoofHeight, pick, set, get }) {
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
                    let blk;
                    if (isCorbelStair) {
                        let facing = 'north';
                        if (z === zMin && x > xMin && x < xMax) facing = 'south';
                        else if (z === zMax && x > xMin && x < xMax) facing = 'north';
                        else if (x === xMin) facing = 'east';
                        else if (x === xMax) facing = 'west';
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
            const solidCren = top.crenellation_style === 'solid';
            for (let z = zMin; z <= zMax; z++) {
                for (let x = xMin; x <= xMax; x++) {
                    const onPerim = x === xMin || x === xMax || z === zMin || z === zMax;
                    if (!onPerim) continue;
                    if (solidCren) {
                        set(x, crenY, z, pick(cMat));
                        continue;
                    }
                    const isCorner = (x === xMin || x === xMax) && (z === zMin || z === zMax);
                    const onHoriz = (z === zMin || z === zMax) && (x - xMin) % 2 === 0 && x < xMax - 1;
                    const onVert = (x === xMin || x === xMax) && (z - zMin) % 2 === 0 && z < zMax - 1;
                    if (isCorner || onHoriz || onVert) {
                        set(x, crenY, z, pick(cMat));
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
        const span = ridgeAlongX ? d : w;
        const halfSpan = Math.ceil(span / 2);
        const maxSteps = Math.min(Math.max(1, rh), halfSpan + oh);

        for (let k = 0; k < maxSteps; k++) {
            const y = y0 + k;
            const inset = k - oh;

            if (ridgeAlongX) {
                const zLow = z0 + inset;
                const zHigh = z0 + d - 1 - inset;
                if (zLow > zHigh) break;

                for (let x = x0 - oh; x <= x0 + w - 1 + oh; x++) {
                    if (zLow === zHigh) {
                        set(x, y, zLow, pick(top.fill_material));
                    } else {
                        const northBlk = isStairSlope
                            ? withState(pick(top.slope_material), { facing: 'south', half: 'bottom' })
                            : pick(top.slope_material);
                        const southBlk = isStairSlope
                            ? withState(pick(top.slope_material), { facing: 'north', half: 'bottom' })
                            : pick(top.slope_material);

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

                for (let z = z0 - oh; z <= z0 + d - 1 + oh; z++) {
                    const isSlopeEdge = xLow !== xHigh;
                    const westBlk = isStairSlope && isSlopeEdge
                        ? withState(pick(top.slope_material), { facing: 'east', half: 'bottom' })
                        : pick(top.slope_material);
                    const eastBlk = isStairSlope && isSlopeEdge
                        ? withState(pick(top.slope_material), { facing: 'west', half: 'bottom' })
                        : pick(top.slope_material);

                    set(xLow, y, z, westBlk);
                    set(xHigh, y, z, eastBlk);

                    if (z >= z0 && z <= z0 + d - 1) {
                        if (xLow + 1 <= x0 + w - 1 && xLow + 1 < xHigh) set(xLow + 1, y, z, pick(top.fill_material));
                        if (xHigh - 1 >= x0 && xHigh - 1 > xLow) set(xHigh - 1, y, z, pick(top.fill_material));
                        if (xLow === xHigh) set(xLow, y, z, pick(top.fill_material));
                    }
                }

                const gMat = top.gable_fill || top.fill_material;
                for (let x = Math.max(x0, xLow + 1); x <= Math.min(x0 + w - 1, xHigh - 1); x++) {
                    set(x, y, z0, pick(gMat));
                    set(x, y, z0 + d - 1, pick(gMat));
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

    // 1. Optional interior floor(s) (y=0 plus any multi-story levels)
    const floorYs = Array.isArray(spec.floor?.levels)
        ? spec.floor.levels
        : (spec.floor?.enabled ? [0] : []);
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

    // 3. Helper for corner posts (applied after trim & openings so corners stay intact)
    const applyCorners = () => {
        if (!spec.walls.corners) return;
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

    // 4b. Main Building Roof (compiled before volumes & openings so towers/openings cut cleanly)
    const roofBaseY = WH;
    const { ridgeCapY } = compileTopStructure({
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

    // 4c. Compositional Volumes (towers, forebuildings, wings, upper tiers)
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
            });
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
        const tv = op.volume ? volumeMap.get(op.volume) : null;
        const box = tv
            ? { bx: tv.x, by: tv.y, bz: tv.z, bw: tv.width, bd: tv.depth, bh: tv.height }
            : { bx: 0, by: 0, bz: 0, bw: W, bd: D, bh: WH };
        const sideLen = (op.side === 'south' || op.side === 'north') ? box.bw : box.bd;
        const u0 = Math.max(1, op.x_offset);
        const u1 = Math.min(sideLen - 2, u0 + op.width - 1);
        const y0 = box.by + op.y_from;
        const y1 = Math.min(box.by + box.bh - 1, y0 + op.height - 1);

        // Frame sides (never overwrite corner columns u=0 or u=sideLen-1)
        const sideFrame = op.frame_sides || op.frame;
        const topFrame = op.frame_top || op.frame;
        if (sideFrame) {
            for (let y = y0; y <= y1; y++) {
                if (u0 - 1 >= 1) {
                    const [fx, fz] = wallCellForSide(op.side, u0 - 1, 0, box);
                    set(fx, y, fz, pick(sideFrame));
                }
                if (u1 + 1 <= sideLen - 2) {
                    const [fx, fz] = wallCellForSide(op.side, u1 + 1, 0, box);
                    set(fx, y, fz, pick(sideFrame));
                }
            }
        }
        if (topFrame && y1 + 1 < box.by + box.bh) {
            const fStart = sideFrame ? Math.max(1, u0 - 1) : u0;
            const fEnd = sideFrame ? Math.min(sideLen - 2, u1 + 1) : u1;
            for (let u = fStart; u <= fEnd; u++) {
                const [fx, fz] = wallCellForSide(op.side, u, 0, box);
                set(fx, y1 + 1, fz, pick(topFrame));
            }
        }

        const recess = op.recess || 0;
        if (recess > 0) {
            const rMat = op.recess_material || op.frame || 'spruce_planks';
            // Solid plinth/landing below elevated recessed opening
            if (y0 > box.by) {
                for (let yy = box.by; yy < y0; yy++) {
                    for (let dOff = 0; dOff >= -recess; dOff--) {
                        for (let u = u0; u <= u1; u++) {
                            const [px, pz] = wallCellForSide(op.side, u, dOff, box);
                            set(px, yy, pz, pick(rMat));
                            protectedCells.add(key(px, yy, pz));
                        }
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
                    protectedCells.add(key(ox, y, oz));
                    if (op.type === 'door') {
                        const [cx, cz] = wallCellForSide(op.side, u, 1, box);
                        protectedCells.add(key(cx, y, cz));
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

        // Exterior sill / planter / step / multi-step staircase approach
        for (let u = u0; u <= u1; u++) {
            if (op.sill && y0 - 1 >= box.by) {
                const [sx, sz] = wallCellForSide(op.side, u, 0, box);
                set(sx, y0 - 1, sz, pick(op.sill));
                protectedCells.add(key(sx, y0 - 1, sz));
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

    // 7. Chimneys (anchor down to WH so shafts never float above the roof)
    const chimneyCells = new Set();
    for (const ch of spec.chimneys || []) {
        const startY = Math.min(ch.y_from, WH);
        for (let y = startY; y <= ch.top_y; y++) {
            for (let dz = 0; dz < ch.depth; dz++) {
                for (let dx = 0; dx < ch.width; dx++) {
                    set(ch.x + dx, y, ch.z + dz, pick(ch.material));
                    chimneyCells.add(key(ch.x + dx, y, ch.z + dz));
                }
            }
        }
        if (ch.cap) {
            set(ch.x, ch.top_y + 1, ch.z, pick(ch.cap));
            chimneyCells.add(key(ch.x, ch.top_y + 1, ch.z));
            if (ch.cap_top) {
                set(ch.x, ch.top_y + 2, ch.z, pick(ch.cap_top));
                chimneyCells.add(key(ch.x, ch.top_y + 2, ch.z));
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
