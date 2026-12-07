const { initializeDb, getPendingThumbnailCount } = require('./mediaProcessingDbService');
const { getVideoIdsWithoutPreview } = require('../video-library/videoLibraryDbService');
const { startPendingThumbnailProcessingService } = require('../thumbnail/thumbnail.service');

const processingTaskTypes = {
    THUMBNAIL_GENERATION: 'thumbnailGeneration',
    VIDEO_PREVIEW_GENERATION: 'videoPreviewGeneration',
    NSFW_DETECTION: 'nsfwDetection',
    FACE_DETECTION: 'faceDetection',
    DESCRIPTION_GENERATION: 'descriptionGeneration',
};

const processingTaskLabels = {
    [processingTaskTypes.THUMBNAIL_GENERATION]: 'Thumbnail generation',
    [processingTaskTypes.VIDEO_PREVIEW_GENERATION]: 'Video preview generation',
    [processingTaskTypes.NSFW_DETECTION]: 'NSFW detection',
    [processingTaskTypes.FACE_DETECTION]: 'Face detection',
    [processingTaskTypes.DESCRIPTION_GENERATION]: 'Description generation',
};

const processingTaskPriority = [
    processingTaskTypes.THUMBNAIL_GENERATION,
    processingTaskTypes.VIDEO_PREVIEW_GENERATION,
    processingTaskTypes.NSFW_DETECTION,
    processingTaskTypes.FACE_DETECTION,
    processingTaskTypes.DESCRIPTION_GENERATION,
];

const createProcessingTaskStatus = (taskType, pendingCount) => ({
    taskType,
    label: processingTaskLabels[taskType],
    pendingCount,
    hasPending: pendingCount > 0,
    priority: processingTaskPriority.indexOf(taskType),
});

const getPendingVideoPreviewCount = () => {
    return getVideoIdsWithoutPreview().length;
};

const getPendingNsfwDetectionCount = () => {
    // is_nsfw currently stores the classification result only, not whether detection has run.
    // Return 0 until a separate nsfw processing status is added to media_processing_status.
    return 0;
};

const getPendingProcessingTasks = () => {
    const thumbnailPendingCount = getPendingThumbnailCount();
    const videoPreviewPendingCount = getPendingVideoPreviewCount();
    const nsfwDetectionPendingCount = getPendingNsfwDetectionCount();

    return [
        createProcessingTaskStatus(processingTaskTypes.THUMBNAIL_GENERATION, thumbnailPendingCount),
        createProcessingTaskStatus(processingTaskTypes.VIDEO_PREVIEW_GENERATION, videoPreviewPendingCount),
        createProcessingTaskStatus(processingTaskTypes.NSFW_DETECTION, nsfwDetectionPendingCount),
    ].filter((task) => task.hasPending);
};

const getNextPendingProcessingTask = () => {
    return getPendingProcessingTasks().sort((a, b) => a.priority - b.priority)[0] || null;
};

const hasPendingProcessingTasks = () => {
    return getPendingProcessingTasks().length > 0;
};

const initMediaProcessingService = () => {
    initializeDb();
};

const startNextPendingProcessingTask = () => {
    const nextPendingTask = getNextPendingProcessingTask();

    if (!nextPendingTask) {
        return null;
    }

    if (nextPendingTask.taskType === processingTaskTypes.THUMBNAIL_GENERATION) {
        return startPendingThumbnailProcessingService();
    }

    return null;
};

module.exports = {
    processingTaskTypes,
    processingTaskLabels,
    processingTaskPriority,
    initMediaProcessingService,
    getPendingProcessingTasks,
    getNextPendingProcessingTask,
    hasPendingProcessingTasks,
    startNextPendingProcessingTask,
};
