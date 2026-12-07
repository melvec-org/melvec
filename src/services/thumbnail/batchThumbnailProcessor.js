const mainThreadEvents = require('../../events/mainThreadEvents');
const { emitToUI, streamToUI } = require('../service-utils/sendToUI');
const { createJobQueue, jobQueueStatus } = require('../service-utils/jobQueue');
const { createThumbnailAndSave } = require('./thumbnail');
const {
    mediaProcessingStatus,
    getPendingThumbnailMedia,
    upsertMediaProcessingStatus,
    updateThumbnailStatus,
} = require('../media-processing/mediaProcessingDbService');

const thumbnailProcessingStatus = Object.freeze({
    IDLE: 'idle',
    PROCESSING: 'processing',
    PAUSED: 'paused',
    STOPPING: 'stopping',
    STOPPED: 'stopped',
    ERROR: 'error',
});

let thumbnailProcessingState = {
    status: thumbnailProcessingStatus.IDLE,
    progress: {
        currentMediaId: '',
        queueSize: 0,
        message: '',
    },
    result: {
        completed: [],
        failed: [],
        cancelled: [],
    },
    error: null,
};

const PENDING_THUMBNAIL_BATCH_SIZE = 100;

let resumeThumbnailProcessing = null;
let shouldProcessPendingThumbnailBatches = false;
let isLoadingPendingThumbnailBatch = false;

const getQueueSize = () => thumbnailProcessingJobQueue.getAllJobs().filter((job) => job.status === jobQueueStatus.IN_QUEUE).length;

const streamThumbnailProcessingState = () => {
    streamToUI(mainThreadEvents.ON_BATCH_THUMBNAIL_PROCESS, getThumbnailProcessingQueueState());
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
    if (thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPED) {
        throw new Error('Thumbnail processing queue is stopped');
    }

    if (thumbnailProcessingState.status !== thumbnailProcessingStatus.PAUSED) {
        return;
    }

    await new Promise((resolve) => {
        resumeThumbnailProcessing = resolve;
    });

    if (
        thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPING ||
        thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPED
    ) {
        throw new Error('Thumbnail processing queue is stopped');
    }
};

const processThumbnailJob = async ({ mediaId, mediaType, mediaPath, isExternal } = {}) => {
    validateThumbnailJob({ mediaId, mediaType, mediaPath });

    try {
        await waitForThumbnailProcessingStart();

        thumbnailProcessingState.progress.currentMediaId = mediaId;
        setThumbnailProcessingState(thumbnailProcessingStatus.PROCESSING, `Creating thumbnail for ${mediaId}`);

        const thumbnailPath = await createThumbnailAndSave(mediaType, mediaId, mediaPath, isExternal);

        if (!thumbnailPath) {
            throw new Error(`Thumbnail generation returned empty path for mediaId: ${mediaId}`);
        }

        updateThumbnailStatus(mediaId, mediaProcessingStatus.DONE);
        thumbnailProcessingState.result.completed.push(mediaId);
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
        thumbnailProcessingState.progress.currentMediaId = '';
        streamThumbnailProcessingState();
    }
};

