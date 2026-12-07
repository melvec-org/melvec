#include "tiff_exif.h"

/**
 * Shared TIFF/EXIF parser used by JPEG APP1 EXIF and PNG eXIf containers.
 *
 * This module intentionally knows nothing about JPEG markers or PNG chunks. Callers
 * pass the byte buffer plus the TIFF payload offset/size, and this module handles
 * byte order, IFD traversal, content-creation-date lookup, patchable field discovery,
 * and EXIF datetime validation.
 */

#include <cctype>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace {

constexpr uint16_t TIFF_TYPE_ASCII = 2;
constexpr uint16_t TIFF_TYPE_LONG = 4;
constexpr uint16_t TIFF_TAG_IMAGE_DATETIME = 0x0132;
constexpr uint16_t TIFF_TAG_EXIF_IFD_POINTER = 0x8769;
constexpr uint16_t TIFF_TAG_DATETIME_ORIGINAL = 0x9003;
constexpr uint16_t TIFF_TAG_DATETIME_DIGITIZED = 0x9004;
constexpr std::size_t MAX_IFD_PARSE_DEPTH = 4;

struct TiffParseResult {
    std::vector<TiffDateField> dateFields;
    std::string imageDateTime;
    std::string dateTimeOriginal;
    std::string dateTimeDigitized;
};

uint16_t readTiff16(
    const std::vector<uint8_t>& bytes,
    std::size_t offset,
    bool littleEndian
) {
    if (offset > bytes.size() || bytes.size() - offset < 2) {
        throw MelvecExifError("TRUNCATED_FILE", "Unexpected end of TIFF data");
    }

    if (littleEndian) {
        return static_cast<uint16_t>(bytes[offset] | (bytes[offset + 1] << 8));
    }

    return static_cast<uint16_t>((bytes[offset] << 8) | bytes[offset + 1]);
}

uint32_t readTiff32(
    const std::vector<uint8_t>& bytes,
    std::size_t offset,
    bool littleEndian
) {
    if (offset > bytes.size() || bytes.size() - offset < 4) {
        throw MelvecExifError("TRUNCATED_FILE", "Unexpected end of TIFF data");
    }

    if (littleEndian) {
        return static_cast<uint32_t>(bytes[offset]) |
            (static_cast<uint32_t>(bytes[offset + 1]) << 8) |
            (static_cast<uint32_t>(bytes[offset + 2]) << 16) |
            (static_cast<uint32_t>(bytes[offset + 3]) << 24);
    }

    return (static_cast<uint32_t>(bytes[offset]) << 24) |
        (static_cast<uint32_t>(bytes[offset + 1]) << 16) |
        (static_cast<uint32_t>(bytes[offset + 2]) << 8) |
        static_cast<uint32_t>(bytes[offset + 3]);
}

std::string readAsciiValue(
    const std::vector<uint8_t>& bytes,
    std::size_t tiffBase,
    std::size_t tiffSize,
    std::size_t valueFieldOffset,
    uint32_t count,
    bool littleEndian,
    std::size_t* absoluteValueOffset = nullptr
) {
    if (count == 0) return "";

    std::size_t valueOffset = valueFieldOffset;
    if (count > 4) {
        const uint32_t relativeOffset = readTiff32(bytes, valueFieldOffset, littleEndian);
        if (relativeOffset > tiffSize || count > tiffSize - relativeOffset) {
            throw MelvecExifError("INVALID_EXIF", "Invalid TIFF ASCII value offset");
        }
        if (tiffBase > bytes.size() || relativeOffset > bytes.size() - tiffBase) {
            throw MelvecExifError("INVALID_EXIF", "Invalid TIFF ASCII value bounds");
        }
        valueOffset = tiffBase + relativeOffset;
    }

    if (absoluteValueOffset != nullptr) {
        *absoluteValueOffset = valueOffset;
    }

    if (valueOffset > bytes.size() || count > bytes.size() - valueOffset) {
        throw MelvecExifError("INVALID_EXIF", "Invalid TIFF ASCII value bounds");
    }

    std::string value;
    for (uint32_t i = 0; i < count; ++i) {
        const char c = static_cast<char>(bytes[valueOffset + i]);
        if (c == '\0') break;
        value.push_back(c);
    }

    return value;
}

