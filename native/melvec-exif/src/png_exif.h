#pragma once

#include "tiff_exif.h"

#include <string>

class PngExif {
public:
    static MetadataReadResult readContentCreationDate(
        const std::string& filePath
    );

    static MetadataWriteResult writeContentCreationDate(
        const std::string& filePath,
        const std::string& value
    );
};
