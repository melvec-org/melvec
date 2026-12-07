# Background media processing

## Goal

Background media processing keeps expensive workflows out of the import path and UI-critical flows.

Examples of expensive workflows:

- Thumbnail generation ( Active )
- Video preview generation ( Planning )
- NSFW detection ( Planning )
- Face detection ( Planning )
- Description generation ( Planning )

The import path should only decide whether a task is complete, failed, or pending. The actual long-running work should be picked up by a background processor after the library has initialized.

## Source of truth

The database is the source of truth for processing state.

Current table:

```sql
media_processing_status (
    media_id TEXT PRIMARY KEY,
    media_type TEXT NOT NULL,
    thumbnail_status INTEGER NOT NULL DEFAULT 0
)
```

Status values:

| Value | Meaning                 |
| ----- | ----------------------- |
| `-1`  | Failed / cannot process |
| `0`   | Pending / not started   |
| `1`   | Done                    |

Do not rely on in-memory queues to determine whether work is pending. Queues are runtime execution details only.

## Current thumbnail flow

### Import-time decision

`src/services/bootstrap-services/importMedia.js` decides whether thumbnails are generated inline or deferred.

- Small imports: generate thumbnails inline for better first-use UX.
- Large imports: mark thumbnails as pending and let background processing handle them.

The threshold is configured in:

- `src/configs/appConfig.js`
    - `MAX_INLINE_THUMBNAIL_IMPORT_COUNT`

### Bootstrap trigger

After library initialization, bootstrap starts the highest-priority pending task through:

- `src/main/bootstrap.js`
    - calls `startNextPendingProcessingTask()`

The task selection lives in:

- `src/services/media-processing/mediaProcessing.js`
    - `getPendingProcessingTasks()`
    - `getNextPendingProcessingTask()`
    - `startNextPendingProcessingTask()`

The current priority order is:

1. Thumbnail generation
2. Video preview generation
3. NSFW detection
4. Face detection
5. Description generation

Only thumbnail generation is currently wired to start processing.

### Thumbnail service boundary

Thumbnail-specific orchestration lives in:

- `src/services/thumbnail/thumbnail.service.js`
    - `createThumbnailService()`
    - `startPendingThumbnailProcessingService()`

Responsibilities:

- Accept priority thumbnail requests from the UI.
- Load pending thumbnail jobs from the processing DB.
- Enqueue thumbnail jobs into the thumbnail processor.
- Start the processing queue.

### Thumbnail processor

Runtime queue execution lives in:

- `src/services/thumbnail/batchThumbnailProcessor.js`

Responsibilities:

- Maintain thumbnail processing state.
- Enqueue normal and priority thumbnail jobs.
- Pause/start/stop the runtime queue.
- Call `createThumbnailAndSave()`.
- Update `media_processing_status.thumbnail_status`.
- Stream progress to the UI.
- Emit thumbnail refresh events when a thumbnail file is created.

### Thumbnail file creation

Actual file generation lives in:

- `src/services/thumbnail/thumbnail.js`
    - `createThumbnailAndSave()`
- `src/services/thumbnail/generateImageThumbnail.js`
- `src/services/thumbnail/generateVideoThumbnail.js`

`createThumbnailAndSave()` should stay a low-level file-generation function. It should not own database status updates or queue decisions.

## UI updates

There are two different UI update paths.

### 1. Process state updates

Background process state uses event streaming:

- `src/services/service-utils/sendToUI.js`
    - `streamToUI()`
- `src/events/mainThreadEvents.js`
    - `ON_BATCH_THUMBNAIL_PROCESS`

Renderer component:

- `src/ui/components/background-process/BackgroundProcess.js`

This component listens to `ipcChannels.EVENT_STREAM` and shows a small global processing indicator.

Use this for:

- status
- queue size
- current item
- completed count
- failed count
- cancelled count
- pause/start/stop UI later

### 2. Specific thumbnail refresh

Thumbnail image refresh still uses a targeted notification:

- `mainThreadEvents.ON_THUMBNAIL_UPDATE`

Renderer listener:

- `src/ui/utils/thumbnailListenerRegistry.js`

This should remain separate from background process state. It tells a specific thumbnail component that a file now exists and can be loaded.

## Priority requests from UI

When a visible thumbnail is missing, the UI should not generate it directly.

Current desired flow:

1. UI detects missing thumbnail.
2. UI sends `rendererEvents.THUMBNAIL_CREATE`.
3. Main process receives it in `thumbnail.service.js`.
4. Service calls `enqueuePriorityThumbnailProcessingJob()`.
5. Thumbnail processor handles the job.
6. Processor updates DB and emits thumbnail refresh when successful.

This keeps UI requests and background processing in sync through one backend queue and one DB source of truth.

## Handling unsupported media

Some video files may not have a visual stream, for example audio-only `.mp4` files.

`src/services/thumbnail/generateVideoThumbnail.js` detects this via `probeVideoFile()` and throws:

```txt
createThumbnail: No visual stream found
```

`src/services/thumbnail/batchThumbnailProcessor.js` handles this as an expected non-thumbnailable case:

- updates `thumbnail_status` to `-1`
- records reason `no_visual_stream`
- does not show it as a global processor error
- continues processing the queue

## Path handling

Thumbnail generation requires absolute filesystem paths.

For library-managed media:

- build the relative path with `getRelativeMediaPath()`
- convert it to absolute path with `getAbsoluteMediaPath()`

The DB-level pending thumbnail query returns ready-to-enqueue jobs with absolute `mediaPath`.

This avoids doing one DB call per pending media item.

## Adding a new background task

Use this pattern for future tasks.

### 1. Add a task type

Update:

- `src/services/media-processing/mediaProcessing.js`

Add:

- task type
- label
- priority order
- pending count lookup
- task start handler in `startNextPendingProcessingTask()`

### 2. Add persistent status

If the task needs durable state, add a status column or table entry.

Recommended status values:

| Value | Meaning                 |
| ----- | ----------------------- |
| `-1`  | Failed / cannot process |
| `0`   | Pending                 |
| `1`   | Done                    |

Avoid using result fields like `is_nsfw` as processing status. A result value does not tell us whether detection has run.

### 3. Add a task-specific service

Create a service boundary similar to:

- `thumbnail.service.js`

The service should:

- fetch pending work
- resolve paths or inputs in bulk
- enqueue jobs
- expose start/pause/stop methods if needed

### 4. Add a processor

Create a task processor similar to:

- `batchThumbnailProcessor.js`

The processor should:

- own runtime queue state
- execute one job at a time unless concurrency is explicitly needed
- update DB status
- stream state with `streamToUI()`
- avoid blocking import/bootstrap

### 5. Add UI stream handling

Use `BackgroundProcess.js` for process visibility.

Add the event mapping there so the UI can show the correct processing type.

## Design rules

- Database state is authoritative.
- Runtime queues are not authoritative.
- Bootstrap should stay thin and only trigger the generic media-processing entry point.
- Task-specific details belong in task services/processors.
- File-generation helpers should not update processing DB state.
- Background process state should use `streamToUI()`.
- Specific media refresh events can still use targeted `emitToUI()` events.
