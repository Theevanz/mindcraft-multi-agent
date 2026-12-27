/**
 * Image-to-Catalog Palette Retrieval:
 * Samples dominant foreground color clusters from the reference image in CIELAB
 * space (ignoring uniform studio/sky outer margins) and retrieves the best-matching
 * hand-placeable Minecraft blocks from data/block_descriptors.json.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createCanvas, loadImage } from 'canvas';
import { rgbToLab, rgbToHex, labDistance } from './texture_resolver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_CATALOG_PATH = path.join(REPO_ROOT, 'data/block_descriptors.json');
const DEFAULT_CORE_PATH = path.join(REPO_ROOT, 'data/architect_palette_core.txt');
const DEFAULT_PLAYBOOK_PATH = path.join(REPO_ROOT, 'data/architect_detail_playbook.md');

let cachedCatalog = null;
let cachedCore = null;
let cachedPlaybook = null;
const hexLabCache = new Map();

function getCachedHexLab(hex) {
    if (hexLabCache.has(hex)) return hexLabCache.get(hex);
    const clean = String(hex || '#000000').replace('#', '');
    const r = Number.parseInt(clean.slice(0, 2), 16) || 0;
    const g = Number.parseInt(clean.slice(2, 4), 16) || 0;
    const b = Number.parseInt(clean.slice(4, 6), 16) || 0;
    const lab = rgbToLab(r, g, b);
    hexLabCache.set(hex, lab);
    return lab;
}

export function loadBlockCatalog(catalogPath = DEFAULT_CATALOG_PATH) {
    if (cachedCatalog && catalogPath === DEFAULT_CATALOG_PATH) return cachedCatalog;
    const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const byId = new Map();
    for (const b of raw.blocks) byId.set(b.id, b);
    const out = { ...raw, byId };
    if (catalogPath === DEFAULT_CATALOG_PATH) cachedCatalog = out;
    return out;
}

/**
 * Filter catalog blocks by structured color_profile attributes, family, shape, or safety.
 */
export function queryBlocksByColorProfile(catalog, filter = {}) {
    const matchesCond = (val, cond) => {
        if (cond === undefined || cond === null) return true;
        return Array.isArray(cond) ? cond.includes(val) : val === cond;
    };
    return (catalog?.blocks || []).filter((b) => {
        const cp = b.color_profile || {};
        if (!matchesCond(cp.hue_group, filter.hue_group)) return false;
        if (!matchesCond(cp.value, filter.value)) return false;
        if (!matchesCond(cp.saturation, filter.saturation)) return false;
        if (!matchesCond(cp.temperature, filter.temperature)) return false;
        if (!matchesCond(b.family, filter.family)) return false;
        if (!matchesCond(b.shape, filter.shape)) return false;
        if (filter.hand_build_safe !== undefined && Boolean(b.hand_build_safe) !== Boolean(filter.hand_build_safe)) {
            return false;
        }
        return true;
    });
}

export function loadCorePaletteText(corePath = DEFAULT_CORE_PATH) {
    if (cachedCore && corePath === DEFAULT_CORE_PATH) return cachedCore;
    const text = fs.readFileSync(corePath, 'utf8');
    if (corePath === DEFAULT_CORE_PATH) cachedCore = text;
    return text;
}

export function loadDetailPlaybookText(playbookPath = DEFAULT_PLAYBOOK_PATH) {
    if (cachedPlaybook && playbookPath === DEFAULT_PLAYBOOK_PATH) return cachedPlaybook;
    if (!fs.existsSync(playbookPath)) return '';
    const text = fs.readFileSync(playbookPath, 'utf8').trim();
    if (playbookPath === DEFAULT_PLAYBOOK_PATH) cachedPlaybook = text;
    return text;
}

/**
 * Flood-fill outer uniform backdrop margins (within Lab distance 14 of edge seed)
 * so studio grey/white backgrounds do not dominate color clustering.
 */
