/**
 * Agent 5 — Architectural Spec v2.1 Assembler & Surgical Patcher:
 * Synthesizes the chained outputs of Specialists 1-4 (Locked Outline ->
 * Exterior Features -> Validated Blocks & Smart Block Plays -> Coherent Interior)
 * into a complete Architectural Spec JSON v2.1, and on revision rounds applies
 * the Grader's surgical `must_fix` list while preserving `keep_unchanged` and `interior`.
 */
import { parseJsonResponse } from '../vlm_client.js';

export function buildBlueprintSystemPrompt() {
    return [
        'You are Specialist Agent 5: Mindcraft Architectural Spec v2.1 Assembler.',
        'Your ONLY job is to synthesize a valid, complete Architectural Spec JSON v2.1 from the chained specialist reports provided to you (and on revision rounds, apply the Grader\'s exact `must_fix` list while preserving `keep_unchanged` and working `interior`).',
        '',
        'STRICT GROUNDING RULES:',
        '1. Honor Agent 1\'s outline (`building_topology`, `footprint_shape`, `compound_only`, `ridge_axis`, `roof_pitch`, `volumes[]`, `open_shared_walls`, wide `stairs_width`).',
        '   - CRITICAL ANTI-DUPLICATION RULE: For a `single_body` building (`compound_only: false`), NEVER create a `main_house` / `stone_base` volume overlapping `dimensions`, NEVER stack flat `roof_*_step` boxes for a pitched roof (use `roof.style`, `ridge_axis`, `pitch`, `roof_height`!), and NEVER turn an open post canopy into an enclosed box in `volumes[]` (use `awnings[]`)!',
        '   - For L/U/T shapes (`compound_only: true`), express connected wings in `volumes[]` with `open_shared_walls: true`.',
        '2. Implement EVERY visible feature from Agent 2 (roof/parapet profile, timber framing, jetties, every door & arch & stairs_approach, exact window counts & shutters/frame styles, awnings, chimneys, exterior props, coherent back/sides).',
        '3. Use ONLY validated Minecraft 1.21.4 block IDs from Agent 3 (plus `"air"` and Agent 4\'s interior staple blocks). Keep `palettes` strictly coherent (NEVER mix `*_log`, `*_slab`, `*_stairs`, or contrasting hues into a random palette — use `walls.timber_frame` for dark wood studs over clean plaster, and `roof.barge_material` for contrasting gable trim!).',
        '4. Embed Agent 4\'s complete `interior` (`partitions`, `staircases`, `ladders`, `furnishings`) plus `lighting` torches as interior `props[]`.',
        '5. On revision rounds, fix EVERY item in `must_fix` and EVERY deterministic audit issue while STRICTLY keeping everything in `keep_unchanged` (and `interior`, unless `must_fix` explicitly targets interior) intact.',
        '',
        'COORDINATE & COMPILER RULES:',
        '- X = West->East, Z = North->South (South = FRONT facade), Y = Ground->Top.',
        '- `dimensions.compound_only`: `true` ONLY for L/U/T compound footprints built purely from `volumes[]`; `false` for single-body buildings (houses, cottages, castles with a single main body).',
        '- `walls.timber_frame`: optional `{ material, y_from, y_to, spacing, sides, horizontal_y, include_gable }` for regular vertical timber studs + beams over clean plaster bands (set `include_gable: true` to extend vertical studs & `horizontal_y` beams cleanly into gable triangles)!',
        '- `roof`: for pitched houses, NEVER set `crenellation_style` or battlements! Set `style: "gable"`, `ridge_axis: "x"|"z"`, `pitch: "normal"|"steep"`, `overhang: 1`, `slope_material` (main roof tile color), `barge_material` (optional contrasting gable edge timber), `gable_fill`. For flat-top castles, use `style: "crenellated"`, `terrace_material` recessed inside `parapet_material`, and `crenellation_style`.',
        '- `volumes[]`: ALWAYS use `{ id, x, y, z, width, depth, height }` (NEVER `x_from/x_to`!). ONLY use for genuine separate towers, forebuildings, balconies, or L/U/T wings — NEVER use `volumes[]` for window shutters (use `openings[].shutters`!) or same-footprint upper-floor walls (use `walls.bands` + `walls.timber_frame` + `walls.trim` with `protrude: true`!).',
        '- `openings[]`:',
        '  * Target sub-volumes via `"volume": "<volume_id>"` (or `null` for main wall when `compound_only: false`). On gable ends, `y_from` can extend into the gable triangle (`y_from >= wall_height`) for gable/attic windows!',
        '  * For elevated arched doors above stairs: `y_from >= stairs_approach.steps`. Pointed/rounded arches need `height >= 5`, `recess: 1`, `recess_material`, `door_width: 2`, and optional `arch_trim: "<stairs_id>"`.',
        '  * Optional `shutters: "<trapdoor_id>"` adds open vertical shutters flanking window jambs.',
        '  * `stairs_approach.width` can be wide (e.g., 6-8+ blocks wide) to match the photo!',
        '  * Never put `torch` as multi-high window `fill`; never stack open doorway directly above a closed door.',
        '- `interior`: `{ partitions: [...], staircases: [...], ladders: [...], furnishings: [...] }` compiled deterministically inside the shell.',
        '',
        'OUTPUT SCHEMA v2.1 (return ONLY a single valid JSON object — NO prose, NO markdown outside JSON):',
        '{',
        '  "meta": { "name": "short_snake_case_name", "theme_summary": "1-sentence summary", "front_observations": "summary", "back_reimagination": "summary" },',
        '  "dimensions": { "width": 11, "depth": 9, "wall_height": 7, "roof_height": 8, "compound_only": false },',
        '  "seed": 42,',
        '  "palettes": { "wall_primary": [{ "block": "<id>", "weight": 100 }] },',
        '  "floor": { "enabled": true, "material": "<id>", "levels": [0, 4] },',
        '  "walls": { "bands": [{ "y_from": 0, "y_to": 6, "material": "wall_primary", "sides": ["south", "north", "west", "east"] }], "corners": null, "trim": [], "timber_frame": null },',
        '  "roof": {',
        '    "style": "gable | hip | flat | shed | terrace | crenellated | pyramid | none",',
        '    "ridge_axis": "x | z", "pitch": "normal | steep", "overhang": 0, "slope_material": "<id>", "barge_material": null, "fill_material": "<id>",',
        '    "ridge_material": null, "ridge_pattern": "solid", "gable_fill": "wall_primary", "eaves_trim": null,',
        '    "terrace_material": "<id_or_null>", "parapet_material": "<id_or_null>", "parapet_height": 1,',
        '    "crenellation_material": "<id_or_null>", "crenellation_style": "alternating | stairs_alternating | stairs_inward | stairs_outward | slab_alternating | wall_alternating | solid",',
        '    "corbel_material": "<id_or_null>", "corbel_overhang": 0',
        '  },',
        '  "volumes": [],',
        '  "openings": [',
        '    { "type": "door", "side": "south", "volume": null, "x_offset": 4, "y_from": 0, "width": 2, "height": 3, "arch": "none", "arch_trim": null, "recess": 0, "recess_material": null, "door_width": 2, "fill": "<door_id_or_air>", "step": null, "stairs_approach": null }',
        '  ],',
        '  "awnings": [],',
        '  "chimneys": [],',
        '  "overgrowth": [],',
        '  "props": [ { "kind": "torch | lantern | bush | barrel | chest | block", "x": 1, "y": 1, "z": 2, "width": 1, "height": 1, "depth": 1, "block": "<id>", "support_block": null, "facing": null } ],',
        '  "interior": { "partitions": [], "staircases": [], "ladders": [], "furnishings": [] },',
        '  "cell_overrides": []',
        '}',
    ].join('\n');
}

