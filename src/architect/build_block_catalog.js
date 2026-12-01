/**
 * Builds the Minecraft 1.21.4 Block Descriptor Catalog from local minecraft-data
 * and minecraft-assets textures.
 *
 * Outputs:
 * - data/block_descriptors.json        (full machine-readable catalog)
 * - data/block_descriptors.md          (human-readable reference)
 * - data/architect_palette_core.txt    (compressed ~1.5k-token staples prompt sheet)
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
    MC_VERSION,
    mcData,
    loadBlockTextureCanvas,
    rgbToHex,
    rgbToHsl,
    rgbToLab,
    labDistance,
} from './texture_resolver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.join(REPO_ROOT, 'data');

const EXCLUDED_EXACT = new Set([
    'air', 'cave_air', 'void_air', 'barrier', 'light', 'bedrock',
    'command_block', 'repeating_command_block', 'chain_command_block',
    'structure_block', 'structure_void', 'jigsaw', 'spawner', 'trial_spawner', 'vault',
    'water', 'lava', 'fire', 'soul_fire', 'nether_portal', 'end_portal', 'end_portal_frame',
    'end_gateway', 'piston', 'sticky_piston', 'piston_head', 'moving_piston',
    'observer', 'dispenser', 'dropper', 'hopper', 'repeater', 'comparator',
    'daylight_detector', 'target', 'tnt', 'tripwire', 'tripwire_hook',
    'farmland', 'dirt_path', 'frosted_ice', 'bubble_column', 'powder_snow', 'cobweb',
    'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'frogspawn', 'sniffer_egg',
    'turtle_egg', 'dragon_egg', 'beehive', 'bee_nest', 'bamboo', 'cactus',
    'sugar_cane', 'cocoa', 'wheat', 'carrots', 'potatoes', 'beetroots',
    'sweet_berry_bush', 'spore_blossom', 'hanging_roots', 'pointed_dripstone',
    'scaffolding', 'slime_block', 'honey_block', 'calibrated_sculk_sensor', 'sculk_sensor',
    'sculk_shrieker', 'sculk_catalyst', 'sculk_vein', 'decorated_pot', 'suspicious_sand',
    'suspicious_gravel', 'budding_amethyst', 'small_amethyst_bud', 'medium_amethyst_bud',
    'large_amethyst_bud', 'amethyst_cluster', 'conduit', 'beacon', 'end_rod',
    'lightning_rod', 'respawn_anchor', 'lodestone', 'enchanting_table', 'brewing_stand',
    'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron',
    'dragon_head', 'dragon_wall_head', 'player_head', 'player_wall_head',
    'zombie_head', 'zombie_wall_head', 'skeleton_skull', 'skeleton_wall_skull',
    'wither_skeleton_skull', 'wither_skeleton_wall_skull', 'creeper_head', 'creeper_wall_head',
    'piglin_head', 'piglin_wall_head', 'crafter', 'heavy_core', 'ominous_banner',
    'redstone_wire', 'redstone_lamp', 'note_block', 'jukebox', 'lever', 'bell',
    'chorus_flower', 'chorus_plant', 'melon', 'pumpkin', 'carved_pumpkin', 'jack_o_lantern',
    'dried_kelp_block', 'slime_block', 'sponge', 'wet_sponge', 'cake', 'creaking_heart',
]);

const EXCLUDED_PREFIXES = [
    'potted_', 'infested_', 'raw_', 'waxed_', 'small_', 'big_', 'tall_', 'short_',
    'pitcher_', 'torchflower', 'stripped_bamboo', 'heavy_weighted_', 'light_weighted_',
    'cracked_polished_',
];

const EXCLUDED_SUBSTRINGS = [
    '_wall_torch', '_wall_sign', '_hanging_sign', '_sign', '_banner', '_bed',
    '_shulker_box', '_coral', '_sapling', '_stem', '_cake', '_candle',
    '_rail', '_pressure_plate', '_button', '_ore', 'amethyst_bud',
    'glazed_terracotta', 'command_block', 'copper_bulb', 'copper_grate',
    'frogspawn', 'azalea_bush', 'dead_bush', 'tulip', 'orchid', 'dandelion',
    'poppy', 'allium', 'cornflower', 'lily_of', 'wither_rose', 'sunflower',
    'lilac', 'rose_bush', 'peony', 'fern', 'mushroom', 'crimson_fungus',
    'warped_fungus', 'crimson_roots', 'warped_roots', 'nether_sprouts',
    'twisting_vines', 'weeping_vines', 'glow_lichen', 'pink_petals', 'leaf_litter',
    'wildflowers', 'bush', 'eyeblossom', 'resin_clump', 'cactus_flower',
];

const GRAVITY_BLOCKS = new Set([
    'sand', 'red_sand', 'gravel', 'anvil', 'chipped_anvil', 'damaged_anvil',
    'white_concrete_powder', 'orange_concrete_powder', 'magenta_concrete_powder',
    'light_blue_concrete_powder', 'yellow_concrete_powder', 'lime_concrete_powder',
    'pink_concrete_powder', 'gray_concrete_powder', 'light_gray_concrete_powder',
    'cyan_concrete_powder', 'purple_concrete_powder', 'blue_concrete_powder',
    'brown_concrete_powder', 'green_concrete_powder', 'red_concrete_powder',
    'black_concrete_powder',
]);

const CURATED_DESCRIPTIONS = {
    // Stone & Masonry
    stone: 'Smooth cool neutral grey natural rock, uniform fine grain.',
    cobblestone: 'Rough grey angular stone rubble with dark mortar cracks; rustic foundation.',
    mossy_cobblestone: 'Rough grey cobblestone speckled with bright green moss patches; aged/overgrown base.',
    stone_bricks: 'Clean cut grey rectangular masonry blocks with crisp mortar lines.',
    mossy_stone_bricks: 'Cut grey stone bricks accented with green moss in cracks; weathered medieval/cottage look.',
    cracked_stone_bricks: 'Cut grey stone bricks with dark fracture lines for subtle wear.',
    chiseled_stone_bricks: 'Ornate grey carved concentric square stone trim block.',
    andesite: 'Cool medium-grey speckled stone; great natural transition with stone bricks.',
    polished_andesite: 'Smooth framed cool-grey stone tile with subtle beveled edge.',
    diorite: 'Bright white-grey speckled stone resembling lime-wash or rough stucco.',
    polished_diorite: 'Smooth bright pale-grey stone tile.',
    granite: 'Warm speckled pink-terracotta natural stone.',
    polished_granite: 'Smooth warm pinkish-brown stone tile.',
    smooth_stone: 'Very pale clean grey stone with thin horizontal seam; ideal for chimney shafts & sills.',
    calcite: 'Crisp warm-white marble-like stone with delicate light-grey veining; clean plaster.',
    tuff: 'Muted olive-charcoal volcanic stone; muted earthy grey-green.',
    tuff_bricks: 'Dark muted grey-olive cut bricks with neat mortar lines.',
    polished_tuff: 'Smooth dark muted olive-grey stone tile.',
    deepslate: 'Dark slate-grey layered stone.',
    cobbled_deepslate: 'Dark charcoal rough stone; strong dark slate roof or heavy base.',
    deepslate_bricks: 'Deep charcoal-grey cut stone bricks.',
    deepslate_tiles: 'Dark slate shingled tiles; ideal for dark cottage/gothic roofs.',
    bricks: 'Classic warm reddish-orange clay bricks with pale mortar.',
    mud_bricks: 'Warm earthy tan-brown sun-dried adobe bricks.',
    packed_mud: 'Warm dusty brown textured earthen plaster.',
    sandstone: 'Warm pale sandy-yellow layered stone.',
    smooth_sandstone: 'Clean warm cream-sandstone surface.',
    quartz_block: 'Bright pure white smooth architectural stone.',
    quartz_pillar: 'Fluted pure white vertical stone column.',
    prismarine_bricks: 'Teal-aqua cut stone tiles.',
    dark_prismarine: 'Deep dark teal-green tiled stone.',
    blackstone: 'Very dark near-black volcanic stone.',
    polished_blackstone_bricks: 'Near-black cut masonry bricks.',

    // Terracotta (Muted Plaster / Stucco tones!)
    terracotta: 'Warm burnt orange-brown matte baked clay; rustic Mediterranean or chimney cap.',
    white_terracotta: 'Warm creamy off-white / pale peach-tinted plaster.',
    light_gray_terracotta: 'Muted warm taupe-grey matte plaster.',
    gray_terracotta: 'Dark warm brownish-charcoal matte plaster.',
    black_terracotta: 'Deep warm espresso-charcoal matte clay.',
    brown_terracotta: 'Rich muted earth-brown matte clay.',
    red_terracotta: 'Muted dusty brick-red matte clay.',
    orange_terracotta: 'Warm muted burnt-orange terracotta; great chimney cap or warm roof accent.',
    yellow_terracotta: 'Warm ochre-mustard matte plaster.',
    lime_terracotta: 'Muted olive-sage green matte clay.',
    green_terracotta: 'Muted dark moss-green matte clay.',
    cyan_terracotta: 'Muted slate blue-grey matte clay (reads as weathered blue-grey plaster).',
    light_blue_terracotta: 'Muted dusty slate-blue / blue-grey matte clay; classic weathered cottage plaster!',
    blue_terracotta: 'Muted dusty slate-indigo matte clay.',
    purple_terracotta: 'Muted dusty plum-grey matte clay.',
    magenta_terracotta: 'Muted dusty rose-mauve matte clay.',
    pink_terracotta: 'Muted dusty salmon-rose matte clay.',

    // Concrete (Clean solid flat colors)
    white_concrete: 'Clean crisp bright white smooth plaster.',
    light_gray_concrete: 'Flat smooth cool light-grey plaster.',
    gray_concrete: 'Flat dark neutral grey concrete.',
    black_concrete: 'Pure matte jet-black block (avoid for windows/doors; use dark glass or air).',
    light_blue_concrete: 'Bright vivid sky-blue smooth block (much brighter than light_blue_terracotta).',
    cyan_concrete: 'Saturated teal-cyan smooth block.',
    orange_concrete: 'Bright vivid orange smooth block.',

    // Wood & Timber
    oak_planks: 'Light golden-tan / honey horizontal wood planks (#a2834f); brighter and paler than spruce.',
    oak_log: 'Medium-brown vertical bark log with light golden-tan ring ends.',
    stripped_oak_log: 'Smooth light golden-tan debarked timber beam.',
    spruce_planks: 'Medium milk-chocolate brown wood planks (#735531); classic medieval/rustic timber (darker than oak, lighter than dark_oak).',
    spruce_log: 'Dark warm-brown rough bark log; strong rustic/medieval timber frame.',
    stripped_spruce_log: 'Smooth medium milk-chocolate brown debarked timber beam.',
    birch_planks: 'Very pale cream-blonde wood planks.',
    stripped_birch_log: 'Smooth pale cream timber beam.',
    acacia_planks: 'Vibrant warm orange-terracotta wood planks; stands out as warm orange trim/eaves.',
    acacia_log: 'Silver-grey outer bark with bright orange wood end.',
    stripped_acacia_log: 'Smooth warm orange-amber debarked timber.',
    dark_oak_planks: 'Very dark espresso / dark-chocolate brown wood planks (#432b14).',
    dark_oak_log: 'Very dark espresso-black bark log.',
    stripped_dark_oak_log: 'Smooth very dark espresso-brown timber post.',
    mangrove_planks: 'Rich deep reddish-mahogany wood planks.',
    cherry_planks: 'Soft pale pastel-pink wood planks.',
    jungle_planks: 'Warm pinkish-tan tropical wood planks.',

    // Glass & Openings
    glass: 'Clear transparent glass block with pale edge highlight.',
    glass_pane: 'Thin clear glass pane.',
    black_stained_glass: 'Very dark translucent smoked glass block.',
    black_stained_glass_pane: 'Thin dark smoked glass pane; ideal for dark cottage windows.',
    gray_stained_glass_pane: 'Thin medium-dark tinted glass pane.',
    tinted_glass: 'Very dark purple-charcoal opaque-looking glass block.',
    oak_door: 'Light golden-tan wooden door with 2x2 top window grid (2 blocks tall; place bottom half only).',
    spruce_door: 'Medium milk-chocolate brown solid vertical-plank medieval door with dark iron bands and ring handle, no windows (2 blocks tall).',
    dark_oak_door: 'Very dark espresso / dark-chocolate solid panelled door with brass handle, no windows (2 blocks tall).',
    acacia_door: 'Warm orange-terracotta slatted wooden door (2 blocks tall).',
    birch_door: 'Pale cream-blonde wooden door with woven top lattice panel (2 blocks tall).',

    // Foliage & Overgrowth
    oak_leaves: 'Lush medium-green leafy foliage bush/hedge; needs persistent=true.',
    spruce_leaves: 'Darker cool pine-green foliage; needs persistent=true.',
    birch_leaves: 'Bright yellow-green leafy foliage; needs persistent=true.',
    azalea_leaves: 'Rich vibrant deep-green dense hedge foliage; needs persistent=true.',
    flowering_azalea_leaves: 'Deep-green foliage dotted with tiny pink blossoms; needs persistent=true.',
    moss_block: 'Lush velvety medium-green moss cube.',
    moss_carpet: 'Thin velvety green moss layer on top of blocks/planters.',

    // Lighting & Exterior Props
    lantern: 'Warm glowing iron lantern (hangs under fence/eaves with hanging=true or sits on ground).',
    torch: 'Wooden stick with warm flickering flame.',
    barrel: 'Cozy banded wooden storage barrel; great stacked beside cottages.',
    chest: 'Classic wooden treasure/storage chest with iron latch.',
    bookshelf: 'Oak frame filled with colorful book spines.',
    hay_block: 'Golden straw bale tied with red twine.',
    flower_pot: 'Small terracotta plant pot.',
};

function isExcluded(name) {
    if (EXCLUDED_EXACT.has(name)) return true;
    if (EXCLUDED_PREFIXES.some((p) => name.startsWith(p))) return true;
    if (EXCLUDED_SUBSTRINGS.some((s) => name.includes(s))) return true;
    if (name.includes('command') || name.includes('debug') || name.includes('waxed_')) return true;
    return false;
}

function classifyShape(name) {
    if (name.endsWith('_stairs')) return 'stairs';
    if (name.endsWith('_slab')) return 'slab';
    if (name.endsWith('_wall')) return 'wall';
    if (name.endsWith('_fence_gate')) return 'fence_gate';
    if (name.endsWith('_fence')) return 'fence';
    if (name.endsWith('_door')) return 'door';
    if (name.endsWith('_trapdoor')) return 'trapdoor';
    if (name.endsWith('_pane') || name === 'iron_bars') return 'pane';
    if (name.endsWith('_leaves') || name === 'vine') return 'foliage';
    if (name.endsWith('_carpet')) return 'carpet';
    if (name.includes('lantern') || name.includes('torch') || name === 'glowstone' || name === 'sea_lantern' || name === 'shroomlight' || name.includes('froglight')) return 'light';
    if (['barrel', 'chest', 'trapped_chest', 'ender_chest', 'crafting_table', 'furnace', 'smoker', 'blast_furnace', 'bookshelf', 'chiseled_bookshelf', 'flower_pot', 'composter', 'chain', 'ladder', 'campfire', 'soul_campfire'].includes(name)) return 'prop';
    return 'full_block';
}

function classifyFamily(name) {
    if (name.endsWith('_concrete')) return 'concrete';
    if (name.endsWith('_concrete_powder')) return 'concrete_powder';
    if (name.includes('terracotta')) return 'terracotta';
    if (name.endsWith('_wool') || name.endsWith('_carpet') && !name.includes('moss')) return 'wool';
    if (name.includes('glass') || name === 'iron_bars') return 'glass';
    if (name.includes('leaves') || name.includes('moss') || name === 'vine' || name === 'grass_block') return 'foliage';
    if (name.includes('copper')) return 'copper';
    if (name.includes('prismarine')) return 'prismarine';
    if (name.includes('quartz')) return 'quartz';
    if (name.includes('sandstone')) return 'sandstone';
    if (name.includes('deepslate')) return 'deepslate';
    if (name.includes('tuff')) return 'tuff';
    if (name.includes('blackstone') || name.includes('basalt') || name.includes('nether')) return 'dark_stone';
    if (['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'bamboo', 'crimson', 'warped', 'pale_oak'].some((w) => name.startsWith(w + '_'))) return 'wood';
    if (name.includes('stone') || name.includes('brick') || name.includes('granite') || name.includes('diorite') || name.includes('andesite') || name.includes('calcite') || name.includes('mud')) return 'stone';
    if (['lantern', 'soul_lantern', 'torch', 'soul_torch', 'glowstone', 'sea_lantern', 'shroomlight'].includes(name) || name.includes('froglight')) return 'lighting';
    return 'misc';
}

function describeTone(hsl, hex) {
    const [h, s, l] = hsl;
    if (l >= 85 && s < 20) return 'very pale white';
    if (l <= 18 && s < 20) return 'near-black dark charcoal';
    if (s < 14) {
        if (l > 65) return 'light neutral grey';
        if (l > 40) return 'medium neutral grey';
        return 'dark neutral grey';
    }
    let hueName = 'red';
    if (h >= 15 && h < 42) hueName = l < 40 ? 'brown' : 'orange-tan';
    else if (h >= 42 && h < 68) hueName = 'warm yellow';
    else if (h >= 68 && h < 155) hueName = 'green';
    else if (h >= 155 && h < 195) hueName = 'teal-cyan';
    else if (h >= 195 && h < 250) hueName = s < 35 ? 'slate blue-grey' : 'blue';
    else if (h >= 250 && h < 295) hueName = 'purple';
    else if (h >= 295 && h < 340) hueName = 'pink-magenta';
    const shade = l > 70 ? 'pale' : l < 35 ? 'deep dark' : 'medium';
    const sat = s < 30 ? 'muted ' : s > 65 ? 'vivid ' : '';
    return `${shade} ${sat}${hueName} (${hex})`;
}

function buildDescription(name, displayName, shape, family, hsl, hex, roughness) {
    if (CURATED_DESCRIPTIONS[name]) return CURATED_DESCRIPTIONS[name];
    const feel = roughness < 10 ? 'smooth' : roughness < 22 ? 'lightly textured' : 'rough/speckled';
    const tone = describeTone(hsl, hex);
    const shapeLabel = shape === 'full_block' ? 'solid block' : shape.replace('_', ' ');
    return `${displayName}: ${feel} ${tone} ${shapeLabel} (${family}).`;
}

function scaleRgbHex(rgb, factor) {
    return rgbToHex(
        Math.max(0, Math.min(255, Math.round(rgb[0] * factor))),
        Math.max(0, Math.min(255, Math.round(rgb[1] * factor))),
        Math.max(0, Math.min(255, Math.round(rgb[2] * factor)))
    );
}

function extractDominantSwatches(pixels, maxK = 3) {
    if (!pixels || pixels.length === 0) return [];
    const samples = pixels.map(([r, g, b]) => ({
        rgb: [r, g, b],
        lab: rgbToLab(r, g, b),
    }));
    const actualK = Math.min(maxK, samples.length);
    const sorted = [...samples].sort((a, b) => a.lab[0] - b.lab[0] || a.lab[1] - b.lab[1] || a.lab[2] - b.lab[2]);
    let centroids = [];
    for (let i = 0; i < actualK; i++) {
        const idx = Math.floor(((i + 0.5) * sorted.length) / actualK);
        centroids.push([...sorted[idx].lab]);
    }
    const assign = new Int32Array(samples.length);
    for (let iter = 0; iter < 8; iter++) {
        const sums = Array.from({ length: actualK }, () => [0, 0, 0, 0]);
        for (let i = 0; i < samples.length; i++) {
            let best = 0;
            let bestD = Infinity;
            for (let c = 0; c < actualK; c++) {
                const d = labDistance(samples[i].lab, centroids[c]);
                if (d < bestD) { bestD = d; best = c; }
            }
            assign[i] = best;
            const s = sums[best];
            s[0] += samples[i].lab[0];
            s[1] += samples[i].lab[1];
            s[2] += samples[i].lab[2];
            s[3]++;
        }
        for (let c = 0; c < actualK; c++) {
            const s = sums[c];
            if (s[3] > 0) centroids[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
        }
    }

    const rawClusters = Array.from({ length: actualK }, () => ({
        count: 0, rgbSum: [0, 0, 0], labSum: [0, 0, 0],
    }));
    for (let i = 0; i < samples.length; i++) {
        const cl = rawClusters[assign[i]];
        cl.count++;
        cl.rgbSum[0] += samples[i].rgb[0];
        cl.rgbSum[1] += samples[i].rgb[1];
        cl.rgbSum[2] += samples[i].rgb[2];
        cl.labSum[0] += samples[i].lab[0];
        cl.labSum[1] += samples[i].lab[1];
        cl.labSum[2] += samples[i].lab[2];
    }

    const sortedClusters = rawClusters
        .filter((c) => c.count > 0)
        .map((c) => ({
            count: c.count,
            rgb: [c.rgbSum[0] / c.count, c.rgbSum[1] / c.count, c.rgbSum[2] / c.count],
            lab: [c.labSum[0] / c.count, c.labSum[1] / c.count, c.labSum[2] / c.count],
        }))
        .sort((a, b) => b.count - a.count);

    const merged = [];
    for (const cl of sortedClusters) {
        const target = merged.find((m) => labDistance(m.lab, cl.lab) < 8);
        if (target) {
            const total = target.count + cl.count;
            target.rgb = [
                (target.rgb[0] * target.count + cl.rgb[0] * cl.count) / total,
                (target.rgb[1] * target.count + cl.rgb[1] * cl.count) / total,
                (target.rgb[2] * target.count + cl.rgb[2] * cl.count) / total,
            ];
            target.lab = rgbToLab(Math.round(target.rgb[0]), Math.round(target.rgb[1]), Math.round(target.rgb[2]));
            target.count = total;
        } else {
            merged.push({ ...cl });
        }
    }
    merged.sort((a, b) => b.count - a.count);

    const totalPixels = merged.reduce((acc, c) => acc + c.count, 0);
    let kept = merged.filter((c) => (c.count / totalPixels) * 100 >= 5);
    if (kept.length === 0 && merged.length > 0) kept = [merged[0]];

    const keptTotal = kept.reduce((acc, c) => acc + c.count, 0);
    const swatches = kept.map((c) => ({
        hex: rgbToHex(Math.round(c.rgb[0]), Math.round(c.rgb[1]), Math.round(c.rgb[2])),
        pct: Math.round((c.count / keptTotal) * 100),
    }));
    const pctSum = swatches.reduce((acc, s) => acc + s.pct, 0);
    if (swatches.length > 0 && pctSum !== 100) {
        swatches[0].pct += 100 - pctSum;
    }
    return swatches;
}

const WOOD_MILLWORK_LABELS = {
    oak: 'light golden-tan / honey',
    spruce: 'medium milk-chocolate brown',
    dark_oak: 'very dark espresso chocolate',
    birch: 'pale cream-blonde',
    acacia: 'warm orange-terracotta',
    jungle: 'warm pinkish-tan',
    mangrove: 'deep reddish-mahogany',
    cherry: 'soft pastel pink',
    pale_oak: 'very pale warm-white',
    bamboo: 'warm golden-yellow',
};

function buildColorProfile(name, { rgb, hex, hsl, lab, dominant_swatches }) {
    const [h] = hsl;
    const [L, a, b] = lab;
    const chroma = Number(Math.hypot(a, b).toFixed(1));

    const value = L < 24 ? 'very_dark'
        : L < 42 ? 'medium_dark'
        : L < 62 ? 'medium'
        : L < 80 ? 'light'
        : 'very_light';

    const saturation = chroma < 6 ? 'achromatic'
        : chroma < 18 ? 'muted'
        : chroma < 38 ? 'moderate'
        : 'vivid';

    let hue_group;
    if (chroma < 6) {
        hue_group = L >= 82 ? 'white' : L <= 18 ? 'black' : 'grey';
    } else if (h >= 15 && h < 44) {
        if (L < 43) hue_group = 'brown';
        else if (h >= 34) hue_group = 'tan';
        else if (chroma >= 36) hue_group = 'orange';
        else hue_group = 'tan';
    } else if (h >= 44 && h < 68) {
        hue_group = (L >= 65 && chroma < 35) ? 'tan' : 'yellow';
    } else if (h >= 68 && h < 155) {
        hue_group = 'green';
    } else if (h >= 155 && h < 195) {
        hue_group = 'teal';
    } else if (h >= 195 && h < 258) {
        hue_group = 'blue';
    } else if (h >= 258 && h < 300) {
        hue_group = 'purple';
    } else if (h >= 300 && h < 342) {
        hue_group = 'pink';
    } else {
        hue_group = L >= 65 ? 'pink' : 'red';
    }

    let temperature;
    if (chroma < 4) {
        temperature = 'neutral';
    } else if (['red', 'orange', 'brown', 'tan', 'yellow', 'pink'].includes(hue_group)) {
        temperature = 'warm';
    } else if (['blue', 'teal', 'purple'].includes(hue_group)) {
        temperature = 'cool';
    } else if (hue_group === 'green') {
        temperature = h >= 115 ? 'cool' : 'warm';
    } else {
        temperature = b > 3 ? 'warm' : b < -3 ? 'cool' : 'neutral';
    }

    const lighting_variants = {
        sunlit_hex: scaleRgbHex(rgb, 1.15),
        top_hex: hex,
        side_ns_hex: scaleRgbHex(rgb, 0.8),
        side_ew_hex: scaleRgbHex(rgb, 0.6),
    };

    let woodSpecies = null;
    const mw = name.match(/^(?:stripped_)?(dark_oak|pale_oak|oak|spruce|birch|acacia|jungle|mangrove|cherry|bamboo)_(planks|stairs|slab|fence|fence_gate|door|trapdoor)$/);
    const sw = name.match(/^stripped_(dark_oak|pale_oak|oak|spruce|birch|acacia|jungle|mangrove|cherry|bamboo)_(log|wood)$/);
    if (mw) woodSpecies = mw[1];
    else if (sw) woodSpecies = sw[1];
    else if (name.startsWith('bamboo_mosaic')) woodSpecies = 'bamboo';

    let label;
    if (woodSpecies && WOOD_MILLWORK_LABELS[woodSpecies]) {
        label = WOOD_MILLWORK_LABELS[woodSpecies];
    } else {
        const valStr = value.replace('_', '-');
        const satStr = (saturation === 'muted' || saturation === 'vivid') ? saturation : '';
        const isNeutralHue = hue_group === 'grey' || hue_group === 'white' || hue_group === 'black';
        const tempStr = (isNeutralHue || hue_group === 'green') ? temperature : '';
        label = isNeutralHue
            ? [valStr, tempStr, hue_group].filter(Boolean).join(' ')
            : [satStr, valStr, tempStr, hue_group].filter(Boolean).join(' ');
    }

    return {
        label,
        hue_group,
        value,
        saturation,
        temperature,
        chroma,
        lighting_variants,
        dominant_swatches,
    };
}

async function computeTextureMetrics(blockName) {
    const canvas = await loadBlockTextureCanvas(blockName);
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let rSum = 0, gSum = 0, bSum = 0, count = 0;
    const pixels = [];
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 96) continue;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        rSum += r; gSum += g; bSum += b;
        count++;
        pixels.push([r, g, b]);
    }
    if (count === 0) return null;
    const rMean = rSum / count, gMean = gSum / count, bMean = bSum / count;
    let varSum = 0;
    for (const [r, g, b] of pixels) {
        varSum += (r - rMean) ** 2 + (g - gMean) ** 2 + (b - bMean) ** 2;
    }
    const roughness = Number(Math.sqrt(varSum / (count * 3)).toFixed(1));
    const rgb = [Math.round(rMean), Math.round(gMean), Math.round(bMean)];
    return {
        rgb,
        hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
        hsl: rgbToHsl(rgb[0], rgb[1], rgb[2]),
        lab: rgbToLab(rgb[0], rgb[1], rgb[2]),
        roughness,
        dominant_swatches: extractDominantSwatches(pixels, 3),
    };
}

function buildCorePaletteText(blocks) {
    const lines = [
        '### COMPRESSED ARCHITECTURAL STAPLES (Minecraft 1.21.4)',
        'Use exact plain block IDs (no "minecraft:" prefix). State tags like [facing=north], [axis=y], [half=bottom], [hanging=true] are added automatically by the compiler when appropriate.',
        '',
        'WOOD SETS (each has *_planks, *_stairs, *_slab, *_fence, *_fence_gate, *_trapdoor, *_door, *_log, stripped_*_log):',
        '- oak (#a2834f): light golden-tan / honey planks (paler than spruce; oak_door has 2x2 top windows) | stripped_oak_log: light golden-tan beam',
        '- spruce (#735531): medium milk-chocolate brown planks (classic medieval timber; spruce_door is solid iron-banded planks, no windows) | stripped_spruce_log: medium milk-chocolate beam',
        '- dark_oak (#432b14): very dark espresso / dark-chocolate planks & logs (dark_oak_door is dark panelled, no windows)',
        '- birch (#c0af79): pale cream-blonde planks & white spotted bark | stripped_birch_log: pale cream beam',
        '- acacia (#a85a32): warm orange-terracotta planks | stripped_acacia_log: warm orange beam',
        '- jungle (#a07351): warm pinkish-tan planks | mangrove (#763631): deep reddish-mahogany planks | cherry (#e3b3ad): soft pastel pink planks | pale_oak (#e4dad8): pale warm-white planks',
        '',
        'STONE & MASONRY SETS (most have block, *_stairs, *_slab, *_wall):',
        '- Cool Grey: stone, cobblestone, mossy_cobblestone, stone_bricks, mossy_stone_bricks, cracked_stone_bricks, chiseled_stone_bricks, andesite, polished_andesite, smooth_stone',
        '- Pale / White: diorite, polished_diorite, calcite (warm white plaster), quartz_block, quartz_pillar, smooth_sandstone, sandstone',
        '- Dark / Slate: cobbled_deepslate, deepslate_bricks, deepslate_tiles (dark shingled roof), tuff, tuff_bricks (muted olive-grey), blackstone, polished_blackstone_bricks',
        '- Warm / Brick: bricks (red-orange clay), mud_bricks (earthy tan), packed_mud, granite, polished_granite',
        '',
        'PLASTER / WALL COLOR BLOCKS:',
        '- Terracotta (muted matte plaster — best for painted stucco/terracotta walls): white_terracotta (cream), light_gray_terracotta (taupe), gray_terracotta (warm charcoal), terracotta (burnt sienna), orange_terracotta (burnt orange), yellow_terracotta (ochre), cyan_terracotta (muted blue-grey), light_blue_terracotta (matte slate-blue), brown_terracotta, red_terracotta, green_terracotta',
        '- Concrete (bright crisp flat plaster): white_concrete, light_gray_concrete, gray_concrete, light_blue_concrete, etc. (NEVER use black_concrete for dark openings!)',
        '',
        'OPENINGS, FOLIAGE & EXTERIOR PROPS:',
        '- Windows: glass_pane (clear), black_stained_glass_pane (dark smoked window), gray_stained_glass_pane, tinted_glass, iron_bars',
        '- Doors: use fill="air" for open 2x3 doorways, or oak_door / spruce_door / dark_oak_door / acacia_door for closed doors',
        '- Awnings / Porch Trim: *_trapdoor (thin top/bottom overhang), *_slab (half-height canopy), *_fence, *_fence_gate, stone_brick_wall, brick_wall',
        '- Foliage: oak_leaves (lush medium green bush/hedge), spruce_leaves (dark pine), birch_leaves (bright green), azalea_leaves (dense rich green), flowering_azalea_leaves (with pink blossoms), moss_block, moss_carpet',
        '- Props & Lighting: lantern (warm iron lantern, hanging=true under fence/eaves), torch, barrel (cozy banded wood barrel), chest, bookshelf, hay_block, campfire, flower_pot',
    ];
    return lines.join('\n');
}

async function main() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const allBlocks = Object.values(mcData.blocksByName);
    const catalog = [];
    let missingTex = 0;

    for (const blk of allBlocks) {
        if (isExcluded(blk.name)) continue;
        // Require a matching placeable item in 1.21.4
        if (!mcData.itemsByName[blk.name]) continue;

        const metrics = await computeTextureMetrics(blk.name);
        if (!metrics) {
            missingTex++;
            continue;
        }

        const shape = classifyShape(blk.name);
        const family = classifyFamily(blk.name);
        const supportedStates = (blk.states || [])
            .map((s) => s.name)
            .filter((s) => ['facing', 'half', 'axis', 'type', 'hanging'].includes(s));

        const gravity = GRAVITY_BLOCKS.has(blk.name);
        const handBuildSafe = !gravity;
        const description = buildDescription(
            blk.name,
            blk.displayName,
            shape,
            family,
            metrics.hsl,
            metrics.hex,
            metrics.roughness
        );

        const colorProfile = buildColorProfile(blk.name, metrics);

        catalog.push({
            id: blk.name,
            displayName: blk.displayName,
            shape,
            family,
            rgb: metrics.rgb,
            hex: metrics.hex,
            hsl: metrics.hsl,
            lab: metrics.lab,
            roughness: metrics.roughness,
            color_profile: colorProfile,
            transparent: Boolean(blk.transparent),
            emitLight: blk.emitLight || 0,
            gravity,
            supported_states: supportedStates,
            hand_build_safe: handBuildSafe,
            description,
        });
    }

    catalog.sort((a, b) => a.family.localeCompare(b.family) || a.id.localeCompare(b.id));

    const jsonOut = {
        mc_version: MC_VERSION,
        generated_at: new Date().toISOString(),
        total_blocks: catalog.length,
        blocks: catalog,
    };
    fs.writeFileSync(path.join(DATA_DIR, 'block_descriptors.json'), JSON.stringify(jsonOut, null, 2));

    // Markdown reference grouped by family
    const byFamily = new Map();
    for (const b of catalog) {
        if (!byFamily.has(b.family)) byFamily.set(b.family, []);
        byFamily.get(b.family).push(b);
    }
    const mdLines = [
        `# Minecraft ${MC_VERSION} Block Descriptor Catalog (${catalog.length} buildable blocks)`,
        '',
        `Generated from \`minecraft-data\` + \`minecraft-assets\` (${MC_VERSION}) with perceptual CIELAB colors, texture roughness, shapes, and hand-build constraints.`,
        '',
    ];
    for (const [fam, list] of [...byFamily.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        mdLines.push(`## ${fam} (${list.length})`);
        mdLines.push('| Block ID | Hex | Color Profile | Shaded (NS) | Shape | Roughness | States | Description |');
        mdLines.push('|---|---|---|---|---|---|---|---|');
        for (const b of list) {
            const st = b.supported_states.length ? b.supported_states.join(',') : '-';
            const cp = `${b.color_profile.label} (${b.color_profile.value}, ${b.color_profile.temperature})`;
            const nsHex = b.color_profile.lighting_variants.side_ns_hex;
            mdLines.push(`| \`${b.id}\` | \`${b.hex}\` | ${cp} | \`${nsHex}\` | ${b.shape} | ${b.roughness} | ${st} | ${b.description.replace(/\|/g, '/')} |`);
        }
        mdLines.push('');
    }
    fs.writeFileSync(path.join(DATA_DIR, 'block_descriptors.md'), mdLines.join('\n'));

    const coreText = buildCorePaletteText(catalog);
    fs.writeFileSync(path.join(DATA_DIR, 'architect_palette_core.txt'), coreText);

    console.log(`Catalog built: ${catalog.length} blocks (skipped ${missingTex} without textures).`);
    console.log(`Wrote data/block_descriptors.json, data/block_descriptors.md, data/architect_palette_core.txt (${coreText.length} chars)`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
