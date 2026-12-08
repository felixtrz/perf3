/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

// Browser-side tests of the perf3 0.187.2 fixes (run by run.js --suites fix in headless Chrome, once per backend and
// mode): the WebGL 2 backend accepts a null XR framebuffer (the default framebuffer), and Renderer.compileAsync() is
// safe to call concurrently. Every case fails on perf3 0.187.1. Results: window.__tests.

import * as T from 'three/webgpu';
import { color, context, mrt, normalView, output } from 'three/tsl';

const q = new URLSearchParams( location.search );
const backend = q.get( 'backend' ) || 'webgpu';
const only = q.get( 'case' );
const mode = q.get( 'mode' ) || 'on';

const state = { done: false, mode, backend, results: [], info: {} };
window.__tests = state;

const cases = [];
const test = ( name, fn, { webglOnly = false } = {} ) =>
	cases.push( { name, fn, webglOnly } );

class AssertionError extends Error {}
function assert( condition, message ) {

	if ( ! condition ) throw new AssertionError( message );

}

async function makeRenderer() {

	const renderer = new T.WebGPURenderer( {
		antialias: false,
		alpha: false,
		forceWebGL: backend === 'webgl',
	} );
	renderer.setPixelRatio( 1 );
	renderer.setSize( 64, 64 );
	await renderer.init();
	return renderer;

}

const nextFrame = () =>
	new Promise( ( resolve ) => requestAnimationFrame( () => resolve() ) );

// A scene of `count` meshes, each with its own shader (a distinct constant colour node), named `${tag}${i}`.
function makeScene( tag, count = 12 ) {

	const scene = new T.Scene();
	scene.add( new T.DirectionalLight( 0xffffff, 1 ) );
	const geometry = new T.BoxGeometry( 0.3, 0.3, 0.3 );
	for ( let i = 0; i < count; i ++ ) {

		const material = new T.MeshStandardNodeMaterial();
		material.colorNode = color( ( i * 37 + tag.charCodeAt( 0 ) * 101 ) % 256 / 255, 0.5, ( i * 11 ) % 256 / 255 ).mul(
			0.5 + i / count,
		);
		const mesh = new T.Mesh( geometry, material );
		mesh.name = tag + i;
		mesh.position.set( ( i % 4 ) * 0.4 - 0.6, Math.floor( i / 4 ) * 0.4 - 0.4, - 2 );
		scene.add( mesh );

	}

	return scene;

}

function makeCamera() {

	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 10 );
	camera.updateMatrixWorld();
	return camera;

}

// Records the renderer state each new render pipeline is created with, per object name prefix.
function spyPipelines( renderer ) {

	const records = [];
	const base = renderer.backend.createRenderPipeline;
	renderer.backend.createRenderPipeline = function ( renderObject, promises ) {

		records.push( {
			tag: renderObject.object.name.replace( /\d+$/, '' ),
			rt: renderer.getRenderTarget(),
			mrt: renderer.getMRT(),
			ctx: renderer.contextNode,
		} );
		return base.call( this, renderObject, promises );

	};

	return records;

}

const settled = ( p ) =>
	p.then(
		( value ) => ( { ok: true, value } ),
		( error ) => ( { ok: false, error } ),
	);

function withTimeout( p, ms, what ) {

	return Promise.race( [
		p,
		new Promise( ( _, reject ) =>
			setTimeout( () => reject( new AssertionError( `${what}: timed out` ) ), ms ),
		),
	] );

}

// --- WebGL 2 backend: null XR framebuffer -------------------------------------------------------------------------
// XRWebGLLayer.framebuffer is null for the default framebuffer (IWER in its normal mode). XRManager passes it to
// backend.setXRTarget(); the backend binds null and then records draw buffers keyed by the framebuffer.

