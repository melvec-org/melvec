const servicePathConfig = require('../servicePathConfig');
const systemConfig = require('../../configs/systemConfig');
const path = require('path');
const fse = require('fs-extra');

const { writeJSONFile, readJSONFile } = require('../service-utils/fileUtils');
const scanMediaFiles = require('../service-utils/scanMediaFiles');
const getMediaTypeFromPath = require('../service-utils/getMediaTypeFromPath');
const { saveImportError, validateImportErrors, getImportErrors } = require('../import-export/importErrorManagement');
const { importErrorTypes } = require('../../constants/libraryManagement');
const mediaTypes = require('../../constants/mediaTypes');

const getMediaUniqueKey = (item) => {
    return item.path;
};

const addMediaType = (item = {}) => {
    return {
        ...item,
        mediaType: getMediaTypeFromPath(item.path),
    };
};

const getUnsupportedMediaTypeFromPath = (filePath = '') => {
    const extName = path.extname(filePath).replace('.', '').toLowerCase();

    if (/^(avi|webm|m4v|wmv|flv|3gp)$/.test(extName)) {
        return mediaTypes.VIDEO;
    }

    if (/^(bmp|gif|tiff|heic)$/.test(extName)) {
        return mediaTypes.IMAGE;
    }

    if (/^(m4a|wma|aiff)$/.test(extName)) {
        return mediaTypes.AUDIO;
    }

    return mediaTypes.UNKNOWN;
};

const getImportExcludeDirList = () => [...systemConfig.SYSTEM_DIRECTORIES.map((directory) => new RegExp(directory)), /.DS_Store/];

const scanKnownMediaFiles = () =>
    scanMediaFiles({
        rootFolder: servicePathConfig.getLibraryRootPath(),
        attributes: ['birthtimeMs', 'type', 'size'],
        exclude: getImportExcludeDirList(),
        extensions: systemConfig.KNOWN_MEDIA_EXTENSIONS,
    });

const scanUnsupportedMediaFiles = () => {
    validateImportErrors();

    const allKnownMediaFiles = scanKnownMediaFiles();

    const unsupportedMediaFiles = allKnownMediaFiles.filter((item) => !systemConfig.SUPPORTED_MEDIA_EXTENSIONS.test(item.path));

    unsupportedMediaFiles.forEach((item) => {
        saveImportError({
            mediaType: getUnsupportedMediaTypeFromPath(item.path),
            filename: path.basename(item.path),
            path: item.path,
            errorType: importErrorTypes.UNSUPPORTED_FILE_FORMAT,
            description: `Unsupported media file format: ${path.extname(item.path)}`,
        });
    });

    return unsupportedMediaFiles;
};

const scanAllNonSystemFiles = () =>
    scanMediaFiles({
        rootFolder: servicePathConfig.getLibraryRootPath(),
        attributes: ['birthtimeMs', 'type', 'size'],
        exclude: getImportExcludeDirList(),
        extensions: /.+/,
    });

const moveIgnoredFile = async (file = {}) => {
    const libraryRootPath = servicePathConfig.getLibraryRootPath();
    const ignoredFilesPath = servicePathConfig.getIgnoredFilesPath();
    const relativeFilePath = path.relative(libraryRootPath, file.path);
    const destinationPath = path.join(ignoredFilesPath, relativeFilePath);

    await fse.ensureDir(path.dirname(destinationPath));
    await fse.move(file.path, destinationPath, { overwrite: false });

    return {
        ...file,
        ignoredPath: destinationPath,
    };
};

const moveIgnoredNonMediaFiles = async () => {
    const knownMediaPathSet = new Set(scanKnownMediaFiles().map((item) => item.path));
    const ignoredFileCandidates = scanAllNonSystemFiles().filter((item) => !knownMediaPathSet.has(item.path));
    const movedFiles = [];

    for (let i = 0; i < ignoredFileCandidates.length; i++) {
        movedFiles.push(await moveIgnoredFile(ignoredFileCandidates[i]));
    }

    return movedFiles;
};

/**
 * First it will check for media json data
 */
const getImportErrorPathSet = () => {
    validateImportErrors();
    return new Set(getImportErrors().map((item) => item.path).filter(Boolean));
};

const isKnownImportErrorFile = (item = {}, importErrorPathSet = new Set()) => importErrorPathSet.has(item.path);

const scanMediaFilesToImport = () => {
    const importErrorPathSet = getImportErrorPathSet();
    const freshUnImportedFilesList = scanMediaFiles({
        rootFolder: servicePathConfig.getLibraryRootPath(),
        attributes: ['birthtimeMs', 'type', 'size'],
        exclude: getImportExcludeDirList(),
        extensions: systemConfig.SUPPORTED_MEDIA_EXTENSIONS,
    })
        .filter((item) => !isKnownImportErrorFile(item, importErrorPathSet))
        .map(addMediaType);

    let existingNonImportedFilesList = readJSONFile(servicePathConfig.getNonImportedLibraryDb(), []);
    existingNonImportedFilesList = existingNonImportedFilesList
        .filter((item) => item.importError === undefined)
        .filter((item) => !isKnownImportErrorFile(item, importErrorPathSet))
        .map(addMediaType);

    const mergedMap = new Map();

    [...existingNonImportedFilesList, ...freshUnImportedFilesList].forEach((item) => {
        const mediaItem = addMediaType(item);
        const key = getMediaUniqueKey(mediaItem);

        if (!key) {
            return;
        }

        if (!mergedMap.has(key)) {
            mergedMap.set(key, mediaItem);
            return;
        }

        const existingItem = mergedMap.get(key);
        mergedMap.set(key, {
            ...existingItem,
            ...mediaItem,
        });
    });

    const allNonImportedFilesList = Array.from(mergedMap.values());
    writeJSONFile(servicePathConfig.getNonImportedLibraryDb(), allNonImportedFilesList);

    return allNonImportedFilesList;
};

module.exports = {
    scanMediaFilesToImport,
    scanUnsupportedMediaFiles,
    moveIgnoredNonMediaFiles,
};
