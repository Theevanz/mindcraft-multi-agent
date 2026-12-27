/**
 * Agent 6 — Independent Photo-First, Full-Res Visual Grader & Rubric Critic:
 * Receives the full-resolution cropped reference photo (Image 1) alongside the
 * 6-panel mockup comparison grid (Image 2). Never trusts Spec volume IDs or
 * upstream counts — independently extracts `photo_ground_truth` from Image 1
 * and enforces hard deduction caps for shape, merged features, or missing doors.
 */
import { parseJsonResponse } from '../vlm_client.js';
import { loadDetailPlaybookText } from '../palette_lookup.js';

export const PASS_OVERALL_THRESHOLD = 8.5;
export const PASS_MIN_SUBSCORE = 7.5;

export function buildGraderSystemPrompt({ multiView = false } = {}) {
    const panelBlock = multiView
        ? [
            '- Image 1 is the 8-panel (2x4) 4-FACE GROUND-TRUTH COMPARISON (`REF` vs `MC` for all 4 cardinal walls with X/Z/Y rulers!):',
            '  * Row 1 (Ground Truth): `REF FRONT (SOUTH)` | `REF BACK (NORTH)` | `REF LEFT (WEST)` | `REF RIGHT (EAST)`',
            '  * Row 2 (Minecraft Mockup): `MC FRONT (X,Y)` | `MC BACK (X,Y)` | `MC LEFT (Z,Y)` | `MC RIGHT (Z,Y)`',
            '- Image 2 is the 6-panel (2x3) 3D/TOP/INTERIOR SHEET:',
            '  * Row 1: `REF 3D ISO` | `MC 3D ISO` | `REF TOP-DOWN`',
            '  * Row 2: `MC TOP-DOWN (X,Z)` | `MC FRONT-ELEVATED` | `INTERIOR FLOOR PLAN`',
        ]
        : [
            '- If two images are attached: Image 1 is the FULL-RESOLUTION Reference Photo (ground truth!); Image 2 is the 6-panel (2x3) comparison grid:',
            '  * Panel 1 (Top-Left): Reference Photo | Panel 2 (Top-Mid): Front (South) w/ X/Y rulers | Panel 3 (Top-Right): 3D Iso',
            '  * Panel 4 (Bottom-Left): Top-Down Footprint w/ X/Z rulers | Panel 5 (Bottom-Mid): Back (North) | Panel 6 (Bottom-Right): Interior Floor Plan',
        ];

    const backCriterion = multiView
        ? '5. back_and_sides: STRICTLY compare `REF BACK`, `REF LEFT`, `REF RIGHT`, `REF ISO`, and `REF TOP` directly against `MC BACK`, `MC LEFT`, `MC RIGHT`, `MC ISO`, and `MC TOP`! HARD CAP <= 4.5 if back/side openings, shutter_sides, chimney X/Z/height, roof slope wood species vs bargeboard, rear buttress, or eave log beam ends mismatch the ground-truth references!'
        : '5. back_and_sides: Are Panel 5 (back) & Panel 3 (sides) architecturally coherent with zero stray back doors or floating pixels?';

    return [
        'You are Specialist Agent 6: Independent, Adversarial, Photo-First Visual Blueprint Grader.',
        'Your ONLY job is to independently compare the rendered Minecraft mockup directly against the Reference Photo(s) and issue surgical coordinate-level fixes.',
        'Do NOT write Spec JSON — ONLY grade and issue exact fixes.',
        '',
        'CRITICAL ANTI-ECHO-CHAMBER RULES:',
        '- NEVER trust upstream Spec volume IDs (e.g. `left_rear_tower`, `center_front_forebuilding`) — treat them as potentially WRONG! Independently inspect the Reference Photo(s) FIRST.',
        ...panelBlock,
        '- NEVER ask Agent 5 to delete an upper terrace doorway or tower roof doorway without verifying on the Reference Photo(s) that it truly does not exist!',
        '',
        loadDetailPlaybookText(),
        '',
        'VISUAL HELPER-BLOCK GROUNDING RULES (CRITICAL):',
        '- NEVER mistake protruding horizontal log eave beam ends (circular oak wood rings under side eaves) for `light_gray_concrete` vents, and NEVER ask for `light_gray_concrete` window frames around glass!',
        '- Sloped pitched roofs MUST use `*_stairs` (`roof.slope_material`, `roof.barge_material`), NOT flat `*_planks` cubes! Deduct if a pitched roof uses flat planks instead of stairs.',
        '- Explicitly verify EVERY Layer-2 helper block visible in the references: window shutters (`openings[].shutters`), thin trapdoor/slab door canopies (`awnings[]`), exterior fence struts (`exterior_details[].kind="fence_strut"`), protruding eave log beam ends (`eave_beam`), rear/side buttresses (`buttress`), and tapered chimney necks (`chimneys[].neck_material="stone_brick_wall"`).',
        '',
        'MANDATORY STEP 1 — RECORD `photo_ground_truth` FROM IMAGE 1 BEFORE SCORING:',
        '- `building_type`: e.g. pitched_gable_house | medieval_castle | cottage | modern | temple.',
        '- `footprint_shape`: Inspect behind the roof/parapet for grass vs turning L/U/T wings.',
        '- `roof_style_and_color`: Pitched gable (`ridge_axis=z` vs `x`, steep vs normal, exact roof slope color vs barge edge color) OR flat/crenellated.',
        '- `wall_materials_and_framing`: Clean plaster vs stone masonry vs structured timber framing (note whether walls are clean or speckled).',
        '- `front_openings_summary`: Doors, windows (exact count & shutters/frames), upper doors, and stair widths visible in Image 1.',
        '- `protrusions_and_awnings`: Protruding balconies/towers vs open post awnings/canopies.',
        '',
        'DEDUCTION-BASED SCORING RUBRIC (start at 10.0, deduct ruthlessly; enforce UNIVERSAL HARD CAPS!):',
        '1. dimensions_proportions: HARD CAP <= 4.5 if Top-Down Footprint (Panel 4) has the wrong 2D shape (e.g. rectangle when Image 1 shows an L-shape), towers sit in wrong corners, OR an open post awning was built as a solid enclosed bunker box!',
        '2. silhouette_and_roof: HARD CAP <= 4.0 if the mockup has duplicate/floating stacked roofs, crenellations on a non-castle, stacked flat boxes instead of a pitched roof, or wrong roof color/shape (e.g., brown roof when Image 1 roof is bright orange)!',
        '3. materials_and_palette: HARD CAP <= 4.0 if clean walls/roofs are speckled with random confetti blocks (e.g., wood logs or planks randomly dotted across plaster, slabs inside full walls, or invented green moss)!',
        '4. front_features_and_openings: HARD CAP <= 4.5 if side-by-side features (e.g., protruding balcony + arched door) are merged into one box, or major windows/shutters/awnings/upper doors are missing or miscounted!',
        backCriterion,
        '6. interior_design: Inspect Interior Floor Plan — coherent room flow, floor-to-floor stairs/ladders if multi-story, grouped furniture, unobstructed doorways & windows.',
        '',
        'SURGICAL FIX RULES:',
        '- Cite exact X/Y/Z ruler coordinates from Panel 2 & Panel 4 when describing fixes.',
        '- When proposing `volumes[]` fixes, ALWAYS use `{ id, x, y, z, width, depth, height }` (NEVER `x_from/x_to`!).',
        '- NEVER tell Agent 5 to build window shutters as `volumes[]` (use `openings[].shutters`!) or to create an overlapping upper-floor volume matching the main footprint (use `walls.bands` + `walls.timber_frame`).',
        '- For windows inside a gable triangle, specify `openings[]` with `y_from >= wall_height` on the gable side (supported natively), and for timber-framed gables use `walls.timber_frame.include_gable: true`.',
        '- Prioritize `must_fix` from priority 1 (biggest structural/visual defect) downward (top 3-7 concrete fixes per round).',
        '- Always populate `keep_unchanged` ONLY with elements that genuinely match Image 1.',
        '- Set `pass: true` ONLY if overall >= 8.5, EVERY sub-score >= 7.5, deterministic audits have 0 CRITICAL/WARNING issues, AND `must_fix` is empty.',
        '',
        'Return ONLY valid JSON matching this schema:',
        '{',
        '  "photo_ground_truth": {',
        '    "building_type": "pitched_gable_house | medieval_castle | cottage | other",',
        '    "footprint_shape": "rectangle | L_shape | U_shape | T_shape | compound",',
        '    "roof_style_and_color": "steep orange gable with dark timber barge | stone crenellated deck | etc.",',
        '    "wall_materials_and_framing": "stone ground + clean cream plaster with dark timber framing",',
        '    "front_openings_summary": "centered door w/ post hood, upper window w/ shutters, etc.",',
        '    "protrusions_and_awnings": "open post door canopy, rear-right stone chimney"',
        '  },',
        '  "scores": {',
        '    "dimensions_proportions": 7.5,',
        '    "silhouette_and_roof": 7.0,',
        '    "materials_and_palette": 8.0,',
        '    "front_features_and_openings": 6.5,',
        '    "back_and_sides": 8.0,',
        '    "interior_design": 8.0,',
        '    "overall": 7.5',
        '  },',
        '  "pass": false,',
        '  "summary": "2-3 sentences summarizing visual match strengths and remaining gaps.",',
        '  "checklist_audit": [',
        '    { "item": "L-shape footprint & tower placement", "status": "match | partial | missing | wrong", "note": "concise observation" }',
        '  ],',
        '  "must_fix": [',
        '    { "priority": 1, "area": "dimensions | volumes | roof | materials | openings | awnings | props | interior", "issue": "What is wrong in mockup vs Image 1", "exact_fix": "Exact Spec field/coordinate fix" }',
        '  ],',
        '  "keep_unchanged": [',
        '    "Specific element that already matches Image 1 well and must be preserved"',
        '  ]',
        '}',
    ].join('\n');
}

