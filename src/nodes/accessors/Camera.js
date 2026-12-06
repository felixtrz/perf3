import { uniform } from '../core/UniformNode.js';
import { renderGroup, sharedUniformGroup } from '../core/UniformGroupNode.js';
import { Vector3 } from '../../math/Vector3.js';
import { Fn, vec4 } from '../tsl/TSLBase.js';
import { uniformArray } from './UniformArrayNode.js';
import { builtin } from './BuiltinNode.js';
import { screenSize } from '../display/ScreenNode.js';
import { warnOnce } from '../../utils.js';

// Cache single-camera uniforms globally. Array uniforms are cached per renderer and
// camera count so cameras with different array sizes cannot overwrite each other's
// buffers, while builders with matching counts still share them.

const _cameraArrays = /*@__PURE__*/ new WeakMap();

function getCameraArray( renderer, camera, name, create ) {

	let arrays = _cameraArrays.get( renderer );

	if ( arrays === undefined ) {

		arrays = new Map();
		_cameraArrays.set( renderer, arrays );

	}

	const key = name + ':' + camera.cameras.length;

	let array = arrays.get( key );

	if ( array === undefined ) {

		array = create( camera );
		arrays.set( key, array );

	}

	return array;

}

/**
 * perf3-gl `mvLights`: creates the view matrices uniform of an array camera's sub-cameras (shared by
 * cameraViewMatrix and cameraViewUniform()).
 *
 * @private
 * @param {ArrayCamera} camera - The array camera.
 * @return {UniformArrayNode} The view matrices.
 */
function createCameraViewMatrices( camera ) {

	const values = camera.cameras.map( ( subCamera ) => subCamera.matrixWorldInverse );

	return uniformArray( values ).setGroup( renderGroup ).setName( 'cameraViewMatrices' ).onRenderUpdate( ( { camera }, self ) => {

		for ( let i = 0; i < camera.cameras.length; i ++ ) {

			self.array[ i ] = camera.cameras[ i ].matrixWorldInverse;

		}

		if ( self.iwsdkSharedRotation === true && sameViewRotation( camera ) === false ) {

			warnOnce( 'perf3-gl mvLights: the rotations of the two views differ since the programs were built, which share the light directions of the first view. Set __iwsdkPerf = { mvLights: false } on this device.' );

		}

	} );

}

/**
 * perf3-gl `mvLights`: whether the two sub-cameras of an array camera have bitwise equal view rotations.
 *
 * @private
 * @param {ArrayCamera} camera - The array camera.
 * @return {boolean} Whether the rotations are equal.
 */
function sameViewRotation( camera ) {

	if ( camera.cameras.length !== 2 ) return false;

	const a = camera.cameras[ 0 ].matrixWorldInverse.elements;
	const b = camera.cameras[ 1 ].matrixWorldInverse.elements;

	return a[ 0 ] === b[ 0 ] && a[ 1 ] === b[ 1 ] && a[ 2 ] === b[ 2 ] && a[ 4 ] === b[ 4 ] && a[ 5 ] === b[ 5 ] && a[ 6 ] === b[ 6 ] && a[ 8 ] === b[ 8 ] && a[ 9 ] === b[ 9 ] && a[ 10 ] === b[ 10 ];

}

let _cameraProjectionMatrixBase = null;

let _cameraProjectionMatrixInverseBase = null;

let _cameraViewMatrixBase = null;

let _cameraWorldMatrixBase = null;

let _cameraNormalMatrixBase = null;

let _cameraPositionBase = null;

let _cameraViewportBase = null;

/**
 * TSL object that represents the current `index` value of the camera if used ArrayCamera.
 *
 * @tsl
 * @type {UniformNode<uint>}
 */
export const cameraIndex = /*@__PURE__*/ uniform( 0, 'uint' ).setName( 'u_cameraIndex' ).setGroup( sharedUniformGroup( 'cameraIndex' ) ).toVarying( 'v_cameraIndex' );

/**
 * TSL object that represents the `near` value of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<float>}
 */