function maskForegroundPixels(data, w, h) {
    const labs = new Array(w * h);
    const rgbs = new Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        const r = data[o], g = data[o + 1], b = data[o + 2], a = data[o + 3];
        rgbs[i] = [r, g, b, a];
        labs[i] = rgbToLab(r, g, b);
    }

    // Collect outer margin sample Labs (edges + 6% inset to bypass watermarks/frames)
    const bgMask = new Uint8Array(w * h);
    const borderSeeds = [];
    const yInsets = [0, 1, Math.floor(h * 0.06), h - 1, h - 2, h - 1 - Math.floor(h * 0.06)];
    const xInsets = [0, 1, Math.floor(w * 0.06), w - 1, w - 2, w - 1 - Math.floor(w * 0.06)];
    for (const y of yInsets) {
        if (y >= 0 && y < h) for (let x = 0; x < w; x++) borderSeeds.push(y * w + x);
    }
    for (const x of xInsets) {
        if (x >= 0 && x < w) for (let y = 0; y < h; y++) borderSeeds.push(y * w + x);
    }

    // Dominant border colors = quantized Lab buckets common along outer strips
    const borderBuckets = new Map();
    for (const idx of borderSeeds) {
        if (rgbs[idx][3] < 128) continue;
        const l = labs[idx];
        const key = `${Math.round(l[0] / 8)},${Math.round(l[1] / 8)},${Math.round(l[2] / 8)}`;
        const entry = borderBuckets.get(key) || { count: 0, lab: l };
        entry.count++;
        borderBuckets.set(key, entry);
    }
    const sortedBorder = [...borderBuckets.values()].sort((a, b) => b.count - a.count);
    const bgLabs = sortedBorder.filter((e) => e.count >= borderSeeds.length * 0.08).slice(0, 4).map((e) => e.lab);

    if (bgLabs.length > 0) {
        const queue = [];
        const isBgColor = (idx) => {
            if (rgbs[idx][3] < 128) return true;
            return bgLabs.some((bl) => labDistance(labs[idx], bl) <= 13);
        };
        for (const idx of borderSeeds) {
            if (!bgMask[idx] && isBgColor(idx)) {
                bgMask[idx] = 1;
                queue.push(idx);
            }
        }
        while (queue.length > 0) {
            const idx = queue.pop();
            const x = idx % w, y = Math.floor(idx / w);
            const nbrs = [];
            if (x > 0) nbrs.push(idx - 1);
            if (x < w - 1) nbrs.push(idx + 1);
            if (y > 0) nbrs.push(idx - w);
            if (y < h - 1) nbrs.push(idx + w);
            for (const n of nbrs) {
                if (!bgMask[n] && isBgColor(n)) {
                    bgMask[n] = 1;
                    queue.push(n);
                }
            }
        }
    }

    const fg = [];
    for (let i = 0; i < w * h; i++) {
        if (rgbs[i][3] < 128) continue;
        if (!bgMask[i]) fg.push({ rgb: rgbs[i].slice(0, 3), lab: labs[i] });
    }
    // Safety fallback if mask removed >90%
    if (fg.length < w * h * 0.05) {
        return rgbs.filter((p) => p[3] >= 128).map((p) => ({ rgb: p.slice(0, 3), lab: rgbToLab(p[0], p[1], p[2]) }));
    }
    return fg;
}

