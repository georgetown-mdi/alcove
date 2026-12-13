import * as psi from 'psi_'
import { Loader } from '../main/loader'

export type DataStructureWrapper = psi.DataStructure

type DataStructureWrapperOptions = {
  readonly loader: Loader
}

/**
 * @implements DataStructure
 */
const DataStructureConstructor = (library: psi.Library): psi.DataStructure => {
  const DataStructure: psi.DataStructure = library.DataStructure

  /**
   * @interface DataStructure
   */
  return {
    /**
     * Get the 'Raw' enum
     *
     * @function
     * @name DataStructure.Raw
     * @type {DataStructure.Raw}
     */
    get Raw(): psi.DataStructure {
      /**
       * @typedef {DataStructure.Raw} DataStructure.Raw
       */
      return DataStructure.Raw
    }
  }
}

export const DataStructureWrapperConstructor = ({
  loader
}: DataStructureWrapperOptions): DataStructureWrapper => {
  const library: psi.Library = loader.library
  return DataStructureConstructor(library)
}
