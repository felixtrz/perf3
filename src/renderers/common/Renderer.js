import Animation from './Animation.js';
import RenderObjects from './RenderObjects.js';
import Attributes from './Attributes.js';
import Geometries from './Geometries.js';
import Info from './Info.js';
import Pipelines from './Pipelines.js';
import Bindings from './Bindings.js';
import RenderLists from './RenderLists.js';
import RenderContexts from './RenderContexts.js';
import Textures from './Textures.js';
import Background from './Background.js';
import NodeManager from './nodes/NodeManager.js';
import Color4 from './Color4.js';
import ClippingContext from './ClippingContext.js';
import QuadMesh from './QuadMesh.js';
import RenderBundles from './RenderBundles.js';
import NodeLibrary from './nodes/NodeLibrary.js';
import Lighting from './Lighting.js';
import XRManager from './XRManager.js';
import InspectorBase from './InspectorBase.js';
import CanvasTarget from './CanvasTarget.js';
import { AttributeType } from './Constants.js';
import StandardDrawingPipeline from './StandardDrawingPipeline.js';

import NodeMaterial from '../../materials/nodes/NodeMaterial.js';

import { Scene } from '../../scenes/Scene.js';
import { ColorManagement } from '../../math/ColorManagement.js';
import { Vector2 } from '../../math/Vector2.js';
import { Vector4 } from '../../math/Vector4.js';
import { RenderTarget } from '../../core/RenderTarget.js';
import { DoubleSide, BackSide, FrontSide, SRGBColorSpace, NoToneMapping, LinearFilter, HalfFloatType, RGBAFormat, PCFShadowMap, PCFSoftShadowMap, VSMShadowMap, RenderObjectRefreshType } from '../../constants.js';

import { float, vec3, vec4, Fn } from '../../nodes/tsl/TSLCore.js';
import { reference } from '../../nodes/accessors/ReferenceNode.js';
import { highpModelNormalViewMatrix, highpModelViewMatrix } from '../../nodes/accessors/ModelNode.js';
import { context } from '../../nodes/core/ContextNode.js';
import { error, warn, warnOnce, yieldToMain } from '../../utils.js';

const _scene = /*@__PURE__*/ new Scene();
const _drawingBufferSize = /*@__PURE__*/ new Vector2();
const _screen = /*@__PURE__*/ new Vector4();
const _vector4 = /*@__PURE__*/ new Vector4();

// the rejection of compileAsync() calls cancelled by dispose()
function _compileAbortError() {

	const error = new Error( 'Renderer: compileAsync() was cancelled since the renderer was disposed.' );
	error.name = 'AbortError';

	return error;

}

const _shadowSide = { [ FrontSide ]: BackSide, [ BackSide ]: FrontSide, [ DoubleSide ]: DoubleSide };

// perf3-gl `shadowsFirst`: chain keys of the render object lookups in Renderer._renderShadowsFirst().
const _shadowsFirstKeys = [ null, null, null, null ];

// IWSDK perf: refresh types of render objects that refresh from their refresh plan (see Bindings.getRefreshPlan()):
// only the world matrix changed / nothing the observer tracks changed (node materials), each also with the shared
// refresh of the first render object of the observer in a render
const _TRANSFORM_REFRESH = 3; // 4: partial refresh, handled by the range checks below
const _SHARED_TRANSFORM_REFRESH = 5;
const _SHARED_PARTIAL_REFRESH = 6;

// IWSDK perf hunk groups, all on by default. globalThis.__iwsdkPerf seeds them when a renderer is constructed:
// `false` turns every group off (three's original code paths), an object sets single groups ({ observer: false });
// the observer group also takes 'verify' (fast and original change detection side by side, misses are reported;
// `'verify'` alone sets it with every other group on).

const _iwsdkPerfGroups = [ 'observer', 'renderObject', 'passDescriptor', 'transient', 'uniforms', 'arena', 'fixed', 'nodes', 'transform', 'nodeMaterials', 'draw',
	// perf3-gl (IWSDK patches/perf3-gl)
	'mvLights', 'mvHemi',
	'xrClearOnAccess', 'xrOwnDepth',
	'shadowsFirst',
	'glArena',
	'glDraw',
	'glSharedBuffers',
	'glUniforms',
	'glPlan',
	'glLookup',
	'glAlloc',
	'glShadowLean',
	'glKick',
	'glAlias',
	'glState',
	'glPacket',
	'glDirect',
	'glPlanShare',
	'glSort',
	'glGroupSkip',
	'glFlat',
	'glShadowFast' ];

function _iwsdkPerfFlags() {

	const flags = { verifyStats: null };
	const config = globalThis.__iwsdkPerf;

	for ( const group of _iwsdkPerfGroups ) {

		let value = true;

		if ( config === false ) value = false;
		else if ( config === 'verify' && group === 'observer' ) value = 'verify';
		else if ( config !== null && typeof config === 'object' && config[ group ] !== undefined ) value = config[ group ];

		flags[ group ] = value;

	}

	return flags;

}

// The time in milliseconds an async compilation works before it yields to the main thread.
const _compileYieldInterval = 8;

// The maximum number of pipelines an async compilation creates at the same time.
// Too many pipelines in flight stall the rendering of new frames.
const _maxCompilingPipelines = 16;

/**
 * Yields to the main thread during an async compilation, but only after a time
 * budget, so the compilation does not wait for a new task or frame after every
 * small piece of work.
 *
 * @private
 */
class CompileScheduler {

	constructor() {

		this.lastYieldTime = performance.now();

	}

	/**
	 * Whether the compilation worked longer than the time budget since the last yield.
	 *
	 * @return {boolean} Whether the compilation should yield to the main thread.
	 */
	needsYield() {

		return performance.now() - this.lastYieldTime >= _compileYieldInterval;

	}

	/**
	 * Yields to the main thread until the next frame was rendered. `scheduler.yield()`
	 * alone is not enough, since its continuations run before the browser renders.
	 *
	 * @return {Promise} A promise that resolves when the compilation can continue.
	 */
	async yield() {

		if ( typeof requestAnimationFrame === 'undefined' || ( typeof document !== 'undefined' && document.hidden === true ) ) {

			// no frames are rendered
			await yieldToMain();

		} else {

			await new Promise( ( resolve ) => {

				let resolved = false;

				const done = () => {

					if ( resolved === false ) {

						resolved = true;
						resolve();

					}

				};

				// continue in a new task after the next frame was rendered
				requestAnimationFrame( () => setTimeout( done, 0 ) );

				// requestAnimationFrame() stops if the page is hidden in the meantime
				setTimeout( done, 100 );

			} );

		}

		this.lastYieldTime = performance.now();

	}

}

/**
 * Base class for renderers.
 */
class Renderer {

	/**
	 * Renderer options.
	 *
	 * @typedef {Object} Renderer~Options
	 * @property {boolean} [logarithmicDepthBuffer=false] - Whether logarithmic depth buffer is enabled or not. Ignored when a reversed depth buffer is in use.
	 * @property {boolean} [reversedDepthBuffer=false] - Whether reversed depth buffer is enabled or not.
	 * @property {boolean} [alpha=true] - Whether the default framebuffer (which represents the final contents of the canvas) should be transparent or opaque.
	 * @property {boolean} [depth=true] - Whether the default framebuffer should have a depth buffer or not.
	 * @property {boolean} [stencil=false] - Whether the default framebuffer should have a stencil buffer or not.
	 * @property {boolean} [antialias=false] - Whether MSAA as the default anti-aliasing should be enabled or not.
	 * @property {number} [samples=0] - When `antialias` is `true`, `4` samples are used by default. This parameter can set to any other integer value than 0
	 * to overwrite the default.
	 * @property {?Function} [getFallback=null] - This callback function can be used to provide a fallback backend, if the primary backend can't be targeted.
	 * @property {number} [outputBufferType=HalfFloatType] - Defines the type of output buffers. The default `HalfFloatType` is recommend for best
	 * quality. To save memory and bandwidth, `UnsignedByteType` might be used. This will reduce rendering quality though.
	 * @property {boolean} [multiview=false] - If set to `true`, the renderer will use multiview during WebXR rendering if supported.
	 */

	/**
	 * Constructs a new renderer.
	 *
	 * @param {Backend} backend - The backend the renderer is targeting (e.g. WebGPU or WebGL 2).
	 * @param {Renderer~Options} [parameters] - The configuration parameter.

	 */
	constructor( backend, parameters = {} ) {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isRenderer = true;

		/**
		 * IWSDK perf hunk groups (kill switches for A/B measurements), see patches/README.md. Seeded from
		 * `globalThis.__iwsdkPerf` at construction; change them before the first render.
		 *
		 * @type {Object}
		 */
		this.iwsdkPerf = _iwsdkPerfFlags();

		//

		const {
			logarithmicDepthBuffer = false,
			reversedDepthBuffer = false,
			alpha = true,
			depth = true,
			stencil = false,
			antialias = false,
			samples = 0,
			getFallback = null,
			outputBufferType = HalfFloatType,
			multiview = false
		} = parameters;

		/**
		 * A reference to the current backend.
		 *
		 * @type {Backend}
		 */
		this.backend = backend;

		/**
		 * Whether the renderer should automatically clear the current rendering target
		 * before execute a `render()` call. The target can be the canvas (default framebuffer)
		 * or the current bound render target (custom framebuffer).
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.autoClear = true;

		/**
		 * When `autoClear` is set to `true`, this property defines whether the renderer
		 * should clear the color buffer.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.autoClearColor = true;

		/**
		 * When `autoClear` is set to `true`, this property defines whether the renderer
		 * should clear the depth buffer.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.autoClearDepth = true;

		/**
		 * When `autoClear` is set to `true`, this property defines whether the renderer
		 * should clear the stencil buffer.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.autoClearStencil = true;

		/**
		 * Whether the default framebuffer should be transparent or opaque.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.alpha = alpha;

		/**
		 * Whether logarithmic depth buffer is enabled or not. It is disabled
		 * on initialization when a reversed depth buffer is in use.
		 *
		 * @type {boolean}
		 * @default false
		 * @readonly
		 */
		this.logarithmicDepthBuffer = logarithmicDepthBuffer;

		/**
		 * Whether reversed depth buffer is enabled or not.
		 *
		 * @type {boolean}
		 * @default false
		 * @readonly
		 */
		this.reversedDepthBuffer = reversedDepthBuffer;

		/**
		 * Defines the output color space of the renderer.
		 *
		 * @type {string}
		 * @default SRGBColorSpace
		 */
		this.outputColorSpace = SRGBColorSpace;

		/**
		 * Defines the tone mapping of the renderer.
		 *
		 * @type {number}
		 * @default NoToneMapping
		 */
		this.toneMapping = NoToneMapping;

		/**
		 * Defines the tone mapping exposure.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.toneMappingExposure = 1.0;

		/**
		 * Whether the renderer should sort its render lists or not.
		 *
		 * Note: Sorting is used to attempt to properly render objects that have some degree of transparency.
		 * By definition, sorting objects may not work in all cases. Depending on the needs of application,
		 * it may be necessary to turn off sorting and use other methods to deal with transparency rendering
		 * e.g. manually determining each object's rendering order.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.sortObjects = true;

		/**
		 * Whether the default framebuffer should have a depth buffer or not.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.depth = depth;

		/**
		 * Whether the default framebuffer should have a stencil buffer or not.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.stencil = stencil;

		/**
		 * Holds a series of statistical information about the GPU memory
		 * and the rendering process. Useful for debugging and monitoring.
		 *
		 * @type {Info}
		 */
		this.info = new Info();

		/**
		 * A global context node that stores override nodes for specific transformations or calculations.
		 * These nodes can be used to replace default behavior in the rendering pipeline.
		 *
		 * @type {ContextNode}
		 * @property {Object} value - The context value object.
		 */
		this.contextNode = context();

		/**
		 * The node library defines how certain library objects like materials, lights
		 * or tone mapping functions are mapped to node types. This is required since
		 * although instances of classes like `MeshBasicMaterial` or `PointLight` can
		 * be part of the scene graph, they are internally represented as nodes for
		 * further processing.
		 *
		 * @type {NodeLibrary}
		 */
		this.library = new NodeLibrary();

		/**
		 * A map-like data structure for managing lights.
		 *
		 * @type {Lighting}
		 */
		this.lighting = new Lighting();

		/**
		 * The current drawing pipeline. See {@link Renderer#drawingPipeline}.
		 *
		 * @private
		 * @type {StandardDrawingPipeline}
		 */
		this._drawingPipeline = null;

		this.drawingPipeline = new StandardDrawingPipeline();

		/**
		 * perf3-gl `glShadowLean`: the shadow render object function of the shadow map update in progress, set by
		 * `ShadowNode.updateShadow()` when its renders may take the lean scene walk (see `_shadowLeanCollect()`).
		 *
		 * @private
		 * @type {?Function}
		 */
		this._shadowLeanFunction = null;

		/**
		 * perf3-gl `glShadowLean`: the collected casters per call depth (object, geometry, material, group, clipping
		 * context per item) and their occlusion test count.
		 *
		 * @private
		 * @type {Array<Array>}
		 */
		this._shadowLeanLists = [];
		this._shadowLeanOcclusion = 0;
		this._shadowLeanLastOcclusion = null;

		/**
		 * perf3-gl `glShadowFast`: the number of the current lean shadow render (fast records need a full-path draw
		 * of their node builder state in the same render), Object3D's callbacks, and statistics (casters drawn fast /
		 * through the full path).
		 *
		 * @private
		 */
		this._shadowFastSerial = 0;
		this._shadowFastProto = null;

		/**
		 * perf3-gl `glShadowFast`: the records per caster (renderer-owned, nothing is stored on user objects), the pass
		 * state per shadow map (render target), the live passes, and how many frames a record (or a pass) is kept without being
		 * drawn before it is dropped and its arena slots are released (`_shadowFastKeep`; checked every
		 * min( keep, 30 ) frames).
		 *
		 * @private
		 */
		this._shadowFastObjects = new WeakMap();
		this._shadowFastPassMap = new WeakMap();
		this._shadowFastPassList = [];
		this._shadowFastKeep = 120;
		this._shadowFastSweptAt = 0;
		this._shadowFastStats = { fast: 0, full: 0, built: 0, rejected: 0, textureChanges: 0, dataUploads: 0, dropped: 0, reasons: {}, reasonsOn: false, fullReasons: {}, buildReasons: {} };

		// internals

		/**
		 * The number of MSAA samples.
		 *
		 * @private
		 * @type {number}
		 * @default 0
		 */
		this._samples = samples || ( antialias === true ? 4 : 0 );

		/**
		 * OnCanvasTargetResize callback function.
		 *
		 * @private
		 * @type {Function}
		 */
		this._onCanvasTargetResize = this._onCanvasTargetResize.bind( this );

		/**
		 * OnCanvasTargetDispose callback function.
		 *
		 * @private
		 * @type {Function}
		 */
		this._onCanvasTargetDispose = this._onCanvasTargetDispose.bind( this );

		/**
		 * The canvas target for rendering.
		 *
		 * @private
		 * @type {CanvasTarget}
		 */
		this._canvasTarget = new CanvasTarget( backend.getDomElement() );
		this._canvasTarget.addEventListener( 'resize', this._onCanvasTargetResize );
		this._canvasTarget.addEventListener( 'dispose', this._onCanvasTargetDispose );
		this._canvasTarget.isDefaultCanvasTarget = true;

		/**
		 * The inspector provides information about the internal renderer state.
		 *
		 * @private
		 * @type {InspectorBase}
		 */
		this._inspector = new InspectorBase();
		this._inspector.setRenderer( this );

		/**
		 * This callback function can be used to provide a fallback backend, if the primary backend can't be targeted.
		 *
		 * @private
		 * @type {?Function}
		 */
		this._getFallback = getFallback;

		/**
		 * A reference to a renderer module for managing shader attributes.
		 *
		 * @private
		 * @type {?Attributes}
		 * @default null
		 */
		this._attributes = null;

		/**
		 * A reference to a renderer module for managing geometries.
		 *
		 * @private
		 * @type {?Geometries}
		 * @default null
		 */
		this._geometries = null;

		/**
		 * A reference to a renderer module for managing node related logic.
		 *
		 * @private
		 * @type {?NodeManager}
		 * @default null
		 */
		this._nodes = null;

		/**
		 * A reference to a renderer module for managing the internal animation loop.
		 *
		 * @private
		 * @type {?Animation}
		 * @default null
		 */
		this._animation = null;

		/**
		 * A reference to a renderer module for managing shader program bindings.
		 *
		 * @private
		 * @type {?Bindings}
		 * @default null
		 */
		this._bindings = null;

		/**
		 * A reference to a renderer module for managing render objects.
		 *
		 * @private
		 * @type {?RenderObjects}
		 * @default null
		 */
		this._objects = null;

		/**
		 * A reference to a renderer module for managing render and compute pipelines.
		 *
		 * @private
		 * @type {?Pipelines}
		 * @default null
		 */
		this._pipelines = null;

		/**
		 * A reference to a renderer module for managing render bundles.
		 *
		 * @private
		 * @type {?RenderBundles}
		 * @default null
		 */
		this._bundles = null;

		/**
		 * A reference to a renderer module for managing render lists.
		 *
		 * @private
		 * @type {?RenderLists}
		 * @default null
		 */
		this._renderLists = null;

		/**
		 * A reference to a renderer module for managing render contexts.
		 *
		 * @private
		 * @type {?RenderContexts}
		 * @default null
		 */
		this._renderContexts = null;

		/**
		 * A reference to a renderer module for managing textures.
		 *
		 * @private
		 * @type {?Textures}
		 * @default null
		 */
		this._textures = null;

		/**
		 * A reference to a renderer module for backgrounds.
		 *
		 * @private
		 * @type {?Background}
		 * @default null
		 */
		this._background = null;

		/**
		 * Cache for the fullscreen quad.
		 * This fullscreen quad is used for internal render passes
		 * like the tone mapping and color space output pass.
		 *
		 * @private
		 * @type {Map<Texture,QuadMesh>}
		 */
		this._quadCache = new Map();

		/**
		 * A reference to the current render context.
		 *
		 * @private
		 * @type {?RenderContext}
		 * @default null
		 */
		this._currentRenderContext = null;

		/**
		 * A custom sort function for the opaque render list.
		 *
		 * @private
		 * @type {?Function}
		 * @default null
		 */
		this._opaqueSort = null;

		/**
		 * A custom sort function for the transparent render list.
		 *
		 * @private
		 * @type {?Function}
		 * @default null
		 */
		this._transparentSort = null;

		/**
		 * Cache of framebuffer targets per canvas target.
		 *
		 * @private
		 * @type {Map<CanvasTarget, RenderTarget>}
		 */
		this._frameBufferTargets = new Map();

		const alphaClear = this.alpha === true ? 0 : 1;

		/**
		 * The clear color value.
		 *
		 * @private
		 * @type {Color4}
		 */
		this._clearColor = new Color4( 0, 0, 0, alphaClear );

		/**
		 * The clear depth value.
		 *
		 * @private
		 * @type {number}
		 * @default 1
		 */
		this._clearDepth = 1;

		/**
		 * The clear stencil value.
		 *
		 * @private
		 * @type {number}
		 * @default 0
		 */
		this._clearStencil = 0;

		/**
		 * The current render target.
		 *
		 * @private
		 * @type {?RenderTarget}
		 * @default null
		 */
		this._renderTarget = null;

		/**
		 * The active cube face.
		 *
		 * @private
		 * @type {number}
		 * @default 0
		 */
		this._activeCubeFace = 0;

		/**
		 * The active mipmap level.
		 *
		 * @private
		 * @type {number}
		 * @default 0
		 */
		this._activeMipmapLevel = 0;

		/**
		 * The current output render target.
		 *
		 * @private
		 * @type {?RenderTarget}
		 * @default null
		 */
		this._outputRenderTarget = null;

		/**
		 * The MRT setting.
		 *
		 * @private
		 * @type {?MRTNode}
		 * @default null
		 */
		this._mrt = null;

		/**
		 * This function defines how a render object is going
		 * to be rendered.
		 *
		 * @private
		 * @type {?Function}
		 * @default null
		 */
		this._renderObjectFunction = null;

		/**
		 * Used to keep track of the current render object function.
		 *
		 * @private
		 * @type {?Function}
		 * @default null
		 */
		this._currentRenderObjectFunction = null;

		/**
		 * Used to keep track of the current render bundle.
		 *
		 * @private
		 * @type {?RenderBundle}
		 * @default null
		 */
		this._currentRenderBundle = null;

		/**
		 * Next to `_renderObjectFunction()`, this function provides another hook
		 * for influencing the render process of a render object. It is meant for internal
		 * use and only relevant for `compileAsync()` right now. Instead of using
		 * the default logic of `_renderObjectDirect()` which actually draws the render object,
		 * a different function might be used which performs no draw but just the node
		 * and pipeline updates.
		 *
		 * @private
		 * @type {Function}
		 */
		this._handleObjectFunction = this._renderObjectDirect;

		/**
		 * Indicates whether the device has been lost or not. In WebGL terms, the device
		 * lost is considered as a context lost. When this is set to `true`, rendering
		 * isn't possible anymore.
		 *
		 * @private
		 * @type {boolean}
		 * @default false
		 */
		this._isDeviceLost = false;

		/**
		 * A callback function that defines what should happen when a device/context lost occurs.
		 *
		 * @type {Function}
		 */
		this.onDeviceLost = this._onDeviceLost;

		/**
		 * A callback function that defines what should happen when an uncaptured
		 * backend error is reported (e.g. a WebGPU validation/out-of-memory/internal
		 * error raised outside an error scope). Applications can override this to
		 * surface errors in their own UI without letting them escalate to a device
		 * loss. The default implementation logs to the console.
		 *
		 * @type {Function}
		 */
		this.onError = this._onError;

		/**
		 * Defines the type of output buffers. The default `HalfFloatType` is recommend for
		 * best quality. To save memory and bandwidth, `UnsignedByteType` might be used.
		 * This will reduce rendering quality though.
		 *
		 * @private
		 * @type {number}
		 * @default HalfFloatType
		 */
		this._outputBufferType = outputBufferType;

		/**
		 * A cache for shadow nodes per material
		 *
		 * @private
		 * @type {WeakMap<Material, Object>}
		 */
		this._cacheShadowNodes = new WeakMap();

		/**
		 * Whether the renderer has been initialized or not.
		 *
		 * @private
		 * @type {boolean}
		 * @default false
		 */
		this._initialized = false;

		/**
		 * The call depth of the renderer. Counts the number of
		 * nested render calls.
		 *
		 * @private
		 * @type {number}
		 * @default - 1
		 */
		this._callDepth = - 1;

		/**
		 * A reference to the promise which initializes the renderer.
		 *
		 * @private
		 * @type {?Promise<this>}
		 * @default null
		 */
		this._initPromise = null;

		/**
		 * Render and compute work items processed sequentially by `compileAsync()`.
		 *
		 * @private
		 * @type {?Array<Object>}
		 * @default null
		 */
		this._compilationPromises = null;

		/**
		 * The state of the current precompilation in `compileAsync()`.
		 * `null` when the renderer is not precompiling.
		 *
		 * @private
		 * @type {?Object}
		 * @default null
		 */
		this._precompilationState = null;

		/**
		 * The tail of the `compileAsync()` queue: a promise that settles when the last queued call
		 * has settled, `null` when no call is pending. Calls are serialised since they share the
		 * precompilation state.
		 *
		 * @private
		 * @type {?Promise}
		 * @default null
		 */
		this._compileQueue = null;

		/**
		 * The reject functions of the `compileAsync()` calls waiting in the queue. `dispose()` rejects them.
		 *
		 * @private
		 * @type {Set<function(Error)>}
		 */
		this._compileWaiting = new Set();

		/**
		 * The renderer state that a queued `compileAsync()` call replaced with the state it was made with,
		 * restored at the end of its synchronous part. `null` otherwise.
		 *
		 * @private
		 * @type {?Object}
		 * @default null
		 */
		this._compileRestoreState = null;

		/**
		 * Whether `dispose()` was called: later `compileAsync()` calls reject.
		 *
		 * @private
		 * @type {boolean}
		 * @default false
		 */
		this._compileDisposed = false;

		/**
		 * When an override material is in use, this property points to the current
		 * source material during the rendering of a render object.
		 *
		 * @private
		 * @type {?Material}
		 * @default null
		 */
		this._currentSourceMaterial = null;

		/**
		 * Whether the renderer should render transparent render objects or not.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.transparent = true;

		/**
		 * Whether the renderer should render opaque render objects or not.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.opaque = true;

		/**
		 * Shadow map configuration
		 * @typedef {Object} ShadowMapConfig
		 * @property {boolean} enabled - Whether to globally enable shadows or not.
		 * @property {boolean} transmitted - Whether to enable light transmission through non-opaque materials.
		 * @property {number} type - The shadow map type.
		 */

		/**
		 * The renderer's shadow configuration.
		 *
		 * @type {ShadowMapConfig}
		 */
		this.shadowMap = {
			enabled: false,
			transmitted: false,
			type: PCFShadowMap
		};

		/**
		 * XR configuration.
		 * @typedef {Object} XRConfig
		 * @property {boolean} enabled - Whether to globally enable XR or not.
		 */

		/**
		 * The renderer's XR manager.
		 *
		 * @type {XRManager}
		 */
		this.xr = new XRManager( this, multiview );

		/**
		 * Debug configuration.
		 * @typedef {Object} DebugConfig
		 * @property {boolean} checkShaderErrors - Whether shader errors should be checked or not.
		 * @property {Object} diagnostics - Diagnostics configuration for the shader generation.
		 * @property {boolean} diagnostics.keywords - Whether declaration names that collide with reserved keywords should be renamed or not.
		 * @property {?Function} onNodeBuilderCreated - A callback function that is executed after a node builder has been created and before it is built.
		 * @property {?Function} onShaderError - A callback function that is executed when a shader error happens. Only supported with WebGL 2 right now.
		 * @property {Function} getShaderAsync - Allows the get the raw shader code for the given scene, camera and 3D object.
		 */

		/**
		 * The renderer's debug configuration.
		 *
		 * @type {DebugConfig}
		 */
		this.debug = {
			checkShaderErrors: true,
			diagnostics: {
				keywords: false
			},
			onNodeBuilderCreated: null,
			onShaderError: null,
			getShaderAsync: async ( scene, camera, object ) => {

				await this.compileAsync( object, camera, scene );

				const useFrameBufferTarget = this.needsFrameBufferTarget && this._renderTarget === null;
				const renderTarget = useFrameBufferTarget ? this._getFrameBufferTarget() : ( this._renderTarget || this._outputRenderTarget );

				const renderList = this._renderLists.get( scene, camera, this.lighting );
				const renderContext = this._renderContexts.get( renderTarget, this._mrt, 0, camera );

				const material = scene.overrideMaterial || object.material;

				const renderObject = this._objects.get( object, material, scene, camera, renderList.lightsNode, renderContext, renderContext.clippingContext );

				const { fragmentShader, vertexShader } = renderObject.getNodeBuilderState();

				return { fragmentShader, vertexShader };

			}
		};

	}

