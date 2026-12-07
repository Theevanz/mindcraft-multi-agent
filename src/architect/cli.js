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
        .option('image', { type: 'string', demandOption: true, describe: 'Path or URL to reference image' })
        .option('profile', { type: 'string', default: './profiles/muse1.json', describe: 'Mindcraft profile JSON for VLM' })
        .option('rounds', { type: 'number', default: 6, describe: 'Max total synthesis+grade rounds (1-6; default 6 = R1 + up to 5 revisions with early exit)' })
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

    generateBlueprintFromImage({
        imagePath: args.image,
        profilePath: args.profile,
        rounds: args.rounds,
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
    })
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
