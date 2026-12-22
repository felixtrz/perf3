// Browser-side tests of `WebGLRenderer` (three), run by run.js (`--suites webgl`). Results: window.__tests.
// Data that moves an object through a texture (bones, batch matrices, instance morphs) must be the current frame's when
// the object is drawn, and must be uploaded before the pass draws anything. The code path is the same with multiview
// (OCULUS_multiview, which desktop browsers lack) and without.

import * as T from 'three';

const q = new URLSearchParams( location.search );
const only = q.get( 'case' );
const state = { done: false, mode: q.get( 'mode' ) || 'on', backend: q.get( 'backend' ), results: [], info: {} };
window.__tests = state;

const cases = [];
const test = ( name, fn ) => cases.push( { name, fn } );

function assert( condition, message ) {

	if ( ! condition ) throw new Error( message );

}

const SIZE = 64;
const matrix = new T.Matrix4();
const box = () => new T.BoxGeometry( 0.5, 0.5, 0.1 );
const red = () => new T.MeshBasicMaterial( { color: 0xff0000 } );

// Each returns the object and move( x ), which moves it by x without touching its matrix.
const rigs = {

	SkinnedMesh() {

		const geometry = box(), count = geometry.attributes.position.count;
		const weights = new Float32Array( count * 4 );
		for ( let i = 0; i < count; i ++ ) weights[ i * 4 ] = 1;
		geometry.setAttribute( 'skinIndex', new T.Uint16BufferAttribute( new Uint16Array( count * 4 ), 4 ) );
		geometry.setAttribute( 'skinWeight', new T.BufferAttribute( weights, 4 ) );
		const bone = new T.Bone(), object = new T.SkinnedMesh( geometry, red() );
		object.add( bone );
		object.bind( new T.Skeleton( [ bone ] ) );
		return { object, move: ( x ) => bone.position.setX( x ) };

	},

	BatchedMesh() {

		const object = new T.BatchedMesh( 1, 100, 100, red() );
		const id = object.addInstance( object.addGeometry( box() ) );
		// its draw list is made (and uploaded) in the pass, when it changes
		return { object, inPass: 'first', move: ( x ) => object.setMatrixAt( id, matrix.makeTranslation( x, 0, 0 ) ) };

	},

	'InstancedMesh morph'() {

		const geometry = box(), count = geometry.attributes.position.count;
		const offsets = new Float32Array( count * 3 );
		for ( let i = 0; i < count; i ++ ) offsets[ i * 3 ] = 1;
		geometry.morphAttributes.position = [ new T.BufferAttribute( offsets, 3 ) ];
		geometry.morphTargetsRelative = true;
		const object = new T.InstancedMesh( geometry, red(), 1 ), source = new T.Mesh( geometry );
		object.setMatrixAt( 0, matrix.identity() );
		return { object, move: ( x ) => {

			source.morphTargetInfluences[ 0 ] = x;
			object.setMorphAt( 0, source );
			object.morphTexture.needsUpdate = true;

		} };

	},

	'BatchedMesh visibility'() {

		const object = new T.BatchedMesh( 2, 100, 100, red() ), geometry = object.addGeometry( box() );
		const ids = [ - 0.5, 0.5 ].map( ( x ) => {

			const id = object.addInstance( geometry );
			object.setMatrixAt( id, matrix.makeTranslation( x, 0, 0 ) );
			return id;

		} );
		return { object, inPass: true, move: ( x ) => ids.forEach( ( id, i ) => object.setVisibleAt( id, ( i === 1 ) === x > 0 ) ) };

	},

	'DataTexture uniform'() {

		const texture = new T.DataTexture( new Float32Array( 4 ), 1, 1, T.RGBAFormat, T.FloatType );
		const object = new T.Mesh( box(), new T.ShaderMaterial( {
			uniforms: { data: { value: texture } },
			vertexShader: 'uniform sampler2D data; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4( position + texelFetch( data, ivec2( 0 ), 0 ).xyz, 1.0 ); }',
			fragmentShader: 'void main() { gl_FragColor = vec4( 1.0, 0.0, 0.0, 1.0 ); }',
		} ) );
		return { object, inPass: true, move: ( x ) => {

			texture.image.data[ 0 ] = x;
			texture.needsUpdate = true;

		} };

	},

};

