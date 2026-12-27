/**
 * P11 Direct Full-Res Multi-View Voxel Reconstruction Architect:
 * Replaces the 6-agent telephone game & parametric box DSL for multi-angle
 * build folders (`front`, `back`, `left`, `right`, `iso`, `top`):
 *   Stage 0: Full-res individual views + multi-view block palette + detail playbook
 *   Stage 1: Unified Plan + Block Legend (1 call, full-res views)
 *   Stage 2: Direct 3D Y-Slice Voxel Blueprint Synthesis (1 call, full-res views)
 *   Stage 3: High-Res Per-Face Side-by-Side Diff + Surgical Voxel Patch Loop (up to 4 rounds)
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadBlockCatalog, extractMultiViewRichPalette, loadDetailPlaybookText } from './palette_lookup.js';
import { prepareMultiViewReferences, compareMultiViewSilhouettes, CANONICAL_VIEWS } from './image_prep.js';
import { auditBlueprint } from './auditor.js';
import { renderVoxelComparisonStrips } from './renderer.js';
import { ArchitectVLMClient, parseJsonResponse } from './vlm_client.js';
import { getNextRunNumber } from './architect_agent.js';
import { mcData } from './texture_resolver.js';
import { resolveMaterialRef } from './spec_schema.js';
import {
    normalizeBlockLegend,
    compileVoxelGridToBlueprint,
    applyVoxelPatches,
    serializeVoxelGridCompact,
} from './voxel_compiler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const EXP_ROOT = path.join(REPO_ROOT, 'experiments/proxy-building-generation');
const RUNS_DIR = path.join(EXP_ROOT, 'runs');
const EXP_LOG_PATH = path.join(EXP_ROOT, 'EXPERIMENTS_LOG.md');

export const VOXEL_STRATEGY_ID = 'P11 — Direct Full-Res Multi-View Voxel Reconstruction';
export const MAX_VOXEL_ROUNDS = 6;
export const PASS_VOXEL_OVERALL = 8.5;
export const PASS_VOXEL_MINSUB = 8.0;

const MATERIAL_FILENAMES = ['material.txt', 'materials.txt', 'material_list.txt', 'materials_list.txt'];

function resolveMaterialListBlockId(rawName, catalog) {
    const candidate = String(rawName || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
    if (!candidate) return null;
    const isValid = (id) => Boolean(catalog?.byId?.has(id) || (mcData.blocksByName[id] && mcData.itemsByName[id]));
    if (isValid(candidate)) return candidate;
    if (isValid(`${candidate}s`)) return `${candidate}s`;
    if (candidate.endsWith('s') && isValid(candidate.slice(0, -1))) return candidate.slice(0, -1);
    const fallback = resolveMaterialRef(candidate, new Set(), catalog, null);
    return fallback ? fallback.replace(/\[.*\]$/, '') : null;
}

export function loadReferenceMaterialList(imagePath, catalog = loadBlockCatalog()) {
    if (typeof imagePath !== 'string' || !imagePath.trim()) return null;
    const absPath = path.resolve(imagePath);
    if (!fs.existsSync(absPath)) return null;
    const dir = fs.statSync(absPath).isDirectory() ? absPath : path.dirname(absPath);

    let filePath = null;
    let fileName = null;
    for (const fname of MATERIAL_FILENAMES) {
        const candidate = path.join(dir, fname);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            filePath = candidate;
            fileName = fname;
            break;
        }
    }
    if (!filePath) return null;

    const rawText = fs.readFileSync(filePath, 'utf8');
    let parsedHeaderTotal = null;
    const byId = new Map();

    for (const line of rawText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const headerTotalMatch = trimmed.match(/(\d+)\s+blocks?/i);
        if (headerTotalMatch && !/\bx\s*\d+\s*$/i.test(trimmed)) {
            parsedHeaderTotal = Number.parseInt(headerTotalMatch[1], 10);
            continue;
        }
        const itemMatch = trimmed.match(/^[-*]?\s*(.+?)\s*(?:x\s*(\d+)|:\s*(\d+))\s*$/i);
        if (!itemMatch) continue;
        const rawName = itemMatch[1].trim();
        const count = Number.parseInt(itemMatch[2] || itemMatch[3], 10);
        if (!Number.isFinite(count) || count <= 0) continue;
        const blockId = resolveMaterialListBlockId(rawName, catalog);
        if (!blockId) continue;

        const existing = byId.get(blockId);
        if (existing) {
            existing.count += count;
        } else {
            byId.set(blockId, { rawName, blockId, count });
        }
    }

    const items = [...byId.values()];
    if (items.length === 0) return null;

    const sumCount = items.reduce((acc, it) => acc + it.count, 0);
    const totalTargetBlocks = Number.isFinite(parsedHeaderTotal) && parsedHeaderTotal > 0 ? parsedHeaderTotal : sumCount;
    const promptLines = [
        `AUTHORITATIVE MATERIAL LIST (GROUND TRUTH FROM ${fileName} — ${totalTargetBlocks} blocks total across ${items.length} block types):`,
        ...items.map((it) => `- ${it.blockId}: x${it.count}${it.blockId.endsWith('_door') ? ' (NOTE: 1 door item occupies 2 vertical voxel cells: half=lower + half=upper)' : ''}`),
    ];

    return {
        filePath,
        fileName,
        rawText,
        items,
        totalTargetBlocks,
        promptBlock: promptLines.join('\n'),
    };
}

export function computeMaterialInventoryDiff(materialList, actualMaterials = {}) {
    if (!materialList || !Array.isArray(materialList.items) || materialList.items.length === 0) return null;
    const actualMap = (actualMaterials && typeof actualMaterials === 'object') ? actualMaterials : {};
    const listedSet = new Set();

    const rows = materialList.items.map((it) => {
        listedSet.add(it.blockId);
        const rawActual = Number(actualMap[it.blockId]) || 0;
        const actual = it.blockId.endsWith('_door') ? Math.ceil(rawActual / 2) : rawActual;
        const delta = actual - it.count;
        let status = 'exact';
        if (rawActual === 0) status = 'missing';
        else if (delta < 0) status = 'under';
        else if (delta > 0) status = 'over';
        return {
            blockId: it.blockId,
            target: it.count,
            actual,
            rawActual,
            delta,
            status,
        };
    });

    const unlisted = Object.entries(actualMap)
        .filter(([id, count]) => !listedSet.has(id) && Number(count) > 0)
        .map(([blockId, count]) => ({ blockId, count: Number(count) }));

    const usedTypes = rows.filter((r) => r.rawActual > 0).length;
    const totalTypes = rows.length;
    const totalActualBlocks = Object.values(actualMap).reduce((sum, v) => sum + (Number(v) || 0), 0);
    const totalTargetBlocks = materialList.totalTargetBlocks;

    const summaryLines = [
        `AUTHORITATIVE MATERIAL INVENTORY DIFF (used=${usedTypes}/${totalTypes} listed types, total=${totalActualBlocks}/${totalTargetBlocks} blocks):`,
        ...rows.map((r) => {
            const deltaStr = r.delta === 0 ? '' : `, delta=${r.delta > 0 ? `+${r.delta}` : r.delta}`;
            return `- ${r.blockId}: ${r.actual}/${r.target} [${r.status}${deltaStr}]`;
        }),
    ];
    if (unlisted.length > 0) {
        summaryLines.push(`- UNLISTED BLOCKS PLACED (REPLACE OR REMOVE): ${unlisted.map((u) => `${u.blockId} x${u.count}`).join(', ')}`);
    }

    return {
        usedTypes,
        totalTypes,
        totalActualBlocks,
        totalTargetBlocks,
        rows,
        unlisted,
        promptSummary: summaryLines.join('\n'),
    };
}

function describeAttachedViews(viewNames) {
    const labelMap = {
        front: 'FRONT (South, z = depth - 1, X runs West->East left-to-right)',
        back: 'BACK (North, z = 0, X runs East->West left-to-right)',
        left: 'LEFT (West, x = 0, Z runs North/Back->South/Front left-to-right)',
        right: 'RIGHT (East, x = width - 1, Z runs South/Front->North/Back left-to-right)',
        iso: '3D ISO (elevated Front-Right 3/4 view)',
        top: 'TOP-DOWN (North/Back at top, South/Front at bottom, West left, East right)',
    };
    return viewNames.map((v, idx) => `- Image ${idx + 1}: ${labelMap[v] || v.toUpperCase()}`);
}

function clampScore(v, fallback = 5) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Number(Math.max(0, Math.min(10, n)).toFixed(1));
}

function normalizeVoxelRefineReport(raw, { audit, appliedCount = 0 } = {}) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const s = src.scores || {};
    const scores = {
        front: clampScore(s.front, 5),
        back: clampScore(s.back, 5),
        left: clampScore(s.left, 5),
        right: clampScore(s.right, 5),
        roof_and_iso: clampScore(s.roof_and_iso, 5),
        materials_and_helpers: clampScore(s.materials_and_helpers, 5),
    };
    const vals = Object.values(scores);
    scores.overall = Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1));
    const minSub = Math.min(...vals);

    const patches = Array.isArray(src.patches)
        ? src.patches.filter((p) => p && typeof p === 'object' && p.op)
        : [];
    const add_legend = (src.add_legend && typeof src.add_legend === 'object') ? src.add_legend : {};
    const auditClean = Boolean(audit?.valid) && (audit?.repairs?.length || 0) === 0;

    const pass = Boolean(src.pass)
        && scores.overall >= PASS_VOXEL_OVERALL
        && minSub >= PASS_VOXEL_MINSUB
        && auditClean
        && patches.length === 0;

    return {
        scores,
        pass,
        model_claimed_pass: Boolean(src.pass),
        audit_clean: auditClean,
        summary: String(src.summary || '').slice(0, 500),
        mismatches: Array.isArray(src.mismatches) ? src.mismatches.map((m) => String(m).slice(0, 240)).slice(0, 12) : [],
        add_legend,
        patches,
        appliedCount,
    };
}

function isBetterVoxelCandidate(next, best) {
    if (!best) return true;
    if (next.audit.valid !== best.audit.valid) return next.audit.valid;
    if (next.refineReport.pass !== best.refineReport.pass) return next.refineReport.pass;
    if (next.refineReport.scores.overall !== best.refineReport.scores.overall) {
        return next.refineReport.scores.overall > best.refineReport.scores.overall;
    }
    if (next.audit.repairs.length !== best.audit.repairs.length) {
        return next.audit.repairs.length < best.audit.repairs.length;
    }
    return next.round >= best.round;
}

async function runVoxelPlanCall(vlm, {
    fullResBuffers,
    viewNames,
    richCatalogText,
    detailPlaybook,
    imageName,
    catalog,
    materialList = null,
}) {
    const legendRules = materialList
        ? [
            '     * STRICT PALETTE LOCK TO AUTHORITATIVE MATERIAL LIST: Every block ID listed in `AUTHORITATIVE MATERIAL LIST` below MUST appear in `legend` (with appropriate directional/state tokens such as `facing`, `half`, `type`, `open`, `axis`, `face`).',
            '     * DO NOT invent or substitute ANY unlisted block ID (do NOT use `oak_stairs`, `oak_log`, `spruce_log`, `stone`, `stone_brick_wall`, `furnace`, `barrel`, `crafting_table`, or `torch` unless that exact block ID is in `AUTHORITATIVE MATERIAL LIST`).',
            '     * Deduce each listed block\'s architectural role from its count + the 6 reference views (e.g., primary wall planks/stripped logs, contrasting roof stairs+planks, eave/gable slabs+stairs, `*_trapdoor` shutters/hoods, `*_fence` struts/posts, `*_button` accents, `ladder`, `glass_pane`, gable inlay blocks, chimney bricks+stairs+slabs) and explain where every listed block goes in `face_inventory`.',
            '     * Roof `*_stairs` (`half=bottom`) MUST face uphill toward the ridge: West slope `x < midX` -> `facing=east`; East slope `x > midX` -> `facing=west`; North slope -> `facing=south`; South slope -> `facing=north`.',
        ]
        : [
            '     * `*_trapdoor` shutters (`[facing=...,open=true,half=bottom]`) and thin horizontal door canopies (`[facing=south,half=top,open=false]`).',
            '     * `*_fence` awning posts and exterior side wall struts (`outOffset +1`).',
            '     * `*_stairs` for pitched roof slopes (`half=bottom` MUST face uphill toward the ridge: West slope `x < midX` -> `facing=east`; East slope `x > midX` -> `facing=west`; North slope -> `facing=south`; South slope -> `facing=north`), inverted eave brackets (`half=top`), and stepped buttress caps.',
            '     * Horizontal `*_log[axis=x]` / `[axis=z]` for protruding eave beam ends (light wood-ring squares under side eaves!).',
            '     * `*_wall` (e.g. `stone_brick_wall`) for narrow 1-block-wide tapered chimney necks 1 block below the chimney top cap, `*_slab` for sills/caps, and a stepped `stone_bricks` / `stone_stairs` rear buttress on `z=0` if visible in `BACK` / `LEFT` / `RIGHT`.',
            '     * Doors (`*_door[facing=south]`), glass (`glass` or `glass_pane`), natural `stone` / `stone_bricks` gable inlays (NEVER `light_gray_concrete` or synthetic concrete on medieval builds!), 1-wide (`width=1` in X) chimney shafts when `FRONT`/`BACK` show a 1-wide column, and 3-5 cozy interior blocks (bed/slab, furnace, barrel, crafting_table, carpet, torch).',
            '   - ONLY use valid Minecraft 1.21.4 block IDs from the catalog below (plus standard states `facing`, `half`, `open`, `axis`, `type`, `hanging`).',
        ];

    const systemPrompt = [
        'You are a Master Minecraft Voxel Architect planning an EXACT 360-degree block-for-block rebuild from 6 full-resolution screenshots.',
        'There is NO middleman telephone game and NO box DSL — you will directly paint the 3D voxel grid next using the legend you design here.',
        '',
        'ATTACHED FULL-RESOLUTION REFERENCE VIEWS:',
        ...describeAttachedViews(viewNames),
        '',
        ...(materialList ? [materialList.promptBlock, ''] : []),
        detailPlaybook,
        '',
        'TASK — COUNT EXACT OUTER DIMENSIONS & DEFINE COMPLETE STRUCTURAL + HELPER LEGEND:',
        '1. `dimensions`: Count the EXACT full outer bounding box (`width` X, `depth` Z, `height` Y) INCLUDING 1-block roof eaves/overhangs, protruding front awnings, rear buttresses, eave log ends, and chimney top! Keep compact builds compact (e.g., a 5-wide wall + 1-block overhangs on each side = width 7!).',
        '2. `core_box`: `{ x0, x1, z0, z1, wall_top_y }` identifying the load-bearing inner corner-to-corner wall perimeter inside the outer bounding box.',
        '3. `legend`: Assign short 1-2 char tokens (`.` is reserved for `air`!) to EVERY Minecraft 1.21.4 block ID + state needed for BOTH structural shell AND decorative helper blocks:',
        '   - Look closely at dark-on-dark areas! Inspect the front doorway, side windows, roof eaves, chimney neck, and back wall for:',
        ...legendRules,
        '4. `face_inventory`: Summarize exact block-by-block observations for `front`, `back`, `left`, `right`, `roof_and_chimney`, and `interior`.',
        '',
        materialList ? '(Use ONLY the exact block IDs from `AUTHORITATIVE MATERIAL LIST` above; ignore any unlisted blocks.)' : richCatalogText,
        '',
        'Return ONLY valid JSON:',
        '{',
        '  "name": "short_snake_case_name",',
        '  "theme_summary": "1-2 sentence architectural summary",',
        '  "dimensions": { "width": 7, "depth": 11, "height": 14 },',
        '  "core_box": { "x0": 1, "x1": 5, "z0": 1, "z1": 9, "wall_top_y": 3 },',
        '  "legend": {',
        '    "L": "spruce_log[axis=y]",',
        '    "P": "spruce_planks",',
        '    "Os": "oak_stairs[facing=east,half=bottom]"',
        '  },',
        '  "face_inventory": {',
        '    "front": "...", "back": "...", "left": "...", "right": "...", "roof_and_chimney": "...", "interior": "..."',
        '  }',
        '}',
    ].join('\n');

    const userText = materialList
        ? [
            `Analyze all ${fullResBuffers.length} full-resolution views of ${imageName}. Count the exact outer voxel dimensions (width x depth x height), locate the inner core_box, and build a complete legend covering EVERY block in the authoritative material list below.`,
            materialList.promptBlock,
            'Return ONLY valid JSON.',
        ].join('\n\n')
        : `Analyze all ${fullResBuffers.length} full-resolution views of ${imageName}. Count the exact outer voxel dimensions (width x depth x height), locate the inner core_box, and define a complete legend covering every structural and decorative helper block. Return ONLY valid JSON.`;

    let rawText = '';
    let parsed = null;
    let totalLatency = 0;
    let usage = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY a single valid JSON object.`,
            imageBuffers: fullResBuffers,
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
            if (attempt === 2) throw new Error(`P11 Stage 1 (Plan) JSON parse failed: ${err.message}`);
        }
    }

    const { legend, warnings } = normalizeBlockLegend(parsed?.legend, catalog);
    const dims = parsed?.dimensions || {};
    const plan = {
        name: String(parsed?.name || imageName.replace(/\.[^.]+$/, '')).slice(0, 64),
        theme_summary: String(parsed?.theme_summary || '').slice(0, 400),
        dimensions: {
            width: Math.max(3, Math.min(32, Math.floor(Number(dims.width) || 7))),
            depth: Math.max(3, Math.min(32, Math.floor(Number(dims.depth) || 9))),
            height: Math.max(2, Math.min(32, Math.floor(Number(dims.height) || 12))),
        },
        core_box: parsed?.core_box || null,
        legend,
        face_inventory: parsed?.face_inventory || {},
    };

    return { plan, warnings, promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`, rawText, usage, latencyMs: totalLatency };
}

async function runVoxelBuildCall(vlm, {
    fullResBuffers,
    viewNames,
    plan,
    imageName,
    materialList = null,
}) {
    const { width: W, depth: D, height: H } = plan.dimensions;
    const constructionRules = materialList
        ? [
            '- STRICT PALETTE & INVENTORY RULE: Use ONLY blocks present in `AUTHORITATIVE MATERIAL LIST`. Place EVERY listed block type in its exact architectural position across all 6 views, and aim near the target count for each block without inventing unlisted furniture or substitute blocks!',
            '- Place structural walls on `core_box` and place ALL decorative helper blocks (1-block roof overhangs, door canopy trapdoors/slabs/posts, window shutters, side fence struts, protruding log ends, buttons, ladders, stepped rear buttress on `z=0`, and the chimney shaft/stairs/slab) in their exact outer-layer or interior coordinates.',
            '- Stairs on pitched roofs MUST face uphill toward the ridge (`facing=east,half=bottom` on West slope `x < midX`; `facing=west,half=bottom` on East slope `x > midX`; `south` on North slope; `north` on South slope). Flipping W/E stair facing causes horizontal stripes on `MC LEFT`/`MC RIGHT`!',
            '- 1-BLOCK WALL-PLANE RULE FOR WINDOWS: Keep window `glass_pane` / `glass` strictly inside the `core_box` wall layer (`x0`/`x1`/`z0`/`z1`); NEVER double glass blocks outward into the `+1` outer helper plane (`x=0`, `x=W-1`, `z=0`, `z=D-1`), which belongs only to trapdoor shutters/canopies/fence struts.',
            '- Keep all blocks physically supported (no floating blocks in mid-air), make `*_door` 2 blocks tall (`x1` listed door = 2 vertical cells `y` and `y+1`), and place interior blocks (like `ladder`) strictly per `AUTHORITATIVE MATERIAL LIST`.',
            '- If you add a directional variant token in `legend`, use ONLY block IDs present in `AUTHORITATIVE MATERIAL LIST`.',
        ]
        : [
            '- Place structural walls on `core_box` and place ALL decorative helper blocks (1-block roof overhangs, door canopy trapdoors/slabs/posts, window shutters, side fence struts, protruding horizontal log eave ends, stepped rear buttress on `z=0`, and chimney stack — use a 1-wide `1x2` shaft with a `stone_brick_wall` neck 1 block below the top cap if `FRONT`/`BACK` show a 1-wide chimney!) in their exact outer-layer coordinates.',
            '- Stairs on pitched roofs MUST face uphill toward the ridge (`facing=east,half=bottom` on West slope `x < midX`; `facing=west,half=bottom` on East slope `x > midX`; `south` on North slope; `north` on South slope). Flipping W/E stair facing causes horizontal stripes on `MC LEFT`/`MC RIGHT`!',
            '- 1-BLOCK WALL-PLANE RULE FOR WINDOWS: Keep window glass strictly inside the `core_box` wall layer (`x0`/`x1`/`z0`/`z1`); NEVER double glass blocks outward into the `+1` outer helper plane (`x=0`, `x=W-1`, `z=0`, `z=D-1`), which belongs only to trapdoor shutters/canopies/fence struts.',
            '- Keep gable inlays natural (`stone` / `stone_bricks`, never `light_gray_concrete`), keep all blocks physically supported (no floating blocks in mid-air), make doors 2 blocks tall (door token at `y` and upper half or `.` above), and furnish the inside of the ground floor cleanly clear of doorway and window light!',
            '- If you need an extra block token not yet in `legend`, add it in `legend` using a valid Minecraft 1.21.4 block ID.',
        ];

    const systemPrompt = [
        'You are a Master Minecraft Voxel Builder generating the COMPLETE 3D voxel blueprint directly from the 6 full-resolution screenshots and your verified plan.',
        '',
        'ATTACHED FULL-RESOLUTION REFERENCE VIEWS:',
        ...describeAttachedViews(viewNames),
        '',
        ...(materialList ? [materialList.promptBlock, ''] : []),
        'STRICT 3D COORDINATE SYSTEM (MUST MATCH 100%):',
        `- \`levels\` is an array of length ${H} for \`y = 0 .. ${H - 1}\` (ground = \`y = 0\`, top = \`y = ${H - 1}\`).`,
        `- Each \`levels[y]\` is an array of EXACTLY ${D} row strings for \`z = 0 .. ${D - 1}\`:`,
        `  * \`z = 0\` (first row) = NORTH / BACK face.`,
        `  * \`z = ${D - 1}\` (last row) = SOUTH / FRONT face (main door!).`,
        `- Each row string has EXACTLY ${W} space-separated tokens from \`legend\` (plus \`.\` for air) for \`x = 0 .. ${W - 1}\`:`,
        `  * \`x = 0\` (first token) = WEST / LEFT when facing the front.`,
        `  * \`x = ${W - 1}\` (last token) = EAST / RIGHT when facing the front.`,
        '',
        'CONSTRUCTION RULES:',
        ...constructionRules,
        '',
        'Return ONLY valid JSON:',
        '{',
        `  "dimensions": { "width": ${W}, "depth": ${D}, "height": ${H} },`,
        '  "legend": { "...": "..." },',
        '  "levels": [',
        `    [ "${Array(W).fill('.').join(' ')}", "... (${D} rows per level)" ]`,
        '  ]',
        '}',
    ].join('\n');

    const userText = [
        `Build the complete ${W}x${D}x${H} (width x depth x height) 3D voxel blueprint for ${imageName} matching all 6 full-resolution screenshots.`,
        ...(materialList ? [materialList.promptBlock] : []),
        'Plan & Legend:',
        JSON.stringify(plan, null, 2),
        `CRITICAL: Emit ALL ${H} levels, each with ${D} space-separated row strings of ${W} tokens. Return ONLY valid JSON.`,
    ].join('\n\n');

    let rawText = '';
    let parsed = null;
    let totalLatency = 0;
    let usage = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY a single valid JSON object with keys dimensions, legend, levels.`,
            imageBuffers: fullResBuffers,
            maxTokens: 16384,
            temperature: 0.15,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`P11 Stage 2 (Voxel Build) JSON parse failed: ${err.message}`);
        }
    }

    const voxelData = {
        dimensions: parsed?.dimensions || plan.dimensions,
        legend: { ...(plan.legend || {}), ...(parsed?.legend || {}) },
        levels: Array.isArray(parsed?.levels) ? parsed.levels : [],
    };

    return { voxelData, promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`, rawText, usage, latencyMs: totalLatency };
}

async function runVoxelRefineCall(vlm, {
    stripBuffers,
    voxelData,
    audit,
    silhouetteMetrics,
    roundNumber,
    materialList = null,
    materialDiff = null,
}) {
    const refineChecks = materialList
        ? [
            '- Material-list fidelity (`AUTHORITATIVE MATERIAL INVENTORY DIFF`): verify ONLY listed blocks are used (replace any unlisted blocks via `patches`!), place every missing (`0/target`) listed block type where it visibly belongs in the reference views, and reduce any large count overages/underages.',
            '- Roof pitch & uphill stair facing: if `MC LEFT`/`MC RIGHT` show horizontal dark/light roof striping, swap West-facing and East-facing roof stair tokens (`facing=east` on West slope `x < midX`, `facing=west` on East slope `x > midX`) in `patches`!',
            '- 1-block wall-plane rule for windows: verify window glass stays strictly inside `core_box` wall planes (`x0`/`x1`/`z0`/`z1`) and clear any glass protruding into the outer `+1` helper plane (`x=0`, `x=W-1`, `z=0`, `z=D-1`).',
            '- Helper & structural accuracy: verify stepped gable bargeboard & peak finials, chimney width/height & cap/stairs detail, stepped rear buttress on `z=0`, door & window positions, `*_trapdoor` shutters & door canopy, `*_fence` struts/posts, buttons/slabs/ladders per `AUTHORITATIVE MATERIAL LIST`, and zero floating blocks.',
        ]
        : [
            '- Roof pitch & uphill stair facing: if `MC LEFT`/`MC RIGHT` show horizontal dark/light roof striping, swap `W` (`facing=east` on West slope `x < midX`) and `E` (`facing=west` on East slope `x > midX`) in `voxel_patches`!',
            '- 1-block wall-plane rule for windows: verify window glass stays strictly inside `core_box` wall planes (`x0`/`x1`/`z0`/`z1`) and clear any glass protruding into the outer `+1` helper plane (`x=0`, `x=W-1`, `z=0`, `z=D-1`).',
            '- Gable material & chimney/buttress fidelity: replace any `light_gray_concrete` gable inlays with `stone` / `stone_bricks`; verify `1x2` vs `2x2` chimney width, `stone_brick_wall` neck taper 1 block below the top cap, stepped rear buttress on `z=0`, contrasting bargeboard & peak finials, door & window positions, `*_trapdoor` shutters & door canopy, `*_fence` struts/posts, horizontal `oak_log[axis=x|z]` eave beam ends, and zero floating blocks.',
        ];

    const systemPrompt = [
        'You are the Unified Multi-View Visual Critic & Surgical Voxel Patcher.',
        'Compare the rendered Minecraft elevation/3D/top views DIRECTLY against the full-resolution Reference photos in the 3 attached 2x2 high-res comparison strips:',
        '- Image 1: FRONT (South: X left->right, Y bottom->top) & BACK (North: X right->left, Y bottom->top).',
        '- Image 2: LEFT (West: Z left->right, Y bottom->top) & RIGHT (East: Z right->left, Y bottom->top).',
        '- Image 3: 3D ISO & TOP-DOWN (Z=0 North at top, Z=D-1 South at bottom, X=0 West at left).',
        '',
        'NOTE THE EXACT (X, Y) / (Z, Y) / (X, Z) RULERS AND FAINT 1-BLOCK VOXEL GRID LINES ON EVERY MC RENDER!',
        'Score every category strictly (0..10): `front`, `back`, `left`, `right`, `roof_and_iso`, `materials_and_helpers`.',
        'Check EVERY structural & decorative detail:',
        ...refineChecks,
        '',
        'SURGICAL PATCH OPERATIONS (apply cleanly without breaking working parts!):',
        '- Optional `add_legend`: `{ "TOKEN": "minecraft_block[states]" }` if you introduce a new block/state.',
        '- `patches`: array of operations using voxel coordinates `(x, y, z)`:',
        '  * `{ "op": "set", "x": 3, "y": 2, "z": 10, "block": "TOKEN_OR_BLOCK_ID" }`',
        '  * `{ "op": "fill", "x1": 2, "y1": 0, "z1": 10, "x2": 4, "y2": 2, "z2": 10, "block": "TOKEN_OR_BLOCK_ID" }`',
        '  * `{ "op": "clear_box", "x1": 0, "y1": 5, "z1": 0, "x2": 0, "y2": 5, "z2": 0 }`',
        '  * `{ "op": "replace_layer", "y": 4, "rows": ["...", "..."] }`',
        '- Set `pass: true` ONLY when all 6 views match the references closely (`overall >= 8.5`, every sub-score `>= 8.0`, 0 audit repairs, and `patches: []`).',
        '',
        'Return ONLY valid JSON:',
        '{',
        '  "scores": { "front": 7.5, "back": 7.5, "left": 7.5, "right": 7.5, "roof_and_iso": 7.5, "materials_and_helpers": 7.5 },',
        '  "pass": false,',
        '  "summary": "2-3 sentences comparing all 6 views",',
        '  "mismatches": ["Exact (x,y,z) difference observed between REF and MC"],',
        '  "add_legend": {},',
        '  "patches": []',
        '}',
    ].join('\n');

    const perViewSummary = silhouetteMetrics?.perView
        ? Object.entries(silhouetteMetrics.perView)
            .map(([k, m]) => `${k}:ref=${m.refAspect}/mc=${m.renderAspect}(diff=${m.aspectRatioDiffPct}%)`)
            .join(', ')
        : 'n/a';

    const userText = [
        `ROUND ${roundNumber} VISUAL DIFF & SURGICAL PATCH:`,
        `Blueprint stats: ${audit.footprint}, ${audit.levelsCount} levels, ${audit.totalBlocks} blocks, audit_valid=${audit.valid}, repairs=${audit.repairs.length}`,
        audit.repairs.length ? `Audit repairs (fix root cause): ${JSON.stringify(audit.repairs.slice(0, 10))}` : '',
        `Silhouette aspect check: ${perViewSummary}`,
        ...(materialDiff ? ['', materialDiff.promptSummary] : []),
        '',
        '=== CURRENT VOXEL GRID ===',
        serializeVoxelGridCompact(voxelData),
        '',
        'Inspect all 3 high-res comparison strips carefully and emit scores, mismatches, and exact surgical patches (or pass=true with patches=[]). Return ONLY valid JSON.',
    ].filter(Boolean).join('\n');

    let rawText = '';
    let parsed = null;
    let totalLatency = 0;
    let usage = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt,
            userText: attempt === 1 ? userText : `${userText}\nCRITICAL: Output ONLY a single valid JSON object.`,
            imageBuffers: stripBuffers,
            maxTokens: 8192,
            temperature: 0.15,
        });
        rawText = res.text;
        usage = res.usage;
        totalLatency += res.latencyMs || 0;
        try {
            parsed = parseJsonResponse(rawText);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`P11 Stage 3 (Refine R${roundNumber}) JSON parse failed: ${err.message}`);
        }
    }

    return { rawParsed: parsed, promptText: `${systemPrompt}\n\n--- USER ---\n${userText}`, rawText, usage, latencyMs: totalLatency };
}

export async function generateVoxelBlueprintFromViews({
    imagePath,
    profilePath = './profiles/muse1.json',
    rounds = 4,
    origin = [0, -60, 0],
    agentCount = 2,
    name = null,
    runNumber = null,
    runsDir = RUNS_DIR,
    writeExperimentLog = true,
    vlmClient = null,
    onProgress = null,
} = {}) {
    const totalRounds = Math.max(1, Math.min(MAX_VOXEL_ROUNDS, Math.floor(Number(rounds) || 4)));
    const parsedRun = Number.parseInt(runNumber, 10);
    const runNum = Number.isFinite(parsedRun) && parsedRun > 0 ? parsedRun : getNextRunNumber(runsDir);
    const runId = String(runNum);
    const runDir = path.join(runsDir, runId);
    const consoleLogPath = path.join(runsDir, `${runId}.console.log`);
    const runMdPath = path.join(runsDir, `${runId}.md`);
    fs.mkdirSync(runDir, { recursive: true });
    fs.appendFileSync(consoleLogPath, `=== ARCHITECT RUN ${runId} [${VOXEL_STRATEGY_ID}] (${new Date().toISOString()}) ===\n`);

    const emit = (stage, message, extra = {}) => {
        const line = `[${new Date().toISOString()}] [${stage}] ${message}`;
        try {
            fs.appendFileSync(consoleLogPath, line + '\n');
        } catch { /* ignore log errors */ }
        if (typeof onProgress === 'function') {
            onProgress({ stage, message, runNumber: runNum, ...extra });
        }
    };

    const imageName = typeof imagePath === 'string' ? path.basename(imagePath) : 'reference';
    emit('init', `Starting P11 Direct Voxel Architect run ${runId} for ${imagePath} at origin [${origin.join(', ')}] (maxRounds=${totalRounds})`);

    const absProfile = path.isAbsolute(profilePath) ? profilePath : path.resolve(REPO_ROOT, profilePath);
    const vlm = vlmClient || new ArchitectVLMClient(absProfile);
    const catalog = loadBlockCatalog();

    // --- Stage 0: Full-Res Multi-View Prep + Palette + Playbook ---
    emit('prep', 'Preprocessing full-res multi-view references + zone-aware palette + detail playbook...');
    const prep = await prepareMultiViewReferences(imagePath, { maxSide: 768 });
    const viewNames = CANONICAL_VIEWS.filter((k) => Boolean(prep.views?.[k]?.croppedBuffer));
    const fullResBuffers = viewNames.map((k) => prep.views[k].croppedBuffer);
    const multiViewRefs = Object.fromEntries(viewNames.map((k) => [k, prep.views[k].croppedBuffer]));

    fs.writeFileSync(path.join(runDir, 'ref_cropped.jpg'), prep.croppedBuffer);
    for (const k of viewNames) {
        fs.writeFileSync(path.join(runDir, `ref_${k}_cropped.jpg`), prep.views[k].croppedBuffer);
    }

    const richPalette = await extractMultiViewRichPalette(fullResBuffers, catalog, { maxMatches: 96 });
    const detailPlaybook = loadDetailPlaybookText();
    const materialList = loadReferenceMaterialList(imagePath, catalog);
    if (materialList) {
        fs.writeFileSync(path.join(runDir, 'material_list.json'), JSON.stringify({
            fileName: materialList.fileName,
            totalTargetBlocks: materialList.totalTargetBlocks,
            items: materialList.items,
        }, null, 2));
        emit('material_list', `Loaded authoritative ${materialList.fileName}: ${materialList.items.length} block types, ${materialList.totalTargetBlocks} target blocks.`);
    }
    fs.writeFileSync(path.join(runDir, 'palette_candidates.json'), JSON.stringify({
        mode: prep.mode,
        views: viewNames,
        matches: richPalette.matches.map((m) => ({ id: m.id, hex: m.hex, shape: m.shape, score: m.score })),
    }, null, 2));
    emit('prep_done', `Full-res views=[${viewNames.join(', ')}] (${fullResBuffers.length} images), richCatalog=${richPalette.matches.length} blocks.`);

    // --- Stage 1: Unified Plan + Block Legend ---
    emit('voxel_plan', `Stage 1 (Plan + Legend): inspecting ${fullResBuffers.length} full-res views on ${vlm.modelLabel}...`);
    const planRes = await runVoxelPlanCall(vlm, {
        fullResBuffers,
        viewNames,
        richCatalogText: richPalette.richPromptText,
        detailPlaybook,
        imageName,
        catalog,
        materialList,
    });
    fs.writeFileSync(path.join(runDir, 'prompt_voxel_plan.txt'), planRes.promptText);
    fs.writeFileSync(path.join(runDir, 'raw_voxel_plan.txt'), planRes.rawText);
    fs.writeFileSync(path.join(runDir, 'voxel_plan.json'), JSON.stringify({ ...planRes.plan, warnings: planRes.warnings }, null, 2));
    emit('voxel_plan_done', `Plan: "${planRes.plan.name}" ${planRes.plan.dimensions.width}x${planRes.plan.dimensions.depth}x${planRes.plan.dimensions.height}, legend=${Object.keys(planRes.plan.legend).length} tokens (${planRes.latencyMs}ms).`);

    // --- Stage 2: Direct 3D Y-Slice Voxel Blueprint ---
    emit('voxel_build', 'Stage 2 (Direct 3D Voxel Grid): generating Y-slice placement grid from full-res views...');
    const buildRes = await runVoxelBuildCall(vlm, {
        fullResBuffers,
        viewNames,
        plan: planRes.plan,
        imageName,
        materialList,
    });
    fs.writeFileSync(path.join(runDir, 'prompt_voxel_r1.txt'), buildRes.promptText);
    fs.writeFileSync(path.join(runDir, 'raw_voxel_r1.txt'), buildRes.rawText);

    let currentVoxelData = buildRes.voxelData;
    const roundHistory = [];
    let bestCandidate = null;

    // --- Stage 3: High-Res Diff + Surgical Patch Loop ---
    for (let r = 1; r <= totalRounds; r++) {
        fs.writeFileSync(path.join(runDir, `voxel_grid_r${r}.json`), JSON.stringify(currentVoxelData, null, 2));

        const compiled = compileVoxelGridToBlueprint(currentVoxelData, catalog, {
            origin,
            agentCount,
            taskId: name || planRes.plan.name || runId,
            name: planRes.plan.name,
            themeSummary: planRes.plan.theme_summary,
        });
        const audit = auditBlueprint(compiled.blueprint, { autoRepair: true });
        const stripRes = await renderVoxelComparisonStrips(compiled.blueprint, multiViewRefs, runDir, `voxel_r${r}`, {
            bounds: compiled.bounds,
        });
        const silhouetteMetrics = await compareMultiViewSilhouettes(prep.views, stripRes.paths);
        const materialDiff = computeMaterialInventoryDiff(materialList, compiled.blueprint.materials);

        emit(
            `render_r${r}`,
            `Round ${r} voxel render (${audit.footprint}, ${audit.levelsCount} levels, ${audit.totalBlocks} blocks, audit=${audit.valid ? 'PASS' : 'FAIL'}, repairs=${audit.repairs.length}, silDiff=${silhouetteMetrics.aspectRatioDiffPct}%/${silhouetteMetrics.maxThirdDiffPct}%${materialDiff ? `, matTypes=${materialDiff.usedTypes}/${materialDiff.totalTypes}` : ''}).`
        );

        emit(`refine_r${r}`, `Stage 3 (Critic + Patch R${r}): inspecting 3 high-res 2x2 comparison strips...`);
        const refineRaw = await runVoxelRefineCall(vlm, {
            stripBuffers: [stripRes.fbBuffer, stripRes.lrBuffer, stripRes.isoTopBuffer],
            voxelData: currentVoxelData,
            audit,
            silhouetteMetrics,
            roundNumber: r,
            materialList,
            materialDiff,
        });
        fs.writeFileSync(path.join(runDir, `prompt_refine_r${r}.txt`), refineRaw.promptText);
        fs.writeFileSync(path.join(runDir, `raw_refine_r${r}.txt`), refineRaw.rawText);

        const refineReport = normalizeVoxelRefineReport(refineRaw.rawParsed, { audit });
        if (materialDiff) {
            refineReport.materialDiff = {
                usedTypes: materialDiff.usedTypes,
                totalTypes: materialDiff.totalTypes,
                totalActualBlocks: materialDiff.totalActualBlocks,
                totalTargetBlocks: materialDiff.totalTargetBlocks,
                rows: materialDiff.rows,
                unlisted: materialDiff.unlisted,
            };
        }
        fs.writeFileSync(path.join(runDir, `grade_r${r}.json`), JSON.stringify(refineReport, null, 2));

        const sc = refineReport.scores;
        emit(
            `refine_r${r}_done`,
            `Round ${r} Score: overall=${sc.overall}/10 (front=${sc.front}, back=${sc.back}, left=${sc.left}, right=${sc.right}, roofIso=${sc.roof_and_iso}, helpers=${sc.materials_and_helpers}) pass=${refineReport.pass} patches=${refineReport.patches.length} (${refineRaw.latencyMs}ms)`
        );

        const candidate = {
            round: r,
            voxelData: currentVoxelData,
            compiled,
            audit,
            stripRes,
            silhouetteMetrics,
            materialDiff,
            refineReport,
        };
        roundHistory.push({
            round: r,
            footprint: audit.footprint,
            levelsCount: audit.levelsCount,
            totalBlocks: audit.totalBlocks,
            auditValid: audit.valid,
            repairsCount: audit.repairs.length,
            silhouetteMetrics,
            materialDiff: refineReport.materialDiff || null,
            scores: sc,
            pass: refineReport.pass,
            patchCount: refineReport.patches.length,
            summary: refineReport.summary,
            comparePath: path.relative(EXP_ROOT, stripRes.paths.compare),
            compare3dPath: path.relative(EXP_ROOT, stripRes.paths.compare3d),
            fbPath: path.relative(EXP_ROOT, stripRes.paths.fb),
            lrPath: path.relative(EXP_ROOT, stripRes.paths.lr),
            isoTopPath: path.relative(EXP_ROOT, stripRes.paths.isoTop),
        });

        if (isBetterVoxelCandidate(candidate, bestCandidate)) {
            bestCandidate = candidate;
        }

        if (refineReport.pass === true) {
            emit('approved', `P11 Critic PASSED at Round ${r} (overall=${sc.overall}/10, 0 repairs). Exiting patch loop early.`);
            break;
        }

        if (r < totalRounds) {
            if (refineReport.patches.length === 0 && Object.keys(refineReport.add_legend).length === 0) {
                emit('patch_stop', `No patches emitted at Round ${r}; stopping patch loop.`);
                break;
            }
            const patched = applyVoxelPatches(currentVoxelData, refineReport, catalog);
            currentVoxelData = patched.voxelData;
            emit('patched', `Applied ${patched.appliedCount} voxel patch cell(s) for Round ${r + 1} (${patched.voxelData.dimensions.width}x${patched.voxelData.dimensions.depth}x${patched.voxelData.dimensions.height}).`);
        }
    }

    // --- Finalize Best Verified Blueprint + Receipts ---
    const final = bestCandidate;
    final.compiled.taskData.blueprint = final.compiled.blueprint;
    const taskPath = path.join(runDir, 'blueprint_task.json');
    fs.writeFileSync(taskPath, JSON.stringify(final.compiled.taskFileObject, null, 2));
    fs.writeFileSync(path.join(runDir, 'audit_report.json'), JSON.stringify({
        ...final.audit,
        selectedRound: final.round,
    }, null, 2));

    const meta = {
        strategy: VOXEL_STRATEGY_ID,
        pipeline: 'voxel',
        runNumber: runNum,
        runId,
        created_at: new Date().toISOString(),
        imagePath: typeof imagePath === 'string' ? imagePath : '<buffer>',
        inputMode: prep.mode,
        viewsUsed: viewNames,
        profilePath,
        model: vlm.modelLabel,
        origin,
        agentCount,
        maxRounds: totalRounds,
        roundsExecuted: roundHistory.length,
        selectedRound: final.round,
        earlyExited: Boolean(final.refineReport.pass),
        plan: planRes.plan,
        roundHistory,
        taskId: final.compiled.taskId,
        taskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath: path.relative(REPO_ROOT, consoleLogPath),
        runMdPath: path.relative(REPO_ROOT, runMdPath),
        bounds: final.compiled.bounds,
        audit: final.audit,
        materialList: materialList
            ? {
                fileName: materialList.fileName,
                totalTargetBlocks: materialList.totalTargetBlocks,
                items: materialList.items,
            }
            : null,
        materialCoverage: final.materialDiff
            ? {
                usedTypes: final.materialDiff.usedTypes,
                totalTypes: final.materialDiff.totalTypes,
                totalActualBlocks: final.materialDiff.totalActualBlocks,
                totalTargetBlocks: final.materialDiff.totalTargetBlocks,
                rows: final.materialDiff.rows,
                unlisted: final.materialDiff.unlisted,
            }
            : null,
        finalGrade: final.refineReport,
    };
    fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(meta, null, 2));

    const runDate = meta.created_at.slice(0, 10);
    const matSummary = Object.keys(final.compiled.blueprint.materials).slice(0, 6).join(', ');
    const relCompare = path.relative(EXP_ROOT, final.stripRes.paths.compare);
    const scoreRows = roundHistory.map((rh) =>
        `| R${rh.round}${rh.round === final.round ? ' *' : ''} | ${rh.footprint}x${rh.levelsCount} (${rh.totalBlocks}) | ${rh.auditValid ? 'PASS' : 'FAIL'} (${rh.repairsCount}r) | ${rh.scores.front} | ${rh.scores.back} | ${rh.scores.left} | ${rh.scores.right} | ${rh.scores.roof_and_iso} | ${rh.scores.materials_and_helpers} | **${rh.scores.overall}** | ${rh.pass ? 'PASS' : `${rh.patchCount} patch`} | [fb](./${runId}/voxel_cmp_r${rh.round}_fb.png) / [lr](./${runId}/voxel_cmp_r${rh.round}_lr.png) / [3d](./${runId}/voxel_cmp_r${rh.round}_3d.png) |`
    );

    const materialCoverageSection = final.materialDiff
        ? [
            '',
            `## Material List Coverage (${final.materialDiff.usedTypes}/${final.materialDiff.totalTypes} listed types, ${final.materialDiff.totalActualBlocks}/${final.materialDiff.totalTargetBlocks} blocks)`,
            '| Block | Target | Actual | Delta |',
            '|---|---|---|---|',
            ...final.materialDiff.rows.map((row) => `| \`${row.blockId}\` | ${row.target} | ${row.actual} | ${row.delta > 0 ? `+${row.delta}` : row.delta} |`),
            ...(final.materialDiff.unlisted.length > 0
                ? [`- Unlisted blocks used: ${final.materialDiff.unlisted.map((u) => `\`${u.blockId}\` x${u.count}`).join(', ')}`]
                : []),
        ]
        : [];

    const runMdBody = [
        `# Run ${runId} — ${runDate}`,
        `Strategy: ${VOXEL_STRATEGY_ID}`,
        `Image: \`${meta.imagePath}\` (${prep.mode}: ${viewNames.join(', ')}) | Site: \`[${origin.join(', ')}]\` | Model: \`${vlm.modelLabel}\``,
        `Run command: \`node src/architect/cli.js --image ${meta.imagePath} --pipeline voxel --profile ${profilePath} --rounds ${totalRounds} --origin=${origin.join(',')} --run ${runId}\``,
        `Receipts: \`runs/${runId}/\` | Console: \`runs/${runId}.console.log\``,
        '',
        '## Score',
        '```text',
        `Architect (P11 voxel, ${roundHistory.length}/${totalRounds} round(s), selected=R${final.round}, earlyExit=${meta.earlyExited}): ${final.compiled.taskId} | ${final.audit.footprint}, ${final.audit.levelsCount} levels, ${final.audit.totalBlocks} blocks | audit=${final.audit.valid ? 'PASS' : 'FAIL'} | grade=${final.refineReport.scores.overall}/10 (${final.refineReport.pass ? 'PASS' : 'NEEDS WORK'})`,
        `Materials: ${Object.entries(final.compiled.blueprint.materials).map(([k, v]) => `${k}: ${v}`).join(', ')}`,
        'Live build: pending (run run_logged.mjs or !loadBlueprint in-game, then score with analyze_runs.py)',
        '```',
        '',
        '## Stage 1 — Unified Plan & Legend',
        `- Plan dimensions: \`${planRes.plan.dimensions.width}x${planRes.plan.dimensions.depth}x${planRes.plan.dimensions.height}\`, legend=\`${Object.keys(planRes.plan.legend).length}\` tokens -> [voxel_plan.json](./${runId}/voxel_plan.json)`,
        '',
        '## Stage 2/3 — Direct Voxel Synthesis & High-Res Patch Progression (`*` = selected final)',
        '| Round | Size (Blocks) | Audit | Front | Back | Left | Right | Roof/Iso | Helpers | Overall | Gate | Strips |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|',
        ...scoreRows,
        ...materialCoverageSection,
        '',
        '## Preview & Notes',
        `- Selected high-res strips: [fb](./${runId}/voxel_cmp_r${final.round}_fb.png) | [lr](./${runId}/voxel_cmp_r${final.round}_lr.png) | [3d](./${runId}/voxel_cmp_r${final.round}_3d.png) | [compare](./${runId}/compare_r${final.round}.png)`,
        `- Theme: ${planRes.plan.theme_summary}`,
        `- Final Summary (R${final.round}): ${final.refineReport.summary}`,
        ...(final.refineReport.mismatches.length
            ? ['', '### Remaining Mismatches', ...final.refineReport.mismatches.map((m) => `- ${m}`)]
            : []),
        '',
        '## Verdict: OFFLINE ' + (final.audit.valid ? 'PASS' : 'FAIL') + ' (live build pending)',
        '',
    ].join('\n');
    fs.writeFileSync(runMdPath, runMdBody);

    if (writeExperimentLog && fs.existsSync(EXP_LOG_PATH)) {
        fs.appendFileSync(
            EXP_LOG_PATH,
            `| [${runId}](runs/${runId}.md) | ${meta.created_at.slice(0, 16)} | \`${meta.imagePath}\` | \`${vlm.modelLabel}\` | ${final.audit.footprint}x${final.audit.levelsCount} | ${final.audit.totalBlocks} | ${roundHistory.length} (R${final.round}) | ${final.audit.valid ? 'PASS' : 'FAIL'} | [compare](${relCompare}) | P11(voxel) grade=${final.refineReport.scores.overall}/10 ${planRes.plan.name} (${matSummary}) |\n`
        );
    }

    const summary = `Run ${runId} (P11 voxel): generated "${final.compiled.taskId}" (${final.audit.footprint}, ${final.audit.levelsCount} levels, ${final.audit.totalBlocks} blocks, selected R${final.round}/${roundHistory.length}, grade=${final.refineReport.scores.overall}/10, audit=${final.audit.valid ? 'PASS' : 'FAIL'}). Saved to ${path.relative(REPO_ROOT, taskPath)}.`;
    emit('done', summary, {
        runNumber: runNum,
        runDir: path.relative(REPO_ROOT, runDir),
        taskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath: path.relative(REPO_ROOT, consoleLogPath),
        runMdPath: path.relative(REPO_ROOT, runMdPath),
        taskId: final.compiled.taskId,
        selectedRound: final.round,
        gradeOverall: final.refineReport.scores.overall,
        summary,
    });

    return {
        runNumber: runNum,
        runDir,
        taskPath,
        relTaskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath,
        runMdPath,
        taskId: final.compiled.taskId,
        taskData: final.compiled.taskData,
        audit: final.audit,
        gradeReport: final.refineReport,
        selectedRound: final.round,
        roundHistory,
        plan: planRes.plan,
        meta,
        summary,
        renderPaths: final.stripRes.paths,
    };
}
