/**
 * Architectural Spec DSL: validation, block-ID normalization against the
 * 1.21.4 Block Descriptor Catalog, and safe fallback repair.
 */
import { loadBlockCatalog } from './palette_lookup.js';

export const SPEC_LIMITS = {
    minWidth: 5,
    maxWidth: 44,
    minDepth: 5,
    maxDepth: 36,
    minWallHeight: 3,
    maxWallHeight: 24,
    minRoofHeight: 0,
    maxRoofHeight: 14,
};

const VALID_SIDES = ['south', 'north', 'west', 'east'];
const VALID_ROOF_STYLES = ['gable', 'hip', 'flat', 'shed', 'terrace', 'crenellated', 'pyramid', 'none'];

export function parseBlockString(raw) {
    const str = String(raw || 'air').trim();
    const match = str.match(/^([a-z0-9_:]+)(?:\[([^\]]+)\])?$/i);
    if (!match) return { name: 'stone_bricks', statesStr: '' };
    const name = match[1].toLowerCase().replace(/^minecraft:/, '');
    const statesStr = match[2] ? `[${match[2].trim()}]` : '';
    return { name, statesStr };
}

function clampInt(val, fallback, lo, hi) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
}

function clampNum(val, fallback, lo, hi) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
}

const ALIAS_MAP = {
    wood_planks: 'oak_planks',
    stone_brick: 'stone_bricks',
    mossy_stone_brick: 'mossy_stone_bricks',
    cracked_stone_brick: 'cracked_stone_bricks',
    cobble: 'cobblestone',
    mossy_cobble: 'mossy_cobblestone',
    moss: 'moss_block',
    leaves: 'oak_leaves',
    glass_window: 'glass_pane',
    black_glass: 'black_stained_glass_pane',
    dark_glass: 'black_stained_glass_pane',
    dark_glass_pane: 'black_stained_glass_pane',
    brick: 'bricks',
    plaster: 'light_blue_terracotta',
    blue_terracotta: 'light_blue_terracotta',
    wood_log: 'oak_log',
};

/**
 * Resolve a block name or palette reference against catalog + defined palettes.
 */
export function resolveMaterialRef(raw, paletteNames, catalog, fallback = 'stone_bricks') {
    if (!raw || typeof raw !== 'string') return fallback;
    const trimmed = raw.trim();
    if (trimmed === 'air') return 'air';
    if (paletteNames.has(trimmed)) return trimmed;

    const { name, statesStr } = parseBlockString(trimmed);
    if (name === 'air') return 'air';
    if (catalog.byId.has(name)) return `${name}${statesStr}`;

    const normalized = name.replace(/[\s-]+/g, '_');
    if (catalog.byId.has(normalized)) return `${normalized}${statesStr}`;
    if (ALIAS_MAP[normalized] && catalog.byId.has(ALIAS_MAP[normalized])) {
        return `${ALIAS_MAP[normalized]}${statesStr}`;
    }
    if (catalog.byId.has(`${normalized}s`)) {
        return `${normalized}s${statesStr}`;
    }

    // Substring match fallback
    for (const id of catalog.byId.keys()) {
        if (id.includes(normalized) || normalized.includes(id)) {
            return `${id}${statesStr}`;
        }
    }
    return fallback;
}

