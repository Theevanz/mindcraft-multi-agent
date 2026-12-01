/**
 * Resolves Minecraft 1.21.4 block names to 16x16 PNG textures (with biome tinting)
 * and provides perceptual CIELAB color utilities.
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { createCanvas, loadImage } from 'canvas';

const require = createRequire(import.meta.url);
const mcAssetsFactory = require('minecraft-assets');
const mcDataFactory = require('minecraft-data');

export const MC_VERSION = '1.21.4';
const assets = mcAssetsFactory(MC_VERSION);
export const mcData = mcDataFactory(MC_VERSION);

const BIOME_TINTS = {
    oak_leaves: [98, 155, 58],
    jungle_leaves: [89, 174, 48],
    acacia_leaves: [122, 160, 56],
    dark_oak_leaves: [92, 146, 52],
    mangrove_leaves: [108, 156, 58],
    spruce_leaves: [97, 153, 97],
    birch_leaves: [128, 167, 85],
    vine: [98, 155, 58],
    grass_block: [121, 192, 90],
    short_grass: [121, 192, 90],
    tall_grass: [121, 192, 90],
    fern: [121, 192, 90],
    lily_pad: [95, 168, 72],
};

const PLURAL_FIXES = [
    ['stone_brick', 'stone_bricks'],
    ['mossy_stone_brick', 'mossy_stone_bricks'],
    ['cracked_stone_brick', 'cracked_stone_bricks'],
    ['deepslate_brick', 'deepslate_bricks'],
    ['deepslate_tile', 'deepslate_tiles'],
    ['tuff_brick', 'tuff_bricks'],
    ['mud_brick', 'mud_bricks'],
    ['polished_blackstone_brick', 'polished_blackstone_bricks'],
    ['nether_brick', 'nether_bricks'],
    ['red_nether_brick', 'red_nether_bricks'],
    ['prismarine_brick', 'prismarine_bricks'],
    ['end_stone_brick', 'end_stone_bricks'],
    ['quartz_brick', 'quartz_bricks'],
    ['brick', 'bricks'],
    ['resin_brick', 'resin_bricks'],
];

const WOOD_TYPES = [
    'oak', 'spruce', 'birch', 'jungle', 'acacia',
    'dark_oak', 'mangrove', 'cherry', 'bamboo', 'crimson', 'warped', 'pale_oak',
];

const SPECIAL_TEX_MAP = {
    chest: 'oak_planks',
    trapped_chest: 'oak_planks',
    ender_chest: 'obsidian',
    lantern: 'lantern',
    soul_lantern: 'soul_lantern',
    torch: 'torch',
    soul_torch: 'soul_torch',
    redstone_torch: 'redstone_torch',
    glass_pane: 'glass',
    iron_bars: 'iron_bars',
    chain: 'chain',
    campfire: 'campfire_log_lit',
    soul_campfire: 'soul_campfire_log_lit',
    lectern: 'oak_planks',
    composter: 'composter_side',
    bell: 'gold_block',
    anvil: 'anvil',
    chipped_anvil: 'anvil',
    damaged_anvil: 'anvil',
    grindstone: 'grindstone_side',
    stonecutter: 'stonecutter_side',
    loom: 'loom_side',
    cartography_table: 'cartography_table_side1',
    fletching_table: 'fletching_table_side',
    smithing_table: 'smithing_table_side',
    flower_pot: 'flower_pot',
    decorated_pot: 'terracotta',
    bamboo_mosaic_stairs: 'bamboo_mosaic',
    bamboo_mosaic_slab: 'bamboo_mosaic',
    bamboo_stairs: 'bamboo_planks',
    bamboo_slab: 'bamboo_planks',
    bamboo_fence: 'bamboo_planks',
    bamboo_fence_gate: 'bamboo_planks',
    bamboo_door: 'bamboo_door_bottom',
    bamboo_trapdoor: 'bamboo_trapdoor',
    crimson_stem: 'crimson_stem',
    warped_stem: 'warped_stem',
    stripped_crimson_stem: 'stripped_crimson_stem',
    stripped_warped_stem: 'stripped_warped_stem',
    crimson_hyphae: 'crimson_stem',
    warped_hyphae: 'warped_stem',
    stripped_crimson_hyphae: 'stripped_crimson_stem',
    stripped_warped_hyphae: 'stripped_warped_stem',
};

const bufferCache = new Map();
const canvasCache = new Map();

function readPngIfExists(relSubdir, fileBase) {
    if (!fileBase) return null;
    const clean = String(fileBase).replace(/^minecraft:/, '').replace(/^block\//, '').replace(/^item\//, '');
    const p = path.join(assets.directory, relSubdir, `${clean}.png`);
    if (fs.existsSync(p)) return fs.readFileSync(p);
    return null;
}

function resolveFromModel(blockName) {
    const model = assets.blocksModels?.[blockName];
    if (!model?.textures) return null;
    const order = ['side', 'front', 'all', 'texture', 'end', 'top', 'bottom', 'wall', 'pane', 'wool', 'particle', 'cross', 'log'];
    for (const key of order) {
        const ref = model.textures[key];
        if (ref && !ref.startsWith('#')) {
            const buf = readPngIfExists('blocks', ref);
            if (buf) return buf;
        }
    }
    for (const ref of Object.values(model.textures)) {
        if (ref && !ref.startsWith('#')) {
            const buf = readPngIfExists('blocks', ref);
            if (buf) return buf;
        }
    }
    return null;
}

function resolveFromBlockState(blockName) {
    const st = assets.blocksStates?.[blockName];
    if (!st) return null;
    let modelRef = null;
    if (st.variants) {
        const firstVar = Object.values(st.variants)[0];
        const entry = Array.isArray(firstVar) ? firstVar[0] : firstVar;
        modelRef = entry?.model;
    } else if (Array.isArray(st.multipart) && st.multipart[0]) {
        const apply = st.multipart[0].apply;
        const entry = Array.isArray(apply) ? apply[0] : apply;
        modelRef = entry?.model;
    }
    if (!modelRef) return null;
    const modelName = String(modelRef).replace(/^minecraft:/, '').replace(/^block\//, '');
    return resolveFromModel(modelName);
}

function normalizeMaterialStem(blockName) {
    if (SPECIAL_TEX_MAP[blockName]) return SPECIAL_TEX_MAP[blockName];
    if (blockName.endsWith('_stained_glass_pane')) {
        return blockName.replace(/_pane$/, '');
    }
    if (blockName.endsWith('_wood')) {
        return blockName.replace(/_wood$/, '_log');
    }
    if (blockName.endsWith('_carpet')) {
        return blockName.replace(/_carpet$/, '_wool');
    }
    if (blockName === 'moss_carpet') return 'moss_block';
    if (blockName === 'pale_moss_carpet') return 'pale_moss_block';

    // Handle _stairs, _slab, _wall, _fence, _fence_gate, _door, _trapdoor
    const suffixes = ['_stairs', '_slab', '_wall', '_fence_gate', '_fence'];
    for (const suf of suffixes) {
        if (blockName.endsWith(suf)) {
            let stem = blockName.slice(0, -suf.length);
            if (WOOD_TYPES.includes(stem)) return `${stem}_planks`;
            for (const [sing, plur] of PLURAL_FIXES) {
                if (stem === sing) return plur;
            }
            if (stem.startsWith('waxed_')) stem = stem.slice('waxed_'.length);
            return stem;
        }
    }
    if (blockName.startsWith('waxed_')) {
        return blockName.slice('waxed_'.length);
    }
    return blockName;
}

/**
 * Resolve a block name to a raw 16x16 PNG buffer (or null if unavailable).
 */
