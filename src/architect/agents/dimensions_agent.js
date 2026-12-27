/**
 * Agent 1 — Outliner & 3D Shape Tracer + Greybox Outline Gate:
 * Purely counts, traces, and models the 2D footprint shape (rectangle, L-shape,
 * U-shape, T-shape, compound) and 3D sub-volume bounding boxes from the cropped
 * reference image + 0..100% measurement grid. Zero block catalog or Spec DSL bloat.
 */
import { parseJsonResponse } from '../vlm_client.js';
import { SPEC_LIMITS } from '../spec_schema.js';

function clampInt(val, fallback, lo, hi) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
}

const VALID_SHAPES = ['rectangle', 'L_shape', 'U_shape', 'T_shape', 'compound'];
const VALID_CAMERAS = ['elevated_three_quarter', 'low_three_quarter', 'orthographic_front'];

export function buildDimensionsSystemPrompt({ multiView = false } = {}) {
    const imageIntro = multiView
        ? [
            'You are given MULTIPLE LABELED REFERENCE VIEWS (and on an outline revision, an 8-panel 4-face greybox comparison):',
            '- Image 1: 2x2 Cardinal Orthographic Measurement Grid (`FRONT`, `BACK`, `LEFT`, `RIGHT`) with 0..100% X/Z and Y rulers.',
            '- Image 2: Multi-View Reference Sheet showing all available clean angles (`FRONT`, `BACK`, `LEFT`, `RIGHT`, `3D ISO`, `TOP-DOWN`).',
            '- Image 3 (if attached): Dedicated `TOP-DOWN` reference view.',
            '',
            'MULTI-VIEW EXACT BLOCK COUNTING RULES:',
            '- Count main-body WALL `width` directly from `FRONT` & `BACK` (EXCLUDING 1-block roof eaves/overhangs!).',
            '- Count main-body WALL `depth` directly from `LEFT` & `RIGHT` (EXCLUDING 1-block roof eaves/overhangs and front awnings!).',
            '- STRICT INNER STRUCTURAL SHELL RULE: Measure `main_footprint.width` and `main_footprint.depth` from load-bearing CORNER PILLAR TO CORNER PILLAR ONLY! Strip off 1-block exterior decorative helper blocks (fences, trapdoors, shutters, door awnings, rear buttresses, protruding eave log ends, and roof overhangs) before counting wall width/depth. Example: if a compact cottage has corner logs with 3 wall columns between them (5 wall blocks total) plus 1-block side fences/overhangs outside, `width` is `5` (NOT `7` or `9`)!',
            '- Count `wall_height` (ground Y=0 up to eave beam/wall top) and `roof_height` (eave to main ridge/peak, NOT counting tall chimney or top finials).',
            '- Check `LEFT`, `RIGHT`, `BACK`, and `TOP-DOWN` to record exact `side_feature_spans` (`north`, `west`, `east` windows, buttresses, awnings) AND exact `chimney_spans` (`x`, `z`, `width`, `depth`, `y_from`, `top_y`)!',
            '- Notice `camera_angle`: in multi-view mode, the orthogonal views are primary (`orthographic_front`) unless the primary shots are elevated.',
        ]
        : [
            'You are given THREE images (and on an outline revision, a 4th 6-panel greybox comparison image):',
            '- Image 1: Tightly cropped high-resolution reference photo.',
            '- Image 2: The same photo with an external 0..100% measurement grid (X: 0->100 West->East; Y: 0->100 Ground->Top).',
            '- Image 3: 2x Zoomed UPPER ROOFLINE & DEPTH GRID (Y = 42..100%) magnifying roof planes, rear parapet edges, inner 90° turns, and gable peaks.',
        ];

    return [
        'You are Specialist Agent 1: Minecraft Outliner & 3D Shape Tracer.',
        'Your ONLY job is to trace the exact 2D top-down footprint shape (e.g. rectangle vs L-shape vs U-shape), count exact block spans, and define the 3D bounding boxes of every wing, tower, and protruding forebuilding/balcony.',
        'Do NOT pick Minecraft block IDs, textures, or interior furniture — later specialists handle those.',
        '',
        ...imageIntro,
        '',
        'COORDINATE SYSTEM (strict):',
        '- X = 0..width-1 (West->East / Left->Right). Z = 0..depth-1 (North->South / Back->Front). Y = 0..wall_height-1 (Ground->Top).',
        '- SOUTH (highest Z) is the FRONT facing the viewer; NORTH (z=0) is BACK.',
        '- Limits: width 5..44, depth 5..36, wall_height 3..24, roof_height 0..14. NEVER shrink a wide 30+ block castle down to 15-20 blocks!',
        '',
        'MANDATORY OBSERVE-BEFORE-CLASSIFY METHOD:',
        '1. INSPECT ROOF PLANE & DEPTH FIRST (`roof_plane_scan`, BEFORE choosing `footprint_shape`!):',
        '   - Using Image 3 (Upper Roofline Zoom) and Image 2, scan the roofline/parapet/eaves in THREE vertical strips (`west_third`, `center_third`, `east_third`):',
        '     * Measure `front_y_pct`, `rear_y_pct`, `estimated_depth_blocks` at that X column, and whether open `background_visible_behind_roof` (sky/grass/ground directly behind the rear roof edge) is visible.',
        '     * `inner_90deg_turns`: list any `(X%, Y%)` point where a visible roofline, parapet, or wall makes a 90-degree inward corner turn (leave `[]` for any plain uniform-depth rectangle!).',
        '     * `vertical_mass_z_positions`: for each tall mass/tower/chimney, state whether its FRONT face is `front_flush` with the main front wall or `recessed_rear` behind a roof plane.',
        '     * `camera_angle`: if ANY top roof slope/deck, receding side wall, or grass/sky behind part of the parapet is visible, `camera_angle` is `elevated_three_quarter` or `low_three_quarter` — NEVER `orthographic_front`.',
        '',
        '2. DERIVE 2D TOP-DOWN FOOTPRINT STRICTLY FROM `roof_plane_scan` (`top_down_ascii` -> `footprint_shape` -> `compound_only`):',
        '   - Sketch `top_down_ascii` (8-12 short text rows from North top to South bottom using `#` for hall/wings, `T` for towers, `F` for forebuilding, `.` for empty grass) consistent with your `roof_plane_scan`!',
        '   - If `west_third`, `center_third`, and `east_third` share roughly uniform depth and `inner_90deg_turns` is `[]` (no missing quadrant behind a shallow front section):',
        '     * Set `building_topology: "single_body"`, `footprint_shape: "rectangle"`, and `compound_only: false`.',
        '     * NEVER create a `main_house` or `stone_base` volume that duplicates `main_footprint`!',
        '     * NEVER build a pitched gable/hip roof out of stacked flat `roof_*_step` boxes — use `main_footprint.roof_height`, `ridge_axis` (`"z"` if triangular gable faces viewer, `"x"` if long slope faces viewer), and `roof_pitch` (`"steep"` for >45-deg gables, `"normal"` for 45-deg)!',
        '     * NEVER turn an open post-supported door canopy/porch into an enclosed box in `volumes[]` — those belong in `awnings[]`!',
        '   - If `roof_plane_scan` shows a clear depth step + inner 90° turn(s) + open grass/sky behind a shallower section while another wing extends backward:',
        '     * Depth step on 1 side -> `L_shape`; depth step in middle / both sides -> `U_shape` or `T_shape`.',
        '     * Set `building_topology: "multi_wing_compound"`, `compound_only: true`, and express EACH connected wing in `volumes[]` with `role: "wing"` and `open_shared_walls: true` so the compiler merges them into a seamless shell without interior dividing walls!',
        '     * Keep `volumes[]` towers (`role: "tower"`) and protruding forebuildings/balconies (`role: "forebuilding" | "balcony"`) aligned to the exact front/rear Z coordinates you observed in `vertical_mass_z_positions` (`open_shared_walls: false`).',
        '',
        '3. ANCHOR-UNIT CALIBRATION (COUNT EVERY UNIT):',
        '   - Count repeating 1-block anchors on Image 2 & Image 3:',
        '     * Battlement merlons + gaps, timber-frame bays, windows, doors (2 tall; arched alcoves 3-5 wide x 5-6 tall; slits 1 wide).',
        '     * Exterior stairs: count BOTH vertical `stairs_steps` AND horizontal `stairs_width` separately from door width.',
        '   - Compute `blocks_per_10pct_x` and `blocks_per_10pct_y` and verify `horizontal_trace` sums cleanly left-to-right.',
        '',
        '4. PROTRUSIONS & ANTI-MERGE FRONT CHECK:',
        '   - Scan ground-level front features left-to-right: if a low protruding balcony/annex sits next to a main doorway, keep them SEPARATE — NEVER merge a balcony and adjacent door into one box!',
        '   - Check `protrusion_south = (vol.z + vol.depth) - main_depth`: protruding forebuildings/balconies must project 2-4 blocks past the wall they attach to.',
        '',
        '5. FLOOR LEVELS & FEATURE SPANS:',
        '   - List `story_count` and `floor_levels` (e.g. `[0, 5]`), plus exact `front_feature_spans` including `stairs_steps` and `stairs_width`.',
        '',
        'Return ONLY valid JSON matching this EXACT Observe-Before-Classify key order:',
        '{',
        '  "roof_plane_scan": {',
        '    "camera_angle": "elevated_three_quarter | low_three_quarter | orthographic_front",',
        '    "west_third": { "front_y_pct": 0, "rear_y_pct": 0, "estimated_depth_blocks": 10, "background_visible_behind_roof": false },',
        '    "center_third": { "front_y_pct": 0, "rear_y_pct": 0, "estimated_depth_blocks": 10, "background_visible_behind_roof": false },',
        '    "east_third": { "front_y_pct": 0, "rear_y_pct": 0, "estimated_depth_blocks": 10, "background_visible_behind_roof": false },',
        '    "inner_90deg_turns": [],',
        '    "vertical_mass_z_positions": ["e.g. chimney: recessed_rear"]',
        '  },',
        '  "top_down_ascii": ["#######", "#######", "#######"],',
        '  "building_topology": "single_body | multi_wing_compound",',
        '  "camera_angle": "elevated_three_quarter | low_three_quarter | orthographic_front",',
        '  "view_type": "three_quarter_iso | orthographic_front",',
        '  "footprint_shape": "rectangle | L_shape | U_shape | T_shape | compound",',
        '  "compound_only": false,',
        '  "anchor_calibration": {',
        '    "anchors_used": ["15 front merlons + 14 gaps = 29 blocks across X=14%..92%"],',
        '    "blocks_per_10pct_x": 3.7,',
        '    "blocks_per_10pct_y": 2.8',
        '  },',
        '  "horizontal_trace": [',
        '    { "segment": "name", "grid_x_pct": "10-27%", "x_from": 0, "x_to": 6, "blocks": 7 }',
        '  ],',
        '  "vertical_trace": [',
        '    { "layer": "name", "grid_y_pct": "28-40%", "y_from": 0, "y_to": 3, "blocks": 4 }',
        '  ],',
        '  "main_footprint": {',
        '    "width": 31,',
        '    "depth": 14,',
        '    "wall_height": 10,',
        '    "roof_height": 0,',
        '    "ridge_axis": "x | z",',
        '    "roof_pitch": "normal | steep",',
        '    "corbel_overhang": 1',
        '  },',
        '  "depth_reasoning": "Observed L-shaped roof deck and rear-right wing depth",',
        '  "story_count": 2,',
        '  "floor_levels": [0, 5],',
        '  "volumes": [',
        '    {',
        '      "id": "left_tower",',
        '      "role": "tower | wing | forebuilding | balcony | porch",',
        '      "placement_note": "Front-left corner protruding 1 block west, rises 5 blocks above deck",',
        '      "x": 0, "y": 0, "z": 6, "width": 7, "depth": 7, "height": 15,',
        '      "corbel_overhang": 1,',
        '      "open_shared_walls": false,',
        '      "protrusion_south": 0',
        '    }',
        '  ],',
        '  "front_feature_spans": [',
        '    { "feature": "main_arched_door", "target_volume": null, "x_from": 16, "x_to": 21, "y_from": 3, "y_to": 8, "stairs_steps": 3, "stairs_width": 6 }',
        '  ],',
        '  "side_feature_spans": [',
        '    { "side": "west | east | north", "feature": "side_window", "u_from": 2, "u_to": 3, "y_from": 1, "y_to": 3, "note": "observed on left/right/back view" }',
        '  ],',
        '  "chimney_spans": [',
        '    { "x": 4, "z": 3, "width": 1, "depth": 2, "y_from": 6, "top_y": 14, "note": "right slope chimney" }',
        '  ],',
        '  "confidence_notes": "Any occluded rear edge predicted from symmetry (or observed across multi-view)"',
        '}',
    ].join('\n');
}

