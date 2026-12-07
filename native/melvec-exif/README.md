# MELVEC-EXIF

`melvec-exif` is a small native C++ executable for reading and safely patching image metadata used by Melvec.

The first supported logical metadata key is:

- `content-creation-date`

Internally this maps to EXIF date fields:

- `Exif.Photo.DateTimeOriginal`
- `Exif.Photo.DateTimeDigitized`
- `Exif.Image.DateTime`

The executable currently supports:

- JPEG read/patch through EXIF APP1 metadata
- PNG read/patch through PNG `eXIf` chunks

It does **not** link to Exiv2 and does **not** copy Exiv2 code.

## Important policy

`melvec-exif` is a conservative patcher, not a metadata-creation tool.

For production safety:

- JPEG without an existing EXIF APP1 segment returns `EXIF_NOT_FOUND`.
- PNG without an existing `eXIf` chunk returns `EXIF_NOT_FOUND`.
- Existing EXIF/eXIf that does not contain safely writable date fields returns `EXIF_REWRITE_REQUIRED`.
- JavaScript caller code falls back to filesystem timestamps for these cases.

This avoids creating non-standard metadata layouts or destroying unknown user metadata.

## Build

```bash
cd <repo-folder>/native/melvec-exif
cmake .
make
```

The binary is written to an architecture-specific folder:

- Apple Silicon: `bin/mac/arm64/melvec-exif`
- Intel Mac: `bin/mac/x64/melvec-exif`

This matches `src/services/service-utils/binaryPaths.js#getAiBinaryPath()`.

## CLI Usage

### Read content creation date

```bash
melvec-exif read --file /path/to/image.jpg --key content-creation-date
melvec-exif read --file /path/to/image.png --key content-creation-date
```

### Patch content creation date

```bash
melvec-exif write --file /path/to/image.jpg --key content-creation-date --value "2024:01:02 03:04:05"
melvec-exif write --file /path/to/image.png --key content-creation-date --value "2024:01:02 03:04:05"
```

The value must use EXIF datetime format:

```text
YYYY:MM:DD HH:mm:ss
```

The native code validates the date semantically, including month/day ranges and leap years.

## JSON Response Contract

The executable always writes one JSON object to stdout.

### Successful read

```json
{
  "status": "success",
  "data": {
    "path": "/path/to/image.jpg",
    "format": "jpeg",
    "operation": "read",
    "key": "content-creation-date",
    "value": "2024:01:02 03:04:05",
    "sourceField": "Exif.Photo.DateTimeOriginal"
  }
}
```

### Successful write

```json
{
  "status": "success",
  "data": {
    "path": "/path/to/image.jpg",
    "format": "jpeg",
    "operation": "write",
    "key": "content-creation-date",
    "value": "2024:01:02 03:04:05",
    "fieldsWritten": [
      "Exif.Photo.DateTimeOriginal",
      "Exif.Photo.DateTimeDigitized"
    ]
  }
}
```

`fieldsWritten` contains only fields that actually existed and were safely patched.

### Failure

```json
{
  "status": "failure",
  "data": {
    "path": "/path/to/image.jpg",
    "error": {
      "code": "EXIF_NOT_FOUND",
      "message": "JPEG does not contain an EXIF APP1 segment"
    }
  }
}
```

Common error codes include:

- `INVALID_ARGUMENTS`
- `UNSUPPORTED_KEY`
- `UNSUPPORTED_FORMAT`
- `FILE_READ_FAILED`
- `FILE_WRITE_FAILED`
- `INVALID_JPEG`
- `INVALID_PNG`
- `EXIF_NOT_FOUND`
- `CONTENT_CREATION_DATE_NOT_FOUND`
- `INVALID_CONTENT_CREATION_DATE`
- `EXIF_REWRITE_REQUIRED`
- `TRUNCATED_FILE`
- `INVALID_EXIF`
- `UNKNOWN_ERROR`
- `MELVEC_EXIF_ERROR`

## Implementation Approach

### Shared CLI layer

`native/melvec-exif/src/main.cpp` owns:

- argument parsing
- format detection by file extension
- JSON success responses
- JSON failure responses
- dispatching to JPEG or PNG implementations

Typed native errors use `MelvecExifError`, currently declared in `native/melvec-exif/src/tiff_exif.h`. `main.cpp` serializes these codes directly into JSON. Generic native exceptions are treated as `MELVEC_EXIF_ERROR` instead of being classified by string matching.

