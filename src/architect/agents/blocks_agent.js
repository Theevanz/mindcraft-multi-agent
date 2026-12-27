/**
 * Agent 3 — Faithful Minecraft 1.21.4 Block & Smart Block-Play Identifier:
 * Runs sequentially AFTER Agent 2 so it knows every architectural feature
 * (railings, arches, sills, corbels, walls, openings) and assigns BOTH exact
 * Minecraft 1.21.4 block IDs AND smart non-full-block plays (stairs, slabs,
 * walls, trapdoors, inverted-stair arches).
 */
import { parseJsonResponse } from '../vlm_client.js';
import { resolveMaterialRef, sanitizePaletteEntries } from '../spec_schema.js';
import { loadDetailPlaybookText } from '../palette_lookup.js';

export function buildBlocksSystemPrompt(richCatalogText) {
    return [
        'You are Specialist Agent 3: Faithful Minecraft 1.21.4 Block & Smart Block-Play Identifier.',
        'Your ONLY job is to examine the building photo + Agent 2\'s feature inventory and identify:',
        '1) Exact Minecraft 1.21.4 block IDs for every surface (walls, wood species, roofs, windows, props, interior palette).',
        '2) SMART BLOCK PLAYS (`block_plays[]`): wherever builders used STAIRS, SLABS, WALLS, or TRAPDOORS instead of plain full cubes (e.g., stair-shaped battlements/railings, inverted-stair corbels, inverted-stair arch curves, slab/stair window sills & headers).',
        'Do NOT estimate dimensions or write Spec JSON schemas — other specialists handle geometry and assembly.',
        '',
        'CRITICAL MATERIAL & SMART BLOCK-PLAY GUARDRAILS:',
        '0. STRICT NO-CONFETTI PALETTE RULE (CRITICAL FOR CLEAN WALLS & ROOFS!):',
        '   - `palettes` is a RANDOM per-block noise mixer — ONLY mix subtle same-color, same-shape weathering (e.g., `stone_bricks` + `cracked_stone_bricks`, or `white_terracotta` 100%).',
        '   - NEVER mix contrasting colors, wood logs (`*_log`), wood planks on plaster/stone, or slabs/stairs inside a `palettes` array! Putting `spruce_log` inside a `white_terracotta` palette ruins the wall with random brown confetti!',
        '   - For timber-framed plaster walls: set `palettes.wall_primary` to 100% clean plaster (e.g. `white_terracotta` or `smooth_sandstone` or `pale_oak_planks`) and put the dark wood beams into `role_blocks.timber_frame` and `role_blocks.wall_corners`!',
        '   - For pitched roofs with dark wood edge trim: put the main roof tiles (`orange_terracotta` / `bricks` / `spruce_stairs`) in `role_blocks.roof_slope` and the contrasting gable edge trim in `role_blocks.roof_barge`!',
        '1. SMART BLOCK PLAYS & DECORATIVE HELPERS (LOOK CLOSELY AT SILHOUETTE & EDGES):',
        '   - Pitched Roofs: ALWAYS use `*_stairs` (`oak_stairs`, `spruce_stairs`, etc.) for `role_blocks.roof_slope` and `role_blocks.roof_barge` on sloped Minecraft roofs — NEVER plain flat `*_planks`!',
        '   - Decorative Helpers (`block_plays[]` MUST list EVERY visible helper):',
        '     * Trapdoors: vertical shutters (`*_trapdoor` next to glass) and flat thin door hoods/awnings (`half=top`).',
        '     * Fences: porch/awning posts AND exterior side wall bracing struts (`fence_strut`).',
        '     * Horizontal Logs: light square ring-grain wood ends under side eaves = `eave_beam` (e.g. `oak_log[axis=x]`), NEVER `light_gray_concrete` vents!',
        '     * Stone Walls: narrower chimney neck right below chimney cap = `chimney_neck` (`stone_brick_wall`).',
        '     * Stepped Buttress / Brackets / Sills: `*_stairs` / `*_slab` / `*_log`.',
        '   - Railings / Battlements: check if merlons or railings use `stone_brick_stairs` (or `*_stairs` / `*_slab` / `*_wall`) rather than plain full `stone_bricks` cubes! If stairs are used on top of the parapet, record `technique: "stairs_alternating" | "stairs_inward" | "stairs_outward"` and `crenellation_material: "stone_brick_stairs"`!',
        '   - Arched Doors/Windows: check if pointed or rounded arch curves are smoothed with inverted `*_stairs` (`arch_trim`).',
        '   - Corbels / Machicolations: inverted `*_stairs` flaring under parapet/tower crowns.',
        '   - Window Sills / Lintels / Awnings: `*_slab`, `*_stairs`, `*_trapdoor`, `*_fence`.',
        '2. CLEAN vs MOSSY MASONRY:',
        '   - Inspect walls & roof closely: ONLY pick `mossy_stone_bricks`, `mossy_cobblestone`, or roof `oak_leaves`/`moss_carpet` if GREEN moss or foliage is visibly growing ON THAT SURFACE.',
        '3. WOOD SPECIES & SUNLIGHT CALIBRATION:',
        '   - Top-lit horizontal wood surfaces (decks, stairs, terraces) appear ~15% brighter than vertical side faces (`sun:` vs `ns:` hex in the catalog).',
        '   - Cross-check BOTH color tone AND door hardware texture:',
        '     * `spruce` (#735531, sun:#846238): medium warm milk-chocolate brown; `spruce_door` is SOLID vertical planks with horizontal iron bands (NO window holes!).',
        '     * `oak` (#a2834f, sun:#ba975b): lighter pale golden-tan/honey; `oak_door` has a 2x2 grid of window holes at the top.',
        '     * `dark_oak` (#432b14): very dark espresso chocolate; `dark_oak_door` is dark 6-panel.',
        '     * `acacia` (#a85a32): warm burnt orange; `jungle` (#a07351): warm pinkish-tan; `birch` (#c0af79): pale cream.',
        '   - Match the ENTIRE wood family consistently (`*_planks`, `*_stairs`, `*_slab`, `*_door`, `*_trapdoor`, `*_fence`, `stripped_*_log`).',
        '4. SHADOW vs BLUE-GREY TERRACOTTA:',
        '   - Cool blue-grey shading under an eave/overhang is SHADOW on stone, NOT `light_blue_terracotta`, unless sunlit walls are genuinely smooth blue-grey plaster.',
        '5. OPENINGS, WINDOWS & LIGHTING:',
        '   - NEVER use `black_concrete` or wool for windows or dark doorways! Use `iron_bars`, `glass_pane`, `black_stained_glass_pane`, `gray_stained_glass_pane`, `air`, or the matched `*_door`.',
        '   - Check whether warm glowing slits behind stone are `glass_pane` / `orange_stained_glass_pane` / `yellow_stained_glass_pane` backed by interior light, OR `iron_bars` (never solid `oak_planks`!).',
        '   - Use `torch` for upright torches and `lantern` ONLY for hanging/placed iron lanterns.',
        '6. STRICT CATALOG GROUNDING:',
        '   - ONLY output exact plain Minecraft 1.21.4 block IDs from the catalog below (NO `minecraft:` prefix).',
        '   - Set unused roles to `null`.',
        '',
        loadDetailPlaybookText(),
        '',
        richCatalogText,
        '',
        'Return ONLY valid JSON matching this schema:',
        '{',
        '  "material_observations": {',
        '    "masonry_is_mossy": false,',
        '    "wood_species": "spruce | oak | dark_oak | acacia | jungle | birch | none",',
        '    "lighting_note": "Brief note on sunlit vs shaded tones observed"',
        '  },',
        '  "palettes": {',
        '    "wall_primary": [{ "block": "stone_bricks", "weight": 75 }, { "block": "cracked_stone_bricks", "weight": 15 }, { "block": "stone", "weight": 10 }],',
        '    "wall_base": [{ "block": "stone_bricks", "weight": 80 }, { "block": "cobblestone", "weight": 20 }],',
        '    "roof_slope": null',
        '  },',
        '  "role_blocks": {',
        '    "wall_primary": "stone_bricks",',
        '    "wall_base": "cobblestone",',
        '    "wall_corners": null,',
        '    "timber_frame": null,',
        '    "wall_trim": null,',
        '    "roof_slope": null,',
        '    "roof_barge": null,',
        '    "roof_fill": "spruce_planks",',
        '    "roof_ridge": null,',
        '    "roof_overgrowth": null,',
        '    "parapet": "stone_bricks",',
        '    "crenellation_block": "stone_brick_stairs",',
        '    "crenellation_style": "alternating | solid | stairs_inward | stairs_outward | stairs_alternating | slab_alternating | wall_alternating",',
        '    "corbel": "stone_brick_stairs",',
        '    "terrace_deck": "spruce_planks",',
        '    "door_block": "spruce_door",',
        '    "arch_trim": "stone_brick_stairs",',
        '    "recess_material": "spruce_planks",',
        '    "stairs_approach_stairs": "spruce_stairs",',
        '    "stairs_approach_base": "spruce_planks",',
        '    "window_fill": "iron_bars",',
        '    "window_frame": null,',
        '    "window_shutters": null,',
        '    "window_sill": null,',
        '    "awning_canopy": null,',
        '    "awning_canopy_alt": null,',
        '    "awning_post": null,',
        '    "awning_post_base": null,',
        '    "chimney_shaft": null,',
        '    "chimney_neck": null,',
        '    "chimney_cap": null,',
        '    "chimney_cap_top": null,',
        '    "eave_beam": null,',
        '    "fence_strut": null,',
        '    "buttress_block": null,',
        '    "buttress_cap": null,',
        '    "gable_motif": null,',
        '    "foliage_bushes": "oak_leaves",',
        '    "lighting_primary": "torch",',
        '    "path_blocks": ["spruce_planks", "coarse_dirt"],',
        '    "interior_floor": "spruce_planks",',
        '    "interior_props": ["torch", "barrel", "chest", "crafting_table", "furnace", "bookshelf"]',
        '  },',
        '  "block_plays": [',
        '    {',
        '      "feature": "parapet_railing | main_arch | tower_corbels | window_sill | etc.",',
        '      "technique": "stairs_alternating | stairs_inward | inverted_stair_arch | inverted_stair_corbel | slab_trim | trapdoor_canopy",',
        '      "blocks": ["stone_brick_stairs"],',
        '      "orientation_note": "e.g. stairs along parapet facing inward between full merlons"',
        '    }',
        '  ],',
        '  "justifications": {',
        '    "walls": "1-line visual justification",',
        '    "wood_and_doors": "1-line visual justification comparing wood tone and door texture",',
        '    "roof_or_parapet": "1-line visual justification including any stair/slab plays",',
        '    "windows_and_props": "1-line visual justification"',
        '  }',
        '}',
    ].join('\n');
}

