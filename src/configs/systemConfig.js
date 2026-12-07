const escapeRegExp = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const systemConfig = {
    WATCH_FOLDERS_DB_DIR: 'watch-folders',
    SUPPORTED_VIDEO_EXTENSIONS: /\.(mp4|mkv|mov)$/i,
    SUPPORTED_VIDEO_FORMATS: /^(mp4|mkv|mov)$/i,
    SUPPORTED_IMAGE_EXTENSIONS: /\.(jpg|jpeg|png|webp)$/i,
    SUPPORTED_IMAGE_FORMATS: /^(jpg|jpeg|png|webp)$/i,
    SUPPORTED_AUDIO_EXTENSIONS: /\.(mp3|aac|wav|flac|ogg)$/i,
    SUPPORTED_AUDIO_FORMATS: /^(mp3|aac|wav|flac|ogg)$/i,
    SUPPORTED_MEDIA_EXTENSIONS: /\.(mp4|mkv|mov|jpg|jpeg|png|webp|mp3|aac|wav|flac|ogg)$/i,
    KNOWN_MEDIA_EXTENSIONS: /\.(mp4|mkv|mov|jpg|jpeg|png|webp|mp3|aac|wav|flac|ogg|avi|webm|m4v|wmv|flv|3gp|bmp|gif|tiff|heic|m4a|wma|aiff)$/i,

    DEFAULT_COLLECTION_NAME: 'Default collection',
    DEFAULT_COLLECTION_YEAR: 10000,
    DEFAULT_COLLECTION_ID: '00000000',
    MAX_RECENTLY_USED_LIBRARY_PATH_COUNT: 5,
    PRIVATE_DIR: '/._v_/',
    LIBRARY_DIR: '_lib_',
    PREVIEW_DIR: '._pvw_',
    THUMBNAILS_DIR: '_th_',
    FACES_DIR: '._fc_',
    TRASHBIN_DIR: 'melvec_trash',
    IGNORED_DIR: '_melvec_ignored_',
    CONVERTED_IMPORTED_DIR: '_melvec_converted_imported_',
};

systemConfig.SYSTEM_DIRECTORIES = [
    systemConfig.PRIVATE_DIR,
    systemConfig.LIBRARY_DIR,
    systemConfig.PREVIEW_DIR,
    systemConfig.THUMBNAILS_DIR,
    systemConfig.FACES_DIR,
    systemConfig.TRASHBIN_DIR,
    systemConfig.IGNORED_DIR,
    systemConfig.CONVERTED_IMPORTED_DIR,
];

systemConfig.SYSTEM_DIRECTORY_LIST_REGEX = new RegExp(
    [...systemConfig.SYSTEM_DIRECTORIES, '.DS_Store'].map(escapeRegExp).join('|'),
    'i',
);

module.exports = systemConfig;
