/**
 * Agent 4 — Coherent Interior Designer:
 * Runs sequentially AFTER Agents 1-3 so it has the exact locked 3D shell
 * (footprint, L/U/T wings, towers, floor levels), exterior door/window
 * coordinates, and validated material palette. Designs rooms, partitions,
 * interior doors, floor-to-floor staircases, tower ladders, grouped furniture
 * clusters, and warm interior lighting completely clear of exterior door swings.
 */
import { parseJsonResponse } from '../vlm_client.js';
import { resolveMaterialRef } from '../spec_schema.js';

const VALID_SIDES = ['south', 'north', 'west', 'east'];
const VALID_KINDS = ['table', 'bed', 'hearth', 'bookshelf_wall', 'storage_rack', 'workbench_nook', 'rug', 'chandelier'];

function clampInt(val, fallback, lo, hi) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
}

export function buildInteriorSystemPrompt() {
    return [
        'You are Specialist Agent 4: Minecraft Interior Architect & Spatial Planner.',
        'Your ONLY job is to turn the hollow shell from Agent 1, the exterior doors/windows & archetype from Agent 2, and the material palette from Agent 3 into a COHERENT, FUNCTIONAL, FURNISHED interior.',
        'Never leave a castle or cottage hollow with 2 random barrels!',
        '',
        'COORDINATE & SPATIAL RULES:',
        '- Coordinates use the SAME Spec coordinate system as Agent 1: X = West->East, Z = North->South (South = front), Y = 0 is ground floor (`floor_levels[0]`), interior standing floor is `y = floor_y + 1`.',
        '- Stay strictly INSIDE the interior of the main hall/wings/towers (at least 1 block inward from exterior walls so you do not overwrite exterior masonry).',
        '- NEVER block exterior doorway thresholds! Leave at least a 2x2 clear landing immediately inside every exterior door.',
        '- Multi-story buildings (`floor_levels.length >= 2`) MUST include at least one `staircase` (with `cut_ceiling: true`) connecting Floor 1 to Floor 2, and `ladders` inside tall watchtowers leading up to the tower roof deck / battlements!',
        '',
        'COMPACT & CHIMNEY-ALIGNED INSIDE-OUT DESIGN:',
        '- For compact footprints (`width <= 7` or `depth <= 8`), keep an open cozy single-room floor plan (`partitions: []`) so walls do not block doors or windows; use a compact 1-wide `ladder` if multi-level.',
        '- Keep ALL exterior windows on ALL 4 sides (`south`, `north`, `west`, `east`) completely clear of tall furniture (`bookshelf`, `furnace`, `barrel` stacks) so light passes cleanly through the glass!',
        '- If an exterior chimney exists in `chimney_spans` / `chimneys`, align a compact stone `hearth` / `furnace` nook right beneath or beside that chimney `(x, z)` inside the ground floor so interior & exterior match from the inside out.',
        '',
        'FURNISHING PRIMITIVES AVAILABLE:',
        '- `partitions[]`: interior dividing walls (`x1, z1, x2, z2, y_from, y_to, material`) with optional `door: { offset, width, height, fill }` dividing entry hall, kitchen/workshop, sleeping/war room, etc.',
        '- `staircases[]`: real walkable floor-to-floor stairs (`x, y_from, y_to, z, facing, width, material, base_material, railing, cut_ceiling: true`).',
        '- `ladders[]`: vertical access inside towers/attics (`x, z, y_from, y_to, facing, backing_material, cut_ceiling: true`).',
        '- `furnishings[]`: thematic grouped furniture clusters (NOT scattered random blocks!):',
        '  * `table`: dining/war table (`width` x `depth`, `y = floor_y + 1`, `material` wood planks, `accent` slab/carpet)',
        '  * `hearth`: stone fireplace/furnace mantle against an interior/side wall (`width: 3`, `height: 2..3`)',
        '  * `bookshelf_wall`: study/archive shelves (`bookshelf` blocks)',
        '  * `storage_rack`: paired `barrel` & `chest` armory/pantry rack',
        '  * `workbench_nook`: `crafting_table`, `furnace`, `barrel`, `anvil` station',
        '  * `rug`: woven carpet runner (`accent: "red_carpet" | "brown_carpet" | ...`) clear of doors',
        '  * `bed`: safe 3-block slab+wool bed (`material` wood planks, `accent` wool color)',
        '  * `chandelier`: hanging `lantern` + `chain` suspended from ceiling (`y = ceiling_y - 2`)',
        '- `lighting[]`: warm upright `torch` props placed on interior floor corners (`y = floor_y + 1`).',
        '',
        'Return ONLY valid JSON matching this schema:',
        '{',
        '  "design_summary": "1-2 sentence interior layout summary",',
        '  "rooms": [',
        '    { "name": "great_hall", "floor_level": 0, "volume_id": "main", "purpose": "entry reception & war table" }',
        '  ],',
        '  "partitions": [',
        '    { "x1": 10, "z1": 1, "x2": 10, "z2": 8, "y_from": 1, "y_to": 4, "material": "spruce_planks", "door": { "offset": 3, "width": 1, "height": 2, "fill": "spruce_door" } }',
        '  ],',
        '  "staircases": [',
        '    { "x": 6, "y_from": 1, "y_to": 5, "z": 3, "facing": "east", "width": 2, "material": "spruce_stairs", "base_material": "spruce_planks", "railing": "spruce_fence", "cut_ceiling": true }',
        '  ],',
        '  "ladders": [',
        '    { "x": 2, "z": 2, "y_from": 1, "y_to": 14, "facing": "south", "backing_material": "stone_bricks", "cut_ceiling": true }',
        '  ],',
        '  "furnishings": [',
        '    { "kind": "table", "x": 14, "y": 1, "z": 4, "width": 3, "depth": 2, "height": 2, "facing": "south", "material": "spruce_planks", "accent": "spruce_slab" },',
        '    { "kind": "rug", "x": 14, "y": 1, "z": 7, "width": 3, "depth": 2, "height": 1, "facing": "south", "material": "spruce_planks", "accent": "red_carpet" }',
        '  ],',
        '  "lighting": [',
        '    { "x": 3, "y": 1, "z": 2, "block": "torch" }',
        '  ]',
        '}',
    ].join('\n');
}