function kMeansLab(samples, k = 10, iters = 12) {
    if (samples.length === 0) return [];
    const actualK = Math.min(k, samples.length);
    // Deterministic uniform-stride seeding across sorted lightness
    const sorted = [...samples].sort((a, b) => a.lab[0] - b.lab[0] || a.lab[1] - b.lab[1]);
    let centroids = [];
    for (let i = 0; i < actualK; i++) {
        const idx = Math.floor(((i + 0.5) * sorted.length) / actualK);
        centroids.push([...sorted[idx].lab]);
    }
    const assign = new Int32Array(samples.length);
    for (let iter = 0; iter < iters; iter++) {
        const sums = Array.from({ length: actualK }, () => [0, 0, 0, 0, 0, 0, 0]);
        for (let i = 0; i < samples.length; i++) {
            let best = 0, bestD = Infinity;
            for (let c = 0; c < actualK; c++) {
                const d = labDistance(samples[i].lab, centroids[c]);
                if (d < bestD) { bestD = d; best = c; }
            }
            assign[i] = best;
            const s = sums[best];
            s[0] += samples[i].lab[0];
            s[1] += samples[i].lab[1];
            s[2] += samples[i].lab[2];
            s[3] += samples[i].rgb[0];
            s[4] += samples[i].rgb[1];
            s[5] += samples[i].rgb[2];
            s[6]++;
        }
        for (let c = 0; c < actualK; c++) {
            const s = sums[c];
            if (s[6] > 0) {
                centroids[c] = [s[0] / s[6], s[1] / s[6], s[2] / s[6]];
            }
        }
    }

    const clusters = Array.from({ length: actualK }, () => ({
        count: 0, labSum: [0, 0, 0], rgbSum: [0, 0, 0],
    }));
    for (let i = 0; i < samples.length; i++) {
        const cl = clusters[assign[i]];
        cl.count++;
        cl.labSum[0] += samples[i].lab[0];
        cl.labSum[1] += samples[i].lab[1];
        cl.labSum[2] += samples[i].lab[2];
        cl.rgbSum[0] += samples[i].rgb[0];
        cl.rgbSum[1] += samples[i].rgb[1];
        cl.rgbSum[2] += samples[i].rgb[2];
    }

    return clusters
        .filter((c) => c.count > 0)
        .map((c) => {
            const rgb = [
                Math.round(c.rgbSum[0] / c.count),
                Math.round(c.rgbSum[1] / c.count),
                Math.round(c.rgbSum[2] / c.count),
            ];
            return {
                fraction: Number((c.count / samples.length).toFixed(3)),
                rgb,
                hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
                lab: [
                    Number((c.labSum[0] / c.count).toFixed(2)),
                    Number((c.labSum[1] / c.count).toFixed(2)),
                    Number((c.labSum[2] / c.count).toFixed(2)),
                ],
            };
        })
        .sort((a, b) => b.fraction - a.fraction);
}

/**
 * Sample dominant color regions from an image and retrieve top matching Minecraft
 * block descriptors from the catalog.
 */
