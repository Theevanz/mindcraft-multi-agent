/**
 * Blueprint Structural & Registry Auditor:
 * Verifies every cell against Minecraft 1.21.4 block/item registries,
 * guards against gravity-over-air blocks, and runs the physical support BFS
 * invariant (same rule proven in experiments/tools/generate_castle.py).
 */
import { mcData } from './texture_resolver.js';
import { parseBlockString } from './spec_schema.js';
import { tallyMaterials } from './compiler.js';

const GRAVITY_REPAIRS = {
    sand: 'smooth_sandstone',
    red_sand: 'red_sandstone',
    gravel: 'cobblestone',
};

function isSolidSupport(rawCell) {
    if (!rawCell || rawCell === 'air') return false;
    const base = parseBlockString(rawCell).name;
    if (base === 'air' || base.includes('torch') || base === 'vine' || base.endsWith('_carpet')) return false;
    if (base.includes('lantern') && rawCell.includes('hanging=true')) return false;
    return true;
}

export function auditBlueprint(blueprint, { autoRepair = true } = {}) {
    const levels = blueprint?.levels || [];
    if (levels.length === 0) {
        return {
            valid: false,
            totalBlocks: 0,
            levelsCount: 0,
            invalidBlocks: ['Blueprint has 0 levels'],
            unsupportedCells: [],
            gravityWarnings: [],
            repairs: [],
        };
    }

    const H = levels[0].placement.length;
    const W = levels[0].placement[0].length;
    const invalidBlocks = [];
    const gravityWarnings = [];
    const repairs = [];

    // 1. Registry + gravity check
    for (let n = 0; n < levels.length; n++) {
        const grid = levels[n].placement;
        for (let z = 0; z < H; z++) {
            for (let x = 0; x < W; x++) {
                const raw = grid[z][x];
                if (!raw || raw === 'air') continue;
                const { name } = parseBlockString(raw);
                if (!mcData.blocksByName[name] || !mcData.itemsByName[name]) {
                    invalidBlocks.push({ level: n, x, z, block: raw });
                    if (autoRepair) {
                        grid[z][x] = 'stone_bricks';
                        repairs.push(`L${n}(${x},${z}) invalid "${raw}" -> stone_bricks`);
                    }
                }
                if (n > 0 && (GRAVITY_REPAIRS[name] || name.endsWith('_concrete_powder'))) {
                    const below = levels[n - 1].placement[z][x];
                    if (!isSolidSupport(below)) {
                        gravityWarnings.push({ level: n, x, z, block: raw });
                        if (autoRepair) {
                            const repl = GRAVITY_REPAIRS[name] || name.replace('_concrete_powder', '_concrete');
                            grid[z][x] = repl;
                            repairs.push(`L${n}(${x},${z}) gravity "${raw}" over air -> ${repl}`);
                        }
                    }
                }
            }
        }
    }

    // 2. Physical support BFS audit (optionally auto-repair floating cells once)
    const runSupportBfs = () => {
        const unsupported = [];
        for (let n = 0; n < levels.length; n++) {
            const grid = levels[n].placement;
            const seeds = new Set();
            if (n === 0) {
                for (let z = 0; z < H; z++) {
                    for (let x = 0; x < W; x++) {
                        if (grid[z][x] && grid[z][x] !== 'air') seeds.add(`${x},${z}`);
                    }
                }
            } else {
                const prev = levels[n - 1].placement;
                const next = levels[n + 1]?.placement;
                for (let z = 0; z < H; z++) {
                    for (let x = 0; x < W; x++) {
                        const cell = grid[z][x];
                        if (!cell || cell === 'air') continue;
                        const base = parseBlockString(cell).name;
                        const prevBase = parseBlockString(prev[z][x]).name;
                        if (base.includes('door') && prevBase.includes('door')) continue;
                        if (isSolidSupport(prev[z][x])) {
                            seeds.add(`${x},${z}`);
                        } else if (cell.includes('hanging=true') || base === 'chain') {
                            // Hanging lanterns and chains can be supported from a solid ceiling/fence above
                            for (let ny = n + 1; ny < levels.length; ny++) {
                                const above = levels[ny].placement[z][x];
                                if (!above || above === 'air') break;
                                const aboveBase = parseBlockString(above).name;
                                if (aboveBase === 'chain') continue;
                                if (isSolidSupport(above)) seeds.add(`${x},${z}`);
                                break;
                            }
                        }
                    }
                }
            }

            const seen = new Set(seeds);
            const q = [...seeds].map((s) => s.split(',').map(Number));
            while (q.length > 0) {
                const [x, z] = q.shift();
                for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
                    if (nx < 0 || nx >= W || nz < 0 || nz >= H) continue;
                    const k = `${nx},${nz}`;
                    if (!seen.has(k) && grid[nz][nx] && grid[nz][nx] !== 'air') {
                        seen.add(k);
                        q.push([nx, nz]);
                    }
                }
            }

            for (let z = 0; z < H; z++) {
                for (let x = 0; x < W; x++) {
                    const cell = grid[z][x];
                    if (!cell || cell === 'air') continue;
                    const base = parseBlockString(cell).name;
                    const prevBase = n > 0 ? parseBlockString(levels[n - 1].placement[z][x]).name : 'air';
                    if (base.includes('door') && n > 0 && prevBase.includes('door')) continue;
                    if (!seen.has(`${x},${z}`)) {
                        unsupported.push({ level: n, x, z, block: cell });
                    }
                }
            }
        }
        return unsupported;
    };

    let unsupportedCells = runSupportBfs();
    if (unsupportedCells.length > 0 && autoRepair) {
        for (const u of unsupportedCells) {
            if (u.level === 1 && levels[0].placement[u.z][u.x] === 'air') {
                // Drop floating y=1 prop onto ground y=0
                levels[0].placement[u.z][u.x] = levels[1].placement[u.z][u.x];
                levels[1].placement[u.z][u.x] = 'air';
                repairs.push(`Dropped floating L1(${u.x},${u.z}) "${u.block}" to L0`);
            } else {
                // Remove isolated unplaceable floating block
                levels[u.level].placement[u.z][u.x] = 'air';
                repairs.push(`Removed unsupported L${u.level}(${u.x},${u.z}) "${u.block}"`);
            }
        }
        unsupportedCells = runSupportBfs();
    }

    blueprint.materials = tallyMaterials(levels);
    const totalBlocks = Object.values(blueprint.materials).reduce((a, b) => a + b, 0);

    return {
        valid: invalidBlocks.length === 0 && unsupportedCells.length === 0 && totalBlocks > 0,
        totalBlocks,
        levelsCount: levels.length,
        footprint: `${W}x${H}`,
        invalidBlocks,
        unsupportedCells,
        gravityWarnings,
        repairs,
    };
}