export function normalizeInteriorExtraction(raw, catalog, dimensionsData = null) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const warnings = [];
    const emptySet = new Set();

    const mf = dimensionsData?.main_footprint || { width: 25, depth: 11, wall_height: 10 };
    const vols = dimensionsData?.volumes || [];
    const maxW = Math.max(mf.width || 25, ...vols.map((v) => (v.x || 0) + (v.width || 0)));
    const maxD = Math.max(mf.depth || 11, ...vols.map((v) => (v.z || 0) + (v.depth || 0)));
    const maxH = Math.max(mf.wall_height || 10, ...vols.map((v) => (v.y || 0) + (v.height || 0)));

    const valBlk = (rawId, fb) => {
        if (!rawId || rawId === 'null' || rawId === 'none') return fb;
        if (rawId === 'air') return 'air';
        const resolved = resolveMaterialRef(String(rawId), emptySet, catalog, null);
        if (!resolved) {
            warnings.push(`Interior dropped unknown block "${rawId}", using "${fb}"`);
            return fb;
        }
        return resolved;
    };

    const partitions = Array.isArray(src.partitions)
        ? src.partitions.slice(0, 16).filter((p) => p && typeof p === 'object').map((p) => {
            const y_from = clampInt(p.y_from, 1, 0, maxH + 2);
            const y_to = clampInt(p.y_to, Math.min(maxH - 1, y_from + 3), y_from, maxH + 2);
            return {
                x1: clampInt(p.x1, 1, -8, maxW + 8),
                z1: clampInt(p.z1, 1, -8, maxD + 8),
                x2: clampInt(p.x2, 1, -8, maxW + 8),
                z2: clampInt(p.z2, 1, -8, maxD + 8),
                y_from,
                y_to,
                material: valBlk(p.material, 'spruce_planks'),
                door: (p.door && typeof p.door === 'object')
                    ? {
                        offset: clampInt(p.door.offset, 1, 0, 24),
                        width: clampInt(p.door.width, 1, 1, 3),
                        height: clampInt(p.door.height, 2, 2, Math.max(2, y_to - y_from + 1)),
                        fill: valBlk(p.door.fill, 'spruce_door'),
                    }
                    : null,
            };
        })
        : [];

    const staircases = Array.isArray(src.staircases)
        ? src.staircases.slice(0, 8).filter((s) => s && typeof s === 'object').map((s) => {
            const y_from = clampInt(s.y_from, 1, 0, maxH + 4);
            const y_to = clampInt(s.y_to, y_from + 4, y_from + 1, maxH + 8);
            const facing = VALID_SIDES.includes(String(s.facing || '').toLowerCase())
                ? String(s.facing).toLowerCase()
                : 'east';
            return {
                x: clampInt(s.x, 2, -8, maxW + 8),
                y_from,
                y_to,
                z: clampInt(s.z, 2, -8, maxD + 8),
                facing,
                width: clampInt(s.width, 1, 1, 4),
                material: valBlk(s.material, 'spruce_stairs'),
                base_material: valBlk(s.base_material, 'spruce_planks'),
                railing: s.railing ? valBlk(s.railing, 'spruce_fence') : null,
                cut_ceiling: s.cut_ceiling !== false,
            };
        })
        : [];

    const ladders = Array.isArray(src.ladders)
        ? src.ladders.slice(0, 8).filter((l) => l && typeof l === 'object').map((l) => {
            const y_from = clampInt(l.y_from, 1, 0, maxH + 6);
            const y_to = clampInt(l.y_to, y_from + 4, y_from + 1, maxH + 12);
            const facing = VALID_SIDES.includes(String(l.facing || '').toLowerCase())
                ? String(l.facing).toLowerCase()
                : 'south';
            return {
                x: clampInt(l.x, 2, -8, maxW + 8),
                z: clampInt(l.z, 2, -8, maxD + 8),
                y_from,
                y_to,
                facing,
                backing_material: valBlk(l.backing_material, 'stone_bricks'),
                cut_ceiling: l.cut_ceiling !== false,
            };
        })
        : [];

    const furnishings = Array.isArray(src.furnishings)
        ? src.furnishings.slice(0, 24).filter((f) => f && typeof f === 'object').map((f) => {
            const k = String(f.kind || 'storage_rack').toLowerCase();
            const kind = VALID_KINDS.includes(k) ? k : 'storage_rack';
            const facing = VALID_SIDES.includes(String(f.facing || '').toLowerCase())
                ? String(f.facing).toLowerCase()
                : 'south';
            return {
                kind,
                x: clampInt(f.x, 2, -8, maxW + 8),
                y: clampInt(f.y, 1, 0, maxH + 6),
                z: clampInt(f.z, 2, -8, maxD + 8),
                width: clampInt(f.width, 2, 1, 8),
                depth: clampInt(f.depth, 1, 1, 8),
                height: clampInt(f.height, 2, 1, 4),
                facing,
                material: valBlk(f.material, 'spruce_planks'),
                accent: f.accent ? valBlk(f.accent, 'red_carpet') : null,
            };
        })
        : [];

    const lighting = Array.isArray(src.lighting)
        ? src.lighting.slice(0, 20).filter((l) => l && typeof l === 'object').map((l) => ({
            x: clampInt(l.x, 2, -8, maxW + 8),
            y: clampInt(l.y, 1, 0, maxH + 6),
            z: clampInt(l.z, 2, -8, maxD + 8),
            block: valBlk(l.block, 'torch'),
        }))
        : [];

    return {
        data: {
            design_summary: String(src.design_summary || '').slice(0, 400),
            rooms: Array.isArray(src.rooms) ? src.rooms.slice(0, 12) : [],
            partitions,
            staircases,
            ladders,
            furnishings,
            lighting,
        },
        warnings,
    };
}

