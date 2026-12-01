/**
 * Middleman Architect Agent Orchestrator:
 * [Image] -> [Block Catalog Lookup] -> [VLM Spec Synthesis] -> [Compile + Support Audit]
 *   -> [Offline Minecraft-Textured Render] -> [1-2 Round VLM Self-Critique]
 *   -> [Receipts + Mindcraft Construction Task JSON]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createCanvas, loadImage } from 'canvas';
import { loadBlockCatalog, loadCorePaletteText, extractImagePaletteMatches } from './palette_lookup.js';
import { validateAndNormalizeSpec } from './spec_schema.js';
import { compileSpecToBlueprint } from './compiler.js';
import { auditBlueprint, auditFunctionalCoherence } from './auditor.js';
import { renderBlueprintSuite } from './renderer.js';
import { ArchitectVLMClient, parseJsonResponse } from './vlm_client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const EXP_ROOT = path.join(REPO_ROOT, 'experiments/proxy-building-generation');
const RUNS_DIR = path.join(EXP_ROOT, 'runs');
const EXP_LOG_PATH = path.join(EXP_ROOT, 'EXPERIMENTS_LOG.md');

async function loadImageAsJpegBuffer(imagePath, maxSide = 1024) {
    let input;
    if (/^https?:\/\//i.test(imagePath)) {
        const res = await fetch(imagePath);
        if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
        input = Buffer.from(await res.arrayBuffer());
    } else {
        let abs = path.isAbsolute(imagePath) ? imagePath : path.resolve(REPO_ROOT, imagePath);
        if (!fs.existsSync(abs)) {
            const expFallback = path.resolve(EXP_ROOT, imagePath);
            if (fs.existsSync(expFallback)) abs = expFallback;
        }
        if (!fs.existsSync(abs)) {
            throw new Error(`Image not found: "${imagePath}" (resolved to ${abs})`);
        }
        input = fs.readFileSync(abs);
    }
    const img = await loadImage(input);
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

export function getNextRunNumber(runsDir = RUNS_DIR) {
    if (!fs.existsSync(runsDir)) return 1;
    let maxNum = 0;
    for (const entry of fs.readdirSync(runsDir)) {
        const m = entry.match(/^(\d+)(?:\.md|\.console\.log)?$/);
        if (m) {
            const n = Number.parseInt(m[1], 10);
            if (Number.isFinite(n) && n > maxNum) maxNum = n;
        }
    }
    return maxNum + 1;
}

function buildArchitecturalThinkingPrompt(corePalette, imageCandidatesText) {
    return [
        'You are the Mindcraft Lead Architectural Planner.',
        'Before writing ANY JSON, inspect the reference photo carefully and reason through the building\'s spatial logic, functional purpose, and unseen 3D geometry so nothing is guessed blindly.',
        '',
        'Write a concise, structured architectural analysis covering these 5 sections:',
        '',
        '### 1. TRUE SCALE & STORY COUNT',
        '- Estimate the real block dimensions from visible block textures, doors (2 blocks tall), and windows: main `width`, `depth`, `wall_height`, and tower heights.',
        '- Is this a 1-story or 2-story building? If there is an elevated arched entrance above stairs OR a balcony with a doorway onto it, compute how tall `wall_height` must be so both floors and arches fit cleanly without squishing (e.g. `steps=3` + `arch height=5..6` requires `wall_height >= 9..10`, not 5!).',
        '',
        '### 2. PURPOSE & CIRCULATION LOGIC ("Does every feature make sense?")',
        '- **Stairs:** Where are there stairs? What is their purpose — what doorway or terrace do they lead up to? Check the vertical math: if `stairs_approach.steps = N` occupies `y = 0 .. N-1`, then the doorway MUST start at `y_from = N` (NEVER `y_from = 0`, or the stairs will bury the door!).',
        '- **Doors:** List every door visible or functionally required (main entrance at top of stairs, upper balcony access door, tower rooftop door). Confirm no door is buried behind stairs or blocked by a volume.',
        '- **Balconies / Forebuildings / Wings:** If there is a balcony, terrace, or protruding forebuilding, what level is it on? How many blocks does it protrude past the main wall? Write the exact subtraction math: `protrusion = (vol.z + vol.depth) - main.depth` (must be >= 2-3 blocks for a real walkable balcony/forebuilding, NOT 1 block!). Where is the doorway that lets someone walk out onto that balcony?',
        '',
        '### 3. EXACT 3D VOLUME LAYOUT & MATH',
        '- List `(x, y, z, width, depth, height)` for the main keep/hall and each `volumes[]` entry (towers, forebuilding, wings).',
        '- Verify protrusion math, corbel overhang (`corbel_overhang: 1` if battlements flare outward), and zero overlaps blocking windows or doors.',
        '',
        '### 4. MATERIALS, COLOR PROFILES & HARDWARE',
        '- Match exact block IDs from the `color_profile` candidates below.',
        '- Identify wood species carefully (`spruce` #735531 medium milk-chocolate + solid iron-banded medieval door with no windows vs `oak` #a2834f light golden-tan + 2x2 windowed door vs `dark_oak` #432b14 very dark espresso).',
        '- Note whether masonry is clean (`stone_bricks`) or genuinely mossy; note window types (`iron_bars` vs `glass_pane`).',
        '',
        '### 5. UNSEEN 3D PREDICTION (INTERIOR & BACK/SIDES)',
        '- Predict interior `floor.levels` (e.g. `[0, 5]` for 2-story) and coherent back/side windows & parapets without inventing unnecessary extra doors.',
        '',
        corePalette,
        '',
        imageCandidatesText,
    ].join('\n');
}

function buildArchitectSystemPrompt(corePalette, imageCandidatesText) {
    return [
        'You are the Mindcraft Master Blueprint Architect.',
        'Your job is to inspect ONE reference image of ANY Minecraft or real-world building (cottages, castles, keeps, towers, villas, halls, shops, temples) and produce a compositional Architectural Spec JSON v2 that:',
        '1. FAITHFULLY REPLICATES the visible front facade at TRUE SCALE: proportions, story count, wings/towers/forebuildings, exact wall materials, arches, windows, doors, exterior staircases, roofs/parapets, and props.',
        '2. COHERENTLY REIMAGINES the unseen sides (west, east) and back (north) in the exact same architectural theme, color palette, and structure so it reads cleanly from 360 degrees.',
        '',
        'COORDINATE & ORIENTATION CONVENTIONS:',
        '- Main footprint spans x = 0..width-1 (west->east), z = 0..depth-1 (north->south), y = 0..wall_height-1.',
        '- SOUTH (z = depth-1) IS THE FRONT FACADE shown in the photo. Looking at the front: x=0 is LEFT, x=width-1 is RIGHT.',
        '- NORTH (z = 0) is the BACK. WEST (x = 0) is LEFT side. EAST (x = width-1) is RIGHT side.',
        '- TRUE SCALE & PROPORTIONS: Estimate actual block width, depth, wall_height, story count, and tower heights directly from the photo (up to width=44, depth=36, wall_height=24). NEVER shrink a large multi-story or multi-part building (e.g. a ~30-wide castle) down to a 13-wide hut!',
        '- MULTI-VOLUME COMPOSITION ("volumes"): For buildings with multiple sections (towers, protruding front forebuildings/annexes, upper stories, wings, balconies), define each section in `volumes[]` with its own `(x, y, z, width, depth, height)`, `floor_levels`, and `top` roof/parapet config. Keep the main hall/keep as the base `dimensions`.',
        '- BATTLEMENTS & TERRACES: For castles, keeps, or flat roofs surrounded by stone parapets, set `roof.style` (or `volume.top.style`) to `"crenellated"` or `"terrace"` with `parapet_material`, `terrace_material` (placed recessed INSIDE the parapet, never protruding through exterior walls!), and `corbel_material` + `corbel_overhang: 1` when overhanging stair machicolations/crowns are visible.',
        '- FAITHFUL MATERIALS (NO INVENTED MOSS): Match the exact materials visible in the photo using the `color_profile` candidates below. Do NOT add `mossy_stone_bricks`, `mossy_cobblestone`, or roof `overgrowth` unless green moss/foliage is visibly growing on those walls/roofs in the photo!',
        '- WOOD & DOOR IDENTIFICATION: Check the `color_profile` and door hardware descriptions carefully: `spruce` (#735531) is medium milk-chocolate brown (`spruce_door` = solid vertical planks with iron bands, no windows), `oak` (#a2834f) is lighter golden-tan (`oak_door` = 2x2 top window grid), `dark_oak` (#432b14) is very dark espresso. Remember top-lit horizontal wood surfaces appear ~15% brighter than side walls.',
        '- ARCHED / RECESSED ENTRANCES & STAIRCASES: When a doorway sits inside a recessed pointed or rounded arch above exterior steps, set `arch: "pointed"` (or `"rounded"`), `recess: 1`, `recess_material`, `door_width` (e.g. `2`), and `stairs_approach: { steps, material, base_material, width }`.',
        '- OPENINGS & DOORS: Target openings on sub-volumes using `"volume": "<volume_id>"`. Never stack an open `fill: "air"` doorway directly on top of a closed door, and do not invent extra back doors unless clearly appropriate.',
        '- NEVER use `black_concrete` or dark wool for openings! Use `fill: "air"` for open doorways, `black_stained_glass_pane` / `gray_stained_glass_pane` / `glass_pane` / `iron_bars` for windows.',
        '- SHADOW VS MATERIAL COLOR: Cool blue-grey shading under eaves is shadow, not blue terracotta.',
        '- EXTERIOR SHELTERS / AWNINGS: When a building has a protruding wooden front porch canopy or scalloped eave fringe (posts + alternating trapdoors/slabs), model it in `awnings[]` (1 block outside the wall) rather than replacing structural stone walls.',
        '- LIGHTING PROPS: Use `kind: "torch"` with `support_block: null` for upright rooftop/wall torches. Use `kind: "lantern"` with `support_block` ONLY when a lantern genuinely hangs beneath a fence/eave.',
        '- ONLY use exact block IDs from the Minecraft 1.21.4 catalogs below (no "minecraft:" prefix).',
        '',
        corePalette,
        '',
        imageCandidatesText,
        '',
        'OUTPUT SCHEMA v2 (return ONLY valid JSON; adapt ALL dimensions, volumes, materials, and openings strictly to the photo):',
        '{',
        '  "meta": {',
        '    "name": "short_snake_case_name",',
        '    "theme_summary": "1-sentence style summary",',
        '    "front_observations": "Exact observed scale, materials, volumes, openings, roof/parapet, and props",',
        '    "back_reimagination": "How unseen north/west/east sides match the front"',
        '  },',
        '  "dimensions": { "width": 16, "depth": 10, "wall_height": 6, "roof_height": 4 },',
        '  "seed": 42,',
        '  "palettes": {',
        '    "wall_primary": [{ "block": "<exact_block_id>", "weight": 80 }, { "block": "<subtle_variant>", "weight": 20 }]',
        '  },',
        '  "floor": { "enabled": true, "material": "<interior_floor_block>", "levels": [0] },',
        '  "walls": {',
        '    "bands": [{ "y_from": 0, "y_to": 5, "material": "wall_primary" }],',
        '    "corners": null,',
        '    "trim": []',
        '  },',
        '  "roof": {',
        '    "style": "gable | hip | flat | shed | terrace | crenellated | pyramid | none",',
        '    "ridge_axis": "x", "overhang": 1,',
        '    "slope_material": "<stairs_or_palette>", "fill_material": "<solid_block>",',
        '    "ridge_material": null, "ridge_pattern": "solid", "gable_fill": "wall_primary", "eaves_trim": null,',
        '    "terrace_material": "<optional_recessed_terrace_floor>", "parapet_material": "<optional_parapet>",',
        '    "parapet_height": 1, "crenellation_material": "<optional_merlons>", "crenellation_style": "alternating",',
        '    "corbel_material": "<optional_overhanging_stairs>", "corbel_overhang": 0',
        '  },',
        '  "volumes": [',
        '    {',
        '      "id": "optional_wing_or_tower",',
        '      "x": 0, "y": 0, "z": 0, "width": 6, "depth": 6, "height": 10,',
        '      "hollow": true, "wall_material": "wall_primary",',
        '      "floor_material": "<optional_floor>", "floor_levels": [0],',
        '      "top": { "style": "crenellated | gable | flat | pyramid | none", "parapet_material": "wall_primary", "terrace_material": "<floor>", "corbel_material": "<stairs>", "corbel_overhang": 1 }',
        '    }',
        '  ],',
        '  "openings": [',
        '    { "type": "door", "side": "south", "volume": null, "x_offset": 6, "y_from": 0, "width": 2, "height": 3, "arch": "none | pointed | rounded", "recess": 0, "recess_material": null, "door_width": null, "fill": "air", "step": null, "stairs_approach": null },',
        '    { "type": "window", "side": "south", "volume": null, "x_offset": 2, "y_from": 1, "width": 2, "height": 2, "fill": "glass_pane", "frame": null, "sill": null }',
        '  ],',
        '  "awnings": [],',
        '  "chimneys": [],',
        '  "overgrowth": [],',
        '  "props": [',
        '    { "kind": "torch | lantern | bush | barrel | chest", "x": 0, "y": 0, "z": 10, "width": 1, "height": 1, "depth": 1, "block": "torch", "support_block": null }',
        '  ],',
        '  "cell_overrides": []',
        '}',
    ].join('\n');
}

function buildCritiqueSystemPrompt(corePalette, imageCandidatesText) {
    return [
        'You are the Mindcraft Master Blueprint Critic & Architect.',
        'You are viewing a 4-panel comparison image:',
        '- Panel 1: ORIGINAL REFERENCE PHOTO',
        '- Panel 2: MINECRAFT FRONT (SOUTH) — rendered with real Minecraft 1.21.4 block textures',
        '- Panel 3: MINECRAFT 3D ISO — isometric view showing 3D volumes, roof/parapet, depth, and props',
        '- Panel 4: MINECRAFT BACK (NORTH) — the reimagined rear facade',
        '',
        'Compare Panel 2 (Rendered Front) carefully against Panel 1 (Reference Photo), AND inspect Panels 3 & 4 for 3D coherence AND functional architectural logic.',
        'Check:',
        '1. Overall scale, story count, silhouette & multi-volume composition: Are widths, wall heights, towers, wings, protruding forebuildings/balconies, and roof/parapet geometry true to Panel 1?',
        '2. Purpose & circulation sanity: Do exterior stairs actually lead up into a visible, unobstructed doorway (`y_from >= stairs_approach.steps`)? Does every protruding balcony/forebuilding protrude 2-3+ blocks (not 1 block) AND have an upper access doorway leading onto it? Are 2-story builds tall enough with `floor.levels` for Level 2?',
        '3. Exact material & wood-tone accuracy: Does the masonry match Panel 1 without inventing moss (`mossy_stone_bricks`) when none is visible? Did you distinguish `spruce` vs `oak` vs `dark_oak` properly?',
        '4. Recessed/arched entrances and windows: Are arches (`pointed`/`rounded`), `recess`, window counts/heights, and door styles accurate with zero stacked or stray back doors?',
        '5. Parapets/crenellations vs pitched roofs & props: If Panel 1 has a stone crenellated parapet around a recessed wooden terrace, confirm the wood floor stays recessed INSIDE the stone parapet (`terrace`/`crenellated` top) and NEVER protrudes through the exterior stone facade. Upright torches use `kind: "torch"` (`support_block: null`).',
        '',
        corePalette,
        '',
        imageCandidatesText,
        '',
        'Reply with ONLY valid JSON:',
        '{',
        '  "approved": true or false,',
        '  "critique": "Specific differences found between Panel 2 and Panel 1, plus any 3D/back improvements",',
        '  "spec": { ...COMPLETE updated Architectural Spec JSON v2 (same schema as before)... }',
        '}',
        'Set "approved": true ONLY if Panel 2 closely matches Panel 1 in scale, silhouette, volumes, palette, openings, and props AND Panels 3-4 look great.',
    ].join('\n');
}

function appendExperimentsLog(row) {
    if (!fs.existsSync(EXP_LOG_PATH)) return;
    fs.appendFileSync(EXP_LOG_PATH, row + '\n');
}

export async function generateBlueprintFromImage({
    imagePath,
    profilePath = './profiles/muse1.json',
    rounds = 2,
    origin = [0, -60, 0],
    agentCount = 2,
    name = null,
    runNumber = null,
    enableThinking = true,
    onProgress = null,
} = {}) {
    const totalRounds = Math.max(1, Math.min(3, Math.floor(Number(rounds) || 2)));
    const parsedRun = Number.parseInt(runNumber, 10);
    const runNum = Number.isFinite(parsedRun) && parsedRun > 0 ? parsedRun : getNextRunNumber(RUNS_DIR);
    const runId = String(runNum);
    const runDir = path.join(RUNS_DIR, runId);
    const consoleLogPath = path.join(RUNS_DIR, `${runId}.console.log`);
    const runMdPath = path.join(RUNS_DIR, `${runId}.md`);
    fs.mkdirSync(runDir, { recursive: true });
    fs.appendFileSync(consoleLogPath, `=== ARCHITECT RUN ${runId} (${new Date().toISOString()}) ===\n`);

    const emit = (stage, message, extra = {}) => {
        const line = `[${new Date().toISOString()}] [${stage}] ${message}`;
        try {
            fs.appendFileSync(consoleLogPath, line + '\n');
        } catch { /* ignore log write errors */ }
        if (typeof onProgress === 'function') {
            onProgress({ stage, message, runNumber: runNum, ...extra });
        }
    };

    emit('init', `Starting Architect run ${runId} for ${imagePath} (rounds=${totalRounds})`);

    const absProfile = path.isAbsolute(profilePath) ? profilePath : path.resolve(REPO_ROOT, profilePath);
    const vlm = new ArchitectVLMClient(absProfile);
    const catalog = loadBlockCatalog();
    const corePalette = loadCorePaletteText();
    const refBuffer = await loadImageAsJpegBuffer(imagePath, 1024);

    emit('palette', 'Extracting image color clusters and matching 1.21.4 block descriptors...');
    const paletteResult = await extractImagePaletteMatches(refBuffer, catalog, { maxMatches: 48 });
    fs.writeFileSync(path.join(runDir, 'palette_candidates.json'), JSON.stringify({
        clusters: paletteResult.clusters,
        matches: paletteResult.matches.map((m) => ({
            id: m.id,
            hex: m.hex,
            color_profile: m.color_profile?.label || null,
            shape: m.shape,
            roughness: m.roughness,
            score: m.score,
        })),
    }, null, 2));

    let thinkingText = '';
    const thinkingPath = path.join(runDir, 'thinking.md');
    if (enableThinking) {
        emit('think', `Calling ${vlm.modelLabel} (Stage 0 architectural reasoning)...`);
        const thinkSys = buildArchitecturalThinkingPrompt(corePalette, paletteResult.promptText);
        const thinkUser = `Inspect ${path.basename(imagePath)} and write the 5-section architectural reasoning plan before JSON generation.`;
        const thinkRes = await vlm.sendVisionPrompt({
            systemPrompt: thinkSys,
            userText: thinkUser,
            imageBuffers: [refBuffer],
            maxTokens: 2500,
            temperature: 0.2,
        });
        thinkingText = String(thinkRes.text || '').trim();
        fs.writeFileSync(thinkingPath, thinkingText);
        emit('think_done', `Stage 0 architectural reasoning complete (${thinkingText.length} chars).`);
    }

    const round1Sys = buildArchitectSystemPrompt(corePalette, paletteResult.promptText);
    const round1User = [
        `Design the complete 3D Minecraft Architectural Spec JSON v2 for this reference image (${path.basename(imagePath)}).`,
        thinkingText
            ? `ARCHITECTURAL THINKING & SPATIAL PLAN (follow your verified scale, protrusion math, stairs-to-door elevation y_from >= steps, balcony access doors, and materials):\n\n${thinkingText}`
            : 'Inspect every layer from ground to roof peak, verify stairs lead to unobstructed doors, balconies have >=2-3 block protrusion + Level 2 access, and design coherent 3D sides/back.',
        'Return ONLY the Architectural Spec JSON.',
    ].join('\n\n');

    fs.writeFileSync(path.join(runDir, 'prompt_r1.txt'), `${round1Sys}\n\n--- USER ---\n${round1User}`);
    emit('vlm_r1', `Calling ${vlm.modelLabel} (Round 1 synthesis)...`);

    let rawR1;
    let parsedR1;
    for (let attempt = 1; attempt <= 2; attempt++) {
        const res = await vlm.sendVisionPrompt({
            systemPrompt: round1Sys,
            userText: attempt === 1 ? round1User : `${round1User}\nCRITICAL: Reply with a single valid JSON object ONLY.`,
            imageBuffers: [refBuffer],
            maxTokens: 8192,
            temperature: 0.2,
        });
        rawR1 = res.text;
        try {
            parsedR1 = parseJsonResponse(rawR1);
            break;
        } catch (err) {
            if (attempt === 2) throw new Error(`Round 1 JSON parse failed after 2 attempts: ${err.message}`);
        }
    }
    fs.writeFileSync(path.join(runDir, 'raw_r1.txt'), rawR1);

    let { spec: currentSpec, warnings } = validateAndNormalizeSpec(parsedR1, catalog);
    fs.writeFileSync(path.join(runDir, 'spec_r1.json'), JSON.stringify({ spec: currentSpec, warnings }, null, 2));

    let compiled = compileSpecToBlueprint(currentSpec, {
        origin,
        agentCount,
        taskId: name || currentSpec.meta?.name || runId,
    });
    let audit = auditBlueprint(compiled.blueprint, { autoRepair: true });
    let functionalAudit = auditFunctionalCoherence(currentSpec, compiled.blueprint, warnings, compiled.bounds);
    let renderRes = await renderBlueprintSuite(compiled.blueprint, refBuffer, runDir, 'render_r1');
    emit('render_r1', `Round 1 compiled (${audit.footprint}, ${audit.levelsCount} levels, ${audit.totalBlocks} blocks, valid=${audit.valid}, coherence=${functionalAudit.criticalCount}C/${functionalAudit.warningCount}W).`);

    let finalRound = 1;
    let critiqueNotes = [];

    for (let r = 2; r <= totalRounds; r++) {
        emit(`critique_r${r}`, `Calling ${vlm.modelLabel} for Round ${r} visual self-critique...`);
        const critSys = buildCritiqueSystemPrompt(corePalette, paletteResult.promptText);
        const coherenceSummary = functionalAudit.issues.length > 0
            ? `FUNCTIONAL COHERENCE AUDIT (MUST FIX all CRITICAL & WARNING issues):\n${functionalAudit.issues.map((i) => `- [${i.severity}] (${i.code}) ${i.message}`).join('\n')}`
            : 'FUNCTIONAL COHERENCE AUDIT: PASS (0 spatial/functional issues).';
        const critUser = [
            `This is Round ${r - 1} render vs the reference photo.`,
            `Current Blueprint Stats: footprint=${audit.footprint}, levels=${audit.levelsCount}, blocks=${audit.totalBlocks}, audit_valid=${audit.valid}, repairs=${JSON.stringify(audit.repairs)}.`,
            coherenceSummary,
            `Current Architectural Spec JSON:\n${JSON.stringify(currentSpec, null, 2)}`,
            'Critique Panel 2 (Rendered Front) against Panel 1 (Reference Photo) and Panel 3/4 (3D Iso & Back). Fix all functional coherence issues and any visual/scale/material mismatches, and return the JSON response.',
        ].join('\n\n');

        fs.writeFileSync(path.join(runDir, `prompt_r${r}.txt`), `${critSys}\n\n--- USER ---\n${critUser}`);
        const res = await vlm.sendVisionPrompt({
            systemPrompt: critSys,
            userText: critUser,
            imageBuffers: [renderRes.compareBuffer],
            maxTokens: 8192,
            temperature: 0.2,
        });
        fs.writeFileSync(path.join(runDir, `raw_r${r}.txt`), res.text);

        let critObj;
        try {
            critObj = parseJsonResponse(res.text);
        } catch (err) {
            critiqueNotes.push(`Round ${r} JSON parse failed (${err.message}); keeping Round ${r - 1} spec.`);
            break;
        }

        const critiqueText = String(critObj.critique || '').trim();
        critiqueNotes.push(`Round ${r}: ${critiqueText}`);

        if (critObj.spec && typeof critObj.spec === 'object') {
            const norm = validateAndNormalizeSpec(critObj.spec, catalog);
            currentSpec = norm.spec;
            fs.writeFileSync(path.join(runDir, `spec_r${r}.json`), JSON.stringify({ spec: currentSpec, warnings: norm.warnings, critique: critiqueText }, null, 2));

            compiled = compileSpecToBlueprint(currentSpec, {
                origin,
                agentCount,
                taskId: name || currentSpec.meta?.name || runId,
            });
            audit = auditBlueprint(compiled.blueprint, { autoRepair: true });
            functionalAudit = auditFunctionalCoherence(currentSpec, compiled.blueprint, norm.warnings, compiled.bounds);
            renderRes = await renderBlueprintSuite(compiled.blueprint, refBuffer, runDir, `render_r${r}`);
            finalRound = r;
            emit(`render_r${r}`, `Round ${r} updated (${audit.footprint}, ${audit.levelsCount} levels, ${audit.totalBlocks} blocks, coherence=${functionalAudit.criticalCount}C/${functionalAudit.warningCount}W).`);
        }

        if (critObj.approved === true && audit.valid && functionalAudit.ok && functionalAudit.warningCount === 0) {
            emit('approved', `Architect approved design at Round ${r}.`);
            break;
        }
    }

    // Re-sync initial_inventory after final audit repairs
    compiled.taskData.blueprint = compiled.blueprint;
    const taskPath = path.join(runDir, 'blueprint_task.json');
    fs.writeFileSync(taskPath, JSON.stringify(compiled.taskFileObject, null, 2));
    fs.writeFileSync(path.join(runDir, 'audit_report.json'), JSON.stringify({ ...audit, functional: functionalAudit }, null, 2));

    const meta = {
        runNumber: runNum,
        runId,
        created_at: new Date().toISOString(),
        imagePath,
        profilePath,
        model: vlm.modelLabel,
        origin,
        agentCount,
        roundsExecuted: finalRound,
        taskId: compiled.taskId,
        taskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath: path.relative(REPO_ROOT, consoleLogPath),
        runMdPath: path.relative(REPO_ROOT, runMdPath),
        thinkingPath: enableThinking ? path.relative(REPO_ROOT, thinkingPath) : null,
        bounds: compiled.bounds,
        audit,
        functionalAudit,
        critiqueNotes,
        specMeta: currentSpec.meta,
    };
    fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(meta, null, 2));

    const relCompare = path.relative(EXP_ROOT, renderRes.paths.compare);
    const matSummary = Object.keys(compiled.blueprint.materials).slice(0, 6).join(', ');
    const runDate = meta.created_at.slice(0, 10);
    const runMdBody = [
        `# Run ${runId} — ${runDate}`,
        `Strategy: (pending label — check STRATEGIES.md)`,
        `Image: \`${imagePath}\` | Site: \`[${origin.join(', ')}]\` | Model: \`${vlm.modelLabel}\``,
        `Run command: \`node src/architect/cli.js --image ${imagePath} --profile ${profilePath} --rounds ${totalRounds} --origin ${origin.join(',')} --run ${runId}\``,
        `Receipts: \`runs/${runId}/\` | Console: \`runs/${runId}.console.log\``,
        '',
        '## Score',
        '```text',
        `Architect (${finalRound} round(s)): ${compiled.taskId} | ${audit.footprint}, ${audit.levelsCount} levels, ${audit.totalBlocks} blocks | audit=${audit.valid ? 'PASS' : 'FAIL'}`,
        `Materials: ${Object.entries(compiled.blueprint.materials).map(([k, v]) => `${k}: ${v}`).join(', ')}`,
        'Live build: pending (run run_logged.mjs or !generateBlueprint in-game, then score with analyze_runs.py)',
        '```',
        '',
        '## Preview & Notes',
        `- Compare render: [${path.basename(renderRes.paths.compare)}](./${runId}/${path.basename(renderRes.paths.compare)})`,
        ...(enableThinking ? [`- Thinking log: [thinking.md](./${runId}/thinking.md)`] : []),
        `- Functional coherence: ${functionalAudit.criticalCount} critical, ${functionalAudit.warningCount} warning`,
        `- Theme: ${currentSpec.meta?.theme_summary || ''}`,
        ...(critiqueNotes.length ? critiqueNotes.map((c) => `- ${c}`) : ['- Single round (no critique notes).']),
        '',
        '## Verdict: OFFLINE ' + (audit.valid ? 'PASS' : 'FAIL') + ' (live build pending)',
        '',
        '## Observation',
        '- (Add mechanism-level observation after inspecting render / live build)',
        '',
        '## Next: (update after evaluation)',
        '',
    ].join('\n');
    fs.writeFileSync(runMdPath, runMdBody);

    appendExperimentsLog(
        `| [${runId}](runs/${runId}.md) | ${meta.created_at.slice(0, 16)} | \`${imagePath}\` | \`${vlm.modelLabel}\` | ${audit.footprint}x${audit.levelsCount} | ${audit.totalBlocks} | ${finalRound} | ${audit.valid ? 'PASS' : 'FAIL'} | [compare](${relCompare}) | ${currentSpec.meta?.name || ''} (${matSummary}) |`
    );

    const summary = `Run ${runId}: generated "${compiled.taskId}" (${audit.footprint}, ${audit.levelsCount} levels, ${audit.totalBlocks} blocks, ${finalRound} round(s), audit=${audit.valid ? 'PASS' : 'FAIL'}). Saved to ${path.relative(REPO_ROOT, taskPath)}.`;
    emit('done', summary, {
        runNumber: runNum,
        runDir: path.relative(REPO_ROOT, runDir),
        taskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath: path.relative(REPO_ROOT, consoleLogPath),
        runMdPath: path.relative(REPO_ROOT, runMdPath),
        taskId: compiled.taskId,
        summary,
    });

    return {
        runNumber: runNum,
        runDir,
        taskPath,
        relTaskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath,
        runMdPath,
        taskId: compiled.taskId,
        taskData: compiled.taskData,
        audit,
        meta,
        summary,
        renderPaths: renderRes.paths,
    };
}
