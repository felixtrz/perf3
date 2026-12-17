// Browser-side tests of perf3's WebGL 2 backend changes (perf3-gl, from IWSDK), run by run.js (`--suites gl`) in
// headless Chrome, once per backend and perf mode: on = every group on, off = the perf3-gl groups off, original =
// every perf3 and perf3-gl group off, verify = perf3's verify mode with every group on, and single-group variants
// (see run.js). Results: window.__tests. Every case that returns `detail.hash` must give the same hash in every mode
// (run.js checks it).

import * as T from 'three/webgpu';
import { color, positionLocal, positionWorld, reference, sin, uniform, uniformArray, vec3 } from 'three/tsl';

const q = new URLSearchParams( location.search );
const backend = q.get( 'backend' ) || 'webgpu';
const only = q.get( 'case' );
const mode = q.get( 'mode' ) || 'on';
// whether the shadowsFirst group is on in this mode (it acts on the WebGL 2 backend only)
const shadowsFirst = mode !== 'off' && mode !== 'original';

const state = { done: false, mode, backend, results: [], info: {} };
window.__tests = state;

const cases = [];
const test = ( name, fn, { webglOnly = false } = {} ) =>
	cases.push( { name, fn, webglOnly } );

class AssertionError extends Error {}
function assert( condition, message ) {

	if ( ! condition ) throw new AssertionError( message );

}

async function makeRenderer( parameters = {} ) {

	const renderer = new T.WebGPURenderer( {
		antialias: false,
		alpha: false,
		forceWebGL: backend === 'webgl',
		...parameters,
	} );
	renderer.setPixelRatio( 1 );
	renderer.setSize( 64, 64 );
	renderer.shadowMap.enabled = true;
	await renderer.init();
	return renderer;

}

function verifyStats( renderer ) {

	if ( mode !== 'verify' ) return null;
	const stats = renderer.iwsdkPerf?.verifyStats;
	assert(
		stats !== null && stats !== undefined,
		'verify mode recorded no checks',
	);
	assert(
		stats.missed === 0,
		`fast change detection missed ${stats.missed} refreshes: ${JSON.stringify( stats.misses.slice( 0, 5 ) )}`,
	);
	return { checks: stats.checks };

}

// One browser frame: the renderer's animation loop advances the node frame (frameId) on every animation frame, and a
// shadow map renders at most once per frame and camera; renders without a frame in between would share one.
const nextFrame = () =>
	new Promise( ( resolve ) => requestAnimationFrame( () => resolve() ) );

function hashPixels( pixels, hash = 2166136261 ) {

	for ( let i = 0; i < pixels.length; i ++ )
		hash = Math.imul( hash ^ pixels[ i ], 16777619 ) >>> 0;
	return hash;

}

// The canvas as it is right after render() (same task), read through a 2D canvas.
const _readCanvas = document.createElement( 'canvas' );
function readCanvas( renderer ) {

	const src = renderer.domElement;
	_readCanvas.width = src.width;
	_readCanvas.height = src.height;
	const ctx = _readCanvas.getContext( '2d', { willReadFrequently: true } );
	ctx.drawImage( src, 0, 0 );
	return ctx.getImageData( 0, 0, src.width, src.height ).data;

}

// Counts shadow map renders (ShadowNode.updateShadow, also PointShadowNode's) while `fn` runs.
async function countShadowUpdates( fn ) {

	const proto = T.ShadowNode.prototype;
	const original = proto.updateShadow;
	let count = 0;
	proto.updateShadow = function ( frame ) {

		count ++;
		return original.call( this, frame );

	};

	try {

		await fn();

	} finally {

		proto.updateShadow = original;

	}

	return count;

}

// A shadowed scene whose first draw is not a shadow receiver: a back wall (renderOrder -1, no receiveShadow, drawn
// first), a receiving floor, casters (one also receives), a directional light (or a point light) casting shadows,
// and an unlit node-material quad in front of everything that does not receive.
function shadowScene( { point = false, transparentReceiver = false } = {} ) {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x202830 );
	scene.add( new T.AmbientLight( 0xffffff, 0.3 ) );
	let light;
	if ( point ) {

		light = new T.PointLight( 0xffffff, 40, 30, 1.5 );
		light.position.set( 0.5, 3, - 2 );

	} else {

		light = new T.DirectionalLight( 0xffffff, 2 );
		light.position.set( 2, 4, 1 );
		light.target.position.set( 0, 0, - 3 );
		scene.add( light.target );
		light.shadow.camera.left = - 4;
		light.shadow.camera.right = 4;
		light.shadow.camera.top = 4;
		light.shadow.camera.bottom = - 4;

	}

	light.castShadow = true;
	light.shadow.mapSize.set( 256, 256 );
	scene.add( light );

	const wall = new T.Mesh(
		new T.PlaneGeometry( 20, 20 ),
		new T.MeshStandardNodeMaterial( { color: 0x8090a0 } ),
	);
	wall.position.z = - 8;
	wall.renderOrder = - 1;
	scene.add( wall );

	const floor = new T.Mesh(
		new T.PlaneGeometry( 10, 10 ),
		new T.MeshStandardMaterial( { color: 0xc0c0c0 } ),
	);
	floor.rotation.x = - Math.PI / 2;
	floor.position.y = - 1;
	floor.receiveShadow = true;
	scene.add( floor );

	const casterMaterial = new T.MeshStandardNodeMaterial();
	casterMaterial.colorNode = color( 0xd06030 ).mul(
		sin( positionWorld.y.mul( 4 ) ).mul( 0.25 ).add( 0.75 ),
	);
	const casters = [];
	for ( let i = 0; i < 3; i ++ ) {

		const box = new T.Mesh( new T.BoxGeometry( 0.6, 0.6, 0.6 ), casterMaterial );
		box.position.set( - 1 + i, - 0.4 + i * 0.3, - 3 - i * 0.4 );
		box.castShadow = true;
		box.receiveShadow = i === 1;
		scene.add( box );
		casters.push( box );

	}

	if ( transparentReceiver ) {

		const glass = new T.Mesh(
			new T.PlaneGeometry( 1.5, 1.5 ),
			new T.MeshStandardMaterial( {
				color: 0x40a0ff,
				transparent: true,
				opacity: 0.6,
				side: T.DoubleSide,
			} ),
		);
		glass.position.set( 0.3, - 0.5, - 2.2 );
		glass.receiveShadow = true;
		scene.add( glass );

	}

	const badge = new T.Mesh(
		new T.PlaneGeometry( 0.4, 0.4 ),
		new T.MeshBasicNodeMaterial( { color: 0x30ff60 } ),
	);
	badge.position.set( - 1.2, 1, - 2.5 );
	scene.add( badge );

	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 50 );
	camera.position.set( 0, 0.5, 1 );
	camera.lookAt( 0, - 0.5, - 3 );
	return { scene, camera, light, floor, casters, wall, badge };

}

function step( ctx, frame ) {

	ctx.casters[ 0 ].position.x = - 1 + 0.2 * Math.sin( frame * 0.7 );
	ctx.casters[ 2 ].rotation.y = frame * 0.3;

}

// WebGL call log of one render: framebuffer binds, clears and draws; draws inside ShadowNode.renderShadow() are
// marked as shadow draws.
function glLog( renderer ) {

	const gl = renderer.backend.gl;
	const log = [];
	const restore = [];
	let inShadow = 0;
	for ( const proto of [ T.ShadowNode.prototype, T.PointShadowNode.prototype ] ) {

		if ( ! Object.prototype.hasOwnProperty.call( proto, 'renderShadow' ) ) continue;
		const renderShadow = proto.renderShadow;
		proto.renderShadow = function ( frame ) {

			inShadow ++;
			try {

				return renderShadow.call( this, frame );

			} finally {

				inShadow --;

			}

		};

		restore.push( () => {

			proto.renderShadow = renderShadow;

		} );

	}

	const wrap = ( name, fn ) => {

		const orig = gl[ name ];
		gl[ name ] = function ( ...args ) {

			fn( args );
			return orig.apply( this, args );

		};

		restore.push( () => {

			gl[ name ] = orig;

		} );

	};

	// the backend's state cache skips binding a framebuffer that is still bound from the last frame
	let current = gl.getParameter( gl.DRAW_FRAMEBUFFER_BINDING );
	wrap( 'bindFramebuffer', ( [ target, fb ] ) => {

		if ( target === gl.FRAMEBUFFER || target === gl.DRAW_FRAMEBUFFER ) {

			current = fb;
			log.push( { op: 'bind', fb } );

		}

	} );
	for ( const name of [ 'clear', 'clearBufferfv', 'clearBufferfi', 'clearBufferiv' ] )
		wrap( name, () => log.push( { op: 'clear', fb: current } ) );
	for ( const name of [
		'drawArrays',
		'drawElements',
		'drawArraysInstanced',
		'drawElementsInstanced',
	] )
		wrap( name, () => log.push( { op: 'draw', fb: current, shadow: inShadow > 0 } ) );
	return {
		log,
		stop: () => restore.forEach( ( f ) => f() ),
	};

}

// Passes of a call log: runs of draws per framebuffer (shadow draws apart); a framebuffer drawn in two runs was split
// by a nested pass.
function passes( log ) {

	const runs = [];
	for ( const e of log ) {

		if ( e.op !== 'draw' ) continue;
		const last = runs[ runs.length - 1 ];
		if ( last && last.fb === e.fb && last.shadow === e.shadow ) last.draws ++;
		else runs.push( { fb: e.fb, shadow: e.shadow, draws: 1 } );

	}

	return runs;

}

const runLabel = ( runs, sceneFb ) =>
	runs
		.map(
			( r ) =>
				( r.shadow ? 'shadow' : r.fb === sceneFb ? 'scene' : 'other' ) +
        ':' +
        r.draws,
		)
		.join( ' ' );

// ------------------------------------------------------------------------------------------------------------------

async function orderCase( target, options = {} ) {

	const renderer = await makeRenderer();
	const ctx = shadowScene( options );
	const rt =
    target === 'canvas'
    	? null
    	: new T.RenderTarget( 64, 64, {
    		samples: target === 'msaa' ? 4 : 0,
    		depthBuffer: true,
    	} );
	renderer.setRenderTarget( rt );
	for ( let f = 0; f < 3; f ++ ) {

		await nextFrame();
		step( ctx, f );
		renderer.render( ctx.scene, ctx.camera );

	}

	await nextFrame();
	step( ctx, 3 );
	const spy = glLog( renderer );
	renderer.render( ctx.scene, ctx.camera );
	spy.stop();
	const runs = passes( spy.log );
	const shadowRuns = runs.filter( ( r ) => r.shadow );
	assert( shadowRuns.length > 0, 'no shadow pass drawn' );
	// the scene pass: the framebuffer with the most non-shadow draws (into the canvas, three draws the scene into a
	// framebuffer target and then an output pass into the canvas)
	const totals = new Map();
	for ( const r of runs )
		if ( ! r.shadow ) totals.set( r.fb, ( totals.get( r.fb ) || 0 ) + r.draws );
	const sceneFb = [ ...totals.entries() ].sort( ( a, b ) => b[ 1 ] - a[ 1 ] )[ 0 ][ 0 ];
	const sceneRuns = runs.filter( ( r ) => ! r.shadow && r.fb === sceneFb );
	const firstScene = runs.findIndex( ( r ) => ! r.shadow && r.fb === sceneFb );
	const lastShadow = runs.length - 1 - [ ...runs ].reverse().findIndex( ( r ) => r.shadow );
	const label = runLabel( runs, sceneFb );
	if ( shadowsFirst ) {

		assert( sceneRuns.length === 1, `scene pass split: ${label}` );
		assert( lastShadow < firstScene, `shadow pass drawn after the scene pass began: ${label}` );
		const binds = spy.log.filter( ( e ) => e.op === 'bind' && e.fb === sceneFb ).length;
		assert( binds <= 2, `scene framebuffer bound ${binds} times: ${label}` );

	} else {

		// the nested path: the shadow pass runs from the first receiver's draw, after the wall
		assert(
			sceneRuns.length === 2 && firstScene < lastShadow,
			`expected the nested shadow pass to split the scene pass: ${label}`,
		);

	}

	rt?.dispose();
	renderer.dispose();
	return { runs: label };

}

test( 'order: shadow pass before the canvas pass', () => orderCase( 'canvas' ), {
	webglOnly: true,
} );
test( 'order: shadow pass before a render target pass', () => orderCase( 'rt' ), {
	webglOnly: true,
} );
test(
	'order: shadow pass before a multisampled render target pass',
	() => orderCase( 'msaa' ),
	{ webglOnly: true },
);
test(
	'order: point light shadow (6 faces) before the pass',
	() => orderCase( 'rt', { point: true } ),
	{ webglOnly: true },
);
test(
	'order: transparent double-sided receiver',
	() => orderCase( 'rt', { transparentReceiver: true } ),
	{ webglOnly: true },
);

// Pixels: frames of an animated shadowed scene into the canvas, a render target and a multisampled render target.
async function pixelsCase( target, options = {} ) {

	const renderer = await makeRenderer();
	const ctx = shadowScene( options );
	const rt =
    target === 'canvas'
    	? null
    	: new T.RenderTarget( 64, 64, {
    		samples: target === 'msaa' ? 4 : 0,
    		depthBuffer: true,
    	} );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	let lit = 0;
	for ( let f = 0; f < 6; f ++ ) {

		await nextFrame();
		step( ctx, f );
		renderer.render( ctx.scene, ctx.camera );
		const pixels =
      rt === null
      	? readCanvas( renderer )
      	: await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 );
		hash = hashPixels( pixels, hash );
		for ( let i = 0; i < pixels.length; i += 4 )
			if ( pixels[ i ] | pixels[ i + 1 ] | pixels[ i + 2 ] ) lit ++;

	}

	assert( lit > 0, 'black image' );
	const verify = verifyStats( renderer );
	rt?.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

}

test( 'pixels: shadows into the canvas', () => pixelsCase( 'canvas' ) );
test( 'pixels: shadows into a render target', () => pixelsCase( 'rt' ) );
test( 'pixels: shadows into a multisampled render target', () =>
	pixelsCase( 'msaa' ),
);
test( 'pixels: point light shadows', () => pixelsCase( 'rt', { point: true } ) );
test( 'pixels: transparent double-sided receiver', () =>
	pixelsCase( 'rt', { transparentReceiver: true } ),
);

// The first render of a scene (no render objects yet) keeps the nested path and renders the same.
test( 'pixels: first render', async () => {

	const renderer = await makeRenderer();
	const ctx = shadowScene();
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let count = 0;
	await nextFrame();
	const updates = await countShadowUpdates( async () => {

		renderer.render( ctx.scene, ctx.camera );

	} );
	count += updates;
	const pixels = await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 );
	rt.dispose();
	renderer.dispose();
	assert( count === 1, `first render: ${count} shadow updates` );
	return { hash: hashPixels( pixels ).toString( 16 ) };

} );

// Shadow map updates: the same renders of the shadow map in every mode (autoUpdate, needsUpdate, receivers out of
// drawn, a light that stops and starts casting shadows), and the same pixels.
test( 'shadow updates: autoUpdate, needsUpdate, no receiver drawn, castShadow', async () => {

	const renderer = await makeRenderer();
	const ctx = shadowScene();
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	const counts = [];
	let hash = 2166136261;
	let frame = 0;
	const render = async ( n = 1 ) => {

		const c = await countShadowUpdates( async () => {

			for ( let i = 0; i < n; i ++ ) {

				await nextFrame();
				step( ctx, frame ++ );
				renderer.render( ctx.scene, ctx.camera );

			}

		} );
		counts.push( c );
		hash = hashPixels(
			await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ),
			hash,
		);
		return c;

	};

	const expect = ( label, got, want ) =>
		assert( got === want, `${label}: ${got} shadow updates, expected ${want}` );

	expect( 'warm-up', await render( 3 ), 3 );
	expect( 'autoUpdate, 3 frames', await render( 3 ), 3 );
	ctx.light.shadow.autoUpdate = false;
	expect( 'autoUpdate off', await render( 2 ), 0 );
	ctx.light.shadow.needsUpdate = true;
	expect( 'needsUpdate', await render(), 1 );
	expect( 'after needsUpdate', await render(), 0 );
	// no receiver drawn (hidden): the update waits for a receiver
	ctx.floor.visible = false;
	ctx.casters[ 1 ].visible = false;
	ctx.light.shadow.needsUpdate = true;
	expect( 'needsUpdate, no receiver drawn', await render( 2 ), 0 );
	ctx.floor.visible = true;
	ctx.casters[ 1 ].visible = true;
	expect( 'receivers drawn again', await render(), 1 );
	ctx.light.shadow.autoUpdate = true;
	expect( 'autoUpdate on again', await render( 2 ), 2 );
	ctx.light.castShadow = false;
	expect( 'castShadow off', await render( 2 ), 0 );
	ctx.light.castShadow = true;
	const back = await render( 2 );
	assert( back >= 1 && back <= 2, `castShadow on again: ${back} shadow updates` );
	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ) + ':' + counts.join( ',' ), verify };

} );

// A receiver whose material is swapped: the old render object is still in the chain map for a frame.
test( 'shadow updates: material swap and receiveShadow toggle', async () => {

	const renderer = await makeRenderer();
	const ctx = shadowScene();
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	const counts = [];
	for ( let f = 0; f < 8; f ++ ) {

		if ( f === 3 )
			ctx.floor.material = new T.MeshStandardMaterial( { color: 0x80ff80 } );
		if ( f === 5 ) ctx.floor.receiveShadow = false;
		if ( f === 6 ) ctx.casters[ 1 ].receiveShadow = false;
		if ( f === 7 ) ctx.floor.receiveShadow = true;
		await nextFrame();
		counts.push(
			await countShadowUpdates( async () => {

				step( ctx, f );
				renderer.render( ctx.scene, ctx.camera );

			} ),
		);
		hash = hashPixels(
			await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ),
			hash,
		);

	}

	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ) + ':' + counts.join( ',' ), verify };

} );