export const cameraNear = /*@__PURE__*/ uniform( 'float' ).setName( 'cameraNear' ).setGroup( renderGroup ).onRenderUpdate( ( { camera } ) => camera.near );

/**
 * TSL object that represents the `far` value of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<float>}
 */
export const cameraFar = /*@__PURE__*/ uniform( 'float' ).setName( 'cameraFar' ).setGroup( renderGroup ).onRenderUpdate( ( { camera } ) => camera.far );

/**
 * TSL object that represents the projection matrix of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<mat4>}
 */
export const cameraProjectionMatrix = /*@__PURE__*/ ( Fn( ( { camera, renderer, multiview } ) => {

	let cameraProjectionMatrix;

	if ( camera.isArrayCamera && camera.cameras.length > 0 ) {

		const cameraArray = getCameraArray( renderer, camera, 'cameraProjectionMatrices', ( camera ) => {

			const values = camera.cameras.map( ( subCamera ) => subCamera.projectionMatrix );

			return uniformArray( values ).setGroup( renderGroup ).setName( 'cameraProjectionMatrices' ).onRenderUpdate( ( { camera }, self ) => {

				for ( let i = 0; i < camera.cameras.length; i ++ ) {

					self.array[ i ] = camera.cameras[ i ].projectionMatrix;

				}

			} );

		} );

		cameraProjectionMatrix = cameraArray.element( camera.isMultiViewCamera && multiview === true ? builtin( 'gl_ViewID_OVR' ) : cameraIndex );

	} else {

		if ( _cameraProjectionMatrixBase === null ) {

			_cameraProjectionMatrixBase = uniform( camera.projectionMatrix ).setName( 'cameraProjectionMatrix' ).setGroup( renderGroup ).onRenderUpdate( ( { camera } ) => camera.projectionMatrix );

		}

		cameraProjectionMatrix = _cameraProjectionMatrixBase;

	}

	return cameraProjectionMatrix;

} ).once() )();

/**
 * TSL object that represents the inverse projection matrix of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<mat4>}
 */
export const cameraProjectionMatrixInverse = /*@__PURE__*/ ( Fn( ( { camera, renderer, multiview } ) => {

	let cameraProjectionMatrixInverse;

	if ( camera.isArrayCamera && camera.cameras.length > 0 ) {

		const cameraArray = getCameraArray( renderer, camera, 'cameraProjectionMatricesInverse', ( camera ) => {

			const values = camera.cameras.map( ( subCamera ) => subCamera.projectionMatrixInverse );

			return uniformArray( values ).setGroup( renderGroup ).setName( 'cameraProjectionMatricesInverse' ).onRenderUpdate( ( { camera }, self ) => {

				for ( let i = 0; i < camera.cameras.length; i ++ ) {

					self.array[ i ] = camera.cameras[ i ].projectionMatrixInverse;

				}

			} );

		} );

		cameraProjectionMatrixInverse = cameraArray.element( camera.isMultiViewCamera && multiview === true ? builtin( 'gl_ViewID_OVR' ) : cameraIndex );

	} else {

		if ( _cameraProjectionMatrixInverseBase === null ) {

			_cameraProjectionMatrixInverseBase = uniform( camera.projectionMatrixInverse ).setName( 'cameraProjectionMatrixInverse' ).setGroup( renderGroup ).onRenderUpdate( ( { camera } ) => camera.projectionMatrixInverse );

		}

		cameraProjectionMatrixInverse = _cameraProjectionMatrixInverseBase;

	}

	return cameraProjectionMatrixInverse;

} ).once() )();

/**
 * TSL object that represents the view matrix of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<mat4>}
 */
export const cameraViewMatrix = /*@__PURE__*/ ( Fn( ( { camera, renderer, multiview } ) => {

	let cameraViewMatrix;

	if ( camera.isArrayCamera && camera.cameras.length > 0 ) {

		const cameraArray = getCameraArray( renderer, camera, 'cameraViewMatrices', createCameraViewMatrices );

		cameraViewMatrix = cameraArray.element( camera.isMultiViewCamera && multiview === true ? builtin( 'gl_ViewID_OVR' ) : cameraIndex );

	} else {

		if ( _cameraViewMatrixBase === null ) {

			_cameraViewMatrixBase = uniform( camera.matrixWorldInverse ).setName( 'cameraViewMatrix' ).setGroup( renderGroup ).onRenderUpdate( ( { camera } ) => camera.matrixWorldInverse );

		}

		cameraViewMatrix = _cameraViewMatrixBase;

	}

	return cameraViewMatrix;

} ).once() )();

