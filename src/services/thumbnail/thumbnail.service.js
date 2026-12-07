const mainThreadEvents = require('../../events/mainThreadEvents');
const { emitToUI } = require('../service-utils/sendToUI');
const { initThumbnailService, saveThumbnail } = require('./thumbnail');
const {
    enqueuePriorityThumbnailProcessingJob,
    startThumbnailProcessingQueue,
    startPendingThumbnailProcessingQueue,
} = require('./batchThumbnailProcessor');

// this is a fallback service if ffmpeg does not work.
const saveThumbnailService = (eventData) => {
    saveThumbnail(eventData?.videoId, eventData?.imgBase64Data).then((data) => {
        if (data) {
            emitToUI(mainThreadEvents.ON_THUMBNAIL_UPDATE, { path: data });
        }
    });
};

const createThumbnailService = async (args) => {
    const enqueueResult = enqueuePriorityThumbnailProcessingJob(args);
    startThumbnailProcessingQueue();
    return enqueueResult;
};

const startPendingThumbnailProcessingService = () => {
    return startPendingThumbnailProcessingQueue();
};

module.exports = {
    saveThumbnailService,
    createThumbnailService,
    startPendingThumbnailProcessingService,
    initThumbnailService,
};
