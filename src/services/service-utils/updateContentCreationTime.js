const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');

const mediaTypes = require('../../constants/mediaTypes');
const { getAiBinaryPath, getFfmpegPath } = require('./binaryPaths');
const { getContentCreationTime } = require('./getContentCreationTime');
const { runCmdCapture } = require('./process');

/**
 * Formats a JavaScript Date into EXIF date-time format.
 *
 * EXIF expects local-time-style timestamps in `YYYY:MM:DD HH:mm:ss` format,
 * not ISO-8601.
 *
 * @param {Date} date - Date to format for EXIF metadata fields.
 * @returns {string} EXIF-compatible date-time string.
 */
const formatExifDate = (date) => {
    const pad = (value) => String(value).padStart(2, '0');

    return `${date.getFullYear()}:${pad(date.getMonth() + 1)}:${pad(date.getDate())} ${pad(date.getHours())}:${pad(
        date.getMinutes(),
    )}:${pad(date.getSeconds())}`;
};

/**
 * Converts supported timestamp inputs into a Date instance.
 *
 * Numeric values below `1000000000000` are treated as Unix seconds; larger
 * numeric values are treated as Unix milliseconds.
 *
 * @param {Date|string|number} updatedTimeStamp - Date, date string, Unix seconds, or Unix milliseconds.
 * @returns {Date} Normalized Date instance. Callers must validate with `Number.isNaN(date.getTime())`.
 */
const normalizeTimestampToDate = (updatedTimeStamp) => {
    if (updatedTimeStamp instanceof Date) {
        return updatedTimeStamp;
    }

    if (typeof updatedTimeStamp === 'number') {
        // Accept both unix seconds and unix milliseconds.
        return new Date(updatedTimeStamp < 1000000000000 ? updatedTimeStamp * 1000 : updatedTimeStamp);
    }

    return new Date(updatedTimeStamp);
};

const MELVEC_EXIF_FILESYSTEM_FALLBACK_CODES = new Set([
    'EXIF_NOT_FOUND',
    'CONTENT_CREATION_DATE_NOT_FOUND',
    'EXIF_REWRITE_REQUIRED',
]);

const parseMelvecExifResponse = (result, operation) => {
    const stdout = result?.stdout || '';
    const exitCode = result?.code;
    let response;

    try {
        response = JSON.parse(stdout || '{}');
    } catch (_) {
        const exitDetails = exitCode === undefined ? '' : ` Exit code: ${exitCode}.`;
        throw new Error(`melvec-exif returned invalid JSON while running ${operation}.${exitDetails} Output: ${stdout || '<empty>'}`);
    }

    if (exitCode !== 0 && response.status === 'success') {
        throw new Error(`melvec-exif exited with code ${exitCode} while reporting success during ${operation}`);
    }

    return response;
};

const shouldFallbackToFilesystemForMelvecExifResponse = (response) =>
    MELVEC_EXIF_FILESYSTEM_FALLBACK_CODES.has(response?.data?.error?.code);

/**
 * Updates ffmpeg-readable media container `creation_time` metadata.
 *
 * Used for video and non-MP3 audio. The media streams are copied with `-c copy`,
 * so this rewrites the container without re-encoding audio/video streams. The
 * update is written to a temporary file, verified through `getContentCreationTime`,
 * then swapped into the original path using a backup file.
 *
 * @param {string} mediaType - Media type used for verification, usually `mediaTypes.VIDEO` or `mediaTypes.AUDIO`.
 * @param {string} filePath - Absolute path to the media file to update.
 * @param {Date|string|number} updatedTimeStamp - New content creation time.
 * @returns {Promise<{status: string, path: string, creationTime: string}>} Update result.
 * @throws {Error} If the timestamp is invalid, ffmpeg fails, verification fails, or filesystem replacement fails.
 */