for ( const [ name, rig ] of Object.entries( rigs ) ) {

	test( `${name}: drawn with this frame's data`, () => {

		const renderer = new T.WebGLRenderer( { antialias: false } );
		renderer.setSize( SIZE, SIZE );
		const gl = renderer.getContext();
		const scene = new T.Scene(), camera = new T.OrthographicCamera( - 1, 1, 1, - 1, 0, 10 );
		camera.position.z = 5;
		// drawn first, so that an upload during the pass comes after a draw
		const first = new T.Mesh( new T.PlaneGeometry( 0.1, 0.1 ), new T.MeshBasicMaterial( { color: 0x0000ff } ) );
		first.position.set( 0, 0.9, 1 );
		first.renderOrder = - 1;
		const { object, move, inPass } = rig();
		object.frustumCulled = false;
		scene.add( first, object );

		let draws = 0, late = 0;
		for ( const key of [ 'drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced' ] ) {

			const base = gl[ key ];
			gl[ key ] = function () {

				draws ++; return base.apply( this, arguments );

			};

		}

		for ( const key of [ 'texImage2D', 'texSubImage2D' ] ) {

			const base = gl[ key ];
			gl[ key ] = function () {

				if ( draws > 0 ) late ++; return base.apply( this, arguments );

			};

		}

		const pixel = new Uint8Array( 4 );
		const redAt = ( x ) => {

			gl.readPixels( Math.round( ( x + 1 ) / 2 * SIZE ), SIZE / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel );
			return pixel[ 0 ] > 200;

		};

		for ( let frame = 0; frame < 6; frame ++ ) {

			const x = frame % 2 ? 0.5 : - 0.5;
			move( x );
			draws = late = 0;
			renderer.render( scene, camera );
			assert( redAt( x ), `frame ${frame}: not at its current position` );
			assert( ! redAt( - x ), `frame ${frame}: still at its previous position` );
			if ( inPass === undefined || ( inPass === 'first' && frame > 0 ) ) assert( late === 0, `frame ${frame}: ${late} uploads after the first draw` );

		}

		assert( gl.getError() === 0, 'GL error' );
		renderer.dispose();
		renderer.forceContextLoss();

	} );

}

// --- Multiview ------------------------------------------------------------------------------------------------------
// A real multiview pass on the desktop: Chrome with SwiftShader has OVR_multiview2, which stands in for Quest Browser's
// OCULUS_multiview (without the multisampling). Each view of one multiview pass must give the pixels of an ordinary
// render with that view's camera.

const SHAPES = [ new T.BoxGeometry( 0.3, 0.3, 0.3 ), new T.SphereGeometry( 0.18, 16, 12 ), new T.ConeGeometry( 0.18, 0.35, 12 ), new T.TorusGeometry( 0.13, 0.06, 8, 16 ) ];
const COLORS = [ 0xff4040, 0x40ff40, 0x4080ff, 0xffd020, 0xff40ff, 0x40ffff ];
const place = ( i, target ) => target.makeRotationY( i + 0.4 ).setPosition( ( i % 3 - 1 ) * 0.5, i < 3 ? 0.3 : - 0.3, - 2 - i * 0.05 );

function batch( parameters = {}, geometries = SHAPES, plain = false ) {

	const make = ( color ) => new ( parameters.wireframe ? T.MeshBasicMaterial : T.MeshStandardMaterial )( { ...parameters, color } );

	if ( plain ) {

		const group = new T.Group();
		COLORS.forEach( ( color, i ) => {

			const mesh = new T.Mesh( geometries[ i % 4 ], make( color ) );
			mesh.applyMatrix4( place( i, matrix ) );
			group.add( mesh );

		} );
		return group;

	}

	const mesh = new T.BatchedMesh( 6, 4000, 8000, make( 0xffffff ) );
	const ids = geometries.map( ( geometry ) => mesh.addGeometry( geometry ) );
	COLORS.forEach( ( color, i ) => {

		const id = mesh.addInstance( ids[ i % 4 ] );
		mesh.setMatrixAt( id, place( i, matrix ) );
		mesh.setColorAt( id, new T.Color( color ) );

	} );
	return mesh;

}

