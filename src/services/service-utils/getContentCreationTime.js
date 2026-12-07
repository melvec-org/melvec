const mediaTypes = require('../../constants/mediaTypes');
const exifr = require('exifr');
const path = require('path');

const { runCmdCapture } = require('./process');
const { getFfprobePath } = require('./binaryPaths');

const toUnixTimestamp = (value) => {
    if (!value) return null;

    const date = value instanceof Date ? value : new Date(value);
    const timestamp = date.getTime();

    return Number.isNaN(timestamp) ? null : Math.floor(timestamp);
};

const toImageContentTimestamp = (value) => {
    if (!value) return null;

    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;

        return Date.UTC(
            value.getFullYear(),
            value.getMonth(),
            value.getDate(),
            value.getHours(),
            value.getMinutes(),
            value.getSeconds(),
        );
    }

    const match = String(value).match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    if (!match) return null;

    const [, year, month, day, hour, minute, second] = match.map(Number);
    return Date.UTC(year, month - 1, day, hour, minute, second);
};

const getFfmpegMediaCreationTime = async (filePath) => {
    const ffprobePath = getFfprobePath();

    try {
        const { stdout } = await runCmdCapture(ffprobePath, [
            '-v',
            'error',
            '-show_entries',
            'format_tags=creation_time',
            '-of',
            'default=noprint_wrappers=1:nokey=1',
            filePath,
        ]);

        return toUnixTimestamp(String(stdout).trim());
    } catch (_) {
        return null;
    }
};

const getContentCreationTime = async (mediaPath, mediaType) => {
    if (mediaType === mediaTypes.IMAGE) {
        const fileExtension = path.extname(mediaPath).toLowerCase();
        if (['.jpg', '.jpeg', '.png'].includes(fileExtension)) {
            try {
                const exif = await exifr.parse(mediaPath, ['DateTimeOriginal']);
                return toImageContentTimestamp(exif?.DateTimeOriginal);
            } catch (err) {
                // supress this error, we dont need it.
            }
        }
        return null;
    }

    if (mediaType === mediaTypes.VIDEO || mediaType === mediaTypes.AUDIO) {
        return getFfmpegMediaCreationTime(mediaPath);
    }

    return null;
};

module.exports = {
    getContentCreationTime,
};
