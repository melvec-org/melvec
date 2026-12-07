const userPreferenceStore = require('./userPreferenceStore');
const devConfig = require('../configs/devConfig');
const serviceGateway = require('../services/serviceGateway');
const servicePathConfig = require('../services/servicePathConfig');
const mainThreadEvents = require('../events/mainThreadEvents');
const recentLibraryRecovery = require('./recentLibraryRecovery');
const {
    scanMediaFilesToImport,
    scanUnsupportedMediaFiles,
    moveIgnoredNonMediaFiles,
} = require('../services/bootstrap-services/scanMediaFilesToImport');
const { importMedia, cleanupImportSourceFolders } = require('../services/bootstrap-services/importMedia');
const { createInitialTestBed, resetTagsData } = require('../services/createTestBed');
const { requestForApplicationClosing } = require('./activityController');
const { emitToUI } = require('../services/service-utils/sendToUI');
const { isDev } = require('../services/service-utils/env');
const { selectLibraryRootPath } = require('./fileSystemHandlers');
const { isAbsoluteExistingDirectory } = require('../services/service-utils/ipcValidation');
const { startNextPendingProcessingTask } = require('../services/media-processing/mediaProcessing');

/**
 * This scans for initial system configuration and validate it.
 */
const validateSystemConfiguration = () => {
    // Disable AI services on Intel Macs.

    const isIntelMac = process.platform === 'darwin' && process.arch === 'x64';
    userPreferenceStore.set('isAISupported', !isIntelMac);
};

// ... inside bootstrap()
// this scans for any video files that's pending for import. There can be any existing video file as well,
// it should be merged after seeing the files to import.
//
const libraryImportStatus = {
    COMPLETE: 'complete',
    PARTIAL_COMPLETE: 'partial_complete',
    IMPORT_ERROR: 'import_error',
};

/**
 * Scans for pending media files and imports them into the active library.
 * Cleanup of temporary import-source folders always runs after the import attempt.
 * Returns a status object and never emits UI events directly.
 *
 * @param {Electron.WebContents} webContents - Renderer target used by import services for progress updates.
 * @returns {Promise<{importStatus: string, errorDetails: string}>}
 */
const validateLibraryData = async (webContents) => {
    const importStatus = {
        FAILURE: 'failure',
        PARTIAL_SUCCESS: 'import partially successful',
    };
    const filesToImport = scanMediaFilesToImport();

    try {
        if (filesToImport.length === 0) {
            return { importStatus: libraryImportStatus.COMPLETE, errorDetails: '' };
        }

        const importResult = await importMedia(filesToImport, servicePathConfig.getLibDir(), webContents);

        if (importResult.status === importStatus.FAILURE) {
            return { importStatus: libraryImportStatus.IMPORT_ERROR, errorDetails: importResult.message };
        }

        if (importResult.status === importStatus.PARTIAL_SUCCESS) {
            return { importStatus: libraryImportStatus.PARTIAL_COMPLETE, errorDetails: importResult.message };
        }

        return { importStatus: libraryImportStatus.COMPLETE, errorDetails: '' };
    } finally {
        scanUnsupportedMediaFiles();
        await moveIgnoredNonMediaFiles();
        await cleanupImportSourceFolders();
    }
};

const onNewLibraryFolderSelection = async (path = '', webContents) => {
    await initializeLibrary({
        libraryRootPath: path,
        webContents,
        isNewSelection: true,
    });
};

const buildInitialLibraryPayload = ({ importWarning = null, startupWarning = null }) => {
    const initialLibraryState = serviceGateway.getInitialLibraryState();

    return {
        ...initialLibraryState,
        importWarning,
        startupWarning,
    };
};

/**
 * Initializes the active library and emits the resulting bootstrap state to the UI.
 *
 * Step 1: Configure the library root path
 * Step 2: Initialize core services
 * Step 3: Validate/import library data
 * Step 4: Initialize secondary services only on success
 * Step 5: Persist derived preferences
 * Step 6: Emit the result to the UI
 *
 * @param {Object} options
 * @param {string} options.libraryRootPath - Absolute path to the selected library root.
 * @param {Electron.WebContents} options.webContents - Renderer target for bootstrap-related UI events.
 * @param {boolean} [options.isNewSelection=false] - Whether this init came from switching/selecting a new library.
 * @param {string|null} [options.startupWarning=null] - Non-blocking warning to show after successful startup.
 */