	/**
	 * Decides which objects of a scene are rendered and how they are submitted
	 * to the render list. Assigning a drawing pipeline binds it to this renderer.
	 * The default is a {@link StandardDrawingPipeline}. This property is experimental.
	 *
	 * @type {StandardDrawingPipeline}
	 */
	set drawingPipeline( pipeline ) {

		pipeline.renderer = this;

		this._drawingPipeline = pipeline;

	}

	get drawingPipeline() {

		return this._drawingPipeline;

	}

	/**
	 * Initializes the renderer so it is ready for usage.
	 *
	 * @async
	 * @return {Promise<this>} A Promise that resolves when the renderer has been initialized.
	 */
	async init() {

		if ( this._initPromise !== null ) {

			return this._initPromise;

		}

		this._initPromise = new Promise( async ( resolve, reject ) => {

			let backend = this.backend;

			try {

				await backend.init( this );

			} catch ( error ) {

				if ( this._getFallback !== null ) {

					// try the fallback

					try {

						this.backend = backend = this._getFallback( error );
						await backend.init( this );

					} catch ( error ) {

						reject( error );
						return;

					}

				} else {

					reject( error );
					return;

				}

			}

			if ( this.logarithmicDepthBuffer === true && this.reversedDepthBuffer === true ) {

				warn( 'WebGPURenderer: Logarithmic depth buffer is ignored when reversed depth buffer is enabled.' );

				this.logarithmicDepthBuffer = false;

			}

			this._nodes = new NodeManager( this, backend );
			this._animation = new Animation( this, this._nodes, this.info );
			this._attributes = new Attributes( backend, this.info );
			this._background = new Background( this, this._nodes );
			this._geometries = new Geometries( backend, this._attributes, this.info );
			this._textures = new Textures( this, backend, this.info );
			this._pipelines = new Pipelines( backend, this._nodes, this.info );
			this._bindings = new Bindings( backend, this._nodes, this._textures, this._attributes, this._pipelines, this.info );
			this._objects = new RenderObjects( this, this._nodes, this._geometries, this._pipelines, this._bindings, this.info );
			this._renderLists = new RenderLists();
			this._bundles = new RenderBundles();
			this._renderContexts = new RenderContexts( this );

			//

			this._initialized = true;

			resolve( this );

		} );

		return this._initPromise;

	}

	/**
	 * A reference to the canvas element the renderer is drawing to.
	 * This value of this property will automatically be created by
	 * the renderer.
	 *
	 * @type {HTMLCanvasElement|OffscreenCanvas}
	 */
	get domElement() {

		return this._canvasTarget.domElement;

	}

	/**
	 * The coordinate system of the renderer. The value of this property
	 * depends on the selected backend. Either `THREE.WebGLCoordinateSystem` or
	 * `THREE.WebGPUCoordinateSystem`.
	 *
	 * @readonly
	 * @type {number}
	 */
	get coordinateSystem() {

		return this.backend.coordinateSystem;

	}

	/**
	 * Compiles all materials in the given scene. This can be useful to avoid a
	 * phenomenon which is called "shader compilation stutter", which occurs when
	 * rendering an object with a new shader for the first time.
	 * The active drawing pipeline also prepares its geometry resources and compute pipelines.
	 *
	 * If you want to add a 3D object to an existing scene, use the third optional
	 * parameter for applying the target scene. Note that the (target) scene's lighting
	 * and environment must be configured before calling this method.
	 *
	 * Calls are serialised: a call made while another one is pending waits for it (this includes calls
	 * made from inside a compile, e.g. from `onBeforeRender()`). Each call compiles with the renderer state
	 * of the moment it is made (render target, active cube face and mipmap level, MRT, output render target,
	 * `contextNode` and the XR session), but with the scene, its objects and materials and the camera as they
	 * are when it starts. A call made right after awaiting the previous one starts synchronously. `dispose()`
	 * rejects the calls still waiting, and every later call, with an `AbortError`.
	 *
	 * Awaiting `compileAsync()` from anything a compile awaits (e.g. a custom `drawingPipeline.prepareAsync()`)
	 * deadlocks. `onProgress` is invoked while later work items are being compiled; a `render()` from it is
	 * not supported.
	 *
	 * @async
	 * @param {Object3D} scene - The scene or 3D object to precompile.
	 * @param {Camera} camera - The camera that is used to render the scene.
	 * @param {?Scene} targetScene - If the first argument is a 3D object, this parameter must represent the scene the 3D object is going to be added.
	 * @param {onProgressCallback} [onProgress] - Executed while the compilation is in progress.
	 * @return {Promise} A Promise that resolves when the compile has been finished.
	 */
	compileAsync( scene, camera, targetScene = null, onProgress = null ) {

		if ( this._compileDisposed === true ) return Promise.reject( _compileAbortError() );

		// Calls are serialised since they share the precompilation state. The slot in the queue is reserved
		// before the call runs, so a call made during its synchronous part queues behind it.

		const callState = this._getCallState();

		const previous = this._compileQueue;

		let release;
		const slot = new Promise( ( resolve ) => release = resolve );

		this._compileQueue = slot;

		let run;
		let cancelled = false;

		if ( previous === null ) {

			run = this._runCompileAsync( scene, camera, targetScene, onProgress, callState );

		} else {

			run = new Promise( ( resolve, reject ) => {

				const cancel = ( error ) => {

					cancelled = true;
					reject( error );

				};

				this._compileWaiting.add( cancel );

				previous.then( () => {

					if ( this._compileWaiting.delete( cancel ) === false ) return; // cancelled by dispose()

					this._runCompileAsync( scene, camera, targetScene, onProgress, callState ).then( resolve, reject );

				} );

			} );

		}

		// the first reaction on `run`: the queue is free again before the caller's own continuation runs, so a call
		// made right after awaiting the previous one starts synchronously. A cancelled call keeps its slot until the
		// call before it settled, so the queue stays held by a call still in flight.

		const free = () => {

			if ( this._compileQueue === slot ) this._compileQueue = null;

			release();

		};

		const settle = () => {

			if ( cancelled === true ) previous.then( free );
			else free();

		};

		run.then( settle, settle );

		return run;

	}

	/**
	 * Runs one `compileAsync()` call. A throw in the synchronous part is cleaned up by `_compileAsync()` itself;
	 * a later one leaves the state of the work item it happened in, which is finished here. No other call runs at
	 * the same time, so the state found then is the call's own.
	 *
	 * @private
	 * @param {Object3D} scene - The scene or 3D object to precompile.
	 * @param {Camera} camera - The camera that is used to render the scene.
	 * @param {?Scene} targetScene - The scene the 3D object is going to be added to.
	 * @param {?onProgressCallback} onProgress - Executed while the compilation is in progress.
	 * @param {Object} callState - The renderer state the call was made with, see `_getCallState()`.
	 * @return {Promise} A Promise that resolves when the compile has been finished.
	 */
	_runCompileAsync( scene, camera, targetScene, onProgress, callState ) {

		return this._compileAsync( scene, camera, targetScene, onProgress, callState ).catch( ( error ) => {

			if ( this._precompilationState !== null ) this._finishPreCompile();
			if ( this._compileRestoreState !== null ) this._restoreCompileState();

			throw error;

		} );

	}

	/**
	 * Returns the renderer state `compileAsync()` compiles with.
	 *
	 * @private
	 * @return {Object} The state.
	 */
	_getCompileState() {

		return {
			renderTarget: this._renderTarget,
			activeCubeFace: this._activeCubeFace,
			activeMipmapLevel: this._activeMipmapLevel,
			mrt: this._mrt,
			outputRenderTarget: this._outputRenderTarget,
			contextNode: this.contextNode,
			xrPresenting: this.xr.isPresenting === true,
			xrSession: this.xr.getSession()
		};

	}

	/**
	 * Returns the state a `compileAsync()` call made now compiles with: the current state, or, for a call made
	 * while a compile has its state applied (e.g. from `onBeforeRender()`), the state the app had set.
	 *
	 * @private
	 * @return {Object} The state.
	 */
	_getCallState() {

		const state = this._getCompileState();

		const precompilationState = this._precompilationState;

		if ( this._compileRestoreState !== null ) {

			Object.assign( state, this._compileRestoreState, { xrPresenting: state.xrPresenting, xrSession: state.xrSession } );

		} else if ( precompilationState !== null ) {

			state.renderTarget = precompilationState.previousRenderTarget;
			state.activeCubeFace = precompilationState.previousActiveCubeFace;
			state.activeMipmapLevel = precompilationState.previousActiveMipmapLevel;
			state.mrt = precompilationState.previousMRT;
			state.contextNode = precompilationState.previousContextNode;

		}

		return state;

	}

	/**
	 * Applies the state a `compileAsync()` call was made with, when it differs from the current one (a queued
	 * call). The current state is kept in `_compileRestoreState`. When an XR session started, ended or was
	 * replaced since the call, the output target of that time is stale: the current output target is used, and
	 * a render target equal to the stale output target is dropped.
	 *
	 * @private
	 * @param {Object} state - The state the call was made with.
	 */
	_applyCompileState( state ) {

		const current = this._getCompileState();

		let { renderTarget, outputRenderTarget } = state;

		if ( state.xrPresenting !== current.xrPresenting || state.xrSession !== current.xrSession ) {

			if ( renderTarget === outputRenderTarget ) renderTarget = null;
			outputRenderTarget = current.outputRenderTarget;

		}

		if ( renderTarget === current.renderTarget && state.activeCubeFace === current.activeCubeFace && state.activeMipmapLevel === current.activeMipmapLevel &&
			state.mrt === current.mrt && outputRenderTarget === current.outputRenderTarget && state.contextNode === current.contextNode ) return;

		this._compileRestoreState = current;

		this.setOutputRenderTarget( outputRenderTarget );
		this.setRenderTarget( renderTarget, state.activeCubeFace, state.activeMipmapLevel );
		this.setMRT( state.mrt );
		this.contextNode = state.contextNode;

	}

	/**
	 * Restores the state `_applyCompileState()` replaced.
	 *
	 * @private
	 */
	_restoreCompileState() {

		const state = this._compileRestoreState;

		this._compileRestoreState = null;

		this.setOutputRenderTarget( state.outputRenderTarget );
		this.setRenderTarget( state.renderTarget, state.activeCubeFace, state.activeMipmapLevel );
		this.setMRT( state.mrt );
		this.contextNode = state.contextNode;

	}

	/**
	 * The body of `compileAsync()`. Only one call runs at a time.
	 *
	 * @private
	 * @async
	 * @param {Object3D} scene - The scene or 3D object to precompile.
	 * @param {Camera} camera - The camera that is used to render the scene.
	 * @param {?Scene} targetScene - The scene the 3D object is going to be added to.
	 * @param {?onProgressCallback} onProgress - Executed while the compilation is in progress.
	 * @param {Object} callState - The renderer state the call was made with, see `_getCallState()`.
	 * @return {Promise} A Promise that resolves when the compile has been finished.
	 */
	async _compileAsync( scene, camera, targetScene, onProgress, callState ) {

		if ( this._isDeviceLost === true ) return;

		if ( this._initialized === false ) await this.init();

		// only awaited when the drawing pipeline prepares something, so the state below is still taken synchronously

		const prepare = this.drawingPipeline.prepareAsync( scene, camera );

		if ( prepare !== undefined ) await prepare;

		if ( this.shadowMap.type === PCFSoftShadowMap ) {

			warn( 'WebGPURenderer: PCFSoftShadowMap has been removed. Using PCFShadowMap instead.' );

			this.shadowMap.type = PCFShadowMap;

		}

		// preserve render tree

		const nodeFrame = this._nodes.nodeFrame;

		const previousRenderId = nodeFrame.renderId;
		const previousRenderContext = this._currentRenderContext;
		const previousRenderObjectFunction = this._currentRenderObjectFunction;
		const previousHandleObjectFunction = this._handleObjectFunction;
		const previousCompilationPromises = this._compilationPromises;

		//

		if ( targetScene === null ) targetScene = scene;

		// Use the actual scene for caching when compiling individual objects
		// This ensures cache keys match between compileAsync and render
		const sceneRef = ( scene.isScene === true ) ? scene : ( targetScene.isScene === true ) ? targetScene : _scene;

		const compilationPromises = [];

		// the synchronous part: whatever happens in it (e.g. a throw from onBeforeRender()), the render tree,
		// the precompilation state and the state a queued call applied are restored before compileAsync() returns

		try {

			// the state the call was made with (it differs from the current one when the call was queued)

			this._applyCompileState( callState );

			// Match render()'s logic: use frameBufferTarget when needsFrameBufferTarget is true
			const useFrameBufferTarget = this.needsFrameBufferTarget && this._renderTarget === null;
			const outputRenderTarget = this._renderTarget || this._outputRenderTarget;
			const useXRCamera = this.xr.isPresenting === true && this.isOutputTarget;
			const renderTarget = useFrameBufferTarget ? this._getFrameBufferTarget() : outputRenderTarget;

			const activeMipmapLevel = this._activeMipmapLevel;

			// a state snapshot is taken once at the beginning and reapplied every time precompilation continues.
			// `item` is the work item that is currently processed, see `_beginPreCompile()`

			// the work items always set their render target, without the frame buffer target the current one is restored

			const precompilationState = { useFrameBufferTarget, renderTarget, item: null, materialSide: null, mrt: this._mrt, contextNode: this.contextNode };

			this._beginPreCompile( precompilationState );

			const renderContext = this._renderContexts.get( renderTarget, this._mrt, this._callDepth, camera );

			precompilationState.renderContext = renderContext;

			this._currentRenderContext = renderContext;
			this._currentRenderObjectFunction = this.renderObject;

			this._handleObjectFunction = this._createObjectPipeline;

			this._compilationPromises = compilationPromises;

			nodeFrame.renderId ++;

			//

			nodeFrame.update();

			//

			renderContext.depth = this.depth;
			renderContext.stencil = this.stencil;

			if ( ! renderContext.clippingContext ) renderContext.clippingContext = new ClippingContext();
			renderContext.clippingContext.updateGlobal( sceneRef, camera );

			//

			if ( scene.matrixWorldAutoUpdate === true ) scene.updateMatrixWorld();

			camera = this._updateCamera( camera, useXRCamera );

			//

			sceneRef.onBeforeRender( this, scene, camera, renderTarget );

			//

			this.drawingPipeline.begin( camera, renderContext );

			// Use sceneRef for render list to ensure lightsNode matches between compileAsync and render
			const renderList = this._renderLists.get( sceneRef, camera, this.lighting );
			this.drawingPipeline.beginRenderList( renderList );

			this.drawingPipeline.project( scene, camera, 0, renderList, renderContext.clippingContext );

			// include lights from target scene
			if ( targetScene !== scene ) {

				targetScene.traverseVisible( function ( object ) {

					if ( object.isLight && object.layers.test( camera.layers ) ) {

						renderList.pushLight( object );

					}

				} );

			}

			this.drawingPipeline.finishRenderList( renderList );

			//

			if ( renderTarget !== null ) {

				this._textures.updateRenderTarget( renderTarget, activeMipmapLevel );

				const renderTargetData = this._textures.get( renderTarget );

				renderContext.textures = renderTargetData.textures;
				renderContext.depthTexture = renderTargetData.depthTexture;

			} else {

				renderContext.textures = null;
				renderContext.depthTexture = null;

			}

			//

			if ( targetScene !== scene ) {

				this._background.update( targetScene, renderList, renderContext );

			} else {

				this._background.update( sceneRef, renderList, renderContext );

			}

			// process render lists - _createObjectPipeline queues work in _compilationPromises

			const opaqueObjects = renderList.opaque;
			const transparentObjects = renderList.transparent;
			const transparentDoublePassObjects = renderList.transparentDoublePass;
			const lightsNode = renderList.lightsNode;

			if ( this.opaque === true && opaqueObjects.length > 0 ) this._renderObjects( opaqueObjects, camera, sceneRef, lightsNode );
			if ( this.transparent === true && transparentObjects.length > 0 ) this._renderTransparents( transparentObjects, transparentDoublePassObjects, camera, sceneRef, lightsNode );

		} finally {

			// restore render tree

			nodeFrame.renderId = previousRenderId;

			this._currentRenderContext = previousRenderContext;
			this._currentRenderObjectFunction = previousRenderObjectFunction;
			this._handleObjectFunction = previousHandleObjectFunction;
			this._compilationPromises = previousCompilationPromises;

			if ( this._precompilationState !== null ) this._finishPreCompile();
			if ( this._compileRestoreState !== null ) this._restoreCompileState();

		}

		// the caller's synchronous code after compileAsync() runs before the first work item applies its state
		// (a work item keeps its state applied while its node build awaits)

		await null;

		// Process compilation work items sequentially and yield to the main thread after a
		// time budget to keep animation smooth. Pipelines are compiled in parallel while
		// the next items are processed.

		const total = compilationPromises.length;
		let loaded = 0;

		const scheduler = new CompileScheduler();
		const compilingPipelines = new Set();

		const onLoaded = () => {

			loaded ++;

			if ( onProgress !== null ) {

				onProgress( new ProgressEvent( 'progress', { lengthComputable: true, loaded, total } ) );

			}

		};

		const yieldPreCompile = async () => {

			if ( scheduler.needsYield() === false ) return;

			const activePrecompilationState = this._precompilationState;

			this._finishPreCompile();

			await scheduler.yield();

			this._beginPreCompile( activePrecompilationState );

		};

		for ( const item of compilationPromises ) {

			if ( item.computeNodes !== undefined ) {

				// compute work queued by the drawing pipeline, e.g. its culling

				await this.compileComputeAsync( item.computeNodes );

				onLoaded();

				continue;

			}

			const pipelinePromises = [];

			// each item is compiled with the state of the render call that queued it, e.g. a nested render into another target

			const itemPrecompilationState = item.precompilationState;
			itemPrecompilationState.item = item;

			this._beginPreCompile( itemPrecompilationState );

			const renderObject = this._objects.get( item.object, item.material, item.scene, item.camera, item.lightsNode, item.renderContext, item.clippingContext, item.passId );
			renderObject.drawRange = item.object.geometry.drawRange;
			renderObject.group = item.group;

			await this._nodes.getForRenderAsync( renderObject, yieldPreCompile );
			this._nodes.updateBefore( renderObject );
			this._geometries.updateForRender( renderObject );
			this._nodes.updateForRender( renderObject );
			this._bindings.updateForRender( renderObject );
			this._pipelines.getForRender( renderObject, pipelinePromises );
			this._nodes.updateAfter( renderObject );

			this._finishPreCompile();

			if ( pipelinePromises.length > 0 ) {

				const promise = Promise.all( pipelinePromises ).then( () => {

					compilingPipelines.delete( promise );
					onLoaded();

				} );

				compilingPipelines.add( promise );

				while ( compilingPipelines.size >= _maxCompilingPipelines ) await Promise.race( compilingPipelines );

			} else {

				onLoaded();

			}

			if ( scheduler.needsYield() ) await scheduler.yield();

		}

		await Promise.all( compilingPipelines );

	}