// Two scenes (two lights nodes) and a render target pass nested in the canvas pass (onBeforeRender), both shadowed.
test( 'pixels: nested render target pass with shadows', async () => {

	const renderer = await makeRenderer();
	const a = shadowScene();
	const b = shadowScene( { point: true } );
	const inner = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	const outer = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	const screen = new T.Mesh(
		new T.PlaneGeometry( 0.8, 0.8 ),
		new T.MeshBasicMaterial( { map: inner.texture } ),
	);
	screen.position.set( 1, 0.6, - 2 );
	screen.onBeforeRender = ( r ) => {

		const previous = r.getRenderTarget();
		r.setRenderTarget( inner );
		r.render( b.scene, b.camera );
		r.setRenderTarget( previous );

	};

	a.scene.add( screen );
	renderer.setRenderTarget( outer );
	let hash = 2166136261;
	for ( let f = 0; f < 5; f ++ ) {

		await nextFrame();
		step( a, f );
		step( b, f + 2 );
		renderer.render( a.scene, a.camera );
		hash = hashPixels(
			await renderer.readRenderTargetPixelsAsync( outer, 0, 0, 64, 64 ),
			hash,
		);

	}

	const verify = verifyStats( renderer );
	inner.dispose();
	outer.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// ------------------------------------------------------------------------------------------------------------------
// msrttDepth: multisampled render targets through WEBGL_multisampled_render_to_texture. SwiftShader does not expose the
// extension, so the case installs a stand-in that renders single-sampled but records the sample count of every
// attachment, and checks at every clear and draw that the bound framebuffer's attachments share one sample count (an
// attachment's samples is 0 when attached without the extension): mixed counts make a framebuffer incomplete on a real
// implementation (Quest Browser: GL_INVALID_FRAMEBUFFER_OPERATION on the target's first pass).

function fakeMultisampledRTT( renderer ) {

	const gl = renderer.backend.gl;
	const extensions = renderer.backend.extensions;
	const NAME = 'WEBGL_multisampled_render_to_texture';
	const attachments = new Map(); // WebGLFramebuffer -> Map(attachment -> samples)
	const renderbufferSamples = new Map();
	const bound = { draw: null, renderbuffer: null };
	const problems = [];
	let checks = 0;
	const attach = ( target, attachment, samples ) => {

		const fb = target === gl.READ_FRAMEBUFFER ? null : bound.draw;
		if ( fb === null ) return;
		if ( ! attachments.has( fb ) ) attachments.set( fb, new Map() );
		if ( samples === undefined ) attachments.get( fb ).delete( attachment );
		else attachments.get( fb ).set( attachment, samples );

	};

	const wrap = ( obj, name, before ) => {

		const original = obj[ name ];
		obj[ name ] = function ( ...args ) {

			before( ...args );
			return original.apply( this, args );

		};

	};

	wrap( gl, 'bindFramebuffer', ( target, fb ) => {

		if ( target !== gl.READ_FRAMEBUFFER ) bound.draw = fb;

	} );
	wrap( gl, 'bindRenderbuffer', ( target, rb ) => ( bound.renderbuffer = rb ) );
	wrap( gl, 'renderbufferStorage', () =>
		renderbufferSamples.set( bound.renderbuffer, 0 ),
	);
	wrap( gl, 'renderbufferStorageMultisample', ( target, samples ) =>
		renderbufferSamples.set( bound.renderbuffer, samples ),
	);
	wrap( gl, 'framebufferTexture2D', ( target, attachment, textarget, texture ) =>
		attach( target, attachment, texture ? 0 : undefined ),
	);
	wrap( gl, 'framebufferTextureLayer', ( target, attachment, texture ) =>
		attach( target, attachment, texture ? 0 : undefined ),
	);
	wrap( gl, 'framebufferRenderbuffer', ( target, attachment, rbTarget, rb ) =>
		attach( target, attachment, rb ? ( renderbufferSamples.get( rb ) ?? 0 ) : undefined ),
	);
	const check = ( call ) => () => {

		if ( bound.draw === null ) return;
		checks ++;
		const counts = new Set( attachments.get( bound.draw )?.values() ?? [] );
		if ( counts.size > 1 )
			problems.push(
				`${call}: attachments with sample counts ${[ ...attachments.get( bound.draw ) ].map( ( [ a, s ] ) => `0x${a.toString( 16 )}=${s}` ).join( ', ' )}`,
			);

	};

	for ( const call of [
		'clear',
		'clearBufferfv',
		'clearBufferfi',
		'clearBufferiv',
		'clearBufferuiv',
		'drawArrays',
		'drawElements',
		'drawArraysInstanced',
		'drawElementsInstanced',
	] )
		wrap( gl, call, check( call ) );
	const ext = {
		framebufferTexture2DMultisampleEXT( target, attachment, textarget, texture, level, samples ) {

			gl.framebufferTexture2D( target, attachment, textarget, texture, level );
			attach( target, attachment, texture ? samples : undefined );

		},
		renderbufferStorageMultisampleEXT( target, samples, format, width, height ) {

			gl.renderbufferStorage( target, format, width, height );
			renderbufferSamples.set( bound.renderbuffer, samples );

		},
	};
	extensions.availableExtensions = [ ...extensions.availableExtensions, NAME ];
	extensions.extensions[ NAME ] = ext;
	return { problems, checks: () => checks };

}

test( 'msrttDepth: multisampled render target with a depth texture is complete from its first pass', async () => {

	const renderer = await makeRenderer();
	const rtt = fakeMultisampledRTT( renderer );
	const { scene, camera } = shadowScene();
	renderer.shadowMap.enabled = false;
	// IWSDK's layer fallback target (XRLayerSystem.createRenderTarget) and a plain multisampled target (the renderer
	// adds its depth texture), each new, so the first pass creates its framebuffer.
	const targets = [
		new T.RenderTarget( 64, 64, {
			depthTexture: new T.DepthTexture( 64, 64, T.UnsignedIntType ),
			samples: 4,
			resolveDepthBuffer: false,
		} ),
		new T.RenderTarget( 64, 64, { samples: 4 } ),
		new T.RenderTarget( 64, 64, {
			depthTexture: new T.DepthTexture( 64, 64, T.UnsignedInt248Type, undefined, undefined, undefined, undefined, undefined, undefined, T.DepthStencilFormat ),
			samples: 4,
			stencilBuffer: true,
			resolveDepthBuffer: false,
		} ),
	];
	let hash = 2166136261;
	for ( let f = 0; f < 3; f ++ ) {

		await nextFrame();
		for ( const target of targets ) {

			renderer.setRenderTarget( target );
			renderer.render( scene, camera );
			hash = hashPixels(
				await renderer.readRenderTargetPixelsAsync( target, 0, 0, 64, 64 ),
				hash,
			);

		}

	}

	renderer.setRenderTarget( null );
	assert(
		renderer.backend._useMultisampledExtension( targets[ 0 ] ) === true,
		'the targets do not use the (stand-in) multisampled render-to-texture path',
	);
	assert( rtt.checks() > 0, 'no clear or draw into a render target was checked' );
	assert(
		rtt.problems.length === 0,
		`incomplete framebuffer (mixed sample counts): ${rtt.problems.slice( 0, 4 ).join( ' | ' )}`,
	);
	const glError = renderer.backend.gl.getError();
	assert( glError === 0, `GL error 0x${glError.toString( 16 )}` );
	for ( const target of targets ) target.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), checks: rtt.checks() };

}, { webglOnly: true } );

// ------------------------------------------------------------------------------------------------------------------
// mvLights / mvHemi: per-view light values in multiview on the WebGL 2 backend. SwiftShader has no OVR_multiview2 (no
// multiview pixels headless): the multiview case checks the generated fragment shader; the pixel cases check that
// nothing changes without multiview (canvas, and an array camera drawing per-viewport, which indexes by cameraIndex).

const mvLights = mode !== 'off' && mode !== 'original';

function litScene() {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x202020 );
	const hemi = new T.HemisphereLight( 0xdfe8ff, 0x3a3328, 1.2 );
	hemi.position.set( 0, 4, 0 );
	const dir = new T.DirectionalLight( 0xffffff, 1.6 );
	dir.position.set( 2, 5, 1 );
	dir.target.position.set( 0, 0, - 3 );
	const point = new T.PointLight( 0xff8040, 6, 10 );
	point.position.set( - 1, 1, - 2 );
	const spot = new T.SpotLight( 0x40ff80, 8, 12, 0.6 );
	spot.position.set( 1, 2, 0 );
	spot.target.position.set( 0, 0, - 3 );
	scene.add( hemi, dir, dir.target, point, spot, spot.target );
	const geometry = new T.SphereGeometry( 0.25, 16, 12 );
	const material = new T.MeshStandardMaterial( { color: 0xffffff, roughness: 0.45, metalness: 0.05 } );
	const mesh = new T.InstancedMesh( geometry, material, 25 );
	const m = new T.Matrix4();
	const c = new T.Color();
	for ( let i = 0; i < 25; i ++ ) {

		m.makeTranslation( ( i % 5 ) - 2, Math.floor( i / 5 ) - 2, - 4 - ( i % 3 ) * 0.5 );
		mesh.setMatrixAt( i, m );
		mesh.setColorAt( i, c.setHSL( i / 25, 0.6, 0.55 ) );

	}

	scene.add( mesh );
	return { scene, mesh };

}

function stereoCamera( { multiview, canted = true } ) {

	const left = new T.PerspectiveCamera( 70, 1, 0.1, 100 );
	const right = new T.PerspectiveCamera( 70, 1, 0.1, 100 );
	left.position.set( - 0.032, 0, 0 );
	right.position.set( 0.032, 0, 0 );
	if ( canted ) right.rotation.y = 0.05; // the views' rotations differ
	left.viewport = new T.Vector4( 0, 0, 32, 64 );
	right.viewport = new T.Vector4( 32, 0, 32, 64 );
	const camera = new T.ArrayCamera( [ left, right ] );
	camera.isMultiViewCamera = multiview;
	for ( const cam of [ camera, left, right ] ) cam.updateMatrixWorld( true );
	left.updateProjectionMatrix();
	right.updateProjectionMatrix();
	camera.projectionMatrix.copy( left.projectionMatrix );
	return camera;

}

async function multiviewFragmentShader( { canted } ) {

	const renderer = await makeRenderer();
	// the multiview program cannot compile here (no OVR_multiview2): only its source is checked
	renderer.debug.checkShaderErrors = false;
	const { scene, mesh } = litScene();
	const camera = stereoCamera( { multiview: true, canted } );
	const target = new T.RenderTarget( 64, 64, { multiview: true, depth: 2 } );
	renderer.setRenderTarget( target );
	let shaders;
	try {

		shaders = await renderer.debug.getShaderAsync( scene, camera, mesh );

	} finally {

		renderer.setRenderTarget( null );

	}

	const fs = shaders.fragmentShader;
	target.dispose();
	renderer.dispose();
	assert( fs.includes( 'GL_OVR_multiview2' ), 'not a multiview fragment shader' );
	return {
		// view-indexed matrices, per-view selects, any use of the view id
		indexed: ( fs.match( /\[ uint\( gl_ViewID_OVR \) \]/g ) || [] ).length,
		selects: ( fs.match( /bvec3\( \( uint\( gl_ViewID_OVR \) == 0u \) \)/g ) || [] ).length,
		viewId: ( fs.match( /gl_ViewID_OVR/g ) || [] ).length,
	};

}

test( 'mvLights: multiview fragment shader, parallel views', async () => {

	const r = await multiviewFragmentShader( { canted: false } );
	if ( mvLights ) {

		// directional, spot and hemisphere directions are shared (equal rotations): no view dependence; point and spot
		// positions are selected per view
		assert( r.indexed === 0, `${r.indexed} view-indexed matrices in the fragment shader` );
		assert( r.selects === 2, `${r.selects} per-view selects (want 2: point + spot position)` );
		assert( r.viewId === 2, `${r.viewId} uses of gl_ViewID_OVR (want 2)` );

	} else {

		assert( r.indexed === 5, `${r.indexed} view-indexed matrices with the groups off (want 5)` );
		assert( r.selects === 0, `${r.selects} per-view selects with the groups off` );

	}

	return r;

}, { webglOnly: true } );

test( 'mvLights: multiview fragment shader, canted views', async () => {

	const r = await multiviewFragmentShader( { canted: true } );
	if ( mvLights ) {

		// every light value selected per view: directional, spot direction and position, point position, hemisphere
		assert( r.indexed === 0, `${r.indexed} view-indexed matrices in the fragment shader` );
		assert( r.selects === 5, `${r.selects} per-view selects (want 5)` );

	} else {

		assert( r.indexed === 5, `${r.indexed} view-indexed matrices with the groups off (want 5)` );
		assert( r.selects === 0, `${r.selects} per-view selects with the groups off` );

	}

	return r;

}, { webglOnly: true } );

async function litPixels( arrayCamera ) {

	const renderer = await makeRenderer();
	const { scene } = litScene();
	const camera = arrayCamera ? stereoCamera( { multiview: false } ) : new T.PerspectiveCamera( 70, 1, 0.1, 100 );
	renderer.render( scene, camera );
	await nextFrame();
	renderer.render( scene, camera );
	const hash = hashPixels( readCanvas( renderer ) );
	renderer.dispose();
	return { hash: hash.toString( 16 ) };

}

test( 'mvLights: lit instanced scene without multiview, same pixels', () => litPixels( false ) );
test( 'mvLights: lit scene through a per-viewport array camera, same pixels', () => litPixels( true ) );
// gl-cpu: uniform arena (glArena) and per-draw caches (glDraw). Every case reads pixels back every frame; the hashes
// must match across modes (arena eager / lazy promotion / off, both upload paths, glDraw off, every group off).

// Counts WebGL 2 calls by name while `fn` runs (WebGL 2 backend only).
async function countGLCalls( renderer, names, fn ) {

	const gl = renderer.backend.gl;
	const counts = Object.fromEntries( names.map( ( n ) => [ n, 0 ] ) );
	const saved = {};
	for ( const n of names ) {

		saved[ n ] = gl[ n ];
		gl[ n ] = function ( ...args ) {

			counts[ n ] ++;
			return saved[ n ].apply( this, args );

		};

	}

	try {

		await fn();

	} finally {

		for ( const n of names ) delete gl[ n ];

	}

	return counts;

}

// A grid of boxes with a material per box (own material uniform groups); `move(f)` moves and recolors some of them.
function gridScene( n, { nodeColor = false } = {} ) {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x101418 );
	scene.add( new T.AmbientLight( 0xffffff, 0.4 ) );
	const light = new T.DirectionalLight( 0xffffff, 2 );
	light.position.set( 1, 2, 3 );
	scene.add( light );
	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	camera.position.set( 0, 0, 12 );
	const geometry = new T.BoxGeometry( 0.5, 0.5, 0.5 );
	const meshes = [];
	const side = Math.ceil( Math.sqrt( n ) );
	for ( let i = 0; i < n; i ++ ) {

		let material;
		if ( nodeColor ) {

			material = new T.MeshStandardNodeMaterial();
			material.userData.c = uniform( new T.Color().setHSL( i / n, 0.7, 0.5 ) );
			material.colorNode = material.userData.c;

		} else {

			material = new T.MeshStandardMaterial( {
				color: new T.Color().setHSL( i / n, 0.7, 0.5 ),
			} );

		}

		const mesh = new T.Mesh( geometry, material );
		mesh.position.set(
			( ( i % side ) / side - 0.5 ) * 14,
			( Math.floor( i / side ) / side - 0.5 ) * 14,
			0,
		);
		scene.add( mesh );
		meshes.push( mesh );

	}

	const move = ( f, every = 3 ) => {

		for ( let i = f % every; i < n; i += every ) {

			const m = meshes[ i ];
			m.rotation.set( f * 0.3 + i, f * 0.2, 0 );
			m.position.z = Math.sin( f + i ) * 0.5;
			if ( i % 7 === 0 ) {

				const c = new T.Color().setHSL( ( ( i + f * 13 ) % n ) / n, 0.8, 0.5 );
				if ( nodeColor ) m.material.userData.c.value.copy( c );
				else m.material.color.copy( c );

			}

		}

	};

	return { scene, camera, meshes, move, geometry };

}

async function readFrame( renderer, rt ) {

	return rt
		? await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 )
		: readCanvas( renderer );

}

// Moving and recoloring objects, static stretches (promotion happens on the third write frame), into the canvas.
for ( const nodeColor of [ false, true ] ) {

	test( `arena: moving objects, exact pixels every frame${nodeColor ? ' (node uniforms)' : ''}`, async () => {

		const renderer = await makeRenderer();
		const g = gridScene( 60, { nodeColor } );
		let hash = 2166136261;
		for ( let f = 0; f < 12; f ++ ) {

			await nextFrame();
			if ( f < 5 || f > 7 ) g.move( f ); // frames 5-7 static
			renderer.render( g.scene, g.camera );
			hash = hashPixels( readCanvas( renderer ), hash );

		}

		const verify = verifyStats( renderer );
		renderer.dispose();
		return { hash: hash.toString( 16 ), verify };

	} );

}

// More uniform groups than one arena chunk holds (several chunks), every object moving.
test( 'arena: 1200 moving objects (several chunks)', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 1200 );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	for ( let f = 0; f < 6; f ++ ) {

		await nextFrame();
		g.move( f, 1 );
		renderer.render( g.scene, g.camera );
		hash = hashPixels( await readFrame( renderer, rt ), hash );

	}

	const chunks = renderer.backend._uniformArena?.chunks.length ?? 0;
	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify, chunks };

} );

