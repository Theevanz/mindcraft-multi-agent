/**
 * P11 Direct Voxel Compiler & Surgical Patch Engine:
 * Converts explicit 3D Y-slice voxel grids (with a short token legend) directly
 * into verified Mindcraft { materials, levels } blueprints and applies surgical
 * coordinate patches (`set`, `fill`, `replace_layer`, `clear_box`) with safe
 * bounds expansion and door-half consistency.
 */
import { loadBlockCatalog } from './palette_lookup.js';
import { mcData } from './texture_resolver.js';
import { parseBlockString, resolveMaterialRef } from './spec_schema.js';
import { tallyMaterials, buildInitialInventory } from './compiler.js';

function resolveVoxelBlockString(raw, catalog) {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed === 'air') return 'air';
    const resolved = resolveMaterialRef(trimmed, new Set(), catalog, null);
    if (resolved) return resolved;
    const { name, statesStr } = parseBlockString(trimmed);
    const normalized = name.replace(/[\s-]+/g, '_');
    if (mcData.blocksByName[normalized] && mcData.itemsByName[normalized]) {
        return `${normalized}${statesStr}`;
    }
    return null;
}

function clampInt(val, fallback, lo, hi) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
}

function ensureLeavesPersistent(blockStr) {
    const { name, statesStr } = parseBlockString(blockStr);
    if (name.endsWith('_leaves') && !statesStr.includes('persistent=')) {
        const inner = statesStr ? `${statesStr.slice(1, -1)},persistent=true` : 'persistent=true';
        return `${name}[${inner}]`;
    }
    return blockStr;
}

function parseStatesMap(blockStr) {
    const m = String(blockStr || '').match(/\[([^\]]+)\]/);
    const out = {};
    if (!m) return out;
    for (const pair of m[1].split(',')) {
        const [k, v] = pair.split('=').map((s) => s.trim());
        if (k && v) out[k] = v;
    }
    return out;
}

function formatBlockWithStates(name, states) {
    const entries = Object.entries(states).filter(([, v]) => v !== undefined && v !== null && v !== '');
    return entries.length > 0
        ? `${name}[${entries.map(([k, v]) => `${k}=${v}`).join(',')}]`
        : name;
}

/**
 * Validate and normalize a token -> Minecraft 1.21.4 block[states] legend.
 */
export function normalizeBlockLegend(rawLegend, catalog = loadBlockCatalog()) {
    const legend = { '.': 'air', AIR: 'air' };
    const warnings = [];
    const emptySet = new Set();
    if (!rawLegend || typeof rawLegend !== 'object') {
        return { legend, warnings };
    }

    for (const [rawTok, rawBlock] of Object.entries(rawLegend)) {
        const tok = String(rawTok || '').trim();
        if (!tok) continue;
        if (tok === '.' || tok.toUpperCase() === 'AIR') {
            legend[tok] = 'air';
            continue;
        }
        if (typeof rawBlock !== 'string' || !rawBlock.trim()) {
            warnings.push(`Legend token "${tok}" had non-string block; skipped.`);
            continue;
        }
        const trimmed = rawBlock.trim();
        if (trimmed === 'air') {
            legend[tok] = 'air';
            continue;
        }
        const resolved = resolveVoxelBlockString(trimmed, catalog);
        if (!resolved) {
            warnings.push(`Legend token "${tok}" dropped unknown block "${trimmed}".`);
            continue;
        }
        if (resolved !== trimmed) {
            warnings.push(`Legend token "${tok}" normalized "${trimmed}" -> "${resolved}".`);
        }
        legend[tok] = ensureLeavesPersistent(resolved);
    }

    return { legend, warnings };
}

function resolveVoxelToken(tok, legend, catalog, warnings) {
    const s = String(tok ?? '.').trim();
    if (!s || s === '.' || s.toUpperCase() === 'AIR' || s === 'air') return 'air';
    if (legend[s]) return legend[s];
    const resolved = resolveVoxelBlockString(s, catalog);
    if (resolved) return ensureLeavesPersistent(resolved);
    warnings.push(`Unknown voxel token "${s}" replaced with "air".`);
    return 'air';
}