export function normalizeBlocksExtraction(raw, catalog) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const warnings = [];
    const emptySet = new Set();

    const validateId = (rawId, roleName) => {
        if (rawId === null || rawId === undefined || rawId === '') return null;
        const s = String(rawId).trim();
        if (!s || s === 'null' || s === 'none') return null;
        if (s === 'air') return 'air';
        const resolved = resolveMaterialRef(s, emptySet, catalog, null);
        if (!resolved) {
            warnings.push(`Role "${roleName}" dropped unknown block "${rawId}"`);
            return null;
        }
        if (resolved !== s) {
            warnings.push(`Role "${roleName}" normalized "${rawId}" -> "${resolved}"`);
        }
        return resolved;
    };

    const palettes = {};
    const rawPalettes = (src.palettes && typeof src.palettes === 'object') ? src.palettes : {};
    for (const [pName, list] of Object.entries(rawPalettes)) {
        if (!Array.isArray(list) || list.length === 0) continue;
        const clean = [];
        for (const item of list) {
            const blk = typeof item === 'string' ? item : item?.block;
            const valid = validateId(blk, `palette.${pName}`);
            if (!valid || valid === 'air') continue;
            const w = Number(typeof item === 'object' ? item?.weight : 1);
            clean.push({ block: valid, weight: Number.isFinite(w) && w > 0 ? Math.min(100, w) : 10 });
        }
        const sanitized = sanitizePaletteEntries(clean, pName, catalog, warnings);
        if (sanitized.length > 0) palettes[pName] = sanitized;
    }

    const rawRoles = (src.role_blocks && typeof src.role_blocks === 'object') ? src.role_blocks : {};
    const role_blocks = {};
    const allowedBlocks = new Set(['air']);

    for (const [role, val] of Object.entries(rawRoles)) {
        if (role === 'crenellation_style') {
            role_blocks[role] = val ? String(val).trim().toLowerCase() : null;
            continue;
        }
        if (Array.isArray(val)) {
            const arr = val
                .map((v, i) => validateId(v, `${role}[${i}]`))
                .filter(Boolean);
            role_blocks[role] = [...new Set(arr)];
            for (const id of role_blocks[role]) allowedBlocks.add(id);
        } else {
            const valid = validateId(val, role);
            role_blocks[role] = valid;
            if (valid) allowedBlocks.add(valid);
        }
    }

    const block_plays = Array.isArray(src.block_plays)
        ? src.block_plays.slice(0, 16).filter((bp) => bp && typeof bp === 'object').map((bp, idx) => {
            const blks = Array.isArray(bp.blocks)
                ? bp.blocks.map((b, j) => validateId(b, `block_plays[${idx}].blocks[${j}]`)).filter(Boolean)
                : [];
            for (const id of blks) allowedBlocks.add(id);
            return {
                feature: String(bp.feature || 'feature').slice(0, 64),
                technique: String(bp.technique || 'detail').slice(0, 64),
                blocks: [...new Set(blks)],
                orientation_note: String(bp.orientation_note || '').slice(0, 220),
            };
        })
        : [];

    for (const entries of Object.values(palettes)) {
        for (const e of entries) allowedBlocks.add(e.block);
    }

    return {
        data: {
            material_observations: {
                masonry_is_mossy: Boolean(src.material_observations?.masonry_is_mossy),
                wood_species: String(src.material_observations?.wood_species || 'oak').slice(0, 40),
                lighting_note: String(src.material_observations?.lighting_note || '').slice(0, 260),
            },
            palettes,
            role_blocks,
            block_plays,
            allowed_block_ids: [...allowedBlocks],
            justifications: (src.justifications && typeof src.justifications === 'object') ? src.justifications : {},
        },
        warnings,
    };
}

