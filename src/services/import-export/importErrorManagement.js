const path = require('path');
const fse = require('fs-extra');

const {
    getConvertedImportedFilesPath,
    getIgnoredFilesPath,
    getImportErrorsDb,
    getLibraryRootPath,
    getTrashBinPath,
} = require('../servicePathConfig');
const { readJSONFile, removeFile, writeJSONFile } = require('../service-utils/fileUtils');
const getUniqueID = require('../service-utils/getUniqueID');
const {
    importErrorTypes,
    importErrorActions,
    importErrorResolutionStatuses,
    getRecommendedActionForImportErrorType,
} = require('../../constants/libraryManagement');

const persistImportErrors = (importErrors = []) => {
    const importErrorsDb = getImportErrorsDb();
    fse.ensureFileSync(importErrorsDb);
    fse.writeJsonSync(importErrorsDb, importErrors);
    return importErrors;
};

const getImportErrors = () => {
    const importErrors = readJSONFile(getImportErrorsDb(), []);
    const pendingImportErrors = importErrors.filter((item) => item.actioned !== true);

    if (pendingImportErrors.length !== importErrors.length) {
        persistImportErrors(pendingImportErrors);
    }

    return pendingImportErrors;
};

const hasImportErrors = () => getImportErrors().length > 0;

/**
 * Validates persisted import-error records and removes entries whose source file no longer exists.
 *
 * This keeps the import-error list aligned with files currently present on disk, for example
 * when a user manually deletes an unsupported file outside the app.
 *
 * @returns {Object[]} Remaining valid import-error records.
 */
const validateImportErrors = () => {
    const importErrors = readJSONFile(getImportErrorsDb(), []);
    const validImportErrors = importErrors.filter((item) => item.actioned === true || fse.existsSync(item.path));

    if (validImportErrors.length !== importErrors.length) {
        persistImportErrors(validImportErrors);
    }

    return validImportErrors;
};

const normalizeImportError = ({
    mediaType = 'unknown',
    filename = '',
    path: filePath = '',
    errorType = importErrorTypes.UNKNOWN,
    description = '',
    existingLibraryPath = '',
    resolutionStatus = importErrorResolutionStatuses.PENDING_ACTION,
}) => ({
    id: getUniqueID(),
    mediaType,
    filename: filename || path.basename(filePath || ''),
    path: filePath,
    errorType,
    description,
    existingLibraryPath,
    resolutionStatus,
    recommendedAction: getRecommendedActionForImportErrorType(errorType, mediaType, resolutionStatus),
    actioned: false,
});

const saveImportError = (importError = {}) => {
    const importErrors = getImportErrors();
    const normalizedImportError = normalizeImportError(importError);
    const existingIndex = importErrors.findIndex(
        (item) => item.path === normalizedImportError.path && item.errorType === normalizedImportError.errorType,
    );

    if (existingIndex >= 0) {
        importErrors[existingIndex] = {
            ...importErrors[existingIndex],
            ...normalizedImportError,
            id: importErrors[existingIndex].id,
            actioned: false,
        };
    } else {
        importErrors.push(normalizedImportError);
    }

    persistImportErrors(importErrors);
    return existingIndex >= 0 ? importErrors[existingIndex] : normalizedImportError;
};

const saveImportErrors = (newImportErrors = []) => newImportErrors.map(saveImportError);

const moveImportErrorFileToSystemFolder = async (importError = {}, targetFolderPath = '') => {
    const libraryRootPath = getLibraryRootPath();
    const relativeFilePath = path.relative(libraryRootPath, importError.path);
    const destinationPath = path.join(targetFolderPath, relativeFilePath);

    await fse.ensureDir(path.dirname(destinationPath));
    await fse.move(importError.path, destinationPath, { overwrite: true });

    return destinationPath;
};

const moveImportErrorFileToIgnoredFolder = async (importError = {}) =>
    moveImportErrorFileToSystemFolder(importError, getIgnoredFilesPath());

/**
 * Marks an import-error item as successfully converted and imported.
 *
 * The original unsupported file is moved into the converted/imported system folder and the
 * import-error record is kept with a delete recommendation so the user can decide when to
 * remove the original file.
 *
 * @param {string} errorId Import-error id to update.
 * @returns {Promise<Object>} Updated import-error record.
 * @throws {Error} When the import-error id does not exist or the file move fails.
 */
