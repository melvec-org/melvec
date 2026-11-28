# Library import logic

This document describes the current media import, timestamp, collection, and path rules used by the library.

## Relevant source files

- `src/services/bootstrap-services/importMedia.js`
    - `importMedia(mediaList, libraryPath)`
    - `importMediaToLibrary(mediaStats, targetLibrary)`
    - `enrichMediaStatsWithContentCreationTime(mediaStats)`
    - `importVideoToLibrary(mediaStats, targetLibrary)`
    - `importImageToLibrary(mediaStats, targetLibrary)`
    - `importAudioToLibrary(mediaStats, targetLibrary)`
- `src/services/watch-folders/watchFolders.js`
    - `addMediaMetricsToScannedItem(scannedItemData)`
- `src/services/service-utils/getContentCreationTime.js`
    - `getContentCreationTime(path, mediaType)`
    - `getVideoCreationTime(filePath)`
- `src/services/service-utils/timeUtils.js`
    - `isValidMediaTimestamp(timeInMS)`
    - `getPreferredMediaTimestamp(...timestamps)`
    - `getYearFromTime(timeInMS)`
    - `getFileYear(birthtimeMs)`
- `src/services/service-utils/createCollectionName.js`
    - `createCollectionName(relativePath)`
    - `trimCollectionNameWithSameYear(collectionName, year)`
- `src/services/service-utils/mediaPath.js`
    - `getRelativeMediaPath(year, collecionName, filename, id)`
    - `getAbsoluteMediaPath(relativePath)`
- `src/services/collections/collectionsDbService.js`
    - `createDefaultCollection()`
    - `addCollection(id, label, year, isHidden)`
    - `getCollectionByYearAndLabel(year, label)`
- `src/configs/systemConfig.js`
    - `DEFAULT_COLLECTION_NAME`
    - `DEFAULT_COLLECTION_YEAR`
    - `DEFAULT_COLLECTION_ID`

## Import flow overview

The selected-library import flow starts in `src/services/bootstrap-services/importMedia.js`.

1. `importMedia(mediaList, libraryPath)` loops over discovered media items sequentially.
2. Already-imported entries and `false` entries are skipped.
3. `importMediaToLibrary(mediaStats, targetLibrary)` validates the media type and file path, then enriches each item with the best available timestamp.
4. The media type-specific import function calculates the media ID, year, collection name, relative path, collection ID, and DB payload.
5. The file is moved into the target library.
6. On success, `importMedia()` generates previews/metadata where applicable:
    - video thumbnail through `generateVideoThumbnail(...)`
    - image thumbnail through `generateImageThumbnail(...)`
    - GPS metadata through `extractGPSData(...)`
7. On success, `importMedia()` marks the item as imported and publishes `interServiceEvents.IMPORT_FILE_SUCCESS`.
8. The matching media library service persists the media row and creates the collection row when needed.
9. On duplicate/no-op (`status: 'na'`), the item is still marked as imported so it is removed from the retry list.
10. On failure, the item remains retryable with `imported: false` and `importError` populated.

Watch-folder import follows the same timestamp/year rules through `addMediaMetricsToScannedItem(scannedItemData)` in `src/services/watch-folders/watchFolders.js`.

## Timestamp selection

Every imported media file gets one canonical timestamp stored as `birthtimeMs`.

Timestamp priority:

1. Embedded content creation time.
    - Video: ffprobe `format_tags=creation_time` through `getContentCreationTime(path, mediaType)`.
    - Image: EXIF `DateTimeOriginal` through `getContentCreationTime(path, mediaType)`.
    - Audio: embedded creation-time extraction is not currently implemented, so audio normally falls through to filesystem `birthtimeMs`.
2. Filesystem/scanner `birthtimeMs`.
    - Supplied by `scanMediaFiles()` through `attributes: ['birthtimeMs', 'type', 'size']`.
3. No valid timestamp.
    - Stored as `null` by timestamp selection and mapped to `DEFAULT_COLLECTION_YEAR` during year calculation.

`getPreferredMediaTimestamp(...timestamps)` in `src/services/service-utils/timeUtils.js` implements this priority order. It picks the first valid timestamp and skips invalid/future candidates.

A valid media timestamp must be:

- numeric and finite
- greater than zero
- parseable by `Date`
- not in the future