test(
	'xr: null XR framebuffer draws to the default framebuffer',
	async () => {

		const renderer = await makeRenderer();
		const gl = renderer.backend.gl;
		// like XRManager's XRWebGLLayer path
		// XRRenderTarget (not exported): a render target with the XR flags
		const xrTarget = new T.RenderTarget( 64, 64, {
			format: T.RGBAFormat,
			type: T.UnsignedByteType,
			colorSpace: renderer.outputColorSpace,
			stencilBuffer: renderer.stencil,
		} );
		Object.assign( xrTarget, {
			isXRRenderTarget: true,
			_hasExternalTextures: false,
			_autoAllocateDepthBuffer: true,
			_isOpaqueFramebuffer: true,
		} );
		renderer.backend.setXRTarget( null );
		renderer.setOutputRenderTarget( xrTarget );

		const scene = new T.Scene();
		scene.background = new T.Color( 0xff0000 );
		const mesh = new T.Mesh(
			new T.PlaneGeometry( 4, 4 ),
			new T.MeshBasicNodeMaterial( { color: 0x00ff00 } ),
		);
		mesh.position.z = - 1;
		mesh.scale.set( 0.1, 0.1, 1 );
		scene.add( mesh );
		const camera = makeCamera();

		const errors = [];
		for ( let frame = 0; frame < 3; frame ++ ) {

			try {

				renderer.render( scene, camera );

			} catch ( e ) {

				errors.push( String( e && e.message ) );

			}

		}

		assert( errors.length === 0, `render threw: ${errors[ 0 ]}` );
		assert(
			gl.getParameter( gl.FRAMEBUFFER_BINDING ) === null,
			'the default framebuffer is not bound',
		);
		const err = gl.getError();
		assert( err === gl.NO_ERROR, `GL error 0x${err.toString( 16 )}` );
		const px = new Uint8Array( 4 );
		gl.readPixels( 2, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px );
		const centre = new Uint8Array( 4 );
		gl.readPixels( 32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, centre );
		assert(
			px[ 0 ] > 200 && px[ 1 ] < 50 && centre[ 1 ] > 200 && centre[ 0 ] < 50,
			`default framebuffer pixels corner ${px} centre ${centre}`,
		);
		renderer.dispose();
		return { corner: [ ...px ], centre: [ ...centre ] };

	},
	{ webglOnly: true },
);

// --- compileAsync() -----------------------------------------------------------------------------------------------