	/**
	 * Sets up the renderer state for precompiling in `compileAsync()`.
	 * The state must be restored with `_finishPreCompile()` before yielding to the main thread,
	 * otherwise it leaks into renders executed in the meantime.
	 *
	 * @private
	 * @param {Object} precompilationState - The precompilation state.
	 */
	_beginPreCompile( precompilationState ) {

		const { useFrameBufferTarget, renderTarget, mrt, renderContext, item } = precompilationState;

		// the state found now is what _finishPreCompile() restores: it may have changed while precompilation
		// yielded, or since a queued call was made

		precompilationState.previousRenderTarget = this._renderTarget;
		precompilationState.previousActiveCubeFace = this._activeCubeFace;
		precompilationState.previousActiveMipmapLevel = this._activeMipmapLevel;
		precompilationState.previousMRT = this._mrt;

		if ( useFrameBufferTarget === true ) this.setRenderTarget( renderTarget );
		this.setMRT( mrt );

		if ( item !== null ) {

			// apply the material side the work item was queued with since the renderer changes the side
			// temporarily, e.g. for the back and front pass of double-sided transparent materials

			precompilationState.materialSide = item.material.side;
			item.material.side = item.side;

		}

		this._callDepth ++;

		// node builds take their shared bind groups from the current render context

		precompilationState.previousRenderContext = this._currentRenderContext;

		if ( renderContext !== undefined ) this._currentRenderContext = renderContext;

		// node builds read the context node, also in the awaited part of `compileAsync()`

		precompilationState.previousContextNode = this.contextNode;

		this.contextNode = precompilationState.contextNode;

		this._precompilationState = precompilationState;

	}

	/**
	 * Restores the renderer state after precompiling in `compileAsync()`.
	 *
	 * @private
	 */
	_finishPreCompile() {

		const { useFrameBufferTarget, previousRenderTarget, previousActiveCubeFace, previousActiveMipmapLevel, previousMRT, previousRenderContext, previousContextNode, item, materialSide } = this._precompilationState;

		if ( useFrameBufferTarget === true ) this.setRenderTarget( previousRenderTarget, previousActiveCubeFace, previousActiveMipmapLevel );
		this.setMRT( previousMRT );

		if ( item !== null ) item.material.side = materialSide;

		this._currentRenderContext = previousRenderContext;

		this.contextNode = previousContextNode;

		this._callDepth --;

		this._precompilationState = null;

	}

	/**
	 * Compile compute programs. This can be useful to avoid a
	 * phenomenon which is called "shader compilation stutter", which occurs when
	 * rendering an object with a new shader for the first time.
	 *
	 * @async
	 * @param {Node|Array<Node>} computeNodes - The compute node(s).
	 * @param {onProgressCallback} [onProgress] - Executed while the compilation is in progress.
	 * @return {Promise} A Promise that resolves when the compile has been finished.
	 */
	async compileComputeAsync( computeNodes, onProgress = null ) {

		if ( this._isDeviceLost === true ) return;

		if ( this._initialized === false ) await this.init();

		const computeList = Array.isArray( computeNodes ) ? computeNodes : [ computeNodes ];

		if ( computeList.length === 0 || computeList.some( ( computeNode ) => computeNode === undefined || computeNode === null || computeNode.isComputeNode !== true ) ) {

			throw new Error( 'THREE.Renderer: .compileComputeAsync() expects a ComputeNode.' );

		}

		const total = computeList.length;
		let loaded = 0;

		const scheduler = new CompileScheduler();
		const compilingPipelines = new Set();

		const onLoaded = () => {

			loaded ++;

			if ( onProgress !== null ) {

				onProgress( new ProgressEvent( 'progress', { lengthComputable: true, loaded, total } ) );

			}

		};

		const yieldCompile = async () => {

			if ( scheduler.needsYield() ) await scheduler.yield();

		};

		//

		const pipelines = this._pipelines;
		const bindings = this._bindings;
		const nodes = this._nodes;

		for ( const computeNode of computeList ) {

			if ( pipelines.has( computeNode ) === false ) {

				const dispose = () => {

					computeNode.removeEventListener( 'dispose', dispose );

					pipelines.delete( computeNode );
					bindings.deleteForCompute( computeNode );
					nodes.delete( computeNode );

				};

				computeNode.addEventListener( 'dispose', dispose );

				const onInitFn = computeNode.onInitFunction;

				if ( onInitFn !== null ) {

					onInitFn.call( computeNode, { renderer: this } );

				}

			}

			await nodes.getForComputeAsync( computeNode, yieldCompile );

			nodes.updateBeforeForCompute( computeNode );
			nodes.updateForCompute( computeNode );
			bindings.updateForCompute( computeNode );

			const computeBindings = bindings.getForCompute( computeNode );
			const compilationPromises = [];

			pipelines.getForCompute( computeNode, computeBindings, compilationPromises );

			nodes.updateAfterForCompute( computeNode );

			// Pipelines are compiled in parallel while the next compute nodes are processed

			if ( compilationPromises.length > 0 ) {

				const promise = Promise.all( compilationPromises ).then( () => {

					compilingPipelines.delete( promise );
					onLoaded();

				} );

				compilingPipelines.add( promise );

				while ( compilingPipelines.size >= _maxCompilingPipelines ) await Promise.race( compilingPipelines );

			} else {

				onLoaded();

			}

			await yieldCompile();

		}

		await Promise.all( compilingPipelines );

	}

	/**
	 * Renders the scene in an async fashion.
	 *
	 * @async
	 * @deprecated
	 * @param {Object3D} scene - The scene or 3D object to render.
	 * @param {Camera} camera - The camera.
	 * @return {Promise} A Promise that resolves when the render has been finished.
	 */
	async renderAsync( scene, camera ) {

		warnOnce( 'Renderer: "renderAsync()" has been deprecated. Use "render()" and "await renderer.init();" when creating the renderer.' ); // @deprecated r181

		await this.init();

		this.render( scene, camera );

	}

	/**
	 * Can be used to synchronize CPU operations with GPU tasks. So when this method is called,
	 * the CPU waits for the GPU to complete its operation (e.g. a compute task).
	 *
	 * @async
	 * @deprecated
	 * @return {Promise} A Promise that resolves when synchronization has been finished.
	 */
	async waitForGPU() {

		error( 'Renderer: waitForGPU() has been removed. Read https://github.com/mrdoob/three.js/issues/32012 for more information.' );

	}

	//

	set inspector( value ) {

		if ( this._inspector !== null ) {

			this._inspector.setRenderer( null );

		}

		this._inspector = value;
		this._inspector.setRenderer( this );

	}

	/**
	 * The inspector instance. The inspector can be any class that extends from `InspectorBase`.
	 *
	 * @type {InspectorBase}
	 */
	get inspector() {

		return this._inspector;

	}

	/**
	 * Enables or disables high precision for model-view and normal-view matrices.
	 * When enabled, will use CPU 64-bit precision for higher precision instead of GPU 32-bit for higher performance.
	 *
	 * NOTE: 64-bit precision is not compatible with `InstancedMesh` and `SkinnedMesh`.
	 *
	 * @param {boolean} value - Whether to enable or disable high precision.
	 * @type {boolean}
	 */
	set highPrecision( value ) {

		const contextNodeData = this.contextNode.value;

		if ( value === true ) {

			contextNodeData.modelViewMatrix = highpModelViewMatrix;
			contextNodeData.modelNormalViewMatrix = highpModelNormalViewMatrix;

		} else if ( this.highPrecision ) {

			delete contextNodeData.modelViewMatrix;
			delete contextNodeData.modelNormalViewMatrix;

		}

	}

	/**
	 * Returns whether high precision is enabled or not.
	 *
	 * @return {boolean} Whether high precision is enabled or not.
	 * @type {boolean}
	 */
	get highPrecision() {

		const contextNodeData = this.contextNode.value;

		return contextNodeData.modelViewMatrix === highpModelViewMatrix && contextNodeData.modelNormalViewMatrix === highpModelNormalViewMatrix;

	}

	/**
	 * Sets the given MRT configuration.
	 *
	 * @param {MRTNode} mrt - The MRT node to set.
	 * @return {Renderer} A reference to this renderer.
	 */
	setMRT( mrt ) {

		this._mrt = mrt;

		return this;

	}

	/**
	 * Returns the MRT configuration.
	 *
	 * @return {MRTNode} The MRT configuration.
	 */
	getMRT() {

		return this._mrt;

	}

	/**
	 * Returns the output buffer type.
	 *
	 * @return {number} The output buffer type.
	 */
	getOutputBufferType() {

		return this._outputBufferType;

	}

	/**
	 * Returns the output buffer type.
	 *
	 * @deprecated since r182. Use `.getOutputBufferType()` instead.
	 * @return {number} The output buffer type.
	 */
	getColorBufferType() { // @deprecated, r182

		warnOnce( 'Renderer: ".getColorBufferType()" has been renamed to ".getOutputBufferType()".' );

		return this.getOutputBufferType();

	}

	/**
	 * Default implementation of the device lost callback.
	 *
	 * @private
	 * @param {Object} info - Information about the context lost.
	 */
	_onDeviceLost( info ) {

		let errorMessage = `THREE.WebGPURenderer: ${info.api} Device Lost:\n\nMessage: ${info.message}`;

		if ( info.reason ) {

			errorMessage += `\nReason: ${info.reason}`;

		}

		error( errorMessage );

		this._isDeviceLost = true;

	}

	/**
	 * Default implementation of the uncaptured backend error callback.
	 *
	 * @private
	 * @param {Object} info - Information about the uncaptured error.
	 */
	_onError( info ) {

		let errorMessage = `WebGPURenderer: Uncaptured ${ info.api } ${ info.type }`;

		if ( info.message ) {

			errorMessage += `: ${ info.message }`;

		}

		error( errorMessage );

	}

	/**
	 * Returns `true` if the cached GPU render bundle for the given bundle group is
	 * out-of-date and must be recorded again. The drawing pipeline decides which objects are
	 * recorded, so bundles recorded by another drawing pipeline are recorded again.
	 *
	 * @private
	 * @param {BundleGroup} bundleGroup - The bundle group.
	 * @param {Object} renderBundleData - The backend data of the render bundle.
	 * @return {boolean} Whether the cached render bundle needs an update.
	 */
	_bundleNeedsUpdate( bundleGroup, renderBundleData ) {

		if ( renderBundleData.bundleGPU === undefined || bundleGroup.version !== renderBundleData.version || renderBundleData.drawingPipeline !== this.drawingPipeline ) return true;

		// the recorded bundle references the buffers of its attributes. they are only verified after a disposal

		const attributes = this._attributes;

		if ( renderBundleData.attributesDisposeVersion !== attributes.disposeVersion ) {

			renderBundleData.attributesDisposeVersion = attributes.disposeVersion;

			for ( const renderObject of renderBundleData.renderObjects ) {

				const index = renderObject.getIndex();

				let disposed = index !== null && attributes.has( index ) === false;

				for ( const vertexBuffer of renderObject.getVertexBuffers() ) {

					if ( attributes.has( vertexBuffer ) === false ) disposed = true;

				}

				if ( disposed ) {

					// invalidate the recorded version so the bundle is recorded again

					renderBundleData.version = null;

					return true;

				}

			}

		}

		return false;

	}

	/**
	 * Renders the given render bundle.
	 *
	 * @private
	 * @param {Object} bundle - Render bundle data.
	 * @param {Scene} sceneRef - The scene the render bundle belongs to.
	 * @param {LightsNode} lightsNode - The lights node.
	 */
	_renderBundle( bundle, sceneRef, lightsNode ) {

		const { bundleGroup, camera, renderList } = bundle;

		const renderContext = this._currentRenderContext;

		//

		const renderBundle = this._bundles.get( bundleGroup, camera, renderContext );
		const renderBundleData = this.backend.get( renderBundle );
		const renderBundleNeedsUpdate = this._bundleNeedsUpdate( bundleGroup, renderBundleData );

		if ( renderBundleNeedsUpdate ) {

			this.backend.beginBundle( renderContext );

			// nested renders, like shadow maps updated by the objects of the bundle, record their own bundles

			const previousRenderBundle = this._currentRenderBundle;

			this._currentRenderBundle = renderBundle;

			// objects whose pipelines are not ready yet reset the version, so the bundle is recorded again

			renderBundleData.version = bundleGroup.version;
			renderBundleData.drawingPipeline = this.drawingPipeline;

			const {
				transparentDoublePass: transparentDoublePassObjects,
				transparent: transparentObjects,
				opaque: opaqueObjects
			} = renderList;

			if ( this.opaque === true && opaqueObjects.length > 0 ) this._renderObjects( opaqueObjects, camera, sceneRef, lightsNode );
			if ( this.transparent === true && transparentObjects.length > 0 ) this._renderTransparents( transparentObjects, transparentDoublePassObjects, camera, sceneRef, lightsNode );

			this._currentRenderBundle = previousRenderBundle;

			//

			this.backend.finishBundle( renderContext, renderBundle );

		} else {

			const { renderObjects } = renderBundleData;

			for ( let i = 0, l = renderObjects.length; i < l; i ++ ) {

				const renderObject = renderObjects[ i ];

				const refreshType = this._nodes.needsRefresh( renderObject );

				if ( refreshType === RenderObjectRefreshType.FULL ) {

					this._nodes.updateBefore( renderObject );

					this._geometries.updateForRender( renderObject );
					this._nodes.updateForRender( renderObject );
					this._bindings.updateForRender( renderObject );

					this._nodes.updateAfter( renderObject );

				} else if ( refreshType === RenderObjectRefreshType.SHARED ) {

					this._nodes.updateBefore( renderObject );

					this._nodes.updateForRender( renderObject );
					this._bindings.updateSharedForRender( renderObject );

					this._nodes.updateAfter( renderObject );

				}

			}

		}

		this.backend.addBundle( renderContext, renderBundle );

	}

	/**
	 * Renders the scene or 3D object with the given camera. This method can only be called
	 * if the renderer has been initialized. When using `render()` inside an animation loop,
	 * it's guaranteed the renderer will be initialized. The animation loop must be defined
	 * with {@link Renderer#setAnimationLoop} though.
	 *
	 * For all other use cases (like when using on-demand rendering), you must call
	 * {@link Renderer#init} before rendering.
	 *
	 * The target of the method is the default framebuffer (meaning the canvas)
	 * or alternatively a render target when specified via `setRenderTarget()`.
	 *
	 * @param {Object3D} scene - The scene or 3D object to render.
	 * @param {Camera} camera - The camera to render the scene with.
	 */
	render( scene, camera ) {

		if ( this._initialized === false ) {

			throw new Error( 'THREE.Renderer: .render() called before the backend is initialized. Use "await renderer.init();" before rendering.' );

		}

		this._animation.start();

		this._renderScene( scene, camera );

	}

	/**
	 * Returns whether the renderer has been initialized or not.
	 *
	 * @readonly
	 * @return {boolean} Whether the renderer has been initialized or not.
	 */
	get initialized() {

		return this._initialized;

	}

	_renderOutputLayers( quad, renderTarget ) {

		const useMultiview = renderTarget.multiview === true;

		if ( useMultiview || renderTarget.texture.isArrayTexture !== true || renderTarget.texture.image.depth <= 1 ) {

			this._renderScene( quad, quad.camera, false );
			return;

		}

		const currentActiveCubeFace = this._activeCubeFace;

		try {

			for ( let layer = 0; layer < renderTarget.texture.image.depth; layer ++ ) {

				this._nodes.setOutputLayerIndex( layer );
				this._activeCubeFace = layer;

				this._renderScene( quad, quad.camera, false );

			}

		} finally {

			this._nodes.setOutputLayerIndex( 0 );
			this._activeCubeFace = currentActiveCubeFace;

		}

	}

	/**
	 * Returns an internal render target which is used when computing the output tone mapping
	 * and color space conversion. Unlike in `WebGLRenderer`, this is done in a separate render
	 * pass and not inline to achieve more correct results.
	 *
	 * @private
	 * @return {?RenderTarget} The render target. The method returns `null` if no output conversion should be applied.
	 */
	_getFrameBufferTarget() {

		if ( this.needsFrameBufferTarget === false ) return null;

		const { width, height } = this.getDrawingBufferSize( _drawingBufferSize );
		const { depth, stencil } = this;

		// TODO: Unify CanvasTarget and OutputRenderTarget
		const target = this._outputRenderTarget || this._canvasTarget;

		let frameBufferTarget = this._frameBufferTargets.get( target );

		if ( frameBufferTarget === undefined ) {

			frameBufferTarget = new RenderTarget( width, height, {
				depthBuffer: depth,
				stencilBuffer: stencil,
				type: this._outputBufferType,
				format: RGBAFormat,
				colorSpace: ColorManagement.workingColorSpace,
				generateMipmaps: false,
				minFilter: LinearFilter,
				magFilter: LinearFilter,
				samples: this.samples
			} );

			frameBufferTarget.isPostProcessingRenderTarget = true;

			const dispose = () => {

				target.removeEventListener( 'dispose', dispose );

				frameBufferTarget.dispose();

				this._frameBufferTargets.delete( target );

				const quadData = this._quadCache.get( frameBufferTarget );

				if ( quadData !== undefined ) {

					quadData.quad.material.dispose();

					this._quadCache.delete( frameBufferTarget );

				}

			};

			target.addEventListener( 'dispose', dispose );

			this._frameBufferTargets.set( target, frameBufferTarget );

		}

		const outputRenderTarget = this.getOutputRenderTarget();

		frameBufferTarget.depthBuffer = depth;
		frameBufferTarget.stencilBuffer = stencil;

		if ( outputRenderTarget !== null ) {

			frameBufferTarget.setSize( outputRenderTarget.width, outputRenderTarget.height, outputRenderTarget.depth );

		} else {

			frameBufferTarget.setSize( width, height, 1 );

		}

		// RenderTarget || CanvasTarget

		const viewport = this._outputRenderTarget ? this._outputRenderTarget.viewport : target._viewport;
		const scissor = this._outputRenderTarget ? this._outputRenderTarget.scissor : target._scissor;
		const pixelRatio = this._outputRenderTarget ? 1 : target._pixelRatio;
		const scissorTest = this._outputRenderTarget ? this._outputRenderTarget.scissorTest : target._scissorTest;

		frameBufferTarget.viewport.copy( viewport );
		frameBufferTarget.scissor.copy( scissor );
		frameBufferTarget.viewport.multiplyScalar( pixelRatio );
		frameBufferTarget.scissor.multiplyScalar( pixelRatio );
		frameBufferTarget.scissorTest = scissorTest;
		frameBufferTarget.multiview = outputRenderTarget !== null ? outputRenderTarget.multiview : false;
		frameBufferTarget.useArrayDepthTexture = outputRenderTarget !== null ? outputRenderTarget.useArrayDepthTexture : false;
		frameBufferTarget.resolveDepthBuffer = outputRenderTarget !== null ? outputRenderTarget.resolveDepthBuffer : true;
		frameBufferTarget.resolveStencilBuffer = outputRenderTarget !== null ? outputRenderTarget.resolveStencilBuffer : true;
		frameBufferTarget.storeMultisampledColorBuffer = outputRenderTarget !== null ? outputRenderTarget.storeMultisampledColorBuffer : true;
		frameBufferTarget.storeMultisampledDepthBuffer = outputRenderTarget !== null ? outputRenderTarget.storeMultisampledDepthBuffer : true;
		frameBufferTarget.storeMultisampledStencilBuffer = outputRenderTarget !== null ? outputRenderTarget.storeMultisampledStencilBuffer : true;
		frameBufferTarget._autoAllocateDepthBuffer = outputRenderTarget !== null ? outputRenderTarget._autoAllocateDepthBuffer : false;

		return frameBufferTarget;

	}

