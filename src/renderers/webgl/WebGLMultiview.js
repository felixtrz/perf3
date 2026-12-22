import { Matrix3 } from '../../math/Matrix3.js';
import { Matrix4 } from '../../math/Matrix4.js';

/**
 * The per-view matrix uniforms of programs that render both eyes in one pass with `OCULUS_multiview`.
 *
 * @private
 */
class WebGLMultiview {

	/**
	 * Constructs the multiview uniform helper.
	 *
	 * @param {WebGL2RenderingContext} gl - The rendering context.
	 * @param {Object} perf - The renderer's perf switches.
	 */
	constructor( gl, perf ) {

		this.gl = gl;
		this.perf = perf;

		this._cameraArray = [];

		this._matrix4 = new Matrix4();
		this._matrix3 = new Matrix3();

		this._matrices4 = new Float32Array( 32 );
		this._matrices3 = new Float32Array( 18 );

		// whether the view matrices of the current cameras differ in their translation only
		this._parallelViews = false;

	}

	_getCameras( camera ) {

		if ( camera.isArrayCamera ) return camera.cameras;

		this._cameraArray[ 0 ] = camera;

		return this._cameraArray;

	}

	updateCameraMatricesUniforms( camera, uniforms ) {

		const cameras = this._getCameras( camera );
		const array = this._matrices4;
		const gl = this.gl;

		const projectionMatrices = uniforms.map.projectionMatrices;

		if ( projectionMatrices !== undefined ) {

			for ( let i = 0; i < cameras.length; i ++ ) cameras[ i ].projectionMatrix.toArray( array, i * 16 );

			gl.uniformMatrix4fv( projectionMatrices.addr, false, array );

		}

		const viewMatrices = uniforms.map.viewMatrices;

		if ( viewMatrices !== undefined ) {

			for ( let i = 0; i < cameras.length; i ++ ) cameras[ i ].matrixWorldInverse.toArray( array, i * 16 );

			gl.uniformMatrix4fv( viewMatrices.addr, false, array );

		}

		this._parallelViews = false;

		if ( cameras.length === 2 && this.perf.mvMatrices !== false ) {

			const a = cameras[ 0 ].matrixWorldInverse.elements;
			const b = cameras[ 1 ].matrixWorldInverse.elements;

			let parallel = true;

			for ( let i = 0; i < 12 && parallel; i ++ ) parallel = a[ i ] === b[ i ];

			this._parallelViews = parallel;

		}

	}

	updateObjectMatricesUniforms( object, camera, uniforms ) {

		const cameras = this._getCameras( camera );
		const array4 = this._matrices4;
		const array3 = this._matrices3;
		const matrix4 = this._matrix4;
		const matrix3 = this._matrix3;
		const matrixWorld = object.matrixWorld;
		const gl = this.gl;

		const modelViewMatrices = uniforms.map.modelViewMatrices;
		const normalMatrices = uniforms.map.normalMatrices;

		if ( modelViewMatrices === undefined && normalMatrices === undefined ) return;

		matrix4.multiplyMatrices( cameras[ 0 ].matrixWorldInverse, matrixWorld );
		matrix4.toArray( array4, 0 );

		if ( normalMatrices !== undefined ) matrix3.getNormalMatrix( matrix4 ).toArray( array3, 0 );

		const me = matrixWorld.elements;

		if ( this._parallelViews === true && me[ 3 ] === 0 && me[ 7 ] === 0 && me[ 11 ] === 0 ) {

			// the second model view matrix differs in its translation only, the normal matrix not at all

			const ve = cameras[ 1 ].matrixWorldInverse.elements;
			const x = me[ 12 ], y = me[ 13 ], z = me[ 14 ], w = me[ 15 ];

			array4.copyWithin( 16, 0, 12 );
			array4[ 28 ] = ve[ 0 ] * x + ve[ 4 ] * y + ve[ 8 ] * z + ve[ 12 ] * w;
			array4[ 29 ] = ve[ 1 ] * x + ve[ 5 ] * y + ve[ 9 ] * z + ve[ 13 ] * w;
			array4[ 30 ] = ve[ 2 ] * x + ve[ 6 ] * y + ve[ 10 ] * z + ve[ 14 ] * w;
			array4[ 31 ] = ve[ 3 ] * x + ve[ 7 ] * y + ve[ 11 ] * z + ve[ 15 ] * w;

			if ( normalMatrices !== undefined ) array3.copyWithin( 9, 0, 9 );

		} else {

			for ( let i = 1; i < cameras.length; i ++ ) {

				matrix4.multiplyMatrices( cameras[ i ].matrixWorldInverse, matrixWorld );
				matrix4.toArray( array4, i * 16 );

				if ( normalMatrices !== undefined ) matrix3.getNormalMatrix( matrix4 ).toArray( array3, i * 9 );

			}

		}

		if ( modelViewMatrices !== undefined ) gl.uniformMatrix4fv( modelViewMatrices.addr, false, array4 );
		if ( normalMatrices !== undefined ) gl.uniformMatrix3fv( normalMatrices.addr, false, array3 );

	}

}

export { WebGLMultiview };