// A shared material whose color is changed in every object's onBeforeRender: each draw must see its own value (the
// arena slot read by a recorded draw is written again: the batch is flushed first).
test( 'arena: shared uniform group rewritten between draws', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 24 );
	const shared = new T.MeshBasicNodeMaterial();
	const c = uniform( new T.Color( 1, 0, 0 ) );
	shared.colorNode = c;
	g.meshes.forEach( ( m, i ) => {

		m.material = shared;
		m.onBeforeRender = () => {

			c.value.setHSL( i / 24, 0.9, 0.5 );

		};

	} );
	let hash = 2166136261;
	for ( let f = 0; f < 6; f ++ ) {

		await nextFrame();
		g.move( f, 2 );
		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// GL work in the middle of a batch: a data texture updated and a geometry attribute changed in onBeforeRender of a
// later object, objects added and disposed between frames (slots released and reused), a render target pass nested
// in the canvas pass.
test( 'arena: uploads, nested pass and slot reuse inside a batch', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 40 );
	const data = new Uint8Array( 4 * 4 * 4 );
	const tex = new T.DataTexture( data, 4, 4 );
	tex.needsUpdate = true;
	const quad = new T.Mesh(
		new T.PlaneGeometry( 3, 3 ),
		new T.MeshBasicMaterial( { map: tex } ),
	);
	quad.position.set( 0, 0, 1 );
	quad.renderOrder = 10;
	const inner = new T.RenderTarget( 32, 32, { depthBuffer: true } );
	const screen = new T.Mesh(
		new T.PlaneGeometry( 2, 2 ),
		new T.MeshBasicMaterial( { map: inner.texture } ),
	);
	screen.position.set( - 4, 4, 1 );
	screen.renderOrder = 5;
	const sub = gridScene( 9 );
	let frame = 0;
	quad.onBeforeRender = () => {

		for ( let i = 0; i < data.length; i ++ ) data[ i ] = ( i * 37 + frame * 51 ) & 255;
		tex.needsUpdate = true;
		const pos = g.geometry.attributes.position;
		pos.setX( 0, - 0.25 - 0.05 * ( frame % 3 ) );
		pos.needsUpdate = true;

	};

	screen.onBeforeRender = ( r ) => {

		const previous = r.getRenderTarget();
		sub.move( frame, 1 );
		r.setRenderTarget( inner );
		r.render( sub.scene, sub.camera );
		r.setRenderTarget( previous );

	};

	g.scene.add( quad, screen );
	const extra = [];
	let hash = 2166136261;
	for ( let f = 0; f < 10; f ++ ) {

		frame = f;
		await nextFrame();
		g.move( f, 2 );
		if ( f % 3 === 1 ) {

			for ( const m of extra.splice( 0 ) ) {

				g.scene.remove( m );
				m.material.dispose();

			}

		} else {

			const m = new T.Mesh(
				g.geometry,
				new T.MeshStandardMaterial( { color: new T.Color().setHSL( f / 10, 1, 0.5 ) } ),
			);
			m.position.set( f - 5, - 5, 0.5 );
			g.scene.add( m );
			extra.push( m );

		}

		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const verify = verifyStats( renderer );
	inner.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// The arena's point: no per-object uniform buffer upload for moving objects (WebGL 2): with glArena, one upload per
// arena chunk and batch instead of one bindBuffer() + bufferSubData() per moving object.
test(
	'arena: uniform uploads per frame (WebGL 2)',
	async () => {

		const renderer = await makeRenderer();
		const g = gridScene( 100 );
		for ( let f = 0; f < 4; f ++ ) {

			await nextFrame();
			g.move( f, 1 );
			renderer.render( g.scene, g.camera );

		}

		await nextFrame();
		g.move( 5, 1 );
		renderer.iwsdkPerf.glKick = false; // kicks replay pending draws (one upload per kick)
		const counts = await countGLCalls(
			renderer,
			[ 'bufferSubData', 'bufferData', 'bindBuffer', 'bindBufferBase', 'bindBufferRange', 'drawElements' ],
			() => renderer.render( g.scene, g.camera ),
		);
		const arenaOn = renderer.iwsdkPerf.glArena !== false && mode !== 'original';
		const uploads = counts.bufferSubData + counts.bufferData;
		if ( arenaOn ) assert( uploads <= 4, `arena on: ${uploads} uniform uploads for 100 moving objects` );
		else assert( uploads >= 100, `arena off: expected an upload per moving object, got ${uploads}` );
		renderer.dispose();
		return { counts };

	},
	{ webglOnly: true },
);

// glAlias: a group that moved into the arena writes straight into its slot (its buffer is a view of the chunk) and
// gets its own buffer back when the slot is released; a draw recorded before a rewrite of its slot in the same batch
// keeps the old values (the write flushes the batch first). Pixels match across modes (noArena2: glAlias off).
test(
	'alias: arena groups write into their slots (WebGL 2)',
	async () => {

		const renderer = await makeRenderer();
		const g = gridScene( 30 );
		const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
		let hash = 2166136261;
		for ( let f = 0; f < 6; f ++ ) {

			await nextFrame();
			g.move( f, 1 );
			renderer.render( g.scene, g.camera );
			hash = hashPixels( readCanvas( renderer ), hash );

		}

		const arena = renderer.backend._uniformArena;
		const on = arena !== null && arena !== undefined && renderer.iwsdkPerf.glArena !== false && renderer.iwsdkPerf.glArena !== 'eager' && renderer.iwsdkPerf.glAlias !== false && mode !== 'original';
		const groups = [];
		for ( const ro of renderer._objects._renderObjects ) {

			if ( ro.object !== g.meshes[ 0 ] ) continue;
			for ( const bg of ro.getBindings() ) for ( const b of bg.bindings ) if ( b.isUniformsGroup === true && b._glArenaSlot !== null && b._glArenaSlot !== undefined ) groups.push( b );

		}

		if ( on ) {

			assert( groups.length > 0, 'alias on: no aliased group for a moving object' );
			for ( const b of groups ) assert( b.buffer.buffer === b._glArenaSlot.chunk.data, 'alias on: buffer is not a view of its slot' );

		} else {

			assert( groups.length === 0, `alias off: ${groups.length} aliased groups` );

		}

		// rewrite a slot that a recorded draw of the open batch reads: the same objects drawn twice in one pass with
		// other matrices in between (the second draw of each object's render object happens in a later render, the
		// first one records; the write in between must flush)
		if ( on ) {

			const b = groups[ 0 ];
			const slot = b._glArenaSlot;
			const backend = renderer.backend;
			const before = backend._drawBatch;
			backend._drawsDeferred = true;
			slot.batch = backend._drawBatch;
			backend._beforeArenaWrite( slot );
			assert( backend._drawBatch === before + 1 && backend._drawsDeferred === false, 'alias: a write to a slot read by the open batch did not flush' );
			backend._beforeArenaWrite( slot );
			assert( backend._drawBatch === before + 1, 'alias: a write to a slot of a flushed batch flushed again' );

		}

		// release: dispose the moving objects' materials (render objects and their groups go), keep rendering
		for ( let i = 0; i < 10; i ++ ) {

			g.scene.remove( g.meshes[ i ] );
			g.meshes[ i ].material.dispose();

		}

		for ( let f = 6; f < 10; f ++ ) {

			await nextFrame();
			g.move( f, 1 );
			renderer.setRenderTarget( f % 2 ? rt : null );
			renderer.render( g.scene, g.camera );
			renderer.setRenderTarget( null );
			hash = hashPixels( f % 2 ? await readFrame( renderer, rt ) : readCanvas( renderer ), hash );

		}

		for ( const b of groups ) assert( b._glArenaSlot === null && ( b._buffer === null || b._buffer.buffer !== arena.chunks[ 0 ].data ), 'alias: a released group still views the arena' );
		// new objects reuse the released slots
		for ( let i = 0; i < 10; i ++ ) {

			const m = new T.Mesh( g.geometry, new T.MeshStandardMaterial( { color: new T.Color().setHSL( i / 10, 1, 0.5 ) } ) );
			m.position.set( i - 5, 5, 0.5 );
			g.scene.add( m );
			g.meshes[ i ] = m;

		}

		for ( let f = 10; f < 16; f ++ ) {

			await nextFrame();
			g.move( f, 1 );
			renderer.render( g.scene, g.camera );
			hash = hashPixels( readCanvas( renderer ), hash );

		}

		const verify = verifyStats( renderer );
		rt.dispose();
		renderer.dispose();
		return { hash: hash.toString( 16 ), verify };

	},
	{ webglOnly: true },
);

// glPacket: the GL objects behind a draw's bindings change (a render target texture resized while it is sampled,
// a texture's image replaced by one of another size, objects added/removed so uniform buffers are created and
// destroyed and groups move into the arena): every frame's pixels match across modes (noArena2: packets off).
test( 'packet: GL objects behind bindings change', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 20 );
	const inner = new T.RenderTarget( 16, 16, { depthBuffer: true } );
	const screen = new T.Mesh( new T.PlaneGeometry( 3, 3 ), new T.MeshBasicMaterial( { map: inner.texture } ) );
	screen.position.set( - 3, 3, 1 );
	const data4 = new Uint8Array( 4 * 4 * 4 ).map( ( _, i ) => ( i * 53 ) & 255 );
	const data8 = new Uint8Array( 8 * 8 * 4 ).map( ( _, i ) => ( i * 29 ) & 255 );
	const tex = new T.DataTexture( data4, 4, 4 );
	tex.needsUpdate = true;
	const quad = new T.Mesh( new T.PlaneGeometry( 3, 3 ), new T.MeshBasicMaterial( { map: tex } ) );
	quad.position.set( 3, 3, 1 );
	g.scene.add( screen, quad );
	const sub = gridScene( 4 );
	const extra = [];
	let hash = 2166136261;
	for ( let f = 0; f < 12; f ++ ) {

		await nextFrame();
		g.move( f, 1 );
		sub.move( f, 1 );
		if ( f === 4 ) inner.setSize( 32, 32 );
		if ( f === 7 ) {

			tex.image = { data: data8, width: 8, height: 8 };
			tex.needsUpdate = true;

		}

		if ( f % 4 === 2 ) {

			for ( const m of extra.splice( 0 ) ) {

				g.scene.remove( m );
				m.material.dispose();

			}

		} else {

			const m = new T.Mesh( g.geometry, new T.MeshStandardMaterial( { color: new T.Color().setHSL( f / 12, 1, 0.5 ) } ) );
			m.position.set( f - 6, - 4, 0.5 );
			g.scene.add( m );
			extra.push( m );

		}

		for ( const m of extra ) m.rotation.y = f * 0.4;
		renderer.setRenderTarget( inner );
		renderer.render( sub.scene, sub.camera );
		renderer.setRenderTarget( null );
		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const verify = verifyStats( renderer );
	inner.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// glPlanShare / glDirect: render objects of one node builder state share their refresh plan arrays; moving objects
// in the arena update their slots without update ranges. Pixels of moving, recolored and static objects match across
// modes (the arena cases above too).
test( 'plan: shared plan arrays, direct arena writes', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 40 );
	let hash = 2166136261;
	for ( let f = 0; f < 8; f ++ ) {

		await nextFrame();
		g.move( f, f < 6 ? 1 : 2 );
		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const ros = [ ...renderer._objects._renderObjects ].filter( ( ro ) => ro.geometry === g.geometry && ro._refreshPlan );
	const share = renderer.iwsdkPerf.glPlanShare !== false && mode !== 'original' && ros.length > 1 && ros[ 0 ]._refreshPlan !== false;
	if ( share ) {

		const [ a, b ] = ros;
		assert( a._refreshPlan.nodes === b._refreshPlan.nodes, 'plan share on: update nodes not shared' );
		assert( a._refreshPlan.groups[ 0 ].transformUniforms === b._refreshPlan.groups[ 0 ].transformUniforms, 'plan share on: group uniforms not shared' );
		assert( a._refreshPlan.groups[ 0 ].binding !== b._refreshPlan.groups[ 0 ].binding, 'plan share on: bindings must stay per render object' );

	}

	if ( renderer.backend.isWebGLBackend === true && renderer.iwsdkPerf.glDirect !== false && renderer.iwsdkPerf.glAlias !== false && renderer.iwsdkPerf.glArena !== false && renderer.iwsdkPerf.glArena !== 'eager' && mode !== 'original' ) {

		// a moving object's aliased group keeps no update ranges after a frame
		const ro = ros.find( ( x ) => x.object === g.meshes[ 1 ] );
		const group = ro && ro._refreshPlan && ro._refreshPlan.groups[ 0 ] ? ro._refreshPlan.groups[ 0 ].binding : null;
		assert( group !== null && group._glArenaSlot !== null, 'direct: moving object group not aliased' );
		assert( group.updateRanges.length === 0, `direct: ${group.updateRanges.length} update ranges left` );

	}

	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// glSort: lists sorted from the previous frame's order end up in the order a stable sort of the push order gives
// (moving objects, a multi-material object whose groups tie, transparent objects, objects added and removed).
test( 'sort: render lists match a stable sort of the push order', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 60 );
	const multi = new T.Mesh( new T.BoxGeometry( 1, 1, 1 ), [ 0, 1, 2, 3, 4, 5 ].map( ( i ) => new T.MeshStandardMaterial( { color: new T.Color().setHSL( i / 6, 1, 0.5 ) } ) ) );
	multi.position.set( 0, 0, 2 );
	g.scene.add( multi );
	for ( let i = 0; i < 8; i ++ ) {

		const m = new T.Mesh( g.geometry, new T.MeshBasicMaterial( { color: 0xffffff, transparent: true, opacity: 0.5 } ) );
		m.position.set( i - 4, 2, 1 + ( i % 3 ) );
		g.scene.add( m );

	}

	const painter = ( a, b ) => a.groupOrder !== b.groupOrder ? a.groupOrder - b.groupOrder : a.renderOrder !== b.renderOrder ? a.renderOrder - b.renderOrder : a.z !== b.z ? ( a.z < b.z ? - 1 : a.z > b.z ? 1 : 0 ) : a.id - b.id;
	const reverse = ( a, b ) => a.groupOrder !== b.groupOrder ? a.groupOrder - b.groupOrder : a.renderOrder !== b.renderOrder ? a.renderOrder - b.renderOrder : a.z !== b.z ? b.z - a.z : a.id - b.id;
	let mismatches = 0;
	let hash = 2166136261;
	for ( let f = 0; f < 10; f ++ ) {

		await nextFrame();
		g.move( f, 1 );
		multi.rotation.y = f;
		if ( f === 4 ) g.scene.remove( g.meshes[ 3 ] );
		if ( f === 6 ) g.scene.add( g.meshes[ 3 ] );
		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );
		const list = renderer._renderLists.get( g.scene, g.camera, renderer.lighting );
		for ( const [ name, cmp ] of [[ 'opaque', painter ], [ 'transparent', reverse ]] ) {

			const items = list[ name ];
			const ref = [ ...items ].sort( ( a, b ) => a._order - b._order ).sort( cmp );
			for ( let i = 0; i < items.length; i ++ ) if ( items[ i ] !== ref[ i ] ) {

				mismatches ++; break;

			}

		}

	}

	assert( mismatches === 0, `${mismatches} lists differ from the stable sort of the push order` );
	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// glGroupSkip: material colors, vectors and an Euler changed in place between frames on moving objects whose plan
// refresh skips the object group's version bump (and the material check sees the changes): pixels match across
// modes.
test( 'observer: material colors, vectors and euler changed in place', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 24 );
	const normalMap = new T.DataTexture( new Uint8Array( 4 * 4 * 4 ).map( ( _, i ) => ( i % 4 === 3 ? 255 : 96 + ( ( i * 37 ) & 127 ) ) ), 4, 4 );
	normalMap.needsUpdate = true;
	const env = new T.DataTexture( new Uint8Array( 4 * 4 * 4 ).map( ( _, i ) => ( i * 61 ) & 255 ), 4, 4 );
	env.mapping = T.EquirectangularReflectionMapping;
	env.needsUpdate = true;
	g.meshes.forEach( ( m, i ) => {

		if ( i % 3 === 0 ) m.material.normalMap = normalMap;
		if ( i % 4 === 0 ) m.material.envMap = env;
		m.material.needsUpdate = true;

	} );
	let hash = 2166136261;
	for ( let f = 0; f < 12; f ++ ) {

		await nextFrame();
		g.move( f, 2 );
		const m = g.meshes[ f % 24 ].material;
		if ( f % 4 === 0 ) m.emissive.setRGB( 0.2 * ( f % 3 ), 0.1, 0.05 * f );
		if ( f % 4 === 1 ) m.normalScale.set( 1 + f * 0.1, 1 - f * 0.05 );
		if ( f % 4 === 2 ) m.envMapRotation.set( 0, f * 0.3, 0 );
		if ( f % 4 === 3 ) m.color.setHSL( f / 12, 0.9, 0.5 );
		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// glKick: with a kick every 8 draws (glKick = '0/8'), the backend pads the command stream (uniform4fv() to its pad program) and leaves
// the current program as WebGLState has it; with the group off it never does. Pixels: every case matches across modes
// (mode kick0 kicks every 8 draws everywhere).
test(
	'kick: command stream pads keep the GL state (WebGL 2)',
	async () => {

		const renderer = await makeRenderer();
		const g = gridScene( 100 );
		const on = renderer.iwsdkPerf.glKick !== false;
		if ( on ) renderer.iwsdkPerf.glKick = '0/8';
		for ( let f = 0; f < 3; f ++ ) {

			await nextFrame();
			g.move( f, 1 );
			renderer.render( g.scene, g.camera );

		}

		await nextFrame();
		g.move( 4, 1 );
		let hash = 0;
		const counts = await countGLCalls( renderer, [ 'uniform4fv', 'useProgram', 'drawElements' ], () => {

			renderer.render( g.scene, g.camera );
			hash = hashPixels( readCanvas( renderer ), 0 );

		} );
		const gl = renderer.backend.gl;
		assert( gl.getParameter( gl.CURRENT_PROGRAM ) === renderer.backend.state.currentProgram, 'current program differs from WebGLState' );
		if ( on ) assert( counts.uniform4fv >= Math.floor( counts.drawElements / 8 ) - 1 && counts.uniform4fv > 0, `kick on: ${counts.uniform4fv} pads for ${counts.drawElements} draws` );
		else assert( counts.uniform4fv === 0, `kick off: ${counts.uniform4fv} pads` );
		renderer.dispose();
		return { hash: hash.toString( 16 ) };

	},
	{ webglOnly: true },
);

// glDraw: a VAO kept by a render object must follow buffer changes (attribute replaced, index added, geometry
// swapped, attribute disposed and re-uploaded).
test( 'draw: vertex state follows geometry changes', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 16 );
	const geoA = new T.BoxGeometry( 0.6, 0.6, 0.6 );
	const geoB = new T.SphereGeometry( 0.4, 8, 6 );
	const m = new T.Mesh( geoA, new T.MeshStandardMaterial( { color: 0xffcc00 } ) );
	m.position.set( 0, 0, 2 );
	g.scene.add( m );
	let hash = 2166136261;
	for ( let f = 0; f < 10; f ++ ) {

		await nextFrame();
		if ( f === 2 ) m.geometry = geoB;
		if ( f === 4 ) {

			const p = geoB.attributes.position.clone();
			for ( let i = 0; i < p.count; i ++ ) p.setY( i, p.getY( i ) * 1.5 );
			geoB.setAttribute( 'position', p );

		}

		if ( f === 6 ) {

			geoA.dispose();
			m.geometry = geoA;

		}

		if ( f === 8 ) {

			g.geometry.dispose();
			m.geometry = geoB;

		}

		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// glLookup: geometry checks against the attribute objects in insertion order must see attributes added, removed,
// re-added in another order and replaced by interleaved ones (and an interleaved buffer replaced).
test( 'lookup: geometry attribute set changes', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 9 );
	const geo = new T.BoxGeometry( 0.8, 0.8, 0.8 );
	geo.setAttribute( 'extra', new T.BufferAttribute( new Float32Array( geo.attributes.position.count ), 1 ) );
	const m = new T.Mesh( geo, new T.MeshStandardMaterial( { color: 0x33ccff } ) );
	m.position.set( 0, 0, 2 );
	g.scene.add( m );
	const interleaved = ( scale ) => {

		const src = geo.attributes.position;
		const data = new Float32Array( src.count * 4 );
		for ( let i = 0; i < src.count; i ++ ) data.set( [ src.getX( i ) * scale, src.getY( i ) * scale, src.getZ( i ), 0 ], i * 4 );
		return new T.InterleavedBufferAttribute( new T.InterleavedBuffer( data, 4 ), 3, 0 );

	};

	let hash = 2166136261;
	for ( let f = 0; f < 12; f ++ ) {

		await nextFrame();
		if ( f === 2 ) geo.setAttribute( 'extra2', new T.BufferAttribute( new Float32Array( geo.attributes.position.count ), 1 ) );
		if ( f === 4 ) {

			const n = geo.attributes.normal.clone();
			for ( let i = 0; i < n.count; i ++ ) n.setXYZ( i, - n.getX( i ), n.getY( i ), - n.getZ( i ) );
			geo.deleteAttribute( 'normal' );
			geo.setAttribute( 'normal', n );

		}

		if ( f === 6 ) geo.setAttribute( 'position', interleaved( 1.3 ) );
		if ( f === 8 ) geo.setAttribute( 'position', interleaved( 0.7 ) );
		if ( f === 10 ) geo.deleteAttribute( 'extra' );
		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// glSharedBuffers: an array camera (two views, as in XR) moving every frame, drawn with several materials that all
// read its per-view matrices from uniform arrays; a uniform array of the scene's own changed between draws by
// onBeforeRender (a write the shared buffer does not hold); materials added and disposed between frames.
test( 'shared buffers: array camera moving every frame, many materials', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 30 );
	g.meshes.forEach( ( m, i ) => {

		if ( i % 3 === 1 ) m.material = new T.MeshBasicMaterial( { color: new T.Color().setHSL( i / 30, 0.6, 0.5 ) } );
		if ( i % 3 === 2 ) m.material = new T.MeshPhongMaterial( { color: new T.Color().setHSL( i / 30, 0.9, 0.4 ) } );

	} );
	const tints = uniformArray( [ new T.Color( 1, 0, 0 ), new T.Color( 0, 1, 0 ) ] );
	const tinted = new T.MeshBasicNodeMaterial();
	tinted.colorNode = tints.element( 0 ).mul( 0.5 ).add( tints.element( 1 ).mul( 0.5 ) );
	const tintMeshes = [ 0, 1, 2 ].map( ( k ) => {

		const m = new T.Mesh( g.geometry, tinted );
		m.position.set( k * 2 - 2, 5.5, 1 );
		m.onBeforeRender = () => {

			tints.array[ 0 ].setHSL( k / 3, 1, 0.5 );

		};

		g.scene.add( m );
		return m;

	} );
	const left = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	const right = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	left.viewport = new T.Vector4( 0, 0, 32, 64 );
	right.viewport = new T.Vector4( 32, 0, 32, 64 );
	const camera = new T.ArrayCamera( [ left, right ] );
	camera.position.set( 0, 0, 12 );
	g.scene.add( camera );
	const extra = [];
	let hash = 2166136261;
	for ( let f = 0; f < 8; f ++ ) {

		await nextFrame();
		camera.position.set( Math.sin( f ) * 2, Math.cos( f ), 12 - f * 0.3 );
		camera.lookAt( 0, 0, 0 );
		camera.updateMatrixWorld();
		left.position.set( - 0.3, 0, 0 );
		right.position.set( 0.3, 0, 0 );
		left.updateMatrixWorld();
		right.updateMatrixWorld();
		if ( f % 3 === 0 ) {

			const m = new T.Mesh( g.geometry, new T.MeshLambertMaterial( { color: new T.Color().setHSL( f / 8, 1, 0.5 ) } ) );
			m.position.set( f - 4, - 5.5, 1 );
			g.scene.add( m );
			extra.push( m );

		} else if ( f % 3 === 2 ) {

			const m = extra.shift();
			if ( m ) {

				g.scene.remove( m );
				m.material.dispose();

			}

		}

		renderer.render( g.scene, camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify, tinted: tintMeshes.length };

} );

// glShadowLean: shadow maps of every light type drawn from the lean caster walk give the same pixels as the full
// scene render, through caster/visibility/layer/material/light changes. In modes with the group on (WebGL 2 backend,
// non-VSM, not transmitted) the walk must have run; otherwise it must not. With several lights this also covers two
// fixes: shadowsFirst's node frame per shadow node (the layered caster, frames 1-4) and the observer's per render
// object snapshot of override materials (the cut-out's alphaTest change, frame 7, verify mode). `frames` lists
// per-frame hashes for diagnosis.
const shadowLeanOn = ! [ 'off', 'original', 'noShadowLean' ].includes( mode );

function checkerAlpha( invert = false ) {

	const data = new Uint8Array( 8 * 8 * 4 );
	for ( let i = 0; i < 64; i ++ ) {

		// a checker of opaque squares and alpha ramps: an alphaTest change moves the cut
		const on = ( ( ( i % 8 ) >> 1 ) % 2 === ( ( i >> 3 ) >> 1 ) % 2 ) !== invert;
		data.set( [ 255, 255, 255, on ? 255 : ( i % 8 ) * 36 ], i * 4 );

	}

	const t = new T.DataTexture( data, 8, 8 );
	t.needsUpdate = true;
	return t;

}

function shadowLeanScene( lightTypes ) {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x101820 );
	scene.add( new T.AmbientLight( 0xffffff, 0.25 ) );
	const lights = [];
	for ( const type of lightTypes ) {

		let light;
		if ( type === 'directional' ) {

			light = new T.DirectionalLight( 0xffffff, 1.5 );
			light.position.set( 2, 5, 0 );
			light.target.position.set( 0, 0, - 3 );
			scene.add( light.target );
			Object.assign( light.shadow.camera, { left: - 4, right: 4, top: 4, bottom: - 4 } );
			light.shadow.camera.updateProjectionMatrix();

		} else if ( type === 'spot' ) {

			light = new T.SpotLight( 0xfff0e0, 60, 20, 0.7, 0.3, 1.5 );
			light.position.set( - 2, 4, - 1 );
			light.target.position.set( 0, - 1, - 3 );
			scene.add( light.target );

		} else {

			light = new T.PointLight( 0xe0f0ff, 30, 20, 1.5 );
			light.position.set( 1, 2.5, - 2 );

		}

		light.castShadow = true;
		light.shadow.mapSize.set( 128, 128 );
		scene.add( light );
		lights.push( light );

	}

	const floor = new T.Mesh( new T.PlaneGeometry( 12, 12 ), new T.MeshStandardMaterial( { color: 0xc0c0c0 } ) );
	floor.rotation.x = - Math.PI / 2;
	floor.position.y = - 1;
	floor.receiveShadow = true;
	scene.add( floor );
	const m = {};
	const std = ( c ) => new T.MeshStandardMaterial( { color: c } );
	m.box = new T.Mesh( new T.BoxGeometry( 0.5, 0.5, 0.5 ), std( 0xd06030 ) );
	m.box.position.set( - 1, - 0.5, - 3 );
	m.sphere = new T.Mesh( new T.SphereGeometry( 0.3, 12, 8 ), std( 0x30d060 ) );
	m.sphere.position.set( 0.2, - 0.2, - 2.6 );
	m.sphere.receiveShadow = true;
	// alpha-tested caster: the map's alpha cuts holes into its shadow
	m.cutout = new T.Mesh(
		new T.PlaneGeometry( 1, 1 ),
		new T.MeshStandardMaterial( { color: 0xffffff, map: checkerAlpha(), alphaTest: 0.5, side: T.DoubleSide } ),
	);
	m.cutout.position.set( 1, 0.2, - 3.2 );
	m.cutout.rotation.x = - 1.1;
	// multi-material caster: one group's material invisible
	const multiGeometry = new T.BoxGeometry( 0.6, 0.3, 0.6 );
	const invisible = std( 0x3030ff );
	invisible.visible = false;
	m.multi = new T.Mesh( multiGeometry, [ std( 0xff00ff ), std( 0xffff00 ), invisible, std( 0x00ffff ), std( 0xff8080 ), std( 0x80ff80 ) ] );
	m.multi.position.set( - 0.3, 0.4, - 4 );
	// transparent and transmissive double-sided casters
	m.glass = new T.Mesh( new T.BoxGeometry( 0.4, 0.8, 0.1 ), new T.MeshStandardMaterial( { color: 0x80c0ff, transparent: true, opacity: 0.5 } ) );
	m.glass.position.set( 1.4, - 0.4, - 2.4 );
	m.crystal = new T.Mesh(
		new T.IcosahedronGeometry( 0.3 ),
		new T.MeshPhysicalMaterial( { color: 0xffffff, transmission: 1, side: T.DoubleSide, roughness: 0.2 } ),
	);
	m.crystal.position.set( - 1.6, - 0.3, - 2.2 );
	// instanced caster
	m.instanced = new T.InstancedMesh( new T.BoxGeometry( 0.15, 0.15, 0.15 ), std( 0xa0a020 ), 4 );
	for ( let i = 0; i < 4; i ++ ) m.instanced.setMatrixAt( i, new T.Matrix4().makeTranslation( - 0.6 + i * 0.4, - 0.8, - 1.8 ) );
	// LOD with casting levels
	m.lod = new T.LOD();
	const near = new T.Mesh( new T.SphereGeometry( 0.25, 16, 12 ), std( 0xffffff ) );
	const far = new T.Mesh( new T.BoxGeometry( 0.4, 0.4, 0.4 ), std( 0x808080 ) );
	near.castShadow = far.castShadow = true;
	m.lod.addLevel( near, 0 );
	m.lod.addLevel( far, 4 );
	m.lod.position.set( 0.6, 0.9, - 3.6 );
	// in a group, nested: a caster whose parent is hidden later, one on another layer, one outside every shadow frustum
	m.group = new T.Group();
	m.group.position.set( 0, 0, - 3 );
	m.nested = new T.Mesh( new T.ConeGeometry( 0.2, 0.5, 8 ), std( 0xff4040 ) );
	m.nested.position.set( - 0.5, 0.8, 0.5 );
	m.group.add( m.nested );
	m.layered = new T.Mesh( new T.BoxGeometry( 0.3, 0.3, 0.3 ), std( 0x40ff40 ) );
	m.layered.position.set( 0.9, 1.2, - 2.5 );
	m.layered.layers.set( 2 );
	m.outside = new T.Mesh( new T.BoxGeometry( 0.3, 0.3, 0.3 ), std( 0x4040ff ) );
	m.outside.position.set( 30, 0, - 30 );
	// a non-caster in front (must not cast)
	m.noncaster = new T.Mesh( new T.BoxGeometry( 0.4, 0.4, 0.4 ), std( 0xffffff ) );
	m.noncaster.position.set( - 0.2, 0.5, - 2.2 );
	for ( const k of Object.keys( m ) ) {

		m[ k ].name = k;
		if ( k !== 'lod' && k !== 'group' && k !== 'noncaster' ) m[ k ].castShadow = true;
		if ( k !== 'nested' ) scene.add( m[ k ] );

	}

	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 50 );
	camera.position.set( 0, 1, 1.5 );
	camera.lookAt( 0, - 0.6, - 3 );
	camera.layers.enable( 2 );
	return { scene, camera, lights, m };

}

async function shadowLeanCase( lightTypes, { type = null, transmitted = false } = {} ) {

	const renderer = await makeRenderer();
	if ( type !== null ) renderer.shadowMap.type = type;
	renderer.shadowMap.transmitted = transmitted;
	const { scene, camera, lights, m } = shadowLeanScene( lightTypes );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let walks = 0;
	const collect = renderer._shadowLeanCollect;
	if ( collect )
		renderer._shadowLeanCollect = function ( object, ...rest ) {

			if ( object === scene ) walks ++;
			return collect.call( this, object, ...rest );

		};

	let hash = 2166136261;
	const perFrame = [];
	const frames = 14;
	for ( let f = 0; f < frames; f ++ ) {

		await nextFrame();
		m.box.position.x = - 1 + 0.3 * Math.sin( f * 0.9 );
		m.sphere.position.y = - 0.2 + 0.2 * Math.cos( f * 0.7 );
		m.cutout.rotation.z = f * 0.2;
		m.group.rotation.y = f * 0.25;
		camera.position.z = 1.5 + f * 0.4; // LOD level switch
		if ( f === 3 ) m.box.castShadow = false;
		if ( f === 5 ) m.box.castShadow = true;
		if ( f === 4 ) m.group.visible = false;
		if ( f === 6 ) m.group.visible = true;
		if ( f === 5 ) lights[ 0 ].castShadow = false;
		if ( f === 8 ) lights[ 0 ].castShadow = true;
		if ( f === 7 ) m.cutout.material.alphaTest = 0.9;
		if ( f === 7 ) m.layered.layers.set( 0 );
		if ( f === 9 ) {

			for ( const l of lights ) l.shadow.autoUpdate = false;
			m.box.position.y = 0.5; // not drawn into the maps until needsUpdate

		}

		if ( f === 11 ) for ( const l of lights ) l.shadow.needsUpdate = true;
		if ( f === 12 ) {

			for ( const l of lights ) l.shadow.autoUpdate = true;
			m.multi.material[ 2 ].visible = true;
			m.instanced.count = 2;
			scene.remove( m.glass );

		}

		renderer.render( scene, camera );
		const px = await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 );
		hash = hashPixels( px, hash );
		perFrame.push( hashPixels( px ).toString( 16 ).slice( 0, 4 ) );

	}

	const expectLean = shadowLeanOn && backend === 'webgl' && type !== T.VSMShadowMap && ! transmitted;
	assert( expectLean ? walks > 0 : walks === 0, `lean walks ${walks}, expected ${expectLean ? '> 0' : '0'}` );
	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), walks, verify, frames: perFrame.join( ' ' ) };

}