const onThumbnailJobProgress = ({ jobId, status, error }) => {
    thumbnailProcessingState.progress.queueSize = getQueueSize();

    if (status === jobQueueStatus.IN_QUEUE) {
        if (thumbnailProcessingState.status === thumbnailProcessingStatus.IDLE) {
            setThumbnailProcessingState(thumbnailProcessingStatus.PROCESSING, 'Thumbnail processing started.');
        } else {
            streamThumbnailProcessingState();
        }
        return;
    }

    if (status === jobQueueStatus.CANCELLED) {
        thumbnailProcessingState.result.cancelled.push(jobId);
        streamThumbnailProcessingState();
        return;
    }

    if (status === jobQueueStatus.FAILED) {
        thumbnailProcessingState.error = error;
        streamThumbnailProcessingState();
    }

    if (getQueueSize() === 0 && !thumbnailProcessingState.progress.currentMediaId) {
        if (shouldProcessPendingThumbnailBatches) {
            setThumbnailProcessingState(thumbnailProcessingStatus.PROCESSING, 'Loading next thumbnail batch.');
            setTimeout(() => {
                loadNextPendingThumbnailBatch();
            }, 0);
            return;
        }

        setThumbnailProcessingState(thumbnailProcessingStatus.IDLE, 'Thumbnail processing idle.');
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
        thumbnailProcessingState.status === thumbnailProcessingStatus.PAUSED ||
        thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPING ||
        thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPED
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
                continue;
            }

            const enqueueResult = enqueueThumbnailProcessingJob({
                mediaId: pendingMedia.mediaId,
                mediaType: pendingMedia.mediaType,
                mediaPath: pendingMedia.mediaPath,
                isExternal: pendingMedia.isExternal,
            });

            result.enqueued.push(enqueueResult);
        }

        if (pendingThumbnailMedia.length === 0) {
            shouldProcessPendingThumbnailBatches = false;
            setThumbnailProcessingState(thumbnailProcessingStatus.IDLE, 'Thumbnail processing completed.');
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

const enqueueThumbnailProcessingJob = ({ mediaId, mediaType, mediaPath, isExternal } = {}) => {
    validateThumbnailJob({ mediaId, mediaType, mediaPath });

    if (
        thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPING ||
        thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPED
    ) {
        return {
            accepted: false,
            jobId: mediaId,
            status: thumbnailProcessingState.status,
            queuePosition: null,
        };
    }

    upsertMediaProcessingStatus(mediaId, mediaType, mediaProcessingStatus.PENDING);

    const enqueueResult = thumbnailProcessingJobQueue.enqueue(mediaId, {
        mediaId,
        mediaType,
        mediaPath,
        isExternal,
    });

    thumbnailProcessingState.progress.queueSize = getQueueSize();
    streamThumbnailProcessingState();
    return enqueueResult;
};

const enqueuePriorityThumbnailProcessingJob = (thumbnailJob = {}) => {
    return enqueueThumbnailProcessingJob(thumbnailJob);
};

const pauseThumbnailProcessingQueue = () => {
    if (thumbnailProcessingState.status === thumbnailProcessingStatus.STOPPING) {
        return thumbnailProcessingState;
    }

    shouldProcessPendingThumbnailBatches = false;
    setThumbnailProcessingState(thumbnailProcessingStatus.PAUSED, 'Thumbnail processing paused.');
    return thumbnailProcessingState;
};

const startThumbnailProcessingQueue = () => {
    setThumbnailProcessingState(thumbnailProcessingStatus.PROCESSING, 'Thumbnail processing started.');

    if (typeof resumeThumbnailProcessing === 'function') {
        resumeThumbnailProcessing();
        resumeThumbnailProcessing = null;
    }

    return thumbnailProcessingState;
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
    return loadNextPendingThumbnailBatch();
};

const stopThumbnailProcessingQueue = async () => {
    shouldProcessPendingThumbnailBatches = false;
    setThumbnailProcessingState(thumbnailProcessingStatus.STOPPING, 'Stopping thumbnail processing...');

    const jobs = thumbnailProcessingJobQueue.getAllJobs();
    const queuedJobs = jobs.filter((job) => job.status === jobQueueStatus.IN_QUEUE);

    await Promise.all(queuedJobs.map((job) => thumbnailProcessingJobQueue.cancel(job.jobId)));

    if (typeof resumeThumbnailProcessing === 'function') {
        resumeThumbnailProcessing();
        resumeThumbnailProcessing = null;
    }

    setThumbnailProcessingState(thumbnailProcessingStatus.STOPPED, 'Thumbnail processing stopped.');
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
    thumbnailProcessingStatus,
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
