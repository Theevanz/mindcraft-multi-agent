/**
 * Agent 2 — Visual Features & Exterior Details Mapper:
 * Runs sequentially AFTER Agent 1's Outline Gate so every opening, balcony,
 * roof/parapet profile, awning, and exterior prop is pinned directly onto
 * Agent 1's locked footprint & named volumes with zero contradictions.
 * Zero Minecraft block IDs, zero hex codes, zero interior design bloat.
 */
import { parseJsonResponse } from '../vlm_client.js';
import { loadDetailPlaybookText } from '../palette_lookup.js';

export function buildFeaturesSystemPrompt({ multiView = false } = {}) {
    const intro = multiView
        ? [
            'You are Specialist Agent 2: 360° Architectural Visual Features & Details Mapper.',
            'Your ONLY job is to inspect ALL attached building angles (`FRONT`, `BACK`, `LEFT`, `RIGHT`, `3D ISO`, `TOP-DOWN`) and map EVERY visible exterior feature across all 4 faces + roof onto Agent 1\'s locked 3D outline — ZERO guessing of sides/back because they are directly visible!',
            'Do NOT invent interior rooms/furniture (Agent 4 designs interiors) and do NOT output Minecraft block IDs (Agent 3 picks blocks).',
        ]
        : [
            'You are Specialist Agent 2: Architectural Visual Features & Details Mapper.',
            'Your ONLY job is to carefully inspect the building photo and map EVERY visible architectural exterior feature onto Agent 1\'s locked 3D outline, PLUS propose a coherent exterior continuation for the unseen back/sides.',
            'Do NOT invent interior rooms/furniture (Agent 4 designs interiors) and do NOT output Minecraft block IDs (Agent 3 picks blocks).',
        ];

    const backSection = multiView
        ? [
            '6. 360° OBSERVED FACE DETAILS (`observed_face_details` — GROUND TRUTH FROM MULTI-VIEW):',
            '   - Record every exact detail observed on `south` (front), `north` (back — e.g. rear stair/log buttress, no back door, gable stone motif), `west` (left — windows, shutters, eave beam log ends, rear/front trim), `east` (right — chimney rising through slope, windows, shutters, eave beam log ends), and `roof_top` (gable peak finials, ridge line, contrasting slope vs bargeboard).',
            '   - For every opening in `facade_openings[]`, set exact `side` (`"south" | "north" | "west" | "east"`) and `shutter_sides` (e.g. `["right"]` if only a right shutter is visible, `["left", "right"]` if both!).',
        ]
        : [
            '6. BACK & SIDES EXTERIOR CONTINUATION:',
            '   - Coherent 360-degree continuation matching front roof/parapet/window style with NO stray back doors.',
        ];

    return [
        ...intro,
        '',
        loadDetailPlaybookText(),
        '',
        'SYSTEMATIC ZONE-BY-ZONE EXTRACTION CHECKLIST (ZERO OMISSIONS):',
        'IMPORTANT TWO-LAYER SEPARATION: Separate Layer 1 (Structural Shell: main walls, corners, pitched roof, real doors/windows) from Layer 2 (`decorative_helpers[]`: exterior shutters, thin trapdoor/slab door hoods, exterior fence struts, protruding horizontal log eave beam ends, stepped rear/side buttresses, under-eave brackets, tapered chimney necks, stair roof slopes). NEVER confuse protruding eave beam ends or glass frames with `light_gray_concrete` wall vents!',
        '1. OUTLINE & VOLUME MAPPING (WITH ANTI-MERGE VETO):',
        '   - Map every visible wing, tower, protruding forebuilding, balcony, or porch to Agent 1\'s exact volume ID (or `"main"`).',
        '   - CRITICAL ANTI-MERGE RULE: If Agent 1 merged two visibly separate side-by-side features (e.g. a protruding left balcony with small windows and an adjacent arched main door on the main wall) into one forebuilding box, DO NOT cram both onto that box! Pin the main arched door to `target_volume_id: "main"` beside the balcony, keep the balcony separate, and record the exact split in `outline_notes[]`.',
        '   - For every protruding forebuilding/balcony, explicitly state whether its roof is a walkable terrace and check carefully for an upper doorway on the main wall opening onto it.',
        '   - For towers, state exact position and check carefully for any doorway opening from a tower onto the main/wing roof deck.',
        '   - If you notice any structural discrepancy in Agent 1\'s outline (e.g. missed balcony, L-shape wing, or wrong tower corner), note it clearly in `outline_notes[]`.',
        '',
        '2. ROOF, PARAPET, RAILINGS & CROWN:',
        '   - Exact roof style: gable (pitched triangular ends), hip, flat, shed, terrace, crenellated (castle battlements), or pyramid.',
        '   - For pitched gable roofs: state `ridge_axis` (`"z"` if the triangular gable peak faces the front viewer, `"x"` if the long roof slope faces the front viewer), `pitch` (`"steep"` if taller than 45 degrees, else `"normal"`), and `has_contrasting_barge_trim` (true if front/back gable edge beams use dark timber contrasting with the roof slope!).',
        '   - Inspect railings & battlements closely! Only describe crenellations if the building actually has castle battlements (NEVER invent crenellations on pitched-roof houses!).',
        '   - State whether a flat wooden deck sits RECESSED INSIDE a stone parapet and whether the crown flares outward on corbels.',
        '   - If pitched gable/hip: note overhang, ridge cap pattern, and exact locations of any roof moss/foliage patches (`has_roof_moss=false` if clean!).',
        '   - Chimneys: exact count, placement, shaft look, cap detail.',
        '',
        '2b. WALL SURFACE, TIMBER FRAMING & JETTIES:',
        '   - Explicitly flag `has_timber_framing: true` if upper walls have regular dark vertical timber studs/beams dividing clean plaster panels.',
        '   - Explicitly flag `has_jetty_overhang: true` if the upper floor projects 1 block outward over the ground floor with horizontal timber beam trim.',
        '',
        '3. FRONT OPENINGS (STRICT LEFT-TO-RIGHT INDIVIDUAL COUNTING + UPPER DOORS):',
        '   - Check BOTH ground-level AND upper-level doorways (e.g. an open doorway onto a balcony terrace and any door from a rear tower onto the main roof deck).',
        '   - Every DOOR / ARCHWAY: `target_volume_id`, open vs closed, single vs double, `arch_shape` (`none | pointed | rounded`), whether the arch curve uses stepped/angled masonry (`arch_has_stair_curve`), recessed alcove depth + backing look, and `exterior_stairs` (`step_count` AND exact `stairs_width` — never shrink an 8-wide staircase to 3!).',
        '   - Every WINDOW: count EVERY SINGLE ONE individually from left to right (if you see 3 tall slits, write `count: 3` and list positions 1, 2, 3 in `layout_note` — NEVER miscount 3 as 2!), proportions (1x2, 1x4, 3x2), glazing look (iron bars vs glass vs warm lit panes), `has_shutters` (true if open vertical wooden trapdoor shutters flank the window!), and frame thickness (`none_flush_stone | thin_recessed_trim | lintel_only | sill_and_planter | full_block_frame`).',
        '',
        '4. EXTERIOR AWNINGS / PROTRUDING SHELTERS:',
        '   - Any open post-and-canopy door hood or porch shelter belongs here (`awnings_and_porches[]`) — NEVER treat an open post canopy as a solid enclosed room box!',
        '',
        '5. EXTERIOR PROPS, LIGHTING & LANDSCAPING:',
        '   - Ground bushes/hedges: exact locations and heights (1-block bushes vs 2-3 block hedges).',
        '   - Lighting: strictly distinguish UPRIGHT torches from HANGING lanterns.',
        '   - Ground path, barrels, chests, planters.',
        '   - Set `has_wall_moss=true` ONLY if green moss visibly grows on the walls.',
        '',
        ...backSection,
        '',
        'Return ONLY valid JSON matching this schema:',
        '{',
        '  "building_archetype": "short name e.g. medieval L-shaped stone mini-castle",',
        '  "theme_summary": "1-2 sentence architectural summary",',
        '  "outline_notes": [],',
        '  "massing_and_volumes": [',
        '    { "volume_id": "left_tower", "name": "left_tower", "position": "left front corner", "description": "square crenellated watchtower with flared corbel crown and recessed wood top", "has_walkable_top": true }',
        '  ],',
        '  "roof_and_crown": {',
        '    "style": "gable | hip | flat | shed | terrace | crenellated | pyramid",',
        '    "ridge_axis": "x | z",',
        '    "pitch": "normal | steep",',
        '    "has_contrasting_barge_trim": false,',
        '    "finial_height": 0,',
        '    "parapet_profile": "e.g. stone battlements topped with stair-shaped notched merlons/railings, or none for pitched roof",',
        '    "corbel_machicolation": false,',
        '    "recessed_deck_inside_parapet": false,',
        '    "crenellation_pattern": "alternating | solid | stairs_notched | none",',
        '    "overhang": "none | 1_block",',
        '    "ridge_detail": "none | solid | alternating_raised_caps",',
        '    "has_roof_moss": false,',
        '    "roof_moss_locations": [],',
        '    "chimneys": [',
        '      { "position": "left gable end", "description": "pale stone shaft with small terracotta pot cap" }',
        '    ]',
        '  },',
        '  "wall_surface": {',
        '    "has_wall_moss": false,',
        '    "has_timber_framing": false,',
        '    "has_jetty_overhang": false,',
        '    "banding": "uniform stone masonry | lower stone base + upper plaster | etc.",',
        '    "corner_treatment": "none_flush_masonry | vertical_timber_posts | stone_quoins",',
        '    "horizontal_trim": "none | eaves wood trim | jetty beam | etc."',
        '  },',
        '  "facade_openings": [',
        '    {',
        '      "kind": "door | window",',
        '      "side": "south | north | west | east",',
        '      "target_volume_id": "main | volume_id",',
        '      "location": "main_front_center | front_forebuilding | right_tower_terrace | etc.",',
        '      "count": 1,',
        '      "layout_note": "left-to-right positions and spacing",',
        '      "open_or_closed": "closed | open | glazed",',
        '      "arch_shape": "none | pointed | rounded",',
        '      "arch_has_stair_curve": false,',
        '      "has_shutters": false,',
        '      "shutter_sides": ["left", "right"],',
        '      "recessed": true,',
        '      "recess_description": "warm wood recessed alcove with centered double door",',
        '      "glazing_or_door_look": "solid medium-brown wooden double door with iron bands | iron bar slits | dark window panes",',
        '      "frame_style": "none_flush_stone | thin_recessed_trim | lintel_only | sill_and_planter | full_block_frame",',
        '      "exterior_stairs": { "type": "none | single_step | multi_step", "step_count": 3, "stairs_width": 6, "leads_to": "elevated main doorway" }',
        '    }',
        '  ],',
        '  "awnings_and_porches": [',
        '    { "side": "front", "description": "protruding wooden canopy with corner posts and alternating slats", "pattern": "alternating | solid" }',
        '  ],',
        '  "exterior_props_and_foliage": [',
        '    { "kind": "bush | hedge | torch | hanging_lantern | barrel | chest | path", "location": "where around front/sides/parapet", "size_note": "low 1-block bushes", "count_or_span": "description" }',
        '  ],',
        '  "decorative_helpers": [',
        '    { "kind": "shutter | door_canopy | fence_strut | eave_beam | buttress | bracket | chimney_neck | stair_slope", "side": "south | north | west | east | roof", "location": "exact position along wall/eave", "description": "e.g. vertical spruce trapdoor shutter on right side of front upper window, or protruding oak log beam ends under side eaves" }',
        '  ],',
        '  "observed_face_details": {',
        '    "south": ["front facade specifics"],',
        '    "north": ["back wall specifics e.g. central buttress, gable motif"],',
        '    "west": ["left wall specifics e.g. window, shutters, eave beam ends"],',
        '    "east": ["right wall specifics e.g. chimney slope, window, eave beam ends"],',
        '    "roof_top": ["ridge, finials, bargeboard vs slope contrast"]',
        '  },',
        '  "back_and_sides_plan": "Specific summary of north/west/east walls, windows, roof continuation, and side features"',
        '}',
    ].join('\n');
}