export async function extractImagePaletteMatches(imagePathOrBuffer, catalog = loadBlockCatalog(), { maxMatches = 50 } = {}) {
    const img = await loadImage(imagePathOrBuffer);
    const maxSide = 96;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(16, Math.round(img.width * scale));
    const h = Math.max(16, Math.round(img.height * scale));
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;

    const fgPixels = maskForegroundPixels(data, w, h);
    const clusters = kMeansLab(fgPixels, 10, 12);

    // Filter to clean architectural blocks (exclude survival/nether curiosities for cleaner picks)
    const NON_ARCH_IDS = new Set([
        'reinforced_deepslate', 'campfire', 'soul_campfire', 'muddy_mangrove_roots',
        'mangrove_roots', 'soul_soil', 'soul_sand', 'netherrack', 'mycelium', 'podzol',
        'crimson_nylium', 'warped_nylium', 'sponge', 'wet_sponge', 'obsidian', 'crying_obsidian',
        'ancient_debris', 'gilded_blackstone', 'magma_block', 'bone_block', 'coal_block',
    ]);
    const archCandidates = catalog.blocks.filter((b) =>
        b.hand_build_safe &&
        !NON_ARCH_IDS.has(b.id) &&
        !b.id.includes('glazed') &&
        !b.id.includes('shulker') &&
        b.family !== 'concrete_powder'
    );

    const matchedMap = new Map();
    const clusterResults = [];

    for (const cluster of clusters) {
        const scored = archCandidates.map((b) => {
            const baseD = labDistance(cluster.lab, b.lab);
            let d = baseD;
            const lv = b.color_profile?.lighting_variants;
            if (lv) {
                const sunlitD = labDistance(cluster.lab, getCachedHexLab(lv.sunlit_hex));
                const sideNsD = labDistance(cluster.lab, getCachedHexLab(lv.side_ns_hex));
                d = Math.min(baseD, sunlitD + 3.5, sideNsD + 3.5);
            }
            // Slightly prefer natural stone/wood/terracotta/foliage over bright wool/concrete when close
            if (b.family === 'wool') d += 4.5;
            if (b.family === 'concrete') d += 2.5;
            if (b.shape === 'full_block' || b.shape === 'stairs' || b.shape === 'foliage') d -= 1.0;
            return { block: b, score: Number(d.toFixed(2)) };
        }).sort((a, b) => a.score - b.score);

        // Pick diverse shapes/families per cluster
        const topForCluster = [];
        const usedFamilies = new Map();
        for (const item of scored) {
            if (topForCluster.length >= 6) break;
            const famCount = usedFamilies.get(item.block.family) || 0;
            if (famCount >= 2 && topForCluster.length < 4) continue;
            usedFamilies.set(item.block.family, famCount + 1);
            topForCluster.push(item);

            if (!matchedMap.has(item.block.id) || matchedMap.get(item.block.id).score > item.score) {
                matchedMap.set(item.block.id, {
                    ...item.block,
                    score: item.score,
                    matchedHex: cluster.hex,
                    clusterFraction: cluster.fraction,
                });
            }
        }
        clusterResults.push({
            ...cluster,
            topBlocks: topForCluster.map((t) => `${t.block.id}(${t.score})`),
        });
    }

    // Ensure key architectural staples are always available in the shortlist if relevant
    const matches = [...matchedMap.values()]
        .sort((a, b) => a.score - b.score)
        .slice(0, maxMatches);

    const lines = [
        '### IMAGE-MATCHED BLOCK CANDIDATES (sorted by perceptual color match to foreground image regions)',
        'Dominant foreground color clusters: ' + clusterResults.slice(0, 8).map((c) => `${c.hex} (${Math.round(c.fraction * 100)}%)`).join(', '),
        '',
        'id | hex | color_profile | shape | roughness | visual_description',
        ...matches.map((m) => {
            const cp = m.color_profile
                ? `${m.color_profile.label} (${m.color_profile.value} ${m.color_profile.temperature}; ns:${m.color_profile.lighting_variants.side_ns_hex})`
                : '-';
            return `${m.id} | ${m.hex} | ${cp} | ${m.shape} | ${m.roughness} | ${m.description}`;
        }),
    ];

    return {
        clusters: clusterResults,
        matches,
        promptText: lines.join('\n'),
    };
}

const ESSENTIAL_BLOCK_STAPLES = [
    'stone_bricks', 'stone_brick_stairs', 'stone_brick_slab', 'stone_brick_wall', 'cobblestone', 'stone',
    'glass', 'glass_pane', 'black_stained_glass_pane', 'gray_stained_glass_pane', 'iron_bars',
    'oak_door', 'spruce_door', 'dark_oak_door', 'acacia_door', 'jungle_door',
    'torch', 'lantern', 'barrel', 'chest', 'crafting_table', 'furnace', 'bookshelf',
    'oak_leaves', 'spruce_leaves', 'azalea_leaves', 'moss_carpet', 'moss_block',
    'flower_pot', 'ladder', 'red_carpet', 'brown_carpet', 'gray_carpet',
];