test( 'shadow lean: directional light', () => shadowLeanCase( [ 'directional' ] ) );
test( 'shadow lean: spot light', () => shadowLeanCase( [ 'spot' ] ) );
test( 'shadow lean: point light (cube)', () => shadowLeanCase( [ 'point' ] ) );
test( 'shadow lean: directional + spot + point', () => shadowLeanCase( [ 'directional', 'spot', 'point' ] ) );
test( 'shadow lean: basic shadow map type', () => shadowLeanCase( [ 'directional', 'spot' ], { type: T.BasicShadowMap } ) );
test( 'shadow lean: VSM keeps the full render', () => shadowLeanCase( [ 'directional' ], { type: T.VSMShadowMap } ) );
test( 'shadow lean: transmitted keeps the full render', () => shadowLeanCase( [ 'directional' ], { transmitted: true } ) );

// ------------------------------------------------------------------------------------------------------------------
// glShadowFast: casters of lean shadow renders drawn from fast records (the render object's program and VAO, private
// uniform slots). Every variant, fallback and change below must give the same pixels as the full path (modes
// noShadowFast / noShadowLean / off / original). Shadow bias 0 on one light: the receivers' shadow acne depends on
// every depth value of the map, so a depth difference changes pixels.

const shadowFastOn = ! [ 'off', 'original', 'noShadowFast', 'noShadowLean', 'noDraw', 'noArena2' ].includes( mode );

// an alphaMap (read from the green channel) with the checker's alpha in every channel
function checkerAlphaMap( invert = false ) {

	const t = checkerAlpha( invert );
	const d = t.image.data;
	for ( let i = 0; i < d.length; i += 4 ) d[ i ] = d[ i + 1 ] = d[ i + 2 ] = d[ i + 3 ];
	return t;

}

function shadowFastScene( lightTypes, { layers = false } = {} ) {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x101820 );
	scene.add( new T.AmbientLight( 0xffffff, 0.2 ) );
	const lights = [];
	for ( const type of lightTypes ) {

		let light;
		if ( type === 'directional' ) {

			light = new T.DirectionalLight( 0xffffff, 1.5 );
			light.position.set( 1.5, 5, 0.5 );
			light.target.position.set( 0, 0, - 3 );
			scene.add( light.target );
			Object.assign( light.shadow.camera, { left: - 3, right: 3, top: 3, bottom: - 3, near: 0.5, far: 12 } );
			light.shadow.camera.updateProjectionMatrix();
			light.shadow.bias = 0; // acne: every depth value shows

		} else if ( type === 'spot' ) {

			light = new T.SpotLight( 0xfff0e0, 60, 20, 0.8, 0.3, 1.5 );
			light.position.set( - 2, 4, - 1 );
			light.target.position.set( 0, - 1, - 3 );
			scene.add( light.target );

		} else {

			light = new T.PointLight( 0xe0f0ff, 30, 20, 1.5 );
			light.position.set( 1, 2.5, - 2 );

		}

		light.castShadow = true;
		light.shadow.mapSize.set( 128, 128 );
		scene.add( light );
		lights.push( light );

	}

	const floor = new T.Mesh( new T.PlaneGeometry( 12, 12 ), new T.MeshStandardMaterial( { color: 0xc0c0c0 } ) );
	floor.rotation.x = - Math.PI / 2;
	floor.position.y = - 1;
	floor.receiveShadow = true;
	scene.add( floor );
	const m = {};
	const std = ( c ) => new T.MeshStandardMaterial( { color: c } );
	// plain casters sharing one program (one moves, one is mirrored, one is static), receiving too (self-shadow acne)
	const boxGeometry = new T.BoxGeometry( 0.4, 0.4, 0.4 );
	for ( let i = 0; i < 6; i ++ ) {

		const b = new T.Mesh( boxGeometry, std( 0x806040 + i * 0x101010 ) );
		b.position.set( - 1.6 + i * 0.5, - 0.6 + ( i % 2 ) * 0.3, - 3.5 + ( i % 3 ) * 0.4 );
		b.rotation.set( i * 0.3, i * 0.5, 0 );
		b.receiveShadow = true;
		m[ 'plain' + i ] = b;

	}

	m.plain2.scale.x = - 1; // mirrored: clockwise front faces
	// casters of material types without displacementMap / with other properties (basic, lambert, node basic)
	m.basicCaster = new T.Mesh( boxGeometry, new T.MeshBasicMaterial( { color: 0x808080 } ) );
	m.basicCaster.position.set( 1.8, - 0.7, - 3.0 );
	m.lambertCaster = new T.Mesh( boxGeometry, new T.MeshLambertMaterial( { color: 0x808080 } ) );
	m.lambertCaster.position.set( - 2.0, - 0.7, - 3.4 );
	m.nodeBasicCaster = new T.Mesh( boxGeometry, new T.MeshBasicNodeMaterial( { color: 0x808080 } ) );
	m.nodeBasicCaster.position.set( 0.9, - 0.7, - 1.9 );
	m.sphere = new T.Mesh( new T.SphereGeometry( 0.35, 16, 12 ), std( 0x30d060 ) );
	m.sphere.position.set( 0.2, - 0.3, - 2.4 );
	m.sphere.receiveShadow = true;
	// shadowSide / side variants
	m.backCaster = new T.Mesh( new T.ConeGeometry( 0.25, 0.6, 10 ), new T.MeshStandardMaterial( { color: 0xff8040, shadowSide: T.FrontSide } ) );
	m.backCaster.position.set( - 1.2, - 0.2, - 2.2 );
	m.doubleCaster = new T.Mesh( new T.PlaneGeometry( 0.6, 0.6 ), new T.MeshStandardMaterial( { color: 0x40ff80, side: T.DoubleSide } ) );
	m.doubleCaster.position.set( 1.3, 0, - 2.6 );
	m.doubleCaster.rotation.x = - 0.9;
	// alpha-test (map) and alpha-map cut-outs
	m.cutout = new T.Mesh( new T.PlaneGeometry( 0.9, 0.9 ), new T.MeshStandardMaterial( { map: checkerAlpha(), alphaTest: 0.5, side: T.DoubleSide } ) );
	m.cutout.position.set( 0.9, 0.5, - 3.2 );
	m.cutout.rotation.x = - 1.2;
	m.alphaMapped = new T.Mesh( new T.PlaneGeometry( 0.8, 0.8 ), new T.MeshStandardMaterial( { alphaMap: checkerAlphaMap(), alphaTest: 0.4, side: T.DoubleSide } ) );
	m.alphaMapped.position.set( - 0.6, 0.6, - 2.8 );
	m.alphaMapped.rotation.x = - 1.3;
	// second casters of the cut-out variants (drawn after the first ones: fast once the first refreshed the state)
	m.cutout2 = new T.Mesh( new T.PlaneGeometry( 0.7, 0.7 ), new T.MeshStandardMaterial( { map: checkerAlpha( true ), alphaTest: 0.3, side: T.DoubleSide } ) );
	m.cutout2.position.set( - 1.5, 0.5, - 3.3 );
	m.cutout2.rotation.x = - 1.1;
	m.alphaMapped2 = new T.Mesh( new T.PlaneGeometry( 0.6, 0.6 ), new T.MeshStandardMaterial( { alphaMap: checkerAlphaMap( true ), alphaTest: 0.6, side: T.DoubleSide } ) );
	m.alphaMapped2.position.set( 0.1, 0.7, - 3.0 );
	m.alphaMapped2.rotation.x = - 1.2;
	// instanced: static instances, and instances that move every few frames
	m.instanced = new T.InstancedMesh( new T.BoxGeometry( 0.15, 0.15, 0.15 ), std( 0xa0a020 ), 5 );
	for ( let i = 0; i < 5; i ++ ) m.instanced.setMatrixAt( i, new T.Matrix4().makeTranslation( - 0.8 + i * 0.35, - 0.85, - 1.9 ) );
	m.instancedMoving = new T.InstancedMesh( new T.SphereGeometry( 0.1, 8, 6 ), std( 0x20a0a0 ), 4 );
	// custom shadow nodes: a cast-shadow position node driven by a uniform, a position node, a node material color
	// (a frame-updated uniform in the object group: a frame node of the refresh plan)
	m.liftValue = 0;
	const lift = uniform( 0 ).onFrameUpdate( () => m.liftValue );
	const castPos = new T.MeshStandardNodeMaterial( { color: 0xff40ff } );
	castPos.castShadowPositionNode = positionLocal.add( vec3( 0, lift, 0 ) );
	m.castPos = new T.Mesh( new T.TorusGeometry( 0.2, 0.07, 8, 16 ), castPos );
	m.castPos.position.set( - 0.2, 0.2, - 3.9 );
	const wobble = uniform( 0 );
	m.wobble = wobble;
	const posNode = new T.MeshStandardNodeMaterial( { color: 0x4040ff } );
	posNode.positionNode = positionLocal.mul( vec3( 1, wobble.add( 1 ), 1 ) );
	m.posNode = new T.Mesh( new T.CylinderGeometry( 0.12, 0.12, 0.5, 10 ), posNode );
	m.posNode.position.set( 0.5, - 0.4, - 4.2 );
	// skinned (bones animate), morphed (influence animates)
	{

		const geo = new T.CylinderGeometry( 0.08, 0.08, 0.8, 6, 6 );
		const pos = geo.attributes.position;
		const si = [], sw = [];
		for ( let i = 0; i < pos.count; i ++ ) {

			const y = ( pos.getY( i ) + 0.4 ) / 0.8;
			si.push( 0, 1, 0, 0 );
			sw.push( 1 - y, y, 0, 0 );

		}

		geo.setAttribute( 'skinIndex', new T.Uint16BufferAttribute( si, 4 ) );
		geo.setAttribute( 'skinWeight', new T.Float32BufferAttribute( sw, 4 ) );
		const b0 = new T.Bone(), b1 = new T.Bone();
		b0.position.y = - 0.4;
		b1.position.y = 0.8;
		b0.add( b1 );
		m.skinned = new T.SkinnedMesh( geo, std( 0x00ffff ) );
		m.skinned.add( b0 );
		m.skinned.bind( new T.Skeleton( [ b0, b1 ] ) );
		m.skinned.position.set( 1.6, - 0.4, - 3.6 );
		m.bone = b1;

	}

	{

		const geo = new T.BoxGeometry( 0.3, 0.3, 0.3 );
		geo.morphAttributes.position = [ new T.Float32BufferAttribute( geo.attributes.position.array.map( ( v, i ) => ( i % 3 === 1 ? v * 3 : v ) ), 3 ) ];
		m.morph = new T.Mesh( geo, std( 0xff00ff ) );
		m.morph.updateMorphTargets();
		m.morph.position.set( - 1.8, - 0.5, - 2.6 );

	}

	// fallbacks: multi-material, own onBeforeRender, transparent double-sided, line
	m.multi = new T.Mesh( new T.BoxGeometry( 0.4, 0.25, 0.4 ), [ std( 0xff0000 ), std( 0x00ff00 ), std( 0x0000ff ), std( 0xffff00 ), std( 0xff00ff ), std( 0x00ffff ) ] );
	m.multi.position.set( 0, 0.7, - 3.6 );
	m.callback = new T.Mesh( new T.OctahedronGeometry( 0.2 ), std( 0xffffff ) );
	m.callback.position.set( - 1, 0.4, - 4 );
	m.callbackCalls = 0;
	m.callback.onBeforeRender = () => {

		m.callbackCalls ++;

	};

	m.glass = new T.Mesh( new T.BoxGeometry( 0.3, 0.6, 0.1 ), new T.MeshStandardMaterial( { color: 0x80c0ff, transparent: true, opacity: 0.5, side: T.DoubleSide } ) );
	m.glass.position.set( 1.1, - 0.5, - 2.1 );
	// dynamic geometry: positions rewritten every few frames
	m.dynamic = new T.Mesh( new T.PlaneGeometry( 0.5, 0.5, 2, 2 ), new T.MeshStandardMaterial( { color: 0xffa0a0, side: T.DoubleSide } ) );
	m.dynamic.position.set( 0.3, 0.9, - 2.5 );
	m.dynamic.rotation.x = - 1.4;
	// layer: a caster on layer 3 (the camera sees it, its shadow appears once the shadow camera does)
	m.layered = new T.Mesh( new T.BoxGeometry( 0.3, 0.3, 0.3 ), std( 0x40ff40 ) );
	m.layered.position.set( - 0.4, - 0.1, - 1.8 );
	if ( layers ) m.layered.layers.set( 3 );
	for ( const k of Object.keys( m ) ) {

		if ( ! m[ k ] || ! m[ k ].isObject3D ) continue;
		m[ k ].name = k;
		m[ k ].castShadow = true;
		scene.add( m[ k ] );

	}

	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 50 );
	camera.position.set( 0, 1.2, 0.5 );
	camera.lookAt( 0, - 0.6, - 3 );
	camera.layers.enable( 3 );
	return { scene, camera, lights, m };

}