/**
 * perf3-gl `mvLights`: `fn( viewMatrix )` for the current view, for a `fn` that returns a vec3.
 *
 * With multiview (OVR_multiview) on the WebGL 2 backend: if `rotationOnly` (`fn` uses only the rotation of the view
 * matrix, e.g. a direction) and the two views' rotations are bitwise equal, `fn` of the first view's matrix, which
 * has the same bits as `fn` of either view and does not depend on the view. Otherwise `fn` is applied to each view's
 * matrix and the result is selected component-wise by `gl_ViewID_OVR` (GLSL `mix( a, b, bvec3 )`, an exact select).
 * Either way a uniform-only `fn` stays uniform-only, so the GPU can compute it once per draw instead of per fragment
 * (`cameraViewMatrices[ gl_ViewID_OVR ]` makes it depend on the view). Without multiview `fn( cameraViewMatrix )`.
 *
 * @tsl
 * @function
 * @param {function(Node<mat4>): Node<vec3>} fn - The value for a view matrix.
 * @param {boolean} [rotationOnly=false] - Whether `fn` uses only the rotation of the view matrix.
 * @return {Node<vec3>} The value for the current view.
 */
export const cameraViewUniform = ( fn, rotationOnly = false ) => Fn( ( { camera, renderer, multiview } ) => {

	if ( multiview === true && camera.isMultiViewCamera === true && camera.cameras.length === 2 && renderer.backend.isWebGLBackend === true && renderer.iwsdkPerf.mvLights === true ) {

		const views = getCameraArray( renderer, camera, 'cameraViewMatrices', createCameraViewMatrices );

		if ( rotationOnly === true && sameViewRotation( camera ) === true ) {

			views.iwsdkSharedRotation = true;

			return fn( views.element( 0 ) );

		}

		const firstView = builtin( 'gl_ViewID_OVR' ).toUint().equal( 0 ).toBVec3();

		return firstView.select( fn( views.element( 0 ) ), fn( views.element( 1 ) ) );

	}

	return fn( cameraViewMatrix );

} )();

/**
 * TSL object that represents the world matrix of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<mat4>}
 */
export const cameraWorldMatrix = /*@__PURE__*/ ( Fn( ( { camera, renderer, multiview } ) => {

	let cameraWorldMatrix;

	if ( camera.isArrayCamera && camera.cameras.length > 0 ) {

		const cameraArray = getCameraArray( renderer, camera, 'cameraWorldMatrices', ( camera ) => {

			const values = camera.cameras.map( ( subCamera ) => subCamera.matrixWorld );

			return uniformArray( values ).setGroup( renderGroup ).setName( 'cameraWorldMatrices' ).onRenderUpdate( ( { camera }, self ) => {

				for ( let i = 0; i < camera.cameras.length; i ++ ) {

					self.array[ i ] = camera.cameras[ i ].matrixWorld;

				}

			} );

		} );

		cameraWorldMatrix = cameraArray.element( camera.isMultiViewCamera && multiview === true ? builtin( 'gl_ViewID_OVR' ) : cameraIndex );

	} else {

		if ( _cameraWorldMatrixBase === null ) {

			_cameraWorldMatrixBase = uniform( camera.matrixWorld ).setName( 'cameraWorldMatrix' ).setGroup( renderGroup ).onRenderUpdate( ( { camera } ) => camera.matrixWorld );

		}

		cameraWorldMatrix = _cameraWorldMatrixBase;

	}

	return cameraWorldMatrix;

} ).once() )();

/**
 * TSL object that represents the normal matrix of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<mat3>}
 */