// each returns the object, and optionally the same content as plain meshes
const contents = {

	'plain meshes': () => [ batch( {}, SHAPES, true ) ],
	'BatchedMesh': () => [ batch(), batch( {}, SHAPES, true ) ],
	'BatchedMesh, transparent': () => [ batch( { transparent: true, opacity: 0.5 } ), batch( { transparent: true, opacity: 0.5 }, SHAPES, true ) ],
	'BatchedMesh, not sorted or culled': () => [ Object.assign( batch(), { sortObjects: false, perObjectFrustumCulled: false } ), batch( {}, SHAPES, true ) ],
	'BatchedMesh, not indexed': () => {

		const geometries = SHAPES.map( ( g ) => g.toNonIndexed() );
		return [ batch( {}, geometries ), batch( {}, geometries, true ) ];

	},
	'BatchedMesh, hidden and deleted instances': () => {

		const mesh = batch(), plain = batch( {}, SHAPES, true );
		mesh.setVisibleAt( 1, false );
		mesh.deleteInstance( 3 );
		plain.children[ 1 ].visible = plain.children[ 3 ].visible = false;
		return [ mesh, plain ];

	},
	'BatchedMesh, moved and rotated': () => {

		const objects = [ batch(), batch( {}, SHAPES, true ) ];
		for ( const object of objects ) {

			object.position.set( 0.5, 0.2, - 1 );
			object.rotation.z = 0.5;

		}

		return objects;

	},
	'SkinnedMesh': () => {

		const { object, move } = rigs.SkinnedMesh();
		object.position.z = - 2;
		move( 0.3 );
		return [ object ];

	},
	'InstancedMesh with morphs': () => {

		const { object, move } = rigs[ 'InstancedMesh morph' ]();
		object.position.z = - 2;
		move( 0.3 );
		return [ object ];

	},
	'transmission': () => {

		const group = batch( {}, SHAPES, true );
		const glass = new T.Mesh( new T.SphereGeometry( 0.3 ), new T.MeshPhysicalMaterial( { transmission: 1, roughness: 0.2 } ) );
		glass.position.z = - 1.5;
		group.add( glass );
		return [ group, null, 'draws' ];

	},

};

const VIEW = 96;

function multiviewRenderer() {

	const canvas = document.createElement( 'canvas' );
	const gl = canvas.getContext( 'webgl2', { antialias: false } );
	const extension = gl.getExtension( 'OVR_multiview2' );
	if ( extension === null ) return null;

	const getExtension = gl.getExtension;
	gl.getExtension = ( name ) => name === 'OCULUS_multiview' ? extension : getExtension.call( gl, name );
	const shaderSource = gl.shaderSource;
	gl.shaderSource = ( shader, source ) => shaderSource.call( gl, shader, source.replace( 'GL_OVR_multiview :', 'GL_OVR_multiview2 :' ) );

	const renderer = new T.WebGLRenderer( { canvas, context: gl, multiviewStereo: true } );
	renderer.setSize( VIEW, VIEW );
	const errors = [];
	renderer.debug.onShaderError = ( _gl, program, vertex, fragment ) => {

		const log = gl.getShaderInfoLog( vertex ) + gl.getShaderInfoLog( fragment );
		const line = Number( /0:(\d+)/.exec( log )?.[ 1 ] ), shader = gl.getShaderInfoLog( vertex ) ? vertex : fragment;
		errors.push( `"${gl.getShaderSource( shader ).split( '\n' )[ line - 1 ]}" ${log || gl.getProgramInfoLog( program )}` );

	};

	return { renderer, gl, errors };

}

