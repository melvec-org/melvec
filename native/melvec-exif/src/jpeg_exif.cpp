#include "jpeg_exif.h"
#include "tiff_exif.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <fstream>
#include <string>
#include <vector>

/**
 * JPEG container support for melvec-exif.
 *
 * This file is intentionally limited to JPEG structure handling: validating the
 * SOI marker, walking metadata segments before image scan data, locating APP1
 * segments with an `Exif\0\0` payload, and patching bytes returned by the shared
 * TIFF/EXIF parser. TIFF parsing itself lives in `tiff_exif.cpp`.
 */

namespace {

constexpr uint16_t JPEG_SOI = 0xFFD8;
constexpr uint8_t JPEG_MARKER_APP0 = 0xE0;
constexpr uint8_t JPEG_MARKER_APP1 = 0xE1;
constexpr uint8_t JPEG_MARKER_SOS = 0xDA;
constexpr uint8_t JPEG_MARKER_EOI = 0xD9;

struct SegmentRange {
    std::size_t markerOffset = 0;
    std::size_t totalSize = 0;
    std::size_t payloadOffset = 0;
    std::size_t payloadSize = 0;
};

std::vector<uint8_t> readFileBytes(
    const std::string& filePath
) {
    std::ifstream input(filePath, std::ios::binary);
    if (!input) {
        throw MelvecExifError("FILE_READ_FAILED", "Failed to open file for reading: " + filePath);
    }

    return std::vector<uint8_t>(
        std::istreambuf_iterator<char>(input),
        std::istreambuf_iterator<char>()
    );
}

void writeFileBytes(
    const std::string& filePath,
    const std::vector<uint8_t>& bytes
) {
    std::ofstream output(filePath, std::ios::binary | std::ios::trunc);
    if (!output) {
        throw MelvecExifError("FILE_WRITE_FAILED", "Failed to open file for writing: " + filePath);
    }

    output.write(
        reinterpret_cast<const char*>(bytes.data()),
        static_cast<std::streamsize>(bytes.size())
    );

    if (!output) {
        throw MelvecExifError("FILE_WRITE_FAILED", "Failed to write file: " + filePath);
    }
}

uint16_t readBig16(
    const std::vector<uint8_t>& bytes,
    std::size_t offset
) {
    if (offset + 2 > bytes.size()) {
        throw MelvecExifError("TRUNCATED_FILE", "Unexpected end of JPEG data");
    }

    return static_cast<uint16_t>((bytes[offset] << 8) | bytes[offset + 1]);
}

bool isStandaloneMarker(
    uint8_t marker
) {
    return marker == 0x01 || marker == JPEG_MARKER_EOI || (marker >= 0xD0 && marker <= 0xD7);
}

void validateJpeg(
    const std::vector<uint8_t>& bytes
) {
    if (bytes.size() < 4 || readBig16(bytes, 0) != JPEG_SOI) {
        throw MelvecExifError("INVALID_JPEG", "Unsupported or invalid JPEG file");
    }
}

std::vector<SegmentRange> collectJpegSegments(
    const std::vector<uint8_t>& bytes
) {
    validateJpeg(bytes);

    std::vector<SegmentRange> segments;
    std::size_t offset = 2;

    while (offset + 1 < bytes.size()) {
        if (bytes[offset] != 0xFF) {
            throw MelvecExifError("INVALID_JPEG", "Invalid JPEG marker layout");
        }

        std::size_t markerOffset = offset;
        while (offset < bytes.size() && bytes[offset] == 0xFF) {
            ++offset;
        }

        if (offset >= bytes.size()) {
            break;
        }

        const uint8_t marker = bytes[offset];
        const std::size_t markerSize = offset - markerOffset + 1;
        ++offset;

        if (marker == JPEG_MARKER_SOS) {
            break;
        }

        if (isStandaloneMarker(marker)) {
            segments.push_back({ markerOffset, markerSize, 0, 0 });
            if (marker == JPEG_MARKER_EOI) {
                break;
            }
            continue;
        }

        if (offset + 2 > bytes.size()) {
            throw MelvecExifError("TRUNCATED_FILE", "Truncated JPEG segment length");
        }

        const uint16_t segmentLength = readBig16(bytes, offset);
        if (segmentLength < 2) {
            throw MelvecExifError("INVALID_JPEG", "Invalid JPEG segment length");
        }

        const std::size_t payloadOffset = offset + 2;
        const std::size_t payloadSize = segmentLength - 2;
        const std::size_t totalSize = markerSize + segmentLength;

        if (markerOffset + totalSize > bytes.size()) {
            throw MelvecExifError("TRUNCATED_FILE", "Truncated JPEG segment payload");
        }

        segments.push_back({ markerOffset, totalSize, payloadOffset, payloadSize });
        offset = payloadOffset + payloadSize;
    }

    return segments;
}

bool isExifPayload(
    const std::vector<uint8_t>& bytes,
    const SegmentRange& segment
) {
    static const uint8_t exifHeader[] = { 'E', 'x', 'i', 'f', 0, 0 };

    if (segment.payloadSize < sizeof(exifHeader)) {
        return false;
    }

    return std::equal(
        std::begin(exifHeader),
        std::end(exifHeader),
        bytes.begin() + static_cast<std::ptrdiff_t>(segment.payloadOffset)
    );
}

bool findExifSegment(
    const std::vector<uint8_t>& bytes,
    SegmentRange& exifSegment
) {
    for (const SegmentRange& segment : collectJpegSegments(bytes)) {
        if (bytes[segment.markerOffset + 1] == JPEG_MARKER_APP1 && isExifPayload(bytes, segment)) {
            exifSegment = segment;
            return true;
        }
    }

    return false;
}

} // namespace