JSON strings are fully escaped before being written to stdout, including control characters such as backspace, form feed, and other bytes below `0x20`.

### Shared TIFF/EXIF layer

Implemented in:

- `native/melvec-exif/src/tiff_exif.h`
- `native/melvec-exif/src/tiff_exif.cpp`

`TiffExif` owns:

- TIFF endian detection
- TIFF header validation
- bounds-checked TIFF range and offset handling
- IFD0 parsing
- guarded ExifIFD pointer traversal
- content creation date read priority
- patchable date field discovery
- semantic EXIF date validation

Read priority:

1. `Exif.Photo.DateTimeOriginal`
2. `Exif.Photo.DateTimeDigitized`
3. `Exif.Image.DateTime`

Patchable date fields must be ASCII fields with EXIF datetime storage size `count == 20`: 19 datetime characters plus the NUL terminator. Longer or shorter existing fields are treated as not safely patchable.

TIFF parsing rejects malformed data with invalid ranges, overflowing offsets/counts, truncated headers, or unexpectedly deep IFD traversal.

### JPEG container layer

Implemented in:

- `native/melvec-exif/src/jpeg_exif.cpp`

Responsibilities:

1. Validate JPEG SOI marker.
2. Walk JPEG metadata segments before image scan data.
3. Locate APP1 segment with `Exif\0\0` payload.
4. Pass the contained TIFF payload to `TiffExif`.
5. Patch only existing safely writable ASCII date fields.

JPEG writer behavior:

- If no EXIF APP1 exists, return `EXIF_NOT_FOUND`.
- If EXIF exists but no date field can be safely patched, return `EXIF_REWRITE_REQUIRED`.
- It does not create or rebuild EXIF APP1.

### PNG container layer

Implemented in:

- `native/melvec-exif/src/png_exif.cpp`

Responsibilities:

1. Validate PNG signature.
2. Walk PNG chunks.
3. Validate existing chunk CRCs before writing.
4. Locate `eXIf` chunk.
5. Pass the contained TIFF payload to `TiffExif`.
6. Patch only existing safely writable ASCII date fields.
7. Recalculate the patched `eXIf` chunk CRC.

PNG writer behavior:

- If no `eXIf` chunk exists, return `EXIF_NOT_FOUND`.
- If `eXIf` exists but no date field can be safely patched, return `EXIF_REWRITE_REQUIRED`.
- It does not create or replace the `eXIf` chunk.
- It rejects PNG files with invalid chunk CRCs as `INVALID_PNG`.

## JavaScript integration

Production integration is in:

- `src/services/service-utils/updateContentCreationTime.js`

The JS layer:

1. creates UUID-suffixed sibling temp/backup paths
2. copies the original image to the temp file
3. runs `melvec-exif write` on the temp file
4. parses the native JSON response and checks for impossible non-zero-exit success responses
5. verifies with `melvec-exif read`
6. verifies compatibility through `getContentCreationTime()`, which currently uses `exifr`
7. replaces the original only after verification succeeds
8. restores/deletes temp files on failure

Fallback to filesystem timestamps happens for native error codes:

- `EXIF_NOT_FOUND`
- `CONTENT_CREATION_DATE_NOT_FOUND`
- `EXIF_REWRITE_REQUIRED`

This means images without patchable embedded metadata are still handled without corrupting or inventing metadata.

## Safety Model

`melvec-exif` modifies the file path it receives. Production callers should not pass original library files directly.

Use this safe orchestration:

1. copy original file to a temp path
2. run `melvec-exif write` on the temp path
3. verify with `melvec-exif read`
4. verify with `exifr`/`getContentCreationTime()` for ecosystem compatibility
5. replace the original only after verification succeeds
6. restore/delete temp files on failure

## Test Helper

Test script:

```bash
node native/melvec-exif/melvec-exif-test.js
```

Before running, edit static values in:

```text
native/melvec-exif/melvec-exif-test.js
```

Main values to edit:

- `TEST_IMAGE_PATH`
- `TEST_CONTENT_CREATION_DATE`
- `TEST_MELVEC_EXIF_PATH`
- `KEEP_TEMP_FILE`

The test helper copies the image to a temp file in the same folder as the source image:

```text
<original-name>.melvec-exif-test.<ext>
```

It then performs:

1. read before write
2. write `content-creation-date`
3. read after write with `melvec-exif`
4. verify the final value matches the requested value
5. verify the final value is readable through `exifr`

The `exifr` check is intentional: metadata is not considered safe unless a mature external reader can read it too.
