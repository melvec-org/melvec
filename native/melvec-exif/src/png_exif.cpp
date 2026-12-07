#include "png_exif.h"
#include "tiff_exif.h"

#include <algorithm>
#include <array>
#include <cstdint>
#include <fstream>
#include <string>
#include <vector>

/**
 * PNG container support for melvec-exif.
 *
 * This file validates PNG structure, checks existing chunk CRCs before any write,
 * locates the `eXIf` chunk, patches only existing TIFF date fields returned by the
 * shared TIFF/EXIF parser, and recalculates the patched chunk CRC. It deliberately
 * does not create a new `eXIf` chunk when one is missing; JS falls back to
 * filesystem timestamps for that case.
 */

namespace {

constexpr std::array<uint8_t, 8> PNG_SIGNATURE = { 137, 80, 78, 71, 13, 10, 26, 10 };
constexpr std::size_t PNG_CHUNK_TYPE_SIZE = 4;
struct ChunkRange {
    std::size_t chunkOffset = 0;
    std::size_t dataOffset = 0;
    std::size_t dataSize = 0;
    std::string type;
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

    output.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
    if (!output) {
        throw MelvecExifError("FILE_WRITE_FAILED", "Failed to write file: " + filePath);
    }
}

uint32_t readBig32(
    const std::vector<uint8_t>& bytes,
    std::size_t offset
) {
    if (offset + 4 > bytes.size()) {
        throw MelvecExifError("TRUNCATED_FILE", "Unexpected end of PNG data");
    }

    return (static_cast<uint32_t>(bytes[offset]) << 24) |
        (static_cast<uint32_t>(bytes[offset + 1]) << 16) |
        (static_cast<uint32_t>(bytes[offset + 2]) << 8) |
        static_cast<uint32_t>(bytes[offset + 3]);
}

uint32_t crc32(
    const std::vector<uint8_t>& bytes,
    std::size_t offset,
    std::size_t length
) {
    uint32_t crc = 0xFFFFFFFF;

    for (std::size_t i = 0; i < length; ++i) {
        crc ^= bytes[offset + i];
        for (int bit = 0; bit < 8; ++bit) {
            crc = (crc & 1) ? ((crc >> 1) ^ 0xEDB88320) : (crc >> 1);
        }
    }

    return crc ^ 0xFFFFFFFF;
}

void validatePng(
    const std::vector<uint8_t>& bytes
) {
    if (bytes.size() < PNG_SIGNATURE.size() ||
        !std::equal(PNG_SIGNATURE.begin(), PNG_SIGNATURE.end(), bytes.begin())) {
        throw MelvecExifError("INVALID_PNG", "Unsupported or invalid PNG file");
    }
}

std::vector<ChunkRange> collectChunks(
    const std::vector<uint8_t>& bytes
) {
    validatePng(bytes);

    std::vector<ChunkRange> chunks;
    std::size_t offset = PNG_SIGNATURE.size();

    while (offset + 12 <= bytes.size()) {
        const uint32_t dataSize = readBig32(bytes, offset);
        const std::size_t typeOffset = offset + 4;
        const std::size_t dataOffset = offset + 8;
        const std::size_t crcOffset = dataOffset + dataSize;
        const std::size_t nextOffset = crcOffset + 4;

        if (nextOffset > bytes.size()) {
            throw MelvecExifError("TRUNCATED_FILE", "Truncated PNG chunk");
        }

        const std::string type(
            reinterpret_cast<const char*>(&bytes[typeOffset]),
            4
        );

        const uint32_t expectedCrc = readBig32(bytes, crcOffset);
        const uint32_t actualCrc = crc32(bytes, typeOffset, PNG_CHUNK_TYPE_SIZE + dataSize);
        if (expectedCrc != actualCrc) {
            throw MelvecExifError("INVALID_PNG", "PNG chunk CRC mismatch for chunk: " + type);
        }

        chunks.push_back({ offset, dataOffset, dataSize, type });

        offset = nextOffset;
        if (type == "IEND") {
            break;
        }
    }

    return chunks;
}

void updateChunkCrc(
    std::vector<uint8_t>& bytes,
    const ChunkRange& chunk
) {
    const std::size_t crcOffset = chunk.dataOffset + chunk.dataSize;
    const uint32_t checksum = crc32(bytes, chunk.chunkOffset + 4, 4 + chunk.dataSize);

    bytes[crcOffset] = static_cast<uint8_t>((checksum >> 24) & 0xFF);
    bytes[crcOffset + 1] = static_cast<uint8_t>((checksum >> 16) & 0xFF);
    bytes[crcOffset + 2] = static_cast<uint8_t>((checksum >> 8) & 0xFF);
    bytes[crcOffset + 3] = static_cast<uint8_t>(checksum & 0xFF);
}

void patchExistingExifChunk(
    std::vector<uint8_t>& bytes,
    const ChunkRange& chunk,
    const std::string& value,
    std::vector<std::string>& fieldsWritten
) {
    const std::vector<TiffDateField> fields = TiffExif::collectPatchableContentCreationDateFields(
        bytes,
        chunk.dataOffset,
        chunk.dataSize
    );

    for (const TiffDateField& field : fields) {
        if (field.count != 20) {
            continue;
        }

        std::copy(value.begin(), value.end(), bytes.begin() + static_cast<std::ptrdiff_t>(field.valueOffset));
        bytes[field.valueOffset + 19] = 0;
        fieldsWritten.push_back(field.name);
    }

    if (fieldsWritten.empty()) {
        throw MelvecExifError("EXIF_REWRITE_REQUIRED", "Existing PNG eXIf chunk has no safely writable content creation date fields");
    }

    updateChunkCrc(bytes, chunk);
}

} // namespace

MetadataReadResult PngExif::readContentCreationDate(
    const std::string& filePath
) {
    const std::vector<uint8_t> bytes = readFileBytes(filePath);
    const std::vector<ChunkRange> chunks = collectChunks(bytes);

    for (const ChunkRange& chunk : chunks) {
        if (chunk.type == "eXIf") {
            const TiffContentCreationDate result = TiffExif::readContentCreationDate(
                bytes,
                chunk.dataOffset,
                chunk.dataSize
            );
            return { result.value, result.sourceField };
        }
    }

    throw MelvecExifError("EXIF_NOT_FOUND", "PNG does not contain an eXIf chunk");
}

MetadataWriteResult PngExif::writeContentCreationDate(
    const std::string& filePath,
    const std::string& value
) {
    if (!TiffExif::isValidExifDateTime(value)) {
        throw MelvecExifError("INVALID_CONTENT_CREATION_DATE", "content-creation-date must use EXIF format YYYY:MM:DD HH:mm:ss");
    }

    std::vector<uint8_t> bytes = readFileBytes(filePath);
    const std::vector<ChunkRange> chunks = collectChunks(bytes);

    for (const ChunkRange& chunk : chunks) {
        if (chunk.type == "eXIf") {
            std::vector<std::string> fieldsWritten;
            patchExistingExifChunk(bytes, chunk, value, fieldsWritten);
            writeFileBytes(filePath, bytes);
            return { value, fieldsWritten };
        }
    }

    throw MelvecExifError("EXIF_NOT_FOUND", "PNG does not contain an eXIf chunk");
}
