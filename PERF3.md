# perf3

perf3 is [three.js](https://github.com/mrdoob/three.js) with patches for the
[Immersive Web SDK](https://github.com/facebook/immersive-web-sdk) (IWSDK): WebGPU XR multiview, WebXR fixes
and per-frame CPU and GPU savings for `WebGPURenderer` on its WebGPU and WebGL 2 backends. Each release is one three
release plus a stack of commits; the API is three's, so it installs in place of `three`.

`WebGLRenderer` (`three`, `build/three.module.js` / `three.core.js`) has multiview and its own perf groups, see
"WebGLRenderer" below. The other patches change
`WebGPURenderer` and its WebGL 2 fallback (`three/webgpu`, `three/tsl`).

## Install

```json
{
	"dependencies": {
		"three": "npm:perf3@~0.187.0"
	}
}
```

Imports stay `three`, `three/webgpu`, `three/tsl`, `three/addons/...`. To give packages that depend on `three`
the same copy, add an override: `"pnpm": { "overrides": { "three": "npm:perf3@~0.187.0" } }` (pnpm) or
`"overrides": { "three": "npm:perf3@~0.187.0" }` (npm).

## Versions

`perf3@0.<three release>.<n>`: `0.187.0` is the first release on three r187, `0.187.1`, `0.187.2` … are fixes
of this fork on the same three release, `0.188.0` moves to r188. `^0.187.0` and `~0.187.0` both stay on r187.
`threeVersion` in `package.json` names the three release a version is built on. If three publishes a patch
release (e.g. 0.187.1) it is merged into the next perf3 patch version.

## What changes

### 1. WebGPU XR multiview

Upstream three r187 renders the two eyes of a WebGPU (`XRGPUBinding`) session as two passes. With
`new WebGPURenderer( { multiview: true } )` both eyes draw in one view-instanced pass, the way the WebGL 2
backend uses `OVR_multiview2`.

Quest Browser 158 exposes WebGPU view instancing only with `chrome://flags/#enable-unsafe-webgpu`: the
`view-instancing` and `multisampled-array-textures` adapter features, `GPURenderPassDescriptor.viewCount`, and WGSL
`enable view_instancing;` + `@builtin(view_index)`. Without the features (retail flags, other browsers) the patched
renderer keeps the two-pass path, so nothing changes there.

| File(s)                                                                                                            | What and why                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webgpu/utils/WebGPUConstants.js`                                                                                  | Adds `view-instancing` and `multisampled-array-textures` to `GPUFeatureName`, so the device requests them when the adapter offers them.                                                                                                                                                                                                                                                                                                                                               |
| `webgpu/descriptors/GPURenderPassDescriptor.js`                                                                    | `viewCount` field (default 1, reset to 1).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `common/RenderContext.js`, `common/RenderContexts.js`                                                              | Render contexts get a `multiview` flag from their render target, and multiview is part of the attachment-state key, so multiview and single-view targets never share render contexts, render objects or pipelines.                                                                                                                                                                                                                                                                    |
| `common/RenderObject.js`, `common/nodes/NodeManager.js`                                                            | Node materials compile as multiview only for passes into a multiview target (`renderObject.context.multiview`), and that bit is in the render object's dynamic cache key. Before, everything compiled as multiview while the _output_ target was multiview, so shadow maps, PMREM and layer targets rendered mid-session drew nothing (WebGL 2 backend, October issue 1). On WebGPU this split is required: Dawn rejects a pipeline that declares `view_index` in a single-view pass. |
| `common/nodes/NodeManager.js` (`getOutputNode`, `getOutputCacheKey`), `common/Renderer.js` (`_renderOutputLayers`) | With three's output pass (tone mapping / sRGB through the framebuffer target), a multiview target gets one output pass that samples the layer of its view, on both backends.                                                                                                                                                                                                                                                                                                          |
| `common/StandardDrawingPipeline.js`                                                                                | WebGPU render bundles cannot be view-instanced, so in a multiview pass a `BundleGroup` draws like a `Group`.                                                                                                                                                                                                                                                                                                                                                                          |
| `nodes/accessors/Camera.js`, `nodes/accessors/ModelNode.js`                                                        | Array-camera matrices (projection, view, world, normal, position, viewport, model-view) are indexed by the view index only when the node builder compiles a multiview program, otherwise by the camera-index uniform. `cameraViewport` now also uses the view index in multiview.                                                                                                                                                                                                     |
| `webgl-fallback/nodes/GLSLNodeBuilder.js`                                                                          | `enableMultiview()` sets `builder.multiview`.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `webgpu/nodes/WGSLNodeBuilder.js`                                                                                  | `enableMultiview()`: `enable view_instancing;` and `@builtin(view_index)` in both stages. The builtin is always declared because Quest's Dawn creates a pipeline with the stereo view mask only when a stage declares it. Nodes name the view index `gl_ViewID_OVR`; WGSL keeps a module-scope copy of the builtin under that name, set at the start of `main()`, so functions can read it like the GLSL global.                                                                      |
| `common/XRManager.js` (WebGPU session)                                                                             | Uses multiview when it was requested and the device has `view-instancing` (plus `multisampled-array-textures` with MSAA) and the projection layer is a 2-layer array. The XR render target is then `multiview: true`; `useMultiview()` reports it.                                                                                                                                                                                                                                    |
| `webgpu/WebGPUBackend.js`                                                                                          | Multiview passes: one color attachment covering every layer (a 2-layer MSAA texture resolving into the `XRGPUBinding` texture, or the texture itself without MSAA), a 2-layer depth attachment and `viewCount = 2`; array cameras draw once instead of once per eye; `clear()` passes `viewCount`; `copyFramebufferToTexture()` is skipped with a warning (see limitations).                                                                                                          |
| `webgpu/utils/WebGPUTextureUtils.js`                                                                               | Multiview render targets use one multisampled array texture (`multisampled-array-textures`) instead of one multisampled texture per layer.                                                                                                                                                                                                                                                                                                                                            |
| `common/XRManager.js` (WebGL session)                                                                              | XR MSAA sample count: when the scene draws straight into the XR target (no framebuffer target), the target takes `renderer.samples`. Before, it was taken from the context's `antialias` attribute, which `init()` decides from the output path at that time, so an app that switched to inline output after `init()` lost MSAA in XR (October issue 3).                                                                                                                              |
| `webgl-fallback/WebGLBackend.js`                                                                                   | A pass nested in a pass to a multisampled render-to-texture target (a multiview XR target with MSAA; shadow maps render from the first shadowed draw) switches framebuffers, which resolves the target and leaves its depth undefined, and the rest of the frame failed the depth test (black XR frame, October issue 2). Depth and stencil are now cleared when such a target is bound again.                                                                                        |

### 2. Fixes

| File                  | What and why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `common/Bindings.js`  | `getSharedBindGroup()` keys its cache by the visibility of each binding as well as by its nodes. Buffer bindings are per shader stage, and with an array camera (XR) the camera matrices and positions are `uniformArray` buffers in the shared render group: a material that read `cameraPosition` in its fragment stage and one that read it in its vertex stage got the same key, so the second one reused the first one's bind group, whose layout has `FRAGMENT` visibility. Its pipeline failed validation ("Vertex stage not in binding visibility (Fragment) @group(0) @binding(0)") and the command buffer of every pass that drew it was dropped: proto-showcase-vr's map labels (a billboard `vertexNode`) were missing in XR. |
| `common/XRManager.js` | XR foveation (`renderer.xr.setFoveation()`) reaches the layer on every path. `setSession()` called `setFoveation()` only on the two WebGL paths and before it created their layer (a no-op on a first session), and the `XRGPUBinding` projection layer of a WebGPU session never got it, so apps had to call `setFoveation()` again after `setSession()` (IWSDK did until this hunk). `setSession()` now applies it once the layer exists, and `setFoveation()` skips a projection layer without `fixedFoveation`, as it already did for an `XRWebGLLayer`.                                                                                                                                                                              |

Checked headless (SwiftShader Chrome, IWER's `XRGPUBinding` emulation, December 2026): in an `immersive-vr` session,
proto-showcase-vr's WebGPU port failed the label pipeline, dropped the command buffers that drew it and showed no
label before the fix; after it, no validation error and every label in both eyes. A two-material array-camera scene
draws both materials on the WebGPU and WebGL 2 backends. Foveation, same setup: a level set before the session reaches
the `XRGPUBinding` projection layer (WebGPU backend) and the `XRWebGLLayer` (WebGL 2 backend) during `setSession()`
after the fix, not before; later `setFoveation()` calls reach the live layer on both.

On a Quest 3S (IWER native runtime, `XRGPUBinding` on Vulkan, December 2026), proto-showcase-vr's WebGPU port shows every
map label in both eyes and logs no validation error (before: the label pipeline failed and no label showed). With
IWSDK's re-apply after `setSession()` removed, the runtime's fixed foveation goes to high at session start with the
foveation hunk, on the WebGPU and on the WebGL 2 backend, and stays off without it (63 instead of 72 fps on the WebGPU
backend).

### 3. Fixes in 0.187.2

Two bugs IWSDK worked around in its renderer guards (`renderer-guards.ts`), which it can drop on 0.187.2:

- **Null XR framebuffer, WebGL 2 backend** (`webgl-fallback/utils/WebGLState.js`). `XRWebGLLayer.framebuffer` is
  `null` when the layer renders into the default framebuffer (IWER in its normal mode). `drawBuffers()` used it as a
  `WeakMap` key, so every XR frame threw `TypeError: Invalid value used as weak map key`. It now returns for `null`:
  the default framebuffer always draws to `BACK`.
- **Overlapping `compileAsync()` calls** (`common/Renderer.js`). Calls shared one precompilation state, so overlapping
  calls, or a call from inside a compile (e.g. `onBeforeRender()`), finished each other's state (`TypeError: Cannot
  destructure property 'useFrameBufferTarget' of 'this._precompilationState' as it is null`). Now:
  - calls are serialised (`compile()` too). A call with nothing pending, or made right after awaiting the previous
    one, starts synchronously; each call settles with its own result, and a rejection does not block the queue.
  - each call compiles with the renderer state of the moment it is made: render target, cube face and mipmap level,
    MRT, output target, `contextNode`. A call queued across an XR session start, end or swap uses the current output
    target. A call made from inside a compile takes the state the app had set, not the compile's.
  - `contextNode` is part of the precompilation state, and yields restore the live state rather than the state at
    call time, which overwrote what the app set in between.
  - a throw in the synchronous part leaves no renderer state behind, and `compileAsync()` returns with no
    precompilation state applied (a `render()` in the same task used to run inside the first work item's state).
  - `dispose()` rejects the waiting calls, and every later call, with an `AbortError`; the call in flight is left alone.
- **PMREM shader precompiles** (`common/extras/PMREMGenerator.js`). `_compileMaterial()` compiles a mesh of its own:
  queued behind another compile, `compileCubemapShader(); compileEquirectangularShader();` compiled the equirect
  material twice and never the cubemap one.

Limits of the queue (also in the `compileAsync()` JSDoc): a queued call compiles the scene, its objects, materials and
camera as they are when it starts; a call that never settles (device loss) holds back every later call; awaiting
`compileAsync()` from anything a compile awaits (a custom `drawingPipeline.prepareAsync()`) deadlocks; don't
`render()` from `onProgress`.

### 4. Changes in 0.187.3

- **`glShadowFast`, shadow casters drawn from fast records** (`common/Renderer.js`, `webgl-fallback/WebGLBackend.js`;
  switch `renderer.iwsdkPerf.glShadowFast`, on by default, WebGL 2 backend, on top of `glShadowLean`). On Quest the
  shadow pass cost about 1.8x IWSDK 1.2's `WebGLShadowMap`: every caster still went through the full per-object path
  (`renderObject()`, the render object lookup, the observer, the refresh plan, the full backend draw), about 7.5 µs per
  caster against 5.4 µs. Now a caster drawn through the full path keeps a record per shadow map: its render object's
  program and VAO, a private uniform-arena slot per non-shared uniform group, its own binding packet, and the inputs
  the lookup, observer and plan depend on. Later shadow renders run the plan's node updates, check the plan's
  textures again after them, write the changed uniforms (the model matrix first) into the private slot and draw;
  attribute or index data rewritten in place is uploaded in place. The render object's own groups are never
  written, so the full path carries on consistently when a record stops applying. One full-path caster per shared
  camera bind group (usually one per shadow render) refreshes the shadow camera.
  - Lifetime: records are renderer-owned (nothing on user objects). Records, and shadow maps, not drawn for
    `renderer._shadowFastKeep` frames (120) are dropped with their arena slots, checked in every top-level render.
  - Falls back to the full path for skinned and morphed meshes, batched, multi-material and non-mesh objects,
    double-sided transparent or transmissive casters, clipping, own render/shadow callbacks, shadow programs without
    a refresh plan, VSM and `shadowMap.transmitted`.
  - Statistics: `renderer._shadowFastStats` (`reasonsOn = true` for the reasons of full-path draws and rebuilds).
  - Quest 3S (Quest Browser 159.1, paired A/B against 0.187.2): shadow pass 1.27 → 0.96 ms/frame in
    proto-showcase-vr (`renderer.render` −0.42 ms) and 1.05 → 0.84 ms in a 100-caster 2048² shadow scene (−0.26 ms);
    95.6% / 99.0% of casters fast; frame rate unchanged (at the cap before and after), other scenes within noise.
  - Review fixes over IWSDK's candidate: records are kept per shadow map, not per render context (shadow maps of one
    format share a render context, so with two directional or two spot lights every record was rebuilt in every
    render and no caster was drawn fast), and the sweep also runs when no shadow render with casters follows (removed
    lights, shadows or the group turned off left the records and their arena slots allocated).
- **In-place texture swaps show in the same frame** (`common/Bindings.js`,
  `materials/nodes/manager/NodeMaterialObserver.js`; no switch, both backends). A texture swapped without `needsUpdate`
  that reaches the shader through a node the refresh plan runs but does not track (a shadow cut-out's map, a
  `reference()` to another material's texture) showed one frame late in every perf3 mode: `refreshByPlan()` now checks
  the plan's textures again after its nodes ran and refreshes fully on a change. The shadow pass's shared override
  material now keys on each caster's alphaMap and displacementMap version and uv transform; verify mode no longer
  reports the version -1 same-texture sync as a miss.

### Verified

On a Quest 3S with Quest Browser 158.1 (raw three micro scene, December 2026): per-eye headset screenshots are correct
for WebGPU multiview with and without MSAA, with three's output pass and with a shadow map; at 500 boxes (312 in view)
WebGPU multiview runs at 91 fps with 11.8 ms CPU&GPU vs 86 fps / 14.5 ms with two passes. Outside XR the patched build
renders pixel-identical to upstream 0.187 on both backends.

### Limitations

- WebGL 2 backend: draws made before a nested pass keep their color but lose their depth, so later draws can cover
  them. Since 0.187.1 shadow maps render before the pass (`shadowsFirst`) except in a receiver's first render; other
  nested passes (render targets rendered from `updateBefore()`) still split it. The WebGPU backend does not have this
  problem (nested passes use their own command encoder).
- WebGPU multiview: `copyFramebufferToTexture()` (viewport textures, transmission) is not supported in multiview
  passes; it would need a 2-layer destination sampled with the view index.
- Multiview assumes both views share one viewport (true for Quest's `XRGPUBinding` layers).
- Multisampled attachments of multiview targets are not transient: three's `clear()` and the resume after a
  framebuffer copy load and store them.

## Performance

Quest 3S profiles (December 2026 gap profiler, raw three, 317 draws) put three 0.187 `WebGPURenderer`'s JS at 4.41
ms/frame vs 3.40 for super-three's `WebGLRenderer`, with half of it in per-object change detection
(`NodeMaterialObserver.needsRefresh` + `equals`: 2.05 ms, 6.5 µs per draw) and the rest in per-draw bookkeeping and
fixed per-frame work. These hunks cut that JS without changing what is rendered or when a render object refreshes.
They come after the multiview commits in the stack.

### Switches

Every group can be turned off per renderer for A/B measurements: `renderer.iwsdkPerf.<group>` (`true` by
default), seeded from `globalThis.__iwsdkPerf` when the renderer is constructed. `false` turns every group off
(three's original code paths), an object turns single groups off (`{ observer: false }`). `'verify'` (or
`{ observer: 'verify' }`) runs the fast change detection and three's original side by side, renders with the
stronger refresh and records every render object the fast path would have refreshed less in
`renderer.iwsdkPerf.verifyStats` (`missed` and `planMissed` must stay 0).

Groups: `observer`, `renderObject`, `passDescriptor`, `transient`, `uniforms`, `arena`, `fixed`, `nodes`,
`transform`, `nodeMaterials`, `draw`. The WebGL 2 backend groups of 0.187.1 are listed under
[WebGL 2 backend](#webgl-2-backend-01871).

### Groups

| Group (switch) | File(s) | What and why |
| --- | --- | --- |
| kill switches | `common/Renderer.js` | `renderer.iwsdkPerf`, seeded from `globalThis.__iwsdkPerf`. |
| `observer` | `materials/nodes/manager/NodeMaterialObserver.js`, `common/RenderObject.js` | Change detection without the per-frame property diff. Three's `equals()` walks every material refresh property with `for...in` and keyed loads (megamorphic across material classes), compares Color/Vector/Euler/texture snapshots and walks the geometry attributes with `for...in`, all behind several WeakMap lookups per object and frame. The fast path keeps the same checks in the same order, on monitoring data that lives on the render object: a material is described once by flat arrays (its defined refresh properties with their values or object identities, the Color/Vector/Euler values and texture states behind them) and checked once per render by a function of plain property reads, one per refresh-property set of three's material classes (`_fastMaterialChecks`), so the reads are monomorphic or polymorphic instead of keyed; unknown sets use the keyed loop. A difference re-takes the snapshot and bumps the material's version, as before. Geometries are described by arrays of their attributes, buffers and versions; lights data is memoized per lights node and render. Every change three detects is detected; identity changes (a new Color with the same value) are reported too (one extra refresh); three's double refresh of a texture's first observation (its snapshot starts at version 0) is not repeated. |
| `renderObject` | `common/RenderObjects.js` | The render object lookup walked a 4-5 level chain of WeakMaps (object, material, render context, lights node[, source material]) per draw; the fast path looks the 3D object up once and scans its few render objects (the chain maps stay in sync for disposal and the original path). |
| `renderObject` | `common/RenderObject.js` | `needsUpdate` hashed the dynamic cache key per draw: the fast path hashes only when one of its inputs (environment/lights key, array camera size, receiveShadow, context node, multiview) changed. `needsGeometryUpdate` walked attribute ids with `for...in` and node attributes with destructuring `for...of` per draw: the fast path walks flat arrays prepared by `getAttributes()`. |
| `renderObject` | `common/nodes/NodeManager.js` | `getCacheKey()` (a ChainMap lookup per draw for the scene/lights key of the current render call) memoizes the last call; `updateGroup()` (a ChainMap lookup per binding of every refreshed render object) keeps its data on the binding. |
| `renderObject` | `common/Pipelines.js`, `common/BindGroup.js`, `common/Binding.js` | The render object's pipeline data (three WeakMap lookups per draw), its backend data and its render context's backend data are cached on the render object; bind group and binding backend data on the bind group/binding (the backends keep one data object per bind group/binding; the WebGL backend's cache is cleared when it deletes a uniform buffer; `Binding.clone()`, which copies every own property, resets them: shared bind groups are cloned per render context and a clone must not share its source's group update state). |
| `renderObject` | `webgpu/WebGPUBackend.js` | `needsRenderUpdate()` looked up the render context's sample count, color space, color and depth formats per draw (renderer getters, texture data lookups): `beginRender()` now takes them once per pass. |
| `renderObject` | `common/RenderList.js` | The sort comparators returned `a.z - b.z`, a double the sort builtin boxes on every comparison (the largest per-frame allocation of a 500-object frame, ~45 KB); they return -1/1 for the z order (0 for NaN, like the difference), which keeps the order. |
| `renderObject` | `webgl-fallback/utils/WebGLState.js`, `webgl-fallback/WebGLBackend.js` | `bindBufferBase()` built a `${target}-${index}` string per uniform buffer per draw to look up its state cache: one array per target instead. `_bindUniforms()` reads the cached binding data. |
| `passDescriptor` | `webgpu/WebGPUBackend.js` | Render pass descriptors of external (XR) render targets were rebuilt every pass (new descriptor and attachment objects, views of the XR texture, of the multisampled attachment and of the depth attachment: three `createView()` per frame) because the XR texture can change every frame. Now kept per attachment state (multisampled and depth textures, layout, view of the layer), with the multisampled and depth views and one descriptor per XR color texture (ring of four): a runtime that recycles its swapchain textures (IWER, IWER native) creates no view at all; a browser that hands out a new `GPUTexture` per frame (Chrome's canvas and, likely, Quest Browser's `XRGPUBinding`) still saves the multisampled and depth views. Per-pass allocations of `beginRender()` (load config, bundle list, state cache) are reused. |
| `transient` | `webgpu/WebGPUBackend.js`, `webgpu/utils/WebGPUTextureUtils.js` | The multisampled color and depth attachments of multiview XR targets (the 2-layer textures of the multiview hunks) are transient attachments (`GPUTextureUsage.TRANSIENT_ATTACHMENT`, when the browser has it; Quest Browser 158 does, and accepts it for 2-layer multisampled textures): every pass clears and discards them (the XR target stores neither its multisampled color nor its depth) and multiview passes never resume after a framebuffer copy (`copyFramebufferToTexture()` is skipped in them), so they never need memory: on a tiler they can stay in tile memory. `clear()` stored transient attachments, a validation error (also upstream, for any transient multisampled render target): it now clears and discards them; a requested "load" becomes a clear to transparent black, which is what loading discarded contents gives, so the resolved image is unchanged. Two-pass (non-multiview) XR attachments stay loadable: their passes resume after framebuffer copies. |
| `uniforms` | `common/UniformsGroup.js`, both backends | One buffer write per changed uniform group, from the first to the last changed element, instead of one per run of adjacent changed uniforms (a moving MeshStandardMaterial object wrote its world and normal matrices separately: 670 `bufferSubData` calls per frame at 335 moving objects). The elements in between already hold what the GPU has. |
| `arena` | `webgpu/WebGPUBackend.js`, `webgpu/utils/WebGPUBindingUtils.js`, `webgpu/utils/WebGPUUtils.js` | WebGPU uniform arena: uniform groups up to 16 KiB live in slots of a few large buffers (256 KiB chunks, doubling up to 4 MiB); each chunk's dirty slots are written with one `writeBuffer()` right before every `queue.submit()`, so every submit sees exactly the data per-buffer writes would have given it. Bind group layouts, pipelines and bundles are unchanged. |
| `fixed` | `common/Renderer.js`, `common/nodes/NodeManager.js` | Work done once per render call or frame regardless of the object count. |
| `nodes` | `nodes/core/NodeFrame.js`, `common/nodes/NodeManager.js`, `common/nodes/NodeBuilderState.js` | Refreshed render objects skip frame/render update nodes that already ran in the current render (camera, lights, render group: 7 of a MeshStandardMaterial's 16 update nodes), as long as no frame/render node update ran since (a nested shadow render re-runs them, like three). |
| `transform`, `nodeMaterials` | `common/Renderer.js`, `common/Bindings.js`, `common/RenderObject.js` | Refresh plans: when the observer knows only the world matrix changed (`transform`), or nothing it tracks changed on a node material with node properties such as UIKit's (`nodeMaterials`), the render object gets a partial refresh: every untracked update node, updateBefore/updateAfter nodes, the non-tracked uniforms of its own groups, and a full refresh as soon as a texture binding changed. Skinned meshes, dynamic instancing and storage buffers keep full refreshes. |
| `draw` | both backends | The render object keeps its pipeline's data instead of a WeakMap lookup per draw. |

### Measured

Headless Chrome 156, SwiftShader (the JS cost is real, the GPU is not), December 2026.

- Raw three box scene (the gap profiler's, one MeshStandardMaterial per box): `render()` per draw 4.99 → 2.13 µs on
  the WebGPU backend and 5.65 → 2.82 µs on the WebGL 2 backend, vs 2.98 µs for super-three 0.185 `WebGLRenderer`
  (0.71x and 0.95x of it, from 1.67x and 1.90x). At 1000 boxes: 5.40 → 2.43 ms and 5.86 → 3.08 ms (super-three
  3.10 ms). Change detection: 2.54 → 0.56 ms/frame at 1000 boxes. Allocations at 500 boxes: 231 → 25 KB/frame
  (super-three 79 KB).
- XR through IWER's `XRGPUBinding` emulation (two passes): 1.60 → 0.91 ms per XR frame at 250 boxes (502 draws);
  no texture view is created per XR frame (2 before).
- IWSDK bench scenes and proto-showcase-vr (desktop path): drawcalls -46% (WebGPU) / -53% (WebGL 2), kitchen
  -21/-15%, shadows -5/-14%, skinned -15/-10%, lights -8/-5%, UI -3..-8%, objects that move every frame +3/-10%
  (noise), proto-showcase-vr -5/-8%.
- Pixels: every bench scene and proto-showcase-vr on both backends identical before/after (frame-exact headless
  harness with a determinism control).

### Not covered

- Render objects that refresh fully every frame stay expensive: node materials with node properties (three cannot see
  uniform node values, so it updates their nodes and diffs their uniform groups every frame; UIKit) and objects that
  move every frame (one `queue.writeBuffer` per object and frame on top of the node and uniform updates). A uniform
  arena (one buffer, per-object ranges, one write per pass) and change tracking for uniform node values would be the
  next steps.
- Fixed per-render cost: the lights node cache key is recomputed (`getCacheKey(true)`) once per render call, plus
  the shared camera uniforms and the WebGPU calls of a pass.
- Multiview: the transient attachments and the multiview descriptor path cannot run headless (SwiftShader has no
  view instancing): verify on device (`{ transient: false }` / `{ passDescriptor: false }` to A/B).
- XR descriptors are cached per `GPUTexture` object: a runtime must hand out one `GPUTexture` per swapchain image
  (as WebGPU specifies), not re-point one wrapper at another image.

## WebGL 2 backend (0.187.1)

From IWSDK's perf3-gl series: `WebGPURenderer` on its WebGL 2 backend (`forceWebGL`, what IWSDK runs in Quest
Browser today) at or above IWSDK 1.2 (super-three 0.185 `WebGLRenderer` with multiview) on every IWSDK bench scene,
in Quest Browser and IWER native. Most groups act on the WebGL 2 backend only; `glUniforms`, `glPlan`, `glAlloc`,
`glSort`, `glGroupSkip`, `glFlat` and the observer fix are shared renderer code (both backends).

Switches join perf3's (`renderer.iwsdkPerf.<group>`, `globalThis.__iwsdkPerf`; `false` turns these off too):
`shadowsFirst`, `mvLights`, `mvHemi`, `xrClearOnAccess`, `xrOwnDepth`, `glArena` (also `'eager'`, `'orphan'`,
`'subdata'` for A/B), `glDraw`, `glSharedBuffers`, `glUniforms`, `glPlan`, `glLookup`, `glAlloc`, `glShadowLean`, `glShadowFast` (0.187.3),
`glKick` (also `<ms>` or `'<ms>/<draws>'` between kicks, default 0.25 ms / 8 draws), `glAlias`, `glState`, `glPacket`,
`glDirect`, `glPlanShare`, `glSort`, `glGroupSkip`, `glFlat`. IWSDK core turns `glKick` off by default in IWER native
(`globalThis.__iwn`) unless the app sets it.

Fixes (no switch): `msrttDepth` (multisampled render-to-texture depth attached multisampled; the first pass of such a
target was `GL_INVALID_FRAMEBUFFER_OPERATION`), the `shadowsFirst` node frame (per shadow node), the observer with
override materials (stale alphaTest shadow cut-outs, both backends; a `fixup!` of the `observer` commit), and
`RenderList` resetting `z` to 0 (part of `glAlloc`).

### Groups

| Group (switch) | File(s) | What and why |
| --- | --- | --- |
| `shadowsFirst` | `common/Renderer.js`, `common/nodes/NodeBuilderState.js` | On the WebGL 2 backend, the shadow maps a pass samples are rendered before the pass begins, as `WebGLRenderer` does, instead of from the first shadow receiver's draw. A `ShadowNode` renders its map in `updateBefore()` of the first receiver drawn in a render, so the shadow pass is nested in the receiver's pass. The WebGPU backend records a nested pass into its own command encoder, which is submitted first; the WebGL 2 backend runs it inline and splits the outer pass. On Quest (Adreno, tiled) the rest of the XR pass then became a second render pass that loads the color drawn so far in every bin and renders without fixed foveation, and the backend clears the depth of the multisampled render-to-texture XR target when it is bound again, so draws made before the shadow pass lost their depth (a known limitation of perf3's WebGL 2 multiview fix). `_renderShadowsFirst()` runs right before `backend.beginRender()`: it takes the shadow nodes from the render objects that the pass's receivers (`receiveShadow`) drew with in earlier renders (the `updateBefore` shadow nodes of their node builder states, collected once per state) and updates them through the node frame call the receivers make (`updateBeforeNode()`, at most once per render), so a receiver's own call later in the render is a no-op: the same shadow maps are rendered, from the same scene state, as often as before. Receivers without a render object yet (their first render) keep the nested path; a light that stopped casting shadows is skipped. |
| `glDraw` | `webgl-fallback/WebGLBackend.js`, `webgl-fallback/utils/WebGLVertexArrayUtils.js`, `common/Pipelines.js`, `common/RenderObject.js` | Per-draw bookkeeping of the WebGL 2 backend without map lookups. The VAO check looked up the render object's data and the backend data of every vertex buffer and of the index buffer (four WeakMap lookups for an indexed mesh with two attributes): the render object now keeps the attributes array, index, buffer data objects and GPU buffers its VAO was made for, valid while they match and no VAO was deleted since (an epoch bumped by every VAO deletion or release). `_bindUniforms()` walked every binding of every bind group with three type checks each: per bindings array (bind groups do not change after creation) it keeps the uniform buffer and texture bindings in binding order. `Pipelines.isReady()` reuses the pipeline backend data the backend keeps on the render object (perf3 `draw`). |
| `glSharedBuffers` | `webgl-fallback/WebGLBackend.js` | One GPU buffer per uniform array node on the WebGL 2 backend. A uniform array (an array camera's per-view matrices) gets a uniform buffer binding in every node builder that reads it, and each binding had its own GPU buffer; shared bind groups do not merge them, since most materials' render bind groups also differ in their render uniforms. In XR the camera moves every frame, so every copy was written every frame and draws rebound the camera buffers on every material change: proto-showcase-vr in an emulated XR session uploaded 89 buffers of 128 bytes per frame (`bindBuffer()` + `bufferData()` each; `WebGLRenderer` sets camera uniforms once per program switch). Bindings of one node and size now share one buffer and a CPU copy of its contents: a write the buffer already holds is skipped, a different one uploads the whole data (after the arena's pending draws). Emulated XR showcase: `bufferData` 110 -> 1, `bindBuffer` 148 -> 22, `bindBufferBase` 761 -> 632 per frame. |
| `glUniforms` | `common/UniformsGroup.js`, `common/Bindings.js` | Uniform group update ranges without a Set and a Map: `addUniformUpdateRange()` looked the uniform's index up in a Set and its range object up in a Map, `clearUpdateRanges()` cleared the Set (a moving object: 2-3 uniforms per frame). The range objects now live in an array indexed by uniform index, an added range is marked with the group's clear epoch. `updateNumber()` stored boolean uniforms (the `flipY` uniform of every texture) as `false`/`true` in the group's value mirror, turning the mirror's elements generic (boxed numbers): every later matrix compare/write unboxed or allocated a heap number. The mirror now gets 0/1. Read when `Bindings` creates the group's buffer. |
| `glPlan` | `common/Bindings.js`, `webgl-fallback/WebGLBackend.js` | perf3's plan refresh (`refreshByPlan()`, a moving object's world/normal matrix) compares and writes mat4, mat3 and number uniforms inline against the group's value mirror and buffer, read once per group (same comparisons, writes and update ranges as `updateMatrix4()`/`updateMatrix3()`/`updateNumber()`), and `updateBinding()` takes the backend data the binding keeps (`binding._backendData`) instead of a WeakMap lookup. Read per call. dynamic-500 with `glUniforms`: render() 0.73x of gl-cpu (host, paired). |
| `glLookup` | `webgl-fallback/WebGLBackend.js`, `webgl-fallback/utils/WebGLVertexArrayUtils.js`, `common/RenderObject.js`, `materials/nodes/manager/NodeMaterialObserver.js` | Fewer per-draw lookups. VAO check (glDraw): the GPU buffer of an attribute's backend data only changes without a VAO deletion when a transform feedback attribute switches buffers, so the backend counts switches and checks the kept buffers one by one only after one. Array cameras without multiview (XR without `OVR_multiview2`): the camera index buffer's binding slot is kept per bindings array instead of a search over every binding per draw. Geometry checks (`RenderObject.needsGeometryUpdate`, the observer's geometry check; UIKit panels have 15 attributes): one for-in pass over `geometry.attributes` against the attribute objects in insertion order (V8 loads them through the enum cache) instead of a keyed lookup per name; the same attributes in another order count as a change. Read per call. |
| `glAlloc` | `webgl-fallback/WebGLBackend.js`, `common/RenderList.js`, `common/nodes/NodeManager.js` | Per-frame garbage of the render loop (host dynamic-500, sampled heap profile: 261 -> 174 KB per frame; WebGLRenderer 157 KB). The arena's draw recorder truncated its op array after each replay (`length = 0` frees the backing store), so it grew back from nothing every batch: ops are now written at a count, the used part zeroed after the replay (no GL objects kept alive), the capacity kept. `RenderList` reset unused render items' `z` to `null`, which made the field tagged for every render item, so every depth written in `push()` allocated a heap number: reset to 0 (plain fix, no switch). `Nodes.updateAfter()` loops by index instead of for-of. Host render() p50 neutral (GC work moves out of the median); fewer scavenges on device. Read per call. |
| `glShadowLean` | `common/Renderer.js`, `nodes/lighting/ShadowNode.js` | Shadow map renders on the WebGL 2 backend walk the scene for shadow casters only, like `WebGLShadowMap`. A shadow node renders its map with `renderer.render( scene, shadow.camera )` (a point light once per cube face), the whole scene render: every visible object projected into a render list (frustum test, projected depth), both lists sorted with the renderer's sort functions (IWSDK's state sort, UIKit's reverse painter sort, also for the non-casters), the lights collected, and the shadow render object function then dropped every non-caster. With the group on, a shadow map update (not VSM, `shadowMap.transmitted` off) marks its renders (`renderer._shadowLeanFunction`), and `_renderScene()` collects the visible casters that pass the layer and frustum tests (same tests, LOD updates and clipping group contexts as the projection) in scene order into a flat list and draws them through the same render object function (onBeforeShadow / renderObject / onAfterShadow; transmissive double-sided casters keep their back side and front side passes): same render objects, material overrides and draws, no render list, sort or light collection, and no shadowsFirst lookup inside the shadow pass. The map is depth-only (LessEqual; its color is sampled only with `transmitted`), so the order does not change it. Render context, viewport, clipping, clear, scene callbacks and the pass begin/finish are unchanged. Renders nested in a lean render take the full path. Read per shadow map update. |
| `shadowsFirst` node frame (fix, no switch) | `common/Renderer.js` | `_renderShadowsFirst()` set up the shared node frame once and updated every shadow node with it, but each shadow render leaves its own (shadow) camera in that frame, so from the second light on a shadow node saw the previous light's shadow camera: its per-camera update check was keyed wrongly and its shadow camera took that camera's layers instead of the view camera's (casters on other layers than 0 were left out of the second light's map). The frame is now set up per shadow node. |
| observer override materials (fix, no switch) | `materials/nodes/manager/NodeMaterialObserver.js` | perf3's fast change detection checks a material's properties once per render for all its render objects. An override material (a light's shadow material) takes per-object values from each source material in `renderObject()` (alphaTest, alphaMap, displacement, side, transparent, position/color/depth nodes), so only the first render object's values were compared: an alphaTest change of a caster drawn after another caster left its cut-out shadow stale (both backends; perf3's verify mode reported the missed refresh). Render objects drawn with an override material also compare these values with their own copy. |
| `glKick` (`<ms>` or `'<ms>/<draws>'` between kicks, default 0.25 ms / 8 draws) | `webgl-fallback/WebGLBackend.js` | Hands the frame's GL commands to the GPU process while the frame is still being recorded. Quest Browser (Chrome on Android: no periodic command buffer flush) sent a WebGL context's commands only when they filled 1/16 of the 1 MB command ring (then 1/2) or at the end of the frame, and the XR frame then waited (`CommandBuffer::GetGpuFenceHandle`) until the GPU process had decoded and issued all of them: main-thread time per frame = JS + the GPU process's command time, in sequence. `WebGLRenderer`'s multiview matrix uniforms (~270 bytes per draw) reach the 1/16 mark every ~240 draws; the WebGL 2 backend's ~36 bytes per draw (a uniform buffer bind and the draw) did not, so for 2000 static draws the GPU process idled for the first ~13 ms of the frame and the page then waited 4.8-5.8 ms (`WebGLRenderer`: ~4 ms). `gl.flush()` is no fix: it also flushes the driver, which ended the tile pass of the multisampled render-to-texture eye buffer and lost what was drawn before it. Every 8 draws the backend checks the time; when 0.25 ms passed since the last kick it replays pending arena draws and records 64 KiB of `uniform4fv()` data for a uniform array of a pad program that is never drawn with (`useProgram()` there and back to `WebGLState`'s program; elements past the array are ignored), which makes the command buffer client flush to the GPU process (no driver flush): at the first kick of a frame, then every ~8 kicks. Nothing is drawn, no backend GL state changes, the GPU work is the same. Quest Browser 158, Quest 3S, 3 fresh-launch runs each, page fps off -> on (`WebGLRenderer`): 2000 shared-material draws 51.4 -> 67.2 (66.5), 1000 draws 79.2 -> 89.0 (80.4), proto-showcase-vr 70.0 -> 71.9 (71.7), 500 moving objects 87.8 -> 89.8 (90.0), 1000 moving objects 64.8 -> 67.7 (80.9), kitchen 87.0 -> 88.4 (88.8); App GPU unchanged, 0 GL errors (a check every 8, 32 or 64 draws measured equal on 2000 shared-material draws, 1000 moving objects and the 2048² shadow scene, but every 32 draws lost 1 fps on proto-showcase-vr: its ~150 draws are far apart in time, so it kicked too rarely to reach the second flush). 16 point lights (GPU-bound, port 1.8x 1.2): 79.6 -> 77.8 fps (App GPU +0.25 ms). |
| `glAlias` | `common/UniformsGroup.js`, `common/Bindings.js`, `webgl-fallback/WebGLBackend.js` | A uniform group that moves into the WebGL 2 uniform arena (glArena) writes straight into its slot: its buffer (`UniformsGroup._buffer`) becomes a Float32Array view of the slot, as perf3's WebGPU arena does with its staging views, and an update only marks the changed range dirty. glArena kept the group's own buffer and copied the changed words into the chunk after every update (`_writeArenaBinding()`: 0.37 ms per frame for 1000 moving objects in Quest Browser). A write to a slot that a recorded draw of the open batch reads flushes the batch first (`Bindings._update()` and the plan refresh call `backend._beforeArenaWrite()` for an aliased group before writing); a released slot gives the group its own buffer back (a copy). Groups in the arena from their creation (`glArena: 'eager'`) keep their own buffer. Read when a group moves into the arena. Quest Browser 158, Quest 3S, 1000 moving objects: page fps 72.6 off, 76.2 on (with glState: 69.1/70.7/72.7 both off, 74.3/75.7/75.2 both on, 3 fresh launches each). |
| `glState` | `webgl-fallback/utils/WebGLState.js`, `webgl-fallback/WebGLBackend.js` | Per-draw state lookups without dictionary lookups. `WebGLState` keeps the bound buffer, offset and size of each indexed binding point in arrays per target, in objects keyed by the target; the uniform buffer target is 0x8A11, an integer key that puts an object's elements into dictionary mode, so each `bindBufferBase()`/`bindBufferRange()` (one per uniform group per draw) made three hash lookups. The uniform buffer target's arrays (the same arrays, still in those objects) are kept in fields, prefilled so they stay packed. `_drawNow()` takes the index attribute's backend data from glDraw's VAO state instead of a WeakMap lookup per draw. Read per call. Measured with glAlias (see there). |
| `glPacket` | `webgl-fallback/WebGLBackend.js` | The uniform buffer and texture bindings of a draw from one flat array per bindings array: `[ epoch, count, ( buffer, offset, size, slot ) per uniform buffer, count, ( target, texture ) per texture ]`. glDraw's binding list made `_bindUniforms()` read the list, its arrays, every binding, its backend data and (in the arena) its slot and chunk: ~11 objects per draw for a moving object, each a likely cache miss at 1000 draws per frame. A packet is valid while no binding's GL objects changed since it was made: the backend counts such changes (`_packetEpoch`: a uniform buffer created, destroyed or moved into the arena, a texture binding given another texture by `updateBindings()`). Arena slots are still marked with the batch of a recorded draw (glArena). Read per draw. Quest Browser CDP profile, 1000 moving objects: `_bindUniforms` 0.93 -> 0.26 ms per frame; page fps +0.3 and +2.1 in two 3-launch A/Bs. |
| `glDirect`, `glPlanShare` | `common/Bindings.js`, `webgl-fallback/WebGLBackend.js` | Less memory touched per moving object in perf3's plan refresh (`refreshByPlan()`, 1.9 ms per frame for 1000 moving objects in Quest Browser: a few dozen compares and writes per object, the time is cache misses). `glDirect`: a group whose buffer is a view of its arena slot (glAlias) needs no update ranges: the plan refresh notes the first and last element its inline writes (mat4, mat3, numbers) changed and marks that range dirty (`backend._markArenaWrite()`) instead of `addUniformUpdateRange()` per uniform, `updateBinding()` and `clearUpdateRanges()`; uniforms of other kinds still take their ranges and `updateBinding()`. Read per call. `glPlanShare`: render objects of one node builder state had their own copies of the same plan arrays (update nodes, their kinds and update types, per group the uniforms and their kinds; the groups are clones sharing the uniform objects); a new plan takes the arrays of the state's first plan where they hold the same elements, so a material's render objects share them. Read when a plan is made. Quest 3S, 1000 moving objects, 3 fresh launches: page fps 76.1 off, 79.7 on (1.2: 80.8); `refreshByPlan` 1.94 -> 1.18 ms per frame. |
| `glSort` | `common/RenderList.js`, `common/Renderer.js` | Render list sorts start from the previous frame's order. The list is rebuilt every render in traversal order and the default opaque order is by depth, so moving objects paid a full sort every frame (Quest Browser, 1000 moving objects: `sort` + `painterSortStable` 0.33 ms per frame; WebGLRenderer sorts by material id first, which traversal order already follows). A list sorted with a default comparator is first put into the order its render items had after the last sort (each item keeps its rank; items without a usable one go last), then sorted with the default comparator plus the push order as the last key (`_order`): ties of the default comparator (an object drawn with several groups) keep the push order as the stable sort kept it, and as a total order the result does not depend on where the sort starts. Custom sort functions are left alone. Read per sort. Page fps +0.8 (3 launches); the sort costs 0.05 ms per frame. |
| `glGroupSkip` | `common/Bindings.js`, `nodes/core/UniformGroupNode.js` | The plan refresh called `update()` of the object uniform group node for every render object (0.3 ms per frame for 1000 moving objects in Quest Browser, through the megamorphic `node.update()` of the plan's node loop); its update only bumps the node's version, which `NodeManager.updateGroup()` (its only reader) never reads for groups updated per object. A plan marks such nodes (per-object uniform group nodes whose `update` is UniformGroupNode's own, `_versionOnlyUpdate`) and the refresh skips them. Read per call. Quest 3S, 1000 moving objects, 3 fresh launches: page fps 81.7 off, 83.6 on (render JS 8.73 -> 8.43 ms). A number snapshot of material colors/vectors for the material check measured within noise (+0.3 fps) and was left out. |
| `glFlat` | `common/RenderObject.js` | Fewer objects read per render object in the geometry check of `RenderObjects.get()` (`_fastNeedsGeometryUpdate()`, 0.32 ms per frame for 1000 moving objects in Quest Browser): glLookup's attribute snapshot (an object holding the geometry and a list of its attribute objects) is now two fields of the render object, the list shared by the render objects of a geometry with the same attributes (a WeakMap by geometry, read when a snapshot is made); render objects without object attribute nodes share one frozen empty array instead of each reading its own. Read per call. Quest 3S, 1000 moving objects, 3 fresh launches: page fps 81.4 off, 83.6 on (render JS 8.67 -> 8.43 ms). |
| `msrttDepth` (fix, no switch) | `webgl-fallback/WebGLBackend.js` | When the WebGL 2 backend creates the framebuffer of a multisampled render target that renders through `WEBGL_multisampled_render_to_texture` (Quest Browser), its depth texture is attached with `framebufferTexture2DMultisampleEXT` like the color, as `WebGLRenderer` does. It was attached single-sampled unless the color was an external XR texture, so the attachments' sample counts differed and the target's first pass (clear and draws) failed with `GL_INVALID_FRAMEBUFFER_OPERATION: framebuffer incomplete`; later binds take the backend's rebind path, which uses the extension for both. Seen in IWSDK's layers example (the fallback targets of the quad and cylinder layers, at start and when the XR session ends). |
| `mvLights` | `nodes/accessors/Camera.js`, `nodes/accessors/Lights.js` | With multiview (OVR_multiview) on the WebGL 2 backend, the light values a lit node material's fragment shader takes in view space are no longer transformed per fragment with the current view's matrix (`cameraViewMatrices[ gl_ViewID_OVR ]`). `cameraViewUniform( fn, rotationOnly )`: a direction (`lightTargetDirection()`: directional and spot lights, and hemisphere lights with `mvHemi`) uses the first view's matrix when the two views' rotations are bitwise equal when the program is built (parallel views: Quest, IWER), which gives the same bits as either view's matrix (the translation column is multiplied by 0) and leaves the fragment shader without any view dependence, as `WebGLRenderer`'s (it computes light values on the CPU in the XR camera's view space). Otherwise (canted views; light positions in `lightViewPosition()`: point and spot lights) the value is computed for both views and selected component-wise by `gl_ViewID_OVR` (`mix( a, b, bvec3 )`, an exact select), so it stays uniform-only. A warning says so if the rotations later diverge. On a Quest 3S (Adreno), a fragment shader with any per-view value cost ~0.5 ms per frame on 2.5k instanced spheres even when the values were plain uniforms; the view-indexed matrix work cost ~1.1 ms. |
| `mvHemi` | `nodes/lighting/HemisphereLightNode.js`, `nodes/accessors/Lights.js` | With multiview on the WebGL 2 backend, a hemisphere light's weight is `dot( normalView, view-space light direction )` instead of `dot( normalWorld, world light direction )`, as `WebGLRenderer` does: the fragment's normal is no longer transformed back to world space with the current view's matrix (`normalWorld` is not computed for it). Mathematically the same; the result may differ in the last bits. `lightTargetDirection()` of a light without a target (a hemisphere light) is the direction of its position. |
| `glArena` (`'eager'`, `'orphan'`, `'subdata'` for A/B) | `webgl-fallback/WebGLBackend.js`, `webgl-fallback/utils/WebGLState.js` | WebGL 2 uniform arena. Three's WebGL 2 backend gives every uniform group its own uniform buffer and uploads each change right away: a moving object cost `bindBuffer()` + `bufferSubData()` per frame plus `bindBufferBase()` per draw (`WebGLRenderer`: two `uniformMatrix4fv()`). An object's uniform group written in its third frame moves into a slot of a few large uniform buffers (64 KiB growing to 1 MiB chunks, slots aligned to `UNIFORM_BUFFER_OFFSET_ALIGNMENT`, groups up to min(16 KiB, `MAX_UNIFORM_BLOCK_SIZE`), else they keep their buffer); a draw binds its slot with `bindBufferRange()` (state-cached). Writes go to the chunk's CPU copy; since GL draws read buffers in command order, the draws from the first pending write until the upload are recorded (the backend's draw code runs against a recorder that stands in for the context, so `WebGLState` decides the calls as before) and replayed right after one upload per dirty chunk (`bufferData()` of the used bytes when at least half is dirty, else `bufferSubData()` of the dirty range). The batch is flushed before any other GL work of the backend (passes, clears, texture/attribute/buffer uploads, programs, queries, readbacks, copies, `getContext()`) and before a write to a slot a recorded draw reads, so the GL command stream is the original one with the uniform uploads moved ahead of the batch's draws. MRT blending, batched meshes and non-multiview array cameras draw right away after a flush. Groups that never change, and shared groups (written once per render, bound once per pass), keep `bindBufferBase()` of their own buffer: static scenes bind as before. dynamic-500: 1 `bindBufferRange()` + 1 draw per moving object, one upload per frame (was 4 calls per object). |
| `xrClearOnAccess`, `xrOwnDepth` (both needed) | `common/XRManager.js`, `webgl-fallback/WebGLBackend.js` | The XR projection layer and its depth on the WebGL 2 backend as `WebGLRenderer` sets them up. In Quest Browser (fixed foveation on), heavy geometry fell into a binning cliff: groups of bins (Adreno visibility-stream pipes) rendered every primitive, binning itself normal (Perfetto: bin render 114 vs 12.3 ms at 5k spheres on one Quest 3S; 10k: 5.5 instead of 21 fps on another; the threshold differs per unit). Each of two differences causes it alone (bisected on device, the rest of the frame unchanged): `xrClearOnAccess`: the projection layer was created with `clearOnAccess: false`; the option is now left at its default (true), as in `WebGLRenderer` (1.2 with `clearOnAccess: false`: 5.57 fps at 10k). `xrOwnDepth`: with multiview the layer's `depthStencilTexture` was rendered into although Quest Browser's layer ignores depth values, and attached again every frame (`framebufferTextureLayer()` of layer 0, then the multiview attachment; the layer's depth does not keep its storage across frames, so it must be). Re-attaching a multiview multisampled depth texture to the framebuffer, even once with the same arguments, keeps that framebuffer in the cliff. A layer that ignores depth values now gets the backend's own `DEPTH_COMPONENT24` (`DEPTH24_STENCIL8` with stencil) 2D array texture (`getXROwnDepthTexture()`, per XR render target and size, deleted with it), attached when the framebuffer is created and then only when it changes; the single-layer attach is skipped with it. Layers that use depth values, non-multiview XR and the WebGPU backend are unchanged. |

### Device results

Quest 3S, page fps, 3 fresh launches each, IWSDK 1.2 and perf3-gl on the same unit, December 2026.

Quest Browser 158.1, retail flags (PVT1.3):

| Scene | 1.2 | perf3-gl | |
|---|---|---|---|
| dynamic-1000 (1000 moving objects) | 80.3 | 85.1 | above |
| dynamic-500 | 89.9 | 90.0 | at |
| drawcalls-shared-2000 | 65.0 | 75.0 | above |
| drawcalls-1000 | 81.2 | 89.1 | above |
| drawcalls-2000 | 46.2 | 64.9 | above |
| proto-showcase-vr | 71.9 | 72.0 | at |
| shadows-2048 | 90.0 | 90.0 | at |
| kitchen | 88.5 | 88.5 | at |
| lights-16 | 45.0 | 78.3 | above |
| instanced-2.5k | 62.1 | 63.1 | above |
| instanced-10k | 21.0 | 21.2 | at (was 5.6 before xrClearOnAccess/xrOwnDepth) |

IWER native (glKick off by default):

| Scene | 1.2 | perf3-gl | |
|---|---|---|---|
| dynamic-1000 | 46.0 | 89.3 | above |
| drawcalls-1000 | 46.1 | 89.9 | above |
| lights-16 | 38.0 | 71.3 | above |
| drawcalls-shared-2000 | 44.3 | 45.8 | above |
| instanced-2.5k | 55.2 | 56.3 | above |
| showcase, dynamic-500, kitchen, shadows-2048 | at the cap | at the cap | at |

No GL or GPU-validation errors and no black frames in any run (120 runs on the final build, ~400 across the rounds).

### Measured

proto-showcase-vr, IWER native on a Quest 3S (DVT1.1, OS 4256530000000611), port on the WebGL 2 backend, Perfetto with
Adreno render stages (December 2026): before, every frame had a 39-bin eye surface (clear and 3 draws), the 2048²
shadow map, then a 63-bin eye surface with a color load in every bin (~100 draws, 15 ms with tracing); 1.2 and the
WebGPU port draw one 38-39-bin eye surface after the shadow map.

`mvLights`/`mvHemi`: synthetic `instanced` scene (InstancedMesh of ~1k-triangle spheres, MeshStandardMaterial,
hemisphere + directional light), IWER native, Quest 3S DVT1.1 (OS 4256530000000611), fresh launch per run, VrApi App GPU
at 640 MHz and page fps: 2.5k instances, 1.2 15.55 ms / 58.95 fps, port before 16.68 ms / 54.9 fps, after 15.24 ms /
59.9 fps; 1k instances 8.14 / 8.78 / 7.94 ms (90 fps each). Perfetto: same binning (2 passes, 8.0 ms, 39 bins) in both
renderers, the difference was in the bins' render stage; a flat fragment shader made the port equal to 1.2 (13.6 vs
13.5 ms).

`xrClearOnAccess`/`xrOwnDepth`: same synthetic `instanced` scene in Quest Browser 158.1 (retail), Quest 3S PVT1.3 (OS 4256530000000611), page fps / VrApi App GPU, one fresh session each, same build with the groups on and off: 10k instances on 21.16 fps / 45.39 ms, off 5.55 / 336.5 ms, each group off alone 5.54 fps, 1.2 21.05 / 45.73 ms; 5k 35.99 / 25.81 (off 35.93 / 25.88, 1.2 35.56 / 26.19); 2.5k 63.31 / 14.42 (off 63.35 / 14.44, 1.2 62.21 / 13.57); 1k 90 fps each (7.62 / 7.52 / 7.71 ms); proto-showcase-vr 70.81 / 10.70 (off 70.5 / 10.56, 1.2 71.61 / 10.18). On the first unit (DVT1.1 340YCMPG5D001X) the cliff started at 5k (10 fps, App GPU 80-120 ms vs 1.2 34.9 fps / 26.6 ms; fixed foveation off from the start also removed it there); that unit left the lab before the fix could be run on it.

### Known differences

- `glShadowLean`: a shadow map render no longer collects lights, so the scene's lights node keeps the main pass's
  lights. With the group off, the shadow render leaves the lights that pass the shadow camera's layer test in it;
  the pixels differ only if `shadow.camera.layers` leaves out lights the main camera sees.

### Not yet as good as 1.2

- At equal fps, the showcase and shadows-2048 spend more JS per frame: +2.5 / +1.8 ms (Quest Browser), +2.0 / +1.5 ms
  (IWER native), and the showcase +0.55 ms App GPU in Quest Browser. Less headroom, same frame rate. The rest is
  per-render-object work in three's renderer (`refreshByPlan`, `NodeMaterialObserver`, `RenderObjects.get`).
- `glKick` is a workaround for Quest Browser; the real fix is a periodic command-buffer flush in Chromium on Android.
- `mvLights` assumes the two views' rotations are equal (Quest, IWER); it falls back to per-view selects otherwise.

## WebGLRenderer (0.187.4)

For IWSDK 1.x, which stays on `WebGLRenderer` (`onBeforeCompile`, `ShaderMaterial`). Replaces super-three 0.185.

Multiview: `new WebGLRenderer( { multiviewStereo: true } )` renders both eyes in one pass with `OCULUS_multiview`;
`renderer.xr.isMultiview` tells whether the session does. Ported from super-three 0.185, with these fixes:

- No deferred texture uploads. super-three held back every texture upload of a multiview pass until after it, because
  an upload in the pass once made Quest Browser drop the framebuffer (three PR #24048, 2022). So everything moved by a
  texture was drawn one frame late: bones, `BatchedMesh` matrices and visibility, instance morphs, data textures of
  custom shaders; and only with multiview, so not in IWER. Now `WebGLObjects.update()` uploads bone, batch and instance
  morph textures before the pass, as it does vertex attributes, and any other texture is uploaded when it is first
  needed, as in three: the same code with and without multiview. Quest 3, Quest Browser 157: uploads in the pass no
  longer lose anything, and 50 of them per frame do not change the GPU time. IWSDK's workaround for super-three
  (`deferred-texture-uploads.js`) finds no deferral and does nothing.
- `BatchedMesh` uploads its draw list only when it changed (three: every frame, in the pass).
- Transmission materials work (super-three: exception in `refreshTransmissionUniforms`, and the shader did not
  compile). The transmission pass is rendered once, with the camera that covers both views.
- `BatchedMesh` draws. super-three put `#extension GL_ANGLE_multi_draw` after the multiview layout qualifier, so the
  shader did not compile and nothing was drawn (silently in IWSDK, which turns shader error checks off). `gl_DrawID`
  itself works with multiview on Quest, so IWSDK's `SimpleBatchedMesh` is no longer needed for it. Its per-object culling
  with array cameras also uses the mesh's local frame now (a bug in three).
- Shader functions of the `common` chunk no longer have a parameter named `viewMatrix`, which multiview defines as a
  macro: invalid GLSL that Quest Browser happens to accept. Custom shaders for multiview must not use the names
  `viewMatrix`, `projectionMatrix`, `modelViewMatrix` and `normalMatrix` for parameters or variables either.
- The `INVALID_ENUM: texParameter` warning at the start of every multiview session is gone.
- Program variants (new in r187) are keyed by the number of views, so a material also drawn into a render target
  keeps its multiview program.

Not ported from super-three: `setPoseTarget()`, `getCameraPose()`, `layersEnabled` / `addLayer()` / `removeLayer()` /
`updateLayers()`, `renderer.setTexture2D()`, the legacy `Geometry` branch of `ObjectLoader`. IWSDK uses none of them.

Perf groups (`renderer.iwsdkPerf.<group>`, `globalThis.__iwsdkPerf`):

| Group | What |
|---|---|
| `mvMatrices` | When the two views differ in translation only, the second model view matrix takes one column and the normal matrix is copied. Same bits as the full computation. The typed arrays are uploaded directly in either mode, without flattening matrix objects. |
| `lightFlags` | The 12 `needsUpdate` flags of a material's light uniforms are written only when they change. |
| `glKick` | As on the WebGL 2 backend: commands go to the GPU process every 0.25 ms while the frame is recorded. On by default only in immersive sessions of Quest Browser, off in IWER native. |

r187 also computes the DFG lookup once per fragment instead of twice per light, and changes direct lighting slightly
(diffuse is reduced by the reflected part), so lit materials look slightly different from r185.

Measured on a Quest 3 (Quest Browser 157), IWSDK bench app, page fps super-three 0.185 -> perf3 (90 Hz):
16 point lights 38 -> 73 (mostly r187 itself), 2000 draws 47 -> 60, 2000 shared-material draws 63 -> 84,
1000 draws 81 -> 89, 1000 moving objects 80 -> 88. 10k instances (20 fps), skinned meshes, UI, particles, shadows and
the kitchen are unchanged. proto-showcase-vr, at its 72 Hz target: 70.8 -> 71.8, same GPU time.

Moving an app from super-three 0.185:

- r187's `PMREMGenerator` makes cube render targets instead of a CubeUV atlas. The shader chunk
  `cube_uv_reflection_fragment` is gone and `envmap_physical_pars_fragment` no longer calls `textureCubeUV()`:
  code that includes or patches either has to be rewritten for a cube map.
- three also removed the constant `CubeUVReflectionMapping`. perf3 keeps it, deprecated, so that apps that import it
  still build; no texture has that mapping anymore.

## Tests

The `webgl` suite (`node test/iwsdk/run.js --suites webgl`) tests `WebGLRenderer`, including real multiview passes on the
desktop: headless Chrome with SwiftShader has `OVR_multiview2`, and each view must match an ordinary render.

- `npm run test-unit`: three's unit tests. With the patches they give the same results as on the three release
  (r187: two `EnvironmentNode` tests caught a refresh-plan bug before 0.187.0).
- `npm run build && npm run test-perf3`: three suites in headless Chrome (SwiftShader WebGPU and WebGL 2), once per
  backend and perf mode; every case that returns a pixel hash must render the same in every mode.
  - `perf3` (`test/iwsdk/cases.js`; modes fast, verify, original and the WebGL 2 group variants): every material
    class, geometry, object, scene and lights change refreshes its render object in every mode and the verify mode
    reports no miss; untouched frames refresh nothing; render objects, pipelines, bundles, nested render contexts and
    the uniform arena render the same pixels in every mode; updateBefore nodes that swap textures (environment
    changes) reach the GPU.
  - `gl` (`test/iwsdk/gl-cases.js`; modes on, off, original, verify, the `glArena` variants and single-group
    variants): GL call order of shadow passes (before the pass, not splitting it), shadow map updates, `msrttDepth`
    through a stand-in `WEBGL_multisampled_render_to_texture`, the multiview fragment shaders of `mvLights`/`mvHemi`
    (no view-indexed matrices with parallel views), the arena (exact pixels every frame, several chunks, slot reuse
    inside a batch), packets, shared plans, sorts, shadow lean walks and the own XR depth texture. Since 0.187.3 also
    `glShadowFast` (`shadow fast:` cases, mode `noShadowFast`: every caster variant and fallback, light, material,
    geometry and map changes, in-place data uploads, record lifetime), in-place map swaps (`map swap:`) and
    adversarial edits from the review (`adv:`).
  - `fix` (`test/iwsdk/fix-cases.js`; modes on, original): the null XR framebuffer on WebGL 2 (default framebuffer
    bound, no GL error, correct pixels) and the `compileAsync()` queue (overlapping and re-entrant calls with their own
    state, synchronous starts, rejections, throws in the synchronous part, XR session changes, `dispose()`, PMREM).

  `--chrome <binary>` or `$CHROME` picks the browser; `--suites gl,fix`, `--backends webgl`, `--modes fast`,
  `--case <name>` narrow the run. The XR cases need an IWER build with `XRGPUBinding` emulation (`--iwer <dir>`).
- Multiview and transient attachments cannot run headless (SwiftShader has no view instancing or `OVR_multiview2`):
  check them on a Quest (`{ transient: false }` / `{ passDescriptor: false }` to A/B). The same holds for
  `xrClearOnAccess`/`xrOwnDepth`, `glKick` and multiview pixels of `mvLights`/`mvHemi`.

## Maintaining

Branches:

- `dev` mirrors upstream three's `dev`. Nothing of this fork is committed to it.
- `iwsdk/r<N>` is the fork for three release N: the upstream tag `r<N>` plus one commit per change (multiview,
  WebGL XR fixes, each perf group, each fix), then the tests, docs and packaging commits. Releases are tagged
  `v0.<N>.<n>` on it.

Moving to a new three release (r188 shown):

```sh
git fetch upstream tag r188 --no-tags
git config rerere.enabled true          # remember conflict resolutions across rebases
git switch -c iwsdk/r188 iwsdk/r187
git rebase --autosquash --onto r188 r187   # folds fixup! commits; resolve per commit, each should lint and build
npm ci && npm run lint && npm run build && npm run test-unit && npm run test-perf3
npm version 0.188.0 --no-git-tag-version   # and set "threeVersion" to "0.188.0"
```

After a rebase, the `untouched frames` case of `npm run test-perf3` names every refresh-property set of the new
release's materials that `_fastMaterialChecks` (`NodeMaterialObserver.js`) lacks; add them (a missing set only
costs speed: such materials use the keyed loop).

Fixes go into the commit that introduced the code, so every change stays one commit and moves cleanly to the next
release. Released commits (tagged `v0.<N>.<n>`) are not rewritten: a fix to one is a `git commit --fixup=<commit>`
on top, and the move to the next three release folds it in (`git rebase --autosquash --onto r188 r187`). New changes
go on top as their own commits (one per group, each linting and building).
Changes that are bugs in three are worth sending upstream: each one merged there is one commit less to carry.

Releasing: bump the version, push the branch and a `v0.<N>.<n>` tag; `.github/workflows/perf3-release.yml`
builds, tests and publishes to npm with provenance (dist-tag `next`; move `latest` after a Quest check with
`npm dist-tag add perf3@<version> latest`).