export function normalizeDimensionsExtraction(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const mf = src.main_footprint || src.dimensions || {};
    const width = clampInt(mf.width, 13, SPEC_LIMITS.minWidth, SPEC_LIMITS.maxWidth);
    const depth = clampInt(mf.depth, 9, SPEC_LIMITS.minDepth, SPEC_LIMITS.maxDepth);
    const wall_height = clampInt(mf.wall_height, 6, SPEC_LIMITS.minWallHeight, SPEC_LIMITS.maxWallHeight);
    const roof_height = clampInt(mf.roof_height, 0, SPEC_LIMITS.minRoofHeight, SPEC_LIMITS.maxRoofHeight);
    const ridge_axis = mf.ridge_axis === 'z' ? 'z' : 'x';
    const roof_pitch = String(mf.roof_pitch || '').toLowerCase() === 'steep' ? 'steep' : 'normal';
    const corbel_overhang = clampInt(mf.corbel_overhang, 0, 0, 1);
    const building_topology = src.building_topology === 'multi_wing_compound' ? 'multi_wing_compound' : 'single_body';

    const footprint_shape = VALID_SHAPES.includes(src.footprint_shape) ? src.footprint_shape : 'rectangle';
    const compound_only = Boolean(src.compound_only);
    const rawCam = src.camera_angle ?? src.roof_plane_scan?.camera_angle;
    const camera_angle = VALID_CAMERAS.includes(rawCam)
        ? rawCam
        : (src.view_type === 'orthographic_front' ? 'orthographic_front' : 'elevated_three_quarter');

    const volumes = Array.isArray(src.volumes)
        ? src.volumes.slice(0, 12).filter((v) => v && typeof v === 'object').map((v, idx) => {
            const vw = clampInt(v.width, 5, 3, SPEC_LIMITS.maxWidth);
            const vd = clampInt(v.depth, 5, 3, SPEC_LIMITS.maxDepth);
            const vh = clampInt(v.height, 5, 2, SPEC_LIMITS.maxWallHeight);
            const vx = clampInt(v.x, 0, -10, width + 10);
            const vy = clampInt(v.y, 0, 0, wall_height + roof_height + 6);
            const vz = clampInt(v.z, 0, -10, depth + 10);
            return {
                id: String(v.id || `vol_${idx}`).slice(0, 40),
                role: String(v.role || 'wing').slice(0, 32),
                placement_note: String(v.placement_note || '').slice(0, 220),
                x: vx,
                y: vy,
                z: vz,
                width: vw,
                depth: vd,
                height: vh,
                corbel_overhang: clampInt(v.corbel_overhang, 0, 0, 1),
                open_shared_walls: Boolean(v.open_shared_walls),
                protrusion_south: Math.max(0, (vz + vd) - depth),
            };
        })
        : [];

    const floor_levels = Array.isArray(src.floor_levels) && src.floor_levels.length > 0
        ? [...new Set(src.floor_levels.map((l) => clampInt(l, 0, 0, wall_height - 1)))].sort((a, b) => a - b)
        : [0];

    const front_feature_spans = Array.isArray(src.front_feature_spans)
        ? src.front_feature_spans.slice(0, 32).filter((f) => f && typeof f === 'object').map((f) => ({
            feature: String(f.feature || 'feature').slice(0, 64),
            target_volume: f.target_volume ? String(f.target_volume).slice(0, 40) : null,
            x_from: clampInt(f.x_from, 1, 0, width - 1),
            x_to: clampInt(f.x_to, 2, 0, width - 1),
            y_from: clampInt(f.y_from, 0, 0, wall_height + roof_height),
            y_to: clampInt(f.y_to, 2, 0, wall_height + roof_height),
            stairs_steps: f.stairs_steps !== undefined && f.stairs_steps !== null
                ? clampInt(f.stairs_steps, 0, 0, 6)
                : null,
            stairs_width: f.stairs_width !== undefined && f.stairs_width !== null
                ? clampInt(f.stairs_width, 1, 1, width)
                : null,
        }))
        : [];

    const side_feature_spans = Array.isArray(src.side_feature_spans)
        ? src.side_feature_spans.slice(0, 32).filter((f) => f && typeof f === 'object').map((f) => ({
            side: ['north', 'west', 'east', 'south'].includes(String(f.side).toLowerCase()) ? String(f.side).toLowerCase() : 'west',
            feature: String(f.feature || 'feature').slice(0, 64),
            u_from: clampInt(f.u_from, 1, 0, Math.max(width, depth)),
            u_to: clampInt(f.u_to, 2, 0, Math.max(width, depth)),
            y_from: clampInt(f.y_from, 0, 0, wall_height + roof_height + 4),
            y_to: clampInt(f.y_to, 2, 0, wall_height + roof_height + 4),
            note: String(f.note || '').slice(0, 180),
        }))
        : [];

    const chimney_spans = Array.isArray(src.chimney_spans)
        ? src.chimney_spans.slice(0, 4).filter((c) => c && typeof c === 'object').map((c) => ({
            x: clampInt(c.x, 0, -1, width),
            z: clampInt(c.z, Math.floor(depth / 2), -1, depth),
            width: clampInt(c.width, 1, 1, 6),
            depth: clampInt(c.depth, 1, 1, 6),
            y_from: clampInt(c.y_from, wall_height, 0, wall_height + roof_height),
            top_y: clampInt(c.top_y, wall_height + roof_height + 2, wall_height + 1, wall_height + roof_height + 10),
            note: String(c.note || '').slice(0, 180),
        }))
        : [];

    return {
        roof_plane_scan: (src.roof_plane_scan && typeof src.roof_plane_scan === 'object') ? src.roof_plane_scan : null,
        building_topology,
        camera_angle,
        view_type: camera_angle === 'orthographic_front' ? 'orthographic_front' : 'three_quarter_iso',
        footprint_shape,
        compound_only,
        top_down_ascii: Array.isArray(src.top_down_ascii)
            ? src.top_down_ascii.slice(0, 16).map((r) => String(r).slice(0, 60))
            : [],
        anchor_calibration: {
            anchors_used: Array.isArray(src.anchor_calibration?.anchors_used)
                ? src.anchor_calibration.anchors_used.map((s) => String(s).slice(0, 200)).slice(0, 6)
                : [],
            blocks_per_10pct_x: Number(src.anchor_calibration?.blocks_per_10pct_x) || null,
            blocks_per_10pct_y: Number(src.anchor_calibration?.blocks_per_10pct_y) || null,
        },
        horizontal_trace: Array.isArray(src.horizontal_trace) ? src.horizontal_trace.slice(0, 16) : [],
        vertical_trace: Array.isArray(src.vertical_trace) ? src.vertical_trace.slice(0, 16) : [],
        main_footprint: { width, depth, wall_height, roof_height, ridge_axis, roof_pitch, corbel_overhang },
        depth_reasoning: String(src.depth_reasoning || '').slice(0, 300),
        story_count: clampInt(src.story_count, floor_levels.length, 1, 4),
        floor_levels,
        volumes,
        front_feature_spans,
        side_feature_spans,
        chimney_spans,
        confidence_notes: String(src.confidence_notes || '').slice(0, 300),
    };
}