/**
 * Deterministic Functional & Spatial Coherence Auditor:
 * Checks architectural logic (stairs -> unobstructed door, balcony protrusion & Level 2 access,
 * volume vs opening collisions, multi-story floors, staircase-to-nowhere props).
 */
export function auditFunctionalCoherence(spec, blueprint, schemaWarnings = [], bounds = null) {
    const issues = [];
    const dims = spec?.dimensions || {};
    const W = dims.width || 0;
    const D = dims.depth || 0;
    const WH = dims.wall_height || 0;
    const compoundOnly = Boolean(dims.compound_only);
    const volumes = spec?.volumes || [];
    const openings = spec?.openings || [];
    const props = spec?.props || [];
    const interior = spec?.interior || {};

    // 1. Surface schema stairs-to-door elevation, duplicate volume & palette coherence warnings
    for (const w of schemaWarnings || []) {
        if (typeof w !== 'string') continue;
        if (w.includes('buried behind') || w.includes('too short for')) {
            issues.push({ severity: 'WARNING', code: 'STAIRS_DOOR_ELEVATION', message: w });
        } else if (w.includes('DUPLICATE_MAIN_VOLUME')) {
            issues.push({ severity: 'WARNING', code: 'DUPLICATE_MAIN_VOLUME', message: w });
        } else if (w.includes('INCOHERENT_PALETTE')) {
            issues.push({ severity: 'WARNING', code: 'INCOHERENT_PALETTE', message: w });
        } else if (w.includes('OPENING_CLAMPED')) {
            issues.push({ severity: 'WARNING', code: 'OPENING_CLAMPED', message: w });
        }
    }

    // 2. Direct stairs-to-door elevation & cramped arch check
    for (const op of openings) {
        if (op.stairs_approach) {
            if (op.y_from < op.stairs_approach.steps) {
                issues.push({
                    severity: 'CRITICAL',
                    code: 'STAIRS_BURIED_DOOR',
                    message: `Opening (${op.type} ${op.side} x=${op.x_offset}) at y_from=${op.y_from} is buried behind ${op.stairs_approach.steps}-step stairs_approach.`,
                });
            }
            if (op.arch && op.arch !== 'none' && op.height < 4) {
                issues.push({
                    severity: 'WARNING',
                    code: 'CRAMPED_ARCH',
                    message: `Arched opening at ${op.side} x=${op.x_offset} only has height=${op.height} above stairs; increase wall_height so arch has height 5-6.`,
                });
            }
        }
    }

    // 3. Protruding balcony / forebuilding depth & Level 2 access doorway check
    for (const v of volumes) {
        if (compoundOnly || v.open_shared_walls) continue;
        const pSouth = v.z < D + 2 ? (v.z + v.depth) - D : 0;
        const pNorth = v.z + v.depth > -2 ? -v.z : 0;
        const pWest = v.x + v.width > -2 ? -v.x : 0;
        const pEast = v.x < W + 2 ? (v.x + v.width) - W : 0;
        const candidates = [
            { side: 'south', prot: pSouth },
            { side: 'north', prot: pNorth },
            { side: 'west', prot: pWest },
            { side: 'east', prot: pEast },
        ].sort((a, b) => b.prot - a.prot);
        const topProt = candidates[0];
        if (!topProt || topProt.prot <= 0) continue;

        if (topProt.prot === 1 && v.y === 0 && v.height < WH && v.top && ['terrace', 'crenellated'].includes(v.top.style)) {
            issues.push({
                severity: 'WARNING',
                code: 'SHALLOW_BALCONY_PROTRUSION',
                message: `Volume '${v.id}' only protrudes 1 block past the main ${topProt.side} wall (z=${v.z}, depth=${v.depth} vs main depth=${D}). A walkable balcony/forebuilding needs 2-3+ blocks of protrusion (e.g. z=${D - 1}, depth=3..4 or z=${D}, depth=3).`,
            });
        }

        if (v.top && ['terrace', 'crenellated'].includes(v.top.style) && (v.y + v.height) < WH) {
            const vTopY = v.y + v.height;
            const vSpanStart = (topProt.side === 'south' || topProt.side === 'north') ? v.x : v.z;
            const vSpanEnd = vSpanStart + ((topProt.side === 'south' || topProt.side === 'north') ? v.width : v.depth) - 1;
            const hasAccess = openings.some((op) => {
                if (op.volume || op.side !== topProt.side) return false;
                const opStart = op.x_offset;
                const opEnd = op.x_offset + op.width - 1;
                const overlaps = opStart <= vSpanEnd && opEnd >= vSpanStart;
                return overlaps && op.y_from >= vTopY - 2 && op.y_from <= vTopY + 1;
            });
            if (!hasAccess) {
                issues.push({
                    severity: 'WARNING',
                    code: 'BALCONY_NO_ACCESS',
                    message: `Volume '${v.id}' forms a walkable balcony/terrace at y=${vTopY}, but there is no doorway on the main ${topProt.side} wall leading onto it. Add a Level 2 access doorway (and ensure wall_height & floor.levels support Level 2).`,
                });
            }
        }
    }

    // 4. Main-building opening blocked by protruding volume
    for (const op of openings) {
        if (op.volume || compoundOnly) continue;
        let ex0, ex1, ez0, ez1;
        if (op.side === 'south') { ex0 = op.x_offset; ex1 = op.x_offset + op.width - 1; ez0 = D; ez1 = D; }
        else if (op.side === 'north') { ex0 = op.x_offset; ex1 = op.x_offset + op.width - 1; ez0 = -1; ez1 = -1; }
        else if (op.side === 'west') { ex0 = -1; ex1 = -1; ez0 = op.x_offset; ez1 = op.x_offset + op.width - 1; }
        else { ex0 = W; ex1 = W; ez0 = op.x_offset; ez1 = op.x_offset + op.width - 1; }
        const ey0 = op.y_from;
        const ey1 = op.y_from + op.height - 1;

        for (const v of volumes) {
            const vx0 = v.x, vx1 = v.x + v.width - 1;
            const vy0 = v.y, vy1 = v.y + v.height - 1;
            const vz0 = v.z, vz1 = v.z + v.depth - 1;
            if (ex0 <= vx1 && ex1 >= vx0 && ez0 <= vz1 && ez1 >= vz0 && ey0 <= vy1 && ey1 >= vy0) {
                issues.push({
                    severity: 'CRITICAL',
                    code: 'VOLUME_BLOCKS_OPENING',
                    message: `Volume '${v.id}' physically overlaps/blocks the ${op.side} ${op.type} at x=${op.x_offset}..${op.x_offset + op.width - 1}, y=${op.y_from}.`,
                });
            }
        }
    }

    // 4a. Opening-vs-opening overlap on the same face
    for (let i = 0; i < openings.length; i++) {
        const a = openings[i];
        const ax0 = a.x_offset;
        const ax1 = a.x_offset + a.width - 1;
        const ay0 = a.y_from;
        const ay1 = a.y_from + a.height - 1;
        for (let j = i + 1; j < openings.length; j++) {
            const b = openings[j];
            if ((a.volume || null) !== (b.volume || null) || a.side !== b.side) continue;
            const bx0 = b.x_offset;
            const bx1 = b.x_offset + b.width - 1;
            const by0 = b.y_from;
            const by1 = b.y_from + b.height - 1;
            if (ax0 <= bx1 && ax1 >= bx0 && ay0 <= by1 && ay1 >= by0) {
                issues.push({
                    severity: 'WARNING',
                    code: 'OPENING_OVERLAP',
                    message: `Opening (${a.type} ${a.side}${a.volume ? ` vol=${a.volume}` : ''} x=${ax0}..${ax1}, y=${ay0}..${ay1}) overlaps opening (${b.type} ${b.side}${b.volume ? ` vol=${b.volume}` : ''} x=${bx0}..${bx1}, y=${by0}..${by1}); shift x_offset or widen the wall so neither overwrites the other.`,
                });
            }
        }
    }

    // 4b. Stacked flat-box roof anti-pattern when pitched roof is expected
    if (['gable', 'hip', 'pyramid', 'shed'].includes(spec?.roof?.style)) {
        const stackedRoofVols = volumes.filter((v) => v.y >= Math.max(1, WH - 1) && (!v.top || v.top.style === 'flat'));
        if (stackedRoofVols.length >= 2) {
            issues.push({
                severity: 'WARNING',
                code: 'STACKED_FLAT_ROOF_VOLUMES',
                message: `Found ${stackedRoofVols.length} flat-topped volumes stacked at/above wall_height (${stackedRoofVols.map((v) => v.id).join(', ')}); use roof.style='${spec.roof.style}' + roof_height + roof.pitch instead of stacking flat boxes.`,
            });
        }
    }

    // 5. Multi-story interior floor & vertical access advisories
    if (!compoundOnly && WH >= 8 && (spec?.floor?.levels?.length || 0) < 2) {
        issues.push({
            severity: 'INFO',
            code: 'MISSING_UPPER_FLOOR',
            message: `Main wall_height=${WH} spans 2 stories, but floor.levels is [${(spec?.floor?.levels || []).join(',')}]; consider adding a Level 2 floor (e.g. [0, ${Math.floor(WH / 2)}]).`,
        });
    }
    const hasMultiStory = (spec?.floor?.levels?.length || 0) >= 2
        || volumes.some((v) => (v.floor_levels?.length || 0) >= 2);
    const hasVerticalAccess = (interior.staircases?.length || 0) > 0
        || (interior.ladders?.length || 0) > 0
        || props.some((p) => p.kind === 'staircase');
    if (hasMultiStory && !hasVerticalAccess) {
        issues.push({
            severity: 'INFO',
            code: 'INTERIOR_NO_VERTICAL_ACCESS',
            message: 'Multi-story building has floor_levels >= 2 but no interior staircases or ladders connecting floors.',
        });
    }

    // 6. Standalone staircase prop landing into solid wall
    if (blueprint?.levels && bounds) {
        for (const p of props) {
            if (p.kind !== 'staircase') continue;
            const steps = Math.max(1, p.steps || 3);
            const dir = p.facing || 'north';
            const stepDx = dir === 'east' ? 1 : dir === 'west' ? -1 : 0;
            const stepDz = dir === 'south' ? 1 : dir === 'north' ? -1 : 0;
            const topX = p.x + steps * stepDx;
            const topZ = p.z + steps * stepDz;
            const topY = p.y + steps;
            const lx = topX - bounds.minX;
            const lz = topZ - bounds.minZ;
            const c0 = blueprint.levels[topY]?.placement?.[lz]?.[lx] || 'air';
            const c1 = blueprint.levels[topY + 1]?.placement?.[lz]?.[lx] || 'air';
            if (c0 !== 'air' && c1 !== 'air' && !c0.includes('door') && !c1.includes('door')) {
                issues.push({
                    severity: 'WARNING',
                    code: 'STAIRCASE_TO_NOWHERE',
                    message: `Staircase prop at (${p.x},${p.y},${p.z}) ascends to (${topX},${topY},${topZ}) into a solid wall with no doorway/opening.`,
                });
            }
        }
    }

    const criticalCount = issues.filter((i) => i.severity === 'CRITICAL').length;
    const warningCount = issues.filter((i) => i.severity === 'WARNING').length;
    return {
        ok: criticalCount === 0,
        criticalCount,
        warningCount,
        issues,
    };
}