function parseRowTokens(row, width) {
    let tokens;
    if (Array.isArray(row)) {
        tokens = row.map((t) => String(t ?? '.').trim() || '.');
    } else if (typeof row === 'string') {
        const t = row.trim();
        tokens = t ? t.split(/\s+/) : [];
    } else {
        tokens = [];
    }
    const out = new Array(width).fill('.');
    for (let x = 0; x < Math.min(width, tokens.length); x++) {
        out[x] = tokens[x];
    }
    return out;
}

function buildResolvedGrid(voxelData, catalog) {
    const src = (voxelData && typeof voxelData === 'object') ? voxelData : {};
    const rawLevels = Array.isArray(src.levels) ? src.levels : [];
    const dims = src.dimensions || {};
    const W = clampInt(dims.width, 7, 3, 32);
    const D = clampInt(dims.depth, 9, 3, 32);
    const H = clampInt(dims.height ?? rawLevels.length, Math.max(2, rawLevels.length || 2), 2, 32);

    const { legend, warnings } = normalizeBlockLegend(src.legend, catalog);
    const grid = Array.from({ length: H }, () =>
        Array.from({ length: D }, () => Array(W).fill('air'))
    );

    for (let y = 0; y < Math.min(H, rawLevels.length); y++) {
        const rawSlice = Array.isArray(rawLevels[y]) ? rawLevels[y] : [];
        for (let z = 0; z < Math.min(D, rawSlice.length); z++) {
            const toks = parseRowTokens(rawSlice[z], W);
            for (let x = 0; x < W; x++) {
                grid[y][z][x] = resolveVoxelToken(toks[x], legend, catalog, warnings);
            }
        }
    }

    return { grid, W, D, H, legend, warnings };
}

function enforceDoorConsistency(grid, W, D, H) {
    for (let y = 0; y < H; y++) {
        for (let z = 0; z < D; z++) {
            for (let x = 0; x < W; x++) {
                const cell = grid[y][z][x];
                if (!cell || cell === 'air') continue;
                const { name } = parseBlockString(cell);
                if (!name.endsWith('_door')) continue;
                const st = parseStatesMap(cell);
                if (st.half === 'upper') continue;

                const facing = st.facing || (z >= D - 2 ? 'south' : z <= 1 ? 'north' : x <= 1 ? 'west' : x >= W - 2 ? 'east' : 'south');
                const lowerSt = { ...st, facing };
                delete lowerSt.half;
                grid[y][z][x] = formatBlockWithStates(name, lowerSt);

                if (y + 1 < H) {
                    grid[y + 1][z][x] = formatBlockWithStates(name, { facing, half: 'upper' });
                }
            }
        }
    }
}

/**
 * Compile a direct Y-slice voxel grid into a standard Mindcraft blueprint + task object.
 */
export function compileVoxelGridToBlueprint(
    voxelData,
    catalog = loadBlockCatalog(),
    { origin = [0, -60, 0], agentCount = 2, taskId = 'voxel_build', name = null, themeSummary = '', timeout = null } = {}
) {
    const { grid, W, D, H, legend, warnings } = buildResolvedGrid(voxelData, catalog);
    enforceDoorConsistency(grid, W, D, H);

    // Trim trailing all-air top levels while keeping at least 2 levels
    let maxNonAirY = 1;
    for (let y = H - 1; y >= 2; y--) {
        let hasBlock = false;
        for (let z = 0; z < D && !hasBlock; z++) {
            for (let x = 0; x < W; x++) {
                if (grid[y][z][x] !== 'air') {
                    hasBlock = true;
                    break;
                }
            }
        }
        if (hasBlock) {
            maxNonAirY = y;
            break;
        }
    }

    const ox = Math.floor(origin[0]);
    const oy = Math.floor(origin[1]);
    const oz = Math.floor(origin[2]);

    const levels = [];
    for (let y = 0; y <= maxNonAirY; y++) {
        levels.push({
            level: y,
            coordinates: [ox, oy + y, oz],
            placement: grid[y].map((row) => [...row]),
        });
    }

    const materials = tallyMaterials(levels);
    const totalBlocks = Object.values(materials).reduce((a, b) => a + b, 0);
    const effectiveTimeout = timeout ?? (totalBlocks > 900 ? 2400 : 1500);
    const blueprint = { materials, levels };
    const inv = buildInitialInventory(materials, agentCount);

    const safeTaskId = String(taskId || name || 'voxel_build')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'voxel_build';

    const taskData = {
        type: 'construction',
        goal: `Build ${name || safeTaskId} following the blueprint (${themeSummary || 'multi-view voxel reconstruction'}).`,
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
        bounds: {
            minX: 0,
            maxX: W - 1,
            minY: 0,
            maxY: levels.length - 1,
            minZ: 0,
            maxZ: D - 1,
            width: W,
            depth: D,
            height: levels.length,
        },
        legend,
        warnings,
    };
}