	/**
	 * Renders the scene or 3D object with the given camera.
	 *
	 * @private
	 * @param {Object3D} scene - The scene or 3D object to render.
	 * @param {Camera} camera - The camera to render the scene with.
	 * @param {boolean} [useFrameBufferTarget=true] - Whether to use a framebuffer target or not.
	 * @return {RenderContext} The current render context.
	 */
	_renderScene( scene, camera, useFrameBufferTarget = true ) {

		if ( this._isDeviceLost === true ) return;

		if ( this.shadowMap.type === PCFSoftShadowMap ) {

			warn( 'WebGPURenderer: PCFSoftShadowMap has been removed. Using PCFShadowMap instead.' );

			this.shadowMap.type = PCFShadowMap;

		}

		//

		const frameBufferTarget = useFrameBufferTarget ? this._getFrameBufferTarget() : null;

		// preserve render tree

		const nodeFrame = this._nodes.nodeFrame;

		const previousRenderId = nodeFrame.renderId;
		const previousRenderContext = this._currentRenderContext;
		const previousRenderObjectFunction = this._currentRenderObjectFunction;
		const previousHandleObjectFunction = this._handleObjectFunction;
		const previousRenderBundle = this._currentRenderBundle;

		// perf3-gl `glShadowLean`: a shadow map render walks the scene for its casters only (see _shadowLeanCollect());
		// renders nested in it take the full path

		const shadowLeanFunction = this._shadowLeanFunction;
		const shadowLean = shadowLeanFunction !== null && frameBufferTarget === null && this._renderObjectFunction === shadowLeanFunction &&
			this._renderTarget !== null && this._mrt === null && camera.isArrayCamera !== true && this.opaque === true && this.transparent === true &&
			scene.background === null && ( scene.backgroundNode === null || scene.backgroundNode === undefined ) &&
			this._drawingPipeline.constructor === StandardDrawingPipeline && this.iwsdkPerf.glShadowLean === true;

		this._shadowLeanFunction = null;

		// a render nested in the recording of a render bundle draws its objects directly

		this._currentRenderBundle = null;

		this.lighting.beginRender( scene );

		// perf3-gl `glShadowFast`: records and passes not drawn for `_shadowFastKeep` frames are dropped (arena slots
		// released), checked in every top-level render: also when no shadow render with casters follows (casters or
		// lights removed, shadows or the group turned off)

		if ( this._callDepth === - 1 && this._shadowFastPassList.length > 0 ) {

			const frame = nodeFrame.frameId;

			if ( frame - this._shadowFastSweptAt >= Math.max( 1, Math.min( 30, this._shadowFastKeep ) ) ) {

				this._shadowFastSweptAt = frame;
				this._shadowFastSweep( frame );

			}

		}

		//

		this._callDepth ++;

		const sceneRef = ( scene.isScene === true ) ? scene : _scene;

		const outputRenderTarget = this._renderTarget || this._outputRenderTarget;
		const useXRCamera = this.xr.isPresenting === true && this.isOutputTarget;

		const activeCubeFace = this._activeCubeFace;
		const activeMipmapLevel = this._activeMipmapLevel;

		//

		let renderTarget;

		if ( frameBufferTarget !== null ) {

			renderTarget = frameBufferTarget;

			this.setRenderTarget( renderTarget );

		} else {

			renderTarget = outputRenderTarget;

		}

		// make sure a new render target has correct default depth values

		if ( renderTarget !== null && renderTarget.depthBuffer === true ) {

			const renderTargetData = this._textures.get( renderTarget );

			if ( renderTargetData.depthInitialized !== true ) {

				// we need a single manual clear if auto clear depth is disabled

				if ( this.autoClear === false || ( this.autoClear === true && this.autoClearDepth === false ) ) {

					this.clearDepth();

				}

				renderTargetData.depthInitialized = true;

			}

		}

		//

		const renderContext = this._renderContexts.get( renderTarget, this._mrt, this._callDepth, camera );

		this._currentRenderContext = renderContext;
		this._currentRenderObjectFunction = this._renderObjectFunction || this.renderObject;
		this._handleObjectFunction = this._renderObjectDirect;

		//

		this.info.calls ++;
		this.info.render.calls ++;
		this.info.render.frameCalls ++;

		nodeFrame.renderId = this.info.calls;

		//

		this.backend.updateTimeStampUID( renderContext );

		this.inspector.beginRender( this.backend.getTimestampUID( renderContext ), scene, camera, renderTarget );

		//

		if ( scene.matrixWorldAutoUpdate === true ) scene.updateMatrixWorld();

		camera = this._updateCamera( camera, useXRCamera );

		//

		const canvasTarget = this._canvasTarget;

		let viewport = canvasTarget._viewport;
		let scissor = canvasTarget._scissor;
		let scissorTest = canvasTarget._scissorTest;
		let pixelRatio = canvasTarget._pixelRatio;

		if ( renderTarget !== null ) {

			viewport = renderTarget.viewport;
			scissor = renderTarget.scissor;
			scissorTest = renderTarget.scissorTest;
			pixelRatio = 1;

		}

		const minDepth = ( viewport.minDepth === undefined ) ? 0 : viewport.minDepth;
		const maxDepth = ( viewport.maxDepth === undefined ) ? 1 : viewport.maxDepth;

		renderContext.viewportValue.copy( viewport ).multiplyScalar( pixelRatio ).floor();
		renderContext.viewportValue.width >>= activeMipmapLevel;
		renderContext.viewportValue.height >>= activeMipmapLevel;
		renderContext.viewportValue.minDepth = minDepth;
		renderContext.viewportValue.maxDepth = maxDepth;

		renderContext.scissorValue.copy( scissor ).multiplyScalar( pixelRatio ).floor();
		renderContext.scissorValue.width >>= activeMipmapLevel;
		renderContext.scissorValue.height >>= activeMipmapLevel;

		if ( ! renderContext.clippingContext ) renderContext.clippingContext = new ClippingContext();
		renderContext.clippingContext.updateGlobal( sceneRef, camera );

		//

		sceneRef.onBeforeRender( this, scene, camera, renderTarget );

		//

		this.drawingPipeline.begin( camera, renderContext );

		this._renderLists.update( nodeFrame.frameId );

		const renderList = this._renderLists.get( scene, camera, this.lighting );

		let shadowLeanItems = null;
		let shadowLeanCount = 0;

		if ( shadowLean === true ) {

			// perf3-gl `glShadowLean`: the casters, in scene order, no render list or sort

			shadowLeanItems = this._shadowLeanLists[ this._callDepth ] || ( this._shadowLeanLists[ this._callDepth ] = [] );

			this._shadowLeanOcclusion = 0;
			this._shadowLeanLastOcclusion = null;

			shadowLeanCount = this._shadowLeanCollect( scene, camera, renderContext.clippingContext, shadowLeanItems, 0 );

			this._shadowLeanLastOcclusion = null;

		} else {

			this.drawingPipeline.beginRenderList( renderList );

			this.drawingPipeline.project( scene, camera, 0, renderList, renderContext.clippingContext );

			this.drawingPipeline.finishRenderList( renderList );

			if ( this.sortObjects === true ) {

				renderList.sort( this._opaqueSort, this._transparentSort, this.iwsdkPerf.glSort !== false );

			}

		}

		//

		if ( renderTarget !== null ) {

			this._textures.updateRenderTarget( renderTarget, activeMipmapLevel );

			const renderTargetData = this._textures.get( renderTarget );

			renderContext.textures = renderTargetData.textures;
			renderContext.depthTexture = renderTargetData.depthTexture;
			renderContext.width = renderTargetData.width;
			renderContext.height = renderTargetData.height;
			renderContext.renderTarget = renderTarget;
			renderContext.depth = renderTarget.depthBuffer;
			renderContext.stencil = renderTarget.stencilBuffer;

		} else {

			this.getDrawingBufferSize( _drawingBufferSize );

			renderContext.textures = null;
			renderContext.depthTexture = null;
			renderContext.width = _drawingBufferSize.width;
			renderContext.height = _drawingBufferSize.height;
			renderContext.depth = this.depth;
			renderContext.stencil = this.stencil;

		}

		renderContext.width >>= activeMipmapLevel;
		renderContext.height >>= activeMipmapLevel;
		renderContext.activeCubeFace = activeCubeFace;
		renderContext.activeMipmapLevel = activeMipmapLevel;
		renderContext.occlusionQueryCount = shadowLean === true ? this._shadowLeanOcclusion : renderList.occlusionQueryCount;
		renderContext.fullscreenPass = scene.isQuadMesh === true;

		//

		renderContext.scissorValue.max( _vector4.set( 0, 0, 0, 0 ) );

		if ( renderContext.scissorValue.x + renderContext.scissorValue.width > renderContext.width ) {

			renderContext.scissorValue.width = Math.max( renderContext.width - renderContext.scissorValue.x, 0 );

		}

		if ( renderContext.scissorValue.y + renderContext.scissorValue.height > renderContext.height ) {

			renderContext.scissorValue.height = Math.max( renderContext.height - renderContext.scissorValue.y, 0 );

		}

		_screen.set( 0, 0, renderContext.width, renderContext.height );

		renderContext.viewport = renderContext.viewportValue.equals( _screen ) === false;
		renderContext.scissor = scissorTest && renderContext.scissorValue.equals( _screen ) === false;

		//

		this._background.update( sceneRef, renderList, renderContext );

		//

		renderContext.camera = camera;

		// perf3-gl `shadowsFirst`: shadow maps before the pass on the WebGL 2 backend (see _renderShadowsFirst())

		if ( shadowLean === false && this.iwsdkPerf.shadowsFirst === true && this.backend.isWebGLBackend === true ) this._renderShadowsFirst( renderList, sceneRef, camera, renderContext );

		this.backend.beginRender( renderContext );

		// process render lists

		const {
			bundles,
			lightsNode,
			transparentDoublePass: transparentDoublePassObjects,
			transparent: transparentObjects,
			opaque: opaqueObjects
		} = renderList;

		if ( shadowLean === true ) {

			if ( shadowLeanCount > 0 ) this._renderShadowLean( shadowLeanItems, shadowLeanCount, camera, sceneRef, lightsNode );

		} else {

			if ( bundles.length > 0 ) this._renderBundles( bundles, sceneRef, lightsNode );
			if ( this.opaque === true && opaqueObjects.length > 0 ) this._renderObjects( opaqueObjects, camera, sceneRef, lightsNode );
			if ( this.transparent === true && transparentObjects.length > 0 ) this._renderTransparents( transparentObjects, transparentDoublePassObjects, camera, sceneRef, lightsNode );

		}

		// finish render pass

		this.backend.finishRender( renderContext );

		// restore render tree

		nodeFrame.renderId = previousRenderId;
		this._shadowLeanFunction = shadowLeanFunction;
		this._currentRenderContext = previousRenderContext;
		this._currentRenderObjectFunction = previousRenderObjectFunction;
		this._handleObjectFunction = previousHandleObjectFunction;
		this._currentRenderBundle = previousRenderBundle;

		this.lighting.finishRender( scene );

		//

		this._callDepth --;

		if ( frameBufferTarget !== null ) {

			this.setRenderTarget( outputRenderTarget, activeCubeFace, activeMipmapLevel );

			this._renderOutput( renderTarget );

		}

		//

		sceneRef.onAfterRender( this, scene, camera, renderTarget );

		//

		this.inspector.finishRender( this.backend.getTimestampUID( renderContext ) );

		//

		return renderContext;

	}

	/**
	 * Renders the shadow maps the shadow receivers of a pass sample before the pass begins (IWSDK perf, perf3-gl group
	 * `shadowsFirst`, WebGL 2 backend).
	 *
	 * A shadow node renders its map in `updateBefore()` of the first receiver drawn in a render, so the shadow pass is
	 * nested in the receiver's pass. The WebGPU backend records a nested pass into its own command encoder, which is
	 * submitted before the outer pass; the WebGL 2 backend runs it inline and splits the outer pass: on a tiled GPU the
	 * rest of the pass becomes a second render pass that loads the color drawn so far (on Quest also without fixed
	 * foveation), and the backend clears the depth of a multisampled render-to-texture target (the XR target) when it
	 * is bound again, so draws made before the nested pass lose their depth. WebGLRenderer renders every shadow map
	 * before the pass.
	 *
	 * The shadow nodes come from the render objects that the pass's shadow receivers drew with in earlier renders
	 * (their node builder states), and each goes through the node frame call the receivers make (`updateBeforeNode()`,
	 * at most once per render), so a receiver's later call in this render is a no-op and the same shadow maps are
	 * rendered from the same state. Receivers without such a render object (their first render) keep the nested path.
	 *
	 * @private
	 * @param {RenderList} renderList - The render list of the pass.
	 * @param {Scene} scene - The scene of the pass.
	 * @param {Camera} camera - The camera of the pass.
	 * @param {RenderContext} renderContext - The render context of the pass.
	 */
	_renderShadowsFirst( renderList, scene, camera, renderContext ) {

		const chainMap = this._objects._chainMaps[ null ]; // render objects drawn without a pass id

		if ( chainMap === undefined || this._precompilationState !== null || this.shadowMap.enabled === false ) return;

		// one list per call depth: the shadow passes rendered below run this method again

		const lists = this._shadowsFirstLists || ( this._shadowsFirstLists = [] );
		const shadowNodes = lists[ this._callDepth ] || ( lists[ this._callDepth ] = [] );

		const keys = _shadowsFirstKeys;

		keys[ 2 ] = renderContext;
		keys[ 3 ] = renderList.lightsNode;

		for ( let l = 0; l < 2; l ++ ) {

			const list = l === 0 ? renderList.opaque : renderList.transparent;

			for ( let i = 0, il = list.length; i < il; i ++ ) {

				const item = list[ i ];

				if ( item.object.receiveShadow !== true ) continue;

				keys[ 0 ] = item.object;
				keys[ 1 ] = item.material;

				const renderObject = chainMap.get( keys );

				if ( renderObject === undefined ) continue;

				const state = renderObject._nodeBuilderState;

				if ( state === null ) continue;

				let nodes = state.shadowsFirstNodes;

				if ( nodes === null ) {

					nodes = [];

					for ( const node of state.updateBeforeNodes ) {

						if ( node.isShadowBaseNode === true ) nodes.push( node );

					}

					state.shadowsFirstNodes = nodes;

				}

				for ( let j = 0, jl = nodes.length; j < jl; j ++ ) {

					if ( shadowNodes.indexOf( nodes[ j ] ) === - 1 ) shadowNodes.push( nodes[ j ] );

				}

			}

		}

		keys[ 0 ] = null;
		keys[ 1 ] = null;
		keys[ 2 ] = null;
		keys[ 3 ] = null;

		if ( shadowNodes.length === 0 ) return;

		const lights = renderList.lightsNode.getLights();
		const shadowType = this.shadowMap.type;

		for ( let i = 0, il = shadowNodes.length; i < il; i ++ ) {

			const node = shadowNodes[ i ];

			// stale shadow nodes, whose receivers are rebuilt in this render: a light that stopped casting shadows or left
			// the pass's lights, and a node built for another shadow map type (its VSM targets would not exist yet)

			if ( node.light && ( node.light.castShadow === false || lights.includes( node.light ) === false ) ) continue;
			if ( node._currentShadowType !== undefined && node._currentShadowType !== shadowType ) continue;

			// the node frame is set up per node: the shadow render of the previous node left its own camera in it (a
			// shadow node takes the frame's camera for its per-camera update check and its shadow camera's layers)

			this._nodes.getNodeFrame( this, scene, null, camera, null ).updateBeforeNode( node );

		}

		shadowNodes.length = 0;

	}

	/**
	 * Collects the shadow casters of a shadow map render (IWSDK perf, perf3-gl group `glShadowLean`, WebGL 2 backend):
	 * the objects `StandardDrawingPipeline.project()` would put into the render list and the shadow render object
	 * function would draw (visible, layer test against the shadow camera, `castShadow`, frustum test, visible
	 * material), with the same LOD updates and clipping group contexts, in scene order. Lights and the projected depth
	 * are not needed: the map is not sorted, and the shadow material is unlit.
	 *
	 * @private
	 * @param {Object3D} object - The 3D object to walk.
	 * @param {Camera} camera - The shadow camera.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @param {Array} items - The item array (5 entries per item).
	 * @param {number} count - The number of items so far.
	 * @return {number} The number of items.
	 */
	_shadowLeanCollect( object, camera, clippingContext, items, count ) {

		if ( object.visible === false ) return count;

		if ( object.layers.test( camera.layers ) ) {

			if ( object.isGroup ) {

				if ( object.isClippingGroup && object.enabled ) clippingContext = clippingContext.getGroupContext( object );

			} else if ( object.isLOD ) {

				if ( object.autoUpdate === true ) object.update( camera );

			} else if ( object.castShadow === true && object.isLight !== true && object.isLineLoop !== true && ( object.isMesh || object.isLine || object.isPoints || object.isSprite ) ) {

				if ( this._drawingPipeline.isCulled( object, camera ) === false ) {

					const { geometry, material } = object;

					if ( Array.isArray( material ) ) {

						const groups = geometry.groups;

						for ( let i = 0, l = groups.length; i < l; i ++ ) {

							const group = groups[ i ];
							const groupMaterial = material[ group.materialIndex ];

							if ( groupMaterial && groupMaterial.visible ) count = this._shadowLeanPush( items, count, object, geometry, groupMaterial, group, clippingContext );

						}

					} else if ( material.visible ) {

						count = this._shadowLeanPush( items, count, object, geometry, material, null, clippingContext );

					}

				}

			}

		}

		const children = object.children;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			count = this._shadowLeanCollect( children[ i ], camera, clippingContext, items, count );

		}