/**
 * Deterministically converts Agent 1's outline into a minimal plain greybox
 * Spec v2 so we can visually inspect 2D/3D shape & proportions before running
 * Agents 2-5.
 */
export function buildGreyboxSpecFromOutline(dimensionsData) {
    const mf = dimensionsData.main_footprint || { width: 15, depth: 9, wall_height: 6, roof_height: 0, ridge_axis: 'x', roof_pitch: 'normal', corbel_overhang: 0 };
    const isPitched = (mf.roof_height || 0) > 0;
    const defaultTop = isPitched
        ? {
            style: 'gable',
            ridge_axis: mf.ridge_axis || 'x',
            pitch: mf.roof_pitch || 'normal',
            overhang: 1,
            slope_material: 'deepslate_brick_stairs',
            fill_material: 'stone_bricks',
            gable_fill: 'stone_bricks',
        }
        : {
            style: 'crenellated',
            parapet_material: 'stone_bricks',
            terrace_material: 'spruce_planks',
            parapet_height: 1,
            crenellation_style: 'alternating',
            corbel_material: 'stone_brick_stairs',
            corbel_overhang: mf.corbel_overhang || 0,
        };

    const compoundOnly = Boolean(dimensionsData.compound_only && dimensionsData.volumes?.length > 0);
    const volumes = (dimensionsData.volumes || []).map((v) => ({
        id: v.id,
        x: v.x,
        y: v.y,
        z: v.z,
        width: v.width,
        depth: v.depth,
        height: v.height,
        hollow: true,
        open_shared_walls: Boolean(v.open_shared_walls),
        wall_material: 'stone_bricks',
        floor_material: 'spruce_planks',
        floor_levels: [0],
        top: {
            style: isPitched ? (v.role === 'wing' ? 'gable' : 'flat') : 'crenellated',
            ridge_axis: mf.ridge_axis || 'x',
            pitch: mf.roof_pitch || 'normal',
            roof_height: isPitched && v.role === 'wing' ? mf.roof_height : 0,
            slope_material: 'deepslate_brick_stairs',
            fill_material: 'stone_bricks',
            parapet_material: 'stone_bricks',
            terrace_material: 'spruce_planks',
            parapet_height: 1,
            crenellation_style: isPitched ? 'solid' : 'alternating',
            corbel_material: 'stone_brick_stairs',
            corbel_overhang: v.corbel_overhang || 0,
        },
    }));

    return {
        meta: { name: 'outline_greybox', theme_summary: `Greybox outline (${dimensionsData.footprint_shape})` },
        dimensions: {
            width: mf.width,
            depth: mf.depth,
            wall_height: mf.wall_height,
            roof_height: mf.roof_height,
            compound_only: compoundOnly,
        },
        seed: 42,
        palettes: {},
        floor: { enabled: true, material: 'spruce_planks', levels: dimensionsData.floor_levels || [0] },
        walls: { bands: [{ y_from: 0, y_to: Math.max(0, mf.wall_height - 1), material: 'stone_bricks' }], corners: null, trim: [] },
        volumes,
        openings: [],
        awnings: [],
        roof: defaultTop,
        chimneys: [],
        overgrowth: [],
        props: [],
        interior: { partitions: [], staircases: [], ladders: [], furnishings: [] },
        cell_overrides: [],
    };
}

