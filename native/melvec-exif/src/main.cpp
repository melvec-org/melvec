#include "jpeg_exif.h"
#include "png_exif.h"

#include <exception>
#include <iostream>
#include <stdexcept>
#include <string>

static bool endsWithIgnoreCase(
    const std::string& value,
    const std::string& suffix
) {
    if (suffix.size() > value.size()) {
        return false;
    }

    const std::size_t offset = value.size() - suffix.size();
    for (std::size_t i = 0; i < suffix.size(); ++i) {
        char left = value[offset + i];
        char right = suffix[i];
        if (left >= 'A' && left <= 'Z') left = static_cast<char>(left - 'A' + 'a');
        if (right >= 'A' && right <= 'Z') right = static_cast<char>(right - 'A' + 'a');
        if (left != right) return false;
    }

    return true;
}

static std::string detectFormat(
    const std::string& path
) {
    if (endsWithIgnoreCase(path, ".jpg") || endsWithIgnoreCase(path, ".jpeg")) return "jpeg";
    if (endsWithIgnoreCase(path, ".png")) return "png";
    throw MelvecExifError("UNSUPPORTED_FORMAT", "Only JPEG and PNG files are supported");
}

static void printJsonString(
    const std::string& value
) {
    static const char hexDigits[] = "0123456789abcdef";

    std::cout << "\"";

    for (unsigned char c : value) {
        switch (c) {
            case '\\': std::cout << "\\\\"; break;
            case '"': std::cout << "\\\""; break;
            case '\b': std::cout << "\\b"; break;
            case '\f': std::cout << "\\f"; break;
            case '\n': std::cout << "\\n"; break;
            case '\r': std::cout << "\\r"; break;
            case '\t': std::cout << "\\t"; break;
            default:
                if (c < 0x20) {
                    std::cout << "\\u00" << hexDigits[c >> 4] << hexDigits[c & 0x0F];
                } else {
                    std::cout << static_cast<char>(c);
                }
                break;
        }
    }

    std::cout << "\"";
}

static int printFailureResponse(
    const std::string& path,
    const std::string& code,
    const std::string& message
) {
    std::cout << "{\"status\":\"failure\",\"data\":{";
    std::cout << "\"path\":";
    printJsonString(path);
    std::cout << ",\"error\":{\"code\":";
    printJsonString(code);
    std::cout << ",\"message\":";
    printJsonString(message);
    std::cout << "}}}" << std::endl;

    return 1;
}

static void printReadSuccess(
    const std::string& path,
    const std::string& format,
    const std::string& key,
    const MetadataReadResult& result
) {
    std::cout << "{\"status\":\"success\",\"data\":{";
    std::cout << "\"path\":";
    printJsonString(path);
    std::cout << ",\"format\":";
    printJsonString(format);
    std::cout << ",\"operation\":\"read\",\"key\":";
    printJsonString(key);
    std::cout << ",\"value\":";
    printJsonString(result.value);
    std::cout << ",\"sourceField\":";
    printJsonString(result.sourceField);
    std::cout << "}}" << std::endl;
}

static void printWriteSuccess(
    const std::string& path,
    const std::string& format,
    const std::string& key,
    const MetadataWriteResult& result
) {
    std::cout << "{\"status\":\"success\",\"data\":{";
    std::cout << "\"path\":";
    printJsonString(path);
    std::cout << ",\"format\":";
    printJsonString(format);
    std::cout << ",\"operation\":\"write\",\"key\":";
    printJsonString(key);
    std::cout << ",\"value\":";
    printJsonString(result.value);
    std::cout << ",\"fieldsWritten\":[";

    for (std::size_t i = 0; i < result.fieldsWritten.size(); ++i) {
        if (i > 0) std::cout << ",";
        printJsonString(result.fieldsWritten[i]);
    }

    std::cout << "]}}" << std::endl;
}

static std::string getOption(
    int argc,
    char** argv,
    const std::string& name
) {
    for (int i = 2; i + 1 < argc; ++i) {
        if (argv[i] == name) {
            return argv[i + 1];
        }
    }

    return "";
}

int main(
    int argc,
    char** argv
) {
    std::string path;

    try {
        if (argc < 2) {
            return printFailureResponse(
                "",
                "INVALID_ARGUMENTS",
                "Usage: melvec-exif read --file <image.jpg> --key <key> OR melvec-exif write --file <image.jpg> --key <key> --value <value>"
            );
        }

        const std::string operation = argv[1];
        path = getOption(argc, argv, "--file");
        const std::string key = getOption(argc, argv, "--key");

        if (path.empty() || key.empty()) {
            return printFailureResponse(path, "INVALID_ARGUMENTS", "Both --file and --key are required");
        }

        if (key != "content-creation-date") {
            return printFailureResponse(path, "UNSUPPORTED_KEY", "Only content-creation-date is supported in this build");
        }

        const std::string format = detectFormat(path);

        if (operation == "read") {
            if (format == "jpeg") {
                printReadSuccess(path, format, key, JpegExif::readContentCreationDate(path));
                return 0;
            }

            if (format == "png") {
                printReadSuccess(path, format, key, PngExif::readContentCreationDate(path));
                return 0;
            }
        }

        if (operation == "write") {
            const std::string value = getOption(argc, argv, "--value");
            if (value.empty()) {
                return printFailureResponse(path, "INVALID_ARGUMENTS", "--value is required for write");
            }

            if (format == "jpeg") {
                printWriteSuccess(path, format, key, JpegExif::writeContentCreationDate(path, value));
                return 0;
            }

            if (format == "png") {
                printWriteSuccess(path, format, key, PngExif::writeContentCreationDate(path, value));
                return 0;
            }
        }

        return printFailureResponse(path, "INVALID_OPERATION", "Operation must be read or write");
    } catch (const MelvecExifError& error) {
        return printFailureResponse(path, error.code(), error.what());
    } catch (const std::exception& error) {
        return printFailureResponse(path, "MELVEC_EXIF_ERROR", error.what());
    } catch (...) {
        return printFailureResponse(path, "UNKNOWN_ERROR", "Unknown melvec-exif error");
    }
}