const updateFfmpegContentCreationTime = async (mediaType, filePath, updatedTimeStamp) => {
    const updatedDate = normalizeTimestampToDate(updatedTimeStamp);

    if (Number.isNaN(updatedDate.getTime())) {
        throw new Error(`Invalid content creation timestamp: ${updatedTimeStamp}`);
    }

    const ffmpegPath = getFfmpegPath();
    const creationTime = updatedDate.toISOString();
    const parsedPath = path.parse(filePath);
    const operationId = crypto.randomUUID();
    const tempPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-${operationId}${parsedPath.ext}`);
    const backupPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-backup-${operationId}${parsedPath.ext}`);

    try {
        await runCmdCapture(ffmpegPath, [
            '-y',
            '-i',
            filePath,
            '-map',
            '0',
            '-c',
            'copy',
            '-metadata',
            `creation_time=${creationTime}`,
            '-movflags',
            'use_metadata_tags',
            tempPath,
        ]);

        const probedCreationTime = await getContentCreationTime(tempPath, mediaType);
        if (!probedCreationTime || Math.abs(probedCreationTime - updatedDate.getTime()) > 1000) {
            throw new Error(`Failed to verify updated ${mediaType} creation_time for: ${filePath}`);
        }

        await replaceOriginalWithTempFile(filePath, tempPath, backupPath);

        return {
            status: 'success',
            path: filePath,
            creationTime,
        };
    } catch (error) {
        await restoreOriginalAfterFailure(filePath, tempPath, backupPath);
        throw error;
    }
};

/**
 * Updates filesystem access and modified time for a media file.
 *
 * This is the fallback for formats where embedded creation metadata is unreliable
 * or unsupported, such as MP3 and non-JPEG images. It does not change true
 * filesystem birth time.
 *
 * @param {string} filePath - Absolute path to the file to update.
 * @param {Date|string|number} updatedTimeStamp - New timestamp for access and modified time.
 * @returns {Promise<{status: string, path: string, creationTime: string, updateMethod: string}>} Update result.
 * @throws {Error} If the timestamp is invalid or `fs.utimes` fails.
 */
const updateFileTimestamp = async (filePath, updatedTimeStamp) => {
    const updatedDate = normalizeTimestampToDate(updatedTimeStamp);

    if (Number.isNaN(updatedDate.getTime())) {
        throw new Error(`Invalid content creation timestamp: ${updatedTimeStamp}`);
    }

    // For formats like MP3, creation_time is not reliable metadata. Use filesystem
    // access/modified time as the stable fallback instead of rewriting the file.
    await fs.utimes(filePath, updatedDate, updatedDate);

    return {
        status: 'success',
        path: filePath,
        creationTime: updatedDate.toISOString(),
        updateMethod: 'filesystem',
    };
};

/**
 * Replaces the original file with a prepared temporary file.
 *
 * The original file is first renamed to a backup path, then the temp file takes
 * the original path, and finally the backup is deleted.
 *
 * @param {string} filePath - Original file path.
 * @param {string} tempPath - Prepared temporary file path.
 * @param {string} backupPath - Backup path for the original file.
 * @returns {Promise<void>}
 */
const replaceOriginalWithTempFile = async (filePath, tempPath, backupPath) => {
    await fs.rename(filePath, backupPath);
    await fs.rename(tempPath, filePath);
    await fs.unlink(backupPath);
};

/**
 * Best-effort cleanup after a temp-file update fails.
 *
 * Restores the backup file to the original path when a backup exists and removes
 * the temp file when present. Cleanup errors are intentionally suppressed so the
 * original failure remains the caller-visible error.
 *
 * @param {string} filePath - Original file path.
 * @param {string} tempPath - Temporary file path to remove.
 * @param {string} backupPath - Backup path to restore from.
 * @returns {Promise<void>}
 */
