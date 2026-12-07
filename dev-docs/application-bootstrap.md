# Application Bootstrap

This document describes the intended application startup behavior for restoring a library and handling missing library paths.

## Relevant implementation files

- `src/main/bootstrap.js`
    - `bootstrap(webContents)`
    - `initializeLibrary({ libraryRootPath, webContents, isNewSelection })`
    - `saveLastUsedLibraryPath(libraryPath)`
- `src/main/userPreferenceStore.js`
    - stores `libraryRootPath`
    - stores `libraryPath`
    - stores `lastUsedLibraryPaths`
- `src/ui/app.js`
    - handles bootstrap events from the main process
    - currently reacts to `mainThreadEvents.ON_LIBRARY_PATH_NOT_FOUND`
- `src/ui/components/welcome-message/WelcomeMessage.js`
    - currently renders the first-time welcome/select-library modal
- `src/events/mainThreadEvents.js`
    - defines `ON_LIBRARY_PATH_NOT_FOUND`
    - defines `ON_SUCCESSFUL_INIT`
    - defines `ON_NEW_LIBRARY_SELECTION_COMPLETE`

## Startup library recovery strategy

Application startup should not treat every missing library path as a first-time launch.

A user may already have configured libraries, but the most recently connected library root may be temporarily unavailable because:

- an external drive is disconnected
- a network share is unavailable
- the folder was moved
- permissions changed
- the path is temporarily inaccessible

In that case, the app should use a recovery flow instead of showing the generic welcome screen.

## Startup priority order

### 1. Saved `libraryRootPath` exists

If `userPreferenceStore.get('libraryRootPath')` points to an accessible library root, startup should continue normally.

Expected behavior:

1. `bootstrap(webContents)` reads `libraryRootPath`
2. the path is validated
3. `initializeLibrary({ libraryRootPath, webContents, isNewSelection: false })` runs
4. the app emits `mainThreadEvents.ON_SUCCESSFUL_INIT`
5. the renderer enters the normal library UI

This is the normal startup path.

## 2. Saved `libraryRootPath` is missing, but another recent library is accessible

If the saved `libraryRootPath` is unavailable, startup should check `lastUsedLibraryPaths` before falling back to a recovery screen.

Expected behavior:

1. `bootstrap(webContents)` detects that the saved `libraryRootPath` is not accessible
2. it reads `userPreferenceStore.get('lastUsedLibraryPaths')`
3. it finds the first accessible recent library path
4. it sets that path as the active `libraryRootPath`
5. it initializes the library normally
6. it moves the fallback path to the front of `lastUsedLibraryPaths`
7. the renderer shows a non-blocking notification

Suggested notification copy:

> Your last library was not available, so Melvec opened another recent library: `/path/to/library`.

This is preferred because it is low-friction and respects the user's existing library history.

### Recent-path selection rules

When selecting a fallback recent library:

- ignore empty values
- ignore duplicate values
- ignore the missing current `libraryRootPath`
- prefer the first accessible path in `lastUsedLibraryPaths`
- validate that the fallback is an existing directory, not just any file path

The existing `isAbsoluteExistingDirectory(targetPath)` helper in `src/services/service-utils/ipcValidation.js` is the preferred validator for this check.

## 3. Saved `libraryRootPath` is missing and no recent library is accessible

If neither the saved path nor any recent library path is accessible, the app should show a recovery screen/modal.

It should not show the generic first-time welcome message.

Expected behavior:

1. `bootstrap(webContents)` detects that the saved `libraryRootPath` is inaccessible
2. no accessible fallback is found in `lastUsedLibraryPaths`
3. the main process emits `mainThreadEvents.ON_LIBRARY_PATH_NOT_FOUND`
4. the event payload should include:
    - `missingLibraryRootPath`
    - `lastUsedLibraryPaths`
5. the renderer shows a "Library not found" recovery UI

Suggested recovery copy:

> Melvec couldn't find your last library: `/old/path`.
>
> It may be disconnected, moved, or unavailable.

