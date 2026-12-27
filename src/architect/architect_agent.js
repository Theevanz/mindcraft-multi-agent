/**
 * P9 Multi-Agent Chained Middleman Architect Orchestrator:
 * [Reference Image]
 *   -> [Stage 0: Deterministic Preprocess: Tight Foreground Crop + Measurement Grid + Zone-Aware Rich Block Catalog]
 *   -> [Stage 1: Sequential 4-Specialist Chain]
 *        1a. Agent 1 (Outliner) -> extract_dimensions_v1.json
 *        1b. Greybox Outline Gate (Compile + Top-Down/Iso Render + Gate Check -> up to 1 outline revision) -> extract_dimensions.json
 *        1c. Agent 2 (Visual Features Mapper, pinned to locked outline) -> extract_features.json
 *        1d. Agent 3 (Faithful Blocks & Smart Block Plays, pinned to features) -> extract_blocks.json
 *        1e. Agent 4 (Coherent Interior Designer, pinned to shell + doors + palette) -> extract_interior.json
 *   -> [Stage 2: Blueprint + 6-Panel Floor-Plan Mockup + Photo-First Grader Loop (up to 5x revisions w/ early-exit)]
 *   -> [Final Best Verified Blueprint JSON + Per-Agent Receipts + Run Log]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadBlockCatalog, extractRichZonePalette, extractMultiViewRichPalette } from './palette_lookup.js';
import { prepareMultiViewReferences, compareFrontSilhouettes, compareMultiViewSilhouettes } from './image_prep.js';
import { validateAndNormalizeSpec } from './spec_schema.js';
import { compileSpecToBlueprint } from './compiler.js';
import { auditBlueprint, auditFunctionalCoherence } from './auditor.js';
import { renderBlueprintSuite, renderOutlineGateSuite } from './renderer.js';
import { ArchitectVLMClient } from './vlm_client.js';
import {
    runDimensionsAgent,
    buildGreyboxSpecFromOutline,
    runOutlineGateAgent,
} from './agents/dimensions_agent.js';
import { runFeaturesAgent } from './agents/features_agent.js';
import { runBlocksAgent } from './agents/blocks_agent.js';
import { runInteriorAgent } from './agents/interior_agent.js';
import { runBlueprintInitialAgent, runBlueprintRevisionAgent } from './agents/blueprint_agent.js';
import { runGraderAgent } from './agents/grader_agent.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const EXP_ROOT = path.join(REPO_ROOT, 'experiments/proxy-building-generation');
const RUNS_DIR = path.join(EXP_ROOT, 'runs');
const EXP_LOG_PATH = path.join(EXP_ROOT, 'EXPERIMENTS_LOG.md');

export const STRATEGY_ID = 'P10.1 — Multi-View 360° Two-Layer (Structural Shell + Decorative Helper Playbook) Architect';
export const MAX_TOTAL_ROUNDS = 6; // Round 1 initial + up to 5 revision loops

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

function appendExperimentsLog(row) {
    if (!fs.existsSync(EXP_LOG_PATH)) return;
    fs.appendFileSync(EXP_LOG_PATH, row + '\n');
}

function isBetterCandidate(next, best) {
    if (!best) return true;
    if (next.audit.valid !== best.audit.valid) return next.audit.valid;
    if (next.functionalAudit.criticalCount !== best.functionalAudit.criticalCount) {
        return next.functionalAudit.criticalCount < best.functionalAudit.criticalCount;
    }
    if (next.gradeReport.pass !== best.gradeReport.pass) return next.gradeReport.pass;
    if (next.gradeReport.scores.overall !== best.gradeReport.scores.overall) {
        return next.gradeReport.scores.overall > best.gradeReport.scores.overall;
    }
    if (next.functionalAudit.warningCount !== best.functionalAudit.warningCount) {
        return next.functionalAudit.warningCount < best.functionalAudit.warningCount;
    }
    return next.round >= best.round;
}

export async function generateBlueprintFromImage({
    imagePath,
    profilePath = './profiles/muse1.json',
    rounds = 6,
    maxRevisions = null,
    origin = [0, -60, 0],
    agentCount = 2,
    name = null,
    runNumber = null,
    runsDir = RUNS_DIR,
    writeExperimentLog = true,
    vlmClient = null,
    onProgress = null,
} = {}) {
    const requestedTotal = maxRevisions !== null && maxRevisions !== undefined
        ? Math.floor(Number(maxRevisions)) + 1
        : Math.floor(Number(rounds) || MAX_TOTAL_ROUNDS);
    const totalRounds = Math.max(1, Math.min(MAX_TOTAL_ROUNDS, requestedTotal));
    const parsedRun = Number.parseInt(runNumber, 10);
    const runNum = Number.isFinite(parsedRun) && parsedRun > 0 ? parsedRun : getNextRunNumber(runsDir);
    const runId = String(runNum);
    const runDir = path.join(runsDir, runId);
    const consoleLogPath = path.join(runsDir, `${runId}.console.log`);
    const runMdPath = path.join(runsDir, `${runId}.md`);
    fs.mkdirSync(runDir, { recursive: true });
    fs.appendFileSync(consoleLogPath, `=== ARCHITECT RUN ${runId} [${STRATEGY_ID}] (${new Date().toISOString()}) ===\n`);

    const emit = (stage, message, extra = {}) => {
        const line = `[${new Date().toISOString()}] [${stage}] ${message}`;
        try {
            fs.appendFileSync(consoleLogPath, line + '\n');
        } catch { /* ignore log write errors */ }
        if (typeof onProgress === 'function') {
            onProgress({ stage, message, runNumber: runNum, ...extra });
        }
    };

    const imageName = typeof imagePath === 'string' ? path.basename(imagePath) : 'reference.png';
    emit('init', `Starting P10 Architect run ${runId} for ${imagePath} at origin [${origin.join(', ')}] (maxRounds=${totalRounds}, maxRevisions=${totalRounds - 1})`);

    const absProfile = path.isAbsolute(profilePath) ? profilePath : path.resolve(REPO_ROOT, profilePath);
    const vlm = vlmClient || new ArchitectVLMClient(absProfile);
    const catalog = loadBlockCatalog();

    // --- Stage 0: Deterministic Image Prep + Zone-Aware Rich Block Catalog ---
    emit('prep', 'Preprocessing reference input (multi-view discovery / foreground crop + measurement grids + zone-aware palette)...');
    const prep = await prepareMultiViewReferences(imagePath, { maxSide: 1024 });
    const isMultiView = prep.mode === 'multiview';
    fs.writeFileSync(path.join(runDir, 'ref_cropped.jpg'), prep.croppedBuffer);
    fs.writeFileSync(path.join(runDir, 'ref_grid.jpg'), prep.gridBuffer);
    if (prep.rooflineBuffer) {
        fs.writeFileSync(path.join(runDir, 'ref_roofline_zoom.jpg'), prep.rooflineBuffer);
    }

    const multiViewRefs = isMultiView
        ? Object.fromEntries(Object.entries(prep.views).map(([k, v]) => [k, v.croppedBuffer]))
        : null;
    if (isMultiView) {
        for (const [viewKey, viewPrep] of Object.entries(prep.views)) {
            fs.writeFileSync(path.join(runDir, `ref_${viewKey}_cropped.jpg`), viewPrep.croppedBuffer);
        }
        if (prep.orthoGridSheetBuffer) {
            fs.writeFileSync(path.join(runDir, 'ref_ortho_grids.jpg'), prep.orthoGridSheetBuffer);
        }
        if (prep.allViewsSheetBuffer) {
            fs.writeFileSync(path.join(runDir, 'ref_multiview_sheet.jpg'), prep.allViewsSheetBuffer);
        }
    }

    const richPalette = isMultiView
        ? await extractMultiViewRichPalette(Object.values(prep.views).map((v) => v.croppedBuffer), catalog, { maxMatches: 96 })
        : await extractRichZonePalette(prep.croppedBuffer, catalog, { maxMatches: 96 });
    fs.writeFileSync(path.join(runDir, 'palette_candidates.json'), JSON.stringify({
        mode: prep.mode,
        views: prep.viewNames,
        cropBox: prep.cropBox,
        zoneClusters: richPalette.zoneClusters,
        matches: richPalette.matches.map((m) => ({
            id: m.id,
            hex: m.hex,
            color_profile: m.color_profile?.label || null,
            shape: m.shape,
            roughness: m.roughness,
            matchedZone: m.matchedZone,
            score: m.score,
        })),
    }, null, 2));
    emit('prep_done', `Mode=${prep.mode} (views=${prep.viewNames.join(',')}), Crop=${prep.cropBox.width}x${prep.cropBox.height} (cropped=${prep.cropBox.cropped}, coverage=${prep.cropBox.coveragePct}%), richCatalog=${richPalette.matches.length} blocks (${richPalette.richPromptText.length} chars).`);

    // --- Stage 1: Sequential 4-Specialist Extraction Chain ---
    emit('extract_start', `Running Stage 1 sequential specialist chain (${prep.mode}) on ${vlm.modelLabel}: [1: Outliner + Gate] -> [2: Features] -> [3: Block Plays] -> [4: Interior]...`);
    const tExtract = Date.now();

    // 1a. Agent 1: Outliner (initial)
    let dimRes = await runDimensionsAgent(vlm, {
        croppedBuffer: prep.croppedBuffer,
        gridBuffer: prep.gridBuffer,
        rooflineBuffer: prep.rooflineBuffer,
        imageName,
        multiView: isMultiView,
        orthoGridSheetBuffer: prep.orthoGridSheetBuffer,
        allViewsSheetBuffer: prep.allViewsSheetBuffer,
        topBuffer: prep.views?.top?.croppedBuffer || null,
    });
    fs.writeFileSync(path.join(runDir, 'prompt_agent1_dimensions.txt'), dimRes.promptText);
    fs.writeFileSync(path.join(runDir, 'raw_agent1_dimensions.txt'), dimRes.rawText);
    fs.writeFileSync(path.join(runDir, 'extract_dimensions_v1.json'), JSON.stringify(dimRes.data, null, 2));

    // 1b. Greybox Outline Gate
    const renderGreybox = async (outlineData, prefix) => {
        const gbRaw = buildGreyboxSpecFromOutline(outlineData);
        const gbNorm = validateAndNormalizeSpec(gbRaw, catalog);
        const gbCompiled = compileSpecToBlueprint(gbNorm.spec, { origin: [0, 0, 0], taskId: prefix });
        return renderOutlineGateSuite(gbCompiled.blueprint, prep.croppedBuffer, runDir, prefix, {
            bounds: gbCompiled.bounds,
            rooflineBuffer: prep.rooflineBuffer,
            multiViewRefs,
        });
    };

    const outlineV1 = await renderGreybox(dimRes.data, 'outline_v1');
    const gateRes = await runOutlineGateAgent(vlm, {
        croppedBuffer: prep.croppedBuffer,
        rooflineBuffer: prep.rooflineBuffer,
        outlineCompareBuffer: outlineV1.compareBuffer,
        imageName,
        multiView: isMultiView,
        allViewsSheetBuffer: prep.allViewsSheetBuffer,
    });
    fs.writeFileSync(path.join(runDir, 'prompt_outline_gate.txt'), gateRes.promptText);
    fs.writeFileSync(path.join(runDir, 'raw_outline_gate.txt'), gateRes.rawText);
    fs.writeFileSync(path.join(runDir, 'outline_gate.json'), JSON.stringify(gateRes.report, null, 2));
    emit('outline_gate', `Outline Gate v1: pass=${gateRes.report.pass}, shape=${gateRes.report.shape_matches}, width=${gateRes.report.width_matches}, towers=${gateRes.report.tower_positions_match} (${gateRes.latencyMs}ms).`);

    let outlineRevised = false;
    if (!gateRes.report.pass) {
        outlineRevised = true;
        emit('outline_revise', `Agent 1 (Outliner) revising outline from Greybox Gate feedback: ${(gateRes.report.issues || []).join('; ')}`);
        dimRes = await runDimensionsAgent(vlm, {
            croppedBuffer: prep.croppedBuffer,
            gridBuffer: prep.gridBuffer,
            rooflineBuffer: prep.rooflineBuffer,
            imageName,
            previousOutline: dimRes.data,
            gateFeedback: gateRes.report,
            outlineCompareBuffer: outlineV1.compareBuffer,
            multiView: isMultiView,
            orthoGridSheetBuffer: prep.orthoGridSheetBuffer,
            allViewsSheetBuffer: prep.allViewsSheetBuffer,
            topBuffer: prep.views?.top?.croppedBuffer || null,
        });
        fs.writeFileSync(path.join(runDir, 'prompt_agent1_dimensions_v2.txt'), dimRes.promptText);
        fs.writeFileSync(path.join(runDir, 'raw_agent1_dimensions_v2.txt'), dimRes.rawText);
        await renderGreybox(dimRes.data, 'outline_v2');
    }
    fs.writeFileSync(path.join(runDir, 'extract_dimensions.json'), JSON.stringify(dimRes.data, null, 2));

    // 1c. Agent 2: Visual Features Mapper (pinned to locked outline)
    const featRes = await runFeaturesAgent(vlm, {
        croppedBuffer: prep.croppedBuffer,
        dimensionsData: dimRes.data,
        imageName,
        multiView: isMultiView,
        allViewsSheetBuffer: prep.allViewsSheetBuffer,
    });
    fs.writeFileSync(path.join(runDir, 'prompt_agent2_features.txt'), featRes.promptText);
    fs.writeFileSync(path.join(runDir, 'raw_agent2_features.txt'), featRes.rawText);
    fs.writeFileSync(path.join(runDir, 'extract_features.json'), JSON.stringify(featRes.data, null, 2));

    // 1d. Agent 3: Faithful Blocks & Smart Block Plays (pinned to features)
    const blkRes = await runBlocksAgent(vlm, {
        croppedBuffer: prep.croppedBuffer,
        richCatalogText: richPalette.richPromptText,
        catalog,
        featuresData: featRes.data,
        imageName,
        multiView: isMultiView,
        allViewsSheetBuffer: prep.allViewsSheetBuffer,
        isoBuffer: prep.views?.iso?.croppedBuffer || null,
    });
    fs.writeFileSync(path.join(runDir, 'prompt_agent3_blocks.txt'), blkRes.promptText);
    fs.writeFileSync(path.join(runDir, 'raw_agent3_blocks.txt'), blkRes.rawText);
    fs.writeFileSync(path.join(runDir, 'extract_blocks.json'), JSON.stringify({
        ...blkRes.data,
        validation_warnings: blkRes.warnings,
    }, null, 2));

    // 1e. Agent 4: Coherent Interior Designer (pinned to locked shell + doors + palette)
    const intRes = await runInteriorAgent(vlm, {
        dimensionsData: dimRes.data,
        featuresData: featRes.data,
        blocksData: blkRes.data,
        catalog,
        imageName,
    });
    fs.writeFileSync(path.join(runDir, 'prompt_agent4_interior.txt'), intRes.promptText);
    fs.writeFileSync(path.join(runDir, 'raw_agent4_interior.txt'), intRes.rawText);
    fs.writeFileSync(path.join(runDir, 'extract_interior.json'), JSON.stringify({
        ...intRes.data,
        validation_warnings: intRes.warnings,
    }, null, 2));

    const mf = dimRes.data.main_footprint;
    emit(
        'extract_done',
        `Stage 1 chain finished in ${((Date.now() - tExtract) / 1000).toFixed(1)}s | ` +
        `Agent1(Outline): shape=${dimRes.data.footprint_shape} ${mf.width}x${mf.depth}x${mf.wall_height} (${dimRes.data.volumes.length} vols, revised=${outlineRevised}, ${dimRes.latencyMs}ms) | ` +
        `Agent2(Feat): style=${featRes.data.roof_and_crown.style}, openings=${featRes.data.facade_openings.length} (${featRes.latencyMs}ms) | ` +
        `Agent3(Blocks): wood=${blkRes.data.material_observations.wood_species}, plays=${blkRes.data.block_plays.length}, allowed=${blkRes.data.allowed_block_ids.length} (${blkRes.latencyMs}ms) | ` +
        `Agent4(Interior): rooms=${intRes.data.rooms.length}, stairs=${intRes.data.staircases.length}, ladders=${intRes.data.ladders.length}, furn=${intRes.data.furnishings.length} (${intRes.latencyMs}ms)`
    );

    // --- Stage 2: Spec Assembler (Agent 5) -> Compile/Audit/6-Panel Render -> Photo-First Grader (Agent 6) ---
    const roundHistory = [];
    let bestCandidate = null;
    let prevSpec = null;
    let prevGradeReport = null;
    let prevAudit = null;
    let prevFunctionalAudit = null;
    let prevCompareBuffer = null;
    let prevCompare3dBuffer = null;

    for (let r = 1; r <= totalRounds; r++) {
        let bpRes;
        if (r === 1) {
            emit('vlm_r1', `Agent 5 (Blueprint R1): assembling Spec JSON v2.1 from the 4 chained specialist reports...`);
            bpRes = await runBlueprintInitialAgent(vlm, {
                croppedBuffer: prep.croppedBuffer,
                dimensionsData: dimRes.data,
                featuresData: featRes.data,
                blocksData: blkRes.data,
                interiorData: intRes.data,
                imageName,
                multiView: isMultiView,
                allViewsSheetBuffer: prep.allViewsSheetBuffer,
            });
        } else {
            emit(`vlm_r${r}`, `Agent 5 (Blueprint R${r}, Revision ${r - 1}/${totalRounds - 1}): applying ${prevGradeReport.must_fix.length} grader fix(es)...`);
            bpRes = await runBlueprintRevisionAgent(vlm, {
                compareBuffer: prevCompareBuffer,
                compare3dBuffer: prevCompare3dBuffer,
                previousSpec: prevSpec,
                gradeReport: prevGradeReport,
                blocksData: blkRes.data,
                audit: prevAudit,
                functionalAudit: prevFunctionalAudit,
                roundNumber: r,
                multiView: isMultiView,
            });
        }

        fs.writeFileSync(path.join(runDir, `prompt_r${r}.txt`), bpRes.promptText);
        fs.writeFileSync(path.join(runDir, `raw_r${r}.txt`), bpRes.rawText);

        const norm = validateAndNormalizeSpec(bpRes.rawSpec, catalog);
        const currentSpec = norm.spec;
        fs.writeFileSync(path.join(runDir, `spec_r${r}.json`), JSON.stringify({ spec: currentSpec, warnings: norm.warnings }, null, 2));

        const compiled = compileSpecToBlueprint(currentSpec, {
            origin,
            agentCount,
            taskId: name || currentSpec.meta?.name || runId,
        });
        const audit = auditBlueprint(compiled.blueprint, { autoRepair: true });
        const functionalAudit = auditFunctionalCoherence(currentSpec, compiled.blueprint, norm.warnings, compiled.bounds);
        const renderRes = await renderBlueprintSuite(compiled.blueprint, prep.croppedBuffer, runDir, `render_r${r}`, {
            bounds: compiled.bounds,
            showFrontCoords: true,
            floorLevels: currentSpec.floor?.levels || [0],
            multiViewRefs,
        });
        const isThreeQuarter = !isMultiView && dimRes.data?.view_type !== 'orthographic_front';
        const silhouetteMetrics = isMultiView
            ? await compareMultiViewSilhouettes(prep.views, renderRes.paths)
            : await compareFrontSilhouettes(
                prep.croppedBuffer,
                fs.readFileSync(isThreeQuarter ? renderRes.paths.iso : renderRes.paths.front),
                { mode: isThreeQuarter ? 'iso' : 'front' }
            );

        emit(
            `render_r${r}`,
            `Round ${r} ${isMultiView ? '8-panel+3D' : '6-panel'} mockup rendered (${audit.footprint}, ${audit.levelsCount} levels, ${audit.totalBlocks} blocks, audit=${audit.valid ? 'PASS' : 'FAIL'}, repairs=${audit.repairs.length}, coherence=${functionalAudit.criticalCount}C/${functionalAudit.warningCount}W, silDiff=${silhouetteMetrics.aspectRatioDiffPct}%/${silhouetteMetrics.maxThirdDiffPct}%, ${bpRes.latencyMs}ms).`
        );

        // Agent 6: Photo-First Independent Grader (full-res photo / multi-view sheets)
        emit(`grade_r${r}`, `Agent 6 (Grader R${r}): scoring ${isMultiView ? 'multi-view' : '6-panel'} mockup directly against ground-truth reference(s)...`);
        const gradeRes = await runGraderAgent(vlm, {
            croppedBuffer: prep.croppedBuffer,
            compareBuffer: renderRes.compareBuffer,
            compare3dBuffer: renderRes.compare3dBuffer,
            spec: currentSpec,
            blocksData: blkRes.data,
            audit,
            functionalAudit,
            silhouetteMetrics,
            roundNumber: r,
            multiView: isMultiView,
        });

        fs.writeFileSync(path.join(runDir, `prompt_grade_r${r}.txt`), gradeRes.promptText);
        fs.writeFileSync(path.join(runDir, `raw_grade_r${r}.txt`), gradeRes.rawText);
        fs.writeFileSync(path.join(runDir, `grade_r${r}.json`), JSON.stringify(gradeRes.report, null, 2));

        const sc = gradeRes.report.scores;
        emit(
            `grade_r${r}_done`,
            `Round ${r} Grade: overall=${sc.overall}/10 ` +
            `(dim=${sc.dimensions_proportions}, roof=${sc.silhouette_and_roof}, mat=${sc.materials_and_palette}, front=${sc.front_features_and_openings}, back=${sc.back_and_sides}, int=${sc.interior_design}) ` +
            `pass=${gradeRes.report.pass} must_fix=${gradeRes.report.must_fix.length} (${gradeRes.latencyMs}ms)`
        );

        const candidate = {
            round: r,
            spec: currentSpec,
            warnings: norm.warnings,
            compiled,
            audit,
            functionalAudit,
            renderRes,
            gradeReport: gradeRes.report,
            blueprintLatencyMs: bpRes.latencyMs,
            graderLatencyMs: gradeRes.latencyMs,
        };
        roundHistory.push({
            round: r,
            footprint: audit.footprint,
            levelsCount: audit.levelsCount,
            totalBlocks: audit.totalBlocks,
            auditValid: audit.valid,
            repairsCount: audit.repairs.length,
            coherenceCritical: functionalAudit.criticalCount,
            coherenceWarning: functionalAudit.warningCount,
            silhouetteMetrics,
            scores: sc,
            pass: gradeRes.report.pass,
            mustFixCount: gradeRes.report.must_fix.length,
            summary: gradeRes.report.summary,
            comparePath: path.relative(EXP_ROOT, renderRes.paths.compare),
            compare3dPath: renderRes.paths.compare3d ? path.relative(EXP_ROOT, renderRes.paths.compare3d) : null,
            blueprintLatencyMs: bpRes.latencyMs,
            graderLatencyMs: gradeRes.latencyMs,
        });

        if (isBetterCandidate(candidate, bestCandidate)) {
            bestCandidate = candidate;
        }

        prevSpec = currentSpec;
        prevGradeReport = gradeRes.report;
        prevAudit = audit;
        prevFunctionalAudit = functionalAudit;
        prevCompareBuffer = renderRes.compareBuffer;
        prevCompare3dBuffer = renderRes.compare3dBuffer || null;

        if (gradeRes.report.pass === true) {
            emit('approved', `Grader PASSED design at Round ${r} (overall=${sc.overall}/10, 0 audit/coherence issues). Exiting revision loop early.`);
            break;
        }
    }

    // --- Stage 3: Finalize Best Verified Blueprint + Receipts + Logs ---
    const final = bestCandidate;
    final.compiled.taskData.blueprint = final.compiled.blueprint;
    const taskPath = path.join(runDir, 'blueprint_task.json');
    fs.writeFileSync(taskPath, JSON.stringify(final.compiled.taskFileObject, null, 2));
    fs.writeFileSync(path.join(runDir, 'audit_report.json'), JSON.stringify({
        ...final.audit,
        functional: final.functionalAudit,
        selectedRound: final.round,
    }, null, 2));

    const meta = {
        strategy: STRATEGY_ID,
        runNumber: runNum,
        runId,
        created_at: new Date().toISOString(),
        imagePath: typeof imagePath === 'string' ? imagePath : '<buffer>',
        inputMode: prep.mode,
        viewsUsed: prep.viewNames,
        profilePath,
        model: vlm.modelLabel,
        origin,
        agentCount,
        maxRounds: totalRounds,
        roundsExecuted: roundHistory.length,
        selectedRound: final.round,
        earlyExited: Boolean(final.gradeReport.pass),
        cropBox: prep.cropBox,
        extractionSummary: {
            footprintShape: dimRes.data.footprint_shape,
            compoundOnly: dimRes.data.compound_only,
            outlineGatePass: gateRes.report.pass,
            outlineRevised,
            dimensions: dimRes.data.main_footprint,
            volumesCount: dimRes.data.volumes.length,
            roofStyle: featRes.data.roof_and_crown.style,
            openingsCount: featRes.data.facade_openings.length,
            woodSpecies: blkRes.data.material_observations.wood_species,
            masonryMossy: blkRes.data.material_observations.masonry_is_mossy,
            blockPlaysCount: blkRes.data.block_plays.length,
            allowedBlocksCount: blkRes.data.allowed_block_ids.length,
            interiorRoomsCount: intRes.data.rooms.length,
            interiorStairsCount: intRes.data.staircases.length,
            interiorLaddersCount: intRes.data.ladders.length,
            interiorFurnishingsCount: intRes.data.furnishings.length,
            latenciesMs: {
                agent1_dimensions: dimRes.latencyMs,
                outline_gate: gateRes.latencyMs,
                agent2_features: featRes.latencyMs,
                agent3_blocks: blkRes.latencyMs,
                agent4_interior: intRes.latencyMs,
            },
        },
        roundHistory,
        taskId: final.compiled.taskId,
        taskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath: path.relative(REPO_ROOT, consoleLogPath),
        runMdPath: path.relative(REPO_ROOT, runMdPath),
        bounds: final.compiled.bounds,
        audit: final.audit,
        functionalAudit: final.functionalAudit,
        finalGrade: final.gradeReport,
        specMeta: final.spec.meta,
    };
    fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(meta, null, 2));

    const relCompare = path.relative(EXP_ROOT, final.renderRes.paths.compare);
    const matSummary = Object.keys(final.compiled.blueprint.materials).slice(0, 6).join(', ');
    const runDate = meta.created_at.slice(0, 10);
    const scoreRows = roundHistory.map((rh) =>
        `| R${rh.round}${rh.round === final.round ? ' *' : ''} | ${rh.footprint}x${rh.levelsCount} (${rh.totalBlocks}) | ${rh.auditValid ? 'PASS' : 'FAIL'} (${rh.repairsCount}r / ${rh.coherenceCritical}C ${rh.coherenceWarning}W) | ${rh.scores.dimensions_proportions} | ${rh.scores.silhouette_and_roof} | ${rh.scores.materials_and_palette} | ${rh.scores.front_features_and_openings} | ${rh.scores.back_and_sides} | ${rh.scores.interior_design} | **${rh.scores.overall}** | ${rh.pass ? 'PASS' : `${rh.mustFixCount} fix`} | [compare](./${runId}/compare_r${rh.round}.png)${rh.compare3dPath ? ` / [3d](./${runId}/compare_r${rh.round}_3d.png)` : ''} |`
    );

    const runMdBody = [
        `# Run ${runId} — ${runDate}`,
        `Strategy: ${STRATEGY_ID}`,
        `Image: \`${meta.imagePath}\` (${prep.mode}: ${prep.viewNames.join(', ')}) | Site: \`[${origin.join(', ')}]\` | Model: \`${vlm.modelLabel}\``,
        `Run command: \`node src/architect/cli.js --image ${meta.imagePath} --profile ${profilePath} --rounds ${totalRounds} --origin=${origin.join(',')} --run ${runId}\``,
        `Receipts: \`runs/${runId}/\` | Console: \`runs/${runId}.console.log\``,
        '',
        '## Score',
        '```text',
        `Architect (P10 ${prep.mode}, ${roundHistory.length}/${totalRounds} round(s), selected=R${final.round}, earlyExit=${meta.earlyExited}): ${final.compiled.taskId} | ${final.audit.footprint}, ${final.audit.levelsCount} levels, ${final.audit.totalBlocks} blocks | audit=${final.audit.valid ? 'PASS' : 'FAIL'} | grade=${final.gradeReport.scores.overall}/10 (${final.gradeReport.pass ? 'PASS' : 'NEEDS WORK'})`,
        `Materials: ${Object.entries(final.compiled.blueprint.materials).map(([k, v]) => `${k}: ${v}`).join(', ')}`,
        'Live build: pending (run run_logged.mjs or !generateBlueprint in-game, then score with analyze_runs.py)',
        '```',
        '',
        '## Stage 1 — Chained Specialist Extraction Receipts',
        `- Preprocessor (${prep.mode}): views=\`${prep.viewNames.join(', ')}\`, primary crop=\`${prep.cropBox.width}x${prep.cropBox.height}\` (coverage ${prep.cropBox.coveragePct}%) -> [ref_cropped.jpg](./${runId}/ref_cropped.jpg) | [ref_grid.jpg](./${runId}/ref_grid.jpg)${isMultiView ? ` | [ref_ortho_grids.jpg](./${runId}/ref_ortho_grids.jpg) | [ref_multiview_sheet.jpg](./${runId}/ref_multiview_sheet.jpg)` : ''}`,
        `- **Agent 1 (Outliner + Gate):** shape=\`${dimRes.data.footprint_shape}\`, \`${mf.width}x${mf.depth}x${mf.wall_height}\` (+roof \`${mf.roof_height}\`, \`${dimRes.data.volumes.length}\` volumes, gatePass=\`${gateRes.report.pass}\`, revised=\`${outlineRevised}\`) -> [extract_dimensions.json](./${runId}/extract_dimensions.json) | [outline_v1.png](./${runId}/outline_v1.png)`,
        `- **Agent 2 (Visual Features):** \`${featRes.data.building_archetype}\` (roof=\`${featRes.data.roof_and_crown.style}\`, openings=\`${featRes.data.facade_openings.length}\`, wallMoss=\`${featRes.data.wall_surface.has_wall_moss}\`, roofMoss=\`${featRes.data.roof_and_crown.has_roof_moss}\`) -> [extract_features.json](./${runId}/extract_features.json)`,
        `- **Agent 3 (Blocks & Plays):** wood=\`${blkRes.data.material_observations.wood_species}\`, mossy=\`${blkRes.data.material_observations.masonry_is_mossy}\`, blockPlays=\`${blkRes.data.block_plays.length}\`, validated=\`${blkRes.data.allowed_block_ids.length}\` blocks -> [extract_blocks.json](./${runId}/extract_blocks.json)`,
        `- **Agent 4 (Interior Designer):** rooms=\`${intRes.data.rooms.length}\`, partitions=\`${intRes.data.partitions.length}\`, stairs=\`${intRes.data.staircases.length}\`, ladders=\`${intRes.data.ladders.length}\`, furnishings=\`${intRes.data.furnishings.length}\` -> [extract_interior.json](./${runId}/extract_interior.json)`,
        '',
        '## Stage 2 — Blueprint + 6-Panel Mockup + Grader Progression (`*` = selected final)',
        '| Round | Size (Blocks) | Audit | Dim | Roof | Mat | Front | Back | Int | Overall | Gate | Preview |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|',
        ...scoreRows,
        '',
        '## Preview & Notes',
        `- Selected compare render: [${path.basename(final.renderRes.paths.compare)}](./${runId}/${path.basename(final.renderRes.paths.compare)})${final.renderRes.paths.compare3d ? ` | [${path.basename(final.renderRes.paths.compare3d)}](./${runId}/${path.basename(final.renderRes.paths.compare3d)})` : ''}`,
        `- Functional coherence: ${final.functionalAudit.criticalCount} critical, ${final.functionalAudit.warningCount} warning`,
        `- Theme: ${final.spec.meta?.theme_summary || ''}`,
        `- Final Grader Summary (R${final.round}): ${final.gradeReport.summary}`,
        ...(final.gradeReport.must_fix.length
            ? ['', '### Remaining Grader Fixes', ...final.gradeReport.must_fix.map((f) => `- [P${f.priority} ${f.area}] ${f.issue} -> ${f.exact_fix}`)]
            : []),
        '',
        '## Verdict: OFFLINE ' + (final.audit.valid ? 'PASS' : 'FAIL') + ' (live build pending)',
        '',
        '## Observation',
        '- (Add mechanism-level observation after inspecting render / live build)',
        '',
        '## Next: (update after evaluation)',
        '',
    ].join('\n');
    fs.writeFileSync(runMdPath, runMdBody);

    if (writeExperimentLog) {
        appendExperimentsLog(
            `| [${runId}](runs/${runId}.md) | ${meta.created_at.slice(0, 16)} | \`${meta.imagePath}\` | \`${vlm.modelLabel}\` | ${final.audit.footprint}x${final.audit.levelsCount} | ${final.audit.totalBlocks} | ${roundHistory.length} (R${final.round}) | ${final.audit.valid ? 'PASS' : 'FAIL'} | [compare](${relCompare}) | P10(${prep.mode}) grade=${final.gradeReport.scores.overall}/10 ${final.spec.meta?.name || ''} (${matSummary}) |`
        );
    }

    const summary = `Run ${runId} (P10 ${prep.mode}): generated "${final.compiled.taskId}" (${final.audit.footprint}, ${final.audit.levelsCount} levels, ${final.audit.totalBlocks} blocks, selected R${final.round}/${roundHistory.length}, grade=${final.gradeReport.scores.overall}/10, audit=${final.audit.valid ? 'PASS' : 'FAIL'}). Saved to ${path.relative(REPO_ROOT, taskPath)}.`;
    emit('done', summary, {
        runNumber: runNum,
        runDir: path.relative(REPO_ROOT, runDir),
        taskPath: path.relative(REPO_ROOT, taskPath),
        consoleLogPath: path.relative(REPO_ROOT, consoleLogPath),
        runMdPath: path.relative(REPO_ROOT, runMdPath),
        taskId: final.compiled.taskId,
        selectedRound: final.round,
        gradeOverall: final.gradeReport.scores.overall,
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
        functionalAudit: final.functionalAudit,
        gradeReport: final.gradeReport,
        selectedRound: final.round,
        roundHistory,
        extractions: {
            dimensions: dimRes.data,
            outlineGate: gateRes.report,
            features: featRes.data,
            blocks: blkRes.data,
            interior: intRes.data,
        },
        meta,
        summary,
        renderPaths: final.renderRes.paths,
    };
}