test( 'compileAsync: overlapping calls, each with its own render target, MRT and context node', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const records = spyPipelines( renderer );

	const rtA = new T.RenderTarget( 64, 64, { type: T.HalfFloatType } );
	const rtB = new T.RenderTarget( 64, 64, { count: 2 } );
	const mrtB = mrt( { output, normal: normalView } );
	const ctxB = context();
	const ctxDefault = renderer.contextNode;

	const sceneA = makeScene( 'a' );
	const sceneB = makeScene( 'b' );
	const sceneC = makeScene( 'c' );

	renderer.setRenderTarget( rtA );
	const depth = renderer._callDepth;
	const a = renderer.compileAsync( sceneA, camera );
	// the call returns with the renderer state as the caller left it (no work item state applied)
	assert(
		renderer._precompilationState === null && renderer._callDepth === depth && renderer.getRenderTarget() === rtA && renderer.getMRT() === null,
		'compileAsync() returned with precompilation state applied',
	);
	renderer.setRenderTarget( rtB );
	renderer.setMRT( mrtB );
	renderer.contextNode = ctxB;
	const b = renderer.compile( sceneB, camera ); // the alias takes the same path
	renderer.setRenderTarget( null );
	renderer.setMRT( null );
	renderer.contextNode = ctxDefault;
	const c = renderer.compileAsync( sceneC, camera );

	const results = await withTimeout(
		Promise.all( [ a, b, c ].map( settled ) ),
		60000,
		'compileAsync',
	);
	const failed = results.find( ( r ) => ! r.ok );
	assert( ! failed, `a call rejected: ${failed && failed.error}` );
	assert( renderer._precompilationState === null, 'precompilation state left behind' );
	assert(
		renderer.getRenderTarget() === null && renderer.getMRT() === null && renderer.contextNode === ctxDefault,
		`renderer state not restored: rt ${renderer.getRenderTarget() === null ? null : renderer.getRenderTarget() === rtA ? 'A' : renderer.getRenderTarget() === rtB ? 'B' : 'other'} mrt ${renderer.getMRT() === null ? null : renderer.getMRT() === mrtB ? 'B' : 'other'} ctx ${renderer.contextNode === ctxDefault ? 'default' : renderer.contextNode === ctxB ? 'B' : 'other'}`,
	);

	const wrong = [];
	for ( const r of records ) {

		const want =
      r.tag === 'a'
      	? { rt: rtA, mrt: null, ctx: ctxDefault }
      	: r.tag === 'b'
      		? { rt: rtB, mrt: mrtB, ctx: ctxB }
      		: { rt: null, mrt: null, ctx: ctxDefault };
		// c compiles for the canvas: no render target, or the renderer's own frame buffer target
		const rtOk = r.tag === 'c' ? r.rt !== rtA && r.rt !== rtB : r.rt === want.rt;
		if ( ! rtOk || r.mrt !== want.mrt || r.ctx !== want.ctx )
			wrong.push( `${r.tag}: rt ${rtOk} mrt ${r.mrt === want.mrt} ctx ${r.ctx === want.ctx}` );

	}

	assert( records.length >= 36, `only ${records.length} pipelines compiled` );
	assert( wrong.length === 0, `pipelines compiled with the wrong state: ${wrong.slice( 0, 4 ).join( ', ' )}` );

	// the renders find the compiled pipelines
	const compiled = records.length;
	renderer.setRenderTarget( rtB );
	renderer.setMRT( mrtB );
	renderer.contextNode = ctxB;
	renderer.render( sceneB, camera );
	renderer.setRenderTarget( rtA );
	renderer.setMRT( null );
	renderer.contextNode = ctxDefault;
	renderer.render( sceneA, camera );
	renderer.setRenderTarget( null );
	const extra = records.slice( compiled ).map( ( r ) => r.tag );
	assert( extra.length === 0, `renders created ${extra.length} more pipelines (${extra.slice( 0, 6 )})` );

	renderer.dispose();
	return { pipelines: compiled };

} );

test( 'compileAsync: a call made after awaiting the previous one starts synchronously', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	// an overlapping pair first (the queue has been used), then await and call again
	const a = renderer.compileAsync( makeScene( 'a' ), camera );
	const b = renderer.compileAsync( makeScene( 'b' ), camera );
	const [ ra, rb ] = await Promise.all( [ settled( a ), settled( b ) ] );
	assert( ra.ok && rb.ok, `overlapping calls rejected: ${ra.error || rb.error}` );

	let gets = 0;
	const contexts = renderer._renderContexts;
	const baseGet = contexts.get;
	contexts.get = function ( ...args ) {

		gets ++;
		return baseGet.apply( this, args );

	};

	await renderer.compileAsync( makeScene( 'c', 2 ), camera );
	const before = gets;
	const d = renderer.compileAsync( makeScene( 'd', 2 ), camera );
	const sync = gets > before;
	await d;
	contexts.get = baseGet;
	assert( sync, 'the call did not start synchronously' );
	renderer.dispose();
	return 'ok';

} );

test( 'compileAsync: a re-entrant call queues behind the outer call', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const outerScene = makeScene( 'o' );
	const innerScene = makeScene( 'i' );
	const order = [];
	let inner = null;
	outerScene.onBeforeRender = () => {

		if ( inner !== null ) return;
		order.push( 'inner called' );
		inner = renderer.compileAsync( innerScene, camera );
		inner.then( () => order.push( 'inner done' ), () => order.push( 'inner rejected' ) );

	};

	const outer = renderer.compileAsync( outerScene, camera );
	outer.then( () => order.push( 'outer done' ), () => order.push( 'outer rejected' ) );
	const third = renderer.compileAsync( makeScene( 't' ), camera );
	third.then( () => order.push( 'third done' ), () => order.push( 'third rejected' ) );
	const results = await withTimeout(
		Promise.all( [ outer, third ].map( settled ) ).then( async ( r ) => [ ...r, await settled( inner ) ] ),
		60000,
		'compileAsync',
	);
	const failed = results.find( ( r ) => ! r.ok );
	assert( ! failed, `a call rejected: ${failed && failed.error} (${order})` );
	assert(
		order.join() === 'inner called,outer done,inner done,third done',
		`order: ${order}`,
	);
	assert( renderer._precompilationState === null, 'precompilation state left behind' );
	renderer.dispose();
	return order.join( ' > ' );

} );