function encodeGridToVoxelData(grid, W, D, H, baseLegend) {
    const legend = { ...baseLegend, '.': 'air' };
    const blockToToken = new Map();
    for (const [tok, blk] of Object.entries(legend)) {
        if (tok.toUpperCase() === 'AIR') continue;
        if (!blockToToken.has(blk)) blockToToken.set(blk, tok);
    }

    let autoIdx = 1;
    const getTokenForBlock = (blk) => {
        if (!blk || blk === 'air') return '.';
        if (blockToToken.has(blk)) return blockToToken.get(blk);
        let tok = `B${autoIdx++}`;
        while (legend[tok]) tok = `B${autoIdx++}`;
        legend[tok] = blk;
        blockToToken.set(blk, tok);
        return tok;
    };

    const levels = [];
    for (let y = 0; y < H; y++) {
        const rows = [];
        for (let z = 0; z < D; z++) {
            const toks = [];
            for (let x = 0; x < W; x++) {
                toks.push(getTokenForBlock(grid[y][z][x]));
            }
            rows.push(toks.join(' '));
        }
        levels.push(rows);
    }

    return {
        dimensions: { width: W, depth: D, height: H },
        legend,
        levels,
    };
}

/**
 * Apply surgical voxel patches (`set`, `fill`, `clear_box`, `replace_layer`)
 * with safe dynamic grid expansion up to 32x32x32.
 */