Future timestamps are treated as invalid. This prevents corrupted metadata, bad device clocks, and timestamp unit mistakes from creating future-year folders.

## Year selection

Year calculation is centralized in `src/services/service-utils/timeUtils.js`.

- `getYearFromTime(timeInMS)` returns the timestamp year when the timestamp is valid.
- `getYearFromTime(timeInMS)` returns `systemConfig.DEFAULT_COLLECTION_YEAR` when the timestamp is missing, invalid, zero/negative, non-finite, or future-dated.
- `getFileYear(birthtimeMs)` delegates to `getYearFromTime(birthtimeMs)`.

`src/configs/systemConfig.js` defines:

- `DEFAULT_COLLECTION_YEAR: 10000`

So unknown-date media is assigned to year `10000`.

## Collection selection

Collection selection depends on the resolved timestamp/year and whether the source path contains a meaningful folder.

| Case | Timestamp | Source path/folder | Collection | Year | Example path |
| --- | --- | --- | --- | --- | --- |
| Organized media with embedded creation time | valid | meaningful folder | folder-derived collection | content year | `2026/Vacation/_<id>_video.mp4` |
| Organized media without embedded creation time | valid filesystem `birthtimeMs` | meaningful folder | folder-derived collection | birthtime year | `2026/Vacation/_<id>_video.mp4` |
| Stranded media with embedded creation time | valid | no meaningful folder | `Unfiltered Collection` | content year | `2026/Unfiltered Collection/_<id>_video.mp4` |
| Stranded media without embedded creation time | valid filesystem `birthtimeMs` | no meaningful folder | `Unfiltered Collection` | birthtime year | `2026/Unfiltered Collection/_<id>_video.mp4` |
| Any media with missing/invalid/future timestamp | invalid | any | `Default collection` | `10000` | `10000/Default collection/_<id>_video.mp4` |

## Collection names

### Folder-derived collections

`createCollectionName(relativePath)` in `src/services/service-utils/createCollectionName.js` derives a collection name from the source folder path.

The import functions then call `trimCollectionNameWithSameYear(collectionName, collectionYear)` so paths such as `2026/Vacation/video.mp4` do not duplicate the year in the collection name.

### `Unfiltered Collection`

`Unfiltered Collection` is the per-year fallback for media with a valid timestamp but no meaningful source folder.

`createCollectionName(relativePath)` returns `Unfiltered Collection` when:

- the file is directly under the scanned/imported root, such as `video.mp4`
- all parent folders are junk/generic folders, such as `DCIM/100APPLE`
- folder cleanup leaves no meaningful collection name

Examples:

- `2026/Unfiltered Collection/_<id>_video.mp4`
- `2024/Unfiltered Collection/_<id>_image.jpg`

### `Default collection`

`Default collection` is the system collection for unknown-date media.

- Label: `Default collection`
- ID: `00000000`
- Year: `10000`
- Path: `10000/Default collection/_<id>_<filename>`

Source constants live in `src/configs/systemConfig.js`:

- `DEFAULT_COLLECTION_NAME`
- `DEFAULT_COLLECTION_ID`
- `DEFAULT_COLLECTION_YEAR`

`createDefaultCollection()` in `src/services/collections/collectionsDbService.js` ensures this collection exists.

Do not use `Default collection` merely because a file is stranded. Stranded media with a valid timestamp belongs in `Unfiltered Collection` under the resolved year.

## Path generation

Import-time paths are built in `src/services/bootstrap-services/importMedia.js` using:

- `path.join(String(collectionYear), collectionName, uniqueFileName)`

Read-time paths are reconstructed through `getRelativeMediaPath(year, collecionName, filename, id)` in `src/services/service-utils/mediaPath.js`.

`getRelativeMediaPath()` always uses the supplied `year` and `collecionName`:

- `getRelativeMediaPath(2026, 'Unfiltered Collection', 'video.mp4', id)` -> `2026/Unfiltered Collection/_<id>_video.mp4`
- `getRelativeMediaPath(2026, 'Default collection', 'video.mp4', id)` -> `2026/Default collection/_<id>_video.mp4`
- `getRelativeMediaPath(10000, 'Default collection', 'video.mp4', id)` -> `10000/Default collection/_<id>_video.mp4`

The system default behavior comes from the collection/media year being `10000`; path generation does not special-case collection labels.

## Import throttling and progress persistence