function normalizeTopOrRoof(srcObj, defaultStyle, resMat) {
    const roofSrc = (srcObj && typeof srcObj === 'object') ? srcObj : {};
    const style = VALID_ROOF_STYLES.includes(String(roofSrc.style).toLowerCase())
        ? String(roofSrc.style).toLowerCase() : defaultStyle;
    const ridge_axis = roofSrc.ridge_axis === 'z' ? 'z' : 'x';
    const overhang = clampInt(roofSrc.overhang, defaultStyle === 'gable' ? 1 : 0, 0, 1);
    const fillMat = resMat(roofSrc.fill_material, 'stone_bricks');
    const parapetMat = roofSrc.parapet_material ? resMat(roofSrc.parapet_material, 'stone_bricks') : null;
    const out = {
        style,
        ridge_axis,
        overhang,
        slope_material: resMat(roofSrc.slope_material, 'stone_brick_stairs'),
        fill_material: fillMat,
        ridge_material: roofSrc.ridge_material ? resMat(roofSrc.ridge_material, 'stone_brick_slab[type=bottom]') : null,
        ridge_pattern: roofSrc.ridge_pattern === 'alternating' ? 'alternating' : 'solid',
        gable_fill: roofSrc.gable_fill ? resMat(roofSrc.gable_fill, 'stone_bricks') : null,
        eaves_trim: roofSrc.eaves_trim ? resMat(roofSrc.eaves_trim, 'oak_planks') : null,
        terrace_material: roofSrc.terrace_material ? resMat(roofSrc.terrace_material, fillMat || 'spruce_planks') : null,
        parapet_material: parapetMat,
        parapet_height: clampInt(roofSrc.parapet_height, 1, 1, 3),
        crenellation_material: roofSrc.crenellation_material
            ? resMat(roofSrc.crenellation_material, parapetMat || 'stone_bricks')
            : null,
        crenellation_style: roofSrc.crenellation_style === 'solid' ? 'solid' : 'alternating',
        corbel_material: roofSrc.corbel_material ? resMat(roofSrc.corbel_material, 'stone_brick_stairs') : null,
        corbel_overhang: clampInt(roofSrc.corbel_overhang, 0, 0, 1),
    };
    if (roofSrc.roof_height !== undefined && roofSrc.roof_height !== null) {
        out.roof_height = clampInt(roofSrc.roof_height, 3, SPEC_LIMITS.minRoofHeight, SPEC_LIMITS.maxRoofHeight);
    }
    return out;
}

/**
 * Validate and normalize a raw VLM Architectural Spec JSON.
 * Records repairs in `warnings` so callers can inspect what was normalized.
 */
