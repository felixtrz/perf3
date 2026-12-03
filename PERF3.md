# perf3

perf3 is [three.js](https://github.com/mrdoob/three.js) with patches for the
[Immersive Web SDK](https://github.com/facebook/immersive-web-sdk) (IWSDK): WebGPU XR multiview, WebXR fixes
and per-frame CPU savings for `WebGPURenderer`. Each release is one three release plus a stack of commits; the
API is three's, so it installs in place of `three`.

`WebGLRenderer` (`three`, `build/three.module.js` / `three.core.js`) is untouched. The patches change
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

### Verified

On a Quest 3S with Quest Browser 158.1 (raw three micro scene, December 2026): per-eye headset screenshots are correct
for WebGPU multiview with and without MSAA, with three's output pass and with a shadow map; at 500 boxes (312 in view)
WebGPU multiview runs at 91 fps with 11.8 ms CPU&GPU vs 86 fps / 14.5 ms with two passes. Outside XR the patched build
renders pixel-identical to upstream 0.187 on both backends.

### Limitations

- WebGL 2 backend: draws made before a nested pass (e.g. objects drawn before the first shadow-receiving one) keep their
  color but lose their depth, so later draws can cover them. A full fix needs nested passes to run before the outer
  pass starts. The WebGPU backend does not have this problem (nested passes use their own command encoder).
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
`transform`, `nodeMaterials`, `draw`.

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

## Tests

- `npm run test-unit`: three's unit tests. With the patches they give the same results as on the three release
  (r187: two `EnvironmentNode` tests caught a refresh-plan bug before 0.187.0).
- `npm run build && npm run test-perf3`: `test/iwsdk/cases.js` in headless Chrome (SwiftShader WebGPU and WebGL
  2), once per backend and perf mode (fast, verify, original): every material class, geometry, object, scene and
  lights change refreshes its render object in every mode and the verify mode reports no miss; untouched frames
  refresh nothing; render objects, pipelines, bundles, nested render contexts and the uniform arena render the
  same pixels in every mode; updateBefore nodes that swap textures (environment changes) reach the GPU.
  `--chrome <binary>` or `$CHROME` picks the browser, `--backends webgl` / `--modes fast` / `--case <name>` narrow
  the run. The two XR cases need an IWER build with `XRGPUBinding` emulation (`--iwer <dir>`).
- Multiview and transient attachments cannot run headless (SwiftShader has no view instancing): check them on a
  Quest (`{ transient: false }` / `{ passDescriptor: false }` to A/B).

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
git rebase --onto r188 r187             # resolve per commit; each commit should lint and build
npm ci && npm run lint && npm run build && npm run test-unit && npm run test-perf3
npm version 0.188.0 --no-git-tag-version   # and set "threeVersion" to "0.188.0"
```

After a rebase, the `untouched frames` case of `npm run test-perf3` names every refresh-property set of the new
release's materials that `_fastMaterialChecks` (`NodeMaterialObserver.js`) lacks; add them (a missing set only
costs speed: such materials use the keyed loop).

Fixes go into the commit that introduced the code (`git commit --fixup=<commit>` and
`git rebase -i --autosquash r<N>`), so every change stays one commit and moves cleanly to the next release.
Changes that are bugs in three are worth sending upstream: each one merged there is one commit less to carry.

Releasing: bump the version, push the branch and a `v0.<N>.<n>` tag; `.github/workflows/perf3-release.yml`
builds, tests and publishes to npm with provenance (dist-tag `next`; move `latest` after a Quest check with
`npm dist-tag add perf3@<version> latest`).
