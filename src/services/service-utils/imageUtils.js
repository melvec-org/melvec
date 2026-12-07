const fs = require('fs');
const path = require('path');
const { execFileAsync } = require('./process');

const rotateImage = async (imagePath, degrees = 90) => {
    if (process.platform !== 'darwin') {
        throw new Error('rotateImage: sips rotation is only supported on macOS');
    }

    if (!imagePath || typeof imagePath !== 'string') {
        throw new Error('rotateImage: imagePath is required');
    }

    const rotation = Number(degrees);
    const allowedRotations = new Set([90, 180, 270]);

    if (!allowedRotations.has(rotation)) {
        throw new Error('rotateImage: degrees must be 90, 180, or 270');
    }

    const resolvedImagePath = path.resolve(imagePath);
    const imageStats = await fs.promises.stat(resolvedImagePath).catch(() => null);

    if (!imageStats || !imageStats.isFile()) {
        throw new Error(`rotateImage: image file not found: ${resolvedImagePath}`);
    }

    await execFileAsync('sips', ['-r', String(rotation), resolvedImagePath]);

    return resolvedImagePath;
};

module.exports = {
    rotateImage,
};
