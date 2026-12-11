const mainThreadEvents = require('../../events/mainThreadEvents');
const { emitToUI } = require('../service-utils/sendToUI');
const { initThumbnailService, saveThumbnail } = require('./thumbnail');
const {
    enqueuePriorityThumbnailProcessingJob,
    startThumbnailProcessingQueue,
    startPendingThumbnailProcessingQueue,
    stopThumbnailProcessingQueue,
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
    const mediaDetailsList = args.mediaList;
    if (mediaDetailsList) {
        const enqueStatus = enqueuePriorityThumbnailProcessingJob(mediaDetailsList);
        if (enqueStatus) {
            startThumbnailProcessingQueue();
        }
    }
};

const startPendingThumbnailProcessingService = () => {
    return startPendingThumbnailProcessingQueue();
};

const stopPendingThumbnailProcessingService = () => {
    return stopThumbnailProcessingQueue();
};

module.exports = {
    saveThumbnailService,
    createThumbnailService,
    startPendingThumbnailProcessingService,
    stopPendingThumbnailProcessingService,
    initThumbnailService,
};