for ( const [ name, content ] of Object.entries( contents ) ) {

	test( `multiview: ${name}`, () => {

		const context = multiviewRenderer();
		if ( context === null ) return 'skipped';
		const { renderer, gl, errors } = context;

		const cameras = [ - 1, 1 ].map( ( side ) => {

			const camera = new T.PerspectiveCamera( 60, 1, 0.1, 10 );
			camera.position.x = side * 0.1;
			camera.viewport = new T.Vector4( 0, 0, VIEW, VIEW );
			camera.updateMatrixWorld();
			return camera;

		} );
		const both = new T.ArrayCamera( cameras );
		both.projectionMatrix.copy( cameras[ 0 ].projectionMatrix );
		both.projectionMatrixInverse.copy( cameras[ 0 ].projectionMatrixInverse );

		const [ object, plain = null, check = 'pixels' ] = content();
		const scene = new T.Scene();
		scene.background = new T.Color( 0x203040 );
		const light = new T.DirectionalLight( 0xffffff, 2 );
		light.position.set( 1, 2, 3 );
		scene.add( new T.HemisphereLight( 0xffffff, 0x444444, 1 ), light, object );

		// set up as WebXRManager does: the color texture is made elsewhere (by the XR layer), the depth by the renderer
		const target = Object.assign( new T.WebGLRenderTarget( VIEW, VIEW, { depthTexture: new T.DepthTexture( VIEW, VIEW ), resolveDepthBuffer: false } ), { isWebGLMultiviewRenderTarget: true, numViews: 2, depthBuffer: false } );
		const color = gl.createTexture();
		gl.bindTexture( gl.TEXTURE_2D_ARRAY, color );
		gl.texStorage3D( gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, VIEW, VIEW, 2 );
		renderer.resetState();
		renderer.setRenderTargetTextures( target, color, undefined );
		const single = new T.WebGLRenderTarget( VIEW, VIEW );

		const pass = ( camera, multiview, to ) => {

			renderer.xr.enabled = renderer.xr.isMultiview = multiview;
			renderer.setRenderTarget( to );
			renderer.render( scene, camera );
			renderer.xr.enabled = false;

		};

		pass( both, true, target );
		assert( errors.length === 0, 'shader: ' + errors[ 0 ] );
		assert( gl.getError() === 0, 'GL error in the multiview pass' );

		const framebuffer = gl.createFramebuffer(), views = [];
		for ( let view = 0; view < 2; view ++ ) {

			gl.bindFramebuffer( gl.FRAMEBUFFER, framebuffer );
			gl.framebufferTextureLayer( gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, color, 0, view );
			views[ view ] = new Uint8Array( VIEW * VIEW * 4 );
			gl.readPixels( 0, 0, VIEW, VIEW, gl.RGBA, gl.UNSIGNED_BYTE, views[ view ] );

		}

		renderer.resetState();

		const compare = ( a, b, limit, what ) => {

			let different = 0;
			for ( let i = 0; i < a.length; i += 4 ) if ( Math.abs( a[ i ] - b[ i ] ) + Math.abs( a[ i + 1 ] - b[ i + 1 ] ) + Math.abs( a[ i + 2 ] - b[ i + 2 ] ) > 12 ) different ++;
			assert( different <= limit, `${what}: ${different} pixels differ` );
			return different;

		};

		const drawn = views[ 0 ].reduce( ( n, v, i ) => n + ( i % 4 === 0 && Math.abs( v - views[ 0 ][ 0 ] ) > 20 ), 0 );
		assert( drawn > 100, `nothing drawn (${drawn} pixels)` );
		let eyes = 0;
		for ( let i = 0; i < views[ 0 ].length; i ++ ) eyes += views[ 0 ][ i ] !== views[ 1 ][ i ];
		assert( eyes > 0, 'both views are the same' );

		const read = () => {

			const pixels = new Uint8Array( VIEW * VIEW * 4 );
			renderer.readRenderTargetPixels( single, 0, 0, VIEW, VIEW, pixels );
			return pixels;

		};

		const detail = {};
		if ( check === 'pixels' ) for ( let view = 0; view < 2; view ++ ) {

			pass( cameras[ view ], false, single );
			detail[ 'view' + view ] = compare( views[ view ], read(), 4, `view ${view} against a single render` );

		}

		if ( plain !== null ) {

			scene.remove( object );
			scene.add( plain );
			for ( let view = 0; view < 2; view ++ ) {

				pass( cameras[ view ], false, single );
				detail[ 'plain' + view ] = compare( views[ view ], read(), 4, `view ${view} against plain meshes` );

			}

		}

		assert( errors.length === 0, 'shader: ' + errors[ 0 ] );
		renderer.dispose();
		renderer.forceContextLoss();
		return { drawn, ...detail };

	} );

}

for ( const c of cases ) {

	if ( only && ! c.name.includes( only ) ) continue;
	const t0 = performance.now();
	const result = { name: c.name, status: 'pass' };
	try {

		const detail = c.fn();
		if ( detail === 'skipped' ) Object.assign( result, { status: 'skipped', detail: 'no OVR_multiview2' } );
		else result.detail = detail;

	} catch ( e ) {

		result.status = 'fail';
		result.detail = String( ( e && e.stack ) || e ).slice( 0, 2000 );

	}

	result.ms = Math.round( performance.now() - t0 );
	state.results.push( result );

}

state.done = true;
