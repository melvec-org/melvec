const fse = require('fs-extra');
const { powerSaveBlocker } = require('electron');

const serviceEventBus = require('../service-utils/serviceEventBus');
const systemConfig = require('../../configs/systemConfig');
const path = require('path');

const validateFilename = require('../service-utils/validateFileName');
const { getFileYear, getPreferredMediaTimestamp } = require('../service-utils/timeUtils');
const { getLibraryRootPath, getLibDir, getNonImportedLibraryDb } = require('../servicePathConfig');
const { getDirectories, removeEmptyDirectories, writeJSONFile, doesFileExist, removeFile } = require('../service-utils/fileUtils');
const { checkForDuplicate, getVideoDetailsById } = require('../video-library/videoLibrary');
const { checkForDuplicateImage } = require('../image-library/imageLibraryDbService');
const { checkForDuplicateAudio } = require('../audio-library/audioLibraryDbService');

const generateMediaId = require('../service-utils/generateMediaId');
const interServiceEvents = require('../../events/interServiceEvents');
const getUniqueID = require('../service-utils/getUniqueID');
const { getCollectionByYearAndLabel } = require('../collections/collectionsDbService');
const { logLibraryError } = require('../logs/logService');
const { saveImportError } = require('../import-export/importErrorManagement');
const timeout = require('../service-utils/timeout');
const { createCollectionName, trimCollectionNameWithSameYear } = require('../service-utils/createCollectionName');
const mainThreadEvents = require('../../events/mainThreadEvents');
const { emitToUI } = require('../service-utils/sendToUI');
const { getVideoDuration } = require('../service-utils/getVideoDuration');
const { createThumbnailAndSave } = require('../thumbnail/thumbnail');
const { mediaProcessingStatus, upsertMediaProcessingStatus } = require('../media-processing/mediaProcessingDbService');
const { getContentCreationTime } = require('../service-utils/getContentCreationTime');

const mediaTypes = require('../../constants/mediaTypes');
const responseStatus = require('../../constants/responseStatus');
const { importErrorTypes } = require('../../constants/libraryManagement');
const { extractGPSData } = require('../service-utils/extractGPSData');
const { MAX_INLINE_THUMBNAIL_IMPORT_COUNT } = require('../../configs/appConfig');

/**
 * Small per-file yield to keep the event loop responsive during bulk imports.
 * Real thermal control is handled by the batch cooldown below.
 */
const TIME_BETWEEN_IMPORTS = 2; // ms

/**
 * Number of attempted media imports before pausing the import loop.
 * This throttles continuous hashing, file movement, metadata extraction, and thumbnail generation.
 */
const IMPORT_COOLDOWN_BATCH_SIZE = 100;

/**
 * Cooldown duration after each import batch.
 */
const IMPORT_COOLDOWN_MS = 2000;

/**
 * Number of files processed before flushing the non-imported list to disk.
 * For video-heavy imports, 100 keeps crash-recovery loss bounded while avoiding
 * a full pending-import JSON rewrite after every few files.
 */
const NON_IMPORTED_LIST_FLUSH_INTERVAL = 100; // write to disk every N files

/**
 * Keeps the OS awake while a long-running import is active.
 * Allows the display to sleep, but prevents the app/system from being suspended mid-import.
 */
const startImportSleepBlocker = () => powerSaveBlocker.start('prevent-app-suspension');

const stopImportSleepBlocker = (sleepBlockerId) => {
    if (powerSaveBlocker.isStarted(sleepBlockerId)) {
        powerSaveBlocker.stop(sleepBlockerId);
    }
};