const initializeLibrary = async ({ libraryRootPath, webContents, isNewSelection = false, startupWarning = null }) => {
    // Step 01: Configure library root path
    if (isNewSelection) {
        userPreferenceStore.set('libraryRootPath', libraryRootPath);
    }

    // Step 02: Initialize core services
    serviceGateway.init({ libraryRootPath: libraryRootPath, userPreferenceStore });

    // Step 03: Validate/import library data
    const { importStatus, errorDetails } = await validateLibraryData(webContents);

    const canBootstrap = importStatus === libraryImportStatus.COMPLETE || importStatus === libraryImportStatus.PARTIAL_COMPLETE;

    if (!canBootstrap) {
        emitToUI(mainThreadEvents.ON_IMPORT_FAILURE, {
            errorDetails: errorDetails || 'Library import failed. Please check the error log.',
        });
        return;
    }

    // Step 04: Initialize secondary services only on success
    serviceGateway.initSecondaryServices();

    // Step 05: Persist derived preferences
    userPreferenceStore.set('libraryPath', servicePathConfig.getLibDir());

    if (isNewSelection) {
        recentLibraryRecovery.saveLastUsedLibraryPath(libraryRootPath);
    }

    // Step 06: Emitting result to UI
    emitToUI(
        isNewSelection ? mainThreadEvents.ON_NEW_LIBRARY_SELECTION_COMPLETE : mainThreadEvents.ON_SUCCESSFUL_INIT,
        buildInitialLibraryPayload({
            importWarning: importStatus === libraryImportStatus.PARTIAL_COMPLETE ? errorDetails : null,
            startupWarning,
        }),
    );

    // Give the renderer time to process the bootstrap event and paint the initial library UI
    // before enqueueing potentially large background processing work.
    setTimeout(() => {
        startNextPendingProcessingTask();
    }, 1000);
};

/**
 * Main entry point for application bootstrapping.
 * Validates environment and stored library configuration, then initializes the active library.
 *
 * @param {Electron.WebContents} webContents - Renderer target for bootstrap lifecycle events.
 */
const bootstrap = async (webContents) => {
    try {
        // step - 01 validate system configuration
        validateSystemConfiguration();

        // step - 02 check if library root path does exist
        const libraryRootPath = userPreferenceStore.get('libraryRootPath');

        if (isDev) {
            devConfig.cleanupAndResetSampleLibrary && createInitialTestBed();
            devConfig.cleanupTagsData && resetTagsData(libraryRootPath);
        }

        // step - 03 check if library root path do exist
        if (!isAbsoluteExistingDirectory(libraryRootPath)) {
            const recoveryResult = recentLibraryRecovery.recoverMissingLibraryRootPath(libraryRootPath);

            if (recoveryResult.fallbackLibraryRootPath) {
                await initializeLibrary({
                    libraryRootPath: recoveryResult.fallbackLibraryRootPath,
                    webContents,
                    isNewSelection: false,
                    startupWarning: recoveryResult.startupWarning,
                });
                return;
            }

            emitToUI(mainThreadEvents.ON_LIBRARY_PATH_NOT_FOUND, recoveryResult.recoveryPayload);
            return;
        }

        // step - 03 Initialize the library with basic set of configurations
        await initializeLibrary({ libraryRootPath, webContents, isNewSelection: false });
    } catch (err) {
        console.error('bootstrap failed:', err);
        emitToUI(mainThreadEvents.ON_IMPORT_FAILURE, {
            errorDetails: err?.message || String(err),
        });
    }
};

const beforeAppQuit = async () => {
    const shouldQuit = await requestForApplicationClosing();

    if (shouldQuit) {
        return true;
    }
};

const openLibrarySelection = async (webContents) => {
    const selectedLibraryPath = await selectLibraryRootPath(webContents);

    if (!selectedLibraryPath) {
        return;
    }

    const currentLibraryRootPath = userPreferenceStore.get('libraryRootPath');
    if (currentLibraryRootPath === selectedLibraryPath) {
        return;
    }

    await onNewLibraryFolderSelection(selectedLibraryPath, webContents);
};

const switchLibrary = async (selectedPath, webContents) => {
    if (!isAbsoluteExistingDirectory(selectedPath)) {
        console.error('Rejected invalid library path from renderer');
        return;
    }

    await onNewLibraryFolderSelection(selectedPath, webContents);
};

module.exports = {
    bootstrap,
    openLibrarySelection,
    beforeAppQuit,
    switchLibrary,
};