async function shadowFastCase( lightTypes, { type = null, layers = false, steps = null, frames = 12, noVerify = false } = {} ) {

	const renderer = await makeRenderer();
	if ( type !== null ) renderer.shadowMap.type = type;
	const { scene, camera, lights, m } = shadowFastScene( lightTypes, { layers } );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	if ( q.get( 'sfdebug' ) && renderer.backend.shadowFastDraw ) {

		const draw = renderer.backend.shadowFastDraw;
		const byName = ( renderer.backend.__fastByName = {} );
		renderer.backend.shadowFastDraw = function ( rec, cw ) {

			const n = rec.renderObject.object.name; byName[ n ] = ( byName[ n ] || 0 ) + 1; return draw.call( this, rec, cw );

		};

	}

	let hash = 2166136261;
	const perFrame = [];
	for ( let f = 0; f < frames; f ++ ) {

		await nextFrame();
		m.plain0.position.x = - 1.6 + 0.2 * Math.sin( f * 0.9 );
		m.plain0.rotation.y = f * 0.3;
		m.sphere.position.y = - 0.3 + 0.15 * Math.cos( f * 0.7 );
		m.cutout.rotation.z = f * 0.2;
		m.liftValue = 0.1 * Math.sin( f );
		m.wobble.value = 0.3 * Math.cos( f * 1.3 );
		m.bone.rotation.z = 0.4 * Math.sin( f * 0.8 );
		m.morph.morphTargetInfluences[ 0 ] = 0.5 + 0.5 * Math.sin( f * 0.6 );
		if ( f % 3 === 0 ) {

			for ( let i = 0; i < 4; i ++ ) m.instancedMoving.setMatrixAt( i, new T.Matrix4().makeTranslation( - 1 + i * 0.4, - 0.7 + 0.1 * Math.sin( f + i ), - 2.3 ) );
			m.instancedMoving.instanceMatrix.needsUpdate = true;

		}

		if ( f % 4 === 1 ) {

			const p = m.dynamic.geometry.attributes.position;
			p.setZ( 4, 0.15 * Math.sin( f ) );
			p.needsUpdate = true;

		}

		if ( steps ) steps( f, { renderer, scene, camera, lights, m } );
		renderer.render( scene, camera );
		const px = await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 );
		hash = hashPixels( px, hash );
		perFrame.push( hashPixels( px ).toString( 16 ).slice( 0, 4 ) );

	}

	const stats = renderer._shadowFastStats ? { ...renderer._shadowFastStats } : null;
	if ( stats && renderer.backend.__fastByName ) {

		stats.byName = renderer.backend.__fastByName; stats.why = renderer.__why;

	}

	const expectFast = shadowFastOn && backend === 'webgl' && ( type === null || type !== T.VSMShadowMap );
	assert( stats !== null, 'no glShadowFast group (renderer._shadowFastStats)' );
	assert( expectFast ? stats.fast > 0 : stats.fast === 0, `fast draws ${stats.fast}, expected ${expectFast ? '> 0' : '0'} (${JSON.stringify( stats )})` );
	assert( m.callbackCalls > 0, 'onBeforeRender caster never called' );
	const verify = noVerify ? null : verifyStats( renderer );
	const gl = renderer.backend.gl;
	if ( backend === 'webgl' ) {

		const err = gl.getError();
		assert( err === gl.NO_ERROR, `GL error 0x${err.toString( 16 )}` );

	}

	rt.dispose();
	renderer.dispose();
	// stats differ between modes (not part of the compared hash)
	return { hash: hash.toString( 16 ), verify, stats, frames: perFrame.join( ' ' ), fastRatio: stats && stats.fast + stats.full > 0 ? Math.round( ( 100 * stats.fast ) / ( stats.fast + stats.full ) ) : 0 };

}

test( 'shadow fast: directional, every caster variant', () => shadowFastCase( [ 'directional' ] ) );
test( 'shadow fast: spot', () => shadowFastCase( [ 'spot' ] ) );
test( 'shadow fast: point (cube faces)', () => shadowFastCase( [ 'point' ], { frames: 8 } ) );
test( 'shadow fast: directional + spot + point', () => shadowFastCase( [ 'directional', 'spot', 'point' ], { frames: 8 } ) );
test( 'shadow fast: basic shadow map', () => shadowFastCase( [ 'directional', 'spot' ], { type: T.BasicShadowMap } ) );
test( 'shadow fast: VSM keeps the full path', () => shadowFastCase( [ 'directional' ], { type: T.VSMShadowMap, frames: 6 } ) );

test( 'shadow fast: layer masks', () =>
	shadowFastCase( [ 'directional', 'spot' ], {
		layers: true,
		steps( f, { lights, m } ) {

			// shadow camera layers: 0 only (layered caster on 3 left out), then 3 too, then the caster moves to layer 0
			if ( f === 0 ) for ( const l of lights ) l.shadow.camera.layers.set( 0 );
			if ( f === 4 ) lights[ 0 ].shadow.camera.layers.enable( 3 );
			if ( f === 6 ) lights[ 1 ].shadow.camera.layers.enable( 3 );
			if ( f === 8 ) m.layered.layers.set( 0 );
			if ( f === 9 ) for ( const l of lights ) l.shadow.camera.layers.mask = 0; // falls back to the camera's layers

		},
	} ),
);

test( 'shadow fast: light changes (map size, frustum, bias, toggles, light added)', () =>
	shadowFastCase( [ 'directional', 'spot' ], {
		frames: 12,
		steps( f, { scene, lights } ) {

			if ( f === 2 ) lights[ 0 ].shadow.mapSize.set( 256, 256 );
			if ( f === 3 ) {

				Object.assign( lights[ 0 ].shadow.camera, { left: - 2, right: 2, top: 2, bottom: - 2 } );
				lights[ 0 ].shadow.camera.updateProjectionMatrix();

			}

			if ( f === 4 ) lights[ 1 ].position.x += 0.5;
			if ( f === 5 ) lights[ 1 ].shadow.bias = - 0.002;
			if ( f === 6 ) lights[ 0 ].castShadow = false;
			if ( f === 7 ) {

				lights[ 0 ].castShadow = true;
				const p = new T.PointLight( 0xffffff, 20, 15, 1.5 );
				p.position.set( - 1, 2, - 2.5 );
				p.castShadow = true;
				p.shadow.mapSize.set( 64, 64 );
				scene.add( p );

			}

			if ( f === 9 ) scene.remove( lights[ 1 ] );
			if ( f === 10 ) lights[ 0 ].shadow.mapSize.set( 128, 128 );

		},
	} ),
);

test( 'shadow fast: materials and geometry changed mid-session', () =>
	shadowFastCase( [ 'directional', 'spot' ], {
		frames: 17,
		steps( f, { scene, m } ) {

			const std = ( c ) => new T.MeshStandardMaterial( { color: c } );
			if ( f === 2 ) {

				m.cutout.material.alphaTest = 0.8; // no version bump (0.5 -> 0.8)
				m.cutout2.material.alphaTest = 0.7;

			}

			if ( f === 3 ) m.alphaMapped2.material.alphaTest = 0.2;
			if ( f === 5 ) {

				// attribute replaced (same version number, other data)
				const a = m.plain4.geometry.attributes.position.clone();
				for ( let i = 0; i < a.count; i ++ ) a.setXYZ( i, a.getX( i ) * 1.3, a.getY( i ) * 0.7, a.getZ( i ) );
				a.version = m.plain4.geometry.attributes.position.version;
				m.plain4.geometry.setAttribute( 'position', a );

			}

			if ( f === 7 ) m.cutout2.material.side = T.FrontSide; // side without version bump
			if ( f === 3 ) m.plain1.material = std( 0x123456 ); // material swap
			if ( f === 4 ) m.plain3.material.side = T.DoubleSide;
			if ( f === 5 ) m.plain3.material.shadowSide = T.BackSide;
			if ( f === 6 ) {

				m.alphaMapped.material.alphaMap = null; // alpha map removed (no needsUpdate)
				m.alphaMapped.material.needsUpdate = true;

			}

			if ( f === 7 ) m.plain4.geometry = new T.SphereGeometry( 0.25, 10, 8 ); // geometry swap
			if ( f === 8 ) m.cutout.material.alphaTest = 0.3; // (map swaps: see the next case)
			if ( f === 9 ) {

				m.plain5.castShadow = false;
				m.sphere.receiveShadow = false; // render object rebuild (dynamic cache key)

			}

			if ( f === 10 ) {

				m.plain5.castShadow = true;
				m.plain1.material.dispose(); // disposed while in use

			}

			if ( f === 11 ) {

				m.instanced.count = 3;
				m.plain2.material.transparent = true; // transparent single-sided: still one pass
				m.plain2.material.opacity = 0.6;

			}

			if ( f === 12 ) {

				scene.remove( m.plain0 );
				m.plain4.geometry.dispose();

			}

			if ( f === 13 ) {

				scene.add( m.plain0 );
				m.posNode.material.positionNode = positionLocal.mul( vec3( 1.5, 1, 1.5 ) );
				m.posNode.material.needsUpdate = true;

			}

			if ( f === 14 ) m.plain3.material.side = T.FrontSide;
			if ( f === 15 ) {

				// only the material version tells (the shadow nodes are cached per material version)
				m.castPos.material.castShadowPositionNode = positionLocal.add( vec3( 0.25, 0, 0 ) );
				m.castPos.material.needsUpdate = true;

			}

		},
	} ),
);

// Maps swapped in place (no needsUpdate) on casters that are drawn fast: the map cut-outs reach the shadow material
// through a reference node the refresh plan runs but does not track, so the swap shows only if the fast path checks
// the plan's textures again after the nodes ran (as the mapswap fix does in refreshByPlan()); alphaMaps swapped and
// transformed in place (the shadow material's tracked alphaMap and its matrix). Compared with every mode, original
// included, verify on (needs the perf3-gl mapswap fix in the full path).
test( 'shadow fast: maps swapped in place show in the same frame', () =>
	shadowFastCase( [ 'directional' ], {
		frames: 8,
		steps( f, { m } ) {

			if ( f === 2 ) {

				m.cutout.material.map = checkerAlpha( true );
				m.cutout2.material.map = checkerAlpha();

			}

			if ( f === 3 ) {

				m.alphaMapped.material.alphaMap.repeat.set( 3, 3 ); // uv transform in place
				m.alphaMapped2.material.alphaMap.offset.set( 0.25, 0 );

			}

			if ( f === 4 ) {

				m.alphaMapped.material.alphaMap = checkerAlphaMap( true );
				m.alphaMapped2.material.alphaMap = checkerAlphaMap();

			}

			if ( f === 5 ) {

				m.cutout.material.map = checkerAlpha();
				m.cutout.material.needsUpdate = true;

			}

			if ( f === 6 ) {

				m.alphaMapped2.material.alphaMap.repeat.set( 2, 1 );
				m.alphaMapped.material.alphaMap.rotation = 0.7;
				m.cutout2.material.map.needsUpdate = true;

			}

		},
	} ),
);

// Large alpha-mapped casters drawn fast (a plain caster first refreshes the shadow camera group): their alphaMaps'
// uv transform and version change in place, without needsUpdate on the materials (the shadow material's alphaMap
// matrix is a tracked uniform, kept in the fast record's slot).
test( 'shadow fast: alphaMap transform and version changed in place', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	const light = new T.DirectionalLight( 0xffffff, 2 );
	light.position.set( 0, 6, 0.01 );
	light.castShadow = true;
	light.shadow.mapSize.set( 256, 256 );
	Object.assign( light.shadow.camera, { left: - 3, right: 3, top: 3, bottom: - 3 } );
	light.shadow.camera.updateProjectionMatrix();
	scene.add( light );
	const floor = new T.Mesh( new T.PlaneGeometry( 8, 8 ), new T.MeshStandardMaterial() );
	floor.rotation.x = - Math.PI / 2;
	floor.receiveShadow = true;
	scene.add( floor );
	const plain = new T.Mesh( new T.BoxGeometry( 0.3, 0.3, 0.3 ), new T.MeshStandardMaterial() );
	plain.position.set( 2.5, 0.5, 2.5 );
	plain.castShadow = true;
	scene.add( plain );
	const casters = [];
	for ( let i = 0; i < 2; i ++ ) {

		const c = new T.Mesh( new T.PlaneGeometry( 2.4, 2.4 ), new T.MeshStandardMaterial( { alphaMap: checkerAlphaMap( i === 1 ), alphaTest: 0.5, side: T.DoubleSide } ) );
		c.rotation.x = - Math.PI / 2;
		c.position.set( i === 0 ? - 1.3 : 1.3, 1, 0 );
		c.castShadow = true;
		scene.add( c );
		casters.push( c );

	}

	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 50 );
	camera.position.set( 0, 6, 0.01 );
	camera.lookAt( 0, 0, 0 );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	const perFrame = [];
	for ( let f = 0; f < 8; f ++ ) {

		await nextFrame();
		if ( f === 2 ) casters[ 0 ].material.alphaMap.repeat.set( 2, 2 );
		if ( f === 3 ) casters[ 1 ].material.alphaMap.offset.set( 0.25, 0 );
		if ( f === 4 ) casters[ 0 ].material.alphaMap.rotation = 0.5;
		if ( f === 5 ) {

			casters[ 1 ].material.alphaMap.image.data.fill( 255 );
			casters[ 1 ].material.alphaMap.needsUpdate = true; // version

		}

		if ( f === 6 ) {

			casters[ 0 ].material.alphaMap.matrixAutoUpdate = false;
			casters[ 0 ].material.alphaMap.matrix.setUvTransform( 0.1, 0, 3, 1, 0, 0, 0 );

		}

		renderer.render( scene, camera );
		const px = await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 );
		hash = hashPixels( px, hash );
		let lum = 0;
		for ( let i = 0; i < px.length; i += 4 ) lum += px[ i ];
		perFrame.push( hashPixels( px ).toString( 16 ).slice( 0, 4 ) + '/' + Math.round( lum / 4096 ) );

	}

	const stats = renderer._shadowFastStats;
	if ( shadowFastOn && backend === 'webgl' ) assert( stats.fast > 0, `fast ${JSON.stringify( stats )}` );
	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify, frames: perFrame.join( ' ' ) };

} );

