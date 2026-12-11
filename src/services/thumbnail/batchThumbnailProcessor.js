const mainThreadEvents = require('../../events/mainThreadEvents');
const { emitToUI, streamToUI } = require('../service-utils/sendToUI');
const { createJobQueue, jobQueueStatus } = require('../service-utils/jobQueue');
const { createThumbnailAndSave } = require('./thumbnail');
const batchProcessStates = require('../../constants/batchProcessStates');
const {
    mediaProcessingStatus,
    getPendingThumbnailMedia,
    updateThumbnailStatus,
    getPendingThumbnailCount,
    upsertBatchMediaProcessingStatus,
} = require('../media-processing/mediaProcessingDbService');

let thumbnailProcessingState = {
    status: batchProcessStates.IDLE,
    pausable: false,
    progress: {
        totalItems: 0,
        currentIndex: 0,
        currentMediaId: '',
        queueSize: 0,
        message: '',
    },
    result: {
        completed: 0,
        failed: [],
        cancelled: 0,
    },
    error: null,
};

const PENDING_THUMBNAIL_BATCH_SIZE = 100;

let resumeThumbnailProcessing = null;
let shouldProcessPendingThumbnailBatches = false;
let isLoadingPendingThumbnailBatch = false;

const getQueueSize = () => thumbnailProcessingJobQueue.getAllJobs().filter((job) => job.status === jobQueueStatus.IN_QUEUE).length;

let thumbnailStreamTimeout = null;
const streamThumbnailProcessingState = () => {
    if (thumbnailStreamTimeout) {
        clearTimeout(thumbnailStreamTimeout);
    }
    thumbnailStreamTimeout = setTimeout(() => {
        thumbnailStreamTimeout = null;

        streamToUI(mainThreadEvents.ON_BATCH_THUMBNAIL_PROCESS, thumbnailProcessingState);
    }, 100);
};

const setThumbnailProcessingState = (status, message = '') => {
    thumbnailProcessingState.status = status;
    thumbnailProcessingState.progress.queueSize = getQueueSize();
    thumbnailProcessingState.progress.message = message;
    streamThumbnailProcessingState();
};

const validateThumbnailJob = ({ mediaId, mediaType, mediaPath } = {}) => {
    if (!mediaId) {
        throw new Error('mediaId is required');
    }

    if (!mediaType) {
        throw new Error('mediaType is required');
    }

    if (!mediaPath) {
        throw new Error('mediaPath is required');
    }
};

const waitForThumbnailProcessingStart = async () => {
    if (thumbnailProcessingState.status === batchProcessStates.STOPPED) {
        throw new Error('Thumbnail processing queue is stopped');
    }

    if (thumbnailProcessingState.status !== batchProcessStates.PAUSED) {
        return;
    }

    await new Promise((resolve) => {
        resumeThumbnailProcessing = resolve;
    });

    if (thumbnailProcessingState.status === batchProcessStates.STOPPING || thumbnailProcessingState.status === batchProcessStates.STOPPED) {
        throw new Error('Thumbnail processing queue is stopped');
    }
};

const processThumbnailJob = async ({ mediaId, mediaType, mediaPath, isExternal, isBatchItem = false } = {}) => {
    validateThumbnailJob({ mediaId, mediaType, mediaPath });

    try {
        await waitForThumbnailProcessingStart();

        thumbnailProcessingState.progress.currentMediaId = mediaId;
        setThumbnailProcessingState(
            batchProcessStates.PROCESSING,
            `Processing ${thumbnailProcessingState.progress.currentIndex} of ${thumbnailProcessingState.progress.totalItems} items.`,
        );

        const thumbnailPath = await createThumbnailAndSave(mediaType, mediaId, mediaPath, isExternal);

        if (!thumbnailPath) {
            throw new Error(`Thumbnail generation returned empty path for mediaId: ${mediaId}`);
        }

        updateThumbnailStatus(mediaId, mediaProcessingStatus.DONE);
        thumbnailProcessingState.result.completed++;
        thumbnailProcessingState.progress.currentIndex++;
        streamThumbnailProcessingState();
        emitToUI(mainThreadEvents.ON_THUMBNAIL_UPDATE, { path: thumbnailPath });

        return thumbnailPath;
    } catch (error) {
        const errorMessage = error?.message || String(error);
        const isNoVisualStream = errorMessage.includes('No visual stream found');

        updateThumbnailStatus(mediaId, mediaProcessingStatus.FAILED);
        thumbnailProcessingState.result.failed.push({ mediaId, reason: isNoVisualStream ? 'no_visual_stream' : errorMessage });

        if (!isNoVisualStream) {
            thumbnailProcessingState.error = errorMessage;
            streamThumbnailProcessingState();
            throw error;
        }

        streamThumbnailProcessingState();
        return null;
    } finally {
        if (isBatchItem) {
            thumbnailProcessingState.progress.currentIndex += 1;
        }
        thumbnailProcessingState.progress.currentMediaId = '';
        streamThumbnailProcessingState();
    }
};