export function resolveBlockTextureBuffer(rawName) {
    const blockName = String(rawName || '').split('[')[0].trim().toLowerCase();
    if (!blockName || blockName === 'air') return null;
    if (bufferCache.has(blockName)) return bufferCache.get(blockName);

    let buf = null;

    // 1. textureContent data URL
    const tc = assets.textureContent?.[blockName]?.texture;
    if (typeof tc === 'string' && tc.startsWith('data:image')) {
        buf = Buffer.from(tc.split(',')[1], 'base64');
    }

    // 2. Direct model / blockState lookup
    if (!buf) buf = resolveFromModel(blockName);
    if (!buf) buf = resolveFromBlockState(blockName);

    // 3. Direct file candidates in blocks/
    if (!buf) {
        const candidates = [
            blockName,
            `${blockName}_side`,
            `${blockName}_front`,
            `${blockName}_top`,
            `${blockName}_bottom`,
            `${blockName}_end`,
        ];
        for (const c of candidates) {
            buf = readPngIfExists('blocks', c);
            if (buf) break;
        }
    }

    // 4. Normalized material stem fallback (stairs/slabs/walls/fences/wood)
    if (!buf) {
        const stem = normalizeMaterialStem(blockName);
        if (stem !== blockName) {
            const stemTc = assets.textureContent?.[stem]?.texture;
            if (typeof stemTc === 'string' && stemTc.startsWith('data:image')) {
                buf = Buffer.from(stemTc.split(',')[1], 'base64');
            }
            if (!buf) buf = resolveFromModel(stem);
            if (!buf) buf = resolveFromBlockState(stem);
            if (!buf) {
                for (const c of [stem, `${stem}_side`, `${stem}_front`, `${stem}_top`]) {
                    buf = readPngIfExists('blocks', c);
                    if (buf) break;
                }
            }
        }
    }

    // 5. Fallback to items/ (e.g. doors, lanterns, chains, iron_bars)
    if (!buf) {
        buf = readPngIfExists('items', blockName);
    }

    bufferCache.set(blockName, buf);
    return buf;
}