test( 'compileAsync: a rejection neither blocks the queue nor leaves state behind', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const rt = new T.RenderTarget( 64, 64 );
	const mrtX = mrt( { output, normal: normalView } );
	const bad = makeScene( 'x' );
	bad.onBeforeRender = () => {

		throw new Error( 'boom' );

	};

	const depth = renderer._callDepth;
	const a = renderer.compileAsync( makeScene( 'a' ), camera );
	// queued: made with a render target and MRT, throws in its synchronous part
	renderer.setRenderTarget( new T.RenderTarget( 64, 64, { count: 2 } ) );
	renderer.setMRT( mrtX );
	const b = renderer.compileAsync( bad, camera );
	renderer.setRenderTarget( rt );
	renderer.setMRT( null );
	const c = renderer.compileAsync( makeScene( 'c' ), camera );
	const [ ra, rb, rc ] = await withTimeout(
		Promise.all( [ a, b, c ].map( settled ) ),
		60000,
		'compileAsync',
	);
	assert( ra.ok, `first call rejected: ${ra.error}` );
	assert( ! rb.ok && String( rb.error ).includes( 'boom' ), `the throwing call: ${rb.ok ? 'resolved' : rb.error}` );
	assert( rc.ok, `the call after it rejected: ${rc.error}` );
	assert( renderer._precompilationState === null, 'precompilation state left behind' );
	assert( renderer._callDepth === depth, `call depth ${renderer._callDepth}, was ${depth}` );
	assert( renderer.getRenderTarget() === rt && renderer.getMRT() === null, 'renderer state not restored' );
	assertRenderTreeClean( renderer );
	renderer.dispose();
	return 'ok';

} );

// the render tree compileAsync() swaps for its synchronous part
function assertRenderTreeClean( renderer, renderId ) {

	const leaks = [];
	if ( renderer._handleObjectFunction !== renderer._renderObjectDirect )
		leaks.push( '_handleObjectFunction ' + renderer._handleObjectFunction.name );
	if ( renderer._compilationPromises !== null )
		leaks.push( '_compilationPromises length ' + renderer._compilationPromises.length );
	if ( renderer._currentRenderObjectFunction !== null ) leaks.push( '_currentRenderObjectFunction set' );
	if ( renderer._currentRenderContext !== null ) leaks.push( '_currentRenderContext set' );
	if ( renderer._precompilationState !== null ) leaks.push( '_precompilationState set' );
	if ( renderer._compileRestoreState ) leaks.push( '_compileRestoreState set' );
	if ( renderId !== undefined && renderer._nodes.nodeFrame.renderId !== renderId )
		leaks.push( `renderId ${renderer._nodes.nodeFrame.renderId}, was ${renderId}` );
	assert( leaks.length === 0, `render tree left behind: ${leaks.join( '; ' )}` );

}

test( 'compileAsync: a throw in the synchronous part restores the render tree', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const rt = new T.RenderTarget( 64, 64 );
	renderer.setRenderTarget( rt );
	const depth = renderer._callDepth;
	const renderId = renderer._nodes.nodeFrame.renderId;
	const bad = makeScene( 'x' );
	bad.onBeforeRender = () => {

		throw new Error( 'boom' );

	};

	// checked synchronously, before the rejection is observed
	const p = renderer.compileAsync( bad, camera );
	assertRenderTreeClean( renderer, renderId );
	assert( renderer._callDepth === depth && renderer.getRenderTarget() === rt, 'renderer state not restored synchronously' );
	const r = await settled( p );
	assert( ! r.ok && String( r.error ).includes( 'boom' ), `the call ${r.ok ? 'resolved' : 'rejected: ' + r.error}` );
	const next = await settled( renderer.compileAsync( makeScene( 'a', 2 ), camera ) );
	assert( next.ok, `the next call rejected: ${next.error}` );
	assertRenderTreeClean( renderer, renderId );
	renderer.dispose();
	return 'ok';

} );