const getImportErrorType = (operationData = {}) => {
    const errorMessage = String(operationData.errorDetails?.message || operationData.errorDetails || '').toLowerCase();

    if (operationData.status === 'na') {
        return importErrorTypes.DUPLICATE;
    }

    if (errorMessage.includes('0 bytes')) {
        return importErrorTypes.ZERO_BYTE_FILE;
    }

    if (errorMessage.includes('does not exist') || errorMessage.includes('path not found')) {
        return importErrorTypes.FILE_NOT_FOUND;
    }

    if (errorMessage.includes('unsupported')) {
        return importErrorTypes.UNSUPPORTED_FILE_FORMAT;
    }

    if (errorMessage.includes('move') || errorMessage.includes('rename')) {
        return importErrorTypes.MOVE_FAILED;
    }

    if (errorMessage.includes('corrupt') || errorMessage.includes('invalid')) {
        return importErrorTypes.CORRUPTED_FILE;
    }

    if (errorMessage.includes('read') || errorMessage.includes('access') || errorMessage.includes('permission')) {
        return importErrorTypes.ERROR_READING_FILE;
    }

    return importErrorTypes.UNKNOWN;
};

const recordImportError = (operationData = {}) => {
    const fileStats = operationData.fileStats || {};
    const filePath = fileStats.path || '';

    saveImportError({
        mediaType: operationData.mediaType || fileStats.mediaType || 'unknown',
        filename: filePath ? path.basename(filePath) : fileStats.name || '',
        path: filePath,
        errorType: getImportErrorType(operationData),
        description: String(operationData.errorDetails?.message || operationData.errorDetails || 'Import failed'),
        existingLibraryPath: operationData.existingLibraryPath || '',
    });
};

const isSameLibraryFileName = (sourcePath = '', targetPath = '') => path.basename(sourcePath) === path.basename(targetPath);

const removeExactDuplicate = async (mediaStats = {}, targetPath = '', mediaType = 'unknown') => {
    await removeFile(mediaStats.path);

    return {
        status: 'duplicate_auto_deleted',
        fileStats: mediaStats,
        errorDetails: `${mediaType} ${mediaStats.path} is an exact duplicate of ${targetPath} and was deleted.`,
        mediaType,
    };
};

/**
 * Imports a single video file into the target library.
 *
 * Steps:
 *  1. Generates a content-based hash ID for the file.
 *  2. Checks for duplicates in the existing library.
 *     - If duplicate exists and the file is already in the target: removes the source and returns 'na'.
 *     - If duplicate exists but the file is missing from target: moves to the known path and returns responseStatus.SUCCESS.
 *  3. For new videos: resolves the target collection, moves the file, and returns full media metadata.
 *
 * @param {object} mediaStats - File metadata from the scanner (path, birthtimeMs, size, etc.)
 * @param {string} targetLibrary - Absolute path to the library root directory.
 * @returns {Promise<{status: responseStatus.SUCCESS|'failure'|'na', newMediaStats?: object, fileStats?: object, errorDetails?: string, mediaType: string}>}
 */
