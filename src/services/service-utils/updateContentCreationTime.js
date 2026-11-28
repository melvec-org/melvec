const fs = require('fs').promises;
const path = require('path');

const mediaTypes = require('../../constants/mediaTypes');
const { getExiv2Path, getFfmpegPath } = require('./binaryPaths');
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
    const tempPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-${Date.now()}${parsedPath.ext}`);
    const backupPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-backup-${Date.now()}${parsedPath.ext}`);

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

        await fs.rename(filePath, backupPath);
        await fs.rename(tempPath, filePath);
        await fs.unlink(backupPath);

        return {
            status: 'success',
            path: filePath,
            creationTime,
        };
    } catch (error) {
        try {
            await fs.access(backupPath);
            await fs.rename(backupPath, filePath);
        } catch (_) {
            // No backup to restore, or restore is not possible.
        }

        try {
            await fs.unlink(tempPath);
        } catch (_) {
            // Temp file may not exist if ffmpeg failed early.
        }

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
 * Updates JPEG EXIF content creation timestamps using an external Exiv2 binary.
 *
 * Only `.jpg` and `.jpeg` files are written through Exiv2. Other image formats
 * fall back to filesystem timestamps. If Exiv2 is not available, this also falls
 * back to filesystem timestamps. The external binary path is resolved by
 * `getExiv2Path()`.
 *
 * @param {string} filePath - Absolute path to the image file.
 * @param {Date|string|number} updatedTimeStamp - New image content creation time.
 * @returns {Promise<{status: string, path: string, creationTime: string, updateMethod: string}>} Update result.
 * @throws {Error} If Exiv2 runs but fails, verification fails, or filesystem replacement fails.
 */
const updateImageContentCreationTimeWithExiv2 = async (filePath, updatedTimeStamp) => {
    const updatedDate = normalizeTimestampToDate(updatedTimeStamp);

    if (Number.isNaN(updatedDate.getTime())) {
        throw new Error(`Invalid content creation timestamp: ${updatedTimeStamp}`);
    }

    const fileExtension = path.extname(filePath).toLowerCase();
    if (!['.jpg', '.jpeg'].includes(fileExtension)) {
        return updateFileTimestamp(filePath, updatedTimeStamp);
    }

    const parsedPath = path.parse(filePath);
    const tempPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-${Date.now()}${parsedPath.ext}`);
    const backupPath = path.join(parsedPath.dir, `${parsedPath.name}.creation-time-backup-${Date.now()}${parsedPath.ext}`);
    const exifDate = formatExifDate(updatedDate);

    try {
        await fs.copyFile(filePath, tempPath);

        await runCmdCapture(getExiv2Path(), [
            '-M',
            `set Exif.Image.DateTime ${exifDate}`,
            '-M',
            `set Exif.Photo.DateTimeOriginal ${exifDate}`,
            '-M',
            `set Exif.Photo.DateTimeDigitized ${exifDate}`,
            tempPath,
        ]);

        const probedCreationTime = await getContentCreationTime(tempPath, mediaTypes.IMAGE);
        if (!probedCreationTime || Math.abs(probedCreationTime - updatedDate.getTime()) > 1000) {
            throw new Error(`Failed to verify updated image DateTimeOriginal for: ${filePath}`);
        }

        await replaceOriginalWithTempFile(filePath, tempPath, backupPath);

        return {
            status: 'success',
            path: filePath,
            creationTime: updatedDate.toISOString(),
            updateMethod: 'exiv2',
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
 * By default this attempts JPEG EXIF updates through Exiv2 and falls back to
 * filesystem timestamps when Exiv2 is unavailable or the image is not JPEG.
 * Pass `{ useExiv2: false }` to skip Exiv2 and update filesystem timestamps only.
 *
 * @param {string} filePath - Absolute path to the image file.
 * @param {Date|string|number} updatedTimeStamp - New content creation time.
 * @param {Object} [options]
 * @param {boolean} [options.useExiv2=true] - Whether to attempt Exiv2 EXIF writing.
 * @returns {Promise<{status: string, path: string, creationTime: string, updateMethod: string}>} Update result.
 */
const updateImageContentCreationTime = (filePath, updatedTimeStamp, { useExiv2 = true } = {}) => {
    if (!useExiv2) {
        return updateFileTimestamp(filePath, updatedTimeStamp);
    }

    return updateImageContentCreationTimeWithExiv2(filePath, updatedTimeStamp);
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
 * - Images: JPEG EXIF through Exiv2 when available, otherwise filesystem timestamp.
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