export async function runInteriorAgent(vlm, {
    dimensionsData,
    featuresData,
    blocksData,
    catalog,
    imageName = 'reference.png',
}) {
    const systemPrompt = buildInteriorSystemPrompt();
    const wood = blocksData?.material_observations?.wood_species || 'spruce';
    const interiorStaples = [
        'ladder', 'torch', 'lantern', 'chain', 'barrel', 'chest', 'crafting_table',
        'furnace', 'bookshelf', 'lectern', 'anvil', 'red_carpet', 'brown_carpet', 'white_wool', 'red_wool',
        `${wood}_planks`, `${wood}_stairs`, `${wood}_slab`, `${wood}_fence`, `${wood}_door`,
        'stone_bricks', 'stone_brick_stairs',
    ];
    const allowedPool = [...new Set([...(blocksData?.allowed_block_ids || []), ...interiorStaples])];

    const userText = [
        `Design a coherent, walkable, furnished interior for ${imageName} grounded in the locked exterior shell below:`,
        '',
        '=== AGENT 1: LOCKED 3D OUTLINE & FLOOR LEVELS ===',
        JSON.stringify({
            footprint_shape: dimensionsData?.footprint_shape,
            compound_only: dimensionsData?.compound_only,
            main_footprint: dimensionsData?.main_footprint,
            floor_levels: dimensionsData?.floor_levels,
            volumes: (dimensionsData?.volumes || []).map((v) => ({
                id: v.id, role: v.role, x: v.x, y: v.y, z: v.z, width: v.width, depth: v.depth, height: v.height, open_shared_walls: v.open_shared_walls,
            })),
            chimney_spans: dimensionsData?.chimney_spans || [],
        }, null, 2),
        '',
        '=== AGENT 2: ARCHETYPE & EXTERIOR OPENINGS (KEEP CLEAR!) ===',
        JSON.stringify({
            building_archetype: featuresData?.building_archetype,
            theme_summary: featuresData?.theme_summary,
            facade_openings: featuresData?.facade_openings,
            chimneys: featuresData?.roof_and_crown?.chimneys || [],
        }, null, 2),
        '',
        '=== AGENT 3: WOOD SPECIES & ALLOWED INTERIOR BLOCKS ===',
        JSON.stringify({
            wood_species: wood,
            wall_primary: blocksData?.role_blocks?.wall_primary,
            interior_floor: blocksData?.role_blocks?.interior_floor,
            allowed_interior_blocks: allowedPool,
        }, null, 2),
        '',
        'Return ONLY valid JSON.',
    ].join('\n');

    let rawText = '';
    let parsed = null;
    let usage = null;
    let totalLatency = 0;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY a single valid JSON object.`,
            imageBuffers: [],
            maxTokens: 4096,
            temperature: 0.25,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`Agent 4 (Interior) JSON parse failed: ${err.message}`);
        }
    }

    const { data, warnings } = normalizeInteriorExtraction(parsed, catalog, dimensionsData);
    return {
        data,
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
        warnings,
    };
}