export const cameraNormalMatrix = /*@__PURE__*/ ( Fn( ( { camera, renderer, multiview } ) => {

	let cameraNormalMatrix;

	if ( camera.isArrayCamera && camera.cameras.length > 0 ) {

		const cameraArray = getCameraArray( renderer, camera, 'cameraNormalMatrices', ( camera ) => {

			const values = camera.cameras.map( ( subCamera ) => subCamera.normalMatrix );

			return uniformArray( values ).setGroup( renderGroup ).setName( 'cameraNormalMatrices' ).onRenderUpdate( ( { camera }, self ) => {

				for ( let i = 0; i < camera.cameras.length; i ++ ) {

					self.array[ i ] = camera.cameras[ i ].normalMatrix;

				}

			} );

		} );

		cameraNormalMatrix = cameraArray.element( camera.isMultiViewCamera && multiview === true ? builtin( 'gl_ViewID_OVR' ) : cameraIndex );

	} else {

		if ( _cameraNormalMatrixBase === null ) {

			_cameraNormalMatrixBase = uniform( camera.normalMatrix ).setName( 'cameraNormalMatrix' ).setGroup( renderGroup ).onRenderUpdate( ( { camera } ) => camera.normalMatrix );

		}

		cameraNormalMatrix = _cameraNormalMatrixBase;

	}

	return cameraNormalMatrix;

} ).once() )();

/**
 * TSL object that represents the position in world space of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<vec3>}
 */
export const cameraPosition = /*@__PURE__*/ ( Fn( ( { camera, renderer, multiview } ) => {

	let cameraPosition;

	if ( camera.isArrayCamera && camera.cameras.length > 0 ) {

		const cameraArray = getCameraArray( renderer, camera, 'cameraPositions', ( camera ) => {

			const positions = [];

			for ( let i = 0, l = camera.cameras.length; i < l; i ++ ) {

				positions.push( new Vector3() );

			}

			return uniformArray( positions ).setGroup( renderGroup ).setName( 'cameraPositions' ).onRenderUpdate( ( { camera }, self ) => {

				const subCameras = camera.cameras;
				const array = self.array;

				for ( let i = 0, l = subCameras.length; i < l; i ++ ) {

					array[ i ].setFromMatrixPosition( subCameras[ i ].matrixWorld );

				}

			} );

		} );

		cameraPosition = cameraArray.element( camera.isMultiViewCamera && multiview === true ? builtin( 'gl_ViewID_OVR' ) : cameraIndex );

	} else {

		if ( _cameraPositionBase === null ) {

			_cameraPositionBase = uniform( new Vector3() ).setName( 'cameraPosition' ).setGroup( renderGroup ).onRenderUpdate( ( { camera }, self ) => self.value.setFromMatrixPosition( camera.matrixWorld ) );

		}

		cameraPosition = _cameraPositionBase;

	}

	return cameraPosition;

} ).once() )();


/**
 * TSL object that represents the viewport of the camera used for the current render.
 *
 * @tsl
 * @type {UniformNode<vec4>}
 */
export const cameraViewport = /*@__PURE__*/ ( Fn( ( { camera, renderer, multiview } ) => {

	let cameraViewport;

	if ( camera.isArrayCamera && camera.cameras.length > 0 ) {

		const cameraArray = getCameraArray( renderer, camera, 'cameraViewports', ( camera ) => {

			const values = camera.cameras.map( ( subCamera ) => subCamera.viewport );

			return uniformArray( values, 'vec4' ).setGroup( renderGroup ).setName( 'cameraViewports' ).onRenderUpdate( ( { camera }, self ) => {

				for ( let i = 0; i < camera.cameras.length; i ++ ) {

					self.array[ i ] = camera.cameras[ i ].viewport;

				}

			} );

		} );

		cameraViewport = cameraArray.element( camera.isMultiViewCamera && multiview === true ? builtin( 'gl_ViewID_OVR' ) : cameraIndex );

	} else {

		if ( _cameraViewportBase === null ) {

			// Fallback for single camera
			_cameraViewportBase = vec4( 0, 0, screenSize.x, screenSize.y ).toConst( 'cameraViewport' );

		}

		cameraViewport = _cameraViewportBase;

	}

	return cameraViewport;

} ).once() )();