void parseIfd(
    const std::vector<uint8_t>& bytes,
    std::size_t tiffBase,
    std::size_t tiffSize,
    uint32_t ifdOffset,
    bool littleEndian,
    TiffParseResult& result,
    bool isExifIfd,
    std::size_t depth
) {
    if (depth > MAX_IFD_PARSE_DEPTH) {
        throw MelvecExifError("INVALID_EXIF", "TIFF IFD nesting is too deep");
    }

    if (ifdOffset > tiffSize || tiffSize - ifdOffset < 2) {
        throw MelvecExifError("INVALID_EXIF", "Invalid TIFF IFD offset");
    }
    if (tiffBase > bytes.size() || ifdOffset > bytes.size() - tiffBase) {
        throw MelvecExifError("INVALID_EXIF", "Invalid TIFF IFD offset");
    }

    const std::size_t ifdBase = tiffBase + ifdOffset;
    const uint16_t entryCount = readTiff16(bytes, ifdBase, littleEndian);
    const std::size_t entriesOffset = ifdBase + 2;
    const std::size_t entryBytes = static_cast<std::size_t>(entryCount) * 12;

    if (entriesOffset > bytes.size() || entryBytes > bytes.size() - entriesOffset) {
        throw MelvecExifError("INVALID_EXIF", "Invalid TIFF IFD entry bounds");
    }
    if (ifdOffset + 2 > tiffSize || entryBytes > tiffSize - ifdOffset - 2) {
        throw MelvecExifError("INVALID_EXIF", "Invalid TIFF IFD entry bounds");
    }

    uint32_t exifIfdOffset = 0;

    for (uint16_t index = 0; index < entryCount; ++index) {
        const std::size_t entryOffset = entriesOffset + static_cast<std::size_t>(index) * 12;
        const uint16_t tag = readTiff16(bytes, entryOffset, littleEndian);
        const uint16_t type = readTiff16(bytes, entryOffset + 2, littleEndian);
        const uint32_t count = readTiff32(bytes, entryOffset + 4, littleEndian);
        const std::size_t valueFieldOffset = entryOffset + 8;

        if (!isExifIfd && tag == TIFF_TAG_EXIF_IFD_POINTER && type == TIFF_TYPE_LONG && count == 1) {
            exifIfdOffset = readTiff32(bytes, valueFieldOffset, littleEndian);
            continue;
        }

        if (type != TIFF_TYPE_ASCII) continue;

        std::size_t valueOffset = 0;
        const std::string value = readAsciiValue(bytes, tiffBase, tiffSize, valueFieldOffset, count, littleEndian, &valueOffset);

        if (!isExifIfd && tag == TIFF_TAG_IMAGE_DATETIME) {
            result.imageDateTime = value;
            result.dateFields.push_back({ "Exif.Image.DateTime", valueOffset, count });
        } else if (isExifIfd && tag == TIFF_TAG_DATETIME_ORIGINAL) {
            result.dateTimeOriginal = value;
            result.dateFields.push_back({ "Exif.Photo.DateTimeOriginal", valueOffset, count });
        } else if (isExifIfd && tag == TIFF_TAG_DATETIME_DIGITIZED) {
            result.dateTimeDigitized = value;
            result.dateFields.push_back({ "Exif.Photo.DateTimeDigitized", valueOffset, count });
        }
    }

    if (!isExifIfd && exifIfdOffset != 0) {
        parseIfd(bytes, tiffBase, tiffSize, exifIfdOffset, littleEndian, result, true, depth + 1);
    }
}