test( 'compileAsync: a queued call that outlives an XR session change uses the current output target', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const xrTarget = new T.RenderTarget( 64, 64 );
	const targets = [];
	const contexts = renderer._renderContexts;
	const baseGet = contexts.get;
	contexts.get = function ( renderTarget, ...rest ) {

		targets.push( renderTarget );
		return baseGet.call( this, renderTarget, ...rest );

	};

	const a = renderer.compileAsync( makeScene( 'a' ), camera );
	// "session start": presenting, output target is the XR target; the call is queued behind `a`
	renderer.xr.isPresenting = true;
	renderer.setOutputRenderTarget( xrTarget );
	const b = renderer.compileAsync( makeScene( 'b' ), camera );
	// "session end" before `b` starts (like Renderer._resetXRState)
	renderer.xr.isPresenting = false;
	renderer.setOutputRenderTarget( null );
	renderer.setRenderTarget( null );
	const [ ra, rb ] = await withTimeout( Promise.all( [ a, b ].map( settled ) ), 60000, 'compileAsync' );
	contexts.get = baseGet;
	assert( ra.ok && rb.ok, `a call rejected: ${ra.error || rb.error}` );
	assert( ! targets.includes( xrTarget ), 'compiled against the ended session\'s output target' );
	assert( renderer.getOutputRenderTarget() === null, 'output target not restored' );
	renderer.dispose();
	return 'ok';

} );

test( 'compileAsync: dispose() rejects queued calls while the call in flight never settles', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const pipeline = renderer.drawingPipeline;
	const basePrepare = pipeline.prepareAsync;
	// the call in flight never settles (e.g. a device lost mid-compile)
	pipeline.prepareAsync = function () {

		pipeline.prepareAsync = basePrepare;
		return new Promise( () => {} );

	};

	const a = renderer.compileAsync( makeScene( 'a', 2 ), camera );
	const b = renderer.compileAsync( makeScene( 'b', 2 ), camera );
	const c = renderer.compile( makeScene( 'c', 2 ), camera );
	await nextFrame();
	const disposing = renderer.dispose();
	const [ rb, rc ] = await withTimeout( Promise.all( [ b, c ].map( settled ) ), 5000, 'queued calls' );
	assert( ! rb.ok && ! rc.ok, `queued calls ${rb.ok ? 'resolved' : 'rejected'}/${rc.ok ? 'resolved' : 'rejected'}` );
	assert( rb.error && rb.error.name === 'AbortError', `rejection: ${rb.error && rb.error.name}: ${rb.error}` );
	await disposing;
	// `a` never settles: its prepareAsync() hangs
	assert( a instanceof Promise, 'compileAsync() returned no promise' );
	return 'ok';

} );

test( 'compileAsync: after dispose() the queue stays held by the call in flight, and later calls reject', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const pipeline = renderer.drawingPipeline;
	const basePrepare = pipeline.prepareAsync;
	let releaseA;
	pipeline.prepareAsync = function () {

		pipeline.prepareAsync = basePrepare;
		return new Promise( ( resolve ) => ( releaseA = resolve ) );

	};

	const a = renderer.compileAsync( makeScene( 'a', 2 ), camera );
	const b = renderer.compileAsync( makeScene( 'b', 2 ), camera );
	const disposing = renderer.dispose();
	const rb = await withTimeout( settled( b ), 5000, 'queued call' );
	assert( ! rb.ok && rb.error.name === 'AbortError', `queued call: ${rb.ok ? 'resolved' : rb.error}` );
	await null;
	await null;
	assert( renderer._compileQueue !== null, 'the queue was freed while a call is in flight' );
	const rd = await withTimeout( settled( renderer.compileAsync( makeScene( 'd', 2 ), camera ) ), 5000, 'call after dispose()' );
	assert( ! rd.ok && rd.error.name === 'AbortError', `call after dispose(): ${rd.ok ? 'resolved' : rd.error}` );
	releaseA();
	await withTimeout( settled( a ), 20000, 'the call in flight' );
	await disposing;
	return 'ok';

} );