Bulk import is intentionally throttled in `src/services/bootstrap-services/importMedia.js` to avoid continuously hammering disk I/O, hashing, media probing, thumbnail generation, and metadata extraction.

Current constants:

- `TIME_BETWEEN_IMPORTS = 2`
    - A small per-file yield used by `importVideoToLibrary(...)`, `importImageToLibrary(...)`, and `importAudioToLibrary(...)`.
    - This keeps the event loop responsive, but it is not the main thermal-control mechanism.
- `IMPORT_COOLDOWN_BATCH_SIZE = 100`
    - `importMedia(...)` increments `attemptedMediaCount` after each call to `importMediaToLibrary(...)`.
    - Every 100 attempted imports, the import loop enters cooldown before continuing.
    - Attempts include success, duplicate/no-op, and failure cases.
- `IMPORT_COOLDOWN_MS = 2000`
    - The cooldown pause is 2 seconds after each full batch.
    - During cooldown, `importMedia(...)` emits `mainThreadEvents.ON_IMPORT_PROGRESS` with a cooling-down message.
- `NON_IMPORTED_LIST_FLUSH_INTERVAL = 100`
    - `updateNonImportedList(mediaList)` rewrites the pending-import JSON file after every 100 processed status changes and once more at the end of the import loop.
    - This bounds crash-recovery replay to roughly the last 100 changed items while avoiding very frequent full JSON rewrites.

The non-imported list only keeps items where `item.imported !== true`.

Status handling in `importMedia(...)`:

| Operation status | Import list behavior | Flush counter | Notes |
| --- | --- | --- | --- |
| `responseStatus.SUCCESS` | `mediaList[i].imported = true` | incremented | Thumbnail/GPS work is attempted before publishing success. |
| `'na'` | `mediaList[i].imported = true` | incremented | Used for duplicate/no-op imports that should not be retried. |
| failure | `mediaList[i].imported = false`; `mediaList[i].importError` is set | incremented | Item remains in the non-imported list for retry. |

## Watch-folder behavior

Watch-folder scan uses the same timestamp-selection rule as selected-library import.

In `src/services/watch-folders/watchFolders.js`, `addMediaMetricsToScannedItem(scannedItemData)`:

1. gets embedded content creation time with `getContentCreationTime(scannedItemData.path, scannedItemData.mediaType)`
2. chooses the canonical timestamp with `getPreferredMediaTimestamp(contentCreationTime, scannedItemData.birthtimeMs)`
3. stores that timestamp in `scannedItemData.birthtimeMs`
4. calculates `scannedItemData.year` with `getFileYear(scannedItemData.birthtimeMs)`

`getContentCreationTime()` returns milliseconds through `Date.getTime()`.

## Error handling

Library import errors are stored as structured JSON records instead of being written as library log errors.

Relevant files:

- `src/services/import-export/importErrorManagement.js`
    - `saveImportError(importError)`
    - `getImportErrors()`
    - `hasImportErrors()`
    - `validateImportErrors()`
    - `markImportErrorConvertedAndImported(errorId)`
    - `actionImportError({ errorId, action })`
- `src/services/bootstrap-services/importMedia.js`
    - `recordImportError(operationData)`
    - `getImportErrorType(operationData)`
    - `importMedia(mediaList, libraryPath, options)`
- `src/services/bootstrap-services/scanMediaFilesToImport.js`
    - `scanUnsupportedMediaFiles()`
    - `moveIgnoredNonMediaFiles()`
- `src/services/media-conversion/mediaConversionService.js`
    - `convertAndImportMedia(importError, format)`
- `src/services/servicePathConfig.js`
    - `getImportErrorsDb()`
    - `getIgnoredFilesPath()`
    - `getConvertedImportedFilesPath()`
- `src/ui/views/settings/library/ImportErrorManagement.js`
    - displays and actions unresolved import errors
- `src/ui/views/settings/library/useImportErrorManagement.js`
    - loads import errors and sends user actions through IPC
- `src/constants/libraryManagement.js`
    - `importErrorTypes`
    - `importErrorActions`
    - `importErrorActionLabels`
    - `importErrorLabels`
    - `importErrorResolutionStatuses`
    - `getRecommendedActionForImportErrorType(errorType, mediaType, resolutionStatus)`

### Import error store

Structured import errors are stored in:

- `._v_/import-errors.json`

The path is resolved by `getImportErrorsDb()` in `src/services/servicePathConfig.js`.

Each import error record contains:

| Field | Meaning |
| --- | --- |
| `id` | Unique error ID generated by `getUniqueID()` |
| `mediaType` | Media type such as `video`, `image`, `audio`, or `unknown` |
| `filename` | Source filename shown in the UI |
| `path` | Current path for the unimported/problem file |
| `errorType` | Stable error type from `importErrorTypes` |
| `description` | Human-readable explanation |
| `existingLibraryPath` | Existing library file path for duplicate-content errors, when available |
| `recommendedAction` | Suggested action derived from error type and resolution status |
| `resolutionStatus` | Import-error lifecycle status, such as `pendingAction` or `convertedAndImported` |
| `actioned` | Boolean marker; `true` means the user/system has handled the record |

Do not parse `description` for behavior. When the UI needs duplicate metadata, it should use structured fields such as `existingLibraryPath`.

`validateImportErrors()` runs as part of unsupported-media scanning and removes import-error records whose `path` no longer exists. This keeps the UI from showing stale records when a user manually deletes a problem file outside the app.

### Error types

Error types are defined in `src/constants/libraryManagement.js` through `importErrorTypes`.

Current categories:

- `Duplicate`
- `Unsupported_file_format`
- `Zero_byte_file`
- `File_not_found`
- `Error_reading_file`
- `Corrupted_file`
- `Move_failed`
- `Unknown`

Stored error type values should remain stable machine-readable keys. UI display labels should be handled separately and should not replace the stored enum values.

### Recording errors during import

`importMedia(mediaList, libraryPath)` in `src/services/bootstrap-services/importMedia.js` records import problems through `recordImportError(operationData)`.

Failures are normalized by `getImportErrorType(operationData)`, then persisted through `saveImportError(importError)` in `src/services/import-export/importErrorManagement.js`.

Import failures that are expected file-level problems should not be logged through `logLibraryError(...)`. They should be captured in `import-errors.json` so the user can review and act on them.

Examples:

| Condition | Stored error type | Typical recommendation |
| --- | --- | --- |
| Same content already exists in library with different filename | `Duplicate` | Delete unimported file |
| File size is 0 bytes | `Zero_byte_file` | Delete unimported file |
| File no longer exists | `File_not_found` | Manual review |
| Unsupported known media format | `Unsupported_file_format` | Convert/import or manual review |
| Read/access/permission failure | `Error_reading_file` | Retry import |
| Move/rename failure | `Move_failed` | Retry import |

### Duplicate handling

Duplicate detection is based on the generated media content ID.

If the duplicate source file has the same filename as the existing library file, it is treated as an exact accidental copy from the library and may be auto-deleted by `importMedia.js` without creating a user-facing import error.

If the content ID matches but the filename differs, the file is not deleted automatically. Instead:

1. Import returns status `'na'`.
2. `recordImportError(operationData)` records a `duplicate` error.
3. `existingLibraryPath` is stored in `import-errors.json`.
4. `ImportErrorManagement` shows the duplicate library filename and can reveal it in Finder through `window.api.showItemInFolder(...)`.

This preserves user intent when the same media content exists under a meaningful alternate filename.

### Unsupported media files

`scanMediaFilesToImport()` only imports formats supported by Melvec, defined by `systemConfig.SUPPORTED_MEDIA_EXTENSIONS`.

Unsupported but media-like files are detected separately by `scanUnsupportedMediaFiles()` in `src/services/bootstrap-services/scanMediaFilesToImport.js`.

Known media-like extensions are defined by `systemConfig.KNOWN_MEDIA_EXTENSIONS`. Files matching `KNOWN_MEDIA_EXTENSIONS` but not `SUPPORTED_MEDIA_EXTENSIONS` are recorded as `unsupported_file_format` import errors.

Examples:

- unsupported videos: `.avi`, `.webm`, `.m4v`, `.wmv`, `.flv`, `.3gp`
- unsupported images: `.bmp`, `.gif`, `.tiff`, `.heic`
- unsupported audio: `.m4a`, `.wma`, `.aiff`

These files are kept in place and shown in the import error management UI so the user can decide whether to convert, ignore, or delete them.

### Convert and import unsupported media