// Instance matrices, vertices and indices rewritten in place every frame (the showcase's orrery and range: 2-3 records
// rebuilt per frame before): the fast path uploads the data itself and keeps the record; the pixels match the full
// path in every mode.
test( 'shadow fast: instance matrices, vertices and indices rewritten every frame keep the record', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	const light = new T.DirectionalLight( 0xffffff, 2 );
	light.position.set( 1, 6, 1 );
	light.castShadow = true;
	light.shadow.bias = 0;
	light.shadow.mapSize.set( 256, 256 );
	Object.assign( light.shadow.camera, { left: - 3, right: 3, top: 3, bottom: - 3 } );
	light.shadow.camera.updateProjectionMatrix();
	scene.add( light );
	const spot = new T.SpotLight( 0xffffff, 40, 20, 0.8 );
	spot.position.set( - 2, 4, 1 );
	spot.castShadow = true;
	spot.shadow.mapSize.set( 128, 128 );
	scene.add( spot );
	const floor = new T.Mesh( new T.PlaneGeometry( 8, 8 ), new T.MeshStandardMaterial() );
	floor.rotation.x = - Math.PI / 2;
	floor.receiveShadow = true;
	scene.add( floor );
	const first = new T.Mesh( new T.BoxGeometry( 0.3, 0.3, 0.3 ), new T.MeshStandardMaterial() );
	first.position.set( 2.4, 0.4, 2.4 );
	first.castShadow = true;
	scene.add( first );
	// two instanced meshes moved every frame (one with a dynamic-usage matrix buffer), and a static one
	const orbit = new T.InstancedMesh( new T.BoxGeometry( 0.2, 0.2, 0.2 ), new T.MeshStandardMaterial( { color: 0xff8040 } ), 8 );
	const orbitDyn = new T.InstancedMesh( new T.SphereGeometry( 0.12, 10, 8 ), new T.MeshPhysicalMaterial( { color: 0x40a0ff } ), 6 );
	orbitDyn.instanceMatrix.setUsage( T.DynamicDrawUsage );
	const still = new T.InstancedMesh( new T.ConeGeometry( 0.1, 0.3, 8 ), new T.MeshStandardMaterial(), 4 );
	for ( let i = 0; i < 4; i ++ ) still.setMatrixAt( i, new T.Matrix4().makeTranslation( - 2 + i * 0.3, 0.3, - 2 ) );
	// CPU-animated vertices (positions every frame) and an index rewritten every other frame
	const wave = new T.Mesh( new T.PlaneGeometry( 1.6, 1.6, 8, 8 ), new T.MeshStandardMaterial( { side: T.DoubleSide } ) );
	wave.rotation.x = - Math.PI / 2;
	wave.position.set( - 1, 1, 1 );
	const strip = new T.Mesh( new T.PlaneGeometry( 1.2, 0.6, 6, 1 ), new T.MeshStandardMaterial( { side: T.DoubleSide } ) );
	strip.rotation.x = - 1.2;
	strip.position.set( 1.2, 0.9, 1 );
	const stripIndex = strip.geometry.index.array.slice();
	for ( const o of [ orbit, orbitDyn, still, wave, strip ] ) {

		o.castShadow = true;
		scene.add( o );

	}

	const camera = new T.PerspectiveCamera( 55, 1, 0.1, 50 );
	camera.position.set( 0, 5, 5 );
	camera.lookAt( 0, 0, 0 );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	const m = new T.Matrix4();
	let hash = 2166136261;
	const frames = 12;
	for ( let f = 0; f < frames; f ++ ) {

		await nextFrame();
		for ( let i = 0; i < 8; i ++ ) orbit.setMatrixAt( i, m.makeRotationY( f * 0.3 ).setPosition( Math.cos( i + f * 0.2 ) * 1.5, 0.5 + 0.2 * Math.sin( f + i ), Math.sin( i + f * 0.2 ) * 1.5 ) );
		orbit.instanceMatrix.needsUpdate = true;
		for ( let i = 0; i < 6; i ++ ) orbitDyn.setMatrixAt( i, m.makeTranslation( Math.cos( i - f * 0.25 ) * 0.8, 0.8, Math.sin( i - f * 0.25 ) * 0.8 ) );
		orbitDyn.instanceMatrix.needsUpdate = true;
		const p = wave.geometry.attributes.position;
		for ( let i = 0; i < p.count; i ++ ) p.setZ( i, 0.15 * Math.sin( p.getX( i ) * 4 + f * 0.7 ) );
		p.needsUpdate = true;
		if ( f % 2 === 1 ) {

			const idx = strip.geometry.index;
			// drop a different quad each time (same index count: an in-place rewrite)
			idx.array.set( stripIndex );
			const q = ( f >> 1 ) % 6;
			for ( let k = 0; k < 6; k ++ ) idx.array[ q * 6 + k ] = idx.array[ q * 6 ];
			idx.needsUpdate = true;

		}

		if ( f === 6 ) orbit.count = 5;
		renderer.render( scene, camera );
		hash = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ), hash );

	}

	const stats = renderer._shadowFastStats;
	const expectFast = shadowFastOn && backend === 'webgl';
	if ( expectFast ) {

		// records are built once per caster and light (5 casters x 2 lights, the first caster takes the full path)
		assert( stats.built <= 12, `records rebuilt: ${JSON.stringify( stats )}` );
		assert( stats.dataUploads > 0 && stats.fast > frames * 2 * 4, `fast ${JSON.stringify( stats )}` );

	} else assert( stats === undefined || stats.fast === 0, 'fast draws without the group' );
	const verify = verifyStats( renderer );
	const gl = renderer.backend.gl;
	if ( backend === 'webgl' ) assert( gl.getError() === gl.NO_ERROR, 'GL error' );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

test( 'shadow fast: draw range, groups and instance count', () =>
	shadowFastCase( [ 'directional' ], {
		frames: 8,
		steps( f, { m } ) {

			if ( f === 2 ) m.sphere.geometry.setDrawRange( 0, 240 );
			if ( f === 4 ) m.sphere.geometry.setDrawRange( 0, Infinity );
			if ( f === 3 ) m.instanced.count = 2;
			if ( f === 5 ) m.instanced.count = 5;
			if ( f === 6 ) m.multi.material[ 1 ].visible = false;

		},
	} ),
);

test( 'shadow fast: many casters, one program', async () => {

	const renderer = await makeRenderer();
	const scene = new T.Scene();
	const light = new T.DirectionalLight( 0xffffff, 2 );
	light.position.set( 1, 6, 1 );
	light.castShadow = true;
	light.shadow.bias = 0;
	light.shadow.mapSize.set( 256, 256 );
	Object.assign( light.shadow.camera, { left: - 4, right: 4, top: 4, bottom: - 4 } );
	light.shadow.camera.updateProjectionMatrix();
	scene.add( light );
	const floor = new T.Mesh( new T.PlaneGeometry( 10, 10 ), new T.MeshStandardMaterial() );
	floor.rotation.x = - Math.PI / 2;
	floor.receiveShadow = true;
	scene.add( floor );
	const geometry = new T.BoxGeometry( 0.2, 0.2, 0.2 );
	const material = new T.MeshStandardMaterial( { color: 0xff8000 } );
	const boxes = [];
	for ( let i = 0; i < 300; i ++ ) {

		const b = new T.Mesh( geometry, material );
		b.position.set( ( ( i % 20 ) - 10 ) * 0.35, 0.3 + ( i % 3 ) * 0.3, ( Math.floor( i / 20 ) - 7 ) * 0.4 );
		b.castShadow = b.receiveShadow = true;
		scene.add( b );
		boxes.push( b );

	}

	const camera = new T.PerspectiveCamera( 50, 1, 0.1, 50 );
	camera.position.set( 0, 6, 6 );
	camera.lookAt( 0, 0, 0 );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	for ( let f = 0; f < 6; f ++ ) {

		await nextFrame();
		for ( let i = 0; i < boxes.length; i += 7 ) boxes[ i ].rotation.y = f * 0.2 + i;
		renderer.render( scene, camera );
		hash = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ), hash );

	}

	const stats = renderer._shadowFastStats;
	if ( shadowFastOn && backend === 'webgl' ) assert( stats.fast >= 5 * 290, `fast ${JSON.stringify( stats )}` );
	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// ------------------------------------------------------------------------------------------------------------------

// ------------------------------------------------------------------------------------------------------------------
// xrClearOnAccess / xrOwnDepth: the XR paths need a WebXR session with layers and OVR_multiview2 (neither headless);
// this checks the switches and the backend's own XR depth texture (one 2D array texture per render target and size,
// deleted with the target). Verified on a Quest 3S in Quest Browser (see the README).

test( 'xrOwnDepth: own XR depth texture per render target and size, deleted with it', async () => {

	const renderer = await makeRenderer();
	const on = mode !== 'off' && mode !== 'original';
	assert( renderer.iwsdkPerf.xrOwnDepth === on && renderer.iwsdkPerf.xrClearOnAccess === on, `switches ${renderer.iwsdkPerf.xrOwnDepth}/${renderer.iwsdkPerf.xrClearOnAccess} in mode ${mode}` );
	const backend = renderer.backend, gl = backend.gl;
	const rt = new T.RenderTarget( 48, 40, { depthTexture: new T.DepthTexture( 48, 40 ), depth: 2, samples: 4 } );
	const a = backend.getXROwnDepthTexture( rt );
	assert( a && gl.isTexture( a ) && backend.getXROwnDepthTexture( rt ) === a, 'not made once' );
	const levels = [];
	gl.bindTexture( gl.TEXTURE_2D_ARRAY, a );
	levels.push( gl.getTexParameter( gl.TEXTURE_2D_ARRAY, gl.TEXTURE_IMMUTABLE_FORMAT ), gl.getTexParameter( gl.TEXTURE_2D_ARRAY, gl.TEXTURE_IMMUTABLE_LEVELS ) );
	assert( levels[ 0 ] === true && levels[ 1 ] === 1, `storage ${levels}` );
	rt.setSize( 32, 32 );
	const b = backend.getXROwnDepthTexture( rt );
	assert( b !== a && ! gl.isTexture( a ) && gl.isTexture( b ), 'not remade on resize' );
	rt.dispose();
	assert( ! gl.isTexture( b ), 'not deleted with the render target' );
	const err = gl.getError();
	assert( err === gl.NO_ERROR, `GL error 0x${err.toString( 16 )}` );
	renderer.dispose();
	return 'ok';

}, { webglOnly: true } );

// ------------------------------------------------------------------------------------------------------------------
// observer: perf3's fast change detection compares a material's values once per render() for all of its render
// objects (and a geometry once per render()), so edits without needsUpdate show in the next render(), also between
// two renders in one frame.

// A full-viewport scene of meshes sharing materials and one geometry; read through two render targets.
function sharedScene( { n = 24, changeTracking } = {} ) {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x101418 );
	scene.add( new T.AmbientLight( 0xffffff, 0.6 ) );
	const light = new T.DirectionalLight( 0xffffff, 2 );
	light.position.set( 1, 2, 3 );
	scene.add( light );
	const camera = new T.PerspectiveCamera( 60, 1, 0.1, 100 );
	camera.position.set( 0, 0, 10 );
	const tex = ( seed ) => {

		const t = new T.DataTexture( new Uint8Array( 4 * 4 * 4 ).map( ( _, i ) => ( i % 4 === 3 ? 255 : ( i * seed + 40 ) & 255 ) ), 4, 4 );
		t.needsUpdate = true;
		return t;

	};

	const texA = tex( 37 ), texB = tex( 91 );
	const geometry = new T.BoxGeometry( 1.1, 1.1, 1.1 );
	const standard = new T.MeshStandardMaterial( { color: 0x6fa8dc, roughness: 0.5, map: texA, transparent: true, opacity: 0.9 } );
	const basic = new T.MeshBasicNodeMaterial( { color: 0xcc8844 } );
	const tint = uniform( new T.Color( 0x44cc88 ) );
	const node = new T.MeshStandardNodeMaterial();
	node.colorNode = tint;
	for ( const m of [ standard, basic, node ] ) if ( changeTracking !== undefined ) m.changeTracking = changeTracking;
	const materials = [ standard, basic, node ];
	const meshes = [];
	const side = Math.ceil( Math.sqrt( n ) );
	for ( let i = 0; i < n; i ++ ) {

		const mesh = new T.Mesh( geometry, materials[ i % 3 ] );
		mesh.position.set( ( ( i % side ) / ( side - 1 ) - 0.5 ) * 8, ( Math.floor( i / side ) / ( side - 1 ) - 0.5 ) * 8, 0 );
		mesh.rotation.set( 0.4, 0.3 + i * 0.1, 0 );
		scene.add( mesh );
		meshes.push( mesh );

	}

	return { scene, camera, geometry, standard, basic, node, tint, texA, texB, meshes };

}

// Two renders into one target in the same animation frame: the first one is copied out synchronously (a different
// target for the second render would itself force full refreshes: the observer refreshes on an output target change).
async function twoRenders( renderer, rt, snap, scene, camera, between ) {

	renderer._animation.start(); // the first render() starts the renderer's animation loop, which advances the frame
	const frameId = renderer._nodes.nodeFrame.frameId;
	renderer.setRenderTarget( rt );
	renderer.render( scene, camera );
	renderer.copyTextureToTexture( rt.texture, snap.texture );
	between();
	renderer.render( scene, camera );
	assert( renderer._nodes.nodeFrame.frameId === frameId, `the two renders were not in one frame (${frameId} -> ${renderer._nodes.nodeFrame.frameId})` );
	const a = hashPixels( await renderer.readRenderTargetPixelsAsync( snap, 0, 0, 64, 64 ) );
	const b = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ) );
	return [ a, b ];

}

// one edit per frame step, none of them with needsUpdate
function editShared( s, f ) {

	switch ( f % 6 ) {

		case 0: s.standard.color.setHSL( ( f * 0.13 ) % 1, 0.8, 0.5 ); break;
		case 1: s.standard.opacity = 0.4 + 0.1 * ( f % 5 ); break;
		case 2: s.standard.map = s.standard.map === s.texA ? s.texB : s.texA; break;
		case 3: s.standard.emissive.setRGB( 0.3, 0.1 * ( f % 4 ), 0.05 ); break;
		case 4: s.basic.color.setHSL( ( f * 0.21 ) % 1, 0.9, 0.4 ); break;
		case 5: s.tint.value.setHSL( ( f * 0.17 ) % 1, 0.7, 0.5 ); break;

	}

}

test( 'observer: shared materials edited in place without needsUpdate show in the next render', async () => {

	const renderer = await makeRenderer();
	const s = sharedScene();
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	let previous = null;
	for ( let f = 0; f < 13; f ++ ) {

		await nextFrame();
		if ( f > 0 ) editShared( s, f );
		renderer.render( s.scene, s.camera );
		const h = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ) );
		if ( f > 0 ) assert( h !== previous, `frame ${f}: edit ${f % 6} without needsUpdate did not show` );
		previous = h;
		hash = hashPixels( [ h ], hash );

	}

	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

test( 'observer: edits between two renders in one frame (shared material, shared geometry)', async () => {

	const renderer = await makeRenderer();
	const s = sharedScene();
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	const snap = new T.RenderTarget( 64, 64, { depthBuffer: false } );
	let hash = 2166136261;
	let lastB = null;
	for ( let f = 0; f < 9; f ++ ) {

		await nextFrame();
		// render, edit (no needsUpdate), render again into the same target: same animation frame, two render() calls
		const [ a, b ] = await twoRenders( renderer, rt, snap, s.scene, s.camera, () => {

			editShared( s, f );
			if ( f === 3 ) {

				// the shared geometry's attribute set changes between the two renders
				const p = s.geometry.attributes.position.clone();
				for ( let i = 0; i < p.count; i ++ ) p.setY( i, p.getY( i ) * 0.6 );
				s.geometry.setAttribute( 'position', p );

			}

			if ( f === 5 ) {

				// and an attribute's content (version)
				const p = s.geometry.attributes.position;
				for ( let i = 0; i < p.count; i ++ ) p.setX( i, p.getX( i ) * 1.3 );
				p.needsUpdate = true;

			}

		} );
		assert( a !== b, `frame ${f}: the edit between the renders did not show in the second render` );
		if ( lastB !== null ) assert( a === lastB, `frame ${f}: first render differs from the previous frame's second render (nothing changed in between)` );
		lastB = b;
		hash = hashPixels( [ a, b ], hash );

	}

	const verify = verifyStats( renderer );
	rt.dispose();
	snap.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

test( 'observer: shadow casters and override materials edited in place', async () => {

	const renderer = await makeRenderer();
	const sc = shadowScene();
	// casters with an alpha-tested alpha map: the shadow pass takes alphaTest from the source material
	const alphaMap = new T.DataTexture( new Uint8Array( 8 * 8 * 4 ).map( ( _, i ) => ( ( i >> 2 ) % 8 ) * 32 ), 8, 8 );
	alphaMap.needsUpdate = true;
	const casters = [];
	sc.scene.traverse( ( o ) => {

		if ( o.isMesh && o.castShadow ) casters.push( o );

	} );
	assert( casters.length > 0, 'no casters' );
	const casterMaterial = new T.MeshStandardMaterial( { color: 0xffaa66, alphaMap, alphaTest: 0.3 } );
	for ( const c of casters ) c.material = casterMaterial;
	const rtA = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	const rtB = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	const snap = new T.RenderTarget( 64, 64, { depthBuffer: false } );
	const override = new T.MeshBasicMaterial( { color: 0x3366ff } );
	let hash = 2166136261;
	for ( let f = 0; f < 8; f ++ ) {

		await nextFrame();
		// between frames: the source material's alphaTest (read by the shadow pass's override) and color, no needsUpdate
		casterMaterial.alphaTest = 0.15 + 0.1 * ( f % 6 );
		casterMaterial.color.setHSL( ( f * 0.11 ) % 1, 0.8, 0.5 );
		sc.scene.overrideMaterial = null;
		renderer.setRenderTarget( rtA );
		renderer.render( sc.scene, sc.camera );
		// the same frame: an override material for the whole scene, edited between two renders
		sc.scene.overrideMaterial = override;
		override.color.setHSL( ( f * 0.23 ) % 1, 0.9, 0.5 );
		const [ before, after ] = await twoRenders( renderer, rtB, snap, sc.scene, sc.camera, () => override.color.setHSL( ( f * 0.23 + 0.5 ) % 1, 0.9, 0.5 ) );
		assert( before !== after, `frame ${f}: override material color edit between renders did not show` );
		renderer.setRenderTarget( null );
		hash = hashPixels( [ hashPixels( await renderer.readRenderTargetPixelsAsync( rtA, 0, 0, 64, 64 ) ), before, after ], hash );

	}

	sc.scene.overrideMaterial = null;
	const verify = verifyStats( renderer );
	rtA.dispose();
	rtB.dispose();
	snap.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );


// ------------------------------------------------------------------------------------------------------------------
// mapswap fix (0.187.3): a texture swapped in place without needsUpdate (material.map / alphaMap = other texture)
// must show in the same render, in the main pass and in shadow cut-outs. perf3 0.187.2 drew the old texture once
// more where the texture reaches the shader through a node the refresh plan runs but does not track (the shadow
// material's reference to the caster's map): the plan checked its textures before running that node.

function alphaChecker( invert = false, ramp = 36 ) {

	const data = new Uint8Array( 8 * 8 * 4 );
	for ( let i = 0; i < 64; i ++ ) {

		const on = ( ( ( i % 8 ) >> 1 ) % 2 === ( ( i >> 3 ) >> 1 ) % 2 ) !== invert;
		data.set( [ invert ? 255 : 90, 200, invert ? 60 : 255, on ? 255 : ( i % 8 ) * ramp ], i * 4 );

	}

	const t = new T.DataTexture( data, 8, 8 );
	t.needsUpdate = true;
	return t;

}

function mapSwapScene() {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x101820 );
	scene.add( new T.AmbientLight( 0xffffff, 0.4 ) );
	const light = new T.DirectionalLight( 0xffffff, 2.5 );
	light.position.set( 0.5, 6, 1 );
	light.castShadow = true;
	light.shadow.bias = 0;
	light.shadow.mapSize.set( 256, 256 );
	Object.assign( light.shadow.camera, { left: - 3, right: 3, top: 3, bottom: - 3 } );
	light.shadow.camera.updateProjectionMatrix();
	scene.add( light );
	const floor = new T.Mesh( new T.PlaneGeometry( 8, 8 ), new T.MeshStandardMaterial( { color: 0xc0c0c0 } ) );
	floor.rotation.x = - Math.PI / 2;
	floor.receiveShadow = true;
	scene.add( floor );
	const m = {};
	const plane = ( material, x, z ) => {

		const mesh = new T.Mesh( new T.PlaneGeometry( 1.4, 1.4 ), material );
		mesh.position.set( x, 1, z );
		mesh.rotation.x = - 1.2;
		mesh.castShadow = mesh.receiveShadow = true;
		scene.add( mesh );
		return mesh;

	};

	// map cut-outs (the shadow material reads the caster's map through a reference node), two with one texture
	m.cutout = plane( new T.MeshStandardMaterial( { map: alphaChecker(), alphaTest: 0.5, side: T.DoubleSide } ), - 1.6, 0 );
	m.cutout2 = plane( new T.MeshStandardMaterial( { map: m.cutout.material.map, alphaTest: 0.3, side: T.DoubleSide } ), - 0.2, - 0.6 );
	// alphaMap cut-outs: one alphaMap state, different alphaMap textures with different uv transforms
	const am1 = alphaChecker( true );
	const am2 = alphaChecker( false, 20 );
	am2.repeat.set( 2, 1 );
	am2.offset.set( 0.25, 0 );
	m.alpha1 = plane( new T.MeshStandardMaterial( { alphaMap: am1, alphaTest: 0.4, side: T.DoubleSide } ), 1.2, 0 );
	m.alpha2 = plane( new T.MeshStandardMaterial( { alphaMap: am2, alphaTest: 0.4, side: T.DoubleSide } ), 2.2, - 0.8 );
	// main pass only: a node material reading another material's map through a reference, and a plain map
	m.refSource = new T.MeshBasicMaterial( { map: alphaChecker() } );
	const refMat = new T.MeshBasicNodeMaterial();
	refMat.colorNode = reference( 'map', 'texture', m.refSource );
	m.ref = new T.Mesh( new T.PlaneGeometry( 1, 1 ), refMat );
	m.ref.position.set( - 1.5, 2.2, 1 );
	scene.add( m.ref );
	m.basic = new T.Mesh( new T.PlaneGeometry( 1, 1 ), new T.MeshBasicNodeMaterial( { map: alphaChecker() } ) );
	m.basic.position.set( 1.5, 2.2, 1 );
	scene.add( m.basic );
	const camera = new T.PerspectiveCamera( 50, 1, 0.1, 50 );
	camera.position.set( 0, 5, 5 );
	camera.lookAt( 0, 0.6, 0 );
	return { scene, camera, m };

}

// Renders `steps` frames; after every frame with an edit, renders once more with nothing changed: the frame with the
// edit must already look like that (a stale texture shows as a difference).
async function mapSwapCase( steps, { frames = 8 } = {} ) {

	const renderer = await makeRenderer();
	const s = mapSwapScene();
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	const draw = async () => {

		await nextFrame();
		renderer.render( s.scene, s.camera );
		return hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ) );

	};

	let hash = 2166136261;
	let edits = 0;
	for ( let f = 0; f < frames; f ++ ) {

		const edited = steps( f, s.m ) === true;
		const h = await draw();
		if ( edited ) {

			edits ++;
			// the shadow map renders again next frame (autoUpdate), the scene is unchanged
			const again = await draw();
			assert( h === again, `frame ${f}: the edit showed one frame late (${h.toString( 16 )} then ${again.toString( 16 )})` );

		}

		hash = hashPixels( [ h ], hash );

	}

	assert( edits > 0, 'no edits' );
	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

}