const importVideoToLibrary = async (mediaStats = {}, targetLibrary = '') => {
    await timeout(TIME_BETWEEN_IMPORTS);

    let videoId = '';

    if (doesFileExist(mediaStats.path)) {
        videoId = await generateMediaId(mediaStats.path);
    } else {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: 'File does not exist',
            mediaType: 'video',
        };
    }

    const fileName = mediaStats.path.split('/').pop();

    const duplicateVideo = checkForDuplicate(videoId);
    let doesVideoExistInTargetLibrary = false;
    if (duplicateVideo) {
        const existingFileStats = getVideoDetailsById(videoId);
        let targetVideoPath = existingFileStats.path;
        targetVideoPath = path.join(getLibDir(), targetVideoPath);

        doesVideoExistInTargetLibrary = doesFileExist(targetVideoPath);

        if (doesVideoExistInTargetLibrary) {
            if (isSameLibraryFileName(mediaStats.path, targetVideoPath)) {
                return removeExactDuplicate(mediaStats, targetVideoPath, mediaTypes.VIDEO);
            }

            return {
                status: 'na',
                fileStats: mediaStats,
                errorDetails: `Video ${mediaStats.path} has the same content as existing library file: ${targetVideoPath}`,
                existingLibraryPath: targetVideoPath,
                mediaType: mediaTypes.VIDEO,
            };
        } else {
            try {
                await fse.move(mediaStats.path, targetVideoPath);
                return {
                    status: responseStatus.SUCCESS,
                    newMediaStats: existingFileStats,
                    mediaType: 'video',
                };
            } catch (e) {
                return {
                    status: 'failure',
                    fileStats: mediaStats,
                    errorDetails: e,
                    mediaType: 'video',
                };
            }
        }
    }

    const collectionYear = getFileYear(mediaStats.birthtimeMs);

    const uniqueIDPrefix = `_${videoId}_`;

    const strippedRelativePath = mediaStats.path.replace(getLibraryRootPath(), '');

    let collectionName = createCollectionName(strippedRelativePath);
    // strip down the year if used in the beining.
    collectionName = trimCollectionNameWithSameYear(collectionName, collectionYear);

    let fileNameWihoutId = fileName;

    if (fileNameWihoutId.startsWith(uniqueIDPrefix) && fileNameWihoutId.length > uniqueIDPrefix.length) {
        fileNameWihoutId = fileNameWihoutId.substring(uniqueIDPrefix.length);
    }

    let uniqueFileName = uniqueIDPrefix + fileNameWihoutId;

    uniqueFileName = validateFilename(uniqueFileName);

    const newPathForVideo = path.join(String(collectionYear), collectionName, uniqueFileName);

    const collectionDetails = getCollectionByYearAndLabel(collectionYear, collectionName);

    let collection_id = '';
    if (collectionDetails) {
        collection_id = collectionDetails.id;
    } else {
        collection_id = getUniqueID();
    }

    let videoDuration = null;
    try {
        videoDuration = await getVideoDuration(mediaStats.path);
    } catch (e) {}

    const newMediaStats = {
        id: videoId,
        name: fileNameWihoutId,
        birthtimeMs: parseInt(mediaStats.birthtimeMs),
        path: newPathForVideo,
        size: mediaStats.size,
        coll: collectionName,
        collection_id: collection_id,
        duration: videoDuration,
        has_preview: false,
    };

    try {
        const fullPath = path.join(targetLibrary, newPathForVideo);

        try {
            await fse.move(mediaStats.path, fullPath);
            return {
                status: responseStatus.SUCCESS,
                newMediaStats: newMediaStats,
                fullPath: fullPath,
                mediaType: 'video',
            };
        } catch (e) {
            return {
                status: 'failure',
                fileStats: mediaStats,
                errorDetails: e,
                mediaType: 'video',
            };
        }
    } catch (e) {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: e,
            mediaType: 'video',
        };
    }
};

/**
 * Imports a single image file into the target library.
 *
 * Steps:
 *  1. Generates a content-based hash ID for the file.
 *  2. Checks for duplicates — returns 'na' if the image already exists in the library.
 *  3. For new images: resolves the target collection, moves the file, and returns full media metadata.
 *
 * @param {object} mediaStats - File metadata from the scanner (path, birthtimeMs, size, etc.)
 * @param {string} targetLibrary - Absolute path to the library root directory.
 * @returns {Promise<{status: responseStatus.SUCCESS|'failure'|'na', newMediaStats?: object, fileStats?: object, errorDetails?: string, mediaType: string}>}
 */