const onThumbnailJobProgress = ({ jobId, status, error }) => {
    thumbnailProcessingState.progress.queueSize = getQueueSize();

    if (status === jobQueueStatus.IN_QUEUE) {
        if (thumbnailProcessingState.status === batchProcessStates.IDLE) {
            setThumbnailProcessingState(batchProcessStates.PROCESSING, 'Processing started.');
        } else {
            streamThumbnailProcessingState();
        }
        return;
    }

    if (status === jobQueueStatus.CANCELLED) {
        thumbnailProcessingState.result.cancelled++;
        streamThumbnailProcessingState();
        return;
    }

    if (status === jobQueueStatus.FAILED) {
        thumbnailProcessingState.error = error;
        streamThumbnailProcessingState();
    }

    if (getQueueSize() === 0 && !thumbnailProcessingState.progress.currentMediaId) {
        if (shouldProcessPendingThumbnailBatches) {
            setThumbnailProcessingState(batchProcessStates.PROCESSING, 'Loading next thumbnail batch.');
            setTimeout(() => {
                loadNextPendingThumbnailBatch();
            }, 0);
            return;
        }

        setThumbnailProcessingState(batchProcessStates.IDLE, '');
    }
};

/**
 * Loads one batch of pending thumbnail work from the database and enqueues it.
 *
 * This function intentionally loads only `PENDING_THUMBNAIL_BATCH_SIZE` records at a time.
 * The next batch is scheduled by `onThumbnailJobProgress` only after the current queue drains,
 * so startup does not enqueue tens of thousands of jobs synchronously.
 *
 * @returns {null|{
 *   enqueued: Array<Object>,
 *   skipped: Array<{mediaId: string, reason: string}>,
 *   hasMore: boolean,
 *   queueState: Object
 * }} `null` when batch loading is disabled, already in progress, paused, stopping, or stopped.
 * Otherwise returns the result for the batch that was just loaded. `hasMore` means the current
 * DB read filled the batch size, so more pending items may exist; it is not a guaranteed total.
 */
const loadNextPendingThumbnailBatch = () => {
    if (!shouldProcessPendingThumbnailBatches || isLoadingPendingThumbnailBatch) {
        return null;
    }

    if (
        thumbnailProcessingState.status === batchProcessStates.PAUSED ||
        thumbnailProcessingState.status === batchProcessStates.STOPPING ||
        thumbnailProcessingState.status === batchProcessStates.STOPPED
    ) {
        return null;
    }

    isLoadingPendingThumbnailBatch = true;

    try {
        const pendingThumbnailMedia = getPendingThumbnailMedia(PENDING_THUMBNAIL_BATCH_SIZE);

        const result = {
            enqueued: [],
            skipped: [],
        };

        for (const pendingMedia of pendingThumbnailMedia) {
            if (!pendingMedia.mediaPath) {
                result.skipped.push({ mediaId: pendingMedia.mediaId, reason: 'media_path_not_found' });
                thumbnailProcessingState.result.skipped.push({
                    mediaId: pendingMedia.mediaId,
                    reason: 'media_path_not_found',
                });
                thumbnailProcessingState.progress.currentIndex += 1;
                updateThumbnailStatus(pendingMedia.mediaId, mediaProcessingStatus.FAILED);
                streamThumbnailProcessingState();
                continue;
            }

            const enqueueResult = enqueueThumbnailProcessingJob({
                mediaId: pendingMedia.mediaId,
                mediaType: pendingMedia.mediaType,
                mediaPath: pendingMedia.mediaPath,
                isExternal: pendingMedia.isExternal,
                isBatchItem: true,
            });

            result.enqueued.push(enqueueResult);
        }

        if (pendingThumbnailMedia.length === 0) {
            shouldProcessPendingThumbnailBatches = false;
            setThumbnailProcessingState(batchProcessStates.IDLE, 'Processing completed.');
        } else {
            startThumbnailProcessingQueue();
        }

        return {
            ...result,
            hasMore: pendingThumbnailMedia.length === PENDING_THUMBNAIL_BATCH_SIZE,
            queueState: getThumbnailProcessingQueueState(),
        };
    } finally {
        isLoadingPendingThumbnailBatch = false;
    }
};

const thumbnailProcessingJobQueue = createJobQueue({
    processJob: processThumbnailJob,
    progressHandler: onThumbnailJobProgress,
});