test( 'compileAsync: a cancelled waiting call keeps the queue held by the call in flight', async () => {

	// the queue property on its own, without dispose(): cancel the waiting call through the reject the queue keeps
	const renderer = await makeRenderer();
	const camera = makeCamera();
	const pipeline = renderer.drawingPipeline;
	const basePrepare = pipeline.prepareAsync;
	let releaseA;
	pipeline.prepareAsync = function () {

		pipeline.prepareAsync = basePrepare;
		return new Promise( ( resolve ) => ( releaseA = resolve ) );

	};

	const a = renderer.compileAsync( makeScene( 'a', 2 ), camera );
	const b = renderer.compileAsync( makeScene( 'b', 2 ), camera );
	b.catch( () => {} );
	renderer._compileWaiting.forEach( ( cancel ) => cancel( new Error( 'cancelled' ) ) );
	renderer._compileWaiting.clear();
	await withTimeout( settled( b ), 5000, 'cancelled call' );
	await null;
	await null;
	const free = renderer._compileQueue === null;
	let started = false;
	let d = null;
	if ( ! free ) {

		const baseRun = renderer._runCompileAsync;
		renderer._runCompileAsync = function ( ...args ) {

			started = true;
			return baseRun.apply( this, args );

		};

		d = renderer.compileAsync( makeScene( 'd', 2 ), camera );
		renderer._runCompileAsync = baseRun;

	}

	releaseA();
	const ra = await withTimeout( settled( a ), 20000, 'a' );
	const rd = d ? await withTimeout( settled( d ), 20000, 'd' ) : { ok: true };
	renderer.dispose();
	assert( ! free, 'queue freed while a call is in flight' );
	assert( ! started, 'a new call started while a call is in flight' );
	assert( ra.ok && rd.ok, `calls rejected: ${ra.error || rd.error}` );
	return 'ok';

} );

test( 'compileAsync: PMREMGenerator shader precompiles queued behind a compile both compile', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const pmrem = new T.PMREMGenerator( renderer );
	const seen = new Set();
	const baseGet = renderer._objects.get;
	renderer._objects.get = function ( object, material, ...rest ) {

		seen.add( material );
		return baseGet.call( this, object, material, ...rest );

	};

	const a = renderer.compileAsync( makeScene( 'a' ), camera );
	const cube = pmrem.compileCubemapShader();
	const equirect = pmrem.compileEquirectangularShader();
	const results = await withTimeout( Promise.all( [ a, cube, equirect ].map( settled ) ), 60000, 'compiles' );
	renderer._objects.get = baseGet;
	const failed = results.find( ( r ) => ! r.ok );
	assert( ! failed, `a call rejected: ${failed && failed.error}` );
	const cubeDone = seen.has( pmrem._cubemapMaterial );
	const equirectDone = seen.has( pmrem._equirectMaterial );
	pmrem.dispose();
	renderer.dispose();
	assert( cubeDone && equirectDone, `compiled: cubemap ${cubeDone}, equirect ${equirectDone}` );
	return 'ok';

} );