const MATERIAL_FAMILY_ROOTS = [
    { match: /^(?:cracked_|mossy_|chiseled_)?stone_brick/, siblings: ['stone_bricks', 'cracked_stone_bricks', 'mossy_stone_bricks', 'chiseled_stone_bricks', 'stone_brick_stairs', 'stone_brick_slab', 'stone_brick_wall', 'stone', 'andesite', 'polished_andesite'] },
    { match: /^(cobble|mossy_cobble)/, siblings: ['cobblestone', 'mossy_cobblestone', 'cobblestone_stairs', 'cobblestone_slab', 'cobblestone_wall', 'mossy_cobblestone_stairs', 'mossy_cobblestone_slab', 'mossy_cobblestone_wall'] },
    { match: /deepslate/, siblings: ['cobbled_deepslate', 'cobbled_deepslate_stairs', 'cobbled_deepslate_slab', 'deepslate_bricks', 'deepslate_brick_stairs', 'deepslate_brick_slab', 'deepslate_tiles', 'deepslate_tile_stairs', 'deepslate_tile_slab'] },
    { match: /^brick/, siblings: ['bricks', 'brick_stairs', 'brick_slab', 'brick_wall', 'terracotta', 'orange_terracotta'] },
    { match: /^mud_brick|^packed_mud/, siblings: ['mud_bricks', 'mud_brick_stairs', 'mud_brick_slab', 'mud_brick_wall', 'packed_mud'] },
    { match: /^sandstone|^smooth_sandstone/, siblings: ['sandstone', 'smooth_sandstone', 'sandstone_stairs', 'sandstone_slab', 'sandstone_wall'] },
    { match: /^(oak|spruce|dark_oak|birch|acacia|jungle|mangrove|cherry|pale_oak)_/, expandWood: true },
];

function getWoodFamilySiblings(wood) {
    return [
        `${wood}_planks`, `${wood}_stairs`, `${wood}_slab`, `${wood}_fence`,
        `${wood}_fence_gate`, `${wood}_trapdoor`, `${wood}_door`,
        `${wood}_log`, `stripped_${wood}_log`,
    ];
}

function classifyPromptCategory(block) {
    const id = block.id;
    const fam = block.family || '';
    const shape = block.shape || '';
    if (['glass_pane', 'black_stained_glass_pane', 'gray_stained_glass_pane', 'iron_bars', 'tinted_glass'].includes(id) || shape === 'door' || id.includes('glass')) {
        return 'OPENINGS, DOORS & GLASS';
    }
    if (['torch', 'lantern', 'barrel', 'chest', 'crafting_table', 'furnace', 'bookshelf', 'flower_pot', 'ladder'].includes(id) || id.endsWith('_carpet')) {
        return 'LIGHTING, INTERIOR & EXTERIOR PROPS';
    }
    if (fam === 'foliage' || id.endsWith('_leaves') || id.startsWith('moss_')) {
        return 'FOLIAGE & MOSS';
    }
    if (fam === 'wood' || /^(oak|spruce|dark_oak|birch|acacia|jungle|mangrove|cherry|pale_oak)_|^stripped_/.test(id)) {
        return 'WOOD & TIMBER SETS';
    }
    if (fam === 'terracotta' || fam === 'concrete' || fam === 'wool') {
        return 'PLASTER, TERRACOTTA & CONCRETE';
    }
    return 'STONE, MASONRY & ROOFING';
}

