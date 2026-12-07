const mediaTypes = require('./mediaTypes');

const importErrorTypes = {
    DUPLICATE: 'Duplicate',
    UNSUPPORTED_FILE_FORMAT: 'Unsupported_file_format',
    ZERO_BYTE_FILE: 'Zero_byte_file',
    FILE_NOT_FOUND: 'File_not_found',
    ERROR_READING_FILE: 'Error_reading_file',
    CORRUPTED_FILE: 'Corrupted_file',
    MOVE_FAILED: 'Move_failed',
    UNKNOWN: 'Unknown',
};

const importErrorActions = {
    DELETE_UNIMPORTED_FILE: 'delete_unimported_file',
    CONVERT_THEN_IMPORT: 'convert_then_import',
    RETRY_IMPORT: 'retry_import',
    MANUAL_REVIEW: 'manual_review',
    IGNORE: 'ignore',
};

const importErrorResolutionStatuses = {
    PENDING_ACTION: 'pendingAction',
    CONVERTED_AND_IMPORTED: 'convertedAndImported',
};

const importErrorActionLabels = {
    [importErrorActions.DELETE_UNIMPORTED_FILE]: 'Delete',
    [importErrorActions.CONVERT_THEN_IMPORT]: 'Convert & import',
    [importErrorActions.RETRY_IMPORT]: 'Retry import',
    [importErrorActions.MANUAL_REVIEW]: 'Manual review',
    [importErrorActions.IGNORE]: 'Ignore',
};

const importErrorLabels = {
    [importErrorTypes.DUPLICATE]: 'Duplicate file',
    [importErrorTypes.UNSUPPORTED_FILE_FORMAT]: 'Unsupported file format',
    [importErrorTypes.ZERO_BYTE_FILE]: 'Empty file',
    [importErrorTypes.FILE_NOT_FOUND]: 'File not found',
    [importErrorTypes.ERROR_READING_FILE]: 'Could not read file',
    [importErrorTypes.CORRUPTED_FILE]: 'Corrupted file',
    [importErrorTypes.MOVE_FAILED]: 'Could not move file',
    [importErrorTypes.UNKNOWN]: 'Unknown import error',
};

const getRecommendedActionForImportErrorType = (
    errorType,
    mediaType,
    resolutionStatus = importErrorResolutionStatuses.PENDING_ACTION,
) => {
    if (resolutionStatus === importErrorResolutionStatuses.CONVERTED_AND_IMPORTED) {
        return importErrorActions.DELETE_UNIMPORTED_FILE;
    }

    switch (errorType) {
        case importErrorTypes.DUPLICATE:
        case importErrorTypes.ZERO_BYTE_FILE:
            return importErrorActions.DELETE_UNIMPORTED_FILE;

        case importErrorTypes.UNSUPPORTED_FILE_FORMAT: {
            if (mediaType === mediaTypes.IMAGE || mediaType === mediaTypes.VIDEO) {
                return importErrorActions.CONVERT_THEN_IMPORT;
            } else {
                return importErrorActions.MANUAL_REVIEW;
            }
        }

        case importErrorTypes.FILE_NOT_FOUND:
        case importErrorTypes.CORRUPTED_FILE:
            return importErrorActions.MANUAL_REVIEW;

        case importErrorTypes.ERROR_READING_FILE:
        case importErrorTypes.MOVE_FAILED:
            return importErrorActions.RETRY_IMPORT;

        default:
            return importErrorActions.MANUAL_REVIEW;
    }
};

module.exports = {
    importErrorTypes,
    importErrorActions,
    importErrorActionLabels,
    importErrorLabels,
    importErrorResolutionStatuses,
    getRecommendedActionForImportErrorType,
};