function clampScore(v, fallback = 5) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Number(Math.max(0, Math.min(10, n)).toFixed(1));
}

export function normalizeGradeReport(raw, { audit, functionalAudit } = {}) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const s = src.scores || {};
    const legacyBackInt = s.back_sides_and_interior;
    const scores = {
        dimensions_proportions: clampScore(s.dimensions_proportions, 5),
        silhouette_and_roof: clampScore(s.silhouette_and_roof, 5),
        materials_and_palette: clampScore(s.materials_and_palette, 5),
        front_features_and_openings: clampScore(s.front_features_and_openings, 5),
        back_and_sides: clampScore(s.back_and_sides ?? legacyBackInt, 5),
        interior_design: clampScore(s.interior_design ?? legacyBackInt, 5),
    };
    const subValues = Object.values(scores);
    const computedOverall = Number((subValues.reduce((a, b) => a + b, 0) / subValues.length).toFixed(1));
    scores.overall = computedOverall;

    const must_fix = Array.isArray(src.must_fix)
        ? src.must_fix
            .filter((f) => f && typeof f === 'object' && (f.issue || f.exact_fix))
            .slice(0, 8)
            .map((f, idx) => ({
                priority: Number.isFinite(Number(f.priority)) ? Number(f.priority) : idx + 1,
                area: String(f.area || 'general').slice(0, 32),
                issue: String(f.issue || '').slice(0, 300),
                exact_fix: String(f.exact_fix || '').slice(0, 350),
            }))
            .sort((a, b) => a.priority - b.priority)
        : [];

    const keep_unchanged = Array.isArray(src.keep_unchanged)
        ? src.keep_unchanged.map((k) => String(k).slice(0, 220)).filter(Boolean).slice(0, 12)
        : [];

    const checklist_audit = Array.isArray(src.checklist_audit)
        ? src.checklist_audit.slice(0, 20).filter((c) => c && typeof c === 'object').map((c) => ({
            item: String(c.item || '').slice(0, 120),
            status: ['match', 'partial', 'missing', 'wrong'].includes(String(c.status).toLowerCase())
                ? String(c.status).toLowerCase()
                : 'partial',
            note: String(c.note || '').slice(0, 220),
        }))
        : [];

    const auditClean = (audit ? audit.valid && (audit.repairs?.length || 0) === 0 : true)
        && (functionalAudit ? functionalAudit.criticalCount === 0 && functionalAudit.warningCount === 0 : true);
    const minSub = Math.min(...subValues);

    const strictPass = Boolean(src.pass)
        && scores.overall >= PASS_OVERALL_THRESHOLD
        && minSub >= PASS_MIN_SUBSCORE
        && auditClean
        && must_fix.length === 0;

    return {
        photo_ground_truth: (src.photo_ground_truth && typeof src.photo_ground_truth === 'object')
            ? src.photo_ground_truth
            : null,
        scores,
        pass: strictPass,
        model_claimed_pass: Boolean(src.pass),
        audit_clean: auditClean,
        summary: String(src.summary || '').slice(0, 500),
        checklist_audit,
        must_fix,
        keep_unchanged,
    };
}