async function sampleZoneForegroundPixels(imagePathOrBuffer) {
    const img = await loadImage(imagePathOrBuffer);
    const maxSide = 112;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(16, Math.round(img.width * scale));
    const h = Math.max(16, Math.round(img.height * scale));
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;

    // Build foreground mask with coordinates preserved
    const labs = new Array(w * h);
    const rgbs = new Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        const r = data[o], g = data[o + 1], b = data[o + 2], a = data[o + 3];
        rgbs[i] = [r, g, b, a];
        labs[i] = rgbToLab(r, g, b);
    }

    const bgMask = new Uint8Array(w * h);
    const borderSeeds = [];
    for (const y of [0, 1, h - 1, h - 2]) {
        if (y >= 0 && y < h) for (let x = 0; x < w; x++) borderSeeds.push(y * w + x);
    }
    for (const x of [0, 1, w - 1, w - 2]) {
        if (x >= 0 && x < w) for (let y = 0; y < h; y++) borderSeeds.push(y * w + x);
    }
    const borderBuckets = new Map();
    for (const idx of borderSeeds) {
        if (rgbs[idx][3] < 128) continue;
        const l = labs[idx];
        const key = `${Math.round(l[0] / 8)},${Math.round(l[1] / 8)},${Math.round(l[2] / 8)}`;
        const entry = borderBuckets.get(key) || { count: 0, lab: l };
        entry.count++;
        borderBuckets.set(key, entry);
    }
    const bgLabs = [...borderBuckets.values()]
        .sort((a, b) => b.count - a.count)
        .filter((e) => e.count >= borderSeeds.length * 0.10)
        .slice(0, 4)
        .map((e) => e.lab);

    if (bgLabs.length > 0) {
        const isBg = (idx) => rgbs[idx][3] < 128 || bgLabs.some((bl) => labDistance(labs[idx], bl) <= 13);
        const queue = [];
        for (const idx of borderSeeds) {
            if (!bgMask[idx] && isBg(idx)) { bgMask[idx] = 1; queue.push(idx); }
        }
        while (queue.length > 0) {
            const idx = queue.pop();
            const x = idx % w, y = Math.floor(idx / w);
            if (x > 0 && !bgMask[idx - 1] && isBg(idx - 1)) { bgMask[idx - 1] = 1; queue.push(idx - 1); }
            if (x < w - 1 && !bgMask[idx + 1] && isBg(idx + 1)) { bgMask[idx + 1] = 1; queue.push(idx + 1); }
            if (y > 0 && !bgMask[idx - w] && isBg(idx - w)) { bgMask[idx - w] = 1; queue.push(idx - w); }
            if (y < h - 1 && !bgMask[idx + w] && isBg(idx + w)) { bgMask[idx + w] = 1; queue.push(idx + w); }
        }
    }

    const fgAll = [];
    const fgUpper = [];
    const fgMid = [];
    const fgLower = [];
    const fgAccent = [];

    for (let y = 0; y < h; y++) {
        const yFrac = y / Math.max(1, h - 1);
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (rgbs[i][3] < 128 || bgMask[i]) continue;
            const sample = { rgb: rgbs[i].slice(0, 3), lab: labs[i] };
            fgAll.push(sample);
            if (yFrac <= 0.42) fgUpper.push(sample);
            if (yFrac >= 0.34 && yFrac <= 0.78) fgMid.push(sample);
            if (yFrac >= 0.70) fgLower.push(sample);
            const chroma = Math.hypot(labs[i][1], labs[i][2]);
            if (chroma >= 18) fgAccent.push(sample);
        }
    }

    const safeAll = fgAll.length >= w * h * 0.05
        ? fgAll
        : rgbs.filter((p) => p[3] >= 128).map((p) => ({ rgb: p.slice(0, 3), lab: rgbToLab(p[0], p[1], p[2]) }));

    return { fgAll: safeAll, fgUpper, fgMid, fgLower, fgAccent };
}