test( 'map swap: shadow cut-out map swapped in place shows in the same frame', () =>
	mapSwapCase( ( f, m ) => {

		if ( f === 2 ) {

			m.cutout.material.map = alphaChecker( true ); return true;

		}

		if ( f === 4 ) {

			m.cutout2.material.map = alphaChecker( false, 20 ); return true;

		}

		if ( f === 6 ) {

			m.cutout.material.map = m.cutout2.material.map; return true;

		}

		return false;

	} ) );

test( 'map swap: shadow cut-out alphaMap swapped in place, casters with different alphaMap transforms', () =>
	mapSwapCase( ( f, m ) => {

		if ( f === 1 ) {

			m.alpha1.rotation.z = 0.3; return true;

		}

		if ( f === 3 ) {

			const t = alphaChecker(); t.repeat.set( 1, 3 ); m.alpha1.material.alphaMap = t; return true;

		}

		if ( f === 5 ) {

			m.alpha2.material.alphaMap.offset.set( 0.5, 0.1 ); return true;

		}

		if ( f === 6 ) {

			m.alpha2.material.alphaMap = m.alpha1.material.alphaMap; return true;

		}

		return false;

	} ) );

test( 'map swap: main pass maps swapped in place (own map, referenced map) show in the same frame', () =>
	mapSwapCase( ( f, m ) => {

		if ( f === 2 ) {

			m.basic.material.map = alphaChecker( true ); return true;

		}

		if ( f === 3 ) {

			m.refSource.map = alphaChecker( true ); return true;

		}

		if ( f === 5 ) {

			m.cutout.material.map = alphaChecker( true, 10 ); m.refSource.map = alphaChecker( false, 10 ); return true;

		}

		return false;

	} ) );

// ------------------------------------------------------------------------------------------------------------------
// Review cases (adv:): adversarial edits around glShadowFast; each must render the same in every mode, verify on.

// the fast records of a caster (renderer-owned since 0.187.3's review fixes; a property on the caster before)
const fastRecordsOf = ( r, o ) => ( r && r._shadowFastRecordsOf ? r._shadowFastRecordsOf( o ) : o._shadowFastRecords || [] );

function advScene( { spot = true } = {} ) {

	const scene = new T.Scene();
	scene.background = new T.Color( 0x101820 );
	scene.add( new T.AmbientLight( 0xffffff, 0.3 ) );
	const light = new T.DirectionalLight( 0xffffff, 2.5 );
	light.position.set( 0.5, 6, 1 );
	light.castShadow = true;
	light.shadow.bias = 0;
	light.shadow.mapSize.set( 256, 256 );
	Object.assign( light.shadow.camera, { left: - 3, right: 3, top: 3, bottom: - 3 } );
	light.shadow.camera.updateProjectionMatrix();
	scene.add( light );
	const lights = [ light ];
	if ( spot ) {

		const s = new T.SpotLight( 0xffffff, 40, 20, 0.7 );
		s.position.set( - 2, 4, 1 );
		s.castShadow = true;
		s.shadow.bias = 0;
		s.shadow.mapSize.set( 128, 128 );
		scene.add( s );
		lights.push( s );

	}

	const floor = new T.Mesh( new T.PlaneGeometry( 8, 8 ), new T.MeshStandardMaterial() );
	floor.rotation.x = - Math.PI / 2;
	floor.receiveShadow = true;
	scene.add( floor );
	// the first caster: takes the full path each render (shared group refresh)
	const first = new T.Mesh( new T.BoxGeometry( 0.3, 0.3, 0.3 ), new T.MeshStandardMaterial() );
	first.position.set( 2.6, 0.3, 2.6 );
	first.castShadow = true;
	scene.add( first );
	const camera = new T.PerspectiveCamera( 55, 1, 0.1, 50 );
	camera.position.set( 0, 5, 5 );
	camera.lookAt( 0, 0, 0 );
	return { scene, camera, lights };

}

async function advRun( { frames = 10, setup, step, renderers = 1, after = null } ) {

	const rs = [];
	for ( let i = 0; i < renderers; i ++ ) rs.push( await makeRenderer() );
	const ctx = advScene();
	const extra = setup( ctx ) || {};
	const rts = rs.map( () => new T.RenderTarget( 64, 64, { depthBuffer: true } ) );
	rs.forEach( ( r, i ) => r.setRenderTarget( rts[ i ] ) );
	let hash = 2166136261;
	const per = [];
	for ( let f = 0; f < frames; f ++ ) {

		await nextFrame();
		if ( step ) step( f, { ...ctx, ...extra, rs } );
		for ( let i = 0; i < rs.length; i ++ ) {

			if ( rs[ i ] === null ) continue;
			rs[ i ].render( ctx.scene, ctx.camera );
			const px = await rs[ i ].readRenderTargetPixelsAsync( rts[ i ], 0, 0, 64, 64 );
			hash = hashPixels( px, hash );
			per.push( hashPixels( px ).toString( 16 ).slice( 0, 4 ) );

		}

	}

	const live = rs.filter( ( r ) => r !== null );
	const stats = live[ 0 ]._shadowFastStats ? { fast: live[ 0 ]._shadowFastStats.fast, full: live[ 0 ]._shadowFastStats.full, built: live[ 0 ]._shadowFastStats.built, rejected: live[ 0 ]._shadowFastStats.reasons } : null;
	const info = after ? after( { ...ctx, ...extra, rs } ) : null;
	for ( const r of live ) {

		const gl = r.backend.gl;
		if ( backend === 'webgl' ) assert( gl.getError() === gl.NO_ERROR, 'GL error' );

	}

	const verify = verifyStats( live[ 0 ] );
	rts.forEach( ( rt ) => rt.dispose() );
	live.forEach( ( r ) => r.dispose() );
	return { hash: hash.toString( 16 ), frames: per.join( ' ' ), stats, info, verify };

}

const box = ( x, z, mat, geo = new T.BoxGeometry( 0.5, 0.8, 0.5 ) ) => {

	const m = new T.Mesh( geo, mat );
	m.position.set( x, 0.6, z );
	m.castShadow = true;
	return m;

};

test( 'adv: cut-out to opaque to transparent mid-session', () => advRun( {
	frames: 12,
	setup( { scene } ) {

		const tex = alphaChecker( false, 10 );
		const a = box( - 1, 0, new T.MeshStandardMaterial( { map: tex, alphaTest: 0.5 } ), new T.PlaneGeometry( 1.2, 1.2 ) );
		a.rotation.x = - 1.2;
		const b = box( 1, 0, new T.MeshStandardMaterial( { alphaMap: alphaChecker( true, 10 ), alphaTest: 0.5, transparent: false } ), new T.PlaneGeometry( 1.2, 1.2 ) );
		b.rotation.x = - 1.2;
		const c = box( 0, - 1, new T.MeshStandardNodeMaterial( { color: 0x80ff80 } ) );
		scene.add( a, b, c );
		return { a, b, c };

	},
	step( f, { a, b, c } ) {

		if ( f === 2 ) a.material.alphaTest = 0; // crossing 0 bumps version
		if ( f === 3 ) b.material.alphaTest = 0.2; // same side of 0: no version bump
		if ( f === 4 ) {

			a.material.map = null; a.material.needsUpdate = true;

		}

		if ( f === 5 ) {

			b.material.transparent = true; b.material.opacity = 0.5;

		}

		if ( f === 6 ) {

			b.material.side = T.DoubleSide;

		} // transparent double-sided: two passes

		if ( f === 7 ) {

			c.material.castShadowPositionNode = positionLocal.add( vec3( 0.3, 0, 0 ) ); c.material.needsUpdate = true;

		}

		if ( f === 8 ) {

			a.scale.x = - 1;

		} // mirror at run time

		if ( f === 9 ) {

			b.material.side = T.FrontSide; b.material.shadowSide = T.FrontSide;

		}

		if ( f === 10 ) {

			c.material.castShadowPositionNode = null; c.material.needsUpdate = true;

		}

	},
} ) );

test( 'adv: plain uniform in a cast-shadow position node, value set from JS', () => advRun( {
	frames: 10,
	setup( { scene } ) {

		const u = uniform( 0 );
		const m1 = new T.MeshStandardNodeMaterial();
		m1.castShadowPositionNode = positionLocal.add( vec3( u, 0, 0 ) );
		const m2 = new T.MeshStandardNodeMaterial();
		m2.positionNode = positionLocal.add( vec3( 0, 0, u ) );
		scene.add( box( - 1, 0, m1 ), box( 1, 0, m2 ), box( 0, 1, m1 ) );
		return { u };

	},
	step( f, { u } ) {

		u.value = 0.4 * Math.sin( f );

	},
} ) );

test( 'adv: geometry and attribute swaps sharing attribute objects', () => advRun( {
	frames: 12,
	setup( { scene } ) {

		const g1 = new T.BoxGeometry( 0.6, 0.6, 0.6 );
		const g2 = new T.BufferGeometry();
		g2.setAttribute( 'position', g1.getAttribute( 'position' ) );
		g2.setAttribute( 'normal', g1.getAttribute( 'normal' ) );
		g2.setAttribute( 'uv', g1.getAttribute( 'uv' ) );
		const half = g1.index.array.slice( 0, g1.index.count / 2 );
		g2.setIndex( new T.BufferAttribute( half, 1 ) );
		const a = box( - 1, 0, new T.MeshStandardMaterial(), g1 );
		const big = new T.SphereGeometry( 0.5, 12, 8 );
		const b = box( 1, 0, new T.MeshStandardMaterial(), new T.BoxGeometry( 0.5, 0.5, 0.5 ) );
		scene.add( a, b );
		return { a, b, g1, g2, big };

	},
	step( f, { a, b, g1, g2, big } ) {

		if ( f === 2 ) a.geometry = g2; // shares attribute objects, other index
		if ( f === 3 ) a.geometry = g1;
		if ( f === 4 ) {

			g1.setIndex( new T.BufferAttribute( g1.index.array.slice( 0, 18 ), 1 ) );

		} // index replaced on the same geometry

		if ( f === 5 ) {

			g1.setIndex( null );

		} // index removed

		if ( f === 6 ) {

			b.geometry.setAttribute( 'position', big.getAttribute( 'position' ) ); b.geometry.setIndex( big.index );

		} // attribute replaced (bigger)

		if ( f === 7 ) {

			const p = b.geometry.attributes.position; p.array = p.array.slice(); p.needsUpdate = true;

		} // same object, new array, same size

		if ( f === 8 ) {

			b.geometry.deleteAttribute( 'uv' );

		}

		if ( f === 9 ) {

			b.geometry.setAttribute( 'uv', big.getAttribute( 'uv' ) );

		}

	},
} ) );

test( 'adv: instanced meshes grow, shrink and get a new matrix buffer', () => advRun( {
	frames: 12,
	setup( { scene } ) {

		const small = new T.InstancedMesh( new T.BoxGeometry( 0.2, 0.4, 0.2 ), new T.MeshStandardMaterial(), 6 );
		const large = new T.InstancedMesh( new T.BoxGeometry( 0.1, 0.3, 0.1 ), new T.MeshStandardMaterial(), 2000 );
		const m = new T.Matrix4();
		for ( let i = 0; i < 6; i ++ ) small.setMatrixAt( i, m.makeTranslation( - 2 + i * 0.4, 0.4, - 1 ) );
		for ( let i = 0; i < 2000; i ++ ) large.setMatrixAt( i, m.makeTranslation( - 2 + ( i % 40 ) * 0.1, 0.4, 0.5 + Math.floor( i / 40 ) * 0.04 ) );
		small.count = 2; large.count = 100;
		small.castShadow = large.castShadow = true;
		scene.add( small, large );
		return { small, large };

	},
	step( f, { small, large } ) {

		const m = new T.Matrix4();
		if ( f === 2 ) {

			small.count = 6; large.count = 2000;

		}

		if ( f >= 3 ) {

			for ( let i = 0; i < 6; i ++ ) small.setMatrixAt( i, m.makeTranslation( - 2 + i * 0.4, 0.4 + 0.1 * Math.sin( f + i ), - 1 ) ); small.instanceMatrix.needsUpdate = true;

		}

		if ( f >= 3 ) {

			for ( let i = 0; i < 2000; i += 7 ) large.setMatrixAt( i, m.makeTranslation( - 2 + ( i % 40 ) * 0.1, 0.4 + 0.2 * Math.sin( f + i ), 0.5 + Math.floor( i / 40 ) * 0.04 ) ); large.instanceMatrix.needsUpdate = true;

		}

		if ( f === 6 ) {

			small.count = 1; large.count = 10;

		}

		if ( f === 8 ) {

			small.count = 6; large.count = 1500;

		}

	},
} ) );

test( 'adv: per-light culling and caster set shrinking', () => advRun( {
	frames: 12,
	setup( { scene } ) {

		const list = [];
		for ( let i = 0; i < 40; i ++ ) {

			const m = box( - 2.5 + ( i % 8 ) * 0.7, - 2 + Math.floor( i / 8 ) * 0.8, new T.MeshStandardMaterial(), new T.BoxGeometry( 0.2, 0.5, 0.2 ) ); m.name = 'c' + i; list.push( m ); scene.add( m );

		}

		return { list };

	},
	step( f, { list, scene, lights } ) {

		if ( f === 2 ) for ( let i = 0; i < 20; i ++ ) list[ i ].position.x += 6; // leave the directional frustum
		if ( f === 4 ) for ( let i = 0; i < 20; i ++ ) list[ i ].position.x -= 6;
		if ( f === 5 ) {

			lights[ 1 ].shadow.camera.far = 3; lights[ 1 ].shadow.camera.updateProjectionMatrix();

		}

		if ( f === 6 ) for ( let i = 0; i < 36; i ++ ) scene.remove( list[ i ] );
		if ( f === 8 ) list[ 37 ].layers.set( 2 );
		if ( f === 9 ) list[ 38 ].frustumCulled = false;
		if ( f === 10 ) list[ 39 ].visible = false;

	},
	after( { list, rs } ) {

		// the removed casters still referenced by the pass lists (leak check)
		let held = 0, recs = 0, slots = 0;
		for ( const o of list ) recs += fastRecordsOf( rs[ 0 ], o ).length;
		const seen = new Set();
		for ( const o of list.slice( 36 ) ) for ( const r of fastRecordsOf( rs[ 0 ], o ) ) if ( ! seen.has( r.pass ) ) {

			seen.add( r.pass ); for ( const x of r.pass.list ) if ( x && x.object.parent === null ) {

				held ++; if ( x.groups ) slots += x.groups.length;

			}

		}

		return { removedHeldByPassList: held, slotsHeld: slots, records: recs };

	},
} ) );

test( 'adv: light removed and re-created 8 times', () => advRun( {
	frames: 18,
	setup( { scene, lights } ) {

		scene.remove( lights[ 1 ] );
		const casters = [];
		for ( let i = 0; i < 5; i ++ ) {

			const m = box( - 1 + i * 0.5, 0, new T.MeshStandardMaterial(), new T.BoxGeometry( 0.2, 0.6, 0.2 ) ); casters.push( m ); scene.add( m );

		}

		return { casters, cur: { s: null } };

	},
	step( f, { scene, cur } ) {

		if ( f % 2 === 0 ) {

			if ( cur.s ) {

				scene.remove( cur.s ); cur.s.dispose();

			}

			const s = new T.SpotLight( 0xffffff, 40, 20, 0.7 );
			s.position.set( - 2 + f * 0.1, 4, 1 );
			s.castShadow = true;
			s.shadow.mapSize.set( 128, 128 );
			scene.add( s );
			cur.s = s;

		}

	},
	after( { casters, rs } ) {

		const r = fastRecordsOf( rs[ 0 ], casters[ 2 ] );
		return { recordsOnOneCaster: r.length, okRecords: r.filter( ( x ) => x.ok ).length, withSlots: r.filter( ( x ) => x.groups !== null ).length, passes: new Set( r.map( ( x ) => x.pass ) ).size };

	},
} ) );

test( 'adv: two renderers share one scene', () => advRun( {
	frames: 10,
	renderers: 2,
	setup( { scene } ) {

		const tex = alphaChecker( false, 10 );
		const a = box( - 1, 0, new T.MeshStandardMaterial( { map: tex, alphaTest: 0.5 } ), new T.PlaneGeometry( 1.2, 1.2 ) );
		a.rotation.x = - 1.2;
		const b = box( 1, 0, new T.MeshStandardMaterial() );
		const inst = new T.InstancedMesh( new T.BoxGeometry( 0.2, 0.4, 0.2 ), new T.MeshStandardMaterial(), 4 );
		inst.castShadow = true;
		scene.add( a, b, inst );
		return { a, b, inst, tex };

	},
	step( f, { a, b, inst, rs } ) {

		b.position.x = 1 + 0.2 * Math.sin( f );
		const m = new T.Matrix4();
		for ( let i = 0; i < 4; i ++ ) inst.setMatrixAt( i, m.makeTranslation( - 1 + i * 0.4, 0.4 + 0.1 * Math.sin( f + i ), 1 ) );
		inst.instanceMatrix.needsUpdate = true;
		if ( f === 3 ) a.material.map = alphaChecker( true, 10 );
		if ( f === 5 ) a.material.alphaTest = 0.2;
		if ( f === 7 ) {

			rs[ 0 ].dispose(); rs[ 0 ] = null;

		}

	},
} ) );

test( 'adv: global clipping planes and a clipping group added mid-session', () => advRun( {
	frames: 10,
	setup( { scene } ) {

		const a = box( - 1, 0, new T.MeshStandardMaterial() );
		const b = box( 1, 0, new T.MeshStandardMaterial() );
		scene.add( a, b );
		return { a, b };

	},
	step( f, { rs, scene, b } ) {

		if ( f === 3 ) rs[ 0 ].clippingPlanes = [ new T.Plane( new T.Vector3( 0, - 1, 0 ), 0.7 ) ];
		if ( f === 5 ) rs[ 0 ].clippingPlanes = [];
		if ( f === 6 ) {

			const g = new T.ClippingGroup(); g.clippingPlanes = [ new T.Plane( new T.Vector3( - 1, 0, 0 ), 1.0 ) ]; scene.remove( b ); g.add( b ); scene.add( g );

		}

	},
} ) );

