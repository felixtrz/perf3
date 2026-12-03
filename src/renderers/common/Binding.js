/**
 * A binding represents the connection between a resource (like a texture, sampler
 * or uniform buffer) and the resource definition in a shader stage.
 *
 * This module is an abstract base class for all concrete bindings types.
 *
 * @abstract
 * @private
 */
class Binding {

	/**
	 * Constructs a new binding.
	 *
	 * @param {string} [name=''] - The binding's name.
	 */
	constructor( name = '' ) {

		/**
		 * The binding's name.
		 *
		 * @type {string}
		 */
		this.name = name;

		/**
		 * A bitmask that defines in what shader stages the
		 * binding's resource is accessible.
		 *
		 * @type {number}
		 */
		this.visibility = 0;

		/**
		 * The backend data of this binding, cached by the WebGL backend's draw path (IWSDK perf).
		 *
		 * @private
		 * @type {?Object}
		 * @default null
		 */
		this._backendData = null;

		/**
		 * The update-version data of this binding's group and the group node it belongs to (IWSDK perf:
		 * `NodeManager.updateGroup()` reads it without a ChainMap lookup).
		 *
		 * @private
		 * @type {?Object}
		 * @default null
		 */
		this._groupData = null;
		this._groupDataNode = null;

	}

	/**
	 * Makes sure binding's resource is visible for the given shader stage.
	 *
	 * @param {number} visibility - The shader stage.
	 */
	setVisibility( visibility ) {

		this.visibility |= visibility;

	}

	/**
	 * Clones the binding.
	 *
	 * @return {Binding} The cloned binding.
	 */
	clone() {

		const binding = Object.assign( new this.constructor(), this );

		// the per-binding caches (IWSDK perf) belong to this binding, not to its clones

		binding._backendData = null;
		binding._groupData = null;
		binding._groupDataNode = null;

		return binding;

	}

}

export default Binding;