const importImageToLibrary = async (mediaStats = {}, targetLibrary = '') => {
    await timeout(TIME_BETWEEN_IMPORTS);

    let imageId = '';

    if (doesFileExist(mediaStats.path)) {
        imageId = await generateMediaId(mediaStats.path);
    } else {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: 'File does not exist',
            mediaType: mediaTypes.IMAGE,
        };
    }

    const isDuplicateImage = checkForDuplicateImage(imageId);
    if (isDuplicateImage) {
        const { getImageDetailsById } = require('../image-library/imageLibraryDbService');
        const originalImage = getImageDetailsById(imageId);
        const originalImagePath = originalImage?.path ? path.join(getLibDir(), originalImage.path) : 'unknown';

        if (originalImagePath !== 'unknown' && doesFileExist(originalImagePath) && isSameLibraryFileName(mediaStats.path, originalImagePath)) {
            return removeExactDuplicate(mediaStats, originalImagePath, mediaTypes.IMAGE);
        }

        return {
            status: 'na',
            fileStats: mediaStats,
            errorDetails: `Image ${mediaStats.path} has the same content as existing library file: ${originalImagePath}`,
            existingLibraryPath: originalImagePath,
            mediaType: mediaTypes.IMAGE,
        };
    }

    const fileName = mediaStats.path.split('/').pop();
    const collectionYear = getFileYear(mediaStats.birthtimeMs);

    const uniqueIDPrefix = `_${imageId}_`;
    const strippedRelativePath = mediaStats.path.replace(getLibraryRootPath(), '');

    let collectionName = createCollectionName(strippedRelativePath);
    // strip down the year if used in the beining.
    collectionName = trimCollectionNameWithSameYear(collectionName, collectionYear);

    let fileNameWihoutId = fileName;

    if (fileNameWihoutId.startsWith(uniqueIDPrefix) && fileNameWihoutId.length > uniqueIDPrefix.length) {
        fileNameWihoutId = fileNameWihoutId.substring(uniqueIDPrefix.length);
    }

    let uniqueFileName = uniqueIDPrefix + fileNameWihoutId;
    uniqueFileName = validateFilename(uniqueFileName);

    const newPathForImage = path.join(String(collectionYear), collectionName, uniqueFileName);

    const collectionDetails = getCollectionByYearAndLabel(collectionYear, collectionName);

    let collection_id = '';
    if (collectionDetails) {
        collection_id = collectionDetails.id;
    } else {
        collection_id = getUniqueID();
    }

    const newMediaStats = {
        id: imageId,
        name: fileNameWihoutId,
        birthtimeMs: parseInt(mediaStats.birthtimeMs),
        path: newPathForImage,
        size: mediaStats.size,
        coll: collectionName,
        collection_id: collection_id,
        year: collectionYear,
    };

    try {
        const fullPath = path.join(targetLibrary, newPathForImage);

        try {
            await fse.move(mediaStats.path, fullPath);
            return {
                status: responseStatus.SUCCESS,
                newMediaStats: newMediaStats,
                fullPath: fullPath,
                mediaType: mediaTypes.IMAGE,
            };
        } catch (e) {
            return {
                status: 'failure',
                fileStats: mediaStats,
                errorDetails: e,
                mediaType: mediaTypes.IMAGE,
            };
        }
    } catch (e) {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: e,
            mediaType: mediaTypes.IMAGE,
        };
    }
};

