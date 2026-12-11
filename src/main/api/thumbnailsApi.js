const serviceMethods = require('../../constants/serviceMethods');
const thumbnailsApi = (ipcRenderer) => ({
    stopThumbnailsBatchProcessing: () => ipcRenderer.invoke(serviceMethods.THUMBNAILS_STOP_BATCH_PROCESSING),
});
module.exports = { thumbnailsApi };
