import ipcChannels from '__constants/ipcChannels';
import rendererEvents from '__events/rendererEvents';

const missingThumbnailsMap = new Map();

const BATCH_INTERVAL = 200;

let batchTimer = null;

const sendToServerForThumbnailCreation = () => {
    if (missingThumbnailsMap.size === 0) return;

    const mediaList = Array.from(missingThumbnailsMap.values());

    // Clear before sending so new items can accumulate independently.
    missingThumbnailsMap.clear();

    window.api.send(ipcChannels.NOTIFY_MAIN_PROCESS, {
        event: rendererEvents.THUMBNAIL_CREATE,
        mediaList,
    });
};

const scheduleBatchSend = () => {
    if (batchTimer) return;

    batchTimer = setTimeout(() => {
        batchTimer = null;
        sendToServerForThumbnailCreation();
    }, BATCH_INTERVAL);
};

const onMissingThumbnailFound = (id, path, isExternal, mediaType) => {
    missingThumbnailsMap.set(id, {
        mediaType,
        mediaPath: path,
        mediaId: id,
        isExternal,
    });

    scheduleBatchSend();
};

export default onMissingThumbnailFound;