Unsupported image/video files can be converted and imported through `convertAndImportMedia(importError, format)` in `src/services/media-conversion/mediaConversionService.js`.

Current behavior:

1. The unsupported source file is converted to a supported format.
    - images default to `jpg`
    - videos default to `mp4`
2. The converted output is imported through `importMedia(...)` using `getLibDir()` as the target library path.
3. Convert/import calls `importMedia(..., { emitProgress: false })` so the global import progress popup is not shown.
4. Convert/import progress is streamed separately through `mainThreadEvents.ON_IMPORT_ERROR_CONVERT_AND_IMPORT_PROCESS`.
5. After successful import, `markImportErrorConvertedAndImported(errorId)` updates the original import-error record.
6. The original unsupported file is moved to:

- `_melvec_converted_imported_`

The import-error record is intentionally kept after successful conversion/import. Its `resolutionStatus` becomes `convertedAndImported`, and its `recommendedAction` becomes `delete_unimported_file`. This lets the user manually delete the original unsupported file when they are ready.

Example converted/imported import-error record:

```json
{
  "mediaType": "image",
  "filename": "sample1.heic",
  "path": "<libraryRoot>/_melvec_converted_imported_/sample1.heic",
  "errorType": "Unsupported_file_format",
  "resolutionStatus": "convertedAndImported",
  "recommendedAction": "delete_unimported_file",
  "actioned": false
}
```

`_melvec_converted_imported_` is a system folder and is excluded from future scans through `systemConfig.SYSTEM_DIRECTORIES`, `SYSTEM_DIRECTORY_LIST_REGEX`, and `getImportExcludeDirList()`.

### Non-media ignored files

Files that are not supported media and not known unsupported media are not import errors.

Examples:

- `.pdf`
- `.txt`
- `.docx`
- `.zip`

These are moved by `moveIgnoredNonMediaFiles()` to the Melvec ignored folder:

- `_melvec_ignored_`

The original folder structure is preserved using the path relative to the library root.

Example:

- source: `<libraryRoot>/Camera Dump/Docs/manual.pdf`
- ignored: `<libraryRoot>/_melvec_ignored_/Camera Dump/Docs/manual.pdf`

`systemConfig.IGNORED_DIR` and `getIgnoredFilesPath()` define this location. `_melvec_ignored_` is excluded from future scans through `SYSTEM_DIRECTORY_LIST_REGEX` and `getImportExcludeDirList()`.

### User actions

Import error actions are handled by `actionImportError({ errorId, action })` in `src/services/import-export/importErrorManagement.js`.

Current actions:

| Action | Behavior |
| --- | --- |
| `delete_unimported_file` | Moves the unimported/problem file to the Melvec trash folder using `removeFile(path, getTrashBinPath())` |
| `ignore` | Moves the file to `_melvec_ignored_` while preserving its original relative folder structure |
| `retry_import` | Reserved for retry workflows |
| `convert_then_import` | Reserved for conversion workflows |
| `manual_review` | Used when the system should not take automated action |

The UI in `ImportErrorManagement.js` should warn before delete actions and notify users before ignore actions that files will be moved to `_melvec_ignored_`.

### Bootstrap behavior

Library bootstrap calls import validation from `validateLibraryData(webContents)` in `src/main/bootstrap.js`.

The intended post-validation sequence is:

1. Scan/import supported media through `scanMediaFilesToImport()` and `importMedia(...)`.
2. Record unsupported known media files through `scanUnsupportedMediaFiles()`.
3. Move non-media files through `moveIgnoredNonMediaFiles()`.
4. Remove empty source folders through `cleanupImportSourceFolders()`.

This housekeeping should run even when there are no supported media files left to import.

### UI visibility

The initial library payload includes `hasImportErrors`, calculated by `hasImportErrors()` in `src/services/import-export/importErrorManagement.js` through `serviceGateway.getInitialLibraryState()`.

`LibrarySettings` should only render `ImportErrorManagement` when unresolved import errors exist.

## Summary

- Valid embedded content creation time wins.
- Valid filesystem `birthtimeMs` is the fallback.
- Missing, invalid, or future timestamps route to year `10000`.
- Valid-date stranded media goes to `YYYY/Unfiltered Collection`.
- Unknown-date media goes to `10000/Default collection`.
- Path reconstruction uses the stored/resolved year and does not special-case collection labels.
