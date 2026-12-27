# Minecraft Exterior Detail & Helper-Block Playbook

## Core Principle: Structural Shell vs. Helper Detail Layer
1. **Layer 1 — Clean Structural Shell (`width x depth`)**: Load-bearing corner pillars, main walls, pitched roof slopes, and real doors/windows ONLY. Never inflate `width`/`depth` to include exterior fences, buttresses, shutters, or roof overhangs.
2. **Layer 2 — Decorative Helper Blocks (`outOffset = +1` outside walls)**: Depth, trim, and silhouette come from small non-full blocks mounted **outside** the shell. **NEVER** paint `light_gray_concrete` or contrasting blocks into flat walls to fake shutters, beam ends, or depth!

## Visual Recognition Guide (Screenshot Cue -> Exact Block & Role)
- **Trapdoors (`*_trapdoor`)**:
  - Vertical planks flanking glass (`open=true`) -> **window shutters** (`openings[].shutters`, `shutter_sides: ["left","right"] | ["right"] | ["left"]`).
  - Thin horizontal slab over door/window (`half=top, open=false`) -> **thin flat door hood / awning** (`awnings[]`), NEVER a full block or solid box!
  - Wrapping dirt/leaves below a window -> **planter box**.
- **Stairs (`*_stairs`)**:
  - Sloped pitched roofs & stepped gable bargeboards -> **ALWAYS use `*_stairs`** (`roof.slope_material`, `roof.barge_material`), NEVER flat `*_planks` on a sloped roof!
  - Upside-down (`half=top`) under eaves/jetties/arches -> **corbel brackets / arch trim** (`exterior_details[].kind="bracket"` or `arch_trim`).
  - Right-side-up on an exterior wall base/projection -> **stepped buttress cap** (`exterior_details[].kind="buttress", cap_block:"*_stairs"`).
- **Slabs (`*_slab`)**:
  - Thin horizontal ledge below/above windows -> **window sill / lintel** (`openings[].sill`).
  - Alternating with trapdoors over fence posts -> **porch/door canopy** (`awnings[]`).
  - Chimney crown cap / low ridge -> `chimneys[].cap` / `roof.ridge_material`.
- **Fences & Fence Gates (`*_fence`, `*_fence_gate`)**:
  - Slender vertical posts flanking doorways or wall corners (`outOffset=+1`) -> **awning posts or exterior side wall bracing struts** (`awnings[].posts` or `exterior_details[].kind="fence_strut"`).
- **Stone Walls (`*_wall`)**:
  - Narrower 1-block neck directly under a wider stone-brick chimney top -> **tapered chimney neck** (`chimneys[].neck_material: "stone_brick_wall"`).
- **Horizontal Logs (`*_log[axis=x|z]`)**:
  - Light circular wood-ring squares sticking out under roof eaves on side walls -> **protruding eave beam / purlin ends** (`exterior_details[].kind="eave_beam", block:"oak_log"`), NEVER `light_gray_concrete` or vents!
- **Buttons / Signs / Chains / Lanterns / Leaves**: timber nail pegs, thin brackets, hanging porch lights, foliage softening.