export function applyVoxelPatches(voxelData, patchPayload, catalog = loadBlockCatalog()) {
    const { grid: origGrid, W: origW, D: origD, H: origH, legend: baseLegend, warnings } = buildResolvedGrid(voxelData, catalog);
    const payload = (patchPayload && typeof patchPayload === 'object') ? patchPayload : {};

    const addNorm = normalizeBlockLegend(payload.add_legend, catalog);
    warnings.push(...addNorm.warnings);
    const mergedLegend = { ...baseLegend, ...addNorm.legend };

    const patches = Array.isArray(payload.patches) ? payload.patches : [];
    let minX = 0, maxX = origW - 1;
    let minZ = 0, maxZ = origD - 1;
    let maxY = origH - 1;

    const considerCoord = (x, y, z) => {
        if (Number.isFinite(Number(x))) {
            const ix = Math.floor(Number(x));
            if (ix < minX) minX = Math.max(-2, ix);
            if (ix > maxX) maxX = Math.min(origW + 1, ix);
        }
        if (Number.isFinite(Number(z))) {
            const iz = Math.floor(Number(z));
            if (iz < minZ) minZ = Math.max(-2, iz);
            if (iz > maxZ) maxZ = Math.min(origD + 1, iz);
        }
        if (Number.isFinite(Number(y))) {
            const iy = Math.floor(Number(y));
            if (iy > maxY) maxY = Math.min(31, iy);
        }
    };

    for (const p of patches) {
        if (!p || typeof p !== 'object') continue;
        if (p.op === 'set') considerCoord(p.x, p.y, p.z);
        else if (p.op === 'fill' || p.op === 'clear_box') {
            considerCoord(p.x1, p.y1, p.z1);
            considerCoord(p.x2, p.y2, p.z2);
        } else if (p.op === 'replace_layer') {
            considerCoord(0, p.y, 0);
        }
    }

    const shiftX = -minX;
    const shiftZ = -minZ;
    const newW = Math.min(32, maxX - minX + 1);
    const newD = Math.min(32, maxZ - minZ + 1);
    const newH = Math.min(32, maxY + 1);

    const grid = Array.from({ length: newH }, () =>
        Array.from({ length: newD }, () => Array(newW).fill('air'))
    );
    for (let y = 0; y < origH && y < newH; y++) {
        for (let z = 0; z < origD; z++) {
            const nz = z + shiftZ;
            if (nz < 0 || nz >= newD) continue;
            for (let x = 0; x < origW; x++) {
                const nx = x + shiftX;
                if (nx < 0 || nx >= newW) continue;
                grid[y][nz][nx] = origGrid[y][z][x];
            }
        }
    }

    let appliedCount = 0;
    const inBounds = (x, y, z) => x >= 0 && x < newW && y >= 0 && y < newH && z >= 0 && z < newD;

    for (const p of patches) {
        if (!p || typeof p !== 'object') continue;
        const op = String(p.op || '').toLowerCase();

        if (op === 'set') {
            const x = Math.floor(Number(p.x)) + shiftX;
            const y = Math.floor(Number(p.y));
            const z = Math.floor(Number(p.z)) + shiftZ;
            if (!inBounds(x, y, z)) continue;
            grid[y][z][x] = resolveVoxelToken(p.block, mergedLegend, catalog, warnings);
            appliedCount++;
        } else if (op === 'fill' || op === 'clear_box') {
            const xA = Math.floor(Number(p.x1)) + shiftX;
            const xB = Math.floor(Number(p.x2)) + shiftX;
            const yA = Math.floor(Number(p.y1));
            const yB = Math.floor(Number(p.y2));
            const zA = Math.floor(Number(p.z1)) + shiftZ;
            const zB = Math.floor(Number(p.z2)) + shiftZ;
            if (![xA, xB, yA, yB, zA, zB].every(Number.isFinite)) continue;
            const x0 = Math.max(0, Math.min(xA, xB));
            const x1 = Math.min(newW - 1, Math.max(xA, xB));
            const y0 = Math.max(0, Math.min(yA, yB));
            const y1 = Math.min(newH - 1, Math.max(yA, yB));
            const z0 = Math.max(0, Math.min(zA, zB));
            const z1 = Math.min(newD - 1, Math.max(zA, zB));
            const blk = op === 'clear_box' ? 'air' : resolveVoxelToken(p.block, mergedLegend, catalog, warnings);
            for (let y = y0; y <= y1; y++) {
                for (let z = z0; z <= z1; z++) {
                    for (let x = x0; x <= x1; x++) {
                        grid[y][z][x] = blk;
                        appliedCount++;
                    }
                }
            }
        } else if (op === 'replace_layer') {
            const y = Math.floor(Number(p.y));
            if (y < 0 || y >= newH || !Array.isArray(p.rows)) continue;
            for (let z = 0; z < Math.min(newD, p.rows.length); z++) {
                const toks = parseRowTokens(p.rows[z], newW);
                for (let x = 0; x < newW; x++) {
                    grid[y][z][x] = resolveVoxelToken(toks[x], mergedLegend, catalog, warnings);
                }
            }
            appliedCount++;
        }
    }

    const updatedVoxelData = encodeGridToVoxelData(grid, newW, newD, newH, mergedLegend);
    return {
        voxelData: updatedVoxelData,
        appliedCount,
        shifted: { shiftX, shiftZ },
        warnings,
    };
}

/**
 * Render the current voxel grid in compact readable Y-slices for Stage 3 refinement.
 */
export function serializeVoxelGridCompact(voxelData) {
    const dims = voxelData?.dimensions || {};
    const legend = voxelData?.legend || {};
    const levels = Array.isArray(voxelData?.levels) ? voxelData.levels : [];

    const legendLines = Object.entries(legend)
        .filter(([k]) => k !== 'AIR')
        .map(([k, v]) => `  ${k} = ${v}`);

    const sliceLines = [];
    for (let y = 0; y < levels.length; y++) {
        const rows = Array.isArray(levels[y]) ? levels[y] : [];
        const hasNonAir = rows.some((r) => {
            const toks = Array.isArray(r) ? r : String(r || '').trim().split(/\s+/);
            return toks.some((t) => t && t !== '.' && t.toUpperCase() !== 'AIR' && t !== 'air');
        });
        if (!hasNonAir && y > 1) continue;
        sliceLines.push(`y=${y}:`);
        for (let z = 0; z < rows.length; z++) {
            const rowStr = Array.isArray(rows[z]) ? rows[z].join(' ') : String(rows[z] || '');
            sliceLines.push(`  z=${z}: ${rowStr}`);
        }
    }

    return [
        `Dimensions: width=${dims.width} (x=0..${(dims.width || 1) - 1} W->E), depth=${dims.depth} (z=0..${(dims.depth || 1) - 1} N/Back->S/Front), height=${dims.height}`,
        'Legend:',
        ...legendLines,
        'Levels:',
        ...sliceLines,
    ].join('\n');
}