test( 'adv: material swapped between casters and shared material edited', () => advRun( {
	frames: 10,
	setup( { scene } ) {

		const m1 = new T.MeshStandardMaterial( { alphaMap: alphaChecker( false, 10 ), alphaTest: 0.5 } );
		const m2 = new T.MeshStandardMaterial();
		const a = box( - 1, 0, m1, new T.PlaneGeometry( 1.2, 1.2 ) ); a.rotation.x = - 1.2;
		const b = box( 1, 0, m2, new T.PlaneGeometry( 1.2, 1.2 ) ); b.rotation.x = - 1.2;
		scene.add( a, b );
		return { a, b, m1, m2 };

	},
	step( f, { a, b, m1, m2 } ) {

		if ( f === 2 ) {

			a.material = m2; b.material = m1;

		}

		if ( f === 4 ) {

			m1.alphaMap.offset.set( 0.25, 0 );

		}

		if ( f === 5 ) {

			m1.alphaMap.matrixAutoUpdate = false; m1.alphaMap.matrix.setUvTransform( 0.1, 0.2, 2, 1, 0.3, 0, 0 );

		}

		if ( f === 6 ) {

			m1.alphaMap.image.data.fill( 255 ); m1.alphaMap.needsUpdate = true;

		}

		if ( f === 7 ) {

			a.receiveShadow = true;

		}

		if ( f === 8 ) {

			a.onBeforeShadow = () => {};

		}

	},
} ) );

test( 'adv: two small instanced meshes, one program, moving independently', () => advRun( {
	frames: 8,
	setup( { scene } ) {

		const g = new T.BoxGeometry( 0.2, 0.4, 0.2 );
		const mk = ( z ) => {

			const m = new T.InstancedMesh( g, new T.MeshStandardMaterial(), 4 ); m.castShadow = true; m.position.z = z; scene.add( m ); return m;

		};

		const p = mk( - 1 ), q2 = mk( 1 );
		return { p, q2 };

	},
	step( f, { p, q2 } ) {

		const m = new T.Matrix4();
		for ( let i = 0; i < 4; i ++ ) {

			p.setMatrixAt( i, m.makeTranslation( - 1 + i * 0.5, 0.3 + 0.1 * Math.sin( f + i ), 0 ) ); q2.setMatrixAt( i, m.makeTranslation( - 1 + i * 0.5 + 0.2 * Math.cos( f ), 0.3, 0 ) );

		}

		p.instanceMatrix.needsUpdate = true;
		if ( f % 2 === 0 ) q2.instanceMatrix.needsUpdate = true;

	},
	after( { p, rs } ) {

		const rec = fastRecordsOf( rs[ 0 ], p )[ 0 ];
		if ( ! rec || ! rec.renderObject ) return null;
		return rec.renderObject.getBindings().map( ( g ) => g.name + ':' + ( g.bindings[ 0 ] && g.bindings[ 0 ].groupNode.shared ) + ':' + g.bindings.map( ( b ) => b.name + ( b.isUniformBuffer ? '(UB)' : '' ) ).join( '|' ) );

	},
} ) );

test( 'adv: index replaced on the same geometry', () => advRun( {
	frames: 8,
	setup( { scene } ) {

		const g = new T.PlaneGeometry( 1.4, 1.4, 4, 4 );
		const a = box( 0, 0, new T.MeshStandardMaterial( { side: T.DoubleSide } ), g ); a.rotation.x = - 1.3; a.name = 'a';
		scene.add( a );
		return { a, g, log: [] };

	},
	step( f, { g, rs, log } ) {

		if ( f === 0 && rs[ 0 ].backend.shadowFastDraw ) {

			const d = rs[ 0 ].backend.shadowFastDraw; rs[ 0 ].backend.shadowFastDraw = function ( rec, cw ) {

				if ( rec.renderObject.object.name === 'a' ) log.push( f ); return d.call( this, rec, cw );

			};

		}

		if ( f === 3 ) g.setIndex( new T.BufferAttribute( g.index.array.slice( 0, g.index.count / 2 ), 1 ) );
		if ( f === 5 ) g.setIndex( null );
		if ( f === 6 ) {

			const idx = new T.Uint32BufferAttribute( new Uint32Array( [ 0, 1, 5, 1, 6, 5, 2, 3, 7 ] ), 1 ); g.setIndex( idx );

		}

		log.f = f;

	},
	after( { log } ) {

		return { fastFrames: log.join( ',' ) };

	},
} ) );

test( 'adv: kill switch toggled mid-session with changes while off', () => advRun( {
	frames: 12,
	setup( { scene } ) {

		const a = box( - 1, 0, new T.MeshStandardMaterial( { alphaMap: alphaChecker( false, 10 ), alphaTest: 0.5 } ), new T.PlaneGeometry( 1.2, 1.2, 2, 2 ) ); a.rotation.x = - 1.2;
		const b = box( 1, 0, new T.MeshStandardMaterial() );
		scene.add( a, b );
		return { a, b };

	},
	step( f, { a, b, rs } ) {

		if ( f === 2 && rs[ 0 ].iwsdkPerf ) rs[ 0 ].iwsdkPerf.glShadowFast = false;
		if ( f === 3 ) {

			a.material.alphaTest = 0.3; b.position.x = 1.3; const p = a.geometry.attributes.position; p.setZ( 4, 0.3 ); p.needsUpdate = true; a.material.alphaMap.offset.set( 0.3, 0 );

		}

		if ( f === 4 ) {

			b.material.side = T.DoubleSide;

		}

		if ( f === 5 && rs[ 0 ].iwsdkPerf ) rs[ 0 ].iwsdkPerf.glShadowFast = mode !== 'off' && mode !== 'original' && mode !== 'noShadowFast';
		if ( f === 7 && rs[ 0 ].iwsdkPerf ) rs[ 0 ].iwsdkPerf.glShadowFast = false;
		if ( f === 8 ) {

			a.material.alphaTest = 0.6; b.rotation.y = 0.5;

		}

		if ( f === 9 && rs[ 0 ].iwsdkPerf ) rs[ 0 ].iwsdkPerf.glShadowFast = mode !== 'off' && mode !== 'original' && mode !== 'noShadowFast';

	},
} ) );


// Removed casters, an unloaded level and a removed light leave no fast records, caster list entries or arena slots
// (a render context's caster list used to keep the records of casters that left, with their objects, materials,
// geometry, render objects and arena slots). `_shadowFastKeep` (frames a record is kept without a draw) is lowered
// so the test needs a few frames only.
test( 'shadow fast: removed casters and unloaded levels leave no records or arena slots', async () => {

	const renderer = await makeRenderer();
	renderer._shadowFastKeep = 3;
	const ctx = advScene();
	const { scene, camera } = ctx;
	const level = ( n, z0 ) => {

		const list = [];
		for ( let i = 0; i < n; i ++ ) {

			const m = box( - 2.5 + ( i % 8 ) * 0.7, z0 + Math.floor( i / 8 ) * 0.8, new T.MeshStandardMaterial(), new T.BoxGeometry( 0.2, 0.5, 0.2 ) );
			list.push( m );
			scene.add( m );

		}

		return list;

	};

	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	const draw = async ( frames ) => {

		for ( let f = 0; f < frames; f ++ ) {

			await nextFrame();
			renderer.render( scene, camera );
			hash = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ), hash );

		}

	};

	// what the renderer still holds of a set of (removed) casters: records, caster list entries, records with slots
	const held = ( objects ) => {

		const set = new Set( objects );
		let records = 0, slots = 0, listed = 0;
		for ( const o of objects ) {

			const rs = fastRecordsOf( renderer, o );
			records += rs.length;
			for ( const r of rs ) if ( r.groups ) slots ++;

		}

		const passes = renderer._shadowFastPassList || [];
		for ( const pass of passes ) {

			for ( const r of pass.list ) if ( r && set.has( r.object ) ) listed ++;
			for ( const r of pass.records || [] ) if ( set.has( r.object ) ) {

				records ++; if ( r.groups ) slots ++;

			}

		}

		return { records, slots, listed };

	};

	const first = level( 40, - 2 );
	await draw( 4 );
	const fast = shadowFastOn && backend === 'webgl';
	if ( fast ) assert( fastRecordsOf( renderer, first[ 39 ] ).length > 0, 'no records built' );
	const removed = first.slice( 0, 36 );
	for ( const m of removed ) scene.remove( m );
	await draw( 8 );
	const afterRemove = held( removed );
	if ( fast ) assert( afterRemove.records === 0 && afterRemove.slots === 0 && afterRemove.listed === 0, `removed casters still held: ${JSON.stringify( afterRemove )}` );
	// level unload: every caster and the spot light go, a new level and a new spot light come
	const rest = first.slice( 36 );
	for ( const m of rest ) scene.remove( m );
	scene.remove( ctx.lights[ 1 ] );
	ctx.lights[ 1 ].dispose();
	const spot = new T.SpotLight( 0xffffff, 40, 20, 0.7 );
	spot.position.set( 2, 4, 1 );
	spot.castShadow = true;
	spot.shadow.mapSize.set( 128, 128 );
	scene.add( spot );
	const second = level( 10, 0 );
	await draw( 8 );
	const afterUnload = held( first );
	let passes = 0;
	if ( fast ) {

		assert( afterUnload.records === 0 && afterUnload.slots === 0 && afterUnload.listed === 0, `unloaded level still held: ${JSON.stringify( afterUnload )}` );
		passes = ( renderer._shadowFastPassList || [] ).length;
		assert( passes === 2, `live passes ${passes} (expected 2: directional + new spot)` );
		assert( fastRecordsOf( renderer, second[ 0 ] ).length === 2, 'records of the new level' );

	}

	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

} );

// Shadow maps of one format share a render context (RenderContexts.get() does not key on the render target): two
// directional lights must keep their own records, not rebuild every caster's record in every render.
test( 'shadow fast: two shadow maps of one format keep their records', async () => {

	const renderer = await makeRenderer();
	const { scene, camera } = advScene( { spot: false } );
	const light = new T.DirectionalLight( 0xffffff, 1.5 );
	light.position.set( - 2, 5, 2 );
	light.castShadow = true;
	light.shadow.bias = 0;
	light.shadow.mapSize.set( 256, 256 );
	Object.assign( light.shadow.camera, { left: - 3, right: 3, top: 3, bottom: - 3 } );
	light.shadow.camera.updateProjectionMatrix();
	scene.add( light );
	const casters = [];
	for ( let i = 0; i < 12; i ++ ) casters.push( box( - 2 + ( i % 4 ) * 1.2, - 1.5 + Math.floor( i / 4 ) * 1.2, new T.MeshStandardMaterial() ) );
	scene.add( ...casters );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	const stats = renderer._shadowFastStats;
	let built = 0;
	for ( let f = 0; f < 12; f ++ ) {

		if ( f === 4 && stats ) built = stats.built;
		await nextFrame();
		casters[ f % 12 ].position.y = 0.4 + 0.1 * ( f % 3 );
		renderer.render( scene, camera );
		hash = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ), hash );

	}

	let detail = null;
	if ( shadowFastOn && backend === 'webgl' ) {

		const rebuilt = stats.built - built;
		detail = { fast: stats.fast, rebuilt };
		assert( stats.fast > 0, `no fast draws: ${JSON.stringify( detail )}` );
		assert( rebuilt === 0, `records rebuilt in steady state: ${JSON.stringify( detail )}` );
		assert( fastRecordsOf( renderer, casters[ 0 ] ).length === 2, 'one record per shadow map' );

	}

	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify, detail };

} );

// Records are dropped also when no shadow render with casters follows: the scene's only shadow light and its
// casters removed (no lean shadow render at all any more), the records' arena slots released.
test( 'shadow fast: records dropped when no shadow render follows', async () => {

	const renderer = await makeRenderer();
	renderer._shadowFastKeep = 3;
	const { scene, camera, lights } = advScene( { spot: false } );
	const casters = [];
	for ( let i = 0; i < 8; i ++ ) casters.push( box( - 2 + i * 0.6, 0, new T.MeshStandardMaterial() ) );
	scene.add( ...casters );
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let hash = 2166136261;
	const draw = async ( frames ) => {

		for ( let f = 0; f < frames; f ++ ) {

			await nextFrame();
			renderer.render( scene, camera );
			hash = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ), hash );

		}

	};

	await draw( 4 );
	const fast = shadowFastOn && backend === 'webgl';
	if ( fast ) assert( fastRecordsOf( renderer, casters[ 0 ] ).length > 0, 'no records built' );
	for ( const m of casters ) scene.remove( m );
	scene.remove( lights[ 0 ] );
	lights[ 0 ].dispose();
	await draw( 8 );
	let detail = null;
	if ( fast ) {

		const records = casters.reduce( ( n, o ) => n + fastRecordsOf( renderer, o ).length, 0 );
		detail = { records, passes: renderer._shadowFastPassList.length };
		assert( records === 0 && detail.passes === 0, `still held: ${JSON.stringify( detail )}` );

	}

	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify, detail };

} );

// Nothing the fast path keeps is an enumerable property: not on casters (records are renderer-owned), not on the
// renderer-internal objects it marks (node builder states, bind groups, render objects).
test( 'shadow fast: no enumerable properties on casters or renderer objects', async () => {

	const renderer = await makeRenderer();
	const ctx = advScene();
	const a = box( - 1, 0, new T.MeshStandardMaterial() );
	const b = box( 1, 0, new T.MeshStandardMaterial() );
	ctx.scene.add( a, b );
	for ( let f = 0; f < 4; f ++ ) {

		await nextFrame();
		renderer.render( ctx.scene, ctx.camera );

	}

	const bad = [];
	const check = ( o, what ) => {

		if ( ! o ) return;
		for ( const k of Object.keys( o ) ) if ( k.startsWith( '_shadowFast' ) ) bad.push( what + '.' + k );

	};

	for ( const o of [ a, b ] ) {

		check( o, 'caster' );
		for ( const k of Object.getOwnPropertyNames( o ) ) if ( k.startsWith( '_shadowFast' ) ) bad.push( 'caster own ' + k );

	}

	const fast = shadowFastOn && backend === 'webgl';
	const recs = fastRecordsOf( renderer, b );
	if ( fast ) assert( recs.length > 0 && recs[ 0 ].ok === true, 'no record' );
	for ( const r of recs ) {

		if ( ! r.renderObject ) continue;
		check( r.renderObject, 'renderObject' );
		check( r.renderObject.getNodeBuilderState(), 'nodeBuilderState' );
		for ( const g of r.renderObject.getBindings() ) check( g, 'bindGroup' );

	}

	assert( bad.length === 0, bad.join( ', ' ) );
	renderer.dispose();
	return 'ok';

} );

// shadowsFirst updates the shadow nodes of the receivers' render objects from earlier renders. Those must not be used
// once they are stale: after a shadow map type change (PCF -> VSM -> PCF; the receivers are rebuilt in this render),
// after shadowMap.enabled is turned off, and for a light removed from the scene. Pixels and the casters'
// onBeforeShadow calls must match the nested path.
test( 'shadow updates: shadow map type, shadowMap.enabled and light removal', async () => {

	const renderer = await makeRenderer();
	const ctx = shadowScene();
	const rt = new T.RenderTarget( 64, 64, { depthBuffer: true } );
	renderer.setRenderTarget( rt );
	let calls = 0;
	ctx.casters[ 1 ].onBeforeShadow = () => calls ++;
	const steps = [];
	let hash = 2166136261;
	for ( let f = 0; f < 12; f ++ ) {

		await nextFrame();
		step( ctx, f );
		if ( f === 3 ) renderer.shadowMap.type = T.VSMShadowMap;
		if ( f === 5 ) renderer.shadowMap.type = T.PCFShadowMap;
		if ( f === 7 ) renderer.shadowMap.enabled = false;
		if ( f === 8 ) renderer.shadowMap.enabled = true;
		if ( f === 10 ) ctx.scene.remove( ctx.light );
		renderer.render( ctx.scene, ctx.camera );
		hash = hashPixels( await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 ), hash );
		steps.push( calls );

	}

	const verify = verifyStats( renderer );
	rt.dispose();
	renderer.dispose();
	return { hash: `${ hash.toString( 16 ) } calls ${ steps.join( ',' ) }`, verify };

} );

// glKick: a kick restores WebGLState's current program. When the material of a frame's last draw is disposed, its
// program is deleted; a kick before the next frame's first draw must not bind it again (GL error). Draw counts vary so
// that the kicks (every 8 draws with kick0, every 8 draws and 0.25 ms by default) land at the start of a frame.
test( 'kick: program of the last draw deleted between frames', async () => {

	const renderer = await makeRenderer();
	const gl = renderer.backend.gl;
	const g = gridScene( 8 );
	const rt = new T.RenderTarget( 64, 64 ); // no output pass: the frame's last draw is the scene's (as in XR)
	renderer.setRenderTarget( rt );
	const errors = [];
	for ( let n = 0; n < 24; n ++ ) {

		await nextFrame();
		const material = new T.MeshBasicNodeMaterial();
		material.colorNode = color( 0x204080 ).add( n / 100 ); // a program of its own
		const last = new T.Mesh( g.geometry, material );
		last.renderOrder = 10;
		g.scene.add( last );
		for ( let i = 0; i < g.meshes.length; i ++ ) g.meshes[ i ].visible = i <= n % 8;
		const t0 = performance.now();
		while ( performance.now() - t0 < 0.3 ); // past the default kick interval
		renderer.render( g.scene, g.camera );
		g.scene.remove( last );
		material.dispose();
		const err = gl.getError();
		if ( err !== gl.NO_ERROR ) errors.push( `frame ${ n }: 0x${ err.toString( 16 ) }` );

	}

	assert( errors.length === 0, `GL errors: ${ errors.join( ', ' ) }` );
	rt.dispose();
	renderer.dispose();
	return 'ok';

}, { webglOnly: true } );

// glArena: a VAO released while draws are recorded (a geometry swapped to an uploaded one in an open batch) must be
// deleted in command order, through the recorder: the recorder stands in for the context then.
test( 'draw: VAO released inside an arena batch', async () => {

	const renderer = await makeRenderer();
	const g = gridScene( 16 );
	const geoA = new T.BoxGeometry( 0.6, 0.6, 0.6 );
	const geoB = new T.SphereGeometry( 0.4, 8, 6 );
	const material = new T.MeshStandardMaterial( { color: 0xffcc00 } );
	const m = new T.Mesh( geoA, material ); // the only user of geoA's VAO
	const k = new T.Mesh( geoB, material ); // uploads geoB and keeps its VAO
	m.position.set( - 1, 0, 2 );
	k.position.set( 1, 0, 2 );
	m.renderOrder = k.renderOrder = 1; // drawn after the moving grid (their arena writes open the batch)
	g.scene.add( m, k );
	let hash = 2166136261;
	for ( let f = 0; f < 10; f ++ ) {

		await nextFrame();
		g.move( f, 1 );
		m.rotation.y = k.rotation.y = f * 0.2;
		if ( f === 5 ) m.geometry = geoB;
		if ( f === 7 ) m.geometry = geoA;
		renderer.render( g.scene, g.camera );
		hash = hashPixels( readCanvas( renderer ), hash );

	}

	const err = renderer.backend.gl.getError();
	assert( err === renderer.backend.gl.NO_ERROR, `GL error 0x${err.toString( 16 )}` );
	const verify = verifyStats( renderer );
	renderer.dispose();
	return { hash: hash.toString( 16 ), verify };

}, { webglOnly: true } );

async function main() {

	state.info.shadowsFirst = shadowsFirst;
	for ( const c of cases ) {

		if ( only && c.name !== only && ! ( only.endsWith( '*' ) && c.name.startsWith( only.slice( 0, - 1 ) ) ) ) continue;
		if ( c.webglOnly && backend !== 'webgl' ) {

			state.results.push( {
				name: c.name,
				status: 'skipped',
				detail: 'WebGL 2 backend only',
			} );
			continue;

		}

		const t0 = performance.now();
		try {

			const detail = await c.fn();
			state.results.push( {
				name: c.name,
				status: 'pass',
				ms: Math.round( performance.now() - t0 ),
				detail,
			} );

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