MetadataReadResult JpegExif::readContentCreationDate(
    const std::string& filePath
) {
    const std::vector<uint8_t> bytes = readFileBytes(filePath);

    SegmentRange exifSegment;
    if (!findExifSegment(bytes, exifSegment)) {
        throw MelvecExifError("EXIF_NOT_FOUND", "JPEG does not contain an EXIF APP1 segment");
    }

    const TiffContentCreationDate result = TiffExif::readContentCreationDate(
        bytes,
        exifSegment.payloadOffset + 6,
        exifSegment.payloadSize - 6
    );

    return { result.value, result.sourceField };
}

MetadataWriteResult JpegExif::writeContentCreationDate(
    const std::string& filePath,
    const std::string& value
) {
    if (!TiffExif::isValidExifDateTime(value)) {
        throw MelvecExifError("INVALID_CONTENT_CREATION_DATE", "content-creation-date must use EXIF format YYYY:MM:DD HH:mm:ss");
    }

    std::vector<uint8_t> bytes = readFileBytes(filePath);
    validateJpeg(bytes);

    SegmentRange exifSegment;
    if (!findExifSegment(bytes, exifSegment)) {
        throw MelvecExifError("EXIF_NOT_FOUND", "JPEG does not contain an EXIF APP1 segment");
    }

    const std::vector<TiffDateField> fields = TiffExif::collectPatchableContentCreationDateFields(
        bytes,
        exifSegment.payloadOffset + 6,
        exifSegment.payloadSize - 6
    );
    std::vector<std::string> fieldsWritten;

    for (const TiffDateField& field : fields) {
        if (field.count != 20) {
            continue;
        }

        std::copy(value.begin(), value.end(), bytes.begin() + static_cast<std::ptrdiff_t>(field.valueOffset));
        bytes[field.valueOffset + 19] = 0;
        fieldsWritten.push_back(field.name);
    }

    if (fieldsWritten.empty()) {
        throw MelvecExifError("EXIF_REWRITE_REQUIRED", "Existing EXIF segment has no safely writable content creation date fields");
    }

    writeFileBytes(filePath, bytes);
    return { value, fieldsWritten };
}