export async function runBlocksAgent(vlm, {
    croppedBuffer,
    richCatalogText,
    catalog,
    featuresData = null,
    imageName = 'reference.png',
    multiView = false,
    allViewsSheetBuffer = null,
    isoBuffer = null,
}) {
    const systemPrompt = buildBlocksSystemPrompt(richCatalogText);
    const featuresContext = featuresData
        ? [
            '=== EXTERIOR FEATURES FROM AGENT 2 (assign blocks + smart block plays for each) ===',
            JSON.stringify({
                building_archetype: featuresData.building_archetype,
                roof_and_crown: featuresData.roof_and_crown,
                wall_surface: featuresData.wall_surface,
                facade_openings: featuresData.facade_openings,
                awnings_and_porches: featuresData.awnings_and_porches,
                exterior_props_and_foliage: featuresData.exterior_props_and_foliage,
                observed_face_details: featuresData.observed_face_details || null,
            }, null, 2),
        ].join('\n')
        : '';

    const userText = [
        `Identify EVERY faithful Minecraft 1.21.4 block ID AND smart block play (stair railings, curved arches, corbels, sills, slabs) visible in ${imageName} using the rich block descriptor catalog.`,
        ...(multiView ? [
            'MULTI-VIEW MATERIAL INSPECTION: Check ALL 6 angles (`FRONT`, `BACK`, `LEFT`, `RIGHT`, `3D ISO`, `TOP-DOWN`)! Notice any contrasting wood species between roof slopes (e.g. lighter oak planks/stairs) and darker gable bargeboard/trim (e.g. spruce stairs/planks), vertical barked oak logs vs stripped beams, chimney stone bricks, gable stone accents, and full `glass` blocks vs `glass_pane`.',
        ] : []),
        featuresContext,
        'Double-check wood species tone + door hardware, whether parapet railings use stairs/slabs instead of full blocks, whether masonry is clean or mossy, and window glazing.',
        'Return ONLY valid JSON.',
    ].filter(Boolean).join('\n\n');

    const imageBuffers = multiView
        ? [allViewsSheetBuffer, isoBuffer || croppedBuffer].filter(Boolean)
        : [croppedBuffer];

    let rawText = '';
    let parsed = null;
    let usage = null;
    let totalLatency = 0;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output a single valid JSON object ONLY.`,
            imageBuffers,
            maxTokens: 4096,
            temperature: 0.15,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`Agent 3 (Blocks) JSON parse failed: ${err.message}`);
        }
    }

    const { data, warnings } = normalizeBlocksExtraction(parsed, catalog);
    return {
        data,
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
        warnings,
    };
}