Primary action:

- **Choose library folder**

Optional future actions:

- **Retry**
- show recent paths with unavailable status
- allow the user to remove stale recent paths manually

## Welcome screen vs recovery screen

The welcome screen should be reserved for true first-time startup.

Use the welcome screen when:

- `libraryRootPath` is empty
- `lastUsedLibraryPaths` is empty
- the user has no prior library history

Use the recovery screen when:

- a previous `libraryRootPath` exists
- that path is unavailable
- the app cannot auto-recover using `lastUsedLibraryPaths`

This distinction matters because showing "Welcome" after a missing drive makes the app feel like it lost the user's setup.

## Alert usage

Do not use a blocking `alert()` for missing library recovery during startup.

Reasons:

- startup already uses modal/loading UI patterns
- `src/ui/components/welcome-message/WelcomeMessage.js` already uses the app's `Modal` component
- `src/ui/contexts/AppNotificationContext.js` already supports non-blocking notifications through `showGlobalNotification(...)` and `showGlobalError(...)`
- browser-style alerts feel abrupt and inconsistent with the rest of the UI

Recommended UI pattern:

- use a modal recovery screen when user action is required
- use a non-blocking notification when the app auto-recovers

## Persistence behavior

When the app auto-connects to a fallback recent library:

- update `libraryRootPath` to the fallback path
- keep `libraryPath` derived from `servicePathConfig.getLibDir()` during `initializeLibrary(...)`
- move the fallback path to the front of `lastUsedLibraryPaths`

Do not automatically remove inaccessible paths from `lastUsedLibraryPaths`.

Reason:

- unavailable paths may belong to external drives or network shares
- a path being inaccessible during one startup does not mean it should be forgotten
- users may reconnect the original library later

## Recommended implementation sequence

### Step 1: Main-process fallback lookup

Update `src/main/bootstrap.js`:

- add a helper such as `findAccessibleRecentLibraryPath(missingLibraryRootPath)`
- read `lastUsedLibraryPaths` from `userPreferenceStore`
- return the first accessible recent library path
- use `isAbsoluteExistingDirectory(...)` for validation

### Step 2: Main-process startup branching

Update `bootstrap(webContents)` in `src/main/bootstrap.js`:

1. validate system configuration
2. read saved `libraryRootPath`
3. if the saved path exists, initialize it normally
4. if the saved path is missing, try to find an accessible recent path
5. if a fallback exists:
    - persist it as `libraryRootPath`
    - move it to the front of `lastUsedLibraryPaths`
    - initialize the library
    - include a startup warning/notification message in the success payload
6. if no fallback exists:
    - emit `mainThreadEvents.ON_LIBRARY_PATH_NOT_FOUND`
    - include missing-path details in the payload

### Step 3: Success payload warning

Extend the payload built in `buildInitialLibraryPayload(...)` in `src/main/bootstrap.js` to support a startup warning.

Recommended payload field:

- `startupWarning`

Renderer behavior:

- `src/ui/app.js` should show `startupWarning` with `showGlobalNotification(...)`

### Step 4: Recovery UI

Update `src/ui/app.js` and `src/ui/components/welcome-message/WelcomeMessage.js`:

- keep first-time welcome copy for new users
- show "Library not found" copy when `ON_LIBRARY_PATH_NOT_FOUND` includes a `missingLibraryRootPath`
- pass missing path details from `App` into the modal component

## Expected final startup flow

```text
app starts
  → bootstrap(webContents)
  → read libraryRootPath
  → if libraryRootPath exists
       → initialize saved library
       → emit ON_SUCCESSFUL_INIT
  → else check lastUsedLibraryPaths
       → if accessible recent library exists
            → set fallback as libraryRootPath
            → initialize fallback library
            → emit ON_SUCCESSFUL_INIT with startupWarning
            → UI shows non-blocking notification
       → else
            → emit ON_LIBRARY_PATH_NOT_FOUND with missingLibraryRootPath
            → UI shows Library not found recovery modal
```