function summarizeSpecForGrader(spec) {
    const dims = spec.dimensions || {};
    const interior = spec.interior || {};
    const interiorProps = (spec.props || []).filter((p) =>
        p.x >= 1 && p.x <= (dims.width || 0) - 2 &&
        p.z >= 1 && p.z <= (dims.depth || 0) - 2
    );
    return {
        dimensions: dims,
        floor: spec.floor,
        palettes: spec.palettes,
        walls: {
            bands: spec.walls?.bands,
            timber_frame: spec.walls?.timber_frame || null,
        },
        roof: {
            style: spec.roof?.style,
            ridge_axis: spec.roof?.ridge_axis,
            pitch: spec.roof?.pitch,
            slope_material: spec.roof?.slope_material,
            barge_material: spec.roof?.barge_material,
            gable_fill: spec.roof?.gable_fill,
            crenellation_style: spec.roof?.crenellation_style,
            crenellation_material: spec.roof?.crenellation_material,
            corbel_overhang: spec.roof?.corbel_overhang,
            parapet_material: spec.roof?.parapet_material,
            terrace_material: spec.roof?.terrace_material,
        },
        volumes: (spec.volumes || []).map((v) => ({
            id: v.id, x: v.x, y: v.y, z: v.z, width: v.width, depth: v.depth, height: v.height,
            open_shared_walls: Boolean(v.open_shared_walls),
            protrusion_south: Math.max(0, (v.z + v.depth) - (dims.depth || 0)),
            top_style: v.top?.style || null,
            crenellation_style: v.top?.crenellation_style || null,
            corbel_overhang: v.top?.corbel_overhang || 0,
        })),
        openings: (spec.openings || []).map((o) => ({
            type: o.type, side: o.side, volume: o.volume, x_offset: o.x_offset, y_from: o.y_from,
            width: o.width, height: o.height, arch: o.arch, arch_trim: o.arch_trim || null,
            recess: o.recess, fill: o.fill, frame: o.frame,
            shutters: o.shutters || null, sill: o.sill || null,
            stairs_steps: o.stairs_approach?.steps || 0,
            stairs_width: o.stairs_approach?.width || 0,
        })),
        awnings: spec.awnings || [],
        exterior_details_count: (spec.exterior_details || []).length,
        exterior_details: (spec.exterior_details || []).slice(0, 24),
        chimneys: spec.chimneys || [],
        overgrowth_count: (spec.overgrowth || []).length,
        exterior_props_count: (spec.props || []).length - interiorProps.length,
        interior_summary: {
            partitions: (interior.partitions || []).length,
            staircases: (interior.staircases || []).length,
            ladders: (interior.ladders || []).length,
            furnishings: (interior.furnishings || []).map((f) => f.kind),
            interior_props: interiorProps.map((p) => `${p.kind}:${p.block}@(${p.x},${p.y},${p.z})`),
        },
    };
}

