#!/usr/bin/env node
/**
 * Standalone CLI for the Headless Middleman Blueprint Architect.
 * Used directly for offline dry runs OR spawned by MindServer on !generateBlueprint.
 */
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { generateBlueprintFromImage } from './architect_agent.js';

const args = yargs(hideBin(process.argv))
    .option('image', { type: 'string', demandOption: true, describe: 'Path or URL to reference image' })
    .option('profile', { type: 'string', default: './profiles/muse1.json', describe: 'Mindcraft profile JSON for VLM' })
    .option('rounds', { type: 'number', default: 2, describe: 'Total synthesis + visual critique rounds (1-3)' })
    .option('origin', { type: 'string', default: '0,-60,0', describe: 'World origin x,y,z' })
    .option('agents', { type: 'number', default: 2, describe: 'Builder agent count for initial_inventory' })
    .option('name', { type: 'string', describe: 'Optional task_id / building name' })
    .option('run', { type: 'number', describe: 'Optional explicit sequential run number' })
    .option('thinking', { type: 'boolean', default: true, describe: 'Run Stage 0 architectural reasoning before JSON synthesis (--no-thinking to disable)' })
    .option('json-events', { type: 'boolean', default: false, describe: 'Emit EVENT_JSON:{...} progress lines to stdout' })
    .help()
    .parse();

const originParts = String(args.origin).split(',').map((n) => Math.floor(Number(n)));
const origin = originParts.length === 3 && originParts.every(Number.isFinite) ? originParts : [0, -60, 0];

const emitJson = (obj) => {
    if (args.jsonEvents) {
        process.stdout.write(`EVENT_JSON:${JSON.stringify(obj)}\n`);
    }
};

generateBlueprintFromImage({
    imagePath: args.image,
    profilePath: args.profile,
    rounds: args.rounds,
    origin,
    agentCount: args.agents,
    name: args.name,
    runNumber: args.run ?? null,
    enableThinking: args.thinking,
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
