#pragma once

#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

class MelvecExifError : public std::runtime_error {
public:
    MelvecExifError(
        const std::string& code,
        const std::string& message
    ) : std::runtime_error(message), code_(code) {}

    const std::string& code() const {
        return code_;
    }

private:
    std::string code_;
};

struct MetadataWriteResult {
    std::string value;
    std::vector<std::string> fieldsWritten;
};

struct MetadataReadResult {
    std::string value;
    std::string sourceField;
};

struct TiffDateField {
    std::string name;
    std::size_t valueOffset = 0;
    uint32_t count = 0;
};

struct TiffContentCreationDate {
    std::string value;
    std::string sourceField;
};

class TiffExif {
public:
    static TiffContentCreationDate readContentCreationDate(
        const std::vector<uint8_t>& bytes,
        std::size_t tiffBase,
        std::size_t tiffSize
    );

    static std::vector<TiffDateField> collectPatchableContentCreationDateFields(
        const std::vector<uint8_t>& bytes,
        std::size_t tiffBase,
        std::size_t tiffSize
    );

    static bool isValidExifDateTime(
        const std::string& value
    );
};