/**
 * Load a 16x16 tinted Canvas for a block (cached). Returns null if no texture found.
 */
export async function loadBlockTextureCanvas(rawName) {
    const blockName = String(rawName || '').split('[')[0].trim().toLowerCase();
    if (canvasCache.has(blockName)) return canvasCache.get(blockName);

    const buf = resolveBlockTextureBuffer(blockName);
    if (!buf) {
        canvasCache.set(blockName, null);
        return null;
    }

    const img = await loadImage(buf);
    const size = 16;
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, size, size);

    const tint = BIOME_TINTS[blockName];
    if (tint) {
        const imgData = ctx.getImageData(0, 0, size, size);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 0) continue;
            d[i] = Math.round((d[i] * tint[0]) / 255);
            d[i + 1] = Math.round((d[i + 1] * tint[1]) / 255);
            d[i + 2] = Math.round((d[i + 2] * tint[2]) / 255);
        }
        ctx.putImageData(imgData, 0, 0);
    }

    canvasCache.set(blockName, canvas);
    return canvas;
}

export function rgbToHex(r, g, b) {
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return '#' + [clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function rgbToHsl(r, g, b) {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
        else if (max === gn) h = (bn - rn) / d + 2;
        else h = (rn - gn) / d + 4;
        h /= 6;
    }
    return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

export function rgbToLab(r, g, b) {
    const toLinear = (c) => {
        const v = c / 255;
        return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    const rl = toLinear(r), gl = toLinear(g), bl = toLinear(b);
    const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
    const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.00000;
    const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(x), fy = f(y), fz = f(z);
    return [
        Number((116 * fy - 16).toFixed(2)),
        Number((500 * (fx - fy)).toFixed(2)),
        Number((200 * (fy - fz)).toFixed(2)),
    ];
}

export function labDistance(a, b) {
    const dl = a[0] - b[0];
    const da = a[1] - b[1];
    const db = a[2] - b[2];
    return Math.sqrt(dl * dl + da * da + db * db);
}
