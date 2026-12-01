const { startExportingVideos, pauseExportingVideos, resumeExportingVideos, stopExportingVideos } = require('./exportVideos');
const { importAllMetaData, exportAllMetaData } = require('./backupMetaData');
const { importDatabaseService, exportDatabaseService } = require('../database/backupDatabaseService');
const {
    actionImportError,
    deleteAllDuplicateImportErrorFiles,
    getImportErrors,
    ignoreAllImportErrors,
} = require('./importErrorManagement');
const { convertAndImportMedia } = require('../media-conversion/mediaConversionService');
const { respondError, respondSuccess, respondFailure } = require('../service-utils/sendToUI');
const responseStatus = require('../../constants/responseStatus');

const startDatabaseBackupService = async (targetPath) => {
    try {
        exportDatabaseService(targetPath);
        return respondSuccess(`Database backup started.`);
    } catch (error) {
        logLibraryError(`Error in taking database backup: ${error.message}`);
    }
};

const startImportDatabaseService = async (sourcePath) => {
    try {
        importDatabaseService(sourcePath);
        return respondSuccess(`Database import started.`);
    } catch (error) {
        logLibraryError(`Error in importing database from ${sourcePath}: ${error.message}`);
        return respondError(`Error in importing database from ${sourcePath}: ${error.message}`);
    }
};

const importAllMetaDataService = async (metaData) => {
    try {
        await importAllMetaData(metaData);
        return respondSuccess(`All metadata imported.`);
    } catch (error) {
        logLibraryError(`Error in importing metadata.`);
        return respondError(`Error in importing metadata.`);
    }
};

const exportAllMetaDataService = async (config) => {
    try {
        const response = await exportAllMetaData();
        if (response.status === responseStatus.SUCCESS) {
            return respondSuccess('All metadata generated', response.data);
        } else {
            return respondFailure('Failed to generate metadata', response.message);
        }
    } catch (error) {
        return respondError(`Error in exporting metadata: ${error.message}`);
    }
};

const getImportErrorsService = async () => {
    try {
        return respondSuccess('Import errors retrieved successfully', getImportErrors());
    } catch (error) {
        return respondError(`Failed to get import errors: ${error.message}`);
    }
};

const actionImportErrorService = async (actionConfig) => {
    try {
        const importError = await actionImportError(actionConfig);
        return respondSuccess('Import error actioned successfully', importError);
    } catch (error) {
        return respondError(`Failed to action import error: ${error.message}`);
    }
};

const startConvertAndImportMediaService = async ({ importError, format = '' } = {}) => {
    try {
        if (!importError || !importError.id || !importError.path) {
            return respondError('Invalid import error for convert and import.');
        }

        return convertAndImportMedia(importError, format);
    } catch (error) {
        return respondError(`Failed to convert and import media: ${error.message}`);
    }
};

const deleteAllDuplicateImportErrorFilesService = async () => {
    try {
        const result = await deleteAllDuplicateImportErrorFiles();
        return respondSuccess('Duplicate import-error files deleted successfully', result);
    } catch (error) {
        return respondError(`Failed to delete duplicate import-error files: ${error.message}`);
    }
};

const ignoreAllImportErrorsService = async () => {
    try {
        const result = await ignoreAllImportErrors();
        return respondSuccess('Import-error files moved to ignored folder successfully', result);
    } catch (error) {
        return respondError(`Failed to ignore import-error files: ${error.message}`);
    }
};

module.exports = {
    // video
    startExportingVideosService: startExportingVideos,
    pauseExportingVideosService: pauseExportingVideos,
    resumeExportingVideosService: resumeExportingVideos,
    stopExportingVideosService: stopExportingVideos,

    // metadata
    importAllMetaDataService,
    exportAllMetaDataService,

    // database
    importDatabaseService: startImportDatabaseService,
    exportDatabaseService: startDatabaseBackupService,

    // import errors
    getImportErrorsService,
    actionImportErrorService,
    startConvertAndImportMediaService,
    deleteAllDuplicateImportErrorFilesService,
    ignoreAllImportErrorsService,
};