const importAudioToLibrary = async (mediaStats = {}, targetLibrary = '') => {
    await timeout(TIME_BETWEEN_IMPORTS);

    let audioId = '';

    if (doesFileExist(mediaStats.path)) {
        audioId = await generateMediaId(mediaStats.path);
    } else {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: 'File does not exist',
            mediaType: mediaTypes.AUDIO,
        };
    }

    const isDuplicateAudio = checkForDuplicateAudio(audioId);
    if (isDuplicateAudio) {
        const { getAudioDetailsById } = require('../audio-library/audioLibraryDbService');
        const originalAudio = getAudioDetailsById(audioId);
        const originalAudioPath = originalAudio?.path ? path.join(getLibDir(), originalAudio.path) : 'unknown';

        if (originalAudioPath !== 'unknown' && doesFileExist(originalAudioPath) && isSameLibraryFileName(mediaStats.path, originalAudioPath)) {
            return removeExactDuplicate(mediaStats, originalAudioPath, mediaTypes.AUDIO);
        }

        return {
            status: 'na',
            fileStats: mediaStats,
            errorDetails: `Audio ${mediaStats.path} has the same content as existing library file: ${originalAudioPath}`,
            existingLibraryPath: originalAudioPath,
            mediaType: mediaTypes.AUDIO,
        };
    }

    const fileName = mediaStats.path.split('/').pop();
    const collectionYear = getFileYear(mediaStats.birthtimeMs);

    const uniqueIDPrefix = `_${audioId}_`;
    const strippedRelativePath = mediaStats.path.replace(getLibraryRootPath(), '');

    let collectionName = createCollectionName(strippedRelativePath);
    collectionName = trimCollectionNameWithSameYear(collectionName, collectionYear);

    let fileNameWihoutId = fileName;

    if (fileNameWihoutId.startsWith(uniqueIDPrefix) && fileNameWihoutId.length > uniqueIDPrefix.length) {
        fileNameWihoutId = fileNameWihoutId.substring(uniqueIDPrefix.length);
    }

    let uniqueFileName = uniqueIDPrefix + fileNameWihoutId;
    uniqueFileName = validateFilename(uniqueFileName);

    const newPathForAudio = path.join(String(collectionYear), collectionName, uniqueFileName);

    const collectionDetails = getCollectionByYearAndLabel(collectionYear, collectionName);

    let collection_id = '';
    if (collectionDetails) {
        collection_id = collectionDetails.id;
    } else {
        collection_id = getUniqueID();
    }

    let audioDuration = null;
    try {
        audioDuration = await getVideoDuration(mediaStats.path);
    } catch (e) {}

    const newMediaStats = {
        id: audioId,
        name: fileNameWihoutId,
        birthtimeMs: parseInt(mediaStats.birthtimeMs),
        path: newPathForAudio,
        size: mediaStats.size,
        coll: collectionName,
        collection_id: collection_id,
        year: collectionYear,
        role: mediaStats.role || mediaTypes.AUDIO,
        duration: audioDuration ?? null,
    };

    try {
        const fullPath = path.join(targetLibrary, newPathForAudio);

        try {
            await fse.move(mediaStats.path, fullPath);
            return {
                status: responseStatus.SUCCESS,
                newMediaStats: newMediaStats,
                fullPath: fullPath,
                mediaType: mediaTypes.AUDIO,
            };
        } catch (e) {
            return {
                status: 'failure',
                fileStats: mediaStats,
                errorDetails: e,
                mediaType: mediaTypes.AUDIO,
            };
        }
    } catch (e) {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: e,
            mediaType: mediaTypes.AUDIO,
        };
    }
};

const enrichMediaStatsWithContentCreationTime = async (mediaStats = {}) => {
    try {
        const contentCreationTime = await getContentCreationTime(mediaStats.path, mediaStats.mediaType);

        const preferredTimestamp = getPreferredMediaTimestamp(contentCreationTime, mediaStats.birthtimeMs);

        return {
            ...mediaStats,
            birthtimeMs: preferredTimestamp,
        };
    } catch (e) {
        return mediaStats;
    }
};

const importMediaToLibrary = async (mediaStats = {}, targetLibrary = '') => {
    if (!mediaStats.mediaType) {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: 'Media type is missing',
            mediaType: 'unknown',
        };
    }

    if (mediaStats.size === 0) {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: 'File size is 0 bytes',
            mediaType: mediaStats.mediaType,
        };
    }

    // before importing check if the file already exists in the target library
    if (!doesFileExist(path.join(mediaStats.path))) {
        return {
            status: 'failure',
            fileStats: mediaStats,
            errorDetails: `File path not found`,
            mediaType: mediaStats.mediaType,
        };
    }

    const normalizedMediaStats = await enrichMediaStatsWithContentCreationTime(mediaStats);

    if (normalizedMediaStats.mediaType === mediaTypes.VIDEO) {
        return importVideoToLibrary(normalizedMediaStats, targetLibrary);
    }

    if (normalizedMediaStats.mediaType === mediaTypes.IMAGE) {
        return importImageToLibrary(normalizedMediaStats, targetLibrary);
    }

    if (normalizedMediaStats.mediaType === mediaTypes.AUDIO) {
        return importAudioToLibrary(normalizedMediaStats, targetLibrary);
    }

    return {
        status: 'failure',
        fileStats: normalizedMediaStats,
        errorDetails: `Unsupported media type for file: ${normalizedMediaStats.path}`,
        mediaType: normalizedMediaStats.mediaType,
    };
};

