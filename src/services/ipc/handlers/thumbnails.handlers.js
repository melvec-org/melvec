const { stopPendingThumbnailProcessingService } = require('../../thumbnail/thumbnail.service');
const serviceMethods = require('../../../constants/serviceMethods');

const thumbnailServiceHandlers = [
    [serviceMethods.THUMBNAILS_STOP_BATCH_PROCESSING, async (collectionId) => stopPendingThumbnailProcessingService(collectionId)],
];

module.exports = {
    thumbnailServiceHandlers,
};