export async function runBlueprintInitialAgent(vlm, {
    croppedBuffer,
    dimensionsData,
    featuresData,
    blocksData,
    interiorData = null,
    imageName = 'reference.png',
}) {
    const systemPrompt = buildBlueprintSystemPrompt();
    const userText = [
        `Assemble the complete Round 1 Architectural Spec JSON v2.1 for ${imageName} from the 4 chained specialist reports below (use the attached photo only as a spatial cross-check).`,
        '',
        '=== SPECIALIST 1: LOCKED 2D/3D OUTLINE & VOLUME MAP ===',
        JSON.stringify(dimensionsData, null, 2),
        '',
        '=== SPECIALIST 2: VISUAL FEATURES & BACK/SIDES PLAN ===',
        JSON.stringify(featuresData, null, 2),
        '',
        '=== SPECIALIST 3: VALIDATED BLOCKS & SMART BLOCK PLAYS ===',
        JSON.stringify(blocksData, null, 2),
        '',
        '=== SPECIALIST 4: COHERENT INTERIOR DESIGN ===',
        JSON.stringify(interiorData || { partitions: [], staircases: [], ladders: [], furnishings: [], lighting: [] }, null, 2),
        '',
        'Double-check before responding:',
        '- Honor `compound_only` & `open_shared_walls` if Agent 1 traced an L/U/T footprint.',
        '- Apply Agent 3\'s `block_plays` (stair crenellations, arch_trim, corbels) and wide `stairs_approach.width`.',
        '- Include ALL of Agent 4\'s `interior` (`partitions`, `staircases`, `ladders`, `furnishings`) and `lighting` torches.',
        'Return ONLY the valid Architectural Spec JSON v2.1.',
    ].join('\n');

    let rawText = '';
    let parsed = null;
    let usage = null;
    let totalLatency = 0;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY one valid JSON object matching Schema v2.1.`,
            imageBuffers: [croppedBuffer],
            maxTokens: 8192,
            temperature: 0.2,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`Agent 5 (Blueprint R1) JSON parse failed: ${err.message}`);
        }
    }

    return {
        rawSpec: parsed,
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
    };
}

export async function runBlueprintRevisionAgent(vlm, {
    compareBuffer,
    previousSpec,
    gradeReport,
    blocksData,
    audit,
    functionalAudit,
    roundNumber,
}) {
    const systemPrompt = buildBlueprintSystemPrompt();
    const auditLines = [];
    if (audit?.repairs?.length) {
        auditLines.push(`Physical Support Audit Repairs (FIX root cause so 0 repairs occur): ${JSON.stringify(audit.repairs.slice(0, 12))}`);
    }
    if (functionalAudit?.issues?.length) {
        auditLines.push('Functional Coherence Issues (MUST FIX ALL CRITICAL & WARNING):');
        for (const issue of functionalAudit.issues) {
            auditLines.push(`- [${issue.severity}] (${issue.code}) ${issue.message}`);
        }
    }
    if (auditLines.length === 0) {
        auditLines.push('Deterministic Physical & Functional Audits: PASS (0 issues).');
    }

    const userText = [
        `REVISION ROUND ${roundNumber}: Update the Architectural Spec JSON v2.1 to resolve EVERY item in the Grader's \`must_fix\` list and any deterministic audit issues, while STRICTLY preserving everything in \`keep_unchanged\` and the working \`interior\` layout unless \`must_fix\` targets it.`,
        'Refer to the attached 6-panel comparison image (Front, 3D Iso, Top-Down Footprint, Back, and Interior Floor Plan).',
        '',
        '=== GRADER REPORT ===',
        JSON.stringify(gradeReport, null, 2),
        '',
        '=== DETERMINISTIC AUDIT STATUS ===',
        auditLines.join('\n'),
        '',
        '=== ALLOWED VALIDATED BLOCKS & PLAYS (Specialist 3) ===',
        JSON.stringify({
            allowed_block_ids: blocksData?.allowed_block_ids || [],
            palettes: blocksData?.palettes || {},
            role_blocks: blocksData?.role_blocks || {},
            block_plays: blocksData?.block_plays || [],
        }, null, 2),
        '',
        '=== PREVIOUS ARCHITECTURAL SPEC JSON v2.1 (modify surgically, do NOT drop unrelated working sections!) ===',
        JSON.stringify(previousSpec, null, 2),
        '',
        'Return ONLY the complete updated Architectural Spec JSON v2.1.',
    ].join('\n');

    let rawText = '';
    let parsed = null;
    let usage = null;
    let totalLatency = 0;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY one valid JSON object matching Schema v2.1.`,
            imageBuffers: [compareBuffer],
            maxTokens: 8192,
            temperature: 0.2,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`Agent 5 (Blueprint R${roundNumber}) JSON parse failed: ${err.message}`);
        }
    }

    return {
        rawSpec: parsed,
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
    };
}