/**
 * Persists the current import state to the non-imported DB file.
 * Filters out already-imported entries so only pending files remain on disk.
 * Used for crash recovery — on restart, only files still in this list will be re-imported.
 * Called periodically (every NON_IMPORTED_LIST_FLUSH_INTERVAL files) rather than on every
 * file to reduce redundant disk writes during large imports.
 *
 * @param {object[]} mediaList - The full media list with `imported` flags set.
 */
const updateNonImportedList = (mediaList) => {
    const updatedMediaList = mediaList.filter((item) => item.imported !== true);
    writeJSONFile(getNonImportedLibraryDb(), updatedMediaList);
};

/**
 * Sequentially imports a list of pending media files into the library.
 *
 * For each file:
 *  - Skips already-imported entries.
 *  - Delegates to importVideoToLibrary or importImageToLibrary via importMediaToLibrary.
 *  - On success: generates a thumbnail, marks the file as imported, and emits UI progress events.
 *  - On 'na' (duplicate): marks as imported without thumbnail generation.
 *  - On failure: logs the error and flags the file for retry on next startup.
 *
 * The non-imported DB is flushed to disk every NON_IMPORTED_LIST_FLUSH_INTERVAL files
 * (and once more after the loop) to balance crash-safety against write overhead.
 *
 * @param {object[]} mediaList - Array of file metadata objects to import.
 * @param {string} libraryPath - Absolute path to the target library directory.
 * @returns {Promise<{status: responseStatus.SUCCESS|'failure'|'import partially successful', message: string, importedMediaCount: number}|null>}
 *   Returns null if libraryPath is not provided.
 */
