#pragma once

#include "tiff_exif.h"

#include <string>

class JpegExif {
public:
    static MetadataReadResult readContentCreationDate(
        const std::string& filePath
    );

    static MetadataWriteResult writeContentCreationDate(
        const std::string& filePath,
        const std::string& value
    );
};