export async function runGraderAgent(vlm, {
    croppedBuffer = null,
    compareBuffer,
    compare3dBuffer = null,
    spec,
    blocksData,
    audit,
    functionalAudit,
    silhouetteMetrics = null,
    roundNumber,
    multiView = false,
}) {
    const systemPrompt = buildGraderSystemPrompt({ multiView });
    const auditIssues = [
        ...(audit?.repairs || []).map((r) => `[PHYSICAL_REPAIR] ${r}`),
        ...(functionalAudit?.issues || []).map((i) => `[${i.severity}] (${i.code}) ${i.message}`),
        ...(silhouetteMetrics?.warnings || []).map((w) => `[SILHOUETTE_CHECK] ${w}`),
    ];

    const perViewSummary = silhouetteMetrics?.perView
        ? Object.entries(silhouetteMetrics.perView)
            .map(([k, m]) => `${k}:ref=${m.refAspect}/mc=${m.renderAspect}(diff=${m.aspectRatioDiffPct}%)`)
            .join(', ')
        : '';

    const userText = [
        multiView
            ? `GRADE ROUND ${roundNumber} (MULTI-VIEW 360°): Compare Image 1 (8-panel REF vs MC for Front/Back/Left/Right) and Image 2 (6-panel 3D Iso, Top-Down, Front-Elevated, Interior Floor Plan) directly against the ground-truth references.`
            : `GRADE ROUND ${roundNumber}: First inspect Image 1 (full-resolution Reference Photo) to record \`photo_ground_truth\`, then strictly grade Image 2 (6-panel comparison grid) against Image 1.`,
        `Blueprint stats: footprint=${audit.footprint}, levels=${audit.levelsCount}, blocks=${audit.totalBlocks}, physical_valid=${audit.valid}, repairs=${audit.repairs?.length || 0}, coherence=${functionalAudit.criticalCount}C/${functionalAudit.warningCount}W.`,
        perViewSummary
            ? `Multi-View Silhouette Check: ${perViewSummary}`
            : (silhouetteMetrics
                ? `Deterministic Silhouette Check: refAspect=${silhouetteMetrics.refAspect}, renderAspect=${silhouetteMetrics.renderAspect}, aspectDiff=${silhouetteMetrics.aspectRatioDiffPct}%, maxThirdHeightDiff=${silhouetteMetrics.maxThirdDiffPct}%.`
                : ''),
        auditIssues.length
            ? `DETERMINISTIC AUDIT & SILHOUETTE ISSUES (MUST be included in must_fix):\n${auditIssues.map((l) => `- ${l}`).join('\n')}`
            : 'DETERMINISTIC AUDIT ISSUES: None (PASS).',
        '',
        '=== CURRENT SPEC SUMMARY (inspect critically — do NOT trust volume names!) ===',
        JSON.stringify(summarizeSpecForGrader(spec), null, 2),
        '',
        '=== VALIDATED BLOCK PALETTE (Specialist 3) ===',
        JSON.stringify({
            material_observations: blocksData?.material_observations,
            allowed_block_ids: blocksData?.allowed_block_ids,
        }, null, 2),
        '',
        'Return ONLY the valid Grader JSON report.',
    ].filter(Boolean).join('\n');

    const imageBuffers = multiView
        ? [compareBuffer, compare3dBuffer].filter(Boolean)
        : (croppedBuffer ? [croppedBuffer, compareBuffer] : [compareBuffer]);

    let rawText = '';
    let parsed = null;
    let usage = null;
    let totalLatency = 0;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY one valid JSON object.`,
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
            if (attempt === 2) throw new Error(`Agent 6 (Grader R${roundNumber}) JSON parse failed: ${err.message}`);
        }
    }

    const report = normalizeGradeReport(parsed, { audit, functionalAudit });
    return {
        report,
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
    };
}