		return count;

	}

	/**
	 * Adds a caster to the lean shadow list (perf3-gl `glShadowLean`).
	 *
	 * @private
	 * @param {Array} items - The item array.
	 * @param {number} count - The number of items so far.
	 * @param {Object3D} object - The 3D object.
	 * @param {BufferGeometry} geometry - The geometry.
	 * @param {Material} material - The material.
	 * @param {?Object} group - The geometry group.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @return {number} The number of items.
	 */
	_shadowLeanPush( items, count, object, geometry, material, group, clippingContext ) {

		if ( object.occlusionTest === true && this._shadowLeanLastOcclusion !== object ) {

			this._shadowLeanOcclusion ++;
			this._shadowLeanLastOcclusion = object;

		}

		const i = count * 5;

		items[ i ] = object;
		items[ i + 1 ] = geometry;
		items[ i + 2 ] = material;
		items[ i + 3 ] = group;
		items[ i + 4 ] = clippingContext;

		return count + 1;

	}

	/**
	 * Draws the lean shadow list (perf3-gl `glShadowLean`) through the shadow render object function, as
	 * `_renderObjects()` / `_renderTransparents()` do; transmissive double-sided casters get their back side and front
	 * side passes. The references are released afterwards.
	 *
	 * @private
	 * @param {Array} items - The item array.
	 * @param {number} count - The number of items.
	 * @param {Camera} camera - The shadow camera.
	 * @param {Scene} scene - The scene.
	 * @param {LightsNode} lightsNode - The lights node of the scene.
	 */
	_renderShadowLean( items, count, camera, scene, lightsNode ) {

		const renderObjectFunction = this._currentRenderObjectFunction;

		// perf3-gl `glShadowFast`: fast records for the casters of this render (see _shadowFastItem())

		const shadowFast = this._shadowFastEnabled( renderObjectFunction );
		const pass = shadowFast === true ? this._shadowFastPass( camera, scene, lightsNode ) : null;

		for ( let i = 0, il = count * 5; i < il; i += 5 ) {

			const object = items[ i ];
			const geometry = items[ i + 1 ];
			const material = items[ i + 2 ];
			const group = items[ i + 3 ];
			const clippingContext = items[ i + 4 ];

			if ( material.side === DoubleSide && material.forceSinglePass === false && ( material.transmission > 0 || ( material.transmissionNode && material.transmissionNode.isNode ) ) ) {

				material.side = BackSide;
				renderObjectFunction( object, scene, camera, geometry, material, group, lightsNode, clippingContext, 'backSide' );
				material.side = FrontSide;
				renderObjectFunction( object, scene, camera, geometry, material, group, lightsNode, clippingContext, null );
				material.side = DoubleSide;

			} else if ( shadowFast === true ) {

				this._shadowFastItem( object, geometry, material, group, clippingContext, camera, scene, lightsNode, renderObjectFunction, pass, i / 5 );

			} else {

				renderObjectFunction( object, scene, camera, geometry, material, group, lightsNode, clippingContext, null );

			}

		}

		// perf3-gl `glShadowFast`: the caster list of this render only (no references to casters that left)

		if ( pass !== null && pass.list.length > count ) pass.list.length = count;

		items.fill( null, 0, count * 5 );

	}

	/**
	 * Whether the casters of the current lean shadow render may use fast records (perf3-gl `glShadowFast`).
	 *
	 * @private
	 * @param {Function} renderObjectFunction - The shadow render object function.
	 * @return {boolean} Whether fast records apply.
	 */
	_shadowFastEnabled( renderObjectFunction ) {

		const perf = this.iwsdkPerf;

		return perf.glShadowFast === true && this.backend.isWebGLBackend === true && this.backend._uniformArena !== null &&
			perf.glArena !== false && perf.glDraw !== false && perf.glPacket !== false && perf.renderObject !== false &&
			perf.observer !== false && perf.transform !== false && perf.nodeMaterials !== false &&
			renderObjectFunction !== null && this._handleObjectFunction === this._renderObjectDirect && this._currentRenderBundle === null &&
			this._currentRenderContext !== null && this._currentRenderContext.occlusionQueryCount === 0;

	}

	/**
	 * The per-render state of fast records for the current shadow map (perf3-gl `glShadowFast`): this render's
	 * number, and an epoch that moves when an input common to all casters of the render changed (shadow camera,
	 * scene, lights node, render target, context node, clipping context, shadow material): records of another epoch
	 * are rebuilt.
	 *
	 * @private
	 * @param {Camera} camera - The shadow camera.
	 * @param {Scene} scene - The scene.
	 * @param {LightsNode} lightsNode - The lights node.
	 * @return {Object} The pass state.
	 */
	_shadowFastPass( camera, scene, lightsNode ) {

		const renderContext = this._currentRenderContext;
		const clippingContext = renderContext.clippingContext || null;
		const overrideMaterial = scene.overrideMaterial;
		const contextNode = this.contextNode;

		const frame = this._nodes.nodeFrame.frameId;

		// one pass per shadow map: shadow maps of one format share a render context (RenderContexts.get() does not key
		// on the render target), and one pass per render context would rebuild every record of every light per render

		const key = this._renderTarget !== null ? this._renderTarget : renderContext;

		let pass = this._shadowFastPassMap.get( key );

		if ( pass === undefined ) {

			pass = {
				key, renderContext: null, serial: 0, epoch: 0, frame: 0, list: [], records: [],
				camera: null, scene: null, lightsNode: null, renderTarget: null, contextNode: null, contextNodeVersion: - 1,
				clippingContext: null, clippingVersion: - 1, clippingKey: null, overrideMaterial: null, overrideVersion: - 1
			};

			this._shadowFastPassMap.set( key, pass );
			this._shadowFastPassList.push( pass );

		}

		pass.serial = ++ this._shadowFastSerial;
		pass.frame = frame;

		if ( pass.renderContext !== renderContext || pass.camera !== camera || pass.scene !== scene || pass.lightsNode !== lightsNode || pass.renderTarget !== this._renderTarget ||
			pass.contextNode !== contextNode || pass.contextNodeVersion !== contextNode.version || pass.clippingContext !== clippingContext ||
			( clippingContext !== null && ( pass.clippingVersion !== clippingContext.version || pass.clippingKey !== clippingContext.cacheKey ) ) ||
			pass.overrideMaterial !== overrideMaterial || ( overrideMaterial !== null && pass.overrideVersion !== overrideMaterial.version ) ) {

			pass.epoch ++;
			pass.renderContext = renderContext;
			pass.camera = camera;
			pass.scene = scene;
			pass.lightsNode = lightsNode;
			pass.renderTarget = this._renderTarget;
			pass.contextNode = contextNode;
			pass.contextNodeVersion = contextNode.version;
			pass.clippingContext = clippingContext;
			pass.clippingVersion = clippingContext !== null ? clippingContext.version : - 1;
			pass.clippingKey = clippingContext !== null ? clippingContext.cacheKey : null;
			pass.overrideMaterial = overrideMaterial;
			pass.overrideVersion = overrideMaterial !== null ? overrideMaterial.version : - 1;

		}

		this.backend._shadowFastState = null;

		return pass;

	}

	/**
	 * Drops the records not drawn for `_shadowFastKeep` frames, and the passes (shadow maps) not rendered for as
	 * long, with all their records (perf3-gl `glShadowFast`): a removed caster, an unloaded level or a removed light
	 * leaves nothing referenced and no arena slot allocated.
	 *
	 * @private
	 * @param {number} frame - The current frame (node frame id).
	 */
	_shadowFastSweep( frame ) {

		const keep = this._shadowFastKeep;
		const passes = this._shadowFastPassList;

		for ( let p = passes.length - 1; p >= 0; p -- ) {

			const pass = passes[ p ];
			const dead = frame - pass.frame > keep;
			const records = pass.records;

			let n = 0;

			for ( let i = 0, l = records.length; i < l; i ++ ) {

				const rec = records[ i ];

				if ( dead === true || frame - rec.lastUse > keep ) this._shadowFastDrop( rec );
				else records[ n ++ ] = rec;

			}

			records.length = n;

			if ( dead === true ) {

				pass.list.length = 0;
				passes.splice( p, 1 );
				this._shadowFastPassMap.delete( pass.key );

			}

		}

	}

	/**
	 * Drops a fast record (perf3-gl `glShadowFast`): releases its arena slots and forgets it.
	 *
	 * @private
	 * @param {Object} rec - The record.
	 */
	_shadowFastDrop( rec ) {

		if ( rec.groups !== null ) this.backend.shadowFastRelease( rec );

		rec.ok = false;
		rec.dropped = true;

		const records = this._shadowFastObjects.get( rec.object );

		if ( records !== undefined ) {

			const i = records.indexOf( rec );

			if ( i !== - 1 ) records.splice( i, 1 );
			if ( records.length === 0 ) this._shadowFastObjects.delete( rec.object );

		}

		const renderObject = rec.renderObject;

		if ( renderObject !== null && renderObject._shadowFastRecords !== undefined ) {

			const i = renderObject._shadowFastRecords.indexOf( rec );

			if ( i !== - 1 ) renderObject._shadowFastRecords.splice( i, 1 );

		}

		rec.renderObject = null;
		rec.material = null;
		rec.geometry = null;
		rec.plan = null;
		rec.state = null;
		rec.sharedGroups = null;

		this._shadowFastStats.dropped ++;

	}

	/**
	 * Sets a non-enumerable property on a renderer-internal object (node builder state, bind group, render object;
	 * perf3-gl `glShadowFast`).
	 *
	 * @private
	 * @param {Object} target - The object.
	 * @param {string} name - The property name.
	 * @param {any} value - The value.
	 */
	_shadowFastSet( target, name, value ) {

		if ( Object.prototype.hasOwnProperty.call( target, name ) === true ) target[ name ] = value;
		else Object.defineProperty( target, name, { value, writable: true, configurable: true, enumerable: false } );

	}

	/**
	 * The fast records of a caster (perf3-gl `glShadowFast`; for statistics and tests).
	 *
	 * @private
	 * @param {Object3D} object - The caster.
	 * @return {Array<Object>} The records.
	 */
	_shadowFastRecordsOf( object ) {

		return this._shadowFastObjects.get( object ) || [];

	}

	/**
	 * A new fast record (perf3-gl `glShadowFast`): one object shape for all records.
	 *
	 * @private
	 * @param {Object3D} object - The caster.
	 * @param {?Object} group - The geometry group.
	 * @param {Object} pass - The pass state of the render context.
	 * @return {Object} The record.
	 */
	_shadowFastRecord( object, group, pass ) {

		return {
			object, group, pass, ok: false, dropped: false, reason: null, epoch: - 1, lastUse: 0, builtFrame: 0, overrideTransparent: false,
			renderObject: null, pipeline: null, state: null, plan: null, sharedGroups: null,
			material: null, materialVersion: - 1, overrideMaterial: null, geometry: null, clippingContext: null, receiveShadow: false,
			alphaTest: 0, alphaMap: null, materialSide: 0, shadowSide: null, side: 0, transparent: false, transmission: 0,
			transmissionNode: null, backdropNode: null, positionNode: null, displacementMap: null, displacementScale: 0, displacementBias: 0,
			alphaMapState: null, displacementMapState: null,
			disposeVersion: - 1, attributeNames: null, attributes: null, attributeNodes: null, objectAttributes: null, versioned: null, versions: null, index: null,
			groups: null, packet: null, packetEpoch: - 1, programGPU: null, indexData: null
		};

	}

	/**
	 * Draws a caster of a lean shadow render (perf3-gl `glShadowFast`): with its fast record if the record still
	 * applies, else through the shadow render object function (the full path), after which the record is (re)built
	 * from the render object that path drew.
	 *
	 * @private
	 * @param {Object3D} object - The caster.
	 * @param {BufferGeometry} geometry - The geometry.
	 * @param {Material} material - The caster's material.
	 * @param {?Object} group - The geometry group.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @param {Camera} camera - The shadow camera.
	 * @param {Scene} scene - The scene.
	 * @param {LightsNode} lightsNode - The lights node.
	 * @param {Function} renderObjectFunction - The shadow render object function.
	 * @param {Object} pass - The pass state of the render context (see _shadowFastPass()).
	 * @param {number} slot - The caster's index in the render's caster list (records are looked up there first).
	 */
	_shadowFastItem( object, geometry, material, group, clippingContext, camera, scene, lightsNode, renderObjectFunction, pass, slot ) {

		const backend = this.backend;
		const serial = pass.serial;
		const list = pass.list;

		// the record: at the caster's index in the last render of this render context, else in the caster's records

		let rec = list[ slot ];

		if ( rec === undefined || rec === null || rec.object !== object || rec.group !== group || rec.dropped === true ) {

			rec = null;

			const records = this._shadowFastObjects.get( object );

			if ( records !== undefined ) {

				for ( let i = 0, l = records.length; i < l; i ++ ) {

					const r = records[ i ];

					if ( r.pass === pass && r.object === object && r.group === group ) {

						rec = r;
						break;

					}

				}

			}

			list[ slot ] = rec;

		}

		if ( rec !== null ) rec.lastUse = pass.frame;

		if ( rec !== null && rec.ok === true && rec.epoch === pass.epoch && this._shadowFastShared( rec, serial ) === true && this._shadowFastValid( rec, object, geometry, material, clippingContext ) === true ) {

			const renderObject = rec.renderObject;

			renderObject.drawRange = geometry.drawRange;
			renderObject.group = group;

			// the refresh plan's node updates (Bindings.refreshByPlan(); its frame/render nodes ran already if a
			// full-path draw of the same node builder state happened in this render)

			const nodeFrame = this._nodes.getNodeFrameForRender( renderObject );
			const plan = rec.plan;
			const nodes = plan.nodes;
			const once = plan.once;
			const types = plan.types;
			const skipGroups = this.iwsdkPerf.glGroupSkip !== false;
			const stateUpdated = rec.state._shadowFastSerial === serial;

			for ( let i = 0, l = nodes.length; i < l; i ++ ) {

				const node = nodes[ i ];
				const kind = once[ i ];

				if ( kind === 1 ) {

					if ( stateUpdated === true && node.updateType === types[ i ] ) continue;

				} else if ( kind >= 2 && node.updateType === types[ i ] ) {

					if ( kind === 3 && skipGroups === true ) continue;

					node.update( nodeFrame );
					continue;

				}

				nodeFrame.updateNode( node );

			}

			// a node the plan runs but does not track can have put another texture into a texture node of the plan
			// (the shadow material's reference to the caster's map): the packet would bind the old one, so this draw
			// takes the full path (which re-checks the textures after its nodes too) and the record is rebuilt

			if ( plan.textures.length > 0 && this._shadowFastTexturesChanged( plan.textures ) === true ) {

				rec.epoch = - 1;
				this._shadowFastStats.textureChanges ++;

			} else {

				// the per-caster state renderObject() gives the shadow material (side, transparent)

				const overrideMaterial = rec.overrideMaterial;
				const side = overrideMaterial.side;
				const transparent = overrideMaterial.transparent;

				overrideMaterial.side = rec.side;
				overrideMaterial.transparent = rec.overrideTransparent;

				backend.shadowFastDraw( rec, object.matrixWorld.determinantAffine() < 0 );

				overrideMaterial.side = side;
				overrideMaterial.transparent = transparent;

				this._shadowFastStats.fast ++;

				return;

			}

		}

		// the full path (statistics: why, see _shadowFastWhy())

		const stats = this._shadowFastStats;
		const why = stats.reasonsOn === true ? this._shadowFastWhy( rec, object, geometry, material, clippingContext, serial ) : null;

		if ( why !== null ) stats.fullReasons[ why ] = ( stats.fullReasons[ why ] || 0 ) + 1;

		backend._shadowFastLast = null;

		renderObjectFunction( object, scene, camera, geometry, material, group, lightsNode, clippingContext, null );

		backend._shadowFastState = null;

		stats.full ++;

		const renderObject = backend._shadowFastLast;

		backend._shadowFastLast = null;

		if ( renderObject === null || renderObject.object !== object || renderObject.context !== pass.renderContext ) {

			list[ slot ] = null;

			return;

		}

		// the shared groups of the render object (the shadow camera's) and the frame/render nodes of its node builder
		// state are up to date in this render

		this._shadowFastSet( renderObject.getNodeBuilderState(), '_shadowFastSerial', serial );

		const bindings = renderObject.getBindings();

		for ( let i = 0, l = bindings.length; i < l; i ++ ) {

			const bindGroup = bindings[ i ];

			if ( bindGroup.bindings.length > 0 && bindGroup.bindings[ 0 ].groupNode.shared === true ) this._shadowFastSet( bindGroup, '_shadowFastSerial', serial );

		}

		if ( rec === null ) {

			rec = this._shadowFastRecord( object, group, pass );
			rec.lastUse = pass.frame;

			const records = this._shadowFastObjects.get( object );

			if ( records === undefined ) this._shadowFastObjects.set( object, [ rec ] );
			else records.push( rec );

			pass.records.push( rec );
			list[ slot ] = rec;

		} else if ( rec.renderObject === renderObject && rec.material === material && rec.materialVersion === material.version && rec.epoch === pass.epoch ) {

			// rejected before and nothing it depends on changed (rejections are retried every 60 frames: callbacks,
			// clipping or a full arena can go away), or still valid (the full path ran for the shared groups)

			if ( rec.ok === false ? pass.frame - rec.builtFrame < 60 : this._shadowFastValid( rec, object, geometry, material, clippingContext ) === true ) return;

		}

		if ( why !== null ) stats.buildReasons[ why ] = ( stats.buildReasons[ why ] || 0 ) + 1;

		this._shadowFastBuild( rec, renderObject, object, geometry, material, clippingContext, camera, scene );

	}

	/**
	 * Why a caster takes the full path (perf3-gl `glShadowFast` statistics, `renderer._shadowFastStats.reasonsOn`):
	 * the first check of _shadowFastItem() / _shadowFastValid() that fails, as a name.
	 *
	 * @private
	 * @return {string} The reason.
	 */
	_shadowFastWhy( rec, object, geometry, material, clippingContext, serial ) {

		if ( rec === null ) return 'no record';
		if ( rec.ok === false ) return 'rejected: ' + rec.reason;
		if ( rec.epoch !== rec.pass.epoch ) return rec.epoch === - 1 ? 'texture changed after nodes' : 'render inputs (pass epoch)';
		if ( this._shadowFastShared( rec, serial ) === false ) return 'shared group not refreshed yet';

		const renderObject = rec.renderObject;

		if ( renderObject._shadowFastDisposed !== false ) return 'render object disposed';
		if ( renderObject.pipeline !== rec.pipeline ) return 'pipeline';
		if ( material !== rec.material ) return 'material';
		if ( material.version !== rec.materialVersion ) return 'material version';
		if ( geometry !== rec.geometry ) return 'geometry';
		if ( clippingContext !== rec.clippingContext ) return 'clipping context';
		if ( object.receiveShadow !== rec.receiveShadow ) return 'receiveShadow';
		if ( this._attributes.disposeVersion !== rec.disposeVersion ) return 'disposeVersion';
		if ( material.alphaTest !== rec.alphaTest || material.alphaMap !== rec.alphaMap || material.side !== rec.materialSide || material.shadowSide !== rec.shadowSide ) return 'override values (alphaTest/alphaMap/side)';
		if ( material.transparent !== rec.transparent || material.transmission !== rec.transmission || material.transmissionNode !== rec.transmissionNode || material.backdropNode !== rec.backdropNode ) return 'override values (transparent)';
		if ( material.positionNode !== rec.positionNode || material.displacementMap !== rec.displacementMap || material.displacementScale !== rec.displacementScale || material.displacementBias !== rec.displacementBias ) return 'override values (position/displacement)';

		const proto = this._shadowFastProto;

		if ( object.onBeforeRender !== proto.onBeforeRender || object.onAfterRender !== proto.onAfterRender || object.onBeforeShadow !== proto.onBeforeShadow || object.onAfterShadow !== proto.onAfterShadow ) return 'callbacks';

		for ( let i = 0; i < rec.attributeNames.length; i ++ ) if ( geometry.attributes[ rec.attributeNames[ i ] ] !== rec.attributes[ i ] ) return 'attribute replaced';
		if ( geometry.index !== rec.index ) return 'index';
		for ( let i = 0; i < rec.attributeNodes.length; i ++ ) if ( rec.attributeNodes[ i ].getObjectAttribute( object ) !== rec.objectAttributes[ i ] ) return 'object attribute';
		if ( rec.alphaMapState !== null && this._shadowFastTextureEquals( rec.alphaMapState, rec.alphaMap ) === false ) return 'alphaMap version/transform';
		if ( rec.displacementMapState !== null && this._shadowFastTextureEquals( rec.displacementMapState, rec.displacementMap ) === false ) return 'displacementMap version/transform';
		if ( rec.plan.textures.length > 0 && this._shadowFastTexturesChanged( rec.plan.textures ) === true ) return 'plan texture';

		return 'unknown';

	}

	/**
	 * Whether the shared groups of a fast record's render object (the shadow camera's) were refreshed in the current
	 * lean shadow render by a full-path draw (perf3-gl `glShadowFast`): the first render object of each observer in
	 * a render refreshes them (the shared refresh), the fast path does not.
	 *
	 * @private
	 * @param {Object} rec - The fast record.
	 * @param {number} serial - The number of this lean shadow render.
	 * @return {boolean} Whether they are up to date.
	 */
	_shadowFastShared( rec, serial ) {

		const shared = rec.sharedGroups;

		for ( let i = 0, l = shared.length; i < l; i ++ ) {

			if ( shared[ i ]._shadowFastSerial !== serial ) return false;

		}

		return true;

	}

	/**
	 * Whether a fast record still applies to the caster (perf3-gl `glShadowFast`): the inputs of the render object
	 * lookup, the observer and the refresh plan it was built from are unchanged (the ones common to the render are
	 * checked per render, see _shadowFastPass()).
	 *
	 * @private
	 * @param {Object} rec - The fast record.
	 * @param {Object3D} object - The caster.
	 * @param {BufferGeometry} geometry - The geometry.
	 * @param {Material} material - The caster's material.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @return {boolean} Whether the record applies.
	 */
	_shadowFastValid( rec, object, geometry, material, clippingContext ) {

		const renderObject = rec.renderObject;

		if ( renderObject._shadowFastDisposed !== false || renderObject.pipeline !== rec.pipeline ) return false;

		if ( material !== rec.material || material.version !== rec.materialVersion || geometry !== rec.geometry || clippingContext !== rec.clippingContext ) return false;

		if ( object.receiveShadow !== rec.receiveShadow || material.allowOverride !== true || this._attributes.disposeVersion !== rec.disposeVersion ) return false;

		// the values renderObject() copies from the source material into the shadow material

		if ( material.alphaTest !== rec.alphaTest || material.alphaMap !== rec.alphaMap || material.side !== rec.materialSide || material.shadowSide !== rec.shadowSide ||
			material.transparent !== rec.transparent || material.transmission !== rec.transmission || material.transmissionNode !== rec.transmissionNode ||
			material.backdropNode !== rec.backdropNode || material.positionNode !== rec.positionNode || material.displacementMap !== rec.displacementMap ||
			material.displacementScale !== rec.displacementScale || material.displacementBias !== rec.displacementBias ) return false;

		const proto = this._shadowFastProto;

		if ( object.onBeforeRender !== proto.onBeforeRender || object.onAfterRender !== proto.onAfterRender ||
			object.onBeforeShadow !== proto.onBeforeShadow || object.onAfterShadow !== proto.onAfterShadow ) return false;

		// geometry: attributes (the same objects, versions), index, object attribute nodes

		const names = rec.attributeNames;
		const attributes = rec.attributes;
		const geometryAttributes = geometry.attributes;

		for ( let i = 0, l = names.length; i < l; i ++ ) {

			if ( geometryAttributes[ names[ i ] ] !== attributes[ i ] ) return false;

		}

		if ( geometry.index !== rec.index ) return false;

		const attributeNodes = rec.attributeNodes;

		for ( let i = 0, l = attributeNodes.length; i < l; i ++ ) {

			if ( attributeNodes[ i ].getObjectAttribute( object ) !== rec.objectAttributes[ i ] ) return false;

		}

		// the version and uv transform of the source's alphaMap / displacementMap (the shadow material's tracked
		// copies of them are in the record's slot)

		if ( rec.alphaMapState !== null && this._shadowFastTextureEquals( rec.alphaMapState, rec.alphaMap ) === false ) return false;
		if ( rec.displacementMapState !== null && this._shadowFastTextureEquals( rec.displacementMapState, rec.displacementMap ) === false ) return false;

		// textures of the refresh plan (Bindings.planTexturesChanged())

		const textures = rec.plan.textures;

		if ( textures.length > 0 && this._shadowFastTexturesChanged( textures ) === true ) return false;

		// attribute / index data rewritten in place (the same objects, a new version: instance matrices that move every
		// frame, CPU-animated vertices): uploaded here, as the full path's geometry update does (Geometries
		// .updateForRender(): uploads what changed, after flushing recorded draws), and the record stays valid. Nothing
		// else of the shadow draw depends on the data (skinned and morphed casters have no record).

		const versioned = rec.versioned;
		const versions = rec.versions;

		for ( let i = 0, l = versioned.length; i < l; i ++ ) {

			if ( versioned[ i ].version !== versions[ i ] ) {

				this._geometries.updateForRender( renderObject );

				for ( let j = 0; j < l; j ++ ) versions[ j ] = versioned[ j ].version;

				this._shadowFastStats.dataUploads ++;

				break;

			}

		}

		return true;

	}

	/**
	 * Whether a texture binding of a refresh plan no longer holds its texture node's texture or version
	 * (`Bindings.planTexturesChanged()`, perf3-gl `glShadowFast`).
	 *
	 * @private
	 * @param {Array<Binding>} textures - The plan's texture bindings.
	 * @return {boolean} Whether one changed.
	 */
	_shadowFastTexturesChanged( textures ) {

		for ( let i = 0, l = textures.length; i < l; i ++ ) {

			const binding = textures[ i ];
			const texture = binding.texture;

			if ( texture === null || binding.textureNode.value !== texture || binding.version !== texture.version || texture.isStorageTexture === true ) return true;

		}

		return false;

	}

	/**
	 * The version and uv transform of a texture (perf3-gl `glShadowFast`), as the observer compares them.
	 *
	 * @private
	 * @param {Texture} texture - The texture.
	 * @return {Array<number>} The state.
	 */
	_shadowFastTextureState( texture ) {

		const m = texture.matrix.elements;

		return [ texture.version, texture.matrixAutoUpdate === true ? 1 : 0, texture.offset.x, texture.offset.y, texture.repeat.x, texture.repeat.y,
			texture.center.x, texture.center.y, texture.rotation, m[ 0 ], m[ 1 ], m[ 2 ], m[ 3 ], m[ 4 ], m[ 5 ], m[ 6 ], m[ 7 ], m[ 8 ] ];

	}

	/**
	 * Whether a texture still has the version and uv transform of a state (perf3-gl `glShadowFast`; the uv transform
	 * as `NodeMaterialObserver.equalsTextureTransform()` compares it).
	 *
	 * @private
	 * @param {Array<number>} state - The state (see _shadowFastTextureState()).
	 * @param {Texture} texture - The texture.
	 * @return {boolean} Whether it is unchanged.
	 */
	_shadowFastTextureEquals( state, texture ) {

		if ( state[ 0 ] !== texture.version || state[ 1 ] !== ( texture.matrixAutoUpdate === true ? 1 : 0 ) ) return false;

		if ( texture.matrixAutoUpdate === true ) {

			return state[ 2 ] === texture.offset.x && state[ 3 ] === texture.offset.y && state[ 4 ] === texture.repeat.x && state[ 5 ] === texture.repeat.y &&
				state[ 6 ] === texture.center.x && state[ 7 ] === texture.center.y && state[ 8 ] === texture.rotation;

		}

		const m = texture.matrix.elements;

		for ( let i = 0; i < 9; i ++ ) if ( state[ 9 + i ] !== m[ i ] ) return false;

		return true;

	}

	/**
	 * Builds the fast record of a caster from the render object its full-path draw used (perf3-gl `glShadowFast`),
	 * or marks it rejected.
	 *
	 * @private
	 * @param {Object} rec - The fast record.
	 * @param {RenderObject} renderObject - The render object.
	 * @param {Object3D} object - The caster.
	 * @param {BufferGeometry} geometry - The geometry.
	 * @param {Material} material - The caster's material.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @param {Camera} camera - The shadow camera.
	 * @param {Scene} scene - The scene.
	 */
	_shadowFastBuild( rec, renderObject, object, geometry, material, clippingContext, camera, scene ) {

		const backend = this.backend;

		if ( rec.groups !== null ) backend.shadowFastRelease( rec );

		rec.ok = false;
		rec.renderObject = renderObject;
		rec.material = material;
		rec.materialVersion = material.version;
		rec.builtFrame = rec.pass.frame;

		if ( this._shadowFastProto === null ) this._shadowFastProto = Object.getPrototypeOf( Scene.prototype );

		const proto = this._shadowFastProto;
		const overrideMaterial = scene.overrideMaterial;

		const sourceSide = material.shadowSide !== null ? material.shadowSide : ( material.side === FrontSide ? BackSide : material.side === BackSide ? FrontSide : material.side );
		const transparent = material.transparent || material.transmission > 0 || ( material.transmissionNode && material.transmissionNode.isNode ) || ( material.backdropNode && material.backdropNode.isNode );

		// the first reason the caster cannot be drawn fast, or null

		let reason = null;

		if ( object.isMesh !== true ) reason = 'not a mesh';
		else if ( object.isSkinnedMesh === true ) reason = 'skinned';
		else if ( object.isBatchedMesh === true ) reason = 'batched';
		else if ( Array.isArray( object.material ) === true || object.material !== material ) reason = 'multi-material';
		else if ( material.allowOverride !== true ) reason = 'allowOverride';
		else if ( material.wireframe === true ) reason = 'wireframe';
		else if ( overrideMaterial === null || overrideMaterial.isShadowPassMaterial !== true || renderObject.material !== overrideMaterial ) reason = 'override material';
		else if ( renderObject.geometry !== geometry || renderObject.camera !== camera || camera.isArrayCamera === true ) reason = 'render object';
		else if ( object.onBeforeRender !== proto.onBeforeRender || object.onAfterRender !== proto.onAfterRender ||
			object.onBeforeShadow !== proto.onBeforeShadow || object.onAfterShadow !== proto.onAfterShadow ) reason = 'callbacks';
		else if ( transparent && sourceSide === DoubleSide && overrideMaterial.forceSinglePass === false ) reason = 'two passes';
		else if ( object.morphTargetInfluences !== undefined && object.morphTargetInfluences.length > 0 ) reason = 'morph targets';
		else if ( clippingContext !== rec.pass.clippingContext || ( clippingContext !== null && ( clippingContext.unionPlanes.length > 0 || clippingContext.intersectionPlanes.length > 0 ) ) ) reason = 'clipping';
		else if ( renderObject.hardwareClippingPlanes !== 0 ) reason = 'clipping';

		let plan = false;

		if ( reason === null ) {

			plan = this._bindings.getRefreshPlan( renderObject );

			if ( plan === false ) reason = 'no refresh plan';
			else if ( plan.updateBefore === true || plan.updateAfter === true ) reason = 'update before/after nodes';

		}

		if ( reason === null ) {

			const state = renderObject.getNodeBuilderState();

			// the geometry attributes by name, the object attribute nodes, the version holders of both

			const attributeNames = [];
			const attributes = [];
			const attributeNodes = [];
			const objectAttributes = [];
			const versioned = [];

			for ( const nodeAttribute of state.nodeAttributes ) {

				let attribute;

				if ( nodeAttribute.node && nodeAttribute.node.attribute ) {

					attribute = nodeAttribute.node.getObjectAttribute( object );
					attributeNodes.push( nodeAttribute.node );
					objectAttributes.push( attribute );

				} else {

					attribute = geometry.getAttribute( nodeAttribute.name );
					attributeNames.push( nodeAttribute.name );
					attributes.push( attribute );

				}

				if ( attribute === undefined || attribute === null ) continue;

				if ( attribute.isStorageBufferAttribute === true || attribute.isStorageInstancedBufferAttribute === true ) reason = 'storage attribute';

				const holder = attribute.isInterleavedBufferAttribute === true ? attribute.data : attribute;

				if ( versioned.indexOf( holder ) === - 1 ) versioned.push( holder );

			}

			const index = geometry.index;

			if ( index !== null ) versioned.push( index );
			if ( geometry.indirect !== null && geometry.indirect !== undefined ) reason = 'indirect';

			rec.attributeNames = attributeNames;
			rec.attributes = attributes;
			rec.attributeNodes = attributeNodes;
			rec.objectAttributes = objectAttributes;
			rec.versioned = versioned;
			rec.versions = versioned.map( ( holder ) => holder.version );
			rec.index = index;
			rec.state = state;
			rec.sharedGroups = renderObject.getBindings().filter( ( bindGroup ) => bindGroup.bindings.length > 0 && bindGroup.bindings[ 0 ].groupNode.shared === true );

		}

		if ( reason === null && backend.shadowFastPrepare( rec, renderObject, plan ) === false ) reason = 'bindings';

		if ( reason !== null ) {

			backend.shadowFastRelease( rec );
			rec.groups = null;
			rec.reason = reason;
			rec.epoch = rec.pass.epoch;

			const stats = this._shadowFastStats;

			stats.rejected ++;
			stats.reasons[ reason ] = ( stats.reasons[ reason ] || 0 ) + 1;

			return;

		}

		rec.plan = plan;
		rec.reason = null;
		rec.epoch = rec.pass.epoch;
		rec.pipeline = renderObject.pipeline;
		rec.overrideMaterial = overrideMaterial;
		rec.geometry = geometry;
		rec.clippingContext = clippingContext;
		rec.receiveShadow = object.receiveShadow;
		rec.alphaTest = material.alphaTest;
		rec.alphaMap = material.alphaMap;
		rec.materialSide = material.side;
		rec.shadowSide = material.shadowSide;
		rec.side = sourceSide;
		rec.overrideTransparent = transparent; // what renderObject() assigns to the shadow material's `transparent`
		rec.transparent = material.transparent;
		rec.transmission = material.transmission;
		rec.transmissionNode = material.transmissionNode;
		rec.backdropNode = material.backdropNode;
		rec.positionNode = material.positionNode;
		rec.displacementMap = material.displacementMap;
		rec.displacementScale = material.displacementScale;
		rec.displacementBias = material.displacementBias;
		rec.alphaMapState = material.alphaMap ? this._shadowFastTextureState( material.alphaMap ) : null;
		rec.displacementMapState = material.displacementMap ? this._shadowFastTextureState( material.displacementMap ) : null;
		rec.disposeVersion = this._attributes.disposeVersion;

		// a disposed render object (object, material or geometry disposed, rebuilt) ends its records

		if ( renderObject._shadowFastDisposed === undefined ) {

			this._shadowFastSet( renderObject, '_shadowFastDisposed', false );
			this._shadowFastSet( renderObject, '_shadowFastRecords', [] );

			const onDispose = renderObject.onDispose;

			renderObject.onDispose = () => {

				renderObject._shadowFastDisposed = true;

				for ( const r of renderObject._shadowFastRecords ) {

					if ( r.renderObject === renderObject && r.groups !== null ) backend.shadowFastRelease( r );

					r.ok = false;

				}

				renderObject._shadowFastRecords.length = 0;

				onDispose();

			};

		}

		if ( renderObject._shadowFastRecords.indexOf( rec ) === - 1 ) renderObject._shadowFastRecords.push( rec );

		rec.ok = true;
		this._shadowFastStats.built ++;

	}

	_setXRLayerSize( width, height ) {

		// TODO: Find a better solution to resize the canvas when in XR.

		this._canvasTarget._width = width;
		this._canvasTarget._height = height;

		this.setViewport( 0, 0, width, height );

	}

	/**
	 * The output pass performs tone mapping and color space conversion.
	 *
	 * @private
	 * @param {RenderTarget} renderTarget - The current render target.
	 */
	_renderOutput( renderTarget ) {

		const cacheKey = this._nodes.getOutputCacheKey();

		let quadData = this._quadCache.get( renderTarget );
		let quad;

		if ( quadData === undefined ) {

			quad = new QuadMesh( new NodeMaterial() );
			quad.name = 'Output Color Transform';
			quad.material.name = 'outputColorTransform';

			quad.material.fragmentNode = this._nodes.getOutputNode( renderTarget.texture );

			quadData = {
				quad,
				cacheKey
			};

			this._quadCache.set( renderTarget, quadData );

		} else {

			quad = quadData.quad;

			if ( quadData.cacheKey !== cacheKey ) {

				quad.material.fragmentNode = this._nodes.getOutputNode( renderTarget.texture );
				quad.material.needsUpdate = true;

				quadData.cacheKey = cacheKey;

			}

		}

		// a clear operation clears the intermediate renderTarget texture, but should not update the screen canvas.

		const currentAutoClear = this.autoClear;
		const currentXR = this.xr.enabled;

		this.autoClear = false;
		this.xr.enabled = false;
		this._renderOutputLayers( quad, renderTarget );

		this.autoClear = currentAutoClear;
		this.xr.enabled = currentXR;


	}

	/**
	 * Returns the maximum available anisotropy for texture filtering.
	 *
	 * @return {number} The maximum available anisotropy.
	 */
	getMaxAnisotropy() {

		return this.backend.capabilities.getMaxAnisotropy();

	}

	/**
	 * Returns the active cube face.
	 *
	 * @return {number} The active cube face.
	 */
	getActiveCubeFace() {

		return this._activeCubeFace;

	}

	/**
	 * Returns the active mipmap level.
	 *
	 * @return {number} The active mipmap level.
	 */
	getActiveMipmapLevel() {

		return this._activeMipmapLevel;

	}

	/**
	 * Applications are advised to always define the animation loop
	 * with this method and not manually with `requestAnimationFrame()`
	 * for best compatibility.
	 *
	 * @async
	 * @param {?onAnimationCallback} callback - The application's animation loop.
	 * @return {Promise} A Promise that resolves when the set has been executed.
	 */
	async setAnimationLoop( callback ) {

		if ( this._initialized === false ) await this.init();

		// started before assigning the callback, so it first runs on the next frame

		if ( callback !== null ) this._animation.start();
		this._animation.setAnimationLoop( callback );

	}

	/**
	 * Returns the current animation loop callback.
	 *
	 * @return {?Function} The current animation loop callback.
	 */
	getAnimationLoop() {

		return this._animation.getAnimationLoop();

	}

	/**
	 * Can be used to transfer buffer data from a storage buffer attribute
	 * from the GPU to the CPU in context of compute shaders.
	 *
	 * @async
	 * @param {BufferAttribute} attribute - The storage buffer attribute to read from.
	 * @param {?(ReadbackBuffer|ArrayBuffer)} [target=null] - The readback buffer or array buffer that receives the data. If `null`, a new array buffer is returned.
	 * @param {number} [offset=0] - The byte offset to start reading from. Must be a multiple of 4.
	 * @param {number} [count=-1] - The number of bytes to read. Must be a multiple of 4, or `-1` to read to the end of the buffer.
	 * @return {Promise<ArrayBuffer|ReadbackBuffer>} A promise that resolves with the buffer data when the data are ready.
	 */
	async getArrayBufferAsync( attribute, target = null, offset = 0, count = - 1 ) {

		// tally the memory for this readback buffer
		if ( target !== null && target.isReadbackBuffer ) {

			if ( this.info.memoryMap.has( target ) === false ) {

				this.info.createReadbackBuffer( target );

				const disposeInfo = () => {

					target.removeEventListener( 'dispose', disposeInfo );

					this.info.destroyReadbackBuffer( target );

				};

				target.addEventListener( 'dispose', disposeInfo );

			}

		}

		if ( offset % 4 !== 0 || ( count > 0 && count % 4 !== 0 ) ) {

			throw new Error( 'THREE.Renderer: "getArrayBufferAsync()" offset and count must be a multiple of 4.' );

		}

		return await this.backend.getArrayBufferAsync( attribute, target, offset, count );

	}

	/**
	 * Returns the rendering context.
	 *
	 * @return {GPUCanvasContext|WebGL2RenderingContext} The rendering context.
	 */
	getContext() {

		return this.backend.getContext();

	}

	/**
	 * Returns the pixel ratio.
	 *
	 * @return {number} The pixel ratio.
	 */
	getPixelRatio() {

		return this._canvasTarget.getPixelRatio();

	}

	/**
	 * Returns the drawing buffer size in physical pixels. This method honors the pixel ratio.
	 *
	 * @param {Vector2} target - The method writes the result in this target object.
	 * @return {Vector2} The drawing buffer size.
	 */
	getDrawingBufferSize( target ) {

		return this._canvasTarget.getDrawingBufferSize( target );

	}

	/**
	 * Returns the renderer's size in logical pixels. This method does not honor the pixel ratio.
	 *
	 * @param {Vector2} target - The method writes the result in this target object.
	 * @return {Vector2} The renderer's size in logical pixels.
	 */
	getSize( target ) {

		return this._canvasTarget.getSize( target );

	}

	/**
	 * Sets the given pixel ratio and resizes the canvas if necessary.
	 *
	 * @param {number} [value=1] - The pixel ratio.
	 */
	setPixelRatio( value = 1 ) {

		this._canvasTarget.setPixelRatio( value );

	}

	/**
	 * This method allows to define the drawing buffer size by specifying
	 * width, height and pixel ratio all at once. The size of the drawing
	 * buffer is computed with this formula:
	 * ```js
	 * size.x = width * pixelRatio;
	 * size.y = height * pixelRatio;
	 * ```
	 *
	 * @param {number} width - The width in logical pixels.
	 * @param {number} height - The height in logical pixels.
	 * @param {number} pixelRatio - The pixel ratio.
	 */
	setDrawingBufferSize( width, height, pixelRatio ) {

		// Renderer can't be resized while presenting in XR.
		if ( this.xr && this.xr.isPresenting ) return;

		this._canvasTarget.setDrawingBufferSize( width, height, pixelRatio );

	}

	/**
	 * Sets the size of the renderer.
	 *
	 * @param {number} width - The width in logical pixels.
	 * @param {number} height - The height in logical pixels.
	 * @param {boolean} [updateStyle=true] - Whether to update the `style` attribute of the canvas or not.
	 */
	setSize( width, height, updateStyle = true ) {

		// Renderer can't be resized while presenting in XR.
		if ( this.xr && this.xr.isPresenting ) return;

		this._canvasTarget.setSize( width, height, updateStyle );

	}

	/**
	 * Defines a manual sort function for the opaque render list.
	 * Pass `null` to use the default sort.
	 *
	 * @param {Function} method - The sort function.
	 */
	setOpaqueSort( method ) {

		this._opaqueSort = method;

	}

	/**
	 * Defines a manual sort function for the transparent render list.
	 * Pass `null` to use the default sort.
	 *
	 * @param {Function} method - The sort function.
	 */
	setTransparentSort( method ) {

		this._transparentSort = method;

	}

	/**
	 * Returns the scissor rectangle.
	 *
	 * @param {Vector4} target - The method writes the result in this target object.
	 * @return {Vector4} The scissor rectangle.
	 */
	getScissor( target ) {

		return this._canvasTarget.getScissor( target );

	}

	/**
	 * Defines the scissor rectangle.
	 *
	 * @param {number | Vector4} x - The horizontal coordinate for the upper left corner of the box in logical pixel unit.
	 * Instead of passing four arguments, the method also works with a single four-dimensional vector.
	 * @param {number} y - The vertical coordinate for the upper left corner of the box in logical pixel unit.
	 * @param {number} width - The width of the scissor box in logical pixel unit.
	 * @param {number} height - The height of the scissor box in logical pixel unit.
	 */
	setScissor( x, y, width, height ) {

		this._canvasTarget.setScissor( x, y, width, height );

	}

	/**
	 * Returns the scissor test value.
	 *
	 * @return {boolean} Whether the scissor test should be enabled or not.
	 */
	getScissorTest() {

		return this._canvasTarget.getScissorTest();

	}

	/**
	 * Defines the scissor test.
	 *
	 * @param {boolean} boolean - Whether the scissor test should be enabled or not.
	 */
	setScissorTest( boolean ) {

		this._canvasTarget.setScissorTest( boolean );

		// TODO: Move it to CanvasTarget event listener.

		this.backend.setScissorTest( boolean );

	}

	/**
	 * Resets the backend's internal state cache. Useful when the rendering context is shared with
	 * other libraries that change the state. A no-op for the WebGPU backend.
	 */
	resetState() {

		if ( this._initialized === false ) {

			throw new Error( 'THREE.Renderer: .resetState() called before the backend is initialized. Use "await renderer.init();" before using this method.' );

		}

		this.backend.resetState();

	}

	/**
	 * Returns the viewport definition.
	 *
	 * @param {Vector4} target - The method writes the result in this target object.
	 * @return {Vector4} The viewport definition.
	 */
	getViewport( target ) {

		return this._canvasTarget.getViewport( target );

	}

	/**
	 * Defines the viewport.
	 *
	 * @param {number | Vector4} x - The horizontal coordinate for the upper left corner of the viewport origin in logical pixel unit.
	 * @param {number} y - The vertical coordinate for the upper left corner of the viewport origin in logical pixel unit.
	 * @param {number} width - The width of the viewport in logical pixel unit.
	 * @param {number} height - The height of the viewport in logical pixel unit.
	 * @param {number} minDepth - The minimum depth value of the viewport. WebGPU only.
	 * @param {number} maxDepth - The maximum depth value of the viewport. WebGPU only.
	 */
	setViewport( x, y, width, height, minDepth = 0, maxDepth = 1 ) {

		this._canvasTarget.setViewport( x, y, width, height, minDepth, maxDepth );

	}

	/**
	 * Returns the clear color.
	 *
	 * @param {Color} target - The method writes the result in this target object.
	 * @return {Color} The clear color.
	 */
	getClearColor( target ) {

		return target.copy( this._clearColor );

	}

	/**
	 * Defines the clear color and optionally the clear alpha.
	 *
	 * @param {Color} color - The clear color.
	 * @param {number} [alpha=1] - The clear alpha.
	 */
	setClearColor( color, alpha = 1 ) {

		this._clearColor.set( color );
		this._clearColor.a = alpha;

	}

	/**
	 * Returns the clear alpha.
	 *
	 * @return {number} The clear alpha.
	 */
	getClearAlpha() {

		return this._clearColor.a;

	}

	/**
	 * Defines the clear alpha.
	 *
	 * @param {number} alpha - The clear alpha.
	 */
	setClearAlpha( alpha ) {

		this._clearColor.a = alpha;

	}

	/**
	 * Returns the clear depth.
	 *
	 * @return {number} The clear depth.
	 */
	getClearDepth() {

		return ( this.reversedDepthBuffer === true ) ? 1 - this._clearDepth : this._clearDepth;

	}

	/**
	 * Defines the clear depth.
	 *
	 * @param {number} depth - The clear depth.
	 */
	setClearDepth( depth ) {

		this._clearDepth = depth;

	}

	/**
	 * Returns the clear stencil.
	 *
	 * @return {number} The clear stencil.
	 */
	getClearStencil() {

		return this._clearStencil;

	}

	/**
	 * Defines the clear stencil.
	 *
	 * @param {number} stencil - The clear stencil.
	 */
	setClearStencil( stencil ) {

		this._clearStencil = stencil;

	}

	/**
	 * This method performs an occlusion query for the given 3D object.
	 * It returns `true` if the given 3D object is fully occluded by other
	 * 3D objects in the scene.
	 *
	 * @param {Object3D} object - The 3D object to test.
	 * @return {boolean} Whether the 3D object is fully occluded or not.
	 */
	isOccluded( object ) {

		const renderContext = this._currentRenderContext;

		return renderContext && this.backend.isOccluded( renderContext, object );

	}

	/**
	 * Performs a manual clear operation. This method ignores `autoClear` properties.
	 *
	 * @param {boolean} [color=true] - Whether the color buffer should be cleared or not.
	 * @param {boolean} [depth=true] - Whether the depth buffer should be cleared or not.
	 * @param {boolean} [stencil=true] - Whether the stencil buffer should be cleared or not.
	 */
	clear( color = true, depth = true, stencil = true ) {

		if ( this._initialized === false ) {

			throw new Error( 'THREE.Renderer: .clear() called before the backend is initialized. Use "await renderer.init();" before using this method.' );

		}

		const renderTarget = this._renderTarget || this._getFrameBufferTarget();

		let renderContext = null;

		if ( renderTarget !== null ) {

			this._textures.updateRenderTarget( renderTarget );

			const renderTargetData = this._textures.get( renderTarget );

			renderContext = this._renderContexts.get( renderTarget, null, - 1 ); // using - 1 for the call depth to get a render context for the clear operation
			renderContext.textures = renderTargetData.textures;
			renderContext.depthTexture = renderTargetData.depthTexture;
			renderContext.width = renderTargetData.width;
			renderContext.height = renderTargetData.height;
			renderContext.renderTarget = renderTarget;
			renderContext.depth = renderTarget.depthBuffer;
			renderContext.stencil = renderTarget.stencilBuffer;
			// #30329
			const color = this.backend.getClearColor();
			renderContext.clearColorValue.r = color.r;
			renderContext.clearColorValue.g = color.g;
			renderContext.clearColorValue.b = color.b;
			renderContext.clearColorValue.a = color.a;
			renderContext.clearDepthValue = this.getClearDepth();
			renderContext.clearStencilValue = this.getClearStencil();
			renderContext.activeCubeFace = this.getActiveCubeFace();
			renderContext.activeMipmapLevel = this.getActiveMipmapLevel();

			if ( renderTarget.depthBuffer === true ) renderTargetData.depthInitialized = true;

		}

		this.backend.clear( color, depth, stencil, renderContext );

		if ( renderTarget !== null && this._renderTarget === null ) {

			this._renderOutput( renderTarget );

		}

	}

	/**
	 * Performs a manual clear operation of the color buffer. This method ignores `autoClear` properties.
	 */
	clearColor() {

		this.clear( true, false, false );

	}

	/**
	 * Performs a manual clear operation of the depth buffer. This method ignores `autoClear` properties.
	 */
	clearDepth() {

		this.clear( false, true, false );

	}

	/**
	 * Performs a manual clear operation of the stencil buffer. This method ignores `autoClear` properties.
	 */
	clearStencil() {

		this.clear( false, false, true );

	}

	/**
	 * Async version of {@link Renderer#clear}.
	 *
	 * @async
	 * @deprecated
	 * @param {boolean} [color=true] - Whether the color buffer should be cleared or not.
	 * @param {boolean} [depth=true] - Whether the depth buffer should be cleared or not.
	 * @param {boolean} [stencil=true] - Whether the stencil buffer should be cleared or not.
	 * @return {Promise} A Promise that resolves when the clear operation has been executed.
	 */
	async clearAsync( color = true, depth = true, stencil = true ) {

		warnOnce( 'Renderer: "clearAsync()" has been deprecated. Use "clear()" and "await renderer.init();" when creating the renderer.' ); // @deprecated r181

		await this.init();

		this.clear( color, depth, stencil );

	}

	/**
	 * Async version of {@link Renderer#clearColor}.
	 *
	 * @async
	 * @deprecated
	 * @return {Promise} A Promise that resolves when the clear operation has been executed.
	 */
	async clearColorAsync() {

		warnOnce( 'Renderer: "clearColorAsync()" has been deprecated. Use "clearColor()" and "await renderer.init();" when creating the renderer.' ); // @deprecated r181

		this.clear( true, false, false );

	}

	/**
	 * Async version of {@link Renderer#clearDepth}.
	 *
	 * @async
	 * @deprecated
	 * @return {Promise} A Promise that resolves when the clear operation has been executed.
	 */
	async clearDepthAsync() {

		warnOnce( 'Renderer: "clearDepthAsync()" has been deprecated. Use "clearDepth()" and "await renderer.init();" when creating the renderer.' ); // @deprecated r181

		this.clear( false, true, false );

	}

	/**
	 * Async version of {@link Renderer#clearStencil}.
	 *
	 * @async
	 * @deprecated
	 * @return {Promise} A Promise that resolves when the clear operation has been executed.
	 */
	async clearStencilAsync() {

		warnOnce( 'Renderer: "clearStencilAsync()" has been deprecated. Use "clearStencil()" and "await renderer.init();" when creating the renderer.' ); // @deprecated r181

		this.clear( false, false, true );

	}

	/**
	 * Returns `true` if a framebuffer target is needed to perform tone mapping or color space conversion.
	 * If this is the case, the renderer allocates an internal render target for that purpose.
	 *
	 * @type {boolean}
	 */
	get needsFrameBufferTarget() {

		const useToneMapping = this.currentToneMapping !== NoToneMapping;
		const useColorSpace = this.currentColorSpace !== ColorManagement.workingColorSpace;

		return useToneMapping || useColorSpace;

	}

	/**
	 * The number of samples used for multi-sample anti-aliasing (MSAA).
	 *
	 * @type {number}
	 * @default 0
	 */
	get samples() {

		return this._samples;

	}

	/**
	 * The current number of samples used for multi-sample anti-aliasing (MSAA).
	 *
	 * When rendering to a custom render target, the number of samples of that render target is used.
	 * The number of samples is set to 0 when the renderer needs an internal framebuffer target for
	 * tone mapping or color space conversion, or when rendering a fullscreen quad to screen.
	 *
	 * @type {number}
	 */
	get currentSamples() {

		let samples = this._samples;

		if ( this._renderTarget !== null ) {

			samples = this._renderTarget.samples;

		} else if ( this.needsFrameBufferTarget || this._currentRenderContext?.fullscreenPass === true ) {

			samples = 0;

		}

		return samples;

	}

	/**
	 * The current tone mapping of the renderer. When not producing screen output,
	 * the tone mapping is always `NoToneMapping`.
	 *
	 * @type {number}
	 */
	get currentToneMapping() {

		return this.isOutputTarget ? this.toneMapping : NoToneMapping;

	}

	/**
	 * The current color space of the renderer. When not producing screen output,
	 * the color space is always the working color space.
	 *
	 * @type {string}
	 */
	get currentColorSpace() {

		return this.isOutputTarget ? this.outputColorSpace : ColorManagement.workingColorSpace;

	}

	/**
	 * Returns `true` if the rendering settings are set to screen output.
	 *
	 * @returns {boolean} True if the current render target is the same of output render target or `null`, otherwise false.
	 */
	get isOutputTarget() {

		return this._renderTarget === this._outputRenderTarget || this._renderTarget === null;

	}

	/**
	 * Frees all internal resources of the renderer. Call this method if the renderer
	 * is no longer in use by your app.
	 */
	async dispose() {

		// compileAsync() calls still waiting in the queue, and every later call, reject with an AbortError (the
		// call in flight is not awaited; the queue stays held by it)

		this._compileDisposed = true;

		if ( this._compileWaiting.size > 0 ) {

			const error = _compileAbortError();

			for ( const cancel of this._compileWaiting ) cancel( error );

			this._compileWaiting.clear();

		}

		// edge case: If dispose() is called during an init, wait for the finish

		if ( this._initPromise !== null ) {

			await this.init();

		}

		if ( this._initialized === true ) {

			// the drawing pipeline frees its resources while the managers of the renderer still track them

			this.drawingPipeline.dispose();

			this.lighting.dispose();
			this._inspector.dispose();
			this._animation.dispose();
			this._objects.dispose();
			this._geometries.dispose();
			this._attributes.dispose();
			this._pipelines.dispose();
			this._nodes.dispose();
			this._bindings.dispose();
			this._renderLists.dispose();
			this._renderContexts.dispose();

			for ( const canvasTarget of this._frameBufferTargets.keys() ) {

				canvasTarget.dispose();

			}

			this._destroyCanvasTarget( this._canvasTarget );

			this._textures.dispose();
			this.info.dispose();

			await this.backend.dispose();

		}

		this.setRenderTarget( null );

	}

	/**
	 * Sets the given render target. Calling this method means the renderer does not
	 * target the default framebuffer (meaning the canvas) anymore but a custom framebuffer.
	 * Use `null` as the first argument to reset the state.
	 *
	 * @param {?RenderTarget} renderTarget - The render target to set.
	 * @param {number} [activeCubeFace=0] - The active cube face.
	 * @param {number} [activeMipmapLevel=0] - The active mipmap level.
	 */
	setRenderTarget( renderTarget, activeCubeFace = 0, activeMipmapLevel = 0 ) {

		this._renderTarget = renderTarget;
		this._activeCubeFace = activeCubeFace;
		this._activeMipmapLevel = activeMipmapLevel;

	}

	/**
	 * Returns the current render target.
	 *
	 * @return {?RenderTarget} The render target. Returns `null` if no render target is set.
	 */
	getRenderTarget() {

		return this._renderTarget;

	}

	/**
	 * Sets the output render target for the renderer.
	 *
	 * @param {?RenderTarget} renderTarget - The render target to set as the output target.
	 */
	setOutputRenderTarget( renderTarget ) {

		this._outputRenderTarget = renderTarget;

	}

	/**
	 * Returns the current output target.
	 *
	 * @return {?RenderTarget} The current output render target. Returns `null` if no output target is set.
	 */
	getOutputRenderTarget() {

		return this._outputRenderTarget;

	}

	/**
	 * Sets the canvas target. The canvas target manages the HTML canvas
	 * or the offscreen canvas the renderer draws into.
	 *
	 * @param {CanvasTarget} canvasTarget - The canvas target.
	 */
	setCanvasTarget( canvasTarget ) {

		this._canvasTarget.removeEventListener( 'resize', this._onCanvasTargetResize );
		// keep any dispose event listener attached for later use

		this._canvasTarget = canvasTarget;

		this._canvasTarget.addEventListener( 'resize', this._onCanvasTargetResize );
		this._canvasTarget.addEventListener( 'dispose', this._onCanvasTargetDispose );

	}

	/**
	 * Returns the current canvas target.
	 *
	 * @return {CanvasTarget} The current canvas target.
	 */
	getCanvasTarget() {

		return this._canvasTarget;

	}

	/**
	 * Resets the renderer to the initial state before WebXR started.
	 *
	 * @private
	 */
	_resetXRState() {

		this.backend.setXRTarget( null );
		this.setOutputRenderTarget( null );
		this.setRenderTarget( null );

		for ( const canvasTarget of this._frameBufferTargets.keys() ) {

			canvasTarget.dispose();

		}

	}

	/**
	 * Callback for {@link Renderer#setRenderObjectFunction}.
	 *
	 * @callback renderObjectFunction
	 * @param {Object3D} object - The 3D object.
	 * @param {Scene} scene - The scene the 3D object belongs to.
	 * @param {Camera} camera - The camera the object should be rendered with.
	 * @param {BufferGeometry} geometry - The object's geometry.
	 * @param {Material} material - The object's material.
	 * @param {?Object} group - Only relevant for objects using multiple materials. This represents a group entry from the respective `BufferGeometry`.
	 * @param {LightsNode} lightsNode - The current lights node.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @param {?string} [passId=null] - An optional ID for identifying the pass.
	 */

	/**
	 * Sets the given render object function. Calling this method overwrites the default implementation
	 * which is {@link Renderer#renderObject}. Defining a custom function can be useful
	 * if you want to modify the way objects are rendered. For example you can define things like "every
	 * object that has material of a certain type should perform a pre-pass with a special overwrite material".
	 * The custom function must always call `renderObject()` in its implementation.
	 *
	 * Use `null` as the first argument to reset the state.
	 *
	 * @param {?renderObjectFunction} renderObjectFunction - The render object function.
	 */
	setRenderObjectFunction( renderObjectFunction ) {

		this._renderObjectFunction = renderObjectFunction;

	}

	/**
	 * Returns the current render object function.
	 *
	 * @return {?Function} The current render object function. Returns `null` if no function is set.
	 */
	getRenderObjectFunction() {

		return this._renderObjectFunction;

	}

	/**
	 * Execute a single or an array of compute nodes. This method can only be called
	 * if the renderer has been initialized.
	 *
	 * @param {Node|Array<Node>} computeNodes - The compute node(s).
	 * @param {number|Array<number>|IndirectStorageBufferAttribute} [dispatchSize=null]
	 * - A single number representing count, or
	 * - An array [x, y, z] representing dispatch size, or
	 * - A IndirectStorageBufferAttribute for indirect dispatch size.
	 * @return {Promise|undefined} A Promise that resolve when the compute has finished. Only returned when the renderer has not been initialized.
	 */
	compute( computeNodes, dispatchSize = null ) {

		if ( this._isDeviceLost === true ) return;

		if ( this._initialized === false ) {

			warn( 'Renderer: ".compute()" called before the backend is initialized. Try using ".computeAsync()" instead.' );

			return this.computeAsync( computeNodes, dispatchSize );

		}

		const computeList = Array.isArray( computeNodes ) ? computeNodes : [ computeNodes ];

		if ( computeList.length === 0 || computeList.some( computeNode => computeNode?.isComputeNode !== true ) ) {

			throw new Error( 'THREE.Renderer: ".compute()" expects a "ComputeNode".' );

		}

		if ( dispatchSize !== null && computeList.some( computeNode => computeNode.count !== null || computeNode.dispatchSize !== null ) ) {

			throw new Error( 'THREE.Renderer: A dispatch size cannot be passed to "renderer.compute()" for nodes created with "compute( count )". Use "computeKernel()" instead.' );

		}

		//

		this._animation.start();

		const nodeFrame = this._nodes.nodeFrame;

		const previousRenderId = nodeFrame.renderId;

		//

		this.info.calls ++;
		this.info.compute.calls ++;
		this.info.compute.frameCalls ++;

		nodeFrame.renderId = this.info.calls;

		//

		this.backend.updateTimeStampUID( computeNodes );

		this.inspector.beginCompute( this.backend.getTimestampUID( computeNodes ), computeNodes );

		//

		const backend = this.backend;
		const pipelines = this._pipelines;
		const bindings = this._bindings;
		const nodes = this._nodes;

		backend.beginCompute( computeNodes );

		for ( const computeNode of computeList ) {

			// onInit

			if ( pipelines.has( computeNode ) === false ) {

				const dispose = () => {

					computeNode.removeEventListener( 'dispose', dispose );

					pipelines.delete( computeNode );
					bindings.deleteForCompute( computeNode );
					nodes.delete( computeNode );

				};

				computeNode.addEventListener( 'dispose', dispose );

				//

				const onInitFn = computeNode.onInitFunction;

				if ( onInitFn !== null ) {

					onInitFn.call( computeNode, { renderer: this } );

				}

			}

			nodes.updateBeforeForCompute( computeNode );
			nodes.updateForCompute( computeNode );
			bindings.updateForCompute( computeNode );

			const computeBindings = bindings.getForCompute( computeNode );
			const computePipeline = pipelines.getForCompute( computeNode, computeBindings );

			this._updateDispatchSize( computeNode, dispatchSize );

			backend.compute( computeNodes, computeNode, computeBindings, computePipeline, dispatchSize );

			nodes.updateAfterForCompute( computeNode );

		}

		backend.finishCompute( computeNodes );

		//

		nodeFrame.renderId = previousRenderId;

		//

		this.inspector.finishCompute( this.backend.getTimestampUID( computeNodes ) );

	}

	/**
	 * Execute a single or an array of compute nodes.
	 *
	 * @async
	 * @param {Node|Array<Node>} computeNodes - The compute node(s).
	 * @param {number|Array<number>|IndirectStorageBufferAttribute} [dispatchSize=null]
	 * - A single number representing count, or
	 * - An array [x, y, z] representing dispatch size, or
	 * - A IndirectStorageBufferAttribute for indirect dispatch size.
	 * @return {Promise} A Promise that resolve when the compute has finished.
	 */
	async computeAsync( computeNodes, dispatchSize = null ) {

		if ( this._initialized === false ) await this.init();

		this.compute( computeNodes, dispatchSize );

	}

	/**
	 * Checks if the given feature is supported by the selected backend.
	 *
	 * @async
	 * @deprecated
	 * @param {string} name - The feature's name.
	 * @return {Promise<boolean>} A Promise that resolves with a bool that indicates whether the feature is supported or not.
	 */
	async hasFeatureAsync( name ) {

		warnOnce( 'Renderer: "hasFeatureAsync()" has been deprecated. Use "hasFeature()" and "await renderer.init();" when creating the renderer.' ); // @deprecated r181

		await this.init();

		return this.hasFeature( name );

	}

	async resolveTimestampsAsync( type = 'render' ) {

		if ( this._initialized === false ) await this.init();

		return this.backend.resolveTimestampsAsync( type );

	}

	/**
	 * Checks if the given feature is supported by the selected backend. If the
	 * renderer has not been initialized, this method always returns `false`.
	 *
	 * @param {string} name - The feature's name.
	 * @return {boolean} Whether the feature is supported or not.
	 */
	hasFeature( name ) {

		if ( this._initialized === false ) {

			throw new Error( 'THREE.Renderer: .hasFeature() called before the backend is initialized. Use "await renderer.init();" before using this method.' );

		}

		return this.backend.hasFeature( name );

	}

	/**
	 * Returns `true` when the renderer has been initialized.
	 *
	 * @return {boolean} Whether the renderer has been initialized or not.
	 */
	hasInitialized() {

		return this._initialized;

	}

	/**
	 * Initializes the given textures. Useful for preloading a texture rather than waiting until first render
	 * (which can cause noticeable lags due to decode and GPU upload overhead).
	 *
	 * @async
	 * @deprecated
	 * @param {Texture} texture - The texture.
	 * @return {Promise} A Promise that resolves when the texture has been initialized.
	 */
	async initTextureAsync( texture ) {

		warnOnce( 'Renderer: "initTextureAsync()" has been deprecated. Use "initTexture()" and "await renderer.init();" when creating the renderer.' ); // @deprecated r181

		await this.init();

		this.initTexture( texture );

	}

	/**
	 * Initializes the given texture. Useful for preloading a texture rather than waiting until first render
	 * (which can cause noticeable lags due to decode and GPU upload overhead).
	 *
	 * This method can only be used if the renderer has been initialized.
	 *
	 * @param {Texture} texture - The texture.
	 */
	initTexture( texture ) {

		if ( this._initialized === false ) {

			throw new Error( 'THREE.Renderer: .initTexture() called before the backend is initialized. Use "await renderer.init();" before using this method.' );

		}

		this._textures.updateTexture( texture );

	}

	/**
	 * Initializes the given render target.
	 *
	 * @param {RenderTarget} renderTarget - The render target to intialize.
	 */
	initRenderTarget( renderTarget ) {

		if ( this._initialized === false ) {

			throw new Error( 'THREE.Renderer: .initRenderTarget() called before the backend is initialized. Use "await renderer.init();" before using this method.' );

		}

		this._textures.updateRenderTarget( renderTarget );

		const renderTargetData = this._textures.get( renderTarget );

		const renderContext = this._renderContexts.get( renderTarget );

		renderContext.textures = renderTargetData.textures;
		renderContext.depthTexture = renderTargetData.depthTexture;
		renderContext.width = renderTargetData.width;
		renderContext.height = renderTargetData.height;
		renderContext.renderTarget = renderTarget;
		renderContext.depth = renderTarget.depthBuffer;
		renderContext.stencil = renderTarget.stencilBuffer;

		this.backend.initRenderTarget( renderContext );

	}

	/**
	 * Copies the current bound framebuffer into the given texture.
	 *
	 * @param {FramebufferTexture} framebufferTexture - The texture.
	 * @param {?(Vector2|Vector4)} [rectangle=null] - A two or four dimensional vector that defines the rectangular portion of the framebuffer that should be copied.
	 */
	copyFramebufferToTexture( framebufferTexture, rectangle = null ) {

		if ( rectangle !== null ) {

			if ( rectangle.isVector2 ) {

				rectangle = _vector4.set( rectangle.x, rectangle.y, framebufferTexture.image.width, framebufferTexture.image.height ).floor();

			} else if ( rectangle.isVector4 ) {

				rectangle = _vector4.copy( rectangle ).floor();

			} else {

				error( 'Renderer.copyFramebufferToTexture: Invalid rectangle.' );

				return;

			}

		} else {

			rectangle = _vector4.set( 0, 0, framebufferTexture.image.width, framebufferTexture.image.height );

		}

		//

		let renderContext = this._currentRenderContext;
		let renderTarget;

		if ( renderContext !== null ) {

			renderTarget = renderContext.renderTarget;

		} else {

			renderTarget = this._renderTarget || this._getFrameBufferTarget();

			if ( renderTarget !== null ) {

				this._textures.updateRenderTarget( renderTarget );

				renderContext = this._textures.get( renderTarget );

			}

		}

		//

		this._textures.updateTexture( framebufferTexture, { renderTarget } );

		this.backend.copyFramebufferToTexture( framebufferTexture, renderContext, rectangle );

		this._inspector.copyFramebufferToTexture( framebufferTexture );

	}

	/**
	 * Copies data of the given source texture into a destination texture.
	 *
	 * @param {Texture} srcTexture - The source texture.
	 * @param {Texture} dstTexture - The destination texture.
	 * @param {Box2|Box3} [srcRegion=null] - A bounding box which describes the source region. Can be two or three-dimensional.
	 * @param {Vector2|Vector3} [dstPosition=null] - A vector that represents the origin of the destination region. Can be two or three-dimensional.
	 * @param {number} [srcLevel=0] - The source mip level to copy from.
	 * @param {number} [dstLevel=0] - The destination mip level to copy to.
	 */
	copyTextureToTexture( srcTexture, dstTexture, srcRegion = null, dstPosition = null, srcLevel = 0, dstLevel = 0 ) {

		this._textures.updateTexture( srcTexture );
		this._textures.updateTexture( dstTexture );

		this.backend.copyTextureToTexture( srcTexture, dstTexture, srcRegion, dstPosition, srcLevel, dstLevel );

		this._inspector.copyTextureToTexture( srcTexture, dstTexture );

	}

	/**
	 * Reads pixel data from the given render target.
	 *
	 * @async
	 * @param {RenderTarget} renderTarget - The render target to read from.
	 * @param {number} x - The `x` coordinate of the copy region's origin.
	 * @param {number} y - The `y` coordinate of the copy region's origin.
	 * @param {number} width - The width of the copy region.
	 * @param {number} height - The height of the copy region.
	 * @param {number} [textureIndex=0] - The texture index of a MRT render target.
	 * @param {number} [faceIndex=0] - The cube face, depth slice or array layer index.
	 * @return {Promise<TypedArray>} A Promise that resolves when the read has been finished. The resolve provides the read data as a typed array.
	 */
	async readRenderTargetPixelsAsync( renderTarget, x, y, width, height, textureIndex = 0, faceIndex = 0 ) {

		return this.backend.copyTextureToBuffer( renderTarget.textures[ textureIndex ], x, y, width, height, faceIndex );

	}

	/**
	 * Renders the given render bundles.
	 *
	 * @private
	 * @param {Array<Object>} bundles - Array with render bundle data.
	 * @param {Scene} sceneRef - The scene the render bundles belong to.
	 * @param {LightsNode} lightsNode - The current lights node.
	 */
	_renderBundles( bundles, sceneRef, lightsNode ) {

		for ( const bundle of bundles ) {

			this._renderBundle( bundle, sceneRef, lightsNode );

		}

	}

	/**
	 * Renders the transparent objects from the given render lists.
	 *
	 * @private
	 * @param {Array<Object>} renderList - The transparent render list.
	 * @param {Array<Object>} doublePassList - The list of transparent objects which require a double pass (e.g. because of transmission).
	 * @param {Camera} camera - The camera the render list should be rendered with.
	 * @param {Scene} scene - The scene the render list belongs to.
	 * @param {LightsNode} lightsNode - The current lights node.
	 */
	_renderTransparents( renderList, doublePassList, camera, scene, lightsNode ) {

		if ( doublePassList.length > 0 ) {

			// render back side

			for ( const { material } of doublePassList ) {

				material.side = BackSide;

			}

			this._renderObjects( doublePassList, camera, scene, lightsNode, 'backSide' );

			// render front side

			for ( const { material } of doublePassList ) {

				material.side = FrontSide;

			}

			this._renderObjects( renderList, camera, scene, lightsNode );

			// restore

			for ( const { material } of doublePassList ) {

				material.side = DoubleSide;

			}

		} else {

			this._renderObjects( renderList, camera, scene, lightsNode );

		}

	}

	/**
	 * Renders the objects from the given render list.
	 *
	 * @private
	 * @param {Array<Object>} renderList - The render list.
	 * @param {Camera} camera - The camera the render list should be rendered with.
	 * @param {Scene} scene - The scene the render list belongs to.
	 * @param {LightsNode} lightsNode - The current lights node.
	 * @param {?string} [passId=null] - An optional ID for identifying the pass.
	 */
	_renderObjects( renderList, camera, scene, lightsNode, passId = null ) {

		for ( let i = 0, il = renderList.length; i < il; i ++ ) {

			const { object, geometry, material, group, clippingContext } = renderList[ i ];

			this._currentRenderObjectFunction( object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId );

		}

	}

	/**
	 * Retrieves shadow nodes for the given material. This is used to setup shadow passes.
	 * The result is cached per material and updated when the material's version changes.
	 *
	 * @private
	 * @param {Material} material
	 * @returns {Object} - The shadow nodes for the material.
	 */
	_getShadowNodes( material ) {

		const version = material.version;

		let cache = this._cacheShadowNodes.get( material );

		if ( cache === undefined || cache.version !== version ) {

			const hasMap = material.map && material.map.isTexture;
			const hasColorNode = material.colorNode && material.colorNode.isNode;
			const hasCastShadowNode = material.castShadowNode && material.castShadowNode.isNode;
			const hasMaskNode = ( material.maskShadowNode && material.maskShadowNode.isNode ) || ( material.maskNode && material.maskNode.isNode );

			let positionNode = null;
			let colorNode = null;
			let depthNode = null;

			if ( hasMap || hasColorNode || hasCastShadowNode || hasMaskNode ) {

				let shadowRGB;
				let shadowAlpha;

				if ( hasCastShadowNode ) {

					shadowRGB = material.castShadowNode.rgb;
					shadowAlpha = material.castShadowNode.a;

					if ( this.shadowMap.transmitted !== true ) {

						warnOnce( 'Renderer: `shadowMap.transmitted` needs to be set to `true` when using `material.castShadowNode`.' );

					}

				} else {

					shadowRGB = vec3( 0 );
					shadowAlpha = float( 1 );

				}

				if ( hasMap ) {

					shadowAlpha = shadowAlpha.mul( reference( 'map', 'texture', material ).a );

				}

				if ( hasColorNode ) {

					shadowAlpha = shadowAlpha.mul( material.colorNode.a );

				}

				colorNode = vec4( shadowRGB, shadowAlpha );

				if ( hasMaskNode ) {

					const maskNode = material.maskShadowNode || material.maskNode;

					colorNode = Fn( ( [ color ] ) => {

						maskNode.not().discard();

						return color;

					} )( colorNode );

				}

			}

			if ( material.depthNode && material.depthNode.isNode ) {

				depthNode = material.depthNode;

			}

			if ( material.castShadowPositionNode && material.castShadowPositionNode.isNode ) {

				positionNode = material.castShadowPositionNode;

			} else if ( material.positionNode && material.positionNode.isNode ) {

				positionNode = material.positionNode;

			}

			cache = {
				version,
				colorNode,
				depthNode,
				positionNode
			};

			this._cacheShadowNodes.set( material, cache );

		}

		return cache;

	}

	/**
	 * Updates the camera so it's prepared for rendering operations.
	 *
	 * @private
	 * @param {Camera} camera - The camera to update.
	 * @param {boolean} useXRCamera - Whether the XR camera should be used when presenting.
	 * @return {Camera} The returned camera might be different depending on whether XR is used or not.
	 */
	_updateCamera( camera, useXRCamera ) {

		const xr = this.xr;
		const useXR = xr.enabled === true && xr.isPresenting === true && useXRCamera === true;

		if ( useXR === false ) {

			let projectionMatrixNeedsUpdate = false;

			// reversed depth

			if ( this.reversedDepthBuffer === true && camera.reversedDepth !== true ) {

				camera._reversedDepth = true;

				if ( camera.isArrayCamera ) {

					for ( const subCamera of camera.cameras ) {

						subCamera._reversedDepth = true;

					}

				}

				projectionMatrixNeedsUpdate = true;

			}

			// WebGPU/WebGL coordinate system

			const coordinateSystem = this.coordinateSystem;

			if ( camera.coordinateSystem !== coordinateSystem ) {

				camera.coordinateSystem = coordinateSystem;

				if ( camera.isArrayCamera ) {

					for ( const subCamera of camera.cameras ) {

						subCamera.coordinateSystem = coordinateSystem;

					}

				}

				projectionMatrixNeedsUpdate = true;

			}

			// camera update

			if ( projectionMatrixNeedsUpdate === true ) {

				camera.updateProjectionMatrix();

				if ( camera.isArrayCamera ) {

					for ( const subCamera of camera.cameras ) {

						subCamera.updateProjectionMatrix();

					}

				}

			}

		}

		if ( camera.parent === null && camera.matrixWorldAutoUpdate === true ) camera.updateMatrixWorld();

		// handle XR

		if ( useXR === true ) {

			if ( xr.cameraAutoUpdate === true ) xr.updateCamera( camera );
			camera = xr.getCamera(); // use XR camera for rendering

		}

		return camera;

	}

	/**
	 * Updates the indirect storage attribute that defines the dispatch size
	 * of the given compute node, if any.
	 *
	 * @private
	 * @param {ComputeNode} computeNode - The compute node.
	 * @param {?(number|Array<number>|IndirectStorageBufferAttribute)} dispatchSize - The dispatch size of the compute call.
	 */
	_updateDispatchSize( computeNode, dispatchSize ) {

		const indirect = dispatchSize !== null ? dispatchSize : computeNode.dispatchSize;

		if ( indirect && indirect.isIndirectStorageBufferAttribute === true ) {

			this._attributes.update( indirect, AttributeType.INDIRECT );

		}

	}

	/**
	 * This method represents the default render object function that manages the render lifecycle
	 * of the object.
	 *
	 * @param {Object3D} object - The 3D object.
	 * @param {Scene} scene - The scene the 3D object belongs to.
	 * @param {Camera} camera - The camera the object should be rendered with.
	 * @param {BufferGeometry} geometry - The object's geometry.
	 * @param {Material} material - The object's material.
	 * @param {?Object} group - Only relevant for objects using multiple materials. This represents a group entry from the respective `BufferGeometry`.
	 * @param {LightsNode} lightsNode - The current lights node.
	 * @param {?ClippingContext} clippingContext - The clipping context.
	 * @param {?string} [passId=null] - An optional ID for identifying the pass.
	 */
	renderObject( object, scene, camera, geometry, material, group, lightsNode, clippingContext = null, passId = null ) {

		let materialOverride = false;
		let materialColorNode;
		let materialDepthNode;
		let materialPositionNode;
		let materialSide;
		let materialDisplacementMap;
		let materialDisplacementScale;
		let materialDisplacementBias;

		const previousSourceMaterial = this._currentSourceMaterial;

		//

		object.onBeforeRender( this, scene, camera, geometry, material, group );

		//

		if ( material.allowOverride === true && scene.overrideMaterial !== null ) {

			this._currentSourceMaterial = material;

			const overrideMaterial = scene.overrideMaterial;

			materialOverride = true;

			// store original nodes
			materialColorNode = ( overrideMaterial.isNodeMaterial ) ? overrideMaterial.colorNode : null;
			materialDepthNode = ( overrideMaterial.isNodeMaterial ) ? overrideMaterial.depthNode : null;
			materialPositionNode = ( overrideMaterial.isNodeMaterial ) ? overrideMaterial.positionNode : null;
			materialSide = scene.overrideMaterial.side;
			materialDisplacementMap = overrideMaterial.displacementMap;
			materialDisplacementScale = overrideMaterial.displacementScale;
			materialDisplacementBias = overrideMaterial.displacementBias;

			if ( material.positionNode && material.positionNode.isNode ) {

				overrideMaterial.positionNode = material.positionNode;

			}

			overrideMaterial._alphaTest = material.alphaTest; // bypass the setter so the version doesn't change
			overrideMaterial.alphaMap = material.alphaMap;
			overrideMaterial.displacementMap = material.displacementMap;
			overrideMaterial.displacementScale = material.displacementScale;
			overrideMaterial.displacementBias = material.displacementBias;
			overrideMaterial.transparent = material.transparent || material.transmission > 0 ||
				( material.transmissionNode && material.transmissionNode.isNode ) ||
				( material.backdropNode && material.backdropNode.isNode );

			if ( overrideMaterial.isShadowPassMaterial ) {

				const { colorNode, depthNode, positionNode } = this._getShadowNodes( material );

				if ( this.shadowMap.type === VSMShadowMap ) {

					overrideMaterial.side = ( material.shadowSide !== null ) ? material.shadowSide : material.side;

				} else {

					overrideMaterial.side = ( material.shadowSide !== null ) ? material.shadowSide : _shadowSide[ material.side ];

				}

				if ( colorNode !== null ) overrideMaterial.colorNode = colorNode;
				if ( depthNode !== null ) overrideMaterial.depthNode = depthNode;
				if ( positionNode !== null ) overrideMaterial.positionNode = positionNode;

			}

			material = overrideMaterial;

		}

		//

		if ( material.transparent === true && material.side === DoubleSide && material.forceSinglePass === false ) {

			material.side = BackSide;
			this._handleObjectFunction( object, material, scene, camera, lightsNode, group, clippingContext, 'backSide' ); // create backSide pass id

			material.side = FrontSide;
			this._handleObjectFunction( object, material, scene, camera, lightsNode, group, clippingContext, passId ); // use default pass id

			material.side = DoubleSide;

		} else {

			this._handleObjectFunction( object, material, scene, camera, lightsNode, group, clippingContext, passId );

		}

		//

		if ( materialOverride ) {

			scene.overrideMaterial.colorNode = materialColorNode;
			scene.overrideMaterial.depthNode = materialDepthNode;
			scene.overrideMaterial.positionNode = materialPositionNode;
			scene.overrideMaterial.side = materialSide;
			scene.overrideMaterial.displacementMap = materialDisplacementMap;
			scene.overrideMaterial.displacementScale = materialDisplacementScale;
			scene.overrideMaterial.displacementBias = materialDisplacementBias;

		}

		this._currentSourceMaterial = previousSourceMaterial;

		//

		object.onAfterRender( this, scene, camera, geometry, material, group );

	}

	/**
	 * Checks if the given compatibility is supported by the selected backend.
	 *
	 * @param {string} name - The compatibility's name.
	 * @return {boolean} Whether the compatibility is supported or not.
	 */
	hasCompatibility( name ) {

		if ( this._initialized === false ) {

			throw new Error( 'THREE.Renderer: .hasCompatibility() called before the backend is initialized. Use "await renderer.init();" before using this method.' );

		}

		return this.backend.hasCompatibility( name );

	}

	/**
	 * This method represents the default `_handleObjectFunction` implementation which creates
	 * a render object from the given data and performs the draw command with the selected backend.
	 *
	 * @private
	 * @param {Object3D} object - The 3D object.
	 * @param {Material} material - The object's material.
	 * @param {Scene} scene - The scene the 3D object belongs to.
	 * @param {Camera} camera - The camera the object should be rendered with.
	 * @param {LightsNode} lightsNode - The current lights node.
	 * @param {?{start: number, count: number}} group - Only relevant for objects using multiple materials. This represents a group entry from the respective `BufferGeometry`.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @param {string} [passId] - An optional ID for identifying the pass.
	 */
	_renderObjectDirect( object, material, scene, camera, lightsNode, group, clippingContext, passId ) {

		const renderObject = this._objects.get( object, material, scene, camera, lightsNode, this._currentRenderContext, clippingContext, passId );
		renderObject.drawRange = object.geometry.drawRange;
		renderObject.group = group;

		if ( this._currentRenderBundle !== null ) {

			const renderBundleData = this.backend.get( this._currentRenderBundle );

			renderBundleData.renderObjects.push( renderObject );

			renderObject.bundle = this._currentRenderBundle.bundleGroup;

		}

		//

		const refreshType = this._nodes.needsRefresh( renderObject );

		if ( refreshType === RenderObjectRefreshType.FULL ) {

			const verifyPending = renderObject._verifyPending;
			const verifySnapshot = verifyPending !== null && verifyPending !== undefined ? this._bindings.verifySnapshot( renderObject ) : null;

			this._nodes.updateBefore( renderObject );

			this._geometries.updateForRender( renderObject );

			this._nodes.updateForRender( renderObject );
			this._bindings.updateForRender( renderObject );

			if ( verifySnapshot !== null ) {

				this._bindings.verifyCompare( renderObject, verifySnapshot, 'refresh' );

				renderObject._verifyPending = null;

			}

		} else if ( refreshType === RenderObjectRefreshType.SHARED ) {

			this._nodes.updateBefore( renderObject );

			this._nodes.updateForRender( renderObject );
			this._bindings.updateSharedForRender( renderObject );

		} else if ( refreshType >= _TRANSFORM_REFRESH && refreshType <= _SHARED_PARTIAL_REFRESH ) {

			// IWSDK perf: only the world matrix / nothing the observer tracks changed (see Bindings.getRefreshPlan()),
			// with or without the shared refresh

			const plan = this._bindings.getRefreshPlan( renderObject );
			const shared = refreshType >= _SHARED_TRANSFORM_REFRESH;

			// updateBefore nodes run before the texture check: they can swap the texture of a texture node
			// (EnvironmentNode/PMREMNode put a new PMREM texture into theirs when the environment changes)

			if ( plan === false || shared === true || plan.updateBefore === true ) this._nodes.updateBefore( renderObject );

			if ( plan === false || this._bindings.planTexturesChanged( plan ) ) {

				this._geometries.updateForRender( renderObject );

				this._nodes.updateForRender( renderObject );
				this._bindings.updateForRender( renderObject );

			} else {

				if ( plan.attributes === null || plan.attributes !== renderObject.attributes ) this._geometries.updateForRender( renderObject );

				if ( shared === true ) {

					this._nodes.updateForRender( renderObject );
					this._bindings.updateSharedForRender( renderObject );

				}

				this._bindings.refreshByPlan( renderObject, plan, refreshType === _TRANSFORM_REFRESH || refreshType === _SHARED_TRANSFORM_REFRESH, shared );

				if ( this.iwsdkPerf.observer === 'verify' ) this._bindings.verifyRefreshByPlan( renderObject );

			}

		}

		this._pipelines.updateForRender( renderObject );

		//

		if ( this._pipelines.isReady( renderObject ) ) {

			this.backend.draw( renderObject, this.info );

			if ( refreshType !== RenderObjectRefreshType.NONE ) this._nodes.updateAfter( renderObject );

		} else if ( this._currentRenderBundle !== null ) {

			this.backend.get( this._currentRenderBundle ).version = - 1;

		}

	}

	/**
	 * A different implementation for `_handleObjectFunction` which only makes sure the object is ready for rendering.
	 * Used in `compileAsync()`.
	 *
	 * @private
	 * @param {Object3D} object - The 3D object.
	 * @param {Material} material - The object's material.
	 * @param {Scene} scene - The scene the 3D object belongs to.
	 * @param {Camera} camera - The camera the object should be rendered with.
	 * @param {LightsNode} lightsNode - The current lights node.
	 * @param {?{start: number, count: number}} group - Only relevant for objects using multiple materials. This represents a group entry from the respective `BufferGeometry`.
	 * @param {ClippingContext} clippingContext - The clipping context.
	 * @param {string} [passId] - An optional ID for identifying the pass.
	 */
	_createObjectPipeline( object, material, scene, camera, lightsNode, group, clippingContext, passId ) {

		// If in async compilation mode, queue the work for sequential execution
		if ( this._compilationPromises !== null ) {

			// Store work items instead of promises - will be processed sequentially.
			// The side is stored since the renderer might have changed it temporarily.
			this._compilationPromises.push( {
				object,
				material,
				side: material.side,
				scene,
				camera,
				lightsNode,
				group,
				clippingContext,
				passId,
				renderContext: this._currentRenderContext,
				precompilationState: {
					...this._precompilationState,
					useFrameBufferTarget: true,
					renderTarget: this.getRenderTarget(),
					mrt: this.getMRT(),
					contextNode: this.contextNode,
					renderContext: this._currentRenderContext
				}
			} );

			return;

		}

		// Sync path
		const renderObject = this._objects.get( object, material, scene, camera, lightsNode, this._currentRenderContext, clippingContext, passId );
		renderObject.drawRange = object.geometry.drawRange;
		renderObject.group = group;

		//

		this._nodes.updateBefore( renderObject );

		this._geometries.updateForRender( renderObject );

		this._nodes.updateForRender( renderObject );
		this._bindings.updateForRender( renderObject );

		this._pipelines.getForRender( renderObject, this._compilationPromises );

		this._nodes.updateAfter( renderObject );

	}

	/**
	 * Callback when the canvas has been resized.
	 *
	 * @private
	 */
	_onCanvasTargetResize() {

		if ( this._initialized ) this.backend.updateSize();

	}

	/**
	 * Callback when a canvas target has been disposed.
	 *
	 * @private
	 * @param {Object} event - The dispose event.
	 */
	_onCanvasTargetDispose( event ) {

		this._destroyCanvasTarget( event.target );

	}

	/**
	 * Frees the GPU resources of the given canvas target.
	 *
	 * @private
	 * @param {CanvasTarget} canvasTarget - The canvas target.
	 */
	_destroyCanvasTarget( canvasTarget ) {

		canvasTarget.removeEventListener( 'dispose', this._onCanvasTargetDispose );

		if ( this._initialized ) this.backend.destroyCanvasTarget( canvasTarget );

	}

	/**
	 * Alias for `compileAsync()`.
	 *
	 * @method
	 * @param {Object3D} scene - The scene or 3D object to precompile.
	 * @param {Camera} camera - The camera that is used to render the scene.
	 * @param {Scene} targetScene - If the first argument is a 3D object, this parameter must represent the scene the 3D object is going to be added.
	 * @param {onProgressCallback} [onProgress] - Executed while the compilation is in progress.
	 * @return {function(Object3D, Camera, ?Scene, ?onProgressCallback): Promise|undefined} A Promise that resolves when the compile has been finished.
	 */
	get compile() {

		return this.compileAsync;

	}

}

/**
 * Animation loop parameter of `renderer.setAnimationLoop()`.
 *
 * @callback onAnimationCallback
 * @param {DOMHighResTimeStamp} time - A timestamp indicating the end time of the previous frame's rendering.
 * @param {XRFrame} [frame] - A reference to the current XR frame. Only relevant when using XR rendering.
 */

export default Renderer;
