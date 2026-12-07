const { MAX_RECENTLY_USED_LIBRARY_PATH_COUNT } = require('../configs/systemConfig');
const { isAbsoluteExistingDirectory } = require('../services/service-utils/ipcValidation');
const userPreferenceStore = require('./userPreferenceStore');

/**
 * Removes invalid, empty, and duplicate library paths while preserving the original order.
 *
 * @param {string[]} libraryPaths - Candidate library root paths.
 * @returns {string[]} Unique non-empty string paths in their first-seen order.
 */
const getUniqueLibraryPaths = (libraryPaths = []) => {
    return libraryPaths.filter((libraryPath, index) => {
        return typeof libraryPath === 'string' && libraryPath !== '' && libraryPaths.indexOf(libraryPath) === index;
    });
};

/**
 * Records a successfully opened library as the most recently used library.
 *
 * Side effects:
 * - Reads `lastUsedLibraryPaths` from `userPreferenceStore`.
 * - Moves `libraryPath` to the front of the recent list.
 * - Trims the list to `MAX_RECENTLY_USED_LIBRARY_PATH_COUNT`.
 * - Persists the updated list back to `userPreferenceStore`.
 *
 * @param {string} libraryPath - Absolute library root path that was successfully opened.
 * @returns {void}
 */
const saveLastUsedLibraryPath = (libraryPath) => {
    const lastUsedLibraryPaths = getUniqueLibraryPaths(userPreferenceStore.get('lastUsedLibraryPaths') || []);
    if (lastUsedLibraryPaths.indexOf(libraryPath) !== -1) {
        lastUsedLibraryPaths.splice(lastUsedLibraryPaths.indexOf(libraryPath), 1);
        lastUsedLibraryPaths.unshift(libraryPath);
    } else {
        lastUsedLibraryPaths.unshift(libraryPath);
    }
    userPreferenceStore.set('lastUsedLibraryPaths', lastUsedLibraryPaths.slice(0, MAX_RECENTLY_USED_LIBRARY_PATH_COUNT));
};

/**
 * Finds the first accessible recent library path that is not the missing startup path.
 *
 * This is used when the saved `libraryRootPath` is unavailable during startup.
 * The missing path is skipped for recovery selection, but it is not removed from
 * recent libraries because it may be an external disk or network mount that is
 * temporarily unavailable.
 *
 * @param {string} missingLibraryRootPath - Saved library root path that failed validation.
 * @returns {string|undefined} First accessible recent library root path, or `undefined` when no fallback exists.
 */
const findAccessibleRecentLibraryPath = (missingLibraryRootPath) => {
    const lastUsedLibraryPaths = getUniqueLibraryPaths(userPreferenceStore.get('lastUsedLibraryPaths') || []);

    return lastUsedLibraryPaths.find((libraryPath) => {
        return libraryPath !== missingLibraryRootPath && isAbsoluteExistingDirectory(libraryPath);
    });
};

/**
 * Reorders recent library paths after startup falls back to another accessible library.
 *
 * The fallback path becomes the most recent path. The missing startup path is preserved
 * and moved to the bottom of the retained list, so reconnecting an external disk later
 * still leaves the original library discoverable in recent paths.
 *
 * Side effects:
 * - Reads `lastUsedLibraryPaths` from `userPreferenceStore`.
 * - Persists the reordered list back to `userPreferenceStore`.
 *
 * @param {string} fallbackLibraryPath - Accessible recent library path selected as the startup fallback.
 * @param {string} missingLibraryRootPath - Inaccessible saved library root path from startup.
 * @returns {void}
 */
const saveFallbackRecentLibraryPaths = (fallbackLibraryPath, missingLibraryRootPath) => {
    const lastUsedLibraryPaths = getUniqueLibraryPaths(userPreferenceStore.get('lastUsedLibraryPaths') || []);
    const shouldKeepMissingPath =
        typeof missingLibraryRootPath === 'string' && missingLibraryRootPath !== '' && missingLibraryRootPath !== fallbackLibraryPath;
    const middlePaths = lastUsedLibraryPaths.filter((libraryPath) => {
        return libraryPath !== fallbackLibraryPath && libraryPath !== missingLibraryRootPath;
    });
    const middlePathLimit = Math.max(MAX_RECENTLY_USED_LIBRARY_PATH_COUNT - 1 - (shouldKeepMissingPath ? 1 : 0), 0);
    const reorderedLibraryPaths = [fallbackLibraryPath, ...middlePaths.slice(0, middlePathLimit)];

    if (shouldKeepMissingPath) {
        reorderedLibraryPaths.push(missingLibraryRootPath);
    }

    userPreferenceStore.set('lastUsedLibraryPaths', reorderedLibraryPaths);
};

/**
 * Attempts to recover application startup when the saved library root path is unavailable.
 *
 * If an accessible recent library is found, this function switches `libraryRootPath` to
 * that fallback path and reorders `lastUsedLibraryPaths` so the fallback is first and the
 * missing path is retained at the bottom.
 *
 * If no fallback exists, this function returns the payload needed for
 * `mainThreadEvents.ON_LIBRARY_PATH_NOT_FOUND` so the renderer can show a recovery UI.
 *
 * Side effects when fallback succeeds:
 * - Updates `libraryRootPath` in `userPreferenceStore`.
 * - Reorders `lastUsedLibraryPaths` in `userPreferenceStore`.
 *
 * @param {string} missingLibraryRootPath - Saved library root path that is inaccessible during startup.
 * @returns {{fallbackLibraryRootPath: string|null, startupWarning: string|null, recoveryPayload: {missingLibraryRootPath: string, lastUsedLibraryPaths: string[]}|null}}
 * Recovery result consumed by `bootstrap(webContents)` in `src/main/bootstrap.js`.
 */
const recoverMissingLibraryRootPath = (missingLibraryRootPath) => {
    const fallbackLibraryRootPath = findAccessibleRecentLibraryPath(missingLibraryRootPath);

    if (!fallbackLibraryRootPath) {
        return {
            fallbackLibraryRootPath: null,
            startupWarning: null,
            recoveryPayload: {
                missingLibraryRootPath,
                lastUsedLibraryPaths: getUniqueLibraryPaths(userPreferenceStore.get('lastUsedLibraryPaths') || []),
            },
        };
    }

    userPreferenceStore.set('libraryRootPath', fallbackLibraryRootPath);
    saveFallbackRecentLibraryPaths(fallbackLibraryRootPath, missingLibraryRootPath);

    return {
        fallbackLibraryRootPath,
        startupWarning: `Your last library was not available, so Melvec opened another recent library: ${fallbackLibraryRootPath}.`,
        recoveryPayload: null,
    };
};

module.exports = {
    getUniqueLibraryPaths,
    saveLastUsedLibraryPath,
    recoverMissingLibraryRootPath,
};