const restoreOriginalAfterFailure = async (filePath, tempPath, backupPath) => {
    try {
        await fs.access(backupPath);
        await fs.rename(backupPath, filePath);
    } catch (_) {
        // No backup to restore, or restore is not possible.
    }

    try {
        await fs.unlink(tempPath);
    } catch (_) {
        // Temp file may not exist if the update failed early.
    }
};

/**
 * Updates image content creation timestamps using the bundled native `melvec-exif` binary.
 *
 * JPEG files are written through EXIF APP1 metadata and PNG files are written through
 * PNG `eXIf` chunks. The original file is never passed directly to `melvec-exif`:
 * this function copies it to a temporary sibling file, updates and verifies the temp
 * file, then swaps it into the original path.
 *
 * @param {string} filePath - Absolute path to the image file.
 * @param {Date|string|number} updatedTimeStamp - New image content creation time.
 * @returns {Promise<{status: string, path: string, creationTime: string, updateMethod: string}>} Update result.
 * @throws {Error} If melvec-exif runs but fails, verification fails, or filesystem replacement fails.
 */
const updateImageContentCreationTimeWithMelvecExif = async (filePath, updatedTimeStamp) => {
    const updatedDate = normalizeTimestampToDate(updatedTimeStamp);

    if (Number.isNaN(updatedDate.getTime())) {
        throw new Error(`Invalid content creation timestamp: ${updatedTimeStamp}`);
    }

    const fileExtension = path.extname(filePath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png'].includes(fileExtension)) {
        return updateFileTimestamp(filePath, updatedTimeStamp);
    }

    const parsedPath = path.parse(filePath);
    const operationId = crypto.randomUUID();
    const tempPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-${operationId}${parsedPath.ext}`);
    const backupPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-backup-${operationId}${parsedPath.ext}`);
    const exifDate = formatExifDate(updatedDate);
    const melvecExifPath = getAiBinaryPath('melvec-exif');

    try {
        await fs.copyFile(filePath, tempPath);

        const writeResult = await runCmdCapture(
            melvecExifPath,
            [
                'write',
                '--file',
                tempPath,
                '--key',
                'content-creation-date',
                '--value',
                exifDate,
            ],
            { rejectOnNonZero: false },
        );

        const writeResponse = parseMelvecExifResponse(writeResult, 'write');
        if (writeResponse.status !== 'success') {
            if (shouldFallbackToFilesystemForMelvecExifResponse(writeResponse)) {
                try {
                    await fs.unlink(tempPath);
                } catch (_) {
                    // Temp file may not exist if melvec-exif failed before using it.
                }

                return updateFileTimestamp(filePath, updatedTimeStamp);
            }

            const message = writeResponse?.data?.error?.message || 'melvec-exif returned failure while writing image metadata';
            throw new Error(message);
        }

        const readResult = await runCmdCapture(
            melvecExifPath,
            [
                'read',
                '--file',
                tempPath,
                '--key',
                'content-creation-date',
            ],
            { rejectOnNonZero: false },
        );
        const readResponse = parseMelvecExifResponse(readResult, 'read');
        if (readResponse.status !== 'success' || readResponse?.data?.value !== exifDate) {
            throw new Error(`Failed to verify updated image content creation date for: ${filePath}`);
        }

        const probedCreationTime = await getContentCreationTime(tempPath, mediaTypes.IMAGE);
        if (!probedCreationTime || Math.abs(probedCreationTime - updatedDate.getTime()) > 1000) {
            throw new Error(`Failed to verify updated image DateTimeOriginal for: ${filePath}`);
        }

        await replaceOriginalWithTempFile(filePath, tempPath, backupPath);

        return {
            status: 'success',
            path: filePath,
            creationTime: updatedDate.toISOString(),
            updateMethod: 'melvec-exif',
        };
    } catch (error) {
        await restoreOriginalAfterFailure(filePath, tempPath, backupPath);

        if (/ENOENT|Failed to start/i.test(String(error?.message || error))) {
            return updateFileTimestamp(filePath, updatedTimeStamp);
        }

        throw error;
    }
};