const enqueueThumbnailProcessingJob = ({ mediaId, mediaType, mediaPath, isExternal, isBatchItem = false } = {}) => {
    validateThumbnailJob({ mediaId, mediaType, mediaPath });

    if (thumbnailProcessingState.status === batchProcessStates.STOPPING || thumbnailProcessingState.status === batchProcessStates.STOPPED) {
        return {
            accepted: false,
            jobId: mediaId,
            status: thumbnailProcessingState.status,
            queuePosition: null,
        };
    }

    // upsertMediaProcessingStatus(mediaId, mediaType, mediaProcessingStatus.PENDING);

    const enqueueResult = thumbnailProcessingJobQueue.enqueue(mediaId, {
        mediaId,
        mediaType,
        mediaPath,
        isExternal,
        isBatchItem,
    });

    thumbnailProcessingState.progress.queueSize = getQueueSize();
    streamThumbnailProcessingState();
    return enqueueResult;
};

const enqueuePriorityThumbnailProcessingJob = (mediaListDetails = []) => {
    upsertBatchMediaProcessingStatus(mediaListDetails);

    mediaListDetails.forEach((mediaDetails) => {
        enqueueThumbnailProcessingJob(mediaDetails);
    });

    return true;
};

const pauseThumbnailProcessingQueue = () => {
    if (thumbnailProcessingState.status === batchProcessStates.STOPPING) {
        return thumbnailProcessingState;
    }

    shouldProcessPendingThumbnailBatches = false;
    setThumbnailProcessingState(batchProcessStates.PAUSED, 'Thumbnail processing paused.');
    return thumbnailProcessingState;
};

const startThumbnailProcessingQueue = () => {
    setThumbnailProcessingState(batchProcessStates.PROCESSING, 'Thumbnail processing started.');

    updateTotalItems();

    if (typeof resumeThumbnailProcessing === 'function') {
        resumeThumbnailProcessing();
        resumeThumbnailProcessing = null;
    }

    return thumbnailProcessingState;
};

const updateTotalItems = () => {
    if (thumbnailProcessingState.progress.totalItems === 0) {
        thumbnailProcessingState.progress.totalItems = getPendingThumbnailCount();
        thumbnailProcessingState.progress.currentIndex = 0;
    }
};

/**
 * Starts processing all pending thumbnails in bounded batches.
 *
 * The first batch is loaded immediately. Later batches are loaded automatically when the
 * thumbnail job queue becomes empty. This keeps the service responsive for large libraries.
 *
 * @returns {null|{
 *   enqueued: Array<Object>,
 *   skipped: Array<{mediaId: string, reason: string}>,
 *   hasMore: boolean,
 *   queueState: Object
 * }} The first loaded batch result, or `null` if a batch cannot be loaded because processing
 * is paused/stopping/stopped or another batch load is already in progress.
 */
const startPendingThumbnailProcessingQueue = () => {
    shouldProcessPendingThumbnailBatches = true;
    updateTotalItems();

    return loadNextPendingThumbnailBatch();
};

const stopThumbnailProcessingQueue = async () => {
    shouldProcessPendingThumbnailBatches = false;
    setThumbnailProcessingState(batchProcessStates.STOPPING, 'Stopping thumbnail processing...');

    const jobs = thumbnailProcessingJobQueue.getAllJobs();
    const queuedJobs = jobs.filter((job) => job.status === jobQueueStatus.IN_QUEUE);

    await Promise.all(queuedJobs.map((job) => thumbnailProcessingJobQueue.cancel(job.jobId)));

    if (typeof resumeThumbnailProcessing === 'function') {
        resumeThumbnailProcessing();
        resumeThumbnailProcessing = null;
    }

    setThumbnailProcessingState(batchProcessStates.STOPPED, 'Thumbnail processing stopped.');
    return thumbnailProcessingState;
};

const getThumbnailProcessingQueueState = () => ({
    ...thumbnailProcessingState,
    jobs: thumbnailProcessingJobQueue.getAllJobs(),
});

const getThumbnailProcessingJobStatus = (mediaId) => {
    if (!mediaId) {
        throw new Error('mediaId is required');
    }

    return thumbnailProcessingJobQueue.getStatus(mediaId);
};

const getAllThumbnailProcessingJobs = () => {
    return thumbnailProcessingJobQueue.getAllJobs();
};

module.exports = {
    enqueueThumbnailProcessingJob,
    enqueuePriorityThumbnailProcessingJob,
    pauseThumbnailProcessingQueue,
    startThumbnailProcessingQueue,
    startPendingThumbnailProcessingQueue,
    stopThumbnailProcessingQueue,
    getThumbnailProcessingQueueState,
    getThumbnailProcessingJobStatus,
    getAllThumbnailProcessingJobs,
};
