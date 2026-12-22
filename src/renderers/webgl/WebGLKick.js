/**
 * Hands the frame's GL commands to the GPU process while the frame is still being recorded (perf group `glKick`).
 *
 * Quest Browser (Chrome on Android) has no periodic command buffer flush: a WebGL context's commands are sent when
 * enough of them piled up or at the end of the frame, so the GPU process idles while the frame is recorded and the
 * frame then waits for it. `gl.flush()` is no fix, it also ends the tile pass of the eye buffer. A large uniform
 * upload for a program that is never drawn with makes the command buffer client flush without a driver flush.
 *
 * @private
 */
class WebGLKick {

	/**
	 * Constructs the kick helper.
	 *
	 * @param {WebGL2RenderingContext} gl - The rendering context.
	 */
	constructor( gl ) {

		this.gl = gl;

		this._interval = 0.25;
		this._draws = 0;
		this._time = 0;
		this._program = null;
		this._location = null;
		this._data = null;

	}

	/**
	 * Called after every draw; kicks when 0.25 ms passed since the last kick (checked every 8 draws).
	 *
	 * @param {WebGLProgram} currentProgram - The program in use, which stays in use.
	 */
	update( currentProgram ) {

		if ( ( ++ this._draws & 7 ) !== 0 ) return;

		const now = performance.now();

		if ( now - this._time < this._interval ) return;

		this._time = now;

		const gl = this.gl;

		if ( this._program === null ) this._createProgram();

		if ( this._location === null ) return; // link failed or context lost

		gl.useProgram( this._program );
		gl.uniform4fv( this._location, this._data );
		gl.useProgram( currentProgram );

	}

	_createProgram() {

		const gl = this.gl;

		const vertexShader = gl.createShader( gl.VERTEX_SHADER );
		gl.shaderSource( vertexShader, '#version 300 es\nuniform vec4 u[ 2 ];\nvoid main() { gl_Position = u[ 0 ] + u[ 1 ]; }' );
		gl.compileShader( vertexShader );

		const fragmentShader = gl.createShader( gl.FRAGMENT_SHADER );
		gl.shaderSource( fragmentShader, '#version 300 es\nprecision lowp float;\nout vec4 c;\nvoid main() { c = vec4( 0.0 ); }' );
		gl.compileShader( fragmentShader );

		const program = gl.createProgram();
		gl.attachShader( program, vertexShader );
		gl.attachShader( program, fragmentShader );
		gl.linkProgram( program );
		gl.deleteShader( vertexShader );
		gl.deleteShader( fragmentShader );

		this._program = program;
		this._location = gl.getUniformLocation( program, 'u' );
		this._data = new Float32Array( 16384 ); // 64 KiB; elements past the uniform array are ignored

	}

	dispose() {

		if ( this._program !== null ) this.gl.deleteProgram( this._program );

		this._program = null;
		this._location = null;

	}

}

export { WebGLKick };