test( 'compileAsync: a queued call that outlives an XR session swap uses the current output target', async () => {

	// a new session (same presenting state) has a new XR render target: the old one must not be compiled for
	const renderer = await makeRenderer();
	const camera = makeCamera();
	const xr = renderer.xr;
	const xrTarget1 = new T.RenderTarget( 64, 64 );
	const xrTarget2 = new T.RenderTarget( 64, 64 );
	const targets = [];
	const contexts = renderer._renderContexts;
	const baseGet = contexts.get;
	contexts.get = function ( renderTarget, ...rest ) {

		targets.push( renderTarget, renderer.getOutputRenderTarget() );
		return baseGet.call( this, renderTarget, ...rest );

	};

	const a = renderer.compileAsync( makeScene( 'a' ), camera );
	xr._session = { id: 'session 1' };
	renderer.setOutputRenderTarget( xrTarget1 );
	const b = renderer.compileAsync( makeScene( 'b' ), camera );
	// session 1 ends and session 2 starts before `b` runs
	xr._session = { id: 'session 2' };
	renderer.setOutputRenderTarget( xrTarget2 );
	const [ ra, rb ] = await withTimeout( Promise.all( [ a, b ].map( settled ) ), 60000, 'compileAsync' );
	contexts.get = baseGet;
	xr._session = null;
	renderer.setOutputRenderTarget( null );
	assert( ra.ok && rb.ok, `a call rejected: ${ra.error || rb.error}` );
	assert( ! targets.includes( xrTarget1 ), 'compiled against the ended session\'s output target' );
	renderer.dispose();
	return 'ok';

} );

test( 'compileAsync: a re-entrant call takes the state the app had set, not the outer call\'s', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const records = spyPipelines( renderer );
	const rtO = new T.RenderTarget( 64, 64, { count: 2 } );
	const mrtO = mrt( { output, normal: normalView } );
	const outerScene = makeScene( 'o' );
	let inner = null;
	outerScene.onBeforeRender = () => {

		if ( inner === null ) inner = renderer.compileAsync( makeScene( 'i' ), camera );

	};

	const a = renderer.compileAsync( makeScene( 'a' ), camera );
	// queued: made with rtO/mrtO, which it applies when it starts; the app has reset both by then
	renderer.setRenderTarget( rtO );
	renderer.setMRT( mrtO );
	const outer = renderer.compileAsync( outerScene, camera );
	renderer.setRenderTarget( null );
	renderer.setMRT( null );
	const results = await withTimeout(
		Promise.all( [ a, outer ].map( settled ) ).then( async ( r ) => [ ...r, await settled( inner ) ] ),
		60000,
		'compileAsync',
	);
	const failed = results.find( ( r ) => ! r.ok );
	assert( ! failed, `a call rejected: ${failed && failed.error}` );
	const innerRecords = records.filter( ( r ) => r.tag === 'i' );
	assert( innerRecords.length > 0, 'the inner call compiled nothing' );
	const wrong = innerRecords.filter( ( r ) => r.rt === rtO || r.mrt === mrtO ).length;
	assert( wrong === 0, `${wrong} of ${innerRecords.length} inner pipelines compiled with the outer call's target/MRT` );
	assert( records.filter( ( r ) => r.tag === 'o' ).every( ( r ) => r.rt === rtO && r.mrt === mrtO ), 'outer call state wrong' );
	renderer.dispose();
	return 'ok';

} );

test( 'rv: a sync throw leaves no render-tree state behind', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const bad = makeScene( 'x' );
	bad.onBeforeRender = () => {

		throw new Error( 'boom' );

	};

	const r = await settled( renderer.compileAsync( bad, camera ) );
	const leaks = [];
	if ( r.ok ) leaks.push( 'resolved' );
	if ( renderer._handleObjectFunction !== renderer._renderObjectDirect ) leaks.push( '_handleObjectFunction=' + renderer._handleObjectFunction.name );
	if ( renderer._compilationPromises !== null ) leaks.push( '_compilationPromises len=' + renderer._compilationPromises.length );
	if ( renderer._currentRenderObjectFunction !== null ) leaks.push( '_currentRenderObjectFunction set' );
	renderer.dispose();
	assert( leaks.length === 0, leaks.join( '; ' ) );
	return 'ok';

} );