function buildRichPaletteFromSamples({ fgAll, fgUpper, fgMid, fgLower, fgAccent }, catalog, maxMatches) {
    const zoneClusters = {
        global: kMeansLab(fgAll, 8, 12),
        upper_roof: kMeansLab(fgUpper.length >= 10 ? fgUpper : fgAll, 5, 10),
        middle_wall: kMeansLab(fgMid.length >= 10 ? fgMid : fgAll, 5, 10),
        lower_base: kMeansLab(fgLower.length >= 10 ? fgLower : fgAll, 5, 10),
        accents: fgAccent.length >= 10 ? kMeansLab(fgAccent, 5, 10) : [],
    };

    const NON_ARCH_IDS = new Set([
        'reinforced_deepslate', 'campfire', 'soul_campfire', 'muddy_mangrove_roots',
        'mangrove_roots', 'soul_soil', 'soul_sand', 'netherrack', 'mycelium', 'podzol',
        'crimson_nylium', 'warped_nylium', 'sponge', 'wet_sponge', 'obsidian', 'crying_obsidian',
        'ancient_debris', 'gilded_blackstone', 'magma_block', 'bone_block', 'coal_block',
    ]);
    const archCandidates = catalog.blocks.filter((b) =>
        b.hand_build_safe &&
        !NON_ARCH_IDS.has(b.id) &&
        !b.id.includes('glazed') &&
        !b.id.includes('shulker') &&
        b.family !== 'concrete_powder'
    );

    const matchedMap = new Map();
    const scoreCluster = (cluster, zoneName, topK = 5) => {
        const scored = archCandidates.map((b) => {
            const baseD = labDistance(cluster.lab, b.lab);
            let d = baseD;
            const lv = b.color_profile?.lighting_variants;
            if (lv) {
                const sunlitD = labDistance(cluster.lab, getCachedHexLab(lv.sunlit_hex));
                const sideNsD = labDistance(cluster.lab, getCachedHexLab(lv.side_ns_hex));
                d = Math.min(baseD, sunlitD + 3.0, sideNsD + 3.0);
            }
            if (b.family === 'wool') d += 4.5;
            if (b.family === 'concrete') d += 2.5;
            if (b.shape === 'full_block' || b.shape === 'stairs' || b.shape === 'foliage') d -= 1.0;
            return { block: b, score: Number(d.toFixed(2)) };
        }).sort((a, b) => a.score - b.score);

        const picked = [];
        const usedFam = new Map();
        for (const item of scored) {
            if (picked.length >= topK) break;
            const fc = usedFam.get(item.block.family) || 0;
            if (fc >= 2 && picked.length < 3) continue;
            usedFam.set(item.block.family, fc + 1);
            picked.push(item);

            const prev = matchedMap.get(item.block.id);
            if (!prev || prev.score > item.score) {
                matchedMap.set(item.block.id, {
                    ...item.block,
                    score: item.score,
                    matchedZone: zoneName,
                    matchedHex: cluster.hex,
                });
            }
        }
    };

    for (const [zoneName, list] of Object.entries(zoneClusters)) {
        for (const cl of list) scoreCluster(cl, zoneName, zoneName === 'global' ? 6 : 4);
    }

    // Expand architectural families from top-35 color matches
    const seedIds = [...matchedMap.values()].sort((a, b) => a.score - b.score).slice(0, 35).map((m) => m.id);
    const expandedIds = new Set();
    for (const id of seedIds) {
        for (const rule of MATERIAL_FAMILY_ROOTS) {
            const m = id.match(rule.match);
            if (!m) continue;
            if (rule.expandWood && m[1]) {
                for (const sib of getWoodFamilySiblings(m[1])) expandedIds.add(sib);
            } else if (rule.siblings) {
                for (const sib of rule.siblings) expandedIds.add(sib);
            }
        }
    }
    for (const staple of ESSENTIAL_BLOCK_STAPLES) expandedIds.add(staple);

    for (const id of expandedIds) {
        if (matchedMap.has(id)) continue;
        const blk = catalog.byId.get(id);
        if (blk && blk.hand_build_safe) {
            matchedMap.set(id, { ...blk, score: 50, matchedZone: 'family_staple', matchedHex: null });
        }
    }

    // Prioritize best color matches + expanded family siblings up to maxMatches
    const allSelected = [...matchedMap.values()]
        .sort((a, b) => a.score - b.score)
        .slice(0, maxMatches);

    // Group neatly by architectural category for Agent 3
    const byCategory = new Map();
    for (const m of allSelected) {
        const cat = classifyPromptCategory(m);
        if (!byCategory.has(cat)) byCategory.set(cat, []);
        byCategory.get(cat).push(m);
    }

    const fmtZone = (arr) => arr.slice(0, 5).map((c) => `${c.hex}(${Math.round(c.fraction * 100)}%)`).join(', ');
    const lines = [
        '### ZONE-AWARE FOREGROUND COLOR CLUSTERS',
        `- Upper / Roof / Crown: ${fmtZone(zoneClusters.upper_roof)}`,
        `- Middle / Main Walls: ${fmtZone(zoneClusters.middle_wall)}`,
        `- Lower / Base / Ground: ${fmtZone(zoneClusters.lower_base)}`,
        ...(zoneClusters.accents.length ? [`- Accent / High-Chroma Details: ${fmtZone(zoneClusters.accents)}`] : []),
        '',
        `### RICH MINECRAFT 1.21.4 BLOCK DESCRIPTOR CATALOG (${allSelected.length} image-matched + family-expanded blocks)`,
        'Columns: id | hex (sunlit / shaded_ns) | color_profile | shape | roughness | visual_description',
    ];

    const categoryOrder = [
        'STONE, MASONRY & ROOFING',
        'WOOD & TIMBER SETS',
        'OPENINGS, DOORS & GLASS',
        'FOLIAGE & MOSS',
        'PLASTER, TERRACOTTA & CONCRETE',
        'LIGHTING, INTERIOR & EXTERIOR PROPS',
    ];
    for (const cat of categoryOrder) {
        const items = byCategory.get(cat);
        if (!items || items.length === 0) continue;
        lines.push('', `#### ${cat}`);
        for (const m of items) {
            const lv = m.color_profile?.lighting_variants;
            const hexInfo = lv ? `${m.hex} (sun:${lv.sunlit_hex} / ns:${lv.side_ns_hex})` : m.hex;
            const cp = m.color_profile
                ? `${m.color_profile.label} [${m.color_profile.value}, ${m.color_profile.temperature}]`
                : '-';
            lines.push(`${m.id} | ${hexInfo} | ${cp} | ${m.shape} | r=${m.roughness} | ${m.description}`);
        }
    }

    return {
        zoneClusters,
        matches: allSelected,
        richPromptText: lines.join('\n'),
    };
}

