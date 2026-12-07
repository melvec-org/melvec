const fs = require('fs');
const path = require('path');
const mainThreadEvents = require('../../events/mainThreadEvents');
const { respondSuccess, respondError, respondFailure, streamToUI } = require('../service-utils/sendToUI');
const { convertFormat, stopConversion } = require('../video-transcoding/convertFormat');
const { convertToJPG } = require('../service-utils/convertToJPG');
const { importMedia } = require('../bootstrap-services/importMedia');
const { markImportErrorConvertedAndImported } = require('../import-export/importErrorManagement');
const { getLibDir } = require('../servicePathConfig');
const getMediaTypeFromPath = require('../service-utils/getMediaTypeFromPath');
const responseStatus = require('../../constants/responseStatus');

const BATCH_PROCESS_BREATHER_INTERVAL = 100;
const MAX_MEDIA_CONVERSION_QUEUE_SIZE = 1;

const conversionStatus = {
    IDLE: 'idle',
    QUEUED: 'queued',
    PROCESSING: 'processing',
    STOPPING: 'stopping',
    STOPPED: 'stopped',
    COMPLETE: 'complete',
    ERROR: 'error',
};

let conversionProcess = {
    status: conversionStatus.IDLE,
    progress: {
        currentIndex: 0,
        totalItems: 0,
        currentItemPath: '',
        message: '',
    },
    error: null,
    results: [],
};

let conversionProcessCommand = null;
let activeConvertAndImportJob = null;
const convertAndImportQueue = [];

const timeout = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isStopRequested = () => conversionProcessCommand === 'STOP_MEDIA_CONVERSION';

const getOutputPath = (mediaPath, format) => {
    const ext = path.extname(mediaPath);
    const basePath = ext ? mediaPath.slice(0, -ext.length) : mediaPath;
    return `${basePath}.${format.replace(/^\./, '').toLowerCase()}`;
};

const getConvertedMediaPath = (conversionResult) => {
    if (typeof conversionResult === 'string') return conversionResult;
    return conversionResult?.destinationPath || '';
};

const getImportMediaStats = (mediaPath) => {
    const stats = fs.statSync(mediaPath);

    return {
        path: mediaPath,
        name: path.basename(mediaPath),
        birthtimeMs: Math.floor(stats.birthtimeMs),
        size: stats.size,
        type: 'file',
        mediaType: getMediaTypeFromPath(mediaPath),
    };
};

/**
 * Streams convert/import progress for a single import-error item to the renderer.
 *
 * This is intentionally separate from the global import progress event so convert/import
 * flows do not trigger the normal import progress popup.
 *
 * @param {Object} job Active or queued convert/import job.
 * @param {Object} [job.importError] Import error record being converted/imported.
 * @returns {void}
 */
const streamConvertAndImportUpdate = (job = {}) => {
    streamToUI(mainThreadEvents.ON_IMPORT_ERROR_CONVERT_AND_IMPORT_PROCESS, {
        errorId: job.importError?.id || '',
        status: conversionProcess.status,
        progress: conversionProcess.progress,
        error: conversionProcess.error,
        queuePosition: convertAndImportQueue.findIndex((queuedJob) => queuedJob.importError?.id === job.importError?.id) + 1 || null,
    });
};

const markConversionStopped = () => {
    conversionProcess.status = conversionStatus.STOPPED;
    conversionProcess.progress.message = 'Media conversion stopped.';
    streamConvertAndImportUpdate(activeConvertAndImportJob || {});
};

const processMediaConversion = async ({ mediaType, mediaPath, format }) => {
    const normalizedType = String(mediaType || '').toLowerCase();
    const normalizedFormat = String(format || '').replace(/^\./, '').toLowerCase();

    if (normalizedType === 'video') {
        return convertFormat(mediaPath, normalizedFormat || 'mp4');
    }

    if (normalizedType === 'image') {
        return convertToJPG(mediaPath, getOutputPath(mediaPath, normalizedFormat || 'jpg'));
    }

    throw new Error('Unsupported media type.');
};

