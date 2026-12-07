const serviceMethods = require('../../../constants/serviceMethods');
const { getFullImageDetailsService, rotateImageService } = require('../..//image-library/imageLibrary.service');
const imageLibraryServiceHandlers = [
    [serviceMethods.IMAGE_GET_FULL_DETAILS, async (imageId) => getFullImageDetailsService(imageId)],
    [serviceMethods.IMAGE_ROTATE, async (imagePath, degrees) => rotateImageService(imagePath, degrees)],
];

module.exports = {
    imageLibraryServiceHandlers,
};