bool readTiffHeader(
    const std::vector<uint8_t>& bytes,
    std::size_t tiffBase,
    std::size_t tiffSize,
    bool& littleEndian,
    uint32_t& firstIfdOffset
) {
    if (tiffBase > bytes.size() || tiffSize > bytes.size() - tiffBase || tiffSize < 8) {
        throw MelvecExifError("INVALID_EXIF", "Invalid EXIF TIFF header");
    }

    if (bytes[tiffBase] == 'I' && bytes[tiffBase + 1] == 'I') {
        littleEndian = true;
    } else if (bytes[tiffBase] == 'M' && bytes[tiffBase + 1] == 'M') {
        littleEndian = false;
    } else {
        throw MelvecExifError("INVALID_EXIF", "Invalid TIFF byte order");
    }

    if (readTiff16(bytes, tiffBase + 2, littleEndian) != 42) {
        throw MelvecExifError("INVALID_EXIF", "Invalid TIFF magic value");
    }

    firstIfdOffset = readTiff32(bytes, tiffBase + 4, littleEndian);
    return true;
}

int parseTwoDigits(
    const std::string& value,
    std::size_t offset
) {
    if (!std::isdigit(static_cast<unsigned char>(value[offset])) ||
        !std::isdigit(static_cast<unsigned char>(value[offset + 1]))) {
        return -1;
    }

    return ((value[offset] - '0') * 10) + (value[offset + 1] - '0');
}

int parseFourDigits(
    const std::string& value,
    std::size_t offset
) {
    int result = 0;
    for (std::size_t i = 0; i < 4; ++i) {
        if (!std::isdigit(static_cast<unsigned char>(value[offset + i]))) {
            return -1;
        }
        result = (result * 10) + (value[offset + i] - '0');
    }

    return result;
}

bool isLeapYear(
    int year
) {
    return (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
}

int daysInMonth(
    int year,
    int month
) {
    static const int days[] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
    if (month < 1 || month > 12) return 0;
    if (month == 2 && isLeapYear(year)) return 29;
    return days[month - 1];
}

} // namespace

TiffContentCreationDate TiffExif::readContentCreationDate(
    const std::vector<uint8_t>& bytes,
    std::size_t tiffBase,
    std::size_t tiffSize
) {
    bool littleEndian = false;
    uint32_t firstIfdOffset = 0;
    readTiffHeader(bytes, tiffBase, tiffSize, littleEndian, firstIfdOffset);

    TiffParseResult parsed;
    parseIfd(bytes, tiffBase, tiffSize, firstIfdOffset, littleEndian, parsed, false, 0);

    if (!parsed.dateTimeOriginal.empty()) return { parsed.dateTimeOriginal, "Exif.Photo.DateTimeOriginal" };
    if (!parsed.dateTimeDigitized.empty()) return { parsed.dateTimeDigitized, "Exif.Photo.DateTimeDigitized" };
    if (!parsed.imageDateTime.empty()) return { parsed.imageDateTime, "Exif.Image.DateTime" };

    throw MelvecExifError("CONTENT_CREATION_DATE_NOT_FOUND", "EXIF does not contain content creation date fields");
}

std::vector<TiffDateField> TiffExif::collectPatchableContentCreationDateFields(
    const std::vector<uint8_t>& bytes,
    std::size_t tiffBase,
    std::size_t tiffSize
) {
    bool littleEndian = false;
    uint32_t firstIfdOffset = 0;
    readTiffHeader(bytes, tiffBase, tiffSize, littleEndian, firstIfdOffset);

    TiffParseResult parsed;
    parseIfd(bytes, tiffBase, tiffSize, firstIfdOffset, littleEndian, parsed, false, 0);
    return parsed.dateFields;
}

bool TiffExif::isValidExifDateTime(
    const std::string& value
) {
    if (value.size() != 19) return false;
    if (value[4] != ':' || value[7] != ':' || value[10] != ' ' || value[13] != ':' || value[16] != ':') return false;

    const int year = parseFourDigits(value, 0);
    const int month = parseTwoDigits(value, 5);
    const int day = parseTwoDigits(value, 8);
    const int hour = parseTwoDigits(value, 11);
    const int minute = parseTwoDigits(value, 14);
    const int second = parseTwoDigits(value, 17);

    if (year < 1) return false;
    if (month < 1 || month > 12) return false;
    if (day < 1 || day > daysInMonth(year, month)) return false;
    if (hour < 0 || hour > 23) return false;
    if (minute < 0 || minute > 59) return false;
    if (second < 0 || second > 59) return false;

    return true;
}