export function normalizeFeaturesExtraction(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    return {
        building_archetype: String(src.building_archetype || 'minecraft_building').slice(0, 80),
        theme_summary: String(src.theme_summary || '').slice(0, 400),
        outline_notes: Array.isArray(src.outline_notes) ? src.outline_notes.map((n) => String(n).slice(0, 220)).slice(0, 8) : [],
        massing_and_volumes: Array.isArray(src.massing_and_volumes) ? src.massing_and_volumes.slice(0, 12) : [],
        roof_and_crown: {
            style: String(src.roof_and_crown?.style || 'gable').toLowerCase(),
            ridge_axis: src.roof_and_crown?.ridge_axis === 'z' ? 'z' : 'x',
            pitch: String(src.roof_and_crown?.pitch || '').toLowerCase() === 'steep' ? 'steep' : 'normal',
            has_contrasting_barge_trim: Boolean(src.roof_and_crown?.has_contrasting_barge_trim),
            finial_height: Math.max(0, Math.min(3, Math.floor(Number(src.roof_and_crown?.finial_height) || 0))),
            parapet_profile: String(src.roof_and_crown?.parapet_profile || '').slice(0, 220),
            corbel_machicolation: Boolean(src.roof_and_crown?.corbel_machicolation),
            recessed_deck_inside_parapet: Boolean(src.roof_and_crown?.recessed_deck_inside_parapet),
            crenellation_pattern: String(src.roof_and_crown?.crenellation_pattern || 'none').toLowerCase(),
            overhang: String(src.roof_and_crown?.overhang || 'none').toLowerCase(),
            ridge_detail: String(src.roof_and_crown?.ridge_detail || 'none').toLowerCase(),
            has_roof_moss: Boolean(src.roof_and_crown?.has_roof_moss),
            roof_moss_locations: Array.isArray(src.roof_and_crown?.roof_moss_locations) ? src.roof_and_crown.roof_moss_locations.slice(0, 8) : [],
            chimneys: Array.isArray(src.roof_and_crown?.chimneys) ? src.roof_and_crown.chimneys.slice(0, 4) : [],
        },
        wall_surface: {
            has_wall_moss: Boolean(src.wall_surface?.has_wall_moss),
            has_timber_framing: Boolean(src.wall_surface?.has_timber_framing),
            has_jetty_overhang: Boolean(src.wall_surface?.has_jetty_overhang),
            banding: String(src.wall_surface?.banding || 'uniform').slice(0, 200),
            corner_treatment: String(src.wall_surface?.corner_treatment || 'none_flush_masonry').slice(0, 120),
            horizontal_trim: String(src.wall_surface?.horizontal_trim || 'none').slice(0, 160),
        },
        facade_openings: Array.isArray(src.facade_openings) ? src.facade_openings.slice(0, 24) : [],
        awnings_and_porches: Array.isArray(src.awnings_and_porches) ? src.awnings_and_porches.slice(0, 4) : [],
        exterior_props_and_foliage: Array.isArray(src.exterior_props_and_foliage) ? src.exterior_props_and_foliage.slice(0, 24) : [],
        decorative_helpers: Array.isArray(src.decorative_helpers) ? src.decorative_helpers.slice(0, 32) : [],
        observed_face_details: (src.observed_face_details && typeof src.observed_face_details === 'object')
            ? {
                south: Array.isArray(src.observed_face_details.south) ? src.observed_face_details.south.map((s) => String(s).slice(0, 220)).slice(0, 10) : [],
                north: Array.isArray(src.observed_face_details.north) ? src.observed_face_details.north.map((s) => String(s).slice(0, 220)).slice(0, 10) : [],
                west: Array.isArray(src.observed_face_details.west) ? src.observed_face_details.west.map((s) => String(s).slice(0, 220)).slice(0, 10) : [],
                east: Array.isArray(src.observed_face_details.east) ? src.observed_face_details.east.map((s) => String(s).slice(0, 220)).slice(0, 10) : [],
                roof_top: Array.isArray(src.observed_face_details.roof_top) ? src.observed_face_details.roof_top.map((s) => String(s).slice(0, 220)).slice(0, 10) : [],
            }
            : null,
        back_and_sides_plan: String(src.back_and_sides_plan || '').slice(0, 500),
        interior_details_plan: Array.isArray(src.interior_details_plan) ? src.interior_details_plan.slice(0, 10) : [],
    };
}