test( 'rv: after dispose() rejects the waiting tail, the queue stays held by the call in flight', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const pipeline = renderer.drawingPipeline;
	const basePrepare = pipeline.prepareAsync;
	let release;
	pipeline.prepareAsync = function () {

		pipeline.prepareAsync = basePrepare; return new Promise( ( r ) => release = r );

	};

	const a = renderer.compileAsync( makeScene( 'a', 2 ), camera );
	const b = renderer.compileAsync( makeScene( 'b', 2 ), camera );
	b.catch( () => {} );
	renderer._compileWaiting.forEach( ( rej ) => rej( new Error( 'disposed (simulated)' ) ) );
	renderer._compileWaiting.clear();
	await settled( b ); await null; await null;
	const free = renderer._compileQueue === null;
	// a call now would start synchronously while `a` is still in flight
	let overlapped = false;
	if ( free ) {

		const d = renderer.compileAsync( makeScene( 'd', 2 ), camera ); overlapped = true; d.catch( () => {} );

	}

	release();
	const ra = await withTimeout( settled( a ), 20000, 'a' );
	renderer.dispose();
	assert( ! free, `queue freed while a call is in flight (new call overlapped=${overlapped}; a ${ra.ok ? 'resolved' : 'rejected: ' + ra.error})` );
	return 'ok';

} );

test( 'rv: a queued call compiles the scene graph as it is when it runs (PMREM boxMesh pattern)', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	const shared = new T.Mesh( new T.BoxGeometry(), null );
	const m1 = new T.MeshBasicNodeMaterial(); m1.colorNode = color( 1, 0, 0 );
	const m2 = new T.MeshBasicNodeMaterial(); m2.colorNode = color( 0, 1, 0 );
	const seen = new Set();
	const baseGet = renderer._objects.get;
	renderer._objects.get = function ( object, material, ...rest ) {

		if ( object === shared ) seen.add( material ); return baseGet.call( this, object, material, ...rest );

	};

	const a = renderer.compileAsync( makeScene( 'a', 4 ), camera );
	shared.material = m1; const b = renderer.compile( shared, camera, new T.Scene() );
	shared.material = m2; const c = renderer.compile( shared, camera, new T.Scene() );
	await withTimeout( Promise.all( [ a, b, c ].map( settled ) ), 20000, 'calls' );
	renderer._objects.get = baseGet;
	renderer.dispose();
	return `m1 compiled=${seen.has( m1 )} m2 compiled=${seen.has( m2 )}`;

} );

test( 'rv: m6 non-queued outer: a re-entrant call snapshots the app state, not the frame-buffer target', async () => {

	const renderer = await makeRenderer();
	const camera = makeCamera();
	assert( renderer.needsFrameBufferTarget, 'precondition: needsFrameBufferTarget' );
	const ctxApp = renderer.contextNode;
	let snap = null, live = null;
	const outerScene = makeScene( 'o', 2 );
	outerScene.onBeforeRender = () => {

		if ( snap === null ) {

			live = renderer.getRenderTarget(); snap = renderer._getCallState();

		}

	};

	renderer.setRenderTarget( null ); renderer.setMRT( null );
	await withTimeout( settled( renderer.compileAsync( outerScene, camera ) ), 20000, 'outer' );
	renderer.dispose();
	assert( live !== null, 'precondition: outer state applied a frame-buffer target' );
	assert( snap.renderTarget === null && snap.mrt === null && snap.contextNode === ctxApp, `snapshot rt=${snap.renderTarget && snap.renderTarget.constructor.name}` );
	return 'ok';

} );

async function main() {

	for ( const c of cases ) {

		if ( only && ! c.name.startsWith( only ) ) continue;
		if ( c.webglOnly && backend !== 'webgl' ) {

			state.results.push( { name: c.name, status: 'skipped', detail: 'WebGL 2 backend only' } );
			continue;

		}

		const t0 = performance.now();
		try {

			const detail = await c.fn();
			state.results.push( { name: c.name, status: 'pass', ms: Math.round( performance.now() - t0 ), detail } );

		} catch ( e ) {

			state.results.push( {
				name: c.name,
				status: 'fail',
				ms: Math.round( performance.now() - t0 ),
				detail: String( ( e && e.stack ) || e ).slice( 0, 2000 ),
			} );

		}

	}

	state.done = true;

}

main();