/**
 * Updates image content creation time.
 *
 * By default this attempts JPEG/PNG metadata updates through `melvec-exif` and
 * falls back to filesystem timestamps when the native binary is unavailable or
 * the image format is unsupported.
 * Pass `{ useMelvecExif: false }` to skip embedded metadata writing and update
 * filesystem timestamps only.
 *
 * @param {string} filePath - Absolute path to the image file.
 * @param {Date|string|number} updatedTimeStamp - New content creation time.
 * @param {Object} [options]
 * @param {boolean} [options.useMelvecExif=true] - Whether to attempt melvec-exif metadata writing.
 * @returns {Promise<{status: string, path: string, creationTime: string, updateMethod: string}>} Update result.
 */
const updateImageContentCreationTime = (filePath, updatedTimeStamp, { useMelvecExif = true } = {}) => {
    if (!useMelvecExif) {
        return updateFileTimestamp(filePath, updatedTimeStamp);
    }

    return updateImageContentCreationTimeWithMelvecExif(filePath, updatedTimeStamp);
};

/**
 * Updates video container `creation_time` metadata with ffmpeg.
 *
 * @param {string} filePath - Absolute path to the video file.
 * @param {Date|string|number} updatedTimeStamp - New content creation time.
 * @returns {Promise<{status: string, path: string, creationTime: string}>} Update result.
 */
const updateVideoContentCreationTime = (filePath, updatedTimeStamp) =>
    updateFfmpegContentCreationTime(mediaTypes.VIDEO, filePath, updatedTimeStamp);

/**
 * Updates audio content creation time.
 *
 * MP3 files use filesystem timestamps because `creation_time` is not reliable in
 * MP3/ID3 metadata. Other audio files use ffmpeg container metadata updates.
 *
 * @param {string} filePath - Absolute path to the audio file.
 * @param {Date|string|number} updatedTimeStamp - New content creation time.
 * @returns {Promise<{status: string, path: string, creationTime: string, updateMethod?: string}>} Update result.
 */
const updateAudioContentCreationTime = (filePath, updatedTimeStamp) => {
    if (path.extname(filePath).toLowerCase() === '.mp3') {
        return updateFileTimestamp(filePath, updatedTimeStamp);
    }

    return updateFfmpegContentCreationTime(mediaTypes.AUDIO, filePath, updatedTimeStamp);
};

/**
 * Updates content creation time for supported media types.
 *
 * Routing behavior:
 * - Images: JPEG/PNG embedded metadata through `melvec-exif` when available;
 *   unsupported image formats or missing native binary fall back to filesystem timestamps.
 * - Videos: ffmpeg `creation_time` container metadata.
 * - Audio: ffmpeg metadata except MP3, which uses filesystem timestamp.
 *
 * @param {string} mediaType - One of `mediaTypes.IMAGE`, `mediaTypes.VIDEO`, or `mediaTypes.AUDIO`.
 * @param {string} mediaPath - Absolute path to the media file.
 * @param {Date|string|number} updatedTimeStamp - New content creation time.
 * @returns {Promise<Object>|undefined} Update result, or undefined for unsupported media types.
 * @throws {Error} If timestamp validation, external tooling, verification, or filesystem operations fail.
 */
const updateContentCreationTime = (mediaType, mediaPath, updatedTimeStamp) => {
    if (mediaType === mediaTypes.IMAGE) {
        return updateImageContentCreationTime(mediaPath, updatedTimeStamp);
    }

    if (mediaType === mediaTypes.VIDEO) {
        return updateVideoContentCreationTime(mediaPath, updatedTimeStamp);
    }

    if (mediaType === mediaTypes.AUDIO) {
        return updateAudioContentCreationTime(mediaPath, updatedTimeStamp);
    }
};

module.exports = updateContentCreationTime;