export async function runOutlineGateAgent(vlm, {
    croppedBuffer = null,
    rooflineBuffer = null,
    outlineCompareBuffer,
    imageName = 'reference.png',
    multiView = false,
    allViewsSheetBuffer = null,
}) {
    const panelDesc = multiView
        ? [
            '- Image 1: Full Multi-View Reference Sheet (all captured angles).',
            '- Image 2: 8-panel (2x4) Multi-View Greybox Outline Comparison:',
            '  * Row 1 (Ground Truth): `REF FRONT` | `REF SIDE` | `REF BACK` | `REF TOP/ISO`',
            '  * Row 2 (Greybox Outline): `OUTLINE FRONT (X,Y)` | `OUTLINE SIDE (Z,Y)` | `OUTLINE BACK (X,Y)` | `OUTLINE TOP-DOWN (X,Z)`',
            'Verify ALL 4 faces + top-down: main wall width, main wall depth, wall_height, roof_height, roof overhang, footprint shape, and wing/tower positions!',
        ]
        : [
            '- Image 1: FULL-RESOLUTION Reference Photo.',
            ...(rooflineBuffer ? ['- Image 2: 2x Zoomed UPPER ROOFLINE & DEPTH GRID (Y=42..100%).'] : []),
            `- ${rooflineBuffer ? 'Image 3' : 'Image 2'}: 6-panel Greybox Outline Strip:`,
            '  * Panel 1 (Top-Left): Reference Photo | Panel 2 (Top-Mid): Outline Front-Elevated (~23°, matches elevated-front shots!) | Panel 3 (Top-Right): Outline 3D Iso (45°)',
            '  * Panel 4 (Bottom-Left): Outline Top-Down Footprint | Panel 5 (Bottom-Mid): Outline Front (0° Ortho) | Panel 6 (Bottom-Right): Upper Roofline Zoom (Y=42..100%)',
        ];

    const systemPrompt = [
        'You are a STRICT, ADVERSARIAL Greybox Outline Gate.',
        'You are NOT told what the outliner intended — inspect the images blindly and reject ANY mismatch!',
        'Compare the Reference Photo(s) directly against the Greybox Outline Render:',
        ...panelDesc,
        '',
        'MANDATORY OBSERVE-BEFORE-CLASSIFY CHECK:',
        'Step 1 — Independently examine Image 1 (full-res Reference Photo) + Upper Roofline Zoom FIRST and fill `photo_facts` (`roof_plane_check` BEFORE `footprint_shape_in_photo`!):',
        '  * `roof_plane_check`:',
        '    - `west_center_east_depth_equal`: Is the roof deck/slope roughly the SAME front-to-back depth on left, middle, and right? Or is one side noticeably shallower with green grass/sky visible directly behind its parapet while another side extends further back?',
        '    - `background_behind_partial_wall`: Is green grass/sky visible directly behind part of the front parapet/wall (e.g. between towers or behind one wing)?',
        '    - `inner_90deg_turns_in_photo`: List any visible 90° inward corner turn in the roofline/parapet/walls (`[]` if none).',
        '    - `mass_front_vs_rear_positions`: For each tower/wing/chimney, state whether its FRONT wall is `front_flush` with the front facade or `recessed_rear` behind a roof plane.',
        '  * `building_category`: e.g. pitched_gable_house | medieval_castle | cottage | modern_building | tower | temple.',
        '  * `footprint_shape_in_photo`: Derived strictly from `roof_plane_check` (`rectangle | L_shape | U_shape | T_shape | compound`).',
        '  * `roof_silhouette_in_photo`: Pitched gable (`ridge_axis=z` vs `x`, steep vs normal slope) OR flat/crenellated?',
        '  * `distinct_protrusions_in_photo`: List genuine protruding towers, balconies, or wings (note if entry canopy is an open post awning, NOT a solid bunker box!).',
        '  * `separate_front_elements`: Are side-by-side features kept separate?',
        'Step 2 — Compare `photo_facts` against Panel 2 (Front-Elevated ~23°), Panel 3 (3D Iso), Panel 4 (Top-Down Footprint), and Panel 5 (Front 0°):',
        '  1. `shape_matches`: Does Panel 2 (Front-Elevated) + Panel 4 (Top-Down) match `roof_plane_check` & `footprint_shape_in_photo` & `roof_silhouette_in_photo`? (CRITICAL FAIL if grass is visible behind a shallow front section in the photo, while Panel 2/4 shows a deep solid rectangle with no inner turn! Also FAIL if pitched roof has duplicate stacked roofs or flat stepped boxes.)',
        '  2. `width_matches`: Does overall width/height match the photo merlon/window/timber-bay scale?',
        '  3. `tower_positions_match`: Are all towers/chimneys/wings in the exact `front_flush` vs `recessed_rear`, left/right, and relative height positions seen in the photo (with no spurious bunkers where open awnings belong)?',
        '  4. `front_layout_matches`: Are protruding balconies/forebuildings separated from adjacent flush main-wall doorways rather than merged into one lump?',
        '',
        'Return ONLY valid JSON:',
        '{',
        '  "photo_facts": {',
        '    "roof_plane_check": {',
        '      "west_center_east_depth_equal": true,',
        '      "background_behind_partial_wall": false,',
        '      "inner_90deg_turns_in_photo": [],',
        '      "mass_front_vs_rear_positions": ["e.g. rear_chimney: recessed_rear"]',
        '    },',
        '    "building_category": "pitched_gable_house | medieval_castle | cottage | other",',
        '    "footprint_shape_in_photo": "rectangle | L_shape | U_shape | T_shape | compound",',
        '    "roof_silhouette_in_photo": "steep front-facing gable ridge_axis=z | crenellated flat deck | etc.",',
        '    "distinct_protrusions_in_photo": ["rear-right chimney", "open post door canopy"],',
        '    "separate_front_elements": true',
        '  },',
        '  "pass": false,',
        '  "shape_matches": false,',
        '  "width_matches": true,',
        '  "tower_positions_match": true,',
        '  "front_layout_matches": false,',
        '  "issues": ["list every massing/shape/placement mismatch"],',
        '  "fix_instructions": "Concrete coordinate/shape correction for Agent 1 if pass=false, else empty"',
        '}',
    ].join('\n');

    const userText = [
        `Independently audit the greybox outline for ${imageName} directly against the full-resolution reference photo and upper roofline zoom.`,
        'Compare Panel 1 & Upper Roofline Zoom directly against Panel 2 (Front-Elevated ~23°) and Panel 4 (Top-Down Footprint): catch any missed depth step / L-shape turn / grass-behind-wall, wrong front_flush vs recessed_rear tower positions, or merged balcony+door forebuildings.',
        'Return ONLY valid JSON.',
    ].join('\n\n');

    const imageBuffers = multiView
        ? [allViewsSheetBuffer || croppedBuffer, outlineCompareBuffer].filter(Boolean)
        : [croppedBuffer, rooflineBuffer, outlineCompareBuffer].filter(Boolean);

    let rawText = '';
    let parsed = null;
    let totalLatency = 0;
    let usage = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY valid JSON.`,
            imageBuffers,
            maxTokens: 2048,
            temperature: 0.1,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`Outline Gate JSON parse failed: ${err.message}`);
        }
    }

    const shape_matches = parsed?.shape_matches !== false;
    const width_matches = parsed?.width_matches !== false;
    const tower_positions_match = parsed?.tower_positions_match !== false;
    const front_layout_matches = parsed?.front_layout_matches !== false;
    const issues = Array.isArray(parsed?.issues) ? parsed.issues.map((i) => String(i).slice(0, 260)).slice(0, 8) : [];
    const pass = Boolean(parsed?.pass)
        && shape_matches
        && width_matches
        && tower_positions_match
        && front_layout_matches
        && issues.length === 0;

    return {
        report: {
            photo_facts: (parsed?.photo_facts && typeof parsed.photo_facts === 'object') ? parsed.photo_facts : null,
            pass,
            shape_matches,
            width_matches,
            tower_positions_match,
            front_layout_matches,
            issues,
            fix_instructions: String(parsed?.fix_instructions || '').slice(0, 500),
        },
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
    };
}

export async function runDimensionsAgent(vlm, {
    croppedBuffer,
    gridBuffer,
    rooflineBuffer = null,
    imageName = 'reference.png',
    previousOutline = null,
    gateFeedback = null,
    outlineCompareBuffer = null,
    multiView = false,
    orthoGridSheetBuffer = null,
    allViewsSheetBuffer = null,
    topBuffer = null,
}) {
    const systemPrompt = buildDimensionsSystemPrompt({ multiView });
    const isRevision = Boolean(previousOutline && gateFeedback);
    const userText = isRevision
        ? [
            `OUTLINE REVISION for ${imageName}: Your previous greybox outline failed the Outline Gate.`,
            `Gate issues: ${JSON.stringify(gateFeedback.issues || [])}`,
            `Fix instructions: ${gateFeedback.fix_instructions || ''}`,
            `Previous outline JSON: ${JSON.stringify(previousOutline, null, 2)}`,
            multiView
                ? 'Compare the 8-panel 4-face Greybox Render directly against the Multi-View Ortho Grids & Multi-View Sheet and emit a corrected outline JSON fixing width/depth/wall_height/roof_height/footprint.'
                : 'Compare the 6-panel Greybox Render (Front-Elevated ~23° + Iso + Top-Down) directly against Image 1, Image 2 (0..100% Grid), and Image 3 (Upper Roofline Zoom) and emit a corrected outline JSON fixing the roof depth/turns, proportions, and tower/wing placement.',
            'Return ONLY valid JSON.',
        ].join('\n\n')
        : [
            `Measure and trace the exact 3D geometry of ${imageName}.`,
            multiView
                ? 'Use the 2x2 Cardinal Ortho Measurement Grids (FRONT/BACK/LEFT/RIGHT), the Multi-View Reference Sheet, and TOP-DOWN view to count exact wall width, exact wall depth, wall_height, roof_height, side_feature_spans, and chimney_spans.'
                : 'First inspect Image 3 (Upper Roofline & Depth Zoom, Y=42..100%) and Image 2 (0..100% Grid) to fill `roof_plane_scan` (west/center/east depth, background behind roof, inner 90° turns, front_flush vs recessed_rear mass Z positions), then derive `top_down_ascii` and `footprint_shape` strictly from those measurements.',
            'Return ONLY valid JSON.',
        ].join('\n\n');

    const imageBuffers = multiView
        ? [
            orthoGridSheetBuffer || gridBuffer,
            allViewsSheetBuffer || croppedBuffer,
            topBuffer,
            ...(isRevision && outlineCompareBuffer ? [outlineCompareBuffer] : []),
        ].filter(Boolean)
        : [
            croppedBuffer,
            gridBuffer,
            ...(rooflineBuffer ? [rooflineBuffer] : []),
            ...(isRevision && outlineCompareBuffer ? [outlineCompareBuffer] : []),
        ].filter(Boolean);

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
            if (attempt === 2) throw new Error(`Agent 1 (Dimensions) JSON parse failed: ${err.message}`);
        }
    }

    const data = normalizeDimensionsExtraction(parsed);
    return {
        data,
        promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`,
        rawText,
        usage,
        latencyMs: totalLatency,
        warnings: [],
    };
}