export function validateAndNormalizeSpec(rawSpec, catalog = loadBlockCatalog()) {
    const src = (rawSpec && typeof rawSpec === 'object') ? rawSpec : {};
    const warnings = [];

    const dimsSrc = src.dimensions || {};
    const width = clampInt(dimsSrc.width ?? src.width, 11, SPEC_LIMITS.minWidth, SPEC_LIMITS.maxWidth);
    const depth = clampInt(dimsSrc.depth ?? src.depth, 7, SPEC_LIMITS.minDepth, SPEC_LIMITS.maxDepth);
    const wall_height = clampInt(dimsSrc.wall_height ?? src.wall_height, 5, SPEC_LIMITS.minWallHeight, SPEC_LIMITS.maxWallHeight);
    const defaultRoofH = Math.ceil(Math.min(width, depth) / 2);
    const roof_height = clampInt(dimsSrc.roof_height ?? src.roof_height, defaultRoofH, SPEC_LIMITS.minRoofHeight, SPEC_LIMITS.maxRoofHeight);

    const seed = clampInt(src.seed, 42, 1, 999999);

    // 1. Normalize named weighted palettes
    const palettes = {};
    const rawPalettes = (src.palettes && typeof src.palettes === 'object') ? src.palettes : {};
    for (const [pName, entries] of Object.entries(rawPalettes)) {
        if (!Array.isArray(entries) || entries.length === 0) continue;
        const cleanEntries = [];
        for (const e of entries) {
            if (!e) continue;
            const blkRaw = typeof e === 'string' ? e : e.block;
            const resolved = resolveMaterialRef(blkRaw, new Set(), catalog, null);
            if (!resolved) {
                warnings.push(`Palette "${pName}" dropped unknown block "${blkRaw}"`);
                continue;
            }
            const weight = clampNum(typeof e === 'object' ? e.weight : 1, 1, 0.01, 100);
            cleanEntries.push({ block: resolved, weight });
        }
        if (cleanEntries.length > 0) palettes[pName] = cleanEntries;
    }
    const paletteNames = new Set(Object.keys(palettes));
    const resMat = (val, fb) => {
        const out = resolveMaterialRef(val, paletteNames, catalog, fb);
        if (val && out === fb && !val.includes(fb)) {
            warnings.push(`Mapped unknown material "${val}" -> "${fb}"`);
        }
        return out;
    };

    // 2. Meta
    const metaSrc = src.meta || {};
    const meta = {
        name: String(metaSrc.name || 'generated_building').slice(0, 64),
        theme_summary: String(metaSrc.theme_summary || '').slice(0, 400),
        front_observations: String(metaSrc.front_observations || '').slice(0, 500),
        back_reimagination: String(metaSrc.back_reimagination || '').slice(0, 500),
    };

    // 3. Floor (single ground or multi-story levels)
    const floorSrc = src.floor || {};
    const floorEnabled = floorSrc.enabled !== false;
    let floorLevels;
    if (Array.isArray(floorSrc.levels)) {
        floorLevels = [...new Set(floorSrc.levels.map((lv) => clampInt(lv, 0, 0, wall_height - 1)))].sort((a, b) => a - b);
    } else {
        floorLevels = floorEnabled ? [0] : [];
    }
    const floor = {
        enabled: floorEnabled,
        material: resMat(floorSrc.material, 'cobblestone'),
        levels: floorLevels,
    };

    // 4. Walls
    const wallsSrc = src.walls || {};
    const rawBands = Array.isArray(wallsSrc.bands) && wallsSrc.bands.length > 0
        ? wallsSrc.bands
        : [{ y_from: 0, y_to: wall_height - 1, material: 'stone_bricks' }];
    const bands = rawBands.map((b) => {
        const y_from = clampInt(b.y_from, 0, 0, wall_height - 1);
        const y_to = clampInt(b.y_to, y_from, y_from, wall_height - 1);
        const sides = Array.isArray(b.sides)
            ? b.sides.map((s) => String(s).toLowerCase()).filter((s) => VALID_SIDES.includes(s))
            : [...VALID_SIDES];
        return {
            y_from,
            y_to,
            material: resMat(b.material, 'stone_bricks'),
            sides: sides.length ? sides : [...VALID_SIDES],
        };
    });

    const corners = wallsSrc.corners && wallsSrc.corners.material
        ? {
            material: resMat(wallsSrc.corners.material, 'oak_log[axis=y]'),
            y_from: clampInt(wallsSrc.corners.y_from, 0, 0, wall_height - 1),
            y_to: clampInt(wallsSrc.corners.y_to, wall_height - 1, 0, wall_height - 1),
        }
        : null;

    const trim = Array.isArray(wallsSrc.trim)
        ? wallsSrc.trim.map((t) => ({
            y: clampInt(t.y, wall_height - 1, 0, wall_height + 1),
            material: resMat(t.material, 'oak_planks'),
            sides: Array.isArray(t.sides)
                ? t.sides.map((s) => String(s).toLowerCase()).filter((s) => VALID_SIDES.includes(s))
                : [...VALID_SIDES],
            protrude: Boolean(t.protrude),
        }))
        : [];

    // 4b. Compositional Volumes (towers, forebuildings, wings, multi-story tiers)
    const volumes = [];
    const volumeById = new Map();
    if (Array.isArray(src.volumes)) {
        src.volumes.slice(0, 16).forEach((v, idx) => {
            if (!v || typeof v !== 'object') return;
            const id = String(v.id || `vol_${idx}`).slice(0, 40);
            const vw = clampInt(v.width, 5, 3, SPEC_LIMITS.maxWidth);
            const vd = clampInt(v.depth, 5, 3, SPEC_LIMITS.maxDepth);
            const vh = clampInt(v.height, 5, 2, SPEC_LIMITS.maxWallHeight);
            const vSides = Array.isArray(v.sides)
                ? v.sides.map((s) => String(s).toLowerCase()).filter((s) => VALID_SIDES.includes(s))
                : [...VALID_SIDES];
            const vBands = Array.isArray(v.bands) && v.bands.length > 0
                ? v.bands.map((b) => {
                    const y_from = clampInt(b.y_from, 0, 0, vh - 1);
                    const y_to = clampInt(b.y_to, y_from, y_from, vh - 1);
                    const bSides = Array.isArray(b.sides)
                        ? b.sides.map((s) => String(s).toLowerCase()).filter((s) => VALID_SIDES.includes(s))
                        : [...VALID_SIDES];
                    return {
                        y_from,
                        y_to,
                        material: resMat(b.material, 'stone_bricks'),
                        sides: bSides.length ? bSides : [...VALID_SIDES],
                    };
                })
                : null;
            const vCorners = v.corners && v.corners.material
                ? {
                    material: resMat(v.corners.material, 'stone_bricks'),
                    y_from: clampInt(v.corners.y_from, 0, 0, vh - 1),
                    y_to: clampInt(v.corners.y_to, vh - 1, 0, vh - 1),
                }
                : null;
            const vFloorMat = v.floor_material ? resMat(v.floor_material, floor.material) : null;
            const vFloorLevels = Array.isArray(v.floor_levels)
                ? [...new Set(v.floor_levels.map((lv) => clampInt(lv, 0, 0, vh - 1)))].sort((a, b) => a - b)
                : (vFloorMat ? [0] : []);
            const normVol = {
                id,
                x: clampInt(v.x, 0, -12, width + 12),
                y: clampInt(v.y, 0, 0, wall_height + roof_height + 6),
                z: clampInt(v.z, 0, -12, depth + 12),
                width: vw,
                depth: vd,
                height: vh,
                hollow: v.hollow !== false,
                sides: vSides.length ? vSides : [...VALID_SIDES],
                wall_material: resMat(v.wall_material, 'stone_bricks'),
                bands: vBands,
                corners: vCorners,
                floor_material: vFloorMat,
                floor_levels: vFloorLevels,
                top: v.top ? normalizeTopOrRoof(v.top, 'flat', resMat) : null,
            };
            volumes.push(normVol);
            volumeById.set(id, normVol);
        });
    }

    // 5. Openings
    const openings = [];
    if (Array.isArray(src.openings)) {
        for (const o of src.openings.slice(0, 32)) {
            const side = VALID_SIDES.includes(String(o?.side).toLowerCase()) ? String(o.side).toLowerCase() : 'south';
            const volId = (o?.volume && volumeById.has(String(o.volume))) ? String(o.volume) : null;
            const targetVol = volId ? volumeById.get(volId) : null;
            const sideLen = targetVol
                ? ((side === 'south' || side === 'north') ? targetVol.width : targetVol.depth)
                : ((side === 'south' || side === 'north') ? width : depth);
            const maxH = targetVol ? targetVol.height : wall_height;
            const type = o?.type === 'door' ? 'door' : 'window';
            const oW = clampInt(o?.width, type === 'door' ? 2 : 2, 1, Math.max(1, sideLen - 2));
            let oH = clampInt(o?.height, type === 'door' ? 3 : 2, 1, Math.max(1, maxH));
            const x_offset = clampInt(o?.x_offset, 1, 1, Math.max(1, sideLen - oW - 1));
            let y_from = clampInt(o?.y_from, type === 'door' ? 0 : 1, 0, Math.max(0, maxH - oH));
            const arch = ['pointed', 'rounded'].includes(String(o?.arch).toLowerCase()) ? String(o.arch).toLowerCase() : 'none';
            const recess = clampInt(o?.recess, 0, 0, 2);
            const stairs_approach = (o?.stairs_approach && typeof o.stairs_approach === 'object')
                ? {
                    steps: clampInt(o.stairs_approach.steps, Math.max(1, y_from), 1, 6),
                    material: resMat(o.stairs_approach.material, 'spruce_stairs'),
                    base_material: resMat(o.stairs_approach.base_material, 'spruce_planks'),
                    width: clampInt(o.stairs_approach.width, oW, 1, Math.min(sideLen, oW + 2)),
                }
                : null;

            if (stairs_approach && y_from < stairs_approach.steps) {
                const origY = y_from;
                const origSteps = stairs_approach.steps;
                if (maxH >= origSteps + 2) {
                    y_from = origSteps;
                    oH = Math.max(2, Math.min(oH, maxH - y_from));
                    warnings.push(`Opening (${type} ${side} x=${x_offset}) had y_from=${origY} buried behind ${origSteps}-step stairs_approach; raised y_from=${y_from} (height=${oH}).`);
                } else {
                    stairs_approach.steps = Math.max(1, maxH - 2);
                    y_from = stairs_approach.steps;
                    oH = Math.max(2, Math.min(oH, maxH - y_from));
                    warnings.push(`Opening (${type} ${side} x=${x_offset}) wall height (${maxH}) too short for ${origSteps} stairs + door; clamped steps=${stairs_approach.steps}, y_from=${y_from}. Increase wall_height to >= ${origSteps + 4} for elevated arched doorways.`);
                }
            }

            openings.push({
                type,
                side,
                volume: volId,
                x_offset,
                y_from,
                width: oW,
                height: oH,
                arch,
                recess,
                recess_material: o?.recess_material ? resMat(o.recess_material, 'spruce_planks') : null,
                door_width: (o?.door_width !== undefined && o?.door_width !== null)
                    ? clampInt(o.door_width, Math.min(2, oW), 1, oW)
                    : null,
                stairs_approach,
                fill: o?.fill === 'air' ? 'air' : resMat(o?.fill, type === 'door' ? 'air' : 'black_stained_glass_pane'),
                frame: o?.frame ? resMat(o.frame, 'oak_planks') : null,
                frame_top: o?.frame_top ? resMat(o.frame_top, 'oak_planks') : null,
                frame_sides: o?.frame_sides ? resMat(o.frame_sides, 'oak_planks') : null,
                sill: o?.sill ? resMat(o.sill, 'oak_planks') : null,
                planter: o?.planter ? resMat(o.planter, 'oak_planks') : null,
                planter_top: o?.planter_top ? resMat(o.planter_top, 'moss_carpet') : null,
                step: o?.step ? resMat(o.step, 'stone_brick_slab[type=bottom]') : null,
            });
        }
    }

    // 5b. Exterior protruding awnings / porch shelters
    const awnings = Array.isArray(src.awnings)
        ? src.awnings.slice(0, 4).map((a) => {
            const side = VALID_SIDES.includes(String(a?.side).toLowerCase()) ? String(a.side).toLowerCase() : 'south';
            const sideLen = (side === 'south' || side === 'north') ? width : depth;
            const x_from = clampInt(a?.x_from, 0, 0, sideLen - 1);
            const x_to = clampInt(a?.x_to, sideLen - 1, x_from, sideLen - 1);
            const y = clampInt(a?.y, wall_height - 1, 2, wall_height);
            const y_base = clampInt(a?.y_base, 0, 0, Math.max(0, y - 1));
            const posts = Array.isArray(a?.posts)
                ? [...new Set(a.posts.map((p) => clampInt(p, x_from, x_from, x_to)))]
                : [];
            return {
                side,
                x_from,
                x_to,
                y,
                y_base,
                canopy_material: resMat(a?.canopy_material, 'oak_trapdoor'),
                canopy_alt: a?.canopy_alt ? resMat(a.canopy_alt, 'oak_slab') : null,
                pattern: a?.pattern === 'alternating' ? 'alternating' : 'solid',
                posts,
                post_block: a?.post_block ? resMat(a.post_block, 'oak_fence') : 'oak_fence',
                post_base: a?.post_base ? resMat(a.post_base, 'stone_brick_wall') : null,
            };
        })
        : [];

    // 6. Roof
    const roof = normalizeTopOrRoof(src.roof, 'gable', resMat);

    // 7. Chimneys
    const chimneys = Array.isArray(src.chimneys)
        ? src.chimneys.slice(0, 4).map((c) => ({
            x: clampInt(c.x, 0, 0, width - 1),
            z: clampInt(c.z, Math.floor(depth / 2), 0, depth - 1),
            width: clampInt(c.width, 2, 1, 6),
            depth: clampInt(c.depth, 2, 1, 6),
            y_from: clampInt(c.y_from, wall_height, 0, wall_height + roof_height),
            top_y: clampInt(c.top_y, wall_height + roof_height + 2, wall_height + 1, wall_height + roof_height + 10),
            material: resMat(c.material, 'stone_bricks'),
            cap: c.cap ? resMat(c.cap, 'orange_terracotta') : null,
            cap_top: c.cap_top ? resMat(c.cap_top, 'acacia_fence') : null,
        }))
        : [];

    // 8. Overgrowth
    const overgrowth = Array.isArray(src.overgrowth)
        ? src.overgrowth.slice(0, 16).map((ov) => ({
            target: ov.target === 'wall' ? 'wall' : 'roof',
            side: VALID_SIDES.includes(String(ov.side).toLowerCase()) ? String(ov.side).toLowerCase() : 'south',
            x_from: clampInt(ov.x_from, 0, -1, width),
            x_to: clampInt(ov.x_to, width - 1, -1, width),
            y_from: ov.y_from !== undefined ? clampInt(ov.y_from, 0, 0, wall_height + roof_height + 2) : undefined,
            y_to: ov.y_to !== undefined ? clampInt(ov.y_to, wall_height, 0, wall_height + roof_height + 2) : undefined,
            z_from: ov.z_from !== undefined ? clampInt(ov.z_from, 0, -1, depth) : undefined,
            z_to: ov.z_to !== undefined ? clampInt(ov.z_to, depth - 1, -1, depth) : undefined,
            block: resMat(ov.block, 'oak_leaves[persistent=true]'),
            density: clampNum(ov.density, 0.8, 0.1, 1.0),
            mode: ['replace', 'on_top', 'outside'].includes(ov.mode) ? ov.mode : 'replace',
        }))
        : [];

    // 9. Props
    const props = Array.isArray(src.props)
        ? src.props.slice(0, 48).map((p) => ({
            kind: String(p.kind || 'block').toLowerCase(),
            x: clampInt(p.x, 0, -10, width + 10),
            y: clampInt(p.y, 0, 0, wall_height + roof_height + 12),
            z: clampInt(p.z, depth, -10, depth + 10),
            width: clampInt(p.width, 1, 1, 12),
            height: clampInt(p.height, 1, 1, 10),
            depth: clampInt(p.depth, 1, 1, 12),
            steps: p.steps !== undefined ? clampInt(p.steps, 3, 1, 8) : undefined,
            base_material: p.base_material ? resMat(p.base_material, 'stone_bricks') : null,
            block: resMat(p.block, 'oak_leaves[persistent=true]'),
            support_block: p.support_block ? resMat(p.support_block, 'oak_fence') : null,
            facing: VALID_SIDES.includes(String(p.facing).toLowerCase()) ? String(p.facing).toLowerCase() : null,
        }))
        : [];

    // 10. Explicit cell_overrides
    const cell_overrides = Array.isArray(src.cell_overrides)
        ? src.cell_overrides.slice(0, 256).map((ov) => ({
            x: clampInt(ov.x, 0, -10, width + 10),
            y: clampInt(ov.y, 0, 0, wall_height + roof_height + 14),
            z: clampInt(ov.z, 0, -10, depth + 10),
            block: ov.block === 'air' ? 'air' : resMat(ov.block, 'stone_bricks'),
        }))
        : [];

    return {
        spec: {
            meta,
            dimensions: { width, depth, wall_height, roof_height },
            seed,
            palettes,
            floor,
            walls: { bands, corners, trim },
            volumes,
            openings,
            awnings,
            roof,
            chimneys,
            overgrowth,
            props,
            cell_overrides,
        },
        warnings,
    };
}