const markImportErrorConvertedAndImported = async (errorId = '') => {
    const importErrors = getImportErrors();
    const errorIndex = importErrors.findIndex((item) => item.id === errorId);

    if (errorIndex === -1) {
        throw new Error('Import error not found.');
    }

    const importError = importErrors[errorIndex];
    const convertedImportedPath = await moveImportErrorFileToSystemFolder(importError, getConvertedImportedFilesPath());

    const updatedImportError = {
        ...importError,
        path: convertedImportedPath,
        filename: path.basename(convertedImportedPath),
        resolutionStatus: importErrorResolutionStatuses.CONVERTED_AND_IMPORTED,
        recommendedAction: getRecommendedActionForImportErrorType(
            importError.errorType,
            importError.mediaType,
            importErrorResolutionStatuses.CONVERTED_AND_IMPORTED,
        ),
        actioned: false,
    };

    importErrors[errorIndex] = updatedImportError;
    persistImportErrors(importErrors);

    return updatedImportError;
};

const actionImportError = async ({ errorId, action } = {}) => {
    const importErrors = getImportErrors();
    const errorIndex = importErrors.findIndex((item) => item.id === errorId);

    if (errorIndex === -1) {
        throw new Error('Import error not found.');
    }

    const importError = importErrors[errorIndex];

    if (action === importErrorActions.DELETE_UNIMPORTED_FILE) {
        const deleteResult = await removeFile(importError.path, getTrashBinPath());
        if (deleteResult.status !== 'success') {
            throw new Error(deleteResult.message || 'Failed to delete unimported file.');
        }
    }

    if (action === importErrorActions.IGNORE) {
        const ignoredPath = await moveImportErrorFileToIgnoredFolder(importError);
        importError.path = ignoredPath;
        importError.filename = path.basename(ignoredPath);
    }

    const [actionedImportError] = importErrors.splice(errorIndex, 1);
    persistImportErrors(importErrors);

    return {
        ...actionedImportError,
        actioned: true,
    };
};

const deleteAllDuplicateImportErrorFiles = async () => {
    const importErrors = getImportErrors();
    const remainingImportErrors = [];
    const deletedImportErrors = [];
    const failedImportErrors = [];

    for (const importError of importErrors) {
        if (importError.errorType !== importErrorTypes.DUPLICATE) {
            remainingImportErrors.push(importError);
            continue;
        }

        const deleteResult = await removeFile(importError.path, getTrashBinPath());
        if (deleteResult.status === 'success') {
            deletedImportErrors.push({
                ...importError,
                actioned: true,
            });
        } else {
            failedImportErrors.push({
                ...importError,
                error: deleteResult.message || 'Failed to delete duplicate import-error file.',
            });
            remainingImportErrors.push(importError);
        }
    }

    persistImportErrors(remainingImportErrors);

    return {
        deletedImportErrors,
        failedImportErrors,
        deletedCount: deletedImportErrors.length,
        failedCount: failedImportErrors.length,
    };
};

const ignoreAllImportErrors = async () => {
    const importErrors = getImportErrors();
    const remainingImportErrors = [];
    const ignoredImportErrors = [];
    const failedImportErrors = [];

    for (const importError of importErrors) {
        try {
            const ignoredPath = await moveImportErrorFileToIgnoredFolder(importError);
            ignoredImportErrors.push({
                ...importError,
                path: ignoredPath,
                filename: path.basename(ignoredPath),
                actioned: true,
            });
        } catch (error) {
            failedImportErrors.push({
                ...importError,
                error: error.message || 'Failed to move import-error file to ignored folder.',
            });
            remainingImportErrors.push(importError);
        }
    }

    persistImportErrors(remainingImportErrors);

    return {
        ignoredImportErrors,
        failedImportErrors,
        ignoredCount: ignoredImportErrors.length,
        failedCount: failedImportErrors.length,
    };
};

module.exports = {
    importErrorTypes,
    importErrorActions,
    getRecommendedActionForImportErrorType,
    getImportErrors,
    hasImportErrors,
    validateImportErrors,
    saveImportError,
    saveImportErrors,
    markImportErrorConvertedAndImported,
    actionImportError,
    deleteAllDuplicateImportErrorFiles,
    ignoreAllImportErrors,
};