const importMedia = async (mediaList, libraryPath = '', options = {}) => {
    const { emitProgress = true } = options;

    if (libraryPath === '') {
        logLibraryError('Library Path not defined');
        return null;
    }

    const sleepBlockerId = startImportSleepBlocker();

    try {
        let importErrorCount = 0;
        let importedMediaCount = 0;
        let attemptedMediaCount = 0;
        let filesSinceLastFlush = 0;
        let hasEmittedStart = false;

        for (let i = 0; i < mediaList.length; i++) {
            if (mediaList[i].imported == true || mediaList[i] === false) continue;

            // Defer the "Importing started" signal until we know there is at least
            // one file that actually needs importing, so the UI is not shown during
            // routine library validation when everything is already up to date.
            if (!hasEmittedStart && emitProgress) {
                emitToUI(mainThreadEvents.ON_IMPORT_PROGRESS, {
                    totalCount: mediaList.length,
                    currentIndex: 0,
                    message: `Importing started.`,
                });
                hasEmittedStart = true;
            }

            let operationData;
            try {
                operationData = await importMediaToLibrary(mediaList[i], libraryPath);
            } catch (e) {
                operationData = {
                    status: 'failure',
                    fileStats: mediaList[i],
                    errorDetails: e,
                    mediaType: mediaList[i].mediaType || 'unknown',
                };
            }
            attemptedMediaCount++;

            if (operationData.status === responseStatus.SUCCESS) {
                if (mediaList.length < MAX_INLINE_THUMBNAIL_IMPORT_COUNT) {
                    try {
                        const thumbnailPath = await createThumbnailAndSave(
                            operationData.mediaType,
                            operationData.newMediaStats?.id,
                            operationData?.fullPath,
                        );

                        if (thumbnailPath) {
                            upsertMediaProcessingStatus(
                                operationData.newMediaStats?.id,
                                operationData.mediaType,
                                mediaProcessingStatus.DONE,
                            );
                        }
                    } catch (e) {
                        upsertMediaProcessingStatus(
                            operationData.newMediaStats?.id,
                            operationData.mediaType,
                            mediaProcessingStatus.FAILED,
                        );
                    }
                } else {
                    upsertMediaProcessingStatus(
                        operationData.newMediaStats?.id,
                        operationData.mediaType,
                        mediaProcessingStatus.PENDING,
                    );
                }

                let gpsData = await extractGPSData(operationData?.fullPath, operationData.mediaType);

                if (gpsData) {
                    if (gpsData.latitude && gpsData.longitude) {
                        operationData.newMediaStats.latitude = gpsData.latitude;
                        operationData.newMediaStats.longitude = gpsData.longitude;
                    }
                }
                mediaList[i].imported = true;
                importedMediaCount++;
                filesSinceLastFlush++;

                if (filesSinceLastFlush >= NON_IMPORTED_LIST_FLUSH_INTERVAL) {
                    updateNonImportedList(mediaList);
                    filesSinceLastFlush = 0;
                }

                serviceEventBus.publish(interServiceEvents.IMPORT_FILE_SUCCESS, {
                    totalCount: mediaList.length,
                    currentIndex: i + 1,
                    completedMediaStats: operationData.newMediaStats,
                    mediaType: operationData.mediaType,
                    videoList: mediaList,
                });

                if (emitProgress) {
                    emitToUI(mainThreadEvents.ON_IMPORT_PROGRESS, {
                        data: {
                            totalCount: mediaList.length,
                            currentIndex: i + 1,
                        },
                        message: `Importing ${i + 1} files of total ${mediaList.length} files...`,
                    });
                }
            } else if (operationData.status === 'duplicate_auto_deleted') {
                mediaList[i].imported = true;
                importedMediaCount++;
                filesSinceLastFlush++;

                if (filesSinceLastFlush >= NON_IMPORTED_LIST_FLUSH_INTERVAL) {
                    updateNonImportedList(mediaList);
                    filesSinceLastFlush = 0;
                }
            } else if (operationData.status === 'na') {
                mediaList[i].imported = true;
                importedMediaCount++;
                filesSinceLastFlush++;

                if (filesSinceLastFlush >= NON_IMPORTED_LIST_FLUSH_INTERVAL) {
                    updateNonImportedList(mediaList);
                    filesSinceLastFlush = 0;
                }

                recordImportError(operationData);
            } else {
                mediaList[i].imported = false;
                mediaList[i].importError = operationData.errorDetails;
                importErrorCount++;
                filesSinceLastFlush++;
                recordImportError(operationData);

                if (filesSinceLastFlush >= NON_IMPORTED_LIST_FLUSH_INTERVAL) {
                    updateNonImportedList(mediaList);
                    filesSinceLastFlush = 0;
                }
            }

            if (attemptedMediaCount % IMPORT_COOLDOWN_BATCH_SIZE === 0 && i < mediaList.length - 1) {
                await timeout(IMPORT_COOLDOWN_MS);
            }
        }

        // Final flush to ensure any remaining progress is persisted
        if (filesSinceLastFlush > 0) {
            updateNonImportedList(mediaList);
        }

        let status = responseStatus.SUCCESS;
        if (importedMediaCount === mediaList.length) {
            status = responseStatus.SUCCESS;
        } else if (importErrorCount === mediaList.length) {
            status = 'failure';
        } else if (importErrorCount > 0 && importedMediaCount > 0) {
            status = 'import partially successful';
        }
        return {
            status: status,
            message: `Could not import ${importErrorCount} files.`,
            importedMediaCount: importedMediaCount,
        };
    } finally {
        stopImportSleepBlocker(sleepBlockerId);
    }
};

/**
 * Removes empty source folders left behind after import.
 * Only considers directories that are not part of the system directory list
 * (i.e. not the library, thumbnails, trash, or private dirs).
 * Leaves non-empty directories untouched.
 */
const cleanupImportSourceFolders = async () => {
    const allDirectoryNames = await getDirectories(getLibraryRootPath());
    const redundantDirectories = allDirectoryNames.filter((item) => !systemConfig.SYSTEM_DIRECTORY_LIST_REGEX.test(item));

    for (let i = 0; i < redundantDirectories.length; i++) {
        await removeEmptyDirectories(path.join(getLibraryRootPath(), redundantDirectories[i]));
    }
};

module.exports = {
    importMedia,
    cleanupImportSourceFolders,
};