export async function runFeaturesAgent(vlm, {
    croppedBuffer,
    dimensionsData = null,
    imageName = 'reference.png',
    multiView = false,
    allViewsSheetBuffer = null,
}) {
    const systemPrompt = buildFeaturesSystemPrompt({ multiView });
    const outlineContext = dimensionsData
        ? [
            '=== LOCKED OUTLINE FROM AGENT 1 (pin every feature onto these exact volumes & spans) ===',
            JSON.stringify({
                footprint_shape: dimensionsData.footprint_shape,
                compound_only: dimensionsData.compound_only,
                main_footprint: dimensionsData.main_footprint,
                volumes: (dimensionsData.volumes || []).map((v) => ({
                    id: v.id, role: v.role, x: v.x, z: v.z, width: v.width, depth: v.depth, height: v.height,
                    open_shared_walls: v.open_shared_walls, placement_note: v.placement_note,
                })),
                front_feature_spans: dimensionsData.front_feature_spans,
                side_feature_spans: dimensionsData.side_feature_spans || [],
                chimney_spans: dimensionsData.chimney_spans || [],
            }, null, 2),
        ].join('\n')
        : '';

    const userText = [
        multiView
            ? `Inspect ALL 6 angles of ${imageName} carefully and map EVERY visible exterior feature across FRONT, BACK, LEFT, RIGHT, ISO, and TOP onto the outline.`
            : `Inspect ${imageName} carefully and map EVERY visible exterior feature onto the outline, plus a coherent plan for the unseen back/sides.`,
        outlineContext,
        multiView
            ? 'Record side-specific openings (including asymmetric shutter_sides!), gable finials, eave beam ends, rear buttresses, awning posts/canopy, and chimney location in observed_face_details.'
            : 'Count every single window slit individually left-to-right, note railing/battlement stair shapes vs flat blocks, note wide staircase widths, and verify moss presence.',
        'Return ONLY valid JSON.',
    ].filter(Boolean).join('\n\n');

    const imageBuffers = multiView
        ? [allViewsSheetBuffer, croppedBuffer].filter(Boolean)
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
            temperature: 0.2,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`Agent 2 (Visual Features) JSON parse failed: ${err.message}`);
        }
    }

    const data = normalizeFeaturesExtraction(parsed);
    return {
        data,
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
        warnings: [],
    };
}
