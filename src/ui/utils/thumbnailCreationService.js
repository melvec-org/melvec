import ipcChannels from '__constants/ipcChannels';
import rendererEvents from '__events/rendererEvents';

const onMissingThumbnailFound = (id, path, isExternal, mediaType) => {
    window.api.send(ipcChannels.NOTIFY_MAIN_PROCESS, {
        event: rendererEvents.THUMBNAIL_CREATE,
        mediaType,
        mediaPath: path,
        mediaId: id,
        isExternal,
    });
};

export default onMissingThumbnailFound;