/**
 * Converts an unsupported import-error media file, imports the converted output into the
 * library, then marks the original import-error record as converted/imported.
 *
 * Side effects:
 * - writes a converted file next to the original unsupported file
 * - imports the converted output into the library via importMedia
 * - moves the original unsupported file into the converted/imported system folder
 * - updates import-errors.json through markImportErrorConvertedAndImported
 * - emits convert/import progress updates to the UI
 *
 * @param {Object} job Convert/import job payload.
 * @param {Object} job.importError Import error record to process.
 * @param {string} [job.format] Optional destination format. Defaults to jpg for images, mp4 for videos.
 * @returns {Promise<{conversionResult: Object|string, importResult: Object, importError: Object}>}
 * @throws {Error} When conversion fails, import fails, stop is requested, or no converted path is produced.
 */
const processConvertAndImportJob = async ({ importError = {}, format = '' }) => {
    const conversionResult = await processMediaConversion({
        mediaType: importError.mediaType,
        mediaPath: importError.path,
        format: format || (importError.mediaType === 'image' ? 'jpg' : 'mp4'),
    });
    const convertedMediaPath = getConvertedMediaPath(conversionResult);

    if (isStopRequested()) {
        throw new Error('Media conversion stopped.');
    }

    if (!convertedMediaPath) {
        throw new Error('Conversion did not return a converted file path.');
    }

    conversionProcess.progress.message = 'Importing converted media.';
    streamConvertAndImportUpdate(activeConvertAndImportJob || {});

    const importResult = await importMedia([getImportMediaStats(convertedMediaPath)], getLibDir(), { emitProgress: false });

    if (importResult?.status !== responseStatus.SUCCESS) {
        throw new Error(importResult?.message || 'Converted media import failed.');
    }

    const updatedImportError = await markImportErrorConvertedAndImported(importError.id);

    return {
        conversionResult,
        importResult,
        importError: updatedImportError,
    };
};

const runNextConvertAndImportJob = () => {
    if (activeConvertAndImportJob || convertAndImportQueue.length === 0) {
        return;
    }

    activeConvertAndImportJob = convertAndImportQueue.shift();

    conversionProcess = {
        status: conversionStatus.PROCESSING,
        progress: {
            currentIndex: 1,
            totalItems: 1,
            currentItemPath: activeConvertAndImportJob.importError.path || '',
            message: 'Starting convert and import.',
        },
        error: null,
        results: [],
    };
    streamConvertAndImportUpdate(activeConvertAndImportJob);

    Promise.resolve()
        .then(() => processConvertAndImportJob(activeConvertAndImportJob))
        .then((result) => {
            conversionProcess.status = conversionStatus.COMPLETE;
            conversionProcess.progress.message = 'Convert and import completed.';
            conversionProcess.results.push(result);
            streamConvertAndImportUpdate(activeConvertAndImportJob);
            activeConvertAndImportJob.resolve(result);
        })
        .catch((e) => {
            if (isStopRequested()) {
                markConversionStopped();
                activeConvertAndImportJob.reject(new Error('Media conversion stopped.'));
                return;
            }

            conversionProcess.status = conversionStatus.ERROR;
            conversionProcess.error = e?.message || String(e);
            conversionProcess.progress.message = 'Convert and import failed.';
            streamConvertAndImportUpdate(activeConvertAndImportJob);
            activeConvertAndImportJob.reject(e);
        })
        .finally(() => {
            activeConvertAndImportJob = null;

            if (!isStopRequested()) {
                runNextConvertAndImportJob();
            }
        });
};

/**
 * Starts a convert-and-import request for an import-error media file.
 *
 * The queue currently allows one waiting item while another item may be processing.
 * The returned promise resolves only after this item completes or fails. Progress is
 * streamed separately with ON_IMPORT_ERROR_CONVERT_AND_IMPORT_PROCESS.
 *
 * @param {Object} importError Import error record for the unsupported media file.
 * @param {string} [format] Optional destination format override.
 * @returns {Promise<Object>} UI response object from respondSuccess/respondError/respondFailure.
 */