/**
 * Zone-aware, family-expanded rich block catalog retrieval for dedicated Agent 3 (Blocks).
 * Samples foreground pixels globally, across 3 vertical architectural bands (upper/mid/lower),
 * and across high-chroma accent pixels so small accents (doors, awnings, chimneys, foliage)
 * are never drowned out by large walls.
 */
export async function extractRichZonePalette(imagePathOrBuffer, catalog = loadBlockCatalog(), { maxMatches = 96 } = {}) {
    const samples = await sampleZoneForegroundPixels(imagePathOrBuffer);
    return buildRichPaletteFromSamples(samples, catalog, maxMatches);
}

/**
 * Pool background-masked foreground pixels across multiple angle images
 * (front/back/left/right/iso/top) before clustering, so materials visible only
 * on side/back slopes (like oak roof slopes or rear stone buttresses) are captured.
 */
export async function extractMultiViewRichPalette(imageBuffers, catalog = loadBlockCatalog(), { maxMatches = 96 } = {}) {
    const list = Array.isArray(imageBuffers)
        ? imageBuffers.filter(Boolean)
        : Object.values(imageBuffers || {}).filter(Boolean);
    if (list.length === 0) throw new Error('extractMultiViewRichPalette requires at least one image.');
    if (list.length === 1) return extractRichZonePalette(list[0], catalog, { maxMatches });

    const allSamples = await Promise.all(list.map((buf) => sampleZoneForegroundPixels(buf)));
    const pooled = { fgAll: [], fgUpper: [], fgMid: [], fgLower: [], fgAccent: [] };
    for (const s of allSamples) {
        pooled.fgAll.push(...s.fgAll);
        pooled.fgUpper.push(...s.fgUpper);
        pooled.fgMid.push(...s.fgMid);
        pooled.fgLower.push(...s.fgLower);
        pooled.fgAccent.push(...s.fgAccent);
    }
    return buildRichPaletteFromSamples(pooled, catalog, maxMatches);
}
