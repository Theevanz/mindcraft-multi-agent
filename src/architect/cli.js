#!/usr/bin/env node
/**
 * Standalone CLI for the Headless Middleman Blueprint Architect.
 * Used directly for offline dry runs OR spawned by MindServer on !generateBlueprint.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { generateBlueprintFromImage } from './architect_agent.js';
import { generateVoxelBlueprintFromViews } from './voxel_architect.js';
import { resolveReferenceInputs } from './image_prep.js';

/**
 * Rewrite `--origin <val>` into `--origin=<val>` so negative X coordinates
 * (e.g. `-64,-60,66`) are not misread by yargs as short-flag clusters.
 */
export function normalizeCliArgv(argv) {
    const out = [];
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--origin' && i + 1 < argv.length && !String(argv[i + 1]).startsWith('--')) {
            out.push(`--origin=${argv[i + 1]}`);
            i++;
        } else {
            out.push(argv[i]);
        }
    }
    return out;
}

/**
 * Parse a comma-separated `x,y,z` origin string into integer coordinates,
 * returning `fallback` when any component is missing or non-finite.
 */
export function parseOriginString(raw, fallback = [0, -60, 0]) {
    const parts = String(raw ?? '').split(',').map((s) => s.trim());
    if (parts.length !== 3 || parts.some((s) => s === '')) {
        return fallback;
    }
    const nums = parts.map(Number);
    return nums.every(Number.isFinite) ? nums.map((n) => Math.floor(n)) : fallback;
}

/**
 * Parse CLI arguments for the Architect CLI, normalizing `--origin` values.
 */
export function parseCliArgs(rawArgv) {
    const args = yargs(normalizeCliArgv(rawArgv))
        .option('image', { type: 'string', describe: 'Path or URL to reference image, OR path to a multi-angle build folder (front/back/left/right/iso/top)' })
        .option('dir', { type: 'string', describe: 'Alias for --image when pointing to a multi-angle build folder' })
        .option('pipeline', {
            type: 'string',
            default: 'auto',
            choices: ['auto', 'voxel', 'spec'],
            describe: 'Architect pipeline: auto (voxel for multi-view folders, spec for single images), voxel (P11 direct 3D voxel), or spec (P10.1 parametric DSL)',
        })
        .check((argv) => {
            if (!argv.image && !argv.dir) {
                throw new Error('Either --image or --dir is required.');
            }
            return true;
        })
        .option('profile', { type: 'string', default: './profiles/muse1.json', describe: 'Mindcraft profile JSON for VLM' })
        .option('rounds', { type: 'number', describe: 'Max synthesis+grade rounds (default 4 for voxel, 6 for spec)' })
        .option('revisions', { type: 'number', describe: 'Optional explicit max revision loops after R1 (0-5); overrides --rounds' })
        .option('origin', { type: 'string', default: '0,-60,0', describe: 'World origin x,y,z' })
        .option('agents', { type: 'number', default: 2, describe: 'Builder agent count for initial_inventory' })
        .option('name', { type: 'string', describe: 'Optional task_id / building name' })
        .option('run', { type: 'number', describe: 'Optional explicit sequential run number' })
        .option('json-events', { type: 'boolean', default: false, describe: 'Emit EVENT_JSON:{...} progress lines to stdout' })
        .help()
        .parse();

    const origin = parseOriginString(args.origin);
    return { ...args, origin };
}

function isMainModule() {
    if (!process.argv[1]) return false;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
    }
}

if (isMainModule()) {
    const args = parseCliArgs(hideBin(process.argv));

    const emitJson = (obj) => {
        if (args.jsonEvents) {
            process.stdout.write(`EVENT_JSON:${JSON.stringify(obj)}\n`);
        }
    };

    const targetInput = args.image || args.dir;
    let useVoxel = args.pipeline === 'voxel';
    if (args.pipeline === 'auto') {
        try {
            useVoxel = resolveReferenceInputs(targetInput).mode === 'multiview';
        } catch {
            useVoxel = false;
        }
    }
    const effectiveRounds = Number.isFinite(args.rounds) ? args.rounds : (useVoxel ? 4 : 6);

    const runPromise = useVoxel
        ? generateVoxelBlueprintFromViews({
            imagePath: targetInput,
            profilePath: args.profile,
            rounds: effectiveRounds,
            origin: args.origin,
            agentCount: args.agents,
            name: args.name,
            runNumber: args.run ?? null,
            onProgress: (evt) => {
                if (args.jsonEvents) {
                    emitJson(evt);
                } else {
                    console.log(`[${evt.stage}] ${evt.message}`);
                }
            },
        })
        : generateBlueprintFromImage({
            imagePath: targetInput,
            profilePath: args.profile,
            rounds: effectiveRounds,
            maxRevisions: args.revisions ?? null,
            origin: args.origin,
            agentCount: args.agents,
            name: args.name,
            runNumber: args.run ?? null,
            onProgress: (evt) => {
                if (args.jsonEvents) {
                    emitJson(evt);
                } else {
                    console.log(`[${evt.stage}] ${evt.message}`);
                }
            },
        });

    runPromise
        .then((res) => {
            if (!args.jsonEvents) {
                console.log('\nDONE:', res.summary);
                console.log('Receipts dir:', res.runDir);
                console.log('Compare render:', res.renderPaths.compare);
            }
        })
        .catch((err) => {
            console.error('Architect error:', err?.stack || err?.message || err);
            process.exit(1);
        });
}