const convertAndImportMedia = async (importError = {}, format = '') => {
    const queuedJobCount = convertAndImportQueue.length;

    if (queuedJobCount >= MAX_MEDIA_CONVERSION_QUEUE_SIZE) {
        return respondFailure('Only one media conversion can be queued at a time.', {
            maxQueueSize: MAX_MEDIA_CONVERSION_QUEUE_SIZE,
            queueSize: queuedJobCount,
            active: Boolean(activeConvertAndImportJob),
        });
    }

    return new Promise((resolve) => {
        convertAndImportQueue.push({
            importError,
            format,
            resolve: (result) => resolve(respondSuccess('Convert and import completed successfully.', result)),
            reject: (e) => resolve(respondError(e?.message || e)),
        });

        const queuePosition = convertAndImportQueue.length;
        conversionProcess.status = activeConvertAndImportJob ? conversionStatus.QUEUED : conversionStatus.PROCESSING;
        conversionProcess.progress.message = activeConvertAndImportJob
            ? 'Convert and import queued.'
            : 'Starting convert and import.';

        runNextConvertAndImportJob();

        if (activeConvertAndImportJob && queuePosition > 0) {
            return;
        }
    });
};

const startMediaFormatConversion = async (mediaType, mediaPaths = [], format = '') => {
    try {
        if (conversionProcess.status === conversionStatus.PROCESSING || conversionProcess.status === conversionStatus.STOPPING) {
            return respondFailure('Media format conversion is already in progress.', conversionProcess);
        }

        const queuedItems = Array.isArray(mediaPaths) ? mediaPaths : [mediaPaths];
        const validItems = queuedItems.filter((mediaPath) => typeof mediaPath === 'string' && mediaPath.trim() !== '');

        if (validItems.length === 0) {
            return respondError('No media files provided for conversion.');
        }

        conversionProcess = {
            status: conversionStatus.PROCESSING,
            progress: {
                currentIndex: 1,
                totalItems: validItems.length,
                currentItemPath: '',
                message: 'Starting media format conversion.',
            },
            error: null,
            results: [],
        };
        conversionProcessCommand = 'START_MEDIA_CONVERSION';

        for (const mediaPath of validItems) {
            if (isStopRequested()) {
                markConversionStopped();
                break;
            }

            conversionProcess.progress.currentItemPath = mediaPath;

            try {
                const result = await processMediaConversion({ mediaType, mediaPath, format });
                conversionProcess.results.push({ mediaPath, status: 'completed', result });
            } catch (e) {
                conversionProcess.results.push({
                    mediaPath,
                    status: 'failed',
                    error: e?.message || String(e),
                });
            }

            if (isStopRequested()) {
                markConversionStopped();
                break;
            }

            conversionProcess.progress.message = `${conversionProcess.progress.currentIndex} of ${conversionProcess.progress.totalItems} processed.`;
            conversionProcess.progress.currentIndex++;
            await timeout(BATCH_PROCESS_BREATHER_INTERVAL);
        }

        if (conversionProcess.status !== conversionStatus.STOPPED) {
            conversionProcess.status = conversionStatus.COMPLETE;
            conversionProcess.progress.message = 'All media conversions completed.';
        }

        return respondSuccess('Media format conversion completed.', conversionProcess);
    } catch (e) {
        if (isStopRequested()) {
            markConversionStopped();
            return respondSuccess('Media format conversion stopped.', conversionProcess);
        }

        conversionProcess.status = conversionStatus.ERROR;
        conversionProcess.error = e?.message || String(e);
        return respondError(conversionProcess.error);
    }
};

const stopMediaFormatConversion = async () => {
    try {
        conversionProcessCommand = 'STOP_MEDIA_CONVERSION';

        while (convertAndImportQueue.length > 0) {
            const queuedJob = convertAndImportQueue.shift();
            queuedJob.reject(new Error('Media conversion stopped.'));
        }

        if (conversionProcess.status === conversionStatus.PROCESSING || conversionProcess.status === conversionStatus.QUEUED) {
            conversionProcess.status = conversionStatus.STOPPING;
            conversionProcess.progress.message = 'Stopping all media conversions...';
            await stopConversion();
        }

        markConversionStopped();

        return respondSuccess('All media conversions stopped.', conversionProcess);
    } catch (e) {
        markConversionStopped();
        return respondError(e?.message || e);
    }
};

const getMediaFormatConversionStatus = () => respondSuccess('Media conversion status fetched.', conversionProcess);

module.exports = {
    startMediaFormatConversion,
    stopMediaFormatConversion,
    getMediaFormatConversionStatus,
    convertAndImportMedia,
};
